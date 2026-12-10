// ============================================
// LIBRARYALERTSERVICE.JS - Stage 2E Operational Alerts & Secure CSV Reports
// Threshold/drift/stall alert evaluation with deduplication/cooldowns,
// staff alert resolution, and CSV-injection-safe report generation.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection } = require('./unifiedRepository');
const { escapeCsvField } = require('../utils/csvHelper');
const { DEFAULT_LIBRARY_ID, getKolkataParts } = require('./libraryService');
const { getLiveOccupancySnapshot, publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
const { parseDateRange, getAnalyticsOverview } = require('./libraryAnalyticsService');

const ALERTS_COL = 'library_operational_alerts';

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function formatKolkataIso(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const kp = getKolkataParts(d);
  return `${kp.date} ${kp.time} IST`;
}

async function upsertOperationalAlert({
  libraryId,
  alertType,
  severity,
  title,
  message,
  metadata = {},
  cooldownMs = 15 * 60000,
  nowMs = Date.now()
}) {
  const existingSnap = await getRepositoryCollection(ALERTS_COL).where('alertType', '==', alertType).get();
  const recent = existingSnap.docs
    .map((d) => d.data())
    .find((a) => a.libraryId === libraryId && (a.status === 'OPEN' || nowMs - (a.createdAtMs || 0) < cooldownMs));

  if (recent) {
    return { created: false, alert: recent };
  }

  const id = `alert_${alertType}_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
  const nowIso = new Date(nowMs).toISOString();
  const record = {
    id,
    libraryId,
    alertType,
    severity,
    title,
    message,
    metadata,
    status: 'OPEN',
    resolvedBy: null,
    resolvedAt: null,
    resolutionNote: null,
    createdAtMs: nowMs,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await getRepositoryCollection(ALERTS_COL).doc(id).set(record);
  publishLibraryRealtimeEvent({
    type: 'library_alert_updated',
    libraryId,
    staffOnly: true,
    summary: { alertId: id, alertType, severity, title },
    nowMs
  }).catch(() => {});

  return { created: true, alert: record };
}

async function evaluateOperationalAlerts(libraryId = DEFAULT_LIBRARY_ID, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const thresholdPct = Number(options.thresholdPct || 85);
  const cooldownMs = Number(options.cooldownMs || 15 * 60000);

  const live = await getLiveOccupancySnapshot(libraryId, { nowMs, forceRefresh: true });
  const triggered = [];

  if (live.occupancyPercentage >= thresholdPct) {
    const res = await upsertOperationalAlert({
      libraryId,
      alertType: 'OCCUPANCY_THRESHOLD',
      severity: live.occupancyPercentage >= 95 ? 'critical' : 'warning',
      title: `Library Occupancy at ${live.occupancyPercentage}%`,
      message: `${live.recordedPhysicalOccupancy}/${live.totalCapacity} places currently recorded inside.`,
      metadata: { occupancyPercentage: live.occupancyPercentage, thresholdPct },
      cooldownMs,
      nowMs
    });
    if (res.created) triggered.push(res.alert);
  }

  if (live.remainingBookableCapacity <= 0 && live.isOpen) {
    const res = await upsertOperationalAlert({
      libraryId,
      alertType: 'CAPACITY_EXHAUSTED',
      severity: 'warning',
      title: 'Bookable Capacity Exhausted',
      message: 'Zero bookable places remain for the current interval; incoming demand will route to the waitlist.',
      metadata: { allocatedCurrentCapacity: live.allocatedCurrentCapacity, totalCapacity: live.totalCapacity },
      cooldownMs,
      nowMs
    });
    if (res.created) triggered.push(res.alert);
  }

  if (live.overstayingOccupants > 0 && live.remainingBookableCapacity <= 5) {
    const res = await upsertOperationalAlert({
      libraryId,
      alertType: 'OVERSTAY_CONFLICT',
      severity: 'critical',
      title: `${live.overstayingOccupants} Overstaying Occupant(s) Near Capacity`,
      message: 'Overstaying occupants are impacting available capacity for upcoming reservations.',
      metadata: { overstayingOccupants: live.overstayingOccupants, remainingBookableCapacity: live.remainingBookableCapacity },
      cooldownMs,
      nowMs
    });
    if (res.created) triggered.push(res.alert);
  }

  if (live.counterDriftDetected) {
    const res = await upsertOperationalAlert({
      libraryId,
      alertType: 'COUNTER_DRIFT',
      severity: 'warning',
      title: 'Occupancy Counter Drift Detected',
      message: `Recorded inside count differs from active check-in/overstay records by ${live.counterDriftDelta}. Run capacity reconciliation.`,
      metadata: { counterDriftDelta: live.counterDriftDelta },
      cooldownMs,
      nowMs
    });
    if (res.created) triggered.push(res.alert);
  }

  return { evaluatedAt: new Date(nowMs).toISOString(), triggeredCount: triggered.length, triggered };
}

async function listOperationalAlerts({ status = null, limit = 50 } = {}) {
  const snap = await getRepositoryCollection(ALERTS_COL).get();
  let items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (status) {
    items = items.filter((a) => a.status === status);
  }
  items.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return items.slice(0, Math.min(200, Number(limit || 50)));
}

async function resolveOperationalAlert(alertId, staffUser, note = '') {
  const ref = getRepositoryCollection(ALERTS_COL).doc(alertId);
  const doc = await ref.get();
  if (!doc.exists) {
    throw makeHttpError(404, 'Operational alert not found.');
  }
  const nowIso = new Date().toISOString();
  const patch = {
    status: 'RESOLVED',
    resolvedBy: staffUser.id,
    resolvedAt: nowIso,
    resolutionNote: String(note || 'Resolved by staff').slice(0, 500),
    updatedAt: nowIso
  };
  await ref.update(patch);

  await getRepositoryCollection('library_activity_logs').doc(crypto.randomUUID()).set({
    id: crypto.randomUUID(),
    libraryId: doc.data().libraryId || DEFAULT_LIBRARY_ID,
    bookingId: null,
    userId: staffUser.id,
    action: 'OPERATIONAL_ALERT_RESOLVED',
    details: { alertId, alertType: doc.data().alertType, note: patch.resolutionNote },
    createdAt: nowIso
  });

  publishLibraryRealtimeEvent({
    type: 'library_alert_updated',
    libraryId: doc.data().libraryId || DEFAULT_LIBRARY_ID,
    staffOnly: true,
    summary: { alertId, status: 'RESOLVED' }
  }).catch(() => {});

  return { id: doc.id, ...doc.data(), ...patch };
}

/**
 * Generates CSV-injection-safe reports using Asia/Kolkata formatting.
 */
async function generateCsvReport({
  type = 'occupancy',
  range = '7d',
  startDate = null,
  endDate = null,
  libraryId = DEFAULT_LIBRARY_ID,
  nowMs = Date.now()
} = {}) {
  const bounds = parseDateRange({ range, startDate, endDate, nowMs });
  const toRow = (cols) => cols.map((c) => escapeCsvField(c)).join(',');

  if (type === 'daily-visitors' || type === 'capacity-utilization' || type === 'occupancy') {
    const analytics = await getAnalyticsOverview({ range, startDate, endDate, libraryId, nowMs });
    if (type === 'daily-visitors') {
      const header = toRow(['Date (IST)', 'Total Visits', 'Unique Visitors', 'Completed Visits']);
      const rows = analytics.visitors.dailyTrends.map((d) =>
        toRow([d.date, d.totalVisits, d.uniqueVisitors, d.completedVisits])
      );
      return {
        filename: `library-daily-visitors-${bounds.startDate}-to-${bounds.endDate}.csv`,
        csv: [header, ...rows].join('\n')
      };
    }
    if (type === 'capacity-utilization') {
      const header = toRow(['Metric', 'Value']);
      const e = analytics.efficiency;
      const rows = [
        toRow(['Date Range', `${bounds.startDate} to ${bounds.endDate}`]),
        toRow(['Reserved Seat-Hours', e.reservedSeatHours]),
        toRow(['Occupied Seat-Hours', e.occupiedSeatHours]),
        toRow(['Booking Utilization (%)', e.bookingUtilizationPct]),
        toRow(['Released Unused Seat-Hours', e.releasedUnusedSeatHours]),
        toRow(['No-Show Capacity Loss (Hours)', e.noShowCapacityLossHours])
      ];
      return {
        filename: `library-capacity-utilization-${bounds.startDate}-to-${bounds.endDate}.csv`,
        csv: [header, ...rows].join('\n')
      };
    }
    const header = toRow(['Timestamp (IST)', 'Hour', 'Recorded Occupancy', 'Allocated Capacity', 'Total Capacity', 'Source']);
    const rows = analytics.occupancy.hourlySeries.map((p) =>
      toRow([formatKolkataIso(p.timestamp), p.hour, p.occupancy, p.allocated, p.capacity, p.source])
    );
    return {
      filename: `library-occupancy-${bounds.startDate}-to-${bounds.endDate}.csv`,
      csv: [header, ...rows].join('\n')
    };
  }

  if (type === 'attendance') {
    const snap = await getRepositoryCollection('library_attendance').where('libraryId', '==', libraryId).get();
    const rows = snap.docs
      .map((d) => d.data())
      .filter((a) => {
        const ms = a.entryTime ? new Date(a.entryTime).getTime() : 0;
        return ms >= bounds.startMs && ms <= bounds.endMs;
      })
      .map((a) => toRow([
        a.bookingId,
        a.userId,
        formatKolkataIso(a.entryTime),
        formatKolkataIso(a.exitTime),
        a.actualDurationMinutes ?? '',
        a.entryMethod || '',
        a.exitMethod || '',
        a.status || ''
      ]));
    const header = toRow(['Booking ID', 'User ID', 'Entry Time (IST)', 'Exit Time (IST)', 'Duration (min)', 'Entry Method', 'Exit Method', 'Status']);
    return {
      filename: `library-attendance-${bounds.startDate}-to-${bounds.endDate}.csv`,
      csv: [header, ...rows].join('\n')
    };
  }

  if (type === 'bookings' || type === 'no-shows' || type === 'overstays') {
    const snap = await getRepositoryCollection('library_bookings').where('libraryId', '==', libraryId).get();
    const filtered = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => {
        const sMs = b.startMs || (b.startTime ? new Date(b.startTime).getTime() : 0);
        if (sMs < bounds.startMs || sMs > bounds.endMs) return false;
        if (type === 'no-shows') return b.status === 'NO_SHOW';
        if (type === 'overstays') return Boolean(b.overstayStartedAt || b.status === 'OVERSTAY');
        return true;
      });
    const header = toRow(['Booking ID', 'User ID', 'User Name', 'Status', 'Start (IST)', 'End (IST)', 'Duration (min)', 'Extensions']);
    const rows = filtered.map((b) => toRow([
      b.id,
      b.userId,
      b.userName || '',
      b.status,
      formatKolkataIso(b.startTime),
      formatKolkataIso(b.endTime),
      b.durationMinutes || 0,
      Array.isArray(b.extensionHistory) ? b.extensionHistory.length : 0
    ]));
    return {
      filename: `library-${type}-${bounds.startDate}-to-${bounds.endDate}.csv`,
      csv: [header, ...rows].join('\n')
    };
  }

  if (type === 'waitlist') {
    const snap = await getRepositoryCollection('library_waitlist').where('libraryId', '==', libraryId).get();
    const rows = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((w) => {
        const ms = w.createdAt ? new Date(w.createdAt).getTime() : 0;
        return ms >= bounds.startMs && ms <= bounds.endMs;
      })
      .map((w) => toRow([
        w.id,
        w.userId,
        w.date || '',
        w.durationMinutes || 0,
        w.status,
        formatKolkataIso(w.createdAt),
        formatKolkataIso(w.offeredAt)
      ]));
    const header = toRow(['Waitlist ID', 'User ID', 'Date', 'Duration (min)', 'Status', 'Created (IST)', 'Offered (IST)']);
    return {
      filename: `library-waitlist-${bounds.startDate}-to-${bounds.endDate}.csv`,
      csv: [header, ...rows].join('\n')
    };
  }

  throw makeHttpError(400, 'Unsupported report type.');
}

module.exports = {
  ALERTS_COL,
  evaluateOperationalAlerts,
  listOperationalAlerts,
  resolveOperationalAlert,
  generateCsvReport
};
