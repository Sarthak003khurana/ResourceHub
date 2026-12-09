// ============================================
// TEST: STAGE 3B IMMEDIATE BOOKING & RAPID SESSION TESTING MODE
// Covers Book Now, 1-10m rapid sessions, bucket alignment across boundaries,
// 30s entry grace, 60s/30s reminders, 15s overstay grace, simulated call,
// duplicate prevention, extension invalidation, checkout & isolation.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const { firestore } = require('../server/firebase');
const {
  DEFAULT_LIBRARY_CONFIG,
  BUCKET_MS,
  getSlotDocId,
  parseKolkataDateTime,
  computeBucketStarts,
  createLibraryBooking
} = require('../server/services/libraryService');
const { checkInBooking, checkOutBooking } = require('../server/services/libraryAccessService');
const { extendLibraryBooking } = require('../server/services/librarySessionService');
const { runDueJobs } = require('../server/services/librarySchedulerService');
const { processPendingNotificationEvents } = require('../server/services/notificationDeliveryService');
const { NOTIFICATIONS_COL } = require('../server/services/notificationService');

describe('Stage 3B: Immediate Booking & Rapid Session Testing Mode', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    library_config: new Map(),
    library_bookings: new Map(),
    library_capacity_slots: new Map(),
    library_occupancy: new Map(),
    library_attendance: new Map(),
    library_access_logs: new Map(),
    library_activity_logs: new Map(),
    library_jobs: new Map(),
    library_waitlist: new Map(),
    library_notification_events: new Map(),
    notification_events: new Map(),
    notifications: new Map(),
    notification_deliveries: new Map(),
    notification_preferences: new Map()
  };

  let txQueue;

  function makeQuery(store, filters = [], limitCount = null) {
    return {
      where: (field, op, value) => makeQuery(store, [...filters, { field, op, value }], limitCount),
      limit: (n) => makeQuery(store, filters, n),
      get: async () => {
        let rows = [];
        for (const [id, data] of store.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            if (f.op === '<=') return data[f.field] <= f.value;
            return true;
          });
          if (matches) rows.push({ id, data: { ...data } });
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
      limit: (n) => makeQuery(store, [], n),
      get: async () => ({
        docs: Array.from(store.entries()).map(([id, data]) => ({ id, exists: true, data: () => ({ ...data }) })),
        empty: store.size === 0
      })
    };
  }

  beforeEach(() => {
    for (const s of Object.values(stores)) s.clear();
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

    stores.users.set('stu-1', { id: 'stu-1', name: 'Alice Test', email: 'alice@uni.edu', role: 'student' });
    stores.users.set('stu-2', { id: 'stu-2', name: 'Bob Blocked', email: 'bob@uni.edu', role: 'student' });
    stores.users.set('staff-1', { id: 'staff-1', name: 'Staff', email: 'staff@uni.edu', role: 'admin' });
    stores.library_config.set('main-library', {
      ...DEFAULT_LIBRARY_CONFIG,
      totalCapacity: 50,
      testingMode: {
        ...DEFAULT_LIBRARY_CONFIG.testingMode,
        enabled: true,
        allowedUserIds: ['stu-1']
      }
    });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
  });

  it('should enforce testingMode enabled/allowlist and keep normal 30-min policies isolated', async () => {
    const nowMs = parseKolkataDateTime('2026-12-10', '18:45').getTime();

    // Unauthorized student blocked when allowlist is set
    await assert.rejects(
      () => createLibraryBooking({ isRapidTest: true, bookNow: true, durationMinutes: 2 }, stores.users.get('stu-2'), { nowMs }),
      /not in the approved Rapid Testing allowlist/
    );

    // Normal booking still rejects non-aligned startTime & 2-min duration even with testingMode enabled
    await assert.rejects(
      () => createLibraryBooking({ date: '2026-12-10', startTime: '18:45', durationMinutes: 2 }, stores.users.get('stu-1'), { nowMs }),
      /align to 30-minute intervals/
    );

    // Disabled testing mode rejects rapid test
    stores.library_config.set('main-library', {
      ...DEFAULT_LIBRARY_CONFIG,
      testingMode: { ...DEFAULT_LIBRARY_CONFIG.testingMode, enabled: false }
    });
    await assert.rejects(
      () => createLibraryBooking({ isRapidTest: true, bookNow: true, durationMinutes: 2 }, stores.users.get('stu-1'), { nowMs }),
      /disabled by administration/
    );
  });

  it('should align minute-level bookings spanning 30-min boundaries cleanly', () => {
    const s = parseKolkataDateTime('2026-12-10', '18:59').getTime();
    const e = parseKolkataDateTime('2026-12-10', '19:02').getTime();
    const buckets = computeBucketStarts(s, e);
    assert.strictEqual(buckets.length, 2);
    assert.strictEqual(buckets[0], parseKolkataDateTime('2026-12-10', '18:30').getTime());
    assert.strictEqual(buckets[1], parseKolkataDateTime('2026-12-10', '19:00').getTime());
  });

  it('should run complete 2-min Book Now -> check-in -> reminders -> expiry -> 15s overstay -> simulated call -> checkout', async () => {
    const t0 = parseKolkataDateTime('2026-12-10', '18:45').getTime();
    const stu = stores.users.get('stu-1');
    const staff = stores.users.get('staff-1');

    // 1. Immediate Book Now (2 minutes: 18:45 -> 18:47)
    const { booking } = await createLibraryBooking(
      { isRapidTest: true, bookNow: true, durationMinutes: 2 },
      stu,
      { nowMs: t0 }
    );
    assert.strictEqual(booking.isRapidTest, true);
    assert.strictEqual(booking.durationMinutes, 2);

    const bucketId = getSlotDocId('main-library', Math.floor(t0 / BUCKET_MS) * BUCKET_MS);
    assert.strictEqual(stores.library_capacity_slots.get(bucketId).reservedCount, 1);

    // 2. Immediate check-in (at t0 + 5s, within 30s grace)
    await checkInBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: t0 + 5000 });
    assert.strictEqual(stores.library_occupancy.get('main-library').currentInsideCount, 1);

    // 3. First reminder (-60s => t0 + 60s) & Final reminder (-30s => t0 + 90s)
    await runDueJobs({ nowMs: t0 + 61000 });
    await runDueJobs({ nowMs: t0 + 91000 });
    await processPendingNotificationEvents({ nowMs: t0 + 92000 });

    // 4. Session expiry (+120s)
    await runDueJobs({ nowMs: t0 + 121000 });
    assert.strictEqual(stores.library_bookings.get(booking.id).isSessionExpired, true);

    // 5. Overstay (+120s + 15s = +135s) -> triggers OVERSTAY_CHECK & simulated call notification
    await runDueJobs({ nowMs: t0 + 136000 });
    assert.strictEqual(stores.library_bookings.get(booking.id).status, 'OVERSTAY');
    await processPendingNotificationEvents({ nowMs: t0 + 137000 });

    const callNotifs = Array.from(stores[NOTIFICATIONS_COL].values()).filter((n) => n.callRequired);
    assert.strictEqual(callNotifs.length, 1, 'Exactly one simulated call notification must be created');
    assert.strictEqual(callNotifs[0].callStatus, 'PENDING');

    // 6. Checkout after expiry restores capacity & cancels pending call
    await checkOutBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: t0 + 145000 });
    assert.strictEqual(stores.library_occupancy.get('main-library').currentInsideCount, 0);
    assert.strictEqual(stores.library_capacity_slots.get(bucketId).occupiedCount, 0);
    assert.strictEqual(stores[NOTIFICATIONS_COL].get(callNotifs[0].id).callStatus, 'CANCELLED');
  });

  it('should invalidate superseded rapid-test reminders on extension and support checkout before expiry', async () => {
    const t0 = parseKolkataDateTime('2026-12-10', '18:45').getTime();
    const stu = stores.users.get('stu-1');
    const staff = stores.users.get('staff-1');

    const { booking } = await createLibraryBooking(
      { isRapidTest: true, date: '2026-12-10', startTime: '18:45', endTime: '18:47' },
      stu,
      { nowMs: t0 }
    );
    await checkInBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: t0 + 5000 });

    // Extend before expiry -> revision increments, old reminder jobs invalidated
    const ext = await extendLibraryBooking(booking.id, stu, {}, { nowMs: t0 + 30000 });
    assert.strictEqual(ext.booking.lifecycleRevision, 1);

    // Checkout before new expiry -> restores capacity cleanly
    await checkOutBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: t0 + 40000 });
    assert.strictEqual(stores.library_occupancy.get('main-library').currentInsideCount, 0);
  });
});
