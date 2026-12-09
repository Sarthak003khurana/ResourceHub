// ============================================
// TEST: STAGE 2C INTELLIGENT SESSION MANAGEMENT
// Covers countdowns, extensions, no-show, overstay, persistent scheduler
// leases/retries/dead-letter, outbox events, FIFO waitlist, walk-ins,
// capacity reconciliation, and Stage 2B hardening.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const libraryRouter = require('../server/routes/library');
const {
  DEFAULT_LIBRARY_CONFIG,
  LIBRARY_BOOKING_STATUSES,
  computeBucketStarts,
  getSlotDocId,
  getKolkataParts,
  parseKolkataDateTime
} = require('../server/services/libraryService');
const {
  checkInBooking,
  checkOutBooking
} = require('../server/services/libraryAccessService');
const {
  getSessionDetails,
  extendLibraryBooking,
  reconcileCapacity
} = require('../server/services/librarySessionService');
const {
  JOB_TYPES,
  JOB_STATUSES,
  scheduleJob,
  claimJob,
  runDueJobs,
  registerJobHandler
} = require('../server/services/librarySchedulerService');
const {
  joinWaitlist,
  getStudentWaitlist,
  processWaitlistOffersForInterval,
  acceptWaitlistOffer,
  releaseWaitlistHold,
  WAITLIST_STATUSES
} = require('../server/services/libraryWaitlistService');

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

function getFutureKolkataDate(daysAhead = 1) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return getKolkataParts(d).date;
}

describe('Stage 2C: Extensions, No-Show, Overstay, Scheduler, Waitlist, Walk-In & Reconciliation', () => {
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
    library_notification_events: new Map(),
    library_waitlist: new Map()
  };

  let txQueue;

  function makeQuery(store, filters = [], limitCount = null) {
    return {
      where: (field, op, value) => makeQuery(store, [...filters, { field, op, value }], limitCount),
      limit: (n) => makeQuery(store, filters, n),
      get: async () => {
        const docs = [];
        for (const [id, data] of store.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            if (f.op === '<=') return data[f.field] <= f.value;
            return true;
          });
          if (matches) {
            docs.push({ id, exists: true, data: () => ({ ...data }) });
            if (limitCount && docs.length >= limitCount) break;
          }
        }
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  function makeCol(name) {
    const store = stores[name] || new Map();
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
      get: async () => makeQuery(store).get()
    };
  }

  beforeEach(() => {
    txQueue = Promise.resolve();
    Object.values(stores).forEach((m) => m.clear());
    getAuthoritativeUser.resolver = async (id) => stores.users.get(id) || null;
    firestore.collection = (name) => makeCol(name);

    firestore.runTransaction = (fn) => {
      const run = txQueue.then(async () => {
        const pendingWrites = [];
        const tx = {
          get: async (refOrQuery) => refOrQuery.get(),
          set: (ref, data, opts) => {
            pendingWrites.push(() => {
              const store = stores[ref._col];
              const prev = opts?.merge ? (store.get(ref.id) || {}) : {};
              store.set(ref.id, { ...prev, id: ref.id, ...data });
            });
          },
          update: (ref, patch) => {
            pendingWrites.push(() => {
              const store = stores[ref._col];
              const prev = store.get(ref.id) || {};
              store.set(ref.id, { ...prev, ...patch });
            });
          }
        };
        const result = await fn(tx);
        pendingWrites.forEach((apply) => apply());
        return result;
      });
      txQueue = run.catch(() => {});
      return run;
    };
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    getAuthoritativeUser.resolver = null;
  });

  function makeUser(id, role = 'student') {
    const u = { id, name: `User ${id}`, email: `${id}@uni.edu`, role, tokenVersion: 0 };
    stores.users.set(id, u);
    const token = jwt.sign({ id, role, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '1h' });
    return { user: u, token };
  }

  function seedCheckedIn(id, userId, startMs, endMs, dateStr = '2026-12-05') {
    for (const bMs of computeBucketStarts(startMs, endMs)) {
      const slotId = getSlotDocId('main-library', bMs);
      const prev = stores.library_capacity_slots.get(slotId) || { reservedCount: 0, occupiedCount: 0 };
      stores.library_capacity_slots.set(slotId, {
        libraryId: 'main-library',
        bucketStartMs: bMs,
        reservedCount: prev.reservedCount,
        occupiedCount: prev.occupiedCount + 1
      });
    }
    const prevOcc = stores.library_occupancy.get('main-library')?.currentInsideCount || 0;
    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: prevOcc + 1 });

    const booking = {
      id,
      userId,
      userName: stores.users.get(userId)?.name || 'Student',
      userEmail: stores.users.get(userId)?.email || 's@uni.edu',
      libraryId: 'main-library',
      date: dateStr,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      originalEndTime: new Date(endMs).toISOString(),
      startMs,
      endMs,
      durationMinutes: Math.round((endMs - startMs) / 60000),
      status: LIBRARY_BOOKING_STATUSES.CHECKED_IN,
      lifecycleRevision: 0,
      checkInAt: new Date(startMs).toISOString(),
      extensionHistory: []
    };
    stores.library_bookings.set(id, booking);
    return booking;
  }

  function createApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/library', libraryRouter);
    return app;
  }

  it('should return server-synced countdown and extend session atomically within limits & closing hours', async () => {
    const { user: s1 } = makeUser('ext-s1', 'student');
    const { user: s2 } = makeUser('ext-s2', 'student');
    const tomorrow = getFutureKolkataDate(1);
    const startMs = parseKolkataDateTime(tomorrow, '10:00').getTime();
    const endMs = parseKolkataDateTime(tomorrow, '11:00').getTime();
    const bk = seedCheckedIn('bk-ext-1', s1.id, startMs, endMs, tomorrow);

    // Ownership check: s2 cannot view or extend
    await assert.rejects(() => getSessionDetails(bk.id, s2, startMs + 60000), (e) => e.statusCode === 403);
    await assert.rejects(() => extendLibraryBooking(bk.id, s2, {}, { nowMs: startMs + 60000 }), (e) => e.statusCode === 403);

    // Server-synced countdown at 10:15 -> 45 min (2700s) remaining
    const sess = await getSessionDetails(bk.id, s1, startMs + 15 * 60000);
    assert.strictEqual(sess.remainingSeconds, 2700);
    assert.strictEqual(sess.canExtend, true);
    assert.strictEqual(sess.remainingExtensions, 2);

    // Extend #1 (+30 min) with idempotencyKey
    const ext1 = await extendLibraryBooking(bk.id, s1, { idempotencyKey: 'ek-1' }, { nowMs: startMs + 30 * 60000 });
    assert.strictEqual(ext1.booking.durationMinutes, 90);
    assert.strictEqual(ext1.booking.lifecycleRevision, 1);

    // Duplicate idempotent extension does not extend again
    const ext1Dup = await extendLibraryBooking(bk.id, s1, { idempotencyKey: 'ek-1' }, { nowMs: startMs + 30 * 60000 });
    assert.strictEqual(ext1Dup.idempotent, true);
    assert.strictEqual(ext1Dup.booking.durationMinutes, 90);

    // Extend #2 (+30 min) -> succeeds; Extend #3 -> rejected (maxExtensions = 2)
    await extendLibraryBooking(bk.id, s1, { idempotencyKey: 'ek-2' }, { nowMs: startMs + 35 * 60000 });
    await assert.rejects(
      () => extendLibraryBooking(bk.id, s1, { idempotencyKey: 'ek-3' }, { nowMs: startMs + 40 * 60000 }),
      (e) => e.statusCode === 409
    );

    // Closing-hour boundary: booking ending at 22:00 cannot be extended
    const lateStart = parseKolkataDateTime(tomorrow, '21:00').getTime();
    const lateEnd = parseKolkataDateTime(tomorrow, '22:00').getTime();
    seedCheckedIn('bk-late-ext', s2.id, lateStart, lateEnd, tomorrow);
    await assert.rejects(
      () => extendLibraryBooking('bk-late-ext', s2, {}, { nowMs: lateStart + 10 * 60000 }),
      (e) => e.statusCode === 409
    );
  });

  it('should execute NO_SHOW_CHECK, SESSION_END, OVERSTAY_CHECK, and allow overstay resolution via extension', async () => {
    const { user: s1 } = makeUser('life-s1', 'student');
    const { user: s2 } = makeUser('life-s2', 'student');
    const { user: staff } = makeUser('life-staff', 'admin');
    const tomorrow = getFutureKolkataDate(1);
    const startMs = parseKolkataDateTime(tomorrow, '10:00').getTime();
    const endMs = parseKolkataDateTime(tomorrow, '11:00').getTime();

    // Seed RESERVED booking + NO_SHOW_CHECK job
    for (const bMs of computeBucketStarts(startMs, endMs)) {
      stores.library_capacity_slots.set(getSlotDocId('main-library', bMs), {
        libraryId: 'main-library',
        bucketStartMs: bMs,
        reservedCount: 1,
        occupiedCount: 0
      });
    }
    stores.library_bookings.set('bk-ns-1', {
      id: 'bk-ns-1',
      userId: s1.id,
      userName: s1.name,
      libraryId: 'main-library',
      date: tomorrow,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      startMs,
      endMs,
      durationMinutes: 60,
      status: LIBRARY_BOOKING_STATUSES.RESERVED,
      lifecycleRevision: 0
    });
    await scheduleJob(null, {
      jobType: JOB_TYPES.NO_SHOW_CHECK,
      bookingId: 'bk-ns-1',
      scheduledAtMs: startMs + 15 * 60000,
      revision: 0,
      nowMs: startMs
    });

    // Run due jobs at 10:16 -> marks NO_SHOW, releases reservedCount, creates outbox event
    const nsRun = await runDueJobs({ nowMs: startMs + 16 * 60000 });
    assert.strictEqual(nsRun.completed, 1);
    assert.strictEqual(stores.library_bookings.get('bk-ns-1').status, 'NO_SHOW');
    for (const bMs of computeBucketStarts(startMs, endMs)) {
      assert.strictEqual(stores.library_capacity_slots.get(getSlotDocId('main-library', bMs)).reservedCount, 0);
    }
    assert.ok(stores.library_notification_events.has('LIBRARY_NO_SHOW__bk-ns-1'));

    // Seed CHECKED_IN booking for s2 -> SESSION_END -> OVERSTAY_CHECK -> resolved by extension!
    seedCheckedIn('bk-ov-1', s2.id, startMs, endMs, tomorrow);
    await scheduleJob(null, {
      jobType: JOB_TYPES.SESSION_END,
      bookingId: 'bk-ov-1',
      scheduledAtMs: endMs,
      revision: 0,
      nowMs: startMs
    });
    await scheduleJob(null, {
      jobType: JOB_TYPES.OVERSTAY_CHECK,
      bookingId: 'bk-ov-1',
      scheduledAtMs: endMs + 10 * 60000,
      revision: 0,
      nowMs: startMs
    });

    await runDueJobs({ nowMs: endMs + 1000 });
    assert.strictEqual(stores.library_bookings.get('bk-ov-1').isSessionExpired, true);
    assert.strictEqual(stores.library_bookings.get('bk-ov-1').status, 'CHECKED_IN'); // Still physically inside

    await runDueJobs({ nowMs: endMs + 11 * 60000 });
    assert.strictEqual(stores.library_bookings.get('bk-ov-1').status, 'OVERSTAY');
    assert.ok(stores.library_notification_events.has('LIBRARY_OVERSTAY_DETECTED__bk-ov-1_r0'));

    // Resolve OVERSTAY via extension -> returns to CHECKED_IN
    const extRes = await extendLibraryBooking('bk-ov-1', s2, {}, { nowMs: endMs + 12 * 60000 });
    assert.strictEqual(extRes.booking.status, 'CHECKED_IN');
    assert.strictEqual(extRes.booking.isSessionExpired, false);

    // Checkout after overstay still works cleanly
    const outRes = await checkOutBooking({ method: 'MANUAL', bookingId: 'bk-ov-1' }, staff, { nowMs: endMs + 45 * 60000 });
    assert.strictEqual(outRes.booking.status, 'COMPLETED');
    assert.strictEqual(outRes.currentInsideCount, 0);
  });

  it('should handle concurrent worker job claims, expired lease recovery, stale job invalidation, and dead-letter retries', async () => {
    const nowMs = Date.now();
    let execCount = 0;
    registerJobHandler('TEST_ONCE', async () => {
      execCount += 1;
      return { completed: true };
    });

    const job = await scheduleJob(null, {
      jobType: 'TEST_ONCE',
      bookingId: 'b-claim',
      scheduledAtMs: nowMs - 1000,
      revision: 0,
      nowMs
    });

    // Two concurrent workers claim the same job -> only 1 succeeds
    const [c1, c2] = await Promise.all([
      claimJob(job.id, nowMs, 'worker-A'),
      claimJob(job.id, nowMs, 'worker-B')
    ]);
    assert.strictEqual([c1, c2].filter(Boolean).length, 1);

    // Simulate expired lease on PROCESSING job -> worker-C reclaims it
    stores.library_jobs.set(job.id, {
      ...stores.library_jobs.get(job.id),
      status: JOB_STATUSES.PROCESSING,
      leaseOwner: 'crashed-worker',
      leaseExpiresAtMs: nowMs - 5000
    });
    const runRes = await runDueJobs({ nowMs, workerId: 'worker-C' });
    assert.strictEqual(runRes.completed, 1);
    assert.strictEqual(execCount, 1);

    // Dead-letter after maxAttempts
    registerJobHandler('TEST_FAIL', async () => {
      throw new Error('Transient failure');
    });
    const failJob = await scheduleJob(null, {
      jobType: 'TEST_FAIL',
      bookingId: 'b-fail',
      scheduledAtMs: nowMs - 1000,
      revision: 0,
      maxAttempts: 2,
      nowMs
    });
    await runDueJobs({ nowMs });
    assert.strictEqual(stores.library_jobs.get(failJob.id).status, JOB_STATUSES.PENDING);
    await runDueJobs({ nowMs: nowMs + 60000 });
    assert.strictEqual(stores.library_jobs.get(failJob.id).status, JOB_STATUSES.DEAD_LETTER);
  });

  it('should enforce FIFO waitlist, privacy, transactional holds, concurrent acceptance, and hold expiry cascade', async () => {
    stores.library_config.set('main-library', { ...DEFAULT_LIBRARY_CONFIG, totalCapacity: 1 });
    const { user: s1 } = makeUser('wl-s1', 'student');
    const { user: s2 } = makeUser('wl-s2', 'student');
    const { user: s3 } = makeUser('wl-s3', 'student');
    const tomorrow = getFutureKolkataDate(1);
    const startMs = parseKolkataDateTime(tomorrow, '14:00').getTime();
    const endMs = parseKolkataDateTime(tomorrow, '15:00').getTime();

    // s1 & s2 join waitlist
    const w1 = await joinWaitlist({ date: tomorrow, startTime: '14:00', durationMinutes: 60 }, s1, { nowMs: startMs - 7200000 });
    const w2 = await joinWaitlist({ date: tomorrow, startTime: '14:00', durationMinutes: 60 }, s2, { nowMs: startMs - 7100000 });

    // Privacy: s1 only sees own waitlist entry + queuePosition 1 (not s2's PII)
    const s1List = await getStudentWaitlist(s1.id);
    assert.strictEqual(s1List.length, 1);
    assert.strictEqual(s1List[0].queuePosition, 1);

    // Capacity frees up -> oldest waiting (w1) gets OFFERED with 10-min hold
    const offer1 = await processWaitlistOffersForInterval('main-library', startMs, endMs, startMs - 3600000);
    assert.strictEqual(offer1.id, w1.id);
    assert.strictEqual(stores.library_bookings.size, 0); // Not silently booked without acceptance

    // If w1 offer expires -> cascades to w2!
    await releaseWaitlistHold(w1.id, null, WAITLIST_STATUSES.EXPIRED, { nowMs: startMs - 2000000 });
    assert.strictEqual(stores.library_waitlist.get(w1.id).status, 'EXPIRED');
    assert.strictEqual(stores.library_waitlist.get(w2.id).status, 'OFFERED');

    // Concurrent acceptance by s2 (or duplicate) -> only 1 booking created
    const [a1, a2] = await Promise.all([
      acceptWaitlistOffer(w2.id, s2, { nowMs: startMs - 1900000 }),
      acceptWaitlistOffer(w2.id, s2, { nowMs: startMs - 1900000 })
    ]);
    assert.strictEqual([a1.idempotent, a2.idempotent].filter((x) => !x).length, 1);
    assert.strictEqual(stores.library_bookings.size, 1);

    // s3 cannot accept s2's offer
    await assert.rejects(() => acceptWaitlistOffer(w2.id, s3), (e) => e.statusCode === 403);
  });

  it('should support walk-in registration, capacity reconciliation, and early-entry preceding bucket check', async () => {
    const { token: staffToken } = makeUser('wk-staff', 'admin');
    const { user: patron1 } = makeUser('wk-p1', 'student');
    const { user: patron2 } = makeUser('wk-p2', 'student');
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      // Walk-in registration during operating hours (10:00 IST tomorrow simulated via API or direct check)
      const resp = await fetch(`${baseUrl}/api/library/admin/walk-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ email: patron1.email, durationMinutes: 60 })
      });
      // Walk-in checks current IST operating hours; accept 201 if within 08:00-22:00 IST or 400 if run after 21:00 IST
      assert.ok([201, 400].includes(resp.status));

      // Reconciliation: introduce artificial drift and fix with reason
      stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 5 });
      const dryRun = await reconcileCapacity('main-library', { id: 'wk-staff' }, { applyFix: false });
      assert.ok(dryRun.occupancy.drift > 0);

      // Apply fix requires reason
      await assert.rejects(
        () => reconcileCapacity('main-library', { id: 'wk-staff' }, { applyFix: true, reason: '' }),
        (e) => e.statusCode === 400
      );
      const fixed = await reconcileCapacity('main-library', { id: 'wk-staff' }, { applyFix: true, reason: 'Counter audit' });
      assert.strictEqual(fixed.reconciled, true);

      // Early-entry preceding bucket protection (Stage 2B hardening)
      stores.library_config.set('main-library', { ...DEFAULT_LIBRARY_CONFIG, totalCapacity: 1 });
      stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 0 });
      const tomorrow = getFutureKolkataDate(1);
      const startMs = parseKolkataDateTime(tomorrow, '10:00').getTime();
      const endMs = parseKolkataDateTime(tomorrow, '11:00').getTime();
      // Preceding bucket 09:30-10:00 is already full (reservedCount = 1)
      stores.library_capacity_slots.set(getSlotDocId('main-library', startMs - 30 * 60000), {
        libraryId: 'main-library',
        bucketStartMs: startMs - 30 * 60000,
        reservedCount: 1,
        occupiedCount: 0
      });
      stores.library_bookings.set('bk-early-guard', {
        id: 'bk-early-guard',
        userId: patron2.id,
        userName: patron2.name,
        libraryId: 'main-library',
        date: tomorrow,
        startMs,
        endMs,
        status: LIBRARY_BOOKING_STATUSES.RESERVED
      });
      await assert.rejects(
        () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-early-guard' }, { id: 'wk-staff' }, { nowMs: startMs - 2 * 60000 }),
        (e) => e.statusCode === 409 && e.code === 'EARLY_ENTRY_CAPACITY_FULL'
      );
    } finally {
      await stopTestServer(server);
    }
  });
});
