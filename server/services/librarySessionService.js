// ============================================
// LIBRARYSESSIONSERVICE.JS - Stage 2C Session Lifecycle Management
// Server-authoritative countdowns, extensions, no-show, overstay,
// walk-in registration, capacity reconciliation, and job handlers.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const {
  DEFAULT_LIBRARY_ID,
  BUCKET_MINUTES,
  BUCKET_MS,
  LIBRARY_BOOKING_STATUSES,
  DEFAULT_LIBRARY_CONFIG,
  getKolkataParts,
  parseTimeToMinutes,
  computeBucketStarts,
  getSlotDocId,
  getLibraryConfig
} = require('./libraryService');
const {
  JOB_TYPES,
  registerJobHandler,
  scheduleSessionEndJobs
} = require('./librarySchedulerService');
const { cancelObsoleteCallNotifications } = require('./notificationService');
const {
  NOTIFICATION_EVENT_TYPES,
  enqueueOutboxEvent
} = require('./notificationOutboxService');
const {
  processWaitlistOffersForInterval
} = require('./libraryWaitlistService');

const ALLOWED_TRANSITIONS = Object.freeze({
  RESERVED: ['CHECKED_IN', 'CANCELLED', 'NO_SHOW', 'EXPIRED'],
  CHECKED_IN: ['OVERSTAY', 'COMPLETED'],
  OVERSTAY: ['COMPLETED', 'CHECKED_IN'],
  CANCELLED: [],
  NO_SHOW: [],
  EXPIRED: [],
  COMPLETED: []
});

function isValidTransition(fromStatus, toStatus) {
  const allowed = ALLOWED_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
}

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function sCols(tx = null) {
  const opts = tx && tx._db
    ? { forceDb: tx._db, session: tx._session || null }
    : {};
  return {
    config: getRepositoryCollection('library_config', opts),
    bookings: getRepositoryCollection('library_bookings', opts),
    slots: getRepositoryCollection('library_capacity_slots', opts),
    occupancy: getRepositoryCollection('library_occupancy', opts),
    attendance: getRepositoryCollection('library_attendance', opts),
    logs: getRepositoryCollection('library_activity_logs', opts),
    users: getRepositoryCollection('users', opts)
  };
}

/**
 * Returns server-authoritative countdown & extension eligibility for a booking.
 */
async function getSessionDetails(bookingId, actor, nowMs = Date.now()) {
  const { bookings } = sCols();
  const doc = await bookings.doc(bookingId).get();
  if (!doc.exists) {
    throw makeHttpError(404, 'Library booking not found.');
  }
  const booking = { id: doc.id, ...doc.data() };
  const isStaff = actor.role === 'admin' || actor.role === 'lab_manager';
  if (booking.userId !== actor.id && !isStaff) {
    throw makeHttpError(403, 'You are not authorized to view this session.');
  }

  const config = await getLibraryConfig(booking.libraryId || DEFAULT_LIBRARY_ID);
  const extHistory = Array.isArray(booking.extensionHistory) ? booking.extensionHistory : [];
  const extensionsUsed = extHistory.length;
  const maxExtensions = Number(config.maxExtensions ?? 2);
  const remainingExtensions = Math.max(0, maxExtensions - extensionsUsed);
  const isRapid = Boolean(booking.isRapidTest && booking.testPolicySnapshot);
  const extensionOptionsMinutes = isRapid
    ? (Array.isArray(booking.testPolicySnapshot.extensionOptionsMinutes) ? booking.testPolicySnapshot.extensionOptionsMinutes : [1, 2, 5])
    : [Number(config.extensionMinutes || 30)];
  const extensionMinutes = isRapid ? Number(extensionOptionsMinutes[1] || extensionOptionsMinutes[0] || 2) : Number(config.extensionMinutes || 30);
  const maxTotalSessionMinutes = isRapid
    ? Math.max(Number(config.testingMode?.maxDurationMinutes || 10) + maxExtensions * 5, 30)
    : Number(config.maxTotalSessionMinutes || (config.maxDurationMinutes + maxExtensions * extensionMinutes));

  const isPhysicallyInside =
    booking.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN ||
    booking.status === LIBRARY_BOOKING_STATUSES.OVERSTAY;

  const remainingSeconds = isPhysicallyInside
    ? Math.max(0, Math.floor((booking.endMs - nowMs) / 1000))
    : 0;

  const overstayGraceMs = isRapid
    ? Number(booking.testPolicySnapshot.overstayGraceSeconds ?? 10) * 1000
    : Number(config.overstayGraceMinutes ?? 10) * 60000;
  const isExpired = isPhysicallyInside && nowMs >= booking.endMs;
  const isOverstay =
    booking.status === LIBRARY_BOOKING_STATUSES.OVERSTAY ||
    (booking.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN && nowMs >= booking.endMs + overstayGraceMs);
  const overstayMinutes = isExpired ? Math.floor((nowMs - booking.endMs) / 60000) : 0;

  let expiryWarning = null;
  if (isOverstay) expiryWarning = 'OVERSTAY';
  else if (isExpired) expiryWarning = 'EXPIRED';
  else if (isPhysicallyInside && remainingSeconds <= (isRapid ? 30 : 300)) expiryWarning = '5_MIN';
  else if (isPhysicallyInside && remainingSeconds <= (isRapid ? 60 : 900)) expiryWarning = '15_MIN';

  let canExtend = true;
  let extendDisabledReason = null;
  if (!isPhysicallyInside) {
    canExtend = false;
    extendDisabledReason = `Cannot extend booking in status "${booking.status}".`;
  } else if (remainingExtensions <= 0) {
    canExtend = false;
    extendDisabledReason = `Maximum extensions (${maxExtensions}) reached.`;
  } else if (booking.durationMinutes + extensionMinutes > maxTotalSessionMinutes) {
    canExtend = false;
    extendDisabledReason = `Maximum total session duration (${maxTotalSessionMinutes} min) reached.`;
  } else if (!(isRapid && booking.testPolicySnapshot.allowOutsideOperatingHours !== false)) {
    const proposedEndMs = booking.endMs + extensionMinutes * 60000;
    const endParts = getKolkataParts(new Date(proposedEndMs));
    const closeMin = parseTimeToMinutes(config.closingTime);
    if (endParts.date !== booking.date || endParts.minutesOfDay > closeMin) {
      canExtend = false;
      extendDisabledReason = `Extension would exceed library closing time (${config.closingTime} IST).`;
    }
  }

  return {
    serverNow: new Date(nowMs).toISOString(),
    serverNowMs: nowMs,
    booking,
    originalEndTime: booking.originalEndTime || booking.endTime,
    effectiveEndTime: booking.endTime,
    remainingSeconds,
    isExpired,
    isOverstay,
    overstayMinutes,
    expiryWarning,
    physicalPresenceStatus: isPhysicallyInside ? 'INSIDE' : 'NOT_INSIDE',
    extensionsUsed,
    maxExtensions,
    remainingExtensions,
    extensionMinutes,
    extensionOptionsMinutes,
    extensionHistory: extHistory,
    canExtend,
    extendDisabledReason,
    proposedNewEndTime: canExtend ? new Date(booking.endMs + extensionMinutes * 60000).toISOString() : null
  };
}

/**
 * Transactionally extends an active CHECKED_IN or OVERSTAY session.
 */
async function extendLibraryBooking(bookingId, actor, { idempotencyKey = null, extensionMinutes: requestedExtMinutes = null } = {}, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const isStaff = actor.role === 'admin' || actor.role === 'lab_manager';

  const txResult = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings, slots, logs } = sCols(transaction);
    const bookingRef = bookings.doc(bookingId);
    const bookingDoc = await transaction.get(bookingRef);
    if (!bookingDoc.exists) {
      throw makeHttpError(404, 'Library booking not found.');
    }

    const booking = { id: bookingDoc.id, ...bookingDoc.data() };
    if (booking.userId !== actor.id && !isStaff) {
      throw makeHttpError(403, 'You are not authorized to extend this session.');
    }

    const extHistory = Array.isArray(booking.extensionHistory) ? booking.extensionHistory : [];
    if (idempotencyKey) {
      const existingExt = extHistory.find((e) => e.idempotencyKey === idempotencyKey);
      if (existingExt) {
        return { booking, idempotent: true, extension: existingExt };
      }
    }

    if (
      booking.status !== LIBRARY_BOOKING_STATUSES.CHECKED_IN &&
      booking.status !== LIBRARY_BOOKING_STATUSES.OVERSTAY
    ) {
      throw makeHttpError(409, `Only active checked-in or overstay sessions can be extended (current status: ${booking.status}).`);
    }

    const libraryId = booking.libraryId || DEFAULT_LIBRARY_ID;
    const configDoc = await transaction.get(configCol.doc(libraryId));
    const config = configDoc.exists
      ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data() }
      : DEFAULT_LIBRARY_CONFIG;

    if (!config.isOpen) {
      throw makeHttpError(409, 'Library is closed; extensions are unavailable.');
    }

    const maxExtensions = Number(config.maxExtensions ?? 2);
    if (extHistory.length >= maxExtensions) {
      throw makeHttpError(409, `Maximum number of extensions (${maxExtensions}) reached.`);
    }

    const isRapid = Boolean(booking.isRapidTest && booking.testPolicySnapshot);
    const allowedRapidExts = Array.isArray(booking.testPolicySnapshot?.extensionOptionsMinutes)
      ? booking.testPolicySnapshot.extensionOptionsMinutes.map(Number)
      : [1, 2, 5];

    const extMinutes = isRapid
      ? Number(requestedExtMinutes || allowedRapidExts[1] || allowedRapidExts[0] || 2)
      : Number(config.extensionMinutes ?? 30);

    if (isRapid) {
      if (!allowedRapidExts.includes(extMinutes)) {
        throw makeHttpError(400, `Demo extension must be one of: ${allowedRapidExts.join(', ')} minutes.`);
      }
    } else if (extMinutes <= 0 || extMinutes % BUCKET_MINUTES !== 0) {
      throw makeHttpError(400, 'Invalid configured extension duration.');
    }

    const maxTotalSessionMinutes = isRapid
      ? Math.max(Number(config.testingMode?.maxDurationMinutes || 10) + maxExtensions * 5, 30)
      : Number(config.maxTotalSessionMinutes || (config.maxDurationMinutes + maxExtensions * extMinutes));
    const newDurationMinutes = booking.durationMinutes + extMinutes;
    if (newDurationMinutes > maxTotalSessionMinutes) {
      throw makeHttpError(409, `Extension exceeds maximum total session duration (${maxTotalSessionMinutes} min).`);
    }

    const newEndMs = booking.endMs + extMinutes * 60000;
    if (!(isRapid && booking.testPolicySnapshot?.allowOutsideOperatingHours !== false)) {
      const endParts = getKolkataParts(new Date(newEndMs));
      const closeMin = parseTimeToMinutes(config.closingTime);
      if (endParts.date !== booking.date || endParts.minutesOfDay > closeMin) {
        throw makeHttpError(409, `Cannot extend session past library closing time (${config.closingTime} IST).`);
      }
    }

    // Check & allocate only genuinely NEW capacity buckets beyond existing [booking.startMs, booking.endMs)
    const existingBuckets = new Set(computeBucketStarts(booking.startMs, booking.endMs));
    const addedBuckets = computeBucketStarts(booking.endMs, newEndMs).filter((bMs) => !existingBuckets.has(bMs));
    const slotRefs = addedBuckets.map((bMs) => ({
      bMs,
      ref: slots.doc(getSlotDocId(libraryId, bMs))
    }));
    const slotDocs = await Promise.all(slotRefs.map((s) => transaction.get(s.ref)));

    for (let i = 0; i < slotDocs.length; i++) {
      const data = slotDocs[i].exists ? slotDocs[i].data() : {};
      const used = Number(data.reservedCount || 0) + Number(data.occupiedCount || 0);
      if (used + 1 > config.totalCapacity) {
        throw makeHttpError(409, 'Future library capacity is full for the requested extension interval.');
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    for (let i = 0; i < slotRefs.length; i++) {
      const existing = slotDocs[i].exists ? slotDocs[i].data() : {};
      transaction.set(slotRefs[i].ref, {
        libraryId,
        bucketStartMs: slotRefs[i].bMs,
        bucketStart: new Date(slotRefs[i].bMs).toISOString(),
        bucketEnd: new Date(slotRefs[i].bMs + BUCKET_MS).toISOString(),
        reservedCount: Number(existing.reservedCount || 0),
        occupiedCount: Number(existing.occupiedCount || 0) + 1,
        updatedAt: nowIso
      }, { merge: true });
    }

    const nextRevision = Number(booking.lifecycleRevision || 0) + 1;
    const extensionRecord = {
      id: crypto.randomUUID(),
      extendedBy: actor.id,
      addedMinutes: extMinutes,
      previousEndTime: booking.endTime,
      newEndTime: new Date(newEndMs).toISOString(),
      idempotencyKey,
      createdAt: nowIso
    };

    const updatedFields = {
      originalEndTime: booking.originalEndTime || booking.endTime,
      endTime: extensionRecord.newEndTime,
      endMs: newEndMs,
      durationMinutes: newDurationMinutes,
      status: LIBRARY_BOOKING_STATUSES.CHECKED_IN,
      isSessionExpired: false,
      overstayStartedAt: null,
      lifecycleRevision: nextRevision,
      extensionHistory: [...extHistory, extensionRecord],
      updatedAt: nowIso
    };

    transaction.update(bookingRef, updatedFields);

    const updatedBooking = { ...booking, ...updatedFields };
    await scheduleSessionEndJobs(transaction, updatedBooking, config, nowMs);

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXTENDED,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: `${booking.id}_ext_r${nextRevision}`,
      payload: {
        newEndTime: updatedBooking.endTime,
        addedMinutes: extMinutes,
        extensionsUsed: updatedBooking.extensionHistory.length
      },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId,
      bookingId: booking.id,
      userId: actor.id,
      action: 'SESSION_EXTENDED',
      details: {
        addedMinutes: extMinutes,
        newEndTime: updatedBooking.endTime,
        revision: nextRevision
      },
      createdAt: nowIso
    });

    return { booking: updatedBooking, idempotent: false, extension: extensionRecord };
  });

  if (txResult && !txResult.idempotent) {
    cancelObsoleteCallNotifications(bookingId).catch(() => {});
    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_booking_updated',
        libraryId: txResult.booking.libraryId || DEFAULT_LIBRARY_ID,
        summary: { reason: 'SESSION_EXTENDED', bookingId }
      }).catch(() => {});
    } catch {
      // ignore
    }
  }
  return txResult;
}

/**
 * Staff-assisted Walk-In Registration (atomic reserve + check-in + attendance + occupancy).
 */
async function createWalkInBooking({ userId, email, durationMinutes, gateId = 'WALKIN_DESK' }, staffUser, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const { config: configCol, bookings, slots, occupancy, attendance, logs, users } = sCols();

  const config = await getLibraryConfig(DEFAULT_LIBRARY_ID);
  if (config.allowWalkIn === false) {
    throw makeHttpError(403, 'Walk-in registration is currently disabled by library policy.');
  }
  if (!config.isOpen) {
    throw makeHttpError(409, 'Library is currently closed.');
  }

  let targetUser = null;
  if (userId) {
    const uDoc = await users.doc(userId).get();
    if (uDoc.exists) targetUser = { id: uDoc.id, ...uDoc.data() };
  } else if (email) {
    const normEmail = String(email).trim().toLowerCase();
    const uSnap = await users.where('email', '==', normEmail).get();
    if (!uSnap.empty) {
      const d = uSnap.docs[0];
      targetUser = { id: d.id, ...d.data() };
    }
  }

  if (!targetUser) {
    throw makeHttpError(404, 'Student/patron account not found.');
  }
  if (targetUser.disabled === true || targetUser.status === 'disabled') {
    throw makeHttpError(403, 'Patron account is disabled.');
  }

  const dur = Number(durationMinutes);
  const allowedDurations = config.durationOptionsMinutes || [30, 60, 120, 180, 240];
  if (!Number.isFinite(dur) || !allowedDurations.includes(dur)) {
    throw makeHttpError(400, `Invalid walk-in duration. Allowed: ${allowedDurations.join(', ')} min.`);
  }

  const startMs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
  const endMs = startMs + dur * 60000;
  const startParts = getKolkataParts(new Date(startMs));
  const endParts = getKolkataParts(new Date(endMs));
  const openMin = parseTimeToMinutes(config.openingTime);
  const closeMin = parseTimeToMinutes(config.closingTime);

  if (startParts.minutesOfDay < openMin || endParts.date !== startParts.date || endParts.minutesOfDay > closeMin) {
    throw makeHttpError(400, `Walk-in session must fit within operating hours (${config.openingTime} - ${config.closingTime} IST).`);
  }

  const result = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings, slots, occupancy, attendance, logs, users } = sCols(transaction);
    const libraryId = DEFAULT_LIBRARY_ID;
    const configDoc = await transaction.get(configCol.doc(libraryId));
    const liveConfig = configDoc.exists ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data() } : config;

    const userBookingsSnap = await transaction.get(bookings.where('userId', '==', targetUser.id));
    const active = userBookingsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => ['RESERVED', 'CHECKED_IN', 'OVERSTAY'].includes(b.status));

    if (active.length >= liveConfig.maxActiveReservationsPerUser) {
      throw makeHttpError(409, 'Patron already has an active library reservation or visit.');
    }

    const occRef = occupancy.doc(libraryId);
    const occDoc = await transaction.get(occRef);
    const currentInside = occDoc.exists ? Number(occDoc.data().currentInsideCount || 0) : 0;
    if (currentInside + 1 > liveConfig.totalCapacity) {
      throw makeHttpError(409, 'Physical library capacity is full.', 'PHYSICAL_CAPACITY_EXHAUSTED');
    }

    const buckets = computeBucketStarts(startMs, endMs);
    const slotRefs = buckets.map((bMs) => ({ bMs, ref: slots.doc(getSlotDocId(libraryId, bMs)) }));
    const slotDocs = await Promise.all(slotRefs.map((s) => transaction.get(s.ref)));

    for (let i = 0; i < slotDocs.length; i++) {
      const data = slotDocs[i].exists ? slotDocs[i].data() : {};
      const used = Number(data.reservedCount || 0) + Number(data.occupiedCount || 0);
      if (used + 1 > liveConfig.totalCapacity) {
        throw makeHttpError(409, 'Interval capacity is full for walk-in duration.');
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const bookingId = crypto.randomUUID();

    for (let i = 0; i < slotRefs.length; i++) {
      const existing = slotDocs[i].exists ? slotDocs[i].data() : {};
      transaction.set(slotRefs[i].ref, {
        libraryId,
        bucketStartMs: slotRefs[i].bMs,
        bucketStart: new Date(slotRefs[i].bMs).toISOString(),
        bucketEnd: new Date(slotRefs[i].bMs + BUCKET_MS).toISOString(),
        reservedCount: Number(existing.reservedCount || 0),
        occupiedCount: Number(existing.occupiedCount || 0) + 1,
        updatedAt: nowIso
      }, { merge: true });
    }

    transaction.set(occRef, {
      libraryId,
      currentInsideCount: currentInside + 1,
      updatedAt: nowIso
    }, { merge: true });

    const booking = {
      id: bookingId,
      userId: targetUser.id,
      userName: targetUser.name || 'Patron',
      userEmail: targetUser.email || '',
      libraryId,
      date: startParts.date,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      startMs,
      endMs,
      durationMinutes: dur,
      status: LIBRARY_BOOKING_STATUSES.CHECKED_IN,
      isWalkIn: true,
      registeredByStaffId: staffUser.id,
      lifecycleRevision: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      checkInAt: nowIso,
      checkOutAt: null,
      extensionHistory: []
    };

    transaction.set(bookings.doc(bookingId), booking);
    transaction.set(attendance.doc(bookingId), {
      id: bookingId,
      bookingId,
      userId: targetUser.id,
      libraryId,
      entryTime: nowIso,
      exitTime: null,
      actualDurationMinutes: null,
      entryMethod: 'WALK_IN',
      exitMethod: null,
      entryGateId: gateId,
      exitGateId: null,
      entryOperatorId: staffUser.id,
      exitOperatorId: null,
      status: 'INSIDE',
      createdAt: nowIso,
      updatedAt: nowIso
    });

    await scheduleSessionEndJobs(transaction, booking, liveConfig, nowMs);

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_CHECKED_IN,
      recipientUserId: targetUser.id,
      bookingId,
      deduplicationKey: `${bookingId}_walkin`,
      payload: { isWalkIn: true, endTime: booking.endTime },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId,
      bookingId,
      userId: staffUser.id,
      action: 'WALK_IN_REGISTERED',
      details: { patronId: targetUser.id, durationMinutes: dur },
      createdAt: nowIso
    });

    return { booking, currentInsideCount: currentInside + 1 };
  });

  try {
    const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
    publishLibraryRealtimeEvent({
      type: 'library_occupancy_updated',
      libraryId,
      summary: { reason: 'WALK_IN_REGISTERED', currentInsideCount: result.currentInsideCount }
    }).catch(() => {});
  } catch {
    // ignore
  }

  return result;
}

/**
 * Capacity Reconciliation: detects drift between occupancy/slot counters and authoritative bookings.
 */
async function reconcileCapacity(libraryId = DEFAULT_LIBRARY_ID, staffUser, { reason = '', applyFix = false } = {}) {
  if (applyFix && (!reason || !String(reason).trim())) {
    throw makeHttpError(400, 'A documented reason is required to apply manual capacity reconciliation.');
  }

  const { bookings, slots, occupancy, logs } = sCols();
  const waitlistCol = getRepositoryCollection('library_waitlist');
  const [occDoc, bookingsSnap, slotsSnap, wlSnap] = await Promise.all([
    occupancy.doc(libraryId).get(),
    bookings.get(),
    slots.get(),
    waitlistCol.where('status', '==', 'OFFERED').get()
  ]);

  const allBookings = bookingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const insideBookings = allBookings.filter(
    (b) => b.status === LIBRARY_BOOKING_STATUSES.CHECKED_IN || b.status === LIBRARY_BOOKING_STATUSES.OVERSTAY
  );
  const reservedBookings = allBookings.filter((b) => b.status === LIBRARY_BOOKING_STATUSES.RESERVED);

  const expectedInside = insideBookings.length;
  const recordedInside = occDoc.exists ? Number(occDoc.data().currentInsideCount || 0) : 0;
  const occupancyDrift = recordedInside - expectedInside;

  // Expected bucket counts from authoritative bookings
  const expectedBuckets = new Map();
  for (const b of reservedBookings) {
    for (const bMs of computeBucketStarts(b.startMs, b.endMs)) {
      const id = getSlotDocId(libraryId, bMs);
      const cur = expectedBuckets.get(id) || { reservedCount: 0, occupiedCount: 0, bMs };
      cur.reservedCount += 1;
      expectedBuckets.set(id, cur);
    }
  }
  for (const wDoc of wlSnap.docs) {
    const w = wDoc.data();
    if (w.holdAllocated && w.startMs && w.endMs) {
      for (const bMs of computeBucketStarts(w.startMs, w.endMs)) {
        const id = getSlotDocId(libraryId, bMs);
        const cur = expectedBuckets.get(id) || { reservedCount: 0, occupiedCount: 0, bMs };
        cur.reservedCount += 1;
        expectedBuckets.set(id, cur);
      }
    }
  }
  for (const b of insideBookings) {
    for (const bMs of computeBucketStarts(b.startMs, b.endMs)) {
      const id = getSlotDocId(libraryId, bMs);
      const cur = expectedBuckets.get(id) || { reservedCount: 0, occupiedCount: 0, bMs };
      cur.occupiedCount += 1;
      expectedBuckets.set(id, cur);
    }
  }

  const slotDrifts = [];
  const seenSlotIds = new Set();
  for (const doc of slotsSnap.docs) {
    seenSlotIds.add(doc.id);
    const actual = doc.data();
    const exp = expectedBuckets.get(doc.id) || { reservedCount: 0, occupiedCount: 0 };
    if (Number(actual.reservedCount || 0) !== exp.reservedCount || Number(actual.occupiedCount || 0) !== exp.occupiedCount) {
      slotDrifts.push({
        slotId: doc.id,
        recorded: { reservedCount: Number(actual.reservedCount || 0), occupiedCount: Number(actual.occupiedCount || 0) },
        expected: { reservedCount: exp.reservedCount, occupiedCount: exp.occupiedCount }
      });
    }
  }
  for (const [id, exp] of expectedBuckets.entries()) {
    if (!seenSlotIds.has(id)) {
      slotDrifts.push({
        slotId: id,
        recorded: { reservedCount: 0, occupiedCount: 0 },
        expected: { reservedCount: exp.reservedCount, occupiedCount: exp.occupiedCount }
      });
    }
  }

  const nowIso = new Date().toISOString();
  if (applyFix && (occupancyDrift !== 0 || slotDrifts.length > 0)) {
    await runUnifiedTransaction(async (transaction) => {
      const { occupancy: txOcc, slots: txSlots, logs: txLogs } = sCols(transaction);
      if (occupancyDrift !== 0) {
        transaction.set(txOcc.doc(libraryId), {
          libraryId,
          currentInsideCount: expectedInside,
          updatedAt: nowIso
        }, { merge: true });
      }
      for (const drift of slotDrifts) {
        transaction.set(txSlots.doc(drift.slotId), {
          reservedCount: drift.expected.reservedCount,
          occupiedCount: drift.expected.occupiedCount,
          updatedAt: nowIso
        }, { merge: true });
      }
      const logId = crypto.randomUUID();
      transaction.set(txLogs.doc(logId), {
        id: logId,
        libraryId,
        bookingId: null,
        userId: staffUser.id,
        action: 'CAPACITY_RECONCILED',
        details: {
          reason: String(reason).trim(),
          previousInside: recordedInside,
          correctedInside: expectedInside,
          slotCorrectionsCount: slotDrifts.length
        },
        createdAt: nowIso
      });
    });
  }

  if (applyFix) {
    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_occupancy_updated',
        libraryId,
        summary: { reason: 'CAPACITY_RECONCILED', correctedInside: expectedInside }
      }).catch(() => {});
    } catch {
      // ignore
    }
  }

  return {
    libraryId,
    reconciled: applyFix,
    occupancy: { recorded: recordedInside, expected: expectedInside, drift: occupancyDrift },
    slotDriftsCount: slotDrifts.length,
    slotDrifts: slotDrifts.slice(0, 50),
    checkedAt: nowIso
  };
}

// ============================================
// PERSISTENT JOB HANDLERS (REGISTERED AT MODULE LOAD)
// ============================================

registerJobHandler(JOB_TYPES.NO_SHOW_CHECK, async (job, nowMs) => {
  const outcome = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings, slots, logs } = sCols(transaction);
    const bRef = bookings.doc(job.bookingId);
    const bDoc = await transaction.get(bRef);
    if (!bDoc.exists) return { cancelled: true };

    const booking = { id: bDoc.id, ...bDoc.data() };
    if ((booking.lifecycleRevision || 0) !== (job.revision || 0)) {
      return { cancelled: true };
    }
    if (booking.status !== LIBRARY_BOOKING_STATUSES.RESERVED) {
      return { cancelled: true };
    }

    const libraryId = booking.libraryId || DEFAULT_LIBRARY_ID;
    const cfgDoc = await transaction.get(configCol.doc(libraryId));
    const cfg = cfgDoc.exists ? { ...DEFAULT_LIBRARY_CONFIG, ...cfgDoc.data() } : DEFAULT_LIBRARY_CONFIG;
    const graceMs = booking.isRapidTest && booking.testPolicySnapshot
      ? Number(booking.testPolicySnapshot.entryGraceSeconds ?? 90) * 1000
      : (cfg.entryGraceMinutes ?? 15) * 60000;
    const deadlineMs = Math.min(booking.startMs + graceMs, booking.endMs);
    if (nowMs < deadlineMs) {
      return { cancelled: false };
    }

    const buckets = computeBucketStarts(booking.startMs, booking.endMs);
    const slotRefs = buckets.map((bMs) => slots.doc(getSlotDocId(libraryId, bMs)));
    const slotDocs = await Promise.all(slotRefs.map((r) => transaction.get(r)));
    const nowIso = new Date(nowMs).toISOString();

    for (let i = 0; i < slotRefs.length; i++) {
      if (slotDocs[i].exists) {
        const nextReserved = Math.max(0, Number(slotDocs[i].data().reservedCount || 0) - 1);
        transaction.update(slotRefs[i], { reservedCount: nextReserved, updatedAt: nowIso });
      }
    }

    transaction.update(bRef, {
      status: LIBRARY_BOOKING_STATUSES.NO_SHOW,
      noShowMarkedAt: nowIso,
      updatedAt: nowIso
    });

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_NO_SHOW,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: booking.id,
      payload: { date: booking.date, startTime: booking.startTime },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId,
      bookingId: booking.id,
      userId: booking.userId,
      action: 'NO_SHOW_MARKED',
      details: { deadline: new Date(deadlineMs).toISOString() },
      createdAt: nowIso
    });

    return { markedNoShow: true, libraryId, startMs: booking.startMs, endMs: booking.endMs };
  });

  if (outcome?.markedNoShow) {
    await processWaitlistOffersForInterval(outcome.libraryId, outcome.startMs, outcome.endMs, nowMs).catch(() => {});
  }
  return outcome;
});

async function handleReminderJob(job, eventType, nowMs) {
  const { bookings } = sCols();
  const txResult = await runUnifiedTransaction(async (transaction) => {
    const { bookings } = sCols(transaction);
    const bDoc = await transaction.get(bookings.doc(job.bookingId));
    if (!bDoc.exists) return { cancelled: true };
    const booking = { id: bDoc.id, ...bDoc.data() };
    if ((booking.lifecycleRevision || 0) !== (job.revision || 0)) return { cancelled: true };
    if (booking.status !== LIBRARY_BOOKING_STATUSES.CHECKED_IN) return { cancelled: true };

    await enqueueOutboxEvent(transaction, {
      eventType,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: `${booking.id}_r${job.revision || 0}`,
      payload: { endTime: booking.endTime, revision: booking.lifecycleRevision || 0 },
      nowIso: new Date(nowMs).toISOString()
    });
    return { completed: true };
  });
}

registerJobHandler(JOB_TYPES.SESSION_ENDING_15_MIN, (job, nowMs) =>
  handleReminderJob(job, NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_15_MIN, nowMs)
);

registerJobHandler(JOB_TYPES.SESSION_ENDING_5_MIN, (job, nowMs) =>
  handleReminderJob(job, NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_5_MIN, nowMs)
);

registerJobHandler(JOB_TYPES.SESSION_END, async (job, nowMs) => {
  const txResult = await runUnifiedTransaction(async (transaction) => {
    const { bookings, logs } = sCols(transaction);
    const bRef = bookings.doc(job.bookingId);
    const bDoc = await transaction.get(bRef);
    if (!bDoc.exists) return { cancelled: true };
    const booking = { id: bDoc.id, ...bDoc.data() };
    if ((booking.lifecycleRevision || 0) !== (job.revision || 0)) return { cancelled: true };
    if (booking.status !== LIBRARY_BOOKING_STATUSES.CHECKED_IN) return { cancelled: true };
    if (nowMs < booking.endMs) return { cancelled: false };

    const nowIso = new Date(nowMs).toISOString();
    // Mark session expired while keeping physical CHECKED_IN presence intact
    transaction.update(bRef, {
      isSessionExpired: true,
      sessionExpiredAt: nowIso,
      updatedAt: nowIso
    });

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXPIRED,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: `${booking.id}_r${job.revision || 0}`,
      payload: {
        endTime: booking.endTime,
        isRapidTest: Boolean(booking.isRapidTest),
        suppressEmail: Boolean(booking.isRapidTest && booking.testPolicySnapshot?.suppressExternalEmails !== false)
      },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId: booking.libraryId || DEFAULT_LIBRARY_ID,
      bookingId: booking.id,
      userId: booking.userId,
      action: 'SESSION_EXPIRED',
      details: { endTime: booking.endTime },
      createdAt: nowIso
    });

    return { completed: true };
  });
  if (txResult?.completed && !txResult?.cancelled) {
    try {
      const { invalidateOccupancyCache } = require('./libraryRealtimeService');
      invalidateOccupancyCache(job.libraryId || DEFAULT_LIBRARY_ID);
    } catch {
      // Ignore cache invalidation error
    }
  }
});

registerJobHandler(JOB_TYPES.OVERSTAY_CHECK, async (job, nowMs) => {
  const txResult = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings, logs } = sCols(transaction);
    const bRef = bookings.doc(job.bookingId);
    const bDoc = await transaction.get(bRef);
    if (!bDoc.exists) return { cancelled: true };
    const booking = { id: bDoc.id, ...bDoc.data() };
    if ((booking.lifecycleRevision || 0) !== (job.revision || 0)) return { cancelled: true };
    if (booking.status !== LIBRARY_BOOKING_STATUSES.CHECKED_IN) return { cancelled: true };

    const libraryId = booking.libraryId || DEFAULT_LIBRARY_ID;
    const cfgDoc = await transaction.get(configCol.doc(libraryId));
    const cfg = cfgDoc.exists ? { ...DEFAULT_LIBRARY_CONFIG, ...cfgDoc.data() } : DEFAULT_LIBRARY_CONFIG;
    const overstayGraceMs = booking.isRapidTest && booking.testPolicySnapshot
      ? Number(booking.testPolicySnapshot.overstayGraceSeconds ?? 10) * 1000
      : (cfg.overstayGraceMinutes ?? 10) * 60000;
    const overstayMs = booking.endMs + overstayGraceMs;
    if (nowMs < overstayMs) return { cancelled: false };

    const nowIso = new Date(nowMs).toISOString();
    transaction.update(bRef, {
      status: LIBRARY_BOOKING_STATUSES.OVERSTAY,
      isSessionExpired: true,
      overstayStartedAt: nowIso,
      updatedAt: nowIso
    });

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_OVERSTAY_DETECTED,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: `${booking.id}_r${job.revision || 0}`,
      payload: {
        overstayStartedAt: nowIso,
        endTime: booking.endTime,
        isRapidTest: Boolean(booking.isRapidTest),
        suppressEmail: Boolean(booking.isRapidTest && booking.testPolicySnapshot?.suppressExternalEmails !== false),
        prepareSimulatedVoiceCallInStage2D: true
      },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId,
      bookingId: booking.id,
      userId: booking.userId,
      action: 'OVERSTAY_DETECTED',
      details: { endTime: booking.endTime },
      createdAt: nowIso
    });

    return { completed: true };
  });
  if (txResult?.completed && !txResult?.cancelled) {
    try {
      const { invalidateOccupancyCache } = require('./libraryRealtimeService');
      invalidateOccupancyCache(job.libraryId || DEFAULT_LIBRARY_ID);
    } catch {
      // Ignore cache invalidation error
    }
  }
});

module.exports = {
  ALLOWED_TRANSITIONS,
  isValidTransition,
  getSessionDetails,
  extendLibraryBooking,
  createWalkInBooking,
  reconcileCapacity
};
