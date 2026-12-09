// ============================================
// TEST: VIVA MODE, RAPID LIBRARY BOOKING & AUTOMATED CALL VERIFICATION
// Covers:
// - Normal-mode minAdvanceMinutes enforcement vs Viva Mode 0-min lead time
// - Start in 1 min, Start in 2 min, Book Now, 1m & 2m durations, outside-hours custom time
// - Live seat vacancy accounting (RESERVED -> CHECKED_IN -> OVERSTAY -> COMPLETED)
// - 10s demo overstay grace in buildSessionSummary & OVERSTAY_CHECK
// - Exact automated voice message & email suppression for rapid demo sessions
// - Demo +2m extension within same 30m bucket without double-counting capacity
// - Safe Viva Mode deactivation preserving active demo sessions
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const { firestore } = require('../server/firebase');
const {
  DEFAULT_LIBRARY_CONFIG,
  DEFAULT_TESTING_MODE,
  BUCKET_MS,
  getSlotDocId,
  createLibraryBooking,
  updateLibraryConfig
} = require('../server/services/libraryService');
const { checkInBooking, checkOutBooking } = require('../server/services/libraryAccessService');
const { getSessionDetails, extendLibraryBooking } = require('../server/services/librarySessionService');
const { runDueJobs } = require('../server/services/librarySchedulerService');
const { processPendingNotificationEvents, deliveryAdapters } = require('../server/services/notificationDeliveryService');
const { getLiveOccupancySnapshot, invalidateOccupancyCache } = require('../server/services/libraryRealtimeService');
const { NOTIFICATIONS_COL } = require('../server/services/notificationService');

describe('Viva Mode, Rapid Booking & Automated Call Verification', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;
  const origEmailSender = deliveryAdapters.emailSender;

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
  let emailsSent;

  function makeQuery(store, filters = [], limitCount = null) {
    const q = {
      where(field, op, val) {
        return makeQuery(store, [...filters, { field, op, val }], limitCount);
      },
      orderBy() { return q; },
      limit(n) { return makeQuery(store, filters, n); },
      async get() {
        let docs = [];
        for (const [id, data] of store.entries()) {
          let match = true;
          for (const f of filters) {
            const v = data[f.field];
            if (f.op === '==' && v !== f.val) match = false;
            else if (f.op === '<=' && !(v <= f.val)) match = false;
            else if (f.op === 'in' && !(Array.isArray(f.val) && f.val.includes(v))) match = false;
          }
          if (match) docs.push({ id, exists: true, data: () => ({ ...data }) });
        }
        if (limitCount !== null) docs = docs.slice(0, limitCount);
        return { empty: docs.length === 0, size: docs.length, docs };
      }
    };
    return q;
  }

  function makeDocRef(store, id) {
    return {
      id,
      async get() {
        const d = store.get(id);
        return { id, exists: Boolean(d), data: () => (d ? { ...d } : undefined) };
      },
      async set(data, opts = {}) {
        const prev = opts.merge ? (store.get(id) || {}) : {};
        store.set(id, { ...prev, ...data });
      },
      async update(patch) {
        const prev = store.get(id) || {};
        store.set(id, { ...prev, ...patch });
      }
    };
  }

  beforeEach(() => {
    txQueue = Promise.resolve();
    emailsSent = [];
    for (const m of Object.values(stores)) m.clear();
    invalidateOccupancyCache('main-library');

    deliveryAdapters.emailSender = async (msg) => {
      emailsSent.push(msg);
      return { provider: 'brevo', messageId: '<mock@brevo>' };
    };

    firestore.collection = (name) => {
      if (!stores[name]) stores[name] = new Map();
      const store = stores[name];
      return {
        doc: (id) => makeDocRef(store, id),
        where: (f, op, v) => makeQuery(store, [{ field: f, op, val: v }]),
        orderBy: () => makeQuery(store),
        limit: (n) => makeQuery(store, [], n),
        get: () => makeQuery(store).get()
      };
    };

    firestore.runTransaction = (fn) => {
      const next = txQueue.then(() =>
        fn({
          get: async (ref) => ref.get(),
          set: (ref, data, opts) => ref.set(data, opts),
          update: (ref, patch) => ref.update(patch)
        })
      );
      txQueue = next.catch(() => {});
      return next;
    };

    stores.library_config.set('main-library', {
      ...DEFAULT_LIBRARY_CONFIG,
      minAdvanceMinutes: 30,
      testingMode: {
        ...DEFAULT_TESTING_MODE,
        enabled: true,
        overstayGraceSeconds: 10,
        allowedUserIds: ['viva-student-1']
      }
    });

    stores.users.set('viva-student-1', {
      id: 'viva-student-1',
      name: 'Viva Student',
      email: 'viva@university.edu',
      role: 'student'
    });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    deliveryAdapters.emailSender = origEmailSender;
    invalidateOccupancyCache('main-library');
  });

  it('enforces Normal Mode minAdvanceMinutes while allowing Viva Mode Book Now, +1m, +2m, and 1m/2m outside-hours sessions', async () => {
    const admin = { id: 'admin-1', role: 'admin' };
    const student = { id: 'viva-student-1', name: 'Viva Student', email: 'viva@university.edu', role: 'student' };
    const otherStudent = { id: 'other-student', name: 'Other', email: 'other@university.edu', role: 'student' };

    // 23:10 IST -> outside 08:00-22:00 normal hours, and normal student cannot use Viva Mode
    const lateNowMs = new Date('2026-12-06T17:40:00.000Z').getTime(); // 23:10 IST

    await assert.rejects(
      () => createLibraryBooking({ isRapidTest: true, bookNow: true, durationMinutes: 2 }, otherStudent, { nowMs: lateNowMs }),
      /not in the approved Rapid Testing allowlist/
    );

    // Normal mode rejects lead time < 30 min when minAdvanceMinutes = 30
    const morningNowMs = new Date('2026-12-06T04:50:00.000Z').getTime(); // 10:20 IST
    await assert.rejects(
      () => createLibraryBooking({ date: '2026-12-06', startTime: '10:30', durationMinutes: 30 }, student, { nowMs: morningNowMs }),
      /at least 30 minutes in advance/
    );

    // Viva Mode allows startInMinutes = 1 with 1-minute duration even at 23:10 IST
    const res1m = await createLibraryBooking(
      { isRapidTest: true, startInMinutes: 1, durationMinutes: 1 },
      student,
      { nowMs: lateNowMs }
    );
    assert.strictEqual(res1m.booking.durationMinutes, 1);
    assert.strictEqual(res1m.booking.startMs, Math.floor(lateNowMs / 1000) * 1000 + 60000);
    assert.strictEqual(res1m.booking.testPolicySnapshot.overstayGraceSeconds, 10);

    // Cancel and test startInMinutes = 2 with 2-minute duration
    const bDoc = stores.library_bookings.get(res1m.booking.id);
    bDoc.status = 'CANCELLED';
    const res2m = await createLibraryBooking(
      { isRapidTest: true, startInMinutes: 2, durationMinutes: 2 },
      student,
      { nowMs: lateNowMs }
    );
    assert.strictEqual(res2m.booking.durationMinutes, 2);
    assert.strictEqual(res2m.booking.startMs, Math.floor(lateNowMs / 1000) * 1000 + 120000);

    // Admin can safely disable Viva Mode without corrupting existing active demo booking
    await updateLibraryConfig({ testingMode: { enabled: false } }, admin);
    assert.strictEqual(stores.library_bookings.get(res2m.booking.id).status, 'RESERVED');
  });

  it('tracks live seat vacancy (2500 -> 2499 -> inside 1 -> overstay 1 -> 2500), 10s overstay call, +2m extension, and suppresses external emails', async () => {
    const student = { id: 'viva-student-1', name: 'Viva Student', email: 'viva@university.edu', role: 'student' };
    const staff = { id: 'admin-1', name: 'Admin', role: 'admin' };
    const t0 = new Date('2026-12-06T05:00:00.000Z').getTime(); // 10:30:00 IST

    // Before booking: 2500 available, 0 reserved, 0 inside
    const snap0 = await getLiveOccupancySnapshot('main-library', { nowMs: t0, forceRefresh: true });
    assert.strictEqual(snap0.totalCapacity, 2500);
    assert.strictEqual(snap0.remainingBookableCapacity, 2500);
    assert.strictEqual(snap0.reservedNotArrived, 0);
    assert.strictEqual(snap0.recordedPhysicalOccupancy, 0);

    // Book 2-minute session immediately
    const { booking } = await createLibraryBooking(
      { isRapidTest: true, bookNow: true, durationMinutes: 2 },
      student,
      { nowMs: t0 }
    );

    const snap1 = await getLiveOccupancySnapshot('main-library', { nowMs: t0 + 1000, forceRefresh: true });
    assert.strictEqual(snap1.remainingBookableCapacity, 2499);
    assert.strictEqual(snap1.reservedNotArrived, 1);
    assert.strictEqual(snap1.recordedPhysicalOccupancy, 0);

    // Check in -> available stays 2499, reserved 0, inside 1
    await checkInBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: t0 + 5000 });
    const snap2 = await getLiveOccupancySnapshot('main-library', { nowMs: t0 + 6000, forceRefresh: true });
    assert.strictEqual(snap2.remainingBookableCapacity, 2499);
    assert.strictEqual(snap2.reservedNotArrived, 0);
    assert.strictEqual(snap2.recordedPhysicalOccupancy, 1);

    // At 2m + 10s overstay grace -> overstay detected + automated simulated call with exact voice prompt, zero Brevo emails
    const tOverstay = t0 + 131000;
    await runDueJobs(tOverstay);
    await processPendingNotificationEvents(tOverstay);

    const summary = await getSessionDetails(booking.id, student, tOverstay);
    assert.strictEqual(summary.isOverstay, true);

    const callNotifs = [...stores.notifications.values()].filter((n) => n.callRequired && n.relatedBookingId === booking.id);
    assert.strictEqual(callNotifs.length, 1);
    assert.strictEqual(
      callNotifs[0].message,
      'Your ResourceHub library session has expired. Please extend your session or check out of the library.'
    );
    assert.strictEqual(emailsSent.length, 0);

    const snap3 = await getLiveOccupancySnapshot('main-library', { nowMs: tOverstay, forceRefresh: true });
    assert.strictEqual(snap3.recordedPhysicalOccupancy, 1);
    assert.strictEqual(snap3.overstayingOccupants, 1);
    assert.strictEqual(snap3.remainingBookableCapacity, 2499);

    // Extend by +2 minutes within the same 30-min bucket -> does NOT double-increment bucket occupiedCount
    const extRes = await extendLibraryBooking(booking.id, student, { extensionMinutes: 2 }, { nowMs: tOverstay + 1000 });
    assert.strictEqual(extRes.booking.durationMinutes, 4);
    const slotId = getSlotDocId('main-library', Math.floor(t0 / BUCKET_MS) * BUCKET_MS);
    assert.strictEqual(stores.library_capacity_slots.get(slotId).occupiedCount, 1);

    // Checkout -> capacity restored to 2500, reserved 0, inside 0
    await checkOutBooking({ method: 'MANUAL', bookingId: booking.id }, staff, { nowMs: tOverstay + 5000 });
    const snap4 = await getLiveOccupancySnapshot('main-library', { nowMs: tOverstay + 6000, forceRefresh: true });
    assert.strictEqual(snap4.remainingBookableCapacity, 2500);
    assert.strictEqual(snap4.reservedNotArrived, 0);
    assert.strictEqual(snap4.recordedPhysicalOccupancy, 0);
    assert.strictEqual(snap4.overstayingOccupants, 0);
  });

  it('trips and resets Firestore quota circuit breaker on RESOURCE_EXHAUSTED errors', () => {
    const quota = require('../server/utils/firestoreQuota');
    quota.resetQuotaCircuit();
    assert.strictEqual(quota.isQuotaCircuitOpen(), false);
    const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
    err.code = 8;
    assert.strictEqual(quota.isQuotaExhaustedError(err), true);
    const backoff = quota.tripQuotaCircuit(err, 100000);
    assert.ok(backoff >= 60000);
    assert.strictEqual(quota.isQuotaCircuitOpen(110000), true);
    assert.strictEqual(quota.isQuotaCircuitOpen(100000 + backoff + 1), false);
    quota.resetQuotaCircuit();
  });
});
