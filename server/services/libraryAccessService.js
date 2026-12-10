// ============================================
// LIBRARYACCESSSERVICE.JS - Stage 2B Digital Access Control
// Pass generation/rotation, transactional check-in/check-out,
// physical occupancy accounting, attendance, and access logs.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const {
  DEFAULT_LIBRARY_ID,
  BUCKET_MS,
  LIBRARY_BOOKING_STATUSES,
  DEFAULT_LIBRARY_CONFIG,
  computeBucketStarts,
  getSlotDocId
} = require('./libraryService');
const {
  QR_TTL_SECONDS,
  sha256Hex,
  createQrPassToken,
  verifyQrPassToken,
  createBarcodeCredential
} = require('../utils/passToken');
const { lookupActiveRfidUser, isRfidSimulatorAllowed } = require('./rfidService');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('./notificationOutboxService');
const { cancelObsoleteCallNotifications } = require('./notificationService');

const EARLY_ENTRY_MINUTES = 5;
const ACCESS_LOGS_COLLECTION = 'library_access_logs';
const ATTENDANCE_COLLECTION = 'library_attendance';
const OCCUPANCY_COLLECTION = 'library_occupancy';

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function cols(tx = null) {
  const opts = tx && tx._db
    ? { forceDb: tx._db, session: tx._session || null }
    : {};
  return {
    config: getRepositoryCollection('library_config', opts),
    bookings: getRepositoryCollection('library_bookings', opts),
    slots: getRepositoryCollection('library_capacity_slots', opts),
    occupancy: getRepositoryCollection(OCCUPANCY_COLLECTION, opts),
    attendance: getRepositoryCollection(ATTENDANCE_COLLECTION, opts),
    accessLogs: getRepositoryCollection(ACCESS_LOGS_COLLECTION, opts),
    activityLogs: getRepositoryCollection('library_activity_logs', opts),
    users: getRepositoryCollection('users', opts)
  };
}

async function recordAccessEvent({
  libraryId = DEFAULT_LIBRARY_ID,
  bookingId = null,
  userId = null,
  userName = null,
  direction,
  method,
  gateId = 'MAIN_GATE',
  operatorId,
  allowed,
  code,
  reason
}) {
  try {
    const id = crypto.randomUUID();
    await cols().accessLogs.doc(id).set({
      id,
      libraryId,
      bookingId,
      userId,
      userName,
      direction,
      method,
      gateId,
      operatorId,
      allowed: Boolean(allowed),
      code: code || (allowed ? 'GRANTED' : 'REJECTED'),
      reason: reason || null,
      createdAt: new Date().toISOString()
    });
  } catch (err) {
    console.warn('Failed to write access log:', err.message);
  }
}

/**
 * Generates or returns the digital access pass for a booking owner (or admin/manager).
 */
async function getOrRefreshDigitalPass(bookingId, actor, { forceRefresh = false, nowMs = Date.now() } = {}) {
  const { bookings, config: configCol } = cols();
  const bookingRef = bookings.doc(bookingId);
  const bookingDoc = await bookingRef.get();

  if (!bookingDoc.exists) {
    throw makeHttpError(404, 'Library booking not found.', 'BOOKING_NOT_FOUND');
  }

  const booking = { id: bookingDoc.id, ...bookingDoc.data() };
  const isStaff = actor.role === 'admin' || actor.role === 'lab_manager';
  if (booking.userId !== actor.id && !isStaff) {
    throw makeHttpError(403, 'You are not authorized to access this digital pass.', 'FORBIDDEN');
  }

  const configDoc = await configCol.doc(booking.libraryId || DEFAULT_LIBRARY_ID).get();
  const config = configDoc.exists
    ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data() }
    : DEFAULT_LIBRARY_CONFIG;

  const entryGraceSeconds = booking.isRapidTest && booking.testPolicySnapshot
    ? Number(booking.testPolicySnapshot.entryGraceSeconds ?? 90)
    : Number(config.entryGraceMinutes ?? 15) * 60;
  const entryDeadlineMs = booking.entryDeadlineMs || Math.min(booking.startMs + entryGraceSeconds * 1000, booking.endMs);
  const entryDeadlineAt = new Date(entryDeadlineMs).toISOString();

  const isEntryEligible = booking.status === LIBRARY_BOOKING_STATUSES.RESERVED && nowMs <= entryDeadlineMs;
  const isExitEligible =
    booking.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN ||
    booking.status === LIBRARY_BOOKING_STATUSES.OVERSTAY;

  let purpose = null;
  let qrCredential = null;
  let barcodeCode = null;
  let passValid = false;

  if (isEntryEligible || isExitEligible) {
    purpose = isEntryEligible ? 'ENTRY' : 'EXIT';
    passValid = true;
    const passId = booking.passId || crypto.randomBytes(8).toString('hex');

    const existingToken = purpose === 'ENTRY' ? booking.activeEntryToken : booking.activeExitToken;
    const existingExp = purpose === 'ENTRY' ? booking.activeEntryTokenExp : booking.activeExitTokenExp;
    const existingExpMs = existingExp ? new Date(existingExp).getTime() : 0;
    const canReuseExisting =
      !forceRefresh &&
      existingToken &&
      Number.isFinite(existingExpMs) &&
      existingExpMs - nowMs > 15000;

    let qr = null;
    if (canReuseExisting) {
      qr = {
        token: existingToken,
        tokenHash: purpose === 'ENTRY' ? booking.activeEntryTokenHash : booking.activeExitTokenHash,
        expiresAt: existingExp
      };
    } else {
      // Generate/rotate short-lived QR credential
      qr = createQrPassToken({
        bookingId: booking.id,
        passId,
        purpose,
        ttlSeconds: QR_TTL_SECONDS,
        nowMs
      });
    }

    qrCredential = {
      token: qr.token,
      purpose,
      expiresAt: qr.expiresAt,
      ttlSeconds: QR_TTL_SECONDS
    };

    // Generate or rotate Code 128 barcode credential
    let barcodeHash = booking.barcodeTokenHash || null;
    if (forceRefresh || !booking._ephemeralBarcodePreview || !barcodeHash) {
      const bc = createBarcodeCredential();
      barcodeCode = bc.code;
      barcodeHash = bc.codeHash;
    }

    if (!canReuseExisting || forceRefresh || !booking.barcodeTokenHash || !booking.passId) {
      const nowIso = new Date(nowMs).toISOString();
      const patch = {
        passId,
        barcodeTokenHash: barcodeHash,
        updatedAt: nowIso
      };
      if (purpose === 'ENTRY') {
        patch.activeEntryToken = qr.token;
        patch.activeEntryTokenHash = qr.tokenHash;
        patch.activeEntryTokenExp = qr.expiresAt;
      } else {
        patch.activeExitToken = qr.token;
        patch.activeExitTokenHash = qr.tokenHash;
        patch.activeExitTokenExp = qr.expiresAt;
      }
      await bookingRef.update(patch);
    }
  }

  return {
    bookingId: booking.id,
    bookingReference: `LIB-${booking.id.slice(0, 8).toUpperCase()}`,
    studentDisplayName: booking.userName || 'Patron',
    libraryName: config.name,
    date: booking.date,
    startTime: booking.startTime,
    endTime: booking.endTime,
    durationMinutes: booking.durationMinutes,
    status: booking.status,
    isRapidTest: Boolean(booking.isRapidTest),
    entryGraceSeconds,
    entryDeadlineAt,
    serverNowMs: nowMs,
    checkInAt: booking.checkInAt || null,
    checkOutAt: booking.checkOutAt || null,
    passValid,
    purpose,
    qr: qrCredential,
    barcode: passValid
      ? {
          code: barcodeCode,
          format: 'CODE128',
          policyNote: 'Static fallback barcode is single-use per state transition and bound to booking validity.'
        }
      : null,
    validity: {
      entryOpensAt: new Date(booking.startMs - EARLY_ENTRY_MINUTES * 60000).toISOString(),
      entryGraceEndsAt: new Date(booking.startMs + (config.entryGraceMinutes || 15) * 60000).toISOString(),
      exitAllowedAnytimeAfterCheckIn: true
    },
    instructions: {
      entrance: `Present your QR code, Code 128 barcode, or linked RFID student card at the entrance gate between ${EARLY_ENTRY_MINUTES} min before start and ${config.entryGraceMinutes || 15} min after start.`,
      exit: 'Scan your active exit pass or linked RFID card when leaving the library to record departure and release capacity.'
    }
  };
}

/**
 * Resolves a scanned credential (QR, BARCODE, RFID, RFID_SIMULATOR, MANUAL) to a booking ID.
 */
async function resolveBookingForScan({ method, credential, bookingId }, direction, nowMs = Date.now()) {
  const cleanMethod = String(method || 'QR').toUpperCase();
  const { bookings } = cols();

  if (cleanMethod === 'MANUAL') {
    if (!bookingId) {
      throw makeHttpError(400, 'bookingId is required for manual lookup.', 'MISSING_BOOKING_ID');
    }
    return { bookingId: String(bookingId).trim(), tokenHash: null, method: 'MANUAL' };
  }

  if (cleanMethod === 'QR') {
    const verified = verifyQrPassToken(credential, direction, nowMs);
    if (!verified.valid) {
      const status = verified.code === 'EXPIRED_PASS' ? 410 : 422;
      throw makeHttpError(status, verified.message, verified.code);
    }
    return {
      bookingId: verified.payload.bid,
      tokenHash: verified.tokenHash,
      method: 'QR'
    };
  }

  if (cleanMethod === 'BARCODE') {
    const cleanCode = String(credential || '').trim().toUpperCase();
    if (!cleanCode) {
      throw makeHttpError(400, 'Barcode value is required.', 'INVALID_BARCODE');
    }
    const codeHash = sha256Hex(cleanCode);
    const snap = await bookings.where('barcodeTokenHash', '==', codeHash).get();
    if (snap.empty) {
      throw makeHttpError(404, 'No active booking matches this barcode.', 'INVALID_BARCODE');
    }
    const doc = snap.docs[0];
    return { bookingId: doc.id, barcodeHash: codeHash, method: 'BARCODE' };
  }

  if (cleanMethod === 'RFID' || cleanMethod === 'RFID_SIMULATOR') {
    if (cleanMethod === 'RFID_SIMULATOR' && !isRfidSimulatorAllowed()) {
      throw makeHttpError(403, 'RFID Simulator is disabled in production.', 'SIMULATOR_DISABLED');
    }
    const card = await lookupActiveRfidUser(credential);
    const userBookingsSnap = await bookings.where('userId', '==', card.userId).get();
    const userBookings = userBookingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

    if (direction === 'ENTRY') {
      const candidate = userBookings.find((b) => b.status === LIBRARY_BOOKING_STATUSES.RESERVED);
      if (!candidate) {
        throw makeHttpError(404, 'No active RESERVED booking found for this RFID card.', 'NO_ACTIVE_RESERVATION');
      }
      return { bookingId: candidate.id, method: cleanMethod, rfidCardId: card.id };
    } else {
      const candidate = userBookings.find(
        (b) =>
          b.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN ||
          b.status === LIBRARY_BOOKING_STATUSES.OVERSTAY
      );
      if (!candidate) {
        throw makeHttpError(404, 'No checked-in library visit found for this RFID card.', 'NOT_CHECKED_IN');
      }
      return { bookingId: candidate.id, method: cleanMethod, rfidCardId: card.id };
    }
  }

  throw makeHttpError(400, `Unsupported scan method "${method}".`, 'UNSUPPORTED_METHOD');
}

/**
 * Entrance verification workflow (RESERVED -> CHECKED_IN).
 * Atomically verifies student, window, physical capacity, converts reserved -> occupied,
 * increments physical occupancy, and creates deterministic attendance record.
 */
async function checkInBooking(input, operator, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const gateId = String(input.gateId || 'MAIN_ENTRANCE').trim();
  const { config: configCol, bookings, slots, occupancy, attendance, activityLogs, users } = cols();

  let resolved;
  try {
    resolved = await resolveBookingForScan(input, 'ENTRY', nowMs);
  } catch (err) {
    await recordAccessEvent({
      direction: 'ENTRY',
      method: input.method || 'QR',
      gateId,
      operatorId: operator.id,
      allowed: false,
      code: err.code || 'INVALID_CREDENTIAL',
      reason: err.message
    });
    throw err;
  }

  try {
    const result = await runUnifiedTransaction(async (transaction) => {
      const { bookings, slots, occupancy, attendance, accessLogs, activityLogs, config: configCol, users } = cols(transaction);
      const bookingRef = bookings.doc(resolved.bookingId);
      const bookingDoc = await transaction.get(bookingRef);

      if (!bookingDoc.exists) {
        throw makeHttpError(404, 'Library booking not found.', 'BOOKING_NOT_FOUND');
      }

      const booking = { id: bookingDoc.id, ...bookingDoc.data() };
      const libraryId = booking.libraryId || DEFAULT_LIBRARY_ID;

      // Validate QR token hash against stored activeEntryTokenHash (replay protection)
      if (resolved.method === 'QR') {
        if (!booking.activeEntryTokenHash || booking.activeEntryTokenHash !== resolved.tokenHash) {
          throw makeHttpError(409, 'Pass token has already been used or rotated.', 'TOKEN_REPLAY');
        }
      }

      // Validate student account status
      const userDoc = await transaction.get(users.doc(booking.userId));
      if (!userDoc.exists) {
        throw makeHttpError(403, 'Associated patron account no longer exists.', 'ACCOUNT_NOT_FOUND');
      }
      const patron = userDoc.data();
      if (patron.disabled === true || patron.status === 'disabled') {
        throw makeHttpError(403, 'Patron account is disabled. Entry denied.', 'ACCOUNT_DISABLED');
      }

      // Validate library open status
      const configDoc = await transaction.get(configCol.doc(libraryId));
      const config = configDoc.exists
        ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data(), id: configDoc.id }
        : DEFAULT_LIBRARY_CONFIG;

      if (!config.isOpen) {
        throw makeHttpError(409, 'Library is currently closed. Entry denied.', 'LIBRARY_CLOSED');
      }

      // Validate booking status
      if (booking.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN) {
        throw makeHttpError(409, 'Patron is already checked in for this booking.', 'DUPLICATE_ENTRY');
      }
      if (booking.status === LIBRARY_BOOKING_STATUSES.CANCELLED) {
        throw makeHttpError(409, 'This reservation has been cancelled.', 'BOOKING_CANCELLED');
      }
      if (booking.status !== LIBRARY_BOOKING_STATUSES.RESERVED) {
        throw makeHttpError(409, `Booking status "${booking.status}" is not eligible for entry.`, 'INVALID_STATUS');
      }

      // Validate entry window: [startMs - 5m, startMs + entryGrace] and < endMs
      const earliestMs = booking.startMs - EARLY_ENTRY_MINUTES * 60000;
      const entryGraceMs = booking.isRapidTest && booking.testPolicySnapshot
        ? Number(booking.testPolicySnapshot.entryGraceSeconds ?? 90) * 1000
        : (config.entryGraceMinutes ?? 15) * 60000;
      const latestGraceMs = Math.min(booking.startMs + entryGraceMs, booking.endMs);
      if (nowMs < earliestMs) {
        throw makeHttpError(409, `Too early for entry. Check-in opens ${EARLY_ENTRY_MINUTES} minutes before session start.`, 'EARLY_ENTRY');
      }
      if (nowMs > latestGraceMs || nowMs >= booking.endMs) {
        throw makeHttpError(409, 'Entry grace period has expired for this reservation.', 'LATE_ENTRY_EXPIRED');
      }

      // Ensure patron is not already physically inside on another booking
      const userBookingsSnap = await transaction.get(bookings.where('userId', '==', booking.userId));
      const alreadyInside = userBookingsSnap.docs.some((d) => {
        if (d.id === booking.id) return false;
        const st = d.data().status;
        return st === LIBRARY_BOOKING_STATUSES.CHECKED_IN || st === LIBRARY_BOOKING_STATUSES.OVERSTAY;
      });
      if (alreadyInside) {
        throw makeHttpError(409, 'Patron already has an active checked-in visit inside the library.', 'ALREADY_INSIDE');
      }

      // Check authoritative physical occupancy
      const occRef = occupancy.doc(libraryId);
      const occDoc = await transaction.get(occRef);
      const occData = occDoc.exists ? occDoc.data() : { libraryId, currentInsideCount: 0 };
      const currentInside = Number(occData.currentInsideCount || 0);

      if (currentInside + 1 > config.totalCapacity) {
        throw makeHttpError(
          409,
          'Physical library capacity is currently full (possibly due to overstaying occupants). Entry cannot be admitted yet.',
          'PHYSICAL_CAPACITY_EXHAUSTED'
        );
      }

      // Early-entry bucket protection: ensure arriving <= 5 min early does not exceed preceding bucket capacity
      let precedingSlotRef = null;
      let precedingSlotDoc = null;
      if (nowMs < booking.startMs) {
        const prevBucketMs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
        if (prevBucketMs < booking.startMs) {
          precedingSlotRef = slots.doc(getSlotDocId(libraryId, prevBucketMs));
          precedingSlotDoc = await transaction.get(precedingSlotRef);
          const prevData = precedingSlotDoc.exists ? precedingSlotDoc.data() : {};
          const prevUsed = Number(prevData.reservedCount || 0) + Number(prevData.occupiedCount || 0);
          if (prevUsed + 1 > config.totalCapacity) {
            throw makeHttpError(
              409,
              'Preceding interval is at full capacity. Please wait until your exact booking start time.',
              'EARLY_ENTRY_CAPACITY_FULL'
            );
          }
        }
      }

      // Convert reservedCount -> occupiedCount across booking's buckets (no double-counting!)
      const bucketStarts = computeBucketStarts(booking.startMs, booking.endMs);
      const slotRefs = bucketStarts.map((bMs) => ({
        bMs,
        ref: slots.doc(getSlotDocId(libraryId, bMs))
      }));
      const slotDocs = await Promise.all(slotRefs.map((s) => transaction.get(s.ref)));

      // Deterministic attendance record check MUST happen before any transaction writes
      const attendanceRef = attendance.doc(booking.id);
      const existingAtt = await transaction.get(attendanceRef);
      if (existingAtt.exists) {
        throw makeHttpError(409, 'Attendance record already exists for this booking.', 'DUPLICATE_ATTENDANCE');
      }

      const nowIso = new Date(nowMs).toISOString();

      for (let i = 0; i < slotRefs.length; i++) {
        const sDoc = slotDocs[i];
        const existing = sDoc.exists ? sDoc.data() : {};
        const nextReserved = Math.max(0, Number(existing.reservedCount || 0) - 1);
        const nextOccupied = Number(existing.occupiedCount || 0) + 1;

        transaction.set(slotRefs[i].ref, {
          libraryId,
          bucketStartMs: slotRefs[i].bMs,
          bucketStart: new Date(slotRefs[i].bMs).toISOString(),
          bucketEnd: new Date(slotRefs[i].bMs + BUCKET_MS).toISOString(),
          reservedCount: nextReserved,
          occupiedCount: nextOccupied,
          updatedAt: nowIso
        }, { merge: true });
      }

      // Update physical occupancy
      transaction.set(occRef, {
        libraryId,
        currentInsideCount: currentInside + 1,
        updatedAt: nowIso
      }, { merge: true });

      const attendanceRecord = {
        id: booking.id,
        bookingId: booking.id,
        userId: booking.userId,
        libraryId,
        entryTime: nowIso,
        exitTime: null,
        actualDurationMinutes: null,
        entryMethod: resolved.method,
        exitMethod: null,
        entryGateId: gateId,
        exitGateId: null,
        entryOperatorId: operator.id,
        exitOperatorId: null,
        status: 'INSIDE',
        createdAt: nowIso,
        updatedAt: nowIso
      };
      transaction.set(attendanceRef, attendanceRecord);

      // Issue fresh exit credential hash & transition booking -> CHECKED_IN
      const passId = booking.passId || crypto.randomBytes(8).toString('hex');
      const exitQr = createQrPassToken({
        bookingId: booking.id,
        passId,
        purpose: 'EXIT',
        ttlSeconds: QR_TTL_SECONDS,
        nowMs
      });

      const bookingPatch = {
        status: LIBRARY_BOOKING_STATUSES.CHECKED_IN,
        checkInAt: nowIso,
        activeEntryTokenHash: null,
        activeEntryTokenExp: null,
        entryTokenUsedAt: nowIso,
        activeExitTokenHash: exitQr.tokenHash,
        activeExitTokenExp: exitQr.expiresAt,
        updatedAt: nowIso
      };
      transaction.update(bookingRef, bookingPatch);

      await enqueueOutboxEvent(transaction, {
        eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_CHECKED_IN,
        recipientUserId: booking.userId,
        bookingId: booking.id,
        deduplicationKey: booking.id,
        payload: { gateId, method: resolved.method },
        nowIso
      });

      const logId = crypto.randomUUID();
      transaction.set(activityLogs.doc(logId), {
        id: logId,
        libraryId,
        bookingId: booking.id,
        userId: booking.userId,
        action: 'ENTRY_GRANTED',
        details: {
          method: resolved.method,
          gateId,
          operatorId: operator.id
        },
        createdAt: nowIso
      });

      return {
        booking: { ...booking, ...bookingPatch },
        attendance: attendanceRecord,
        currentInsideCount: currentInside + 1
      };
    });

    cancelObsoleteCallNotifications(result.booking.id).catch(() => {});

    await recordAccessEvent({
      libraryId: result.booking.libraryId,
      bookingId: result.booking.id,
      userId: result.booking.userId,
      userName: result.booking.userName,
      direction: 'ENTRY',
      method: resolved.method,
      gateId,
      operatorId: operator.id,
      allowed: true,
      code: 'ENTRY_GRANTED',
      reason: 'Verified entrance'
    });

    if (nowMs < result.booking.endMs) {
      const { processWaitlistOffersForInterval } = require('./libraryWaitlistService');
      await processWaitlistOffersForInterval(
        result.booking.libraryId || DEFAULT_LIBRARY_ID,
        nowMs,
        result.booking.endMs,
        nowMs
      ).catch(() => {});
    }

    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_occupancy_updated',
        libraryId: result.booking.libraryId || DEFAULT_LIBRARY_ID,
        summary: { reason: 'CHECKED_IN', currentInsideCount: result.currentInsideCount }
      }).catch(() => {});
    } catch {
      // ignore
    }

    return result;
  } catch (err) {
    await recordAccessEvent({
      bookingId: resolved.bookingId,
      direction: 'ENTRY',
      method: resolved.method,
      gateId,
      operatorId: operator.id,
      allowed: false,
      code: err.code || 'ENTRY_REJECTED',
      reason: err.message
    });
    throw err;
  }
}

/**
 * Exit verification workflow (CHECKED_IN / OVERSTAY -> COMPLETED).
 * Never blocks departure due to expired pass or booking end time.
 */
async function checkOutBooking(input, operator, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const gateId = String(input.gateId || 'MAIN_EXIT').trim();
  const { bookings, slots, occupancy, attendance, activityLogs } = cols();

  let resolved;
  try {
    // Allow exit even if QR pass expired? If QR is structurally valid & signed for this booking, allow checkout even if expired!
    if (String(input.method || '').toUpperCase() === 'QR') {
      const verified = verifyQrPassToken(input.credential, 'EXIT', nowMs);
      if (verified.valid) {
        resolved = { bookingId: verified.payload.bid, tokenHash: verified.tokenHash, method: 'QR' };
      } else if (verified.code === 'EXPIRED_PASS') {
        // Re-verify signature ignoring expiry so physical exit is never blocked by an expired QR
        const unexp = verifyQrPassToken(input.credential, 'EXIT', 0);
        if (!unexp.valid) throw makeHttpError(422, unexp.message, unexp.code);
        resolved = { bookingId: unexp.payload.bid, tokenHash: unexp.tokenHash, method: 'QR' };
      } else {
        throw makeHttpError(422, verified.message, verified.code);
      }
    } else {
      resolved = await resolveBookingForScan(input, 'EXIT', nowMs);
    }
  } catch (err) {
    await recordAccessEvent({
      direction: 'EXIT',
      method: input.method || 'QR',
      gateId,
      operatorId: operator.id,
      allowed: false,
      code: err.code || 'EXIT_LOOKUP_FAILED',
      reason: err.message
    });
    throw err;
  }

  try {
    const result = await runUnifiedTransaction(async (transaction) => {
      const { bookings, slots, occupancy, attendance, accessLogs, activityLogs, config: configCol, users } = cols(transaction);
      const bookingRef = bookings.doc(resolved.bookingId);
      const bookingDoc = await transaction.get(bookingRef);

      if (!bookingDoc.exists) {
        throw makeHttpError(404, 'Library booking not found.', 'BOOKING_NOT_FOUND');
      }

      const booking = { id: bookingDoc.id, ...bookingDoc.data() };
      const libraryId = booking.libraryId || DEFAULT_LIBRARY_ID;

      if (booking.status === LIBRARY_BOOKING_STATUSES.COMPLETED) {
        throw makeHttpError(409, 'This visit has already been checked out.', 'DUPLICATE_EXIT');
      }

      if (
        booking.status !== LIBRARY_BOOKING_STATUSES.CHECKED_IN &&
        booking.status !== LIBRARY_BOOKING_STATUSES.OVERSTAY
      ) {
        throw makeHttpError(409, `Cannot check out booking in status "${booking.status}". Patron is not marked inside.`, 'NOT_CHECKED_IN');
      }

      const occRef = occupancy.doc(libraryId);
      const occDoc = await transaction.get(occRef);
      const occData = occDoc.exists ? occDoc.data() : { libraryId, currentInsideCount: 0 };
      const nextInside = Math.max(0, Number(occData.currentInsideCount || 0) - 1);

      // Release occupiedCount across all buckets of this booking (including remaining buckets on early checkout)
      const bucketStarts = computeBucketStarts(booking.startMs, booking.endMs);
      const slotRefs = bucketStarts.map((bMs) => slots.doc(getSlotDocId(libraryId, bMs)));
      const slotDocs = await Promise.all(slotRefs.map((ref) => transaction.get(ref)));
      const attendanceRef = attendance.doc(booking.id);
      const attDoc = await transaction.get(attendanceRef);

      const nowIso = new Date(nowMs).toISOString();

      for (let i = 0; i < slotRefs.length; i++) {
        if (slotDocs[i].exists) {
          const existing = slotDocs[i].data();
          const nextOccupied = Math.max(0, Number(existing.occupiedCount || 0) - 1);
          transaction.update(slotRefs[i], {
            occupiedCount: nextOccupied,
            updatedAt: nowIso
          });
        }
      }

      transaction.set(occRef, {
        libraryId,
        currentInsideCount: nextInside,
        updatedAt: nowIso
      }, { merge: true });

      const checkInMs = booking.checkInAt ? new Date(booking.checkInAt).getTime() : nowMs;
      const actualDurationMinutes = Math.max(0, Math.round((nowMs - checkInMs) / 60000));

      const attendancePatch = {
        exitTime: nowIso,
        actualDurationMinutes,
        exitMethod: resolved.method,
        exitGateId: gateId,
        exitOperatorId: operator.id,
        status: 'COMPLETED',
        updatedAt: nowIso
      };
      if (attDoc.exists) {
        transaction.update(attendanceRef, attendancePatch);
      } else {
        transaction.set(attendanceRef, {
          id: booking.id,
          bookingId: booking.id,
          userId: booking.userId,
          libraryId,
          entryTime: booking.checkInAt || nowIso,
          entryMethod: 'UNKNOWN',
          entryGateId: 'UNKNOWN',
          entryOperatorId: operator.id,
          createdAt: nowIso,
          ...attendancePatch
        });
      }

      const bookingPatch = {
        status: LIBRARY_BOOKING_STATUSES.COMPLETED,
        checkOutAt: nowIso,
        activeExitTokenHash: null,
        activeExitTokenExp: null,
        barcodeTokenHash: null,
        updatedAt: nowIso
      };
      transaction.update(bookingRef, bookingPatch);

      await enqueueOutboxEvent(transaction, {
        eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_CHECKED_OUT,
        recipientUserId: booking.userId,
        bookingId: booking.id,
        deduplicationKey: booking.id,
        payload: { actualDurationMinutes, gateId },
        nowIso
      });

      const logId = crypto.randomUUID();
      transaction.set(activityLogs.doc(logId), {
        id: logId,
        libraryId,
        bookingId: booking.id,
        userId: booking.userId,
        action: resolved.method === 'MANUAL' ? 'MANUAL_EXIT_COMPLETED' : 'EXIT_COMPLETED',
        details: {
          method: resolved.method,
          gateId,
          operatorId: operator.id,
          actualDurationMinutes,
          reason: input.reason || null
        },
        createdAt: nowIso
      });

      return {
        booking: { ...booking, ...bookingPatch },
        actualDurationMinutes,
        currentInsideCount: nextInside
      };
    });

    cancelObsoleteCallNotifications(result.booking.id).catch(() => {});

    await recordAccessEvent({
      libraryId: result.booking.libraryId,
      bookingId: result.booking.id,
      userId: result.booking.userId,
      userName: result.booking.userName,
      direction: 'EXIT',
      method: resolved.method,
      gateId,
      operatorId: operator.id,
      allowed: true,
      code: 'EXIT_COMPLETED',
      reason: input.reason || 'Verified departure'
    });

    if (nowMs < result.booking.endMs) {
      const { processWaitlistOffersForInterval } = require('./libraryWaitlistService');
      await processWaitlistOffersForInterval(
        result.booking.libraryId || DEFAULT_LIBRARY_ID,
        nowMs,
        result.booking.endMs,
        nowMs
      ).catch(() => {});
    }

    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_occupancy_updated',
        libraryId: result.booking.libraryId || DEFAULT_LIBRARY_ID,
        summary: { reason: 'CHECKED_OUT', currentInsideCount: result.currentInsideCount }
      }).catch(() => {});
    } catch {
      // ignore
    }

    return result;
  } catch (err) {
    await recordAccessEvent({
      bookingId: resolved.bookingId,
      direction: 'EXIT',
      method: resolved.method,
      gateId,
      operatorId: operator.id,
      allowed: false,
      code: err.code || 'EXIT_REJECTED',
      reason: err.message
    });
    throw err;
  }
}

/**
 * Computes real physical occupancy & overdue occupant reconciliation summary.
 */
async function getOccupancySummary(libraryId = DEFAULT_LIBRARY_ID, nowMs = Date.now()) {
  const { config: configCol, occupancy, bookings } = cols();
  const [configDoc, occDoc, bookingsSnap] = await Promise.all([
    configCol.doc(libraryId).get(),
    occupancy.doc(libraryId).get(),
    bookings.get()
  ]);

  const config = configDoc.exists
    ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data(), id: configDoc.id }
    : DEFAULT_LIBRARY_CONFIG;

  const allBookings = bookingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const checkedInVisits = allBookings.filter(
    (b) => b.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN || b.status === LIBRARY_BOOKING_STATUSES.OVERSTAY
  );
  const overdueOccupants = checkedInVisits.filter((b) => nowMs > b.endMs);
  const pendingArrivals = allBookings.filter(
    (b) => b.status === LIBRARY_BOOKING_STATUSES.RESERVED && nowMs <= b.endMs
  );

  const recordedInside = occDoc.exists ? Number(occDoc.data().currentInsideCount || 0) : checkedInVisits.length;
  const physicalSpaceAvailableNow = Math.max(0, config.totalCapacity - recordedInside);
  const overstayAdmissionWarning = recordedInside + pendingArrivals.length > config.totalCapacity;

  return {
    libraryId,
    libraryName: config.name,
    isOpen: config.isOpen,
    totalCapacity: config.totalCapacity,
    currentInsideCount: recordedInside,
    activeCheckedInBookingsCount: checkedInVisits.length,
    physicalSpaceAvailableNow,
    pendingArrivalsCount: pendingArrivals.length,
    overdueOccupantsCount: overdueOccupants.length,
    overstayAdmissionWarning,
    checkedInVisits: checkedInVisits.map((b) => ({
      id: b.id,
      userName: b.userName,
      date: b.date,
      startTime: b.startTime,
      endTime: b.endTime,
      checkInAt: b.checkInAt,
      isPastEndTime: nowMs > b.endMs
    }))
  };
}

/**
 * Safely expires stale RESERVED bookings past entryGraceMinutes without touching CHECKED_IN occupancy.
 */
async function cleanupExpiredReservedBookings(libraryId = DEFAULT_LIBRARY_ID, nowMs = Date.now()) {
  const { config: configCol, bookings, slots } = cols();
  const configDoc = await configCol.doc(libraryId).get();
  const config = configDoc.exists
    ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data(), id: configDoc.id }
    : DEFAULT_LIBRARY_CONFIG;

  const graceMs = (config.entryGraceMinutes ?? 15) * 60000;
  const snap = await bookings.where('status', '==', LIBRARY_BOOKING_STATUSES.RESERVED).get();
  let expiredCount = 0;

  for (const doc of snap.docs) {
    const b = doc.data();
    if (nowMs > b.startMs + graceMs) {
      await runUnifiedTransaction(async (transaction) => {
        const { bookings: txBookings, slots: txSlots } = cols(transaction);
        const bRef = txBookings.doc(doc.id);
        const fresh = await transaction.get(bRef);
        if (!fresh.exists || fresh.data().status !== LIBRARY_BOOKING_STATUSES.RESERVED) return;

        const bucketStarts = computeBucketStarts(b.startMs, b.endMs);
        const slotRefs = bucketStarts.map((bMs) => txSlots.doc(getSlotDocId(libraryId, bMs)));
        const slotDocs = await Promise.all(slotRefs.map((r) => transaction.get(r)));
        const nowIso = new Date(nowMs).toISOString();

        for (let i = 0; i < slotRefs.length; i++) {
          if (slotDocs[i].exists) {
            const nextReserved = Math.max(0, Number(slotDocs[i].data().reservedCount || 0) - 1);
            transaction.update(slotRefs[i], { reservedCount: nextReserved, updatedAt: nowIso });
          }
        }
        transaction.update(bRef, {
          status: LIBRARY_BOOKING_STATUSES.EXPIRED,
          updatedAt: nowIso
        });
        expiredCount += 1;
      });
    }
  }

  return { expiredCount };
}

async function getStudentAttendance(userId, query = {}) {
  const snap = await cols().attendance.where('userId', '==', userId).get();
  const list = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.entryTime || b.createdAt).getTime() - new Date(a.entryTime || a.createdAt).getTime());

  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { attendance: list.slice(offset, offset + limit), total: list.length, limit, offset };
}

async function getAdminAttendance(query = {}) {
  const snap = await cols().attendance.get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (query.status) {
    const st = String(query.status).toUpperCase();
    list = list.filter((a) => a.status === st);
  }
  list.sort((a, b) => new Date(b.entryTime || b.createdAt).getTime() - new Date(a.entryTime || a.createdAt).getTime());
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { attendance: list.slice(offset, offset + limit), total: list.length, limit, offset };
}

async function getAdminAccessLogs(query = {}) {
  const snap = await cols().accessLogs.get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (query.direction) {
    list = list.filter((l) => l.direction === String(query.direction).toUpperCase());
  }
  if (query.allowed === 'true' || query.allowed === 'false') {
    const flag = query.allowed === 'true';
    list = list.filter((l) => l.allowed === flag);
  }
  list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { logs: list.slice(offset, offset + limit), total: list.length, limit, offset };
}

module.exports = {
  EARLY_ENTRY_MINUTES,
  getOrRefreshDigitalPass,
  resolveBookingForScan,
  checkInBooking,
  checkOutBooking,
  getOccupancySummary,
  cleanupExpiredReservedBookings,
  getStudentAttendance,
  getAdminAttendance,
  getAdminAccessLogs
};
