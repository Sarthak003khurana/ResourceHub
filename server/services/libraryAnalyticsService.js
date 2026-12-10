// ============================================
// LIBRARYANALYTICSSERVICE.JS - Stage 2E Historical Snapshots,
// Advanced Library Analytics & Deterministic Quiet-Time Recommendations
// ============================================

const { firestore } = require('../firebase');
const { getRepositoryCollection, executeWithFailover } = require('./unifiedRepository');
const {
  DEFAULT_LIBRARY_ID,
  DEFAULT_LIBRARY_CONFIG,
  getKolkataParts,
  parseTimeToMinutes,
  parseKolkataDateTime,
  getLibraryConfig
} = require('./libraryService');
const { getLiveOccupancySnapshot, getAvailabilityTimeline } = require('./libraryRealtimeService');

const SNAPSHOTS_COL = 'library_occupancy_snapshots';
const ANALYTICS_DAILY_COL = 'library_analytics_daily';
const ANALYTICS_HOURLY_COL = 'library_analytics_hourly';
const SNAPSHOT_INTERVAL_MS = 15 * 60000;
const MAX_RANGE_DAYS = 90;
const ANALYTICS_CACHE_TTL_MS = 15000;

const analyticsCache = new Map();

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parseKolkataMs(dateStr, timeStr) {
  const d = parseKolkataDateTime(dateStr, timeStr);
  if (!d) throw makeHttpError(400, `Invalid Kolkata date/time: ${dateStr} ${timeStr}`);
  return d.getTime();
}

function addDaysKolkata(dateStr, deltaDays) {
  const baseMs = parseKolkataMs(dateStr, '00:00');
  return getKolkataParts(new Date(baseMs + deltaDays * 86400000)).date;
}

/**
 * Validates and resolves date range in Asia/Kolkata boundaries.
 */
function parseDateRange({ range = '7d', startDate = null, endDate = null, nowMs = Date.now() } = {}) {
  const todayStr = getKolkataParts(new Date(nowMs)).date;
  let startStr = todayStr;
  let endStr = todayStr;

  if (range === 'today') {
    startStr = todayStr;
    endStr = todayStr;
  } else if (range === 'yesterday') {
    startStr = addDaysKolkata(todayStr, -1);
    endStr = startStr;
  } else if (range === '7d') {
    startStr = addDaysKolkata(todayStr, -6);
    endStr = todayStr;
  } else if (range === '30d') {
    startStr = addDaysKolkata(todayStr, -29);
    endStr = todayStr;
  } else if (range === 'custom') {
    if (!startDate || !endDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      throw makeHttpError(400, 'Custom range requires valid YYYY-MM-DD startDate and endDate.');
    }
    startStr = startDate;
    endStr = endDate;
  } else {
    throw makeHttpError(400, 'Invalid range. Use today, yesterday, 7d, 30d, or custom.');
  }

  const startMs = parseKolkataMs(startStr, '00:00');
  const endMs = parseKolkataMs(endStr, '23:59') + 59999;

  if (endMs < startMs) {
    throw makeHttpError(400, 'endDate cannot be earlier than startDate.');
  }
  const spanDays = Math.ceil((endMs - startMs + 1) / 86400000);
  if (spanDays > MAX_RANGE_DAYS) {
    throw makeHttpError(400, `Date range cannot exceed ${MAX_RANGE_DAYS} days.`);
  }

  return { range, startDate: startStr, endDate: endStr, startMs, endMs, spanDays };
}

/**
 * Captures a deterministic 15-minute occupancy snapshot.
 */
async function captureOccupancySnapshot(libraryId = DEFAULT_LIBRARY_ID, { nowMs = Date.now() } = {}) {
  const bucketMs = Math.floor(nowMs / SNAPSHOT_INTERVAL_MS) * SNAPSHOT_INTERVAL_MS;
  const snapId = `${libraryId}__${bucketMs}`;
  const ref = getRepositoryCollection(SNAPSHOTS_COL).doc(snapId);
  const existing = await ref.get();
  if (existing.exists) {
    return { created: false, snapshot: existing.data() };
  }

  const live = await getLiveOccupancySnapshot(libraryId, { nowMs, forceRefresh: true });
  const kp = getKolkataParts(new Date(bucketMs));
  const record = {
    id: snapId,
    libraryId,
    timestampMs: bucketMs,
    timestamp: new Date(bucketMs).toISOString(),
    date: kp.date,
    hour: Number(kp.time.slice(0, 2)),
    totalCapacity: live.totalCapacity,
    recordedOccupancy: live.recordedPhysicalOccupancy,
    allocatedCapacity: live.allocatedCurrentCapacity,
    pendingReservations: live.reservedNotArrived,
    overstayCount: live.overstayingOccupants,
    waitlistHolds: live.activeWaitlistHolds,
    completeness: 'COMPLETE',
    sourceRevision: live.capacityRevision,
    createdAt: new Date(nowMs).toISOString()
  };

  await ref.set(record, { merge: true });
  return { created: true, snapshot: record };
}

/**
 * Reconstructs exact simultaneous occupancy from entry/exit intervals at a timestamp.
 */
function countSimultaneousAt(intervals, tsMs) {
  let count = 0;
  for (const iv of intervals) {
    if (iv.entryMs <= tsMs && iv.exitMs > tsMs) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes full Stage 2E historical analytics over a validated range.
 */
async function getAnalyticsOverview(params = {}) {
  const nowMs = params.nowMs || Date.now();
  const libraryId = params.libraryId || DEFAULT_LIBRARY_ID;
  const bounds = parseDateRange({ ...params, nowMs });

  const cacheKey = `${libraryId}:${bounds.startDate}:${bounds.endDate}`;
  if (!params.nowMs && !params.forceRefresh) {
    const cached = analyticsCache.get(cacheKey);
    if (cached && nowMs - cached.cachedAtMs <= ANALYTICS_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const fetchAnalyticsDocs = (forceDb) => Promise.all([
    getRepositoryCollection('library_bookings', { forceDb }).where('libraryId', '==', libraryId).limit(1000).get(),
    getRepositoryCollection('library_attendance', { forceDb }).where('libraryId', '==', libraryId).limit(1000).get(),
    getRepositoryCollection('library_waitlist', { forceDb }).where('libraryId', '==', libraryId).limit(500).get(),
    getRepositoryCollection(SNAPSHOTS_COL, { forceDb }).where('libraryId', '==', libraryId).limit(500).get()
  ]);

  let config;
  let bookingsSnap;
  let attendanceSnap;
  let waitlistSnap;
  let snapshotsSnap;
  try {
    [config, [bookingsSnap, attendanceSnap, waitlistSnap, snapshotsSnap]] = await Promise.all([
      getLibraryConfig(libraryId),
      executeWithFailover(
        () => fetchAnalyticsDocs('firestore'),
        () => fetchAnalyticsDocs('mongodb')
      )
    ]);
  } catch (err) {
    if (err && err.statusCode) throw err;
    const unavailable = new Error('Library analytics are temporarily unavailable. Please try again shortly.');
    unavailable.statusCode = 503;
    unavailable.code = 'DATABASE_UNAVAILABLE';
    unavailable.unavailable = true;
    throw unavailable;
  }

  const currentCapacity = Number(config.totalCapacity || DEFAULT_LIBRARY_CONFIG.totalCapacity);
  const openHour = Math.floor(parseTimeToMinutes(config.openTime || '07:00') / 60);
  const closeHour = Math.ceil(parseTimeToMinutes(config.closeTime || '22:00') / 60);

  // Filter records to requested window
  const bookings = bookingsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((b) => {
      const sMs = b.startMs || (b.startTime ? new Date(b.startTime).getTime() : 0);
      const eMs = b.endMs || (b.endTime ? new Date(b.endTime).getTime() : sMs);
      return eMs >= bounds.startMs && sMs <= bounds.endMs;
    });

  const attendance = attendanceSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => {
      const entryMs = a.entryTime ? new Date(a.entryTime).getTime() : 0;
      const exitMs = a.exitTime ? new Date(a.exitTime).getTime() : nowMs;
      return exitMs >= bounds.startMs && entryMs <= bounds.endMs;
    });

  const visitIntervals = attendance.map((a) => {
    const entryMs = a.entryTime ? new Date(a.entryTime).getTime() : 0;
    const rawExitMs = a.exitTime ? new Date(a.exitTime).getTime() : Math.min(nowMs, bounds.endMs);
    const exitMs = Math.max(entryMs, rawExitMs);
    const clippedStartMs = Math.max(entryMs, bounds.startMs);
    const clippedEndMs = Math.min(exitMs, bounds.endMs);
    const clippedMinutes = Math.max(0, Math.round((clippedEndMs - clippedStartMs) / 60000));
    return {
      ...a,
      entryMs,
      exitMs,
      durationMinutes: clippedMinutes
    };
  });

  const snapshots = snapshotsSnap.docs
    .map((d) => d.data())
    .filter((s) => s.timestampMs >= bounds.startMs && s.timestampMs <= bounds.endMs)
    .sort((a, b) => a.timestampMs - b.timestampMs);

  const waitlist = waitlistSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((w) => {
      const cMs = w.createdAt ? new Date(w.createdAt).getTime() : 0;
      return cMs >= bounds.startMs && cMs <= bounds.endMs;
    });

  // --- Visitor Metrics ---
  const visitorCounts = new Map();
  let completedVisits = 0;
  let totalVisitMinutes = 0;
  const dailyVisitorsMap = new Map();

  for (let i = 0; i < bounds.spanDays; i++) {
    const dStr = addDaysKolkata(bounds.startDate, i);
    dailyVisitorsMap.set(dStr, { date: dStr, visits: 0, uniqueUsers: new Set(), completed: 0 });
  }

  for (const v of visitIntervals) {
    visitorCounts.set(v.userId, (visitorCounts.get(v.userId) || 0) + 1);
    if (v.status === 'COMPLETED' || v.exitTime) completedVisits += 1;
    totalVisitMinutes += v.durationMinutes;
    const dStr = getKolkataParts(new Date(v.entryMs)).date;
    const dayObj = dailyVisitorsMap.get(dStr);
    if (dayObj) {
      dayObj.visits += 1;
      if (v.userId) dayObj.uniqueUsers.add(v.userId);
      if (v.status === 'COMPLETED' || v.exitTime) dayObj.completed += 1;
    }
  }

  const uniqueVisitors = visitorCounts.size;
  const repeatVisitors = Array.from(visitorCounts.values()).filter((c) => c > 1).length;
  const avgVisitDurationMinutes = visitIntervals.length > 0
    ? Math.round((totalVisitMinutes / visitIntervals.length) * 10) / 10
    : 0;

  const dailyVisitorTrends = Array.from(dailyVisitorsMap.values()).map((d) => ({
    date: d.date,
    totalVisits: d.visits,
    uniqueVisitors: d.uniqueUsers.size,
    completedVisits: d.completed
  }));

  // --- Hourly Occupancy, Peak-Hours & 7x24 Heatmap ---
  const hourBuckets = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: `${String(h).padStart(2, '0')}:00`,
    samples: [],
    allocatedSamples: [],
    capacities: []
  }));

  // 7 days (0=Sun..6=Sat) x 24 hours
  const heatmapGrid = Array.from({ length: 7 }, (_, dayIdx) =>
    Array.from({ length: 24 }, (_, hour) => ({
      dayOfWeek: dayIdx,
      hour,
      samples: [],
      capacities: []
    }))
  );

  // Sample every hour boundary in range up to min(nowMs, bounds.endMs)
  const effectiveEndMs = Math.min(nowMs, bounds.endMs);
  const hourlySeries = [];
  const snapByHour = new Map();
  for (const s of snapshots) {
    const hKey = `${s.date}_${s.hour}`;
    if (!snapByHour.has(hKey)) snapByHour.set(hKey, []);
    snapByHour.get(hKey).push(s);
  }

  for (let dIdx = 0; dIdx < bounds.spanDays; dIdx++) {
    const dStr = addDaysKolkata(bounds.startDate, dIdx);
    const weekday = new Date(`${dStr}T12:00:00.000+05:30`).getUTCDay();
    for (let h = openHour; h < closeHour; h++) {
      const hStartMs = parseKolkataMs(dStr, `${String(h).padStart(2, '0')}:00`);
      if (hStartMs > effectiveEndMs) continue;

      const hKey = `${dStr}_${h}`;
      const snaps = snapByHour.get(hKey) || [];
      let occ = 0;
      let alloc = 0;
      let cap = currentCapacity;
      let source = 'RECONSTRUCTED';

      if (snaps.length > 0) {
        occ = Math.max(...snaps.map((x) => Number(x.recordedOccupancy || 0)));
        alloc = Math.max(...snaps.map((x) => Number(x.allocatedCapacity || 0)));
        cap = Number(snaps[0].totalCapacity || currentCapacity);
        source = 'SNAPSHOT';
      } else {
        // Reconstruct from actual visit entry/exit intervals
        occ = Math.max(
          countSimultaneousAt(visitIntervals, hStartMs + 15 * 60000),
          countSimultaneousAt(visitIntervals, hStartMs + 45 * 60000)
        );
        alloc = bookings.filter((b) => {
          const sMs = b.startMs || 0;
          const eMs = b.endMs || 0;
          return b.status !== 'CANCELLED' && b.status !== 'NO_SHOW' && sMs < hStartMs + 3600000 && eMs > hStartMs;
        }).length;
      }

      hourBuckets[h].samples.push(occ);
      hourBuckets[h].allocatedSamples.push(alloc);
      hourBuckets[h].capacities.push(cap);
      heatmapGrid[weekday][h].samples.push(occ);
      heatmapGrid[weekday][h].capacities.push(cap);

      hourlySeries.push({
        timestamp: new Date(hStartMs).toISOString(),
        date: dStr,
        hour: h,
        label: `${dStr.slice(5)} ${String(h).padStart(2, '0')}:00`,
        occupancy: occ,
        allocated: alloc,
        capacity: cap,
        source
      });
    }
  }

  const allOccSamples = hourlySeries.map((p) => p.occupancy);
  const peakSimultaneousOccupancy = allOccSamples.length > 0 ? Math.max(...allOccSamples) : 0;
  const averageSimultaneousOccupancy = allOccSamples.length > 0
    ? Math.round((allOccSamples.reduce((a, b) => a + b, 0) / allOccSamples.length) * 10) / 10
    : 0;

  const peakHours = hourBuckets
    .filter((b) => b.hour >= openHour && b.hour < closeHour)
    .map((b) => {
      const avgOcc = b.samples.length > 0
        ? Math.round((b.samples.reduce((x, y) => x + y, 0) / b.samples.length) * 10) / 10
        : null;
      const avgCap = b.capacities.length > 0
        ? b.capacities.reduce((x, y) => x + y, 0) / b.capacities.length
        : currentCapacity;
      const utilizationPct = avgOcc !== null && avgCap > 0
        ? Math.round((avgOcc / avgCap) * 1000) / 10
        : null;
      return {
        hour: b.hour,
        label: b.label,
        sampleCount: b.samples.length,
        avgOccupancy: avgOcc,
        peakOccupancy: b.samples.length > 0 ? Math.max(...b.samples) : null,
        utilizationPct
      };
    });

  const populatedHours = peakHours.filter((h) => h.sampleCount > 0);
  const busiestHours = [...populatedHours].sort((a, b) => b.avgOccupancy - a.avgOccupancy).slice(0, 3);
  const leastCrowdedHours = [...populatedHours].sort((a, b) => a.avgOccupancy - b.avgOccupancy).slice(0, 3);

  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const heatmap = heatmapGrid.map((hours, dayIdx) => ({
    dayOfWeek: dayIdx,
    dayLabel: DAY_NAMES[dayIdx],
    hours: hours
      .filter((cell) => cell.hour >= openHour && cell.hour < closeHour)
      .map((cell) => {
        const count = cell.samples.length;
        if (count === 0) {
          return { hour: cell.hour, sampleCount: 0, avgOccupancy: null, utilizationPct: null, hasData: false };
        }
        const avgOcc = cell.samples.reduce((a, b) => a + b, 0) / count;
        const avgCap = cell.capacities.reduce((a, b) => a + b, 0) / count;
        return {
          hour: cell.hour,
          sampleCount: count,
          avgOccupancy: Math.round(avgOcc * 10) / 10,
          utilizationPct: avgCap > 0 ? Math.round((avgOcc / avgCap) * 1000) / 10 : 0,
          hasData: true
        };
      })
  }));

  // --- Booking, Overstay & Capacity Efficiency Analytics ---
  let completedBookings = 0;
  let cancelledBookings = 0;
  let noShowBookings = 0;
  let overstayEvents = 0;
  let resolvedOverstays = 0;
  let unresolvedOverstays = 0;
  let totalOverstayMinutes = 0;
  let extensionCount = 0;
  let reservedSeatHours = 0;
  let noShowCapacityLossHours = 0;
  let totalReservedMinutes = 0;

  for (const b of bookings) {
    const durMin = Number(b.durationMinutes || 0);
    totalReservedMinutes += durMin;
    if (b.status === 'COMPLETED') completedBookings += 1;
    else if (b.status === 'CANCELLED') cancelledBookings += 1;
    else if (b.status === 'NO_SHOW') {
      noShowBookings += 1;
      noShowCapacityLossHours += durMin / 60;
    }

    if (b.status !== 'CANCELLED') {
      reservedSeatHours += durMin / 60;
    }
    if (Array.isArray(b.extensionHistory)) {
      extensionCount += b.extensionHistory.length;
    }
    if (b.overstayStartedAt || b.status === 'OVERSTAY') {
      overstayEvents += 1;
      const oStart = b.overstayStartedAt ? new Date(b.overstayStartedAt).getTime() : (b.endMs || nowMs);
      const oEnd = b.checkOutAt ? new Date(b.checkOutAt).getTime() : nowMs;
      const oMin = Math.max(0, Math.round((oEnd - oStart) / 60000));
      totalOverstayMinutes += oMin;
      if (b.status === 'COMPLETED') resolvedOverstays += 1;
      else unresolvedOverstays += 1;
    }
  }

  const occupiedSeatHours = Math.round((totalVisitMinutes / 60) * 100) / 100;
  const roundedReservedHours = Math.round(reservedSeatHours * 100) / 100;
  const nonCancelled = bookings.length - cancelledBookings;
  const completionRatePct = nonCancelled > 0
    ? Math.round((completedBookings / nonCancelled) * 1000) / 10
    : 0;
  const bookingUtilizationPct = roundedReservedHours > 0
    ? Math.round((occupiedSeatHours / roundedReservedHours) * 1000) / 10
    : 0;

  // --- Waitlist Analytics ---
  let offersGenerated = 0;
  let offersAccepted = 0;
  let offersExpired = 0;
  let totalWaitMinutes = 0;
  let waitSamples = 0;
  for (const w of waitlist) {
    if (w.offeredAt || w.status === 'OFFERED' || w.status === 'ACCEPTED' || w.status === 'EXPIRED') {
      offersGenerated += 1;
    }
    if (w.status === 'ACCEPTED') offersAccepted += 1;
    if (w.status === 'EXPIRED') offersExpired += 1;
    if (w.createdAt && w.offeredAt) {
      const wm = Math.max(0, Math.round((new Date(w.offeredAt).getTime() - new Date(w.createdAt).getTime()) / 60000));
      totalWaitMinutes += wm;
      waitSamples += 1;
    }
  }

  const payload = {
    libraryId,
    range: bounds,
    visitors: {
      totalVisits: visitIntervals.length,
      uniqueVisitors,
      completedVisits,
      repeatVisitors,
      avgVisitDurationMinutes,
      dailyTrends: dailyVisitorTrends
    },
    occupancy: {
      peakSimultaneousOccupancy,
      averageSimultaneousOccupancy,
      snapshotsUsed: snapshots.length,
      hourlySeries: hourlySeries.slice(-168),
      busiestHours,
      leastCrowdedHours,
      peakHours
    },
    heatmap,
    bookings: {
      totalBookings: bookings.length,
      completedBookings,
      cancelledBookings,
      noShows: noShowBookings,
      completionRatePct,
      extensionCount,
      extensionRatePct: nonCancelled > 0 ? Math.round((extensionCount / nonCancelled) * 1000) / 10 : 0,
      avgReservedDurationMinutes: bookings.length > 0 ? Math.round((totalReservedMinutes / bookings.length) * 10) / 10 : 0,
      avgActualDurationMinutes: avgVisitDurationMinutes
    },
    overstays: {
      totalOverstays: overstayEvents,
      resolvedOverstays,
      unresolvedOverstays,
      totalOverstayMinutes,
      avgOverstayMinutes: overstayEvents > 0 ? Math.round((totalOverstayMinutes / overstayEvents) * 10) / 10 : 0
    },
    waitlist: {
      totalRequests: waitlist.length,
      offersGenerated,
      offersAccepted,
      offersExpired,
      conversionRatePct: offersGenerated > 0 ? Math.round((offersAccepted / offersGenerated) * 1000) / 10 : 0,
      avgWaitMinutes: waitSamples > 0 ? Math.round((totalWaitMinutes / waitSamples) * 10) / 10 : 0
    },
    efficiency: {
      reservedSeatHours: roundedReservedHours,
      occupiedSeatHours,
      bookingUtilizationPct,
      releasedUnusedSeatHours: Math.max(0, Math.round((roundedReservedHours - occupiedSeatHours) * 100) / 100),
      noShowCapacityLossHours: Math.round(noShowCapacityLossHours * 100) / 100
    },
    generatedAt: new Date(nowMs).toISOString()
  };

  if (!params.nowMs) {
    analyticsCache.set(cacheKey, { cachedAtMs: nowMs, data: payload });
  }
  return payload;
}

/**
 * Deterministic historical recommendation service (no ML/AI).
 */
async function getRecommendedQuietTimes({ days = 14, libraryId = DEFAULT_LIBRARY_ID, nowMs = Date.now() } = {}) {
  const cleanDays = Math.min(30, Math.max(1, Number(days || 14)));
  const todayStr = getKolkataParts(new Date(nowMs)).date;
  const startDate = addDaysKolkata(todayStr, -(cleanDays - 1));

  const [analytics, timeline] = await Promise.all([
    getAnalyticsOverview({ range: 'custom', startDate, endDate: todayStr, libraryId, nowMs }),
    getAvailabilityTimeline(todayStr, libraryId, { nowMs })
  ]);

  const populated = analytics.occupancy.peakHours.filter((h) => h.sampleCount > 0);
  const totalSamples = populated.reduce((s, h) => s + h.sampleCount, 0);
  const dataSufficiency = totalSamples >= 14 ? 'SUFFICIENT' : (totalSamples > 0 ? 'LIMITED' : 'INSUFFICIENT');

  const ranked = [...populated]
    .sort((a, b) => a.utilizationPct - b.utilizationPct)
    .slice(0, 4)
    .map((h) => {
      const slotMatch = (timeline.slots || []).find((sl) => sl.label.startsWith(`${String(h.hour).padStart(2, '0')}:`));
      return {
        hour: h.hour,
        windowLabel: `${String(h.hour).padStart(2, '0')}:00–${String(h.hour + 1).padStart(2, '0')}:00`,
        avgOccupancy: h.avgOccupancy,
        utilizationPct: h.utilizationPct,
        sampleCount: h.sampleCount,
        todayAvailableToBook: slotMatch ? slotMatch.availableToBook : null
      };
    });

  const summary = ranked.length > 0
    ? `Based on recorded visits over the last ${cleanDays} days, ${ranked[0].windowLabel} has averaged ${ranked[0].utilizationPct}% utilization (${ranked[0].avgOccupancy} recorded occupants).`
    : `Insufficient historical visit data over the last ${cleanDays} days to rank quiet hours. Check today's live availability timeline below.`;

  return {
    libraryId,
    analysisDays: cleanDays,
    dataSufficiency,
    totalSamples,
    summary,
    disclaimer: 'Recommendations reflect deterministic historical averages and do not guarantee future availability.',
    recommendedWindows: ranked,
    generatedAt: new Date(nowMs).toISOString()
  };
}

module.exports = {
  SNAPSHOTS_COL,
  ANALYTICS_DAILY_COL,
  ANALYTICS_HOURLY_COL,
  parseDateRange,
  captureOccupancySnapshot,
  getAnalyticsOverview,
  getRecommendedQuietTimes
};
