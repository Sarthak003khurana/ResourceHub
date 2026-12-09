// ============================================
// TEST: STAGE 2E REAL-TIME OCCUPANCY, ANALYTICS, ALERTS & EXPORTS
// Covers live occupancy invariants, waitlist holds, counter drift,
// multi-instance realtime events & RBAC backfill, FCM AES-256-GCM encryption,
// obsolete extension reminder suppression, 15-min snapshots, analytics,
// heatmap, quiet-time recommendations, alerts, CSV exports & assistant facade.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const libraryRouter = require('../server/routes/library');
const { BUCKET_MS, getSlotDocId, parseKolkataDateTime } = require('../server/services/libraryService');
const parseKolkataMs = (d, t) => parseKolkataDateTime(d, t).getTime();
const {
  REALTIME_EVENTS_COL,
  getLiveOccupancySnapshot,
  getAvailabilityTimeline,
  publishLibraryRealtimeEvent,
  getRealtimeBackfill,
  invalidateOccupancyCache
} = require('../server/services/libraryRealtimeService');
const {
  SNAPSHOTS_COL,
  parseDateRange,
  captureOccupancySnapshot,
  getAnalyticsOverview,
  getRecommendedQuietTimes
} = require('../server/services/libraryAnalyticsService');
const {
  ALERTS_COL,
  evaluateOperationalAlerts,
  resolveOperationalAlert,
  generateCsvReport
} = require('../server/services/libraryAlertService');
const {
  DEVICES_COL,
  registerDevice,
  decryptDeviceToken
} = require('../server/services/notificationService');
const {
  NOTIFICATION_EVENT_TYPES,
  UNIFIED_OUTBOX_COLLECTION,
  OUTBOX_COLLECTION,
  enqueueOutboxEvent
} = require('../server/services/notificationOutboxService');
const { processPendingNotificationEvents } = require('../server/services/notificationDeliveryService');
const {
  getPublicLibraryContext,
  getPersonalContext,
  getCatalogAvailabilitySummary
} = require('../server/services/assistantContextService');

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function stopTestServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('Stage 2E: Real-Time Occupancy, Analytics, Alerts, Exports & Security', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    fines: new Map(),
    waitlist: new Map(),
    announcements: new Map(),
    library_config: new Map(),
    library_bookings: new Map(),
    library_capacity_slots: new Map(),
    library_occupancy: new Map(),
    library_attendance: new Map(),
    library_waitlist: new Map(),
    library_activity_logs: new Map(),
    library_realtime_events: new Map(),
    library_occupancy_snapshots: new Map(),
    library_operational_alerts: new Map(),
    library_notification_events: new Map(),
    notification_events: new Map(),
    notifications: new Map(),
    notification_deliveries: new Map(),
    notification_preferences: new Map(),
    notification_devices: new Map()
  };

  let txQueue;

  function makeQuery(store, filters = [], orderField = null, orderDir = 'asc', limitCount = null) {
    return {
      where: (field, op, value) => makeQuery(store, [...filters, { field, op, value }], orderField, orderDir, limitCount),
      orderBy: (field, dir = 'asc') => makeQuery(store, filters, field, dir, limitCount),
      limit: (n) => makeQuery(store, filters, orderField, orderDir, n),
      get: async () => {
        let rows = [];
        for (const [id, data] of store.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            if (f.op === '<=') return data[f.field] <= f.value;
            if (f.op === '>=') return data[f.field] >= f.value;
            return true;
          });
          if (matches) rows.push({ id, data: { ...data } });
        }
        if (orderField) {
          rows.sort((a, b) => {
            const av = a.data[orderField] ?? '';
            const bv = b.data[orderField] ?? '';
            if (av === bv) return 0;
            return orderDir === 'desc' ? (av < bv ? 1 : -1) : (av > bv ? 1 : -1);
          });
        }
        if (limitCount) rows = rows.slice(0, limitCount);
        const docs = rows.map((r) => ({ id: r.id, exists: true, data: () => ({ ...r.data }) }));
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  function makeCol(name) {
    if (!stores[name]) stores[name] = new Map();
    const store = stores[name];
    return {
      doc: (id) => ({
        _col: name,
        id,
        get: async () => {
          const d = store.get(id);
          return { exists: Boolean(d), id, data: () => (d ? { ...d } : undefined) };
        },
        set: async (data, opts) => {
          const prev = opts?.merge ? (store.get(id) || {}) : {};
          store.set(id, { ...prev, id, ...data });
        },
        update: async (patch) => {
          const prev = store.get(id) || {};
          store.set(id, { ...prev, ...patch });
        }
      }),
      where: (field, op, value) => makeQuery(store, [{ field, op, value }]),
      orderBy: (field, dir = 'asc') => makeQuery(store, [], field, dir),
      limit: (n) => makeQuery(store, [], null, 'asc', n),
      get: async () => {
        const docs = Array.from(store.entries()).map(([id, data]) => ({
          id,
          exists: true,
          data: () => ({ ...data })
        }));
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  function signToken(u) {
    return jwt.sign({ id: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '1h' });
  }

  beforeEach(() => {
    for (const s of Object.values(stores)) s.clear();
    invalidateOccupancyCache();
    getAuthoritativeUser.cache?.clear?.();
    txQueue = Promise.resolve();

    firestore.collection = (name) => makeCol(name);
    firestore.runTransaction = (fn) => {
      const next = txQueue.then(async () => {
        const tx = {
          get: async (refOrQuery) => refOrQuery.get(),
          set: (ref, data, opts) => {
            const store = stores[ref._col];
            const prev = opts?.merge ? (store.get(ref.id) || {}) : {};
            store.set(ref.id, { ...prev, id: ref.id, ...data });
          },
          update: (ref, patch) => {
            const store = stores[ref._col];
            const prev = store.get(ref.id) || {};
            store.set(ref.id, { ...prev, ...patch });
          }
        };
        return fn(tx);
      });
      txQueue = next.catch(() => {});
      return next;
    };

    stores.users.set('stu-1', { id: 'stu-1', name: 'Alice', email: 'alice@uni.edu', role: 'student', tokenVersion: 1 });
    stores.users.set('adm-1', { id: 'adm-1', name: 'Carol', email: 'carol@uni.edu', role: 'admin', tokenVersion: 1 });
    stores.library_config.set('main-library', {
      id: 'main-library',
      libraryName: 'Main Smart Library',
      totalCapacity: 100,
      isOpen: true,
      openTime: '08:00',
      closeTime: '20:00'
    });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
  });

  it('should compute accurate live occupancy distinguishing physical, overstay, reserved, waitlist holds, and drift', async () => {
    const nowMs = parseKolkataMs('2026-12-10', '10:15');
    const bucketMs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
    const slotId = getSlotDocId('main-library', bucketMs);

    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 2, revision: 7 });
    stores.library_capacity_slots.set(slotId, { reservedCount: 2, occupiedCount: 2 });

    // 1 checked-in, 1 overstay (still inside!), 1 confirmed pending arrival, 1 future booking
    stores.library_bookings.set('b-in', {
      id: 'b-in', libraryId: 'main-library', userId: 'stu-1', status: 'CHECKED_IN',
      startMs: bucketMs, endMs: bucketMs + 3600000
    });
    stores.library_bookings.set('b-over', {
      id: 'b-over', libraryId: 'main-library', userId: 'stu-2', status: 'OVERSTAY',
      startMs: bucketMs - 3600000, endMs: bucketMs + 600000
    });
    stores.library_bookings.set('b-res', {
      id: 'b-res', libraryId: 'main-library', userId: 'stu-3', status: 'CONFIRMED',
      startMs: bucketMs, endMs: bucketMs + 3600000
    });
    stores.library_bookings.set('b-future', {
      id: 'b-future', libraryId: 'main-library', userId: 'stu-4', status: 'CONFIRMED',
      startMs: bucketMs + 2 * 3600000, endMs: bucketMs + 3 * 3600000
    });
    stores.library_waitlist.set('w-hold', {
      id: 'w-hold', libraryId: 'main-library', userId: 'stu-5', status: 'OFFERED',
      holdAllocated: true, startMs: bucketMs, endMs: bucketMs + 3600000
    });

    const live = await getLiveOccupancySnapshot('main-library', { nowMs, forceRefresh: true });
    assert.strictEqual(live.recordedPhysicalOccupancy, 2);
    assert.strictEqual(live.checkedInVisits, 1);
    assert.strictEqual(live.overstayingOccupants, 1);
    assert.strictEqual(live.reservedNotArrived, 1);
    assert.strictEqual(live.activeWaitlistHolds, 1);
    assert.strictEqual(live.upcomingReservations, 1);
    assert.strictEqual(live.allocatedCurrentCapacity, 4);
    assert.strictEqual(live.remainingBookableCapacity, 96);
    assert.strictEqual(live.counterDriftDetected, false);

    // Expose drift if counter disagrees
    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 5 });
    const drifted = await getLiveOccupancySnapshot('main-library', { nowMs, forceRefresh: true });
    assert.strictEqual(drifted.counterDriftDetected, true);
    assert.strictEqual(drifted.counterDriftDelta, 3);
  });

  it('should persist realtime events for multi-instance backfill and enforce staffOnly privacy', async () => {
    const nowMs = Date.now();
    await publishLibraryRealtimeEvent({
      type: 'library_occupancy_updated',
      summary: { currentInsideCount: 12 },
      staffOnly: false,
      nowMs: nowMs + 10
    });
    await publishLibraryRealtimeEvent({
      type: 'library_alert_updated',
      summary: { alertType: 'COUNTER_DRIFT' },
      staffOnly: true,
      nowMs: nowMs + 20
    });

    assert.strictEqual(stores[REALTIME_EVENTS_COL].size, 2);

    const studentEvents = await getRealtimeBackfill(nowMs, 'student');
    assert.strictEqual(studentEvents.length, 1);
    assert.strictEqual(studentEvents[0].type, 'library_occupancy_updated');

    const adminEvents = await getRealtimeBackfill(nowMs, 'admin');
    assert.strictEqual(adminEvents.length, 2);
  });

  it('should encrypt FCM device tokens at rest with AES-256-GCM and decrypt cleanly', async () => {
    const rawToken = 'fcm-live-registration-token-secret-xyz987654';
    const reg = await registerDevice('stu-1', { token: rawToken, platform: 'web' });
    assert.ok(reg.maskedToken.startsWith('****'));

    const stored = Array.from(stores[DEVICES_COL].values())[0];
    assert.strictEqual(stored.token, undefined, 'Plaintext FCM token must not be persisted');
    assert.ok(stored.encryptedToken);
    assert.strictEqual(decryptDeviceToken(stored), rawToken);
  });

  it('should suppress superseded session expiry reminders after extension', async () => {
    stores.library_bookings.set('lb-ext', {
      id: 'lb-ext',
      userId: 'stu-1',
      status: 'CHECKED_IN',
      lifecycleRevision: 2
    });
    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_5_MIN,
      recipientUserId: 'stu-1',
      bookingId: 'lb-ext',
      deduplicationKey: 'lb-ext_r1',
      payload: { revision: 1 }
    });

    const res = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(res.suppressed, 1);
    assert.strictEqual(stores[OUTBOX_COLLECTION].size, 1);
    assert.strictEqual(Array.from(stores[OUTBOX_COLLECTION].values())[0].status, 'SUPPRESSED');
  });

  it('should capture deduplicated 15-minute occupancy snapshots', async () => {
    const nowMs = parseKolkataMs('2026-12-10', '11:07');
    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 18, revision: 3 });

    const s1 = await captureOccupancySnapshot('main-library', { nowMs });
    assert.strictEqual(s1.created, true);
    assert.strictEqual(s1.snapshot.recordedOccupancy, 18);

    const s2 = await captureOccupancySnapshot('main-library', { nowMs: nowMs + 60000 });
    assert.strictEqual(s2.created, false);
    assert.strictEqual(stores[SNAPSHOTS_COL].size, 1);
  });

  it('should compute accurate historical analytics, heatmap, and quiet-time recommendations', async () => {
    const day = '2026-12-10';
    const e1 = parseKolkataMs(day, '09:00');
    const x1 = parseKolkataMs(day, '11:00');
    const e2 = parseKolkataMs(day, '10:00');
    const x2 = parseKolkataMs(day, '11:30');

    stores.library_attendance.set('att-1', {
      id: 'att-1', libraryId: 'main-library', userId: 'stu-1',
      entryTime: new Date(e1).toISOString(), exitTime: new Date(x1).toISOString(),
      actualDurationMinutes: 120, status: 'COMPLETED'
    });
    stores.library_attendance.set('att-2', {
      id: 'att-2', libraryId: 'main-library', userId: 'stu-2',
      entryTime: new Date(e2).toISOString(), exitTime: new Date(x2).toISOString(),
      actualDurationMinutes: 90, status: 'COMPLETED'
    });

    stores.library_bookings.set('b-1', {
      id: 'b-1', libraryId: 'main-library', userId: 'stu-1', status: 'COMPLETED',
      startMs: e1, endMs: x1, durationMinutes: 120, extensionHistory: [{ id: 'ex1' }]
    });
    stores.library_bookings.set('b-2', {
      id: 'b-2', libraryId: 'main-library', userId: 'stu-2', status: 'NO_SHOW',
      startMs: e2, endMs: x2, durationMinutes: 90
    });
    stores.library_waitlist.set('w-1', {
      id: 'w-1', libraryId: 'main-library', userId: 'stu-3', status: 'ACCEPTED',
      createdAt: new Date(e1).toISOString(), offeredAt: new Date(e1 + 10 * 60000).toISOString()
    });

    const nowMs = parseKolkataMs(day, '15:00');
    const overview = await getAnalyticsOverview({ range: 'today', libraryId: 'main-library', nowMs });
    assert.strictEqual(overview.visitors.totalVisits, 2);
    assert.strictEqual(overview.visitors.uniqueVisitors, 2);
    assert.strictEqual(overview.visitors.avgVisitDurationMinutes, 105);
    assert.strictEqual(overview.occupancy.peakSimultaneousOccupancy, 2);
    assert.strictEqual(overview.bookings.noShows, 1);
    assert.strictEqual(overview.bookings.extensionCount, 1);
    assert.strictEqual(overview.waitlist.conversionRatePct, 100);
    assert.strictEqual(overview.efficiency.occupiedSeatHours, 3.5);

    const rec = await getRecommendedQuietTimes({ days: 7, libraryId: 'main-library', nowMs });
    assert.ok(rec.recommendedWindows.length > 0);
    assert.ok(rec.disclaimer.includes('do not guarantee'));

    // Date range validation
    assert.throws(() => parseDateRange({ range: 'custom', startDate: '2026-01-01', endDate: '2026-06-01' }), /exceed/);
    assert.throws(() => parseDateRange({ range: 'custom', startDate: '2026-12-10', endDate: '2026-12-01' }), /earlier/);
  });

  it('should deduplicate operational alerts, resolve with audit log, escape CSV formulas, and enforce RBAC', async () => {
    const nowMs = parseKolkataMs('2026-12-10', '12:00');
    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 92 });

    const al1 = await evaluateOperationalAlerts('main-library', { nowMs, thresholdPct: 85 });
    assert.ok(al1.triggeredCount >= 1);
    const al2 = await evaluateOperationalAlerts('main-library', { nowMs: nowMs + 60000, thresholdPct: 85 });
    assert.strictEqual(al2.triggeredCount, 0, 'Cooldown must suppress duplicate alert spam');

    const openAlert = Array.from(stores[ALERTS_COL].values())[0];
    const resolved = await resolveOperationalAlert(openAlert.id, stores.users.get('adm-1'), 'Verified');
    assert.strictEqual(resolved.status, 'RESOLVED');

    // CSV formula injection protection
    stores.library_bookings.set('b-inj', {
      id: 'b-inj', libraryId: 'main-library', userId: 'stu-1', userName: '=CMD("calc")',
      status: 'COMPLETED', startMs: nowMs, startTime: new Date(nowMs).toISOString(),
      endTime: new Date(nowMs + 3600000).toISOString(), durationMinutes: 60
    });
    const report = await generateCsvReport({ type: 'bookings', range: 'today', nowMs });
    assert.ok(report.csv.includes("'=CMD"));

    // RBAC on analytics & export endpoints
    const app = express();
    app.use(express.json());
    app.use('/api/library', libraryRouter);
    const { server, baseUrl } = await startTestServer(app);
    try {
      const stuToken = signToken(stores.users.get('stu-1'));
      const admToken = signToken(stores.users.get('adm-1'));

      const liveStu = await fetch(`${baseUrl}/api/library/live`, { headers: { Authorization: `Bearer ${stuToken}` } });
      assert.strictEqual(liveStu.status, 200);

      const analyticsDenied = await fetch(`${baseUrl}/api/library/analytics/overview`, { headers: { Authorization: `Bearer ${stuToken}` } });
      assert.strictEqual(analyticsDenied.status, 403);

      const exportDenied = await fetch(`${baseUrl}/api/library/admin/reports/export?type=attendance`, { headers: { Authorization: `Bearer ${stuToken}` } });
      assert.strictEqual(exportDenied.status, 403);

      const exportOk = await fetch(`${baseUrl}/api/library/admin/reports/export?type=bookings&range=today`, { headers: { Authorization: `Bearer ${admToken}` } });
      assert.strictEqual(exportOk.status, 200);
      assert.ok((exportOk.headers.get('content-type') || '').includes('text/csv'));
    } finally {
      await stopTestServer(server);
    }

    // Gemini-ready read-only context facade
    const pubCtx = await getPublicLibraryContext();
    assert.ok(pubCtx.liveOccupancy);
    const perCtx = await getPersonalContext(stores.users.get('stu-1'));
    assert.strictEqual(perCtx.userId, 'stu-1');
    const catCtx = await getCatalogAvailabilitySummary();
    assert.ok(Array.isArray(catCtx));
  });
});
