// ============================================
// LIBRARYREALTIMESERVICE.JS - Stage 2E Live Occupancy & Multi-Instance Sync
// Authoritative live occupancy snapshot, interval availability timeline,
// bounded aggregate cache, and durable Firestore-backed SSE event bus.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const {
  DEFAULT_LIBRARY_ID,
  BUCKET_MINUTES,
  BUCKET_MS,
  DEFAULT_LIBRARY_CONFIG,
  getKolkataParts,
  parseTimeToMinutes,
  parseKolkataDateTime,
  getSlotDocId,
  getLibraryConfig
} = require('./libraryService');
const { emitSseToAll, emitSseToUser, getConnectedSseClientCount } = require('./notificationService');
const { isQuotaExhaustedError, tripQuotaCircuit, isQuotaCircuitOpen } = require('../utils/firestoreQuota');
const { getRepositoryCollection, executeWithFailover } = require('./unifiedRepository');
const { getActiveDb } = require('./databaseRouter');

const REALTIME_EVENTS_COL = 'library_realtime_events';
const INSTANCE_ID = `inst_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
const LIVE_CACHE_TTL_MS = 10000;
const TIMELINE_CACHE_TTL_MS = 10000;

const liveCache = new Map();
const timelineCache = new Map();
let tailerTimer = null;
let lastTailedMs = Date.now();

function getUtilizationBand(occupancyPct, remainingBookableCapacity) {
  if (remainingBookableCapacity <= 0 || occupancyPct >= 100) return 'FULL';
  if (occupancyPct >= 85) return 'NEARLY_FULL';
  if (occupancyPct >= 65) return 'BUSY';
  if (occupancyPct >= 35) return 'MODERATE';
  return 'LOW';
}

function invalidateOccupancyCache(libraryId = DEFAULT_LIBRARY_ID) {
  liveCache.delete(libraryId);
  for (const key of timelineCache.keys()) {
    if (key.startsWith(`${libraryId}:`)) {
      timelineCache.delete(key);
    }
  }
}

/**
 * Authoritative live occupancy snapshot.
 * Formulas:
 * - recordedPhysicalOccupancy = max(0, library_occupancy.currentInsideCount)
 * - checkedInVisits = count(bookings where status == 'CHECKED_IN')
 * - overstayingOccupants = count(bookings where status == 'OVERSTAY')
 * - reservedNotArrived = count(bookings where status == 'CONFIRMED' overlapping current 30-min bucket)
 * - activeWaitlistHolds = count(library_waitlist where status == 'OFFERED' && holdAllocated == true overlapping current bucket)
 * - physicalSpaceRemaining = max(0, totalCapacity - recordedPhysicalOccupancy)
 * - currentAllocated = max(recordedPhysicalOccupancy + reservedNotArrived + activeWaitlistHolds, currentBucket.reservedCount + currentBucket.occupiedCount)
 * - remainingBookableCapacity = max(0, totalCapacity - currentAllocated)
 */
async function getLiveOccupancySnapshot(libraryId = DEFAULT_LIBRARY_ID, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const forceRefresh = Boolean(options.forceRefresh);

  if (!forceRefresh && !options.nowMs) {
    const cached = liveCache.get(libraryId);
    if (cached && nowMs - cached.cachedAtMs <= LIVE_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const config = await getLibraryConfig(libraryId);
  const totalCapacity = Number(config.totalCapacity || DEFAULT_LIBRARY_CONFIG.totalCapacity);
  const currentBucketMs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
  const currentBucketEndMs = currentBucketMs + BUCKET_MS;
  const currentSlotId = getSlotDocId(libraryId, currentBucketMs);
  const todayStr = getKolkataParts(new Date(nowMs)).date;

  const fetchLiveDocs = async (forceDb) => {
    const occCol = getRepositoryCollection('library_occupancy', { forceDb });
    const slotsCol = getRepositoryCollection('library_capacity_slots', { forceDb });
    const bookingsCol = getRepositoryCollection('library_bookings', { forceDb });
    const waitlistCol = getRepositoryCollection('library_waitlist', { forceDb });
    return Promise.all([
      occCol.doc(libraryId).get(),
      slotsCol.doc(currentSlotId).get(),
      bookingsCol.where('status', 'in', ['RESERVED', 'CONFIRMED', 'CHECKED_IN', 'OVERSTAY']).limit(500).get(),
      waitlistCol.where('status', '==', 'OFFERED').limit(200).get()
    ]);
  };

  let occDoc;
  let slotDoc;
  let bookingsSnap;
  let waitlistSnap;
  try {
    [occDoc, slotDoc, bookingsSnap, waitlistSnap] = await executeWithFailover(
      () => fetchLiveDocs('firestore'),
      () => fetchLiveDocs('mongodb')
    );
  } catch (err) {
    const unavailable = new Error('Live occupancy is temporarily unavailable. Please try again shortly.');
    unavailable.statusCode = 503;
    unavailable.code = 'DATABASE_UNAVAILABLE';
    unavailable.unavailable = true;
    throw unavailable;
  }

  const occData = occDoc.exists ? occDoc.data() : {};
  const slotData = slotDoc.exists ? slotDoc.data() : {};

  let checkedInVisits = 0;
  let overstayingOccupants = 0;
  let reservedNotArrived = 0;
  let upcomingReservations = 0;
  let sessionsEndingSoon = 0;

  for (const d of bookingsSnap.docs) {
    const b = d.data();
    if (b.libraryId && b.libraryId !== libraryId) continue;
    const startMs = b.startMs || (b.startTime ? new Date(b.startTime).getTime() : 0);
    const endMs = b.endMs || (b.endTime ? new Date(b.endTime).getTime() : 0);

    if (b.status === 'CHECKED_IN') {
      checkedInVisits += 1;
      if (endMs > nowMs && endMs - nowMs <= 15 * 60000) {
        sessionsEndingSoon += 1;
      }
    } else if (b.status === 'OVERSTAY') {
      overstayingOccupants += 1;
    } else if (b.status === 'RESERVED' || b.status === 'CONFIRMED') {
      if (startMs < currentBucketEndMs && endMs > currentBucketMs) {
        reservedNotArrived += 1;
      } else if (startMs >= currentBucketEndMs && getKolkataParts(new Date(startMs)).date === todayStr) {
        upcomingReservations += 1;
      }
    }
  }

  let activeWaitlistHolds = 0;
  for (const wDoc of waitlistSnap.docs) {
    const w = wDoc.data();
    if (w.libraryId && w.libraryId !== libraryId) continue;
    if (w.status === 'OFFERED' && w.holdAllocated === true) {
      const wStart = w.startMs || (w.startTime ? new Date(w.startTime).getTime() : 0);
      const wEnd = w.endMs || (w.endTime ? new Date(w.endTime).getTime() : 0);
      if (wStart < currentBucketEndMs && wEnd > currentBucketMs) {
        activeWaitlistHolds += 1;
      }
    }
  }

  const rawInside = Number(occData.currentInsideCount || 0);
  const recordedPhysicalOccupancy = Math.max(0, rawInside);
  const expectedInside = checkedInVisits + overstayingOccupants;
  const counterDriftDelta = rawInside - expectedInside;
  const counterDriftDetected = rawInside < 0 || counterDriftDelta !== 0;

  const slotAllocated = Number(slotData.reservedCount || 0) + Number(slotData.occupiedCount || 0);
  const computedAllocated = recordedPhysicalOccupancy + reservedNotArrived + activeWaitlistHolds;
  const allocatedCurrentCapacity = Math.max(slotAllocated, computedAllocated);

  const physicalSpaceRemaining = Math.max(0, totalCapacity - recordedPhysicalOccupancy);
  const remainingBookableCapacity = Math.max(0, totalCapacity - allocatedCurrentCapacity);
  const occupancyPercentage = totalCapacity > 0
    ? Math.round((recordedPhysicalOccupancy / totalCapacity) * 1000) / 10
    : 0;

  const snapshot = {
    libraryId,
    libraryName: config.libraryName || config.name || DEFAULT_LIBRARY_CONFIG.name || 'Main Smart Library',
    isOpen: config.isOpen !== false,
    openTime: config.openTime || config.openingTime || DEFAULT_LIBRARY_CONFIG.openingTime || '08:00',
    closeTime: config.closeTime || config.closingTime || DEFAULT_LIBRARY_CONFIG.closingTime || '22:00',
    totalCapacity,
    recordedPhysicalOccupancy,
    checkedInVisits,
    overstayingOccupants,
    reservedNotArrived,
    activeWaitlistHolds,
    upcomingReservations,
    sessionsEndingSoon,
    allocatedCurrentCapacity,
    physicalSpaceRemaining,
    remainingBookableCapacity,
    occupancyPercentage,
    utilizationBand: getUtilizationBand(occupancyPercentage, remainingBookableCapacity),
    counterDriftDetected,
    counterDriftDelta,
    capacityRevision: Number(occData.revision || occData.capacityRevision || 0),
    serverTimestamp: new Date(nowMs).toISOString(),
    serverTimestampMs: nowMs,
    dataFreshnessNote: 'Recorded occupancy reflects verified digital gate check-in and check-out events.'
  };

  if (!options.nowMs) {
    liveCache.set(libraryId, { cachedAtMs: nowMs, data: snapshot });
  }
  return snapshot;
}

/**
 * Returns 30-minute availability slots for a given Asia/Kolkata date.
 */
async function getAvailabilityTimeline(dateStr, libraryId = DEFAULT_LIBRARY_ID, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const targetDate = dateStr || getKolkataParts(new Date(nowMs)).date;
  const cacheKey = `${libraryId}:${targetDate}`;

  if (!options.forceRefresh && !options.nowMs) {
    const cached = timelineCache.get(cacheKey);
    if (cached && nowMs - cached.cachedAtMs <= TIMELINE_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const config = await getLibraryConfig(libraryId);
  const totalCapacity = Number(config.totalCapacity || DEFAULT_LIBRARY_CONFIG.totalCapacity);

  const openMin = parseTimeToMinutes(config.openTime || '07:00');
  const closeMin = parseTimeToMinutes(config.closeTime || '22:00');
  const dayStartMs = parseKolkataDateTime(targetDate, '00:00').getTime();

  const slotIds = [];
  const meta = [];
  for (let m = openMin; m < closeMin; m += BUCKET_MINUTES) {
    const bMs = dayStartMs + m * 60000;
    slotIds.push({ bMs, docId: getSlotDocId(libraryId, bMs) });
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    meta.push({ bMs, label: `${hh}:${mm}` });
  }

  let slotDocs;
  try {
    slotDocs = await executeWithFailover(
      () => {
        const slotsCol = getRepositoryCollection('library_capacity_slots', { forceDb: 'firestore' });
        return Promise.all(slotIds.map((s) => slotsCol.doc(s.docId).get()));
      },
      () => {
        const slotsCol = getRepositoryCollection('library_capacity_slots', { forceDb: 'mongodb' });
        return Promise.all(slotIds.map((s) => slotsCol.doc(s.docId).get()));
      }
    );
  } catch (err) {
    const unavailable = new Error('Availability timeline is temporarily unavailable. Please try again shortly.');
    unavailable.statusCode = 503;
    unavailable.code = 'DATABASE_UNAVAILABLE';
    unavailable.unavailable = true;
    throw unavailable;
  }

  const slots = meta.map((mItem, idx) => {
    const d = slotDocs[idx].exists ? slotDocs[idx].data() : {};
    const reservedCount = Number(d.reservedCount || 0);
    const occupiedCount = Number(d.occupiedCount || 0);
    const allocated = reservedCount + occupiedCount;
    const availableToBook = Math.max(0, totalCapacity - allocated);
    const utilizationPct = totalCapacity > 0 ? Math.round((allocated / totalCapacity) * 1000) / 10 : 0;
    return {
      bucketStart: new Date(mItem.bMs).toISOString(),
      bucketEnd: new Date(mItem.bMs + BUCKET_MS).toISOString(),
      label: mItem.label,
      reservedCount,
      occupiedCount,
      allocated,
      availableToBook,
      utilizationPct,
      band: getUtilizationBand(utilizationPct, availableToBook),
      isPast: mItem.bMs + BUCKET_MS <= nowMs
    };
  });

  const timelinePayload = {
    libraryId,
    date: targetDate,
    isOpen: config.isOpen !== false,
    totalCapacity,
    slots,
    serverTimestamp: new Date(nowMs).toISOString()
  };
  if (!options.nowMs) {
    timelineCache.set(cacheKey, { cachedAtMs: nowMs, data: timelinePayload });
  }
  return timelinePayload;
}

/**
 * Publishes a library real-time event locally via SSE and durably to Firestore
 * for multi-instance relay & reconnection backfill.
 */
async function publishLibraryRealtimeEvent({
  type = 'library_occupancy_updated',
  libraryId = DEFAULT_LIBRARY_ID,
  summary = {},
  targetUserId = null,
  staffOnly = false,
  nowMs = Date.now()
}) {
  invalidateOccupancyCache(libraryId);

  const eventId = `lrt_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
  const eventDoc = {
    id: eventId,
    type,
    libraryId,
    summary,
    targetUserId,
    staffOnly: Boolean(staffOnly),
    originInstanceId: INSTANCE_ID,
    createdAtMs: nowMs,
    createdAt: new Date(nowMs).toISOString()
  };

  try {
    await executeWithFailover(
      () => getRepositoryCollection(REALTIME_EVENTS_COL, { forceDb: 'firestore' }).doc(eventId).set(eventDoc),
      () => getRepositoryCollection(REALTIME_EVENTS_COL, { forceDb: 'mongodb' }).doc(eventId).set(eventDoc)
    );
  } catch {
    // Non-fatal in mocked or offline contexts
  }

  if (targetUserId) {
    emitSseToUser(targetUserId, type, eventDoc);
  } else {
    emitSseToAll(type, eventDoc, staffOnly ? { roles: ['admin', 'lab_manager'] } : {});
  }

  return eventDoc;
}

async function getRealtimeBackfill(sinceMs = 0, userRole = 'student') {
  const snap = await executeWithFailover(
    () => getRepositoryCollection(REALTIME_EVENTS_COL, { forceDb: 'firestore' }).orderBy('createdAtMs', 'desc').limit(40).get(),
    () => getRepositoryCollection(REALTIME_EVENTS_COL, { forceDb: 'mongodb' }).orderBy('createdAtMs', 'desc').limit(40).get()
  );
  const isStaff = userRole === 'admin' || userRole === 'lab_manager';
  return snap.docs
    .map((d) => d.data())
    .filter((ev) => ev.createdAtMs > Number(sinceMs || 0) && (!ev.staffOnly || isStaff))
    .reverse();
}

function startRealtimeSyncTailer({ intervalMs = 15000 } = {}) {
  if (tailerTimer) return;
  lastTailedMs = Date.now();
  tailerTimer = setInterval(async () => {
    if (getActiveDb() === 'mongodb' || isQuotaCircuitOpen() || getConnectedSseClientCount() === 0) {
      return;
    }
    try {
      const snap = await firestore
        .collection(REALTIME_EVENTS_COL)
        .orderBy('createdAtMs', 'desc')
        .limit(25)
        .get();
      const fresh = snap.docs
        .map((d) => d.data())
        .filter((ev) => ev.createdAtMs > lastTailedMs && ev.originInstanceId !== INSTANCE_ID)
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      for (const ev of fresh) {
        invalidateOccupancyCache(ev.libraryId || DEFAULT_LIBRARY_ID);
        if (ev.targetUserId) {
          emitSseToUser(ev.targetUserId, ev.type, ev);
        } else {
          emitSseToAll(ev.type, ev, ev.staffOnly ? { roles: ['admin', 'lab_manager'] } : {});
        }
        if (ev.createdAtMs > lastTailedMs) lastTailedMs = ev.createdAtMs;
      }
    } catch (err) {
      if (isQuotaExhaustedError(err)) {
        tripQuotaCircuit(err);
      }
    }
  }, intervalMs);
  if (typeof tailerTimer.unref === 'function') tailerTimer.unref();
}

function stopRealtimeSyncTailer() {
  if (tailerTimer) {
    clearInterval(tailerTimer);
    tailerTimer = null;
  }
}

module.exports = {
  REALTIME_EVENTS_COL,
  getUtilizationBand,
  invalidateOccupancyCache,
  getLiveOccupancySnapshot,
  getAvailabilityTimeline,
  publishLibraryRealtimeEvent,
  getRealtimeBackfill,
  startRealtimeSyncTailer,
  stopRealtimeSyncTailer
};
