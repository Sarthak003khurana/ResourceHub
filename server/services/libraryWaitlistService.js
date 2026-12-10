// ============================================
// LIBRARYWAITLISTSERVICE.JS - Stage 2C Dedicated Library Waitlist
// FIFO waitlist with transactional capacity holds, 10-min offers,
// expiry cascade, and strict student privacy.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const {
  DEFAULT_LIBRARY_ID,
  BUCKET_MS,
  DEFAULT_LIBRARY_CONFIG,
  LIBRARY_BOOKING_STATUSES,
  resolveAndValidateInterval,
  computeBucketStarts,
  getSlotDocId,
  getLibraryConfig
} = require('./libraryService');
const {
  JOB_TYPES,
  scheduleJob,
  scheduleBookingLifecycleJobs,
  registerJobHandler
} = require('./librarySchedulerService');
const {
  NOTIFICATION_EVENT_TYPES,
  enqueueOutboxEvent
} = require('./notificationOutboxService');

const WAITLIST_COLLECTION = 'library_waitlist';
const WAITLIST_STATUSES = Object.freeze({
  WAITING: 'WAITING',
  OFFERED: 'OFFERED',
  ACCEPTED: 'ACCEPTED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED'
});

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function wlCols(tx = null) {
  const opts = tx && tx._db
    ? { forceDb: tx._db, session: tx._session || null }
    : {};
  return {
    config: getRepositoryCollection('library_config', opts),
    waitlist: getRepositoryCollection(WAITLIST_COLLECTION, opts),
    bookings: getRepositoryCollection('library_bookings', opts),
    slots: getRepositoryCollection('library_capacity_slots', opts),
    logs: getRepositoryCollection('library_activity_logs', opts)
  };
}

async function joinWaitlist(payload, user, options = {}) {
  const libraryId = payload.libraryId || DEFAULT_LIBRARY_ID;
  const config = await getLibraryConfig(libraryId);

  const parsed = resolveAndValidateInterval(payload, config, {
    allowClosed: false,
    allowPast: false,
    nowMs: options.nowMs
  });
  if (!parsed.valid) {
    throw makeHttpError(parsed.statusCode, parsed.message);
  }

  const { waitlist } = wlCols();
  const existingSnap = await waitlist.where('userId', '==', user.id).get();
  const duplicate = existingSnap.docs.find((d) => {
    const data = d.data();
    return (
      (data.status === WAITLIST_STATUSES.WAITING || data.status === WAITLIST_STATUSES.OFFERED) &&
      data.startMs === parsed.startMs &&
      data.endMs === parsed.endMs
    );
  });

  if (duplicate) {
    throw makeHttpError(409, 'You are already on the library waitlist for this exact interval.', 'DUPLICATE_WAITLIST');
  }

  const nowIso = new Date(options.nowMs || Date.now()).toISOString();
  const id = crypto.randomUUID();
  const entry = {
    id,
    userId: user.id,
    userName: user.name || 'Patron',
    userEmail: user.email || '',
    libraryId,
    date: parsed.date,
    startTime: parsed.start.toISOString(),
    endTime: parsed.end.toISOString(),
    startMs: parsed.startMs,
    endMs: parsed.endMs,
    durationMinutes: parsed.durationMinutes,
    status: WAITLIST_STATUSES.WAITING,
    offerExpiresAt: null,
    offerExpiresAtMs: null,
    holdAllocated: false,
    acceptedBookingId: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await waitlist.doc(id).set(entry);
  return entry;
}

async function getStudentWaitlist(userId) {
  const { waitlist } = wlCols();
  const allSnap = await waitlist.get();
  const allEntries = allSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Compute FIFO queue position per slot interval among WAITING entries
  const waitingSorted = allEntries
    .filter((e) => e.status === WAITLIST_STATUSES.WAITING)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const posById = new Map();
  const countByInterval = new Map();
  for (const w of waitingSorted) {
    const key = `${w.libraryId}:${w.startMs}:${w.endMs}`;
    const pos = (countByInterval.get(key) || 0) + 1;
    countByInterval.set(key, pos);
    posById.set(w.id, pos);
  }

  return allEntries
    .filter((e) => e.userId === userId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((e) => ({
      ...e,
      queuePosition: e.status === WAITLIST_STATUSES.WAITING ? (posById.get(e.id) || null) : null
    }));
}

async function getAdminWaitlist(query = {}) {
  const { waitlist } = wlCols();
  const snap = await waitlist.get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (query.status) {
    const st = String(query.status).toUpperCase();
    list = list.filter((w) => w.status === st);
  }
  list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  return list;
}

async function releaseHoldAndOfferNext(libraryId, startMs, endMs, nowMs = Date.now()) {
  await processWaitlistOffersForInterval(libraryId, startMs, endMs, nowMs);
}

/**
 * Attempts to allocate a time-limited capacity hold for the oldest eligible WAITING entry
 * overlapping [intervalStartMs, intervalEndMs).
 */
async function processWaitlistOffersForInterval(libraryId, intervalStartMs, intervalEndMs, nowMs = Date.now()) {
  const { config: configCol, waitlist, slots } = wlCols();
  const configDoc = await configCol.doc(libraryId).get();
  const config = configDoc.exists
    ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data() }
    : DEFAULT_LIBRARY_CONFIG;

  if (!config.isOpen) return null;

  const snap = await waitlist.where('status', '==', WAITLIST_STATUSES.WAITING).get();
  const candidates = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter(
      (w) =>
        w.libraryId === libraryId &&
        w.startMs >= nowMs &&
        w.startMs < intervalEndMs &&
        intervalStartMs < w.endMs
    )
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  for (const candidate of candidates) {
    const offered = await runUnifiedTransaction(async (transaction) => {
      const { waitlist: txWaitlist, slots: txSlots, logs: txLogs } = wlCols(transaction);
      const wlRef = txWaitlist.doc(candidate.id);
      const freshDoc = await transaction.get(wlRef);
      if (!freshDoc.exists || freshDoc.data().status !== WAITLIST_STATUSES.WAITING) {
        return null;
      }

      const buckets = computeBucketStarts(candidate.startMs, candidate.endMs);
      const slotRefs = buckets.map((bMs) => ({
        bMs,
        ref: slots.doc(getSlotDocId(libraryId, bMs))
      }));
      const slotDocs = await Promise.all(slotRefs.map((s) => transaction.get(s.ref)));

      for (let i = 0; i < slotDocs.length; i++) {
        const data = slotDocs[i].exists ? slotDocs[i].data() : {};
        const used = Number(data.reservedCount || 0) + Number(data.occupiedCount || 0);
        if (used + 1 > config.totalCapacity) {
          return null;
        }
      }

      const nowIso = new Date(nowMs).toISOString();
      const offerValidMin = Number(config.waitlistOfferValidityMinutes || 10);
      const offerExpiresAtMs = nowMs + offerValidMin * 60000;

      for (let i = 0; i < slotRefs.length; i++) {
        const existing = slotDocs[i].exists ? slotDocs[i].data() : {};
        transaction.set(slotRefs[i].ref, {
          libraryId,
          bucketStartMs: slotRefs[i].bMs,
          bucketStart: new Date(slotRefs[i].bMs).toISOString(),
          bucketEnd: new Date(slotRefs[i].bMs + BUCKET_MS).toISOString(),
          reservedCount: Number(existing.reservedCount || 0) + 1,
          occupiedCount: Number(existing.occupiedCount || 0),
          updatedAt: nowIso
        }, { merge: true });
      }

      const patch = {
        status: WAITLIST_STATUSES.OFFERED,
        offerExpiresAtMs,
        offerExpiresAt: new Date(offerExpiresAtMs).toISOString(),
        holdAllocated: true,
        updatedAt: nowIso
      };
      transaction.update(wlRef, patch);

      await scheduleJob(transaction, {
        jobType: JOB_TYPES.WAITLIST_OFFER_EXPIRY,
        waitlistId: candidate.id,
        libraryId,
        scheduledAtMs: offerExpiresAtMs,
        revision: 0,
        nowMs
      });

      await enqueueOutboxEvent(transaction, {
        eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_WAITLIST_OFFERED,
        recipientUserId: candidate.userId,
        waitlistId: candidate.id,
        deduplicationKey: `${candidate.id}_offered`,
        payload: {
          date: candidate.date,
          startTime: candidate.startTime,
          endTime: candidate.endTime,
          offerExpiresAt: patch.offerExpiresAt
        },
        nowIso
      });

      return { ...candidate, ...patch };
    });

    if (offered) return offered;
  }

  return null;
}

async function acceptWaitlistOffer(waitlistId, user, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const { config: configCol, waitlist, bookings, logs } = wlCols();

  const result = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, waitlist, bookings, logs } = wlCols(transaction);
    const wlRef = waitlist.doc(waitlistId);
    const wlDoc = await transaction.get(wlRef);
    if (!wlDoc.exists) {
      throw makeHttpError(404, 'Waitlist entry not found.');
    }

    const entry = { id: wlDoc.id, ...wlDoc.data() };
    if (entry.userId !== user.id) {
      throw makeHttpError(403, 'You are not authorized to accept this waitlist offer.');
    }

    if (entry.status === WAITLIST_STATUSES.ACCEPTED && entry.acceptedBookingId) {
      const existingBk = await transaction.get(bookings.doc(entry.acceptedBookingId));
      return {
        waitlistEntry: entry,
        booking: existingBk.exists ? { id: existingBk.id, ...existingBk.data() } : null,
        idempotent: true
      };
    }

    if (entry.status !== WAITLIST_STATUSES.OFFERED) {
      throw makeHttpError(409, `Cannot accept waitlist entry in status "${entry.status}".`);
    }

    if (nowMs > entry.offerExpiresAtMs) {
      throw makeHttpError(409, 'This waitlist offer has expired.');
    }

    const configDoc = await transaction.get(configCol.doc(entry.libraryId || DEFAULT_LIBRARY_ID));
    const config = configDoc.exists
      ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data() }
      : DEFAULT_LIBRARY_CONFIG;

    // Verify user active booking limit & overlap
    const userBookingsSnap = await transaction.get(bookings.where('userId', '==', user.id));
    const active = userBookingsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => ['RESERVED', 'CHECKED_IN', 'OVERSTAY'].includes(b.status));

    if (active.some((b) => b.startMs < entry.endMs && entry.startMs < b.endMs)) {
      throw makeHttpError(409, 'You already have an overlapping active library reservation.');
    }
    if (active.length >= config.maxActiveReservationsPerUser) {
      throw makeHttpError(409, `Maximum active reservations (${config.maxActiveReservationsPerUser}) reached.`);
    }

    // Convert the held capacity directly into a RESERVED booking (zero double-allocation!)
    const nowIso = new Date(nowMs).toISOString();
    const bookingId = crypto.randomUUID();
    const booking = {
      id: bookingId,
      userId: entry.userId,
      userName: entry.userName,
      userEmail: entry.userEmail,
      libraryId: entry.libraryId,
      date: entry.date,
      startTime: entry.startTime,
      endTime: entry.endTime,
      startMs: entry.startMs,
      endMs: entry.endMs,
      durationMinutes: entry.durationMinutes,
      status: LIBRARY_BOOKING_STATUSES.RESERVED,
      lifecycleRevision: 0,
      idempotencyKey: `waitlist_${entry.id}`,
      fromWaitlistId: entry.id,
      createdAt: nowIso,
      updatedAt: nowIso,
      cancelledAt: null,
      cancelledBy: null,
      cancellationReason: null,
      checkInAt: null,
      checkOutAt: null,
      extensionHistory: [],
      passToken: null
    };

    transaction.set(bookings.doc(bookingId), booking);
    transaction.update(wlRef, {
      status: WAITLIST_STATUSES.ACCEPTED,
      acceptedBookingId: bookingId,
      updatedAt: nowIso
    });

    await scheduleBookingLifecycleJobs(transaction, booking, config, nowMs);

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_BOOKING_CONFIRMED,
      recipientUserId: entry.userId,
      bookingId,
      waitlistId: entry.id,
      deduplicationKey: bookingId,
      payload: { date: booking.date, startTime: booking.startTime, endTime: booking.endTime },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logs.doc(logId), {
      id: logId,
      libraryId: entry.libraryId,
      bookingId,
      userId: entry.userId,
      action: 'WAITLIST_OFFER_ACCEPTED',
      details: { waitlistId: entry.id },
      createdAt: nowIso
    });

    return { waitlistEntry: { ...entry, status: WAITLIST_STATUSES.ACCEPTED, acceptedBookingId: bookingId }, booking, idempotent: false };
  });

  return result;
}

async function releaseWaitlistHold(waitlistId, actor, targetStatus, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const { waitlist, slots } = wlCols();
  const isStaff = actor && (actor.role === 'admin' || actor.role === 'lab_manager');

  const released = await runUnifiedTransaction(async (transaction) => {
    const { waitlist, slots } = wlCols(transaction);
    const wlRef = waitlist.doc(waitlistId);
    const wlDoc = await transaction.get(wlRef);
    if (!wlDoc.exists) {
      throw makeHttpError(404, 'Waitlist entry not found.');
    }

    const entry = { id: wlDoc.id, ...wlDoc.data() };
    if (actor && entry.userId !== actor.id && !isStaff) {
      throw makeHttpError(403, 'You are not authorized to modify this waitlist entry.');
    }

    if (entry.status === WAITLIST_STATUSES.CANCELLED || entry.status === WAITLIST_STATUSES.EXPIRED) {
      return { entry, releasedHold: false };
    }
    if (entry.status === WAITLIST_STATUSES.ACCEPTED) {
      throw makeHttpError(409, 'Waitlist offer has already been accepted.');
    }

    const nowIso = new Date(nowMs).toISOString();
    let releasedHold = false;

    if (entry.status === WAITLIST_STATUSES.OFFERED && entry.holdAllocated) {
      const buckets = computeBucketStarts(entry.startMs, entry.endMs);
      const slotRefs = buckets.map((bMs) => slots.doc(getSlotDocId(entry.libraryId, bMs)));
      const slotDocs = await Promise.all(slotRefs.map((r) => transaction.get(r)));
      for (let i = 0; i < slotRefs.length; i++) {
        if (slotDocs[i].exists) {
          const nextReserved = Math.max(0, Number(slotDocs[i].data().reservedCount || 0) - 1);
          transaction.update(slotRefs[i], { reservedCount: nextReserved, updatedAt: nowIso });
        }
      }
      releasedHold = true;
    }

    transaction.update(wlRef, {
      status: targetStatus,
      holdAllocated: false,
      updatedAt: nowIso
    });

    if (targetStatus === WAITLIST_STATUSES.EXPIRED) {
      await enqueueOutboxEvent(transaction, {
        eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_WAITLIST_OFFER_EXPIRED,
        recipientUserId: entry.userId,
        waitlistId: entry.id,
        deduplicationKey: `${entry.id}_expired`,
        payload: { date: entry.date, startTime: entry.startTime },
        nowIso
      });
    }

    return { entry: { ...entry, status: targetStatus, holdAllocated: false }, releasedHold };
  });

  if (released.releasedHold) {
    await releaseHoldAndOfferNext(
      released.entry.libraryId,
      released.entry.startMs,
      released.entry.endMs,
      nowMs
    );
  }

  return released.entry;
}

registerJobHandler(JOB_TYPES.WAITLIST_OFFER_EXPIRY, async (job, nowMs) => {
  if (!job.waitlistId) return { cancelled: true };
  await releaseWaitlistHold(job.waitlistId, null, WAITLIST_STATUSES.EXPIRED, { nowMs });
  return { completed: true };
});

module.exports = {
  WAITLIST_COLLECTION,
  WAITLIST_STATUSES,
  joinWaitlist,
  getStudentWaitlist,
  getAdminWaitlist,
  processWaitlistOffersForInterval,
  acceptWaitlistOffer,
  releaseWaitlistHold
};
