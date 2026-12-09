// ============================================
// TEST: STAGE 2A SMART LIBRARY CAPACITY ENGINE & ROUTES
// Covers capacity allocation, concurrency, idempotency,
// timezone boundaries, validation, RBAC, and DB failures.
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
  getKolkataParts,
  parseKolkataDateTime,
  computeBucketStarts,
  getSlotDocId
} = require('../server/services/libraryService');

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

describe('Stage 2A Smart Library: Capacity Engine, Validation, Concurrency & RBAC', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    library_config: new Map(),
    library_bookings: new Map(),
    library_capacity_slots: new Map(),
    library_activity_logs: new Map(),
    library_jobs: new Map(),
    library_notification_events: new Map(),
    library_waitlist: new Map()
  };

  let txQueue;
  let simulateTxFailure;

  function makeCol(name) {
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
      where: (field, op, value) => ({
        _col: name,
        get: async () => {
          const docs = [];
          for (const [id, data] of store.entries()) {
            if (op === '==' && data[field] === value) {
              docs.push({ id, exists: true, data: () => ({ ...data }) });
            }
          }
          return { docs, empty: docs.length === 0 };
        }
      }),
      get: async () => {
        const docs = [];
        for (const [id, data] of store.entries()) {
          docs.push({ id, exists: true, data: () => ({ ...data }) });
        }
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  beforeEach(() => {
    txQueue = Promise.resolve();
    simulateTxFailure = false;
    Object.values(stores).forEach((m) => m.clear());

    getAuthoritativeUser.resolver = async (id) => stores.users.get(id) || null;
    firestore.collection = (name) => makeCol(name);

    firestore.runTransaction = (fn) => {
      const run = txQueue.then(async () => {
        if (simulateTxFailure) {
          throw new Error('Simulated Firestore transaction failure');
        }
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

  function createApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/library', libraryRouter);
    return app;
  }

  it('should create a booking, reduce interval availability, keep future intervals independent, and restore on cancel', async () => {
    const { token } = makeUser('s1', 'student');
    const tomorrow = getFutureKolkataDate(1);
    const dayAfter = getFutureKolkataDate(2);
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      // Initial availability = 2500
      const av1 = await fetch(`${baseUrl}/api/library/availability?date=${tomorrow}&startTime=10:00&durationMinutes=60`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json());
      assert.strictEqual(av1.totalCapacity, 2500);
      assert.strictEqual(av1.remainingBookableCapacity, 2500);
      assert.strictEqual(av1.physicalOccupancyTracked, false);
      assert.strictEqual(av1.physicallyOccupiedCapacity, null);

      // Book 10:00-11:00 tomorrow
      const createRes = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '10:00', durationMinutes: 60, idempotencyKey: 'idem-1' })
      });
      assert.strictEqual(createRes.status, 201);
      const created = await createRes.json();
      assert.strictEqual(created.booking.status, 'RESERVED');

      // Duplicate idempotent request returns 200 without consuming extra capacity
      const dupRes = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '10:00', durationMinutes: 60, idempotencyKey: 'idem-1' })
      });
      assert.strictEqual(dupRes.status, 200);
      assert.strictEqual((await dupRes.json()).idempotent, true);

      // Availability for tomorrow 10:00-11:00 is now 2499
      const av2 = await fetch(`${baseUrl}/api/library/availability?date=${tomorrow}&startTime=10:00&durationMinutes=60`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json());
      assert.strictEqual(av2.remainingBookableCapacity, 2499);
      assert.strictEqual(av2.reservedCapacity, 1);

      // Adjacent interval tomorrow 11:00-12:00 is still 2500
      const avAdj = await fetch(`${baseUrl}/api/library/availability?date=${tomorrow}&startTime=11:00&durationMinutes=60`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json());
      assert.strictEqual(avAdj.remainingBookableCapacity, 2500);

      // Day after tomorrow is still 2500
      const avFuture = await fetch(`${baseUrl}/api/library/availability?date=${dayAfter}&startTime=10:00&durationMinutes=60`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json());
      assert.strictEqual(avFuture.remainingBookableCapacity, 2500);

      // Cancel booking -> restores to 2500; duplicate cancel is idempotent
      const can1 = await fetch(`${baseUrl}/api/library/bookings/${created.booking.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason: 'Changed plans' })
      });
      assert.strictEqual(can1.status, 200);
      assert.strictEqual((await can1.json()).booking.status, 'CANCELLED');

      const can2 = await fetch(`${baseUrl}/api/library/bookings/${created.booking.id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.strictEqual(can2.status, 200);
      assert.strictEqual((await can2.json()).idempotent, true);

      const avAfterCancel = await fetch(`${baseUrl}/api/library/availability?date=${tomorrow}&startTime=10:00&durationMinutes=60`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((r) => r.json());
      assert.strictEqual(avAfterCancel.remainingBookableCapacity, 2500);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should allow only 1 of 5 concurrent reservations for the final available place', async () => {
    stores.library_config.set('main-library', { ...DEFAULT_LIBRARY_CONFIG, totalCapacity: 1 });
    const users = [1, 2, 3, 4, 5].map((i) => makeUser(`conc-${i}`, 'student'));
    const tomorrow = getFutureKolkataDate(1);
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      const responses = await Promise.all(
        users.map(({ token }) =>
          fetch(`${baseUrl}/api/library/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ date: tomorrow, startTime: '14:00', durationMinutes: 60 })
          })
        )
      );
      const statuses = responses.map((r) => r.status);
      assert.strictEqual(statuses.filter((s) => s === 201).length, 1);
      assert.strictEqual(statuses.filter((s) => s === 409).length, 4);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should reject overlapping personal reservations, invalid durations, past dates, closed library, and outside hours', async () => {
    const { token } = makeUser('val-u1', 'student');
    const tomorrow = getFutureKolkataDate(1);
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      // Past date
      const past = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: '2020-01-01', startTime: '10:00', durationMinutes: 60 })
      });
      assert.strictEqual(past.status, 400);

      // Invalid duration (45 min)
      const badDur = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '10:00', durationMinutes: 45 })
      });
      assert.strictEqual(badDur.status, 400);

      // Outside operating hours (07:00 before 08:00, and 21:00 + 120m past 22:00)
      const tooEarly = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '07:00', durationMinutes: 60 })
      });
      assert.strictEqual(tooEarly.status, 400);

      const pastClose = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '21:00', durationMinutes: 120 })
      });
      assert.strictEqual(pastClose.status, 400);

      // Valid booking -> 201, then overlapping/second booking -> 409
      const ok = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '10:00', durationMinutes: 120 })
      });
      assert.strictEqual(ok.status, 201);

      const overlap = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '11:00', durationMinutes: 60 })
      });
      assert.strictEqual(overlap.status, 409);

      // Closed library -> 409
      stores.library_config.set('main-library', { ...DEFAULT_LIBRARY_CONFIG, isOpen: false });
      const { token: token2 } = makeUser('val-u2', 'student');
      const closed = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
        body: JSON.stringify({ date: tomorrow, startTime: '15:00', durationMinutes: 60 })
      });
      assert.strictEqual(closed.status, 409);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should enforce student ownership, admin RBAC, safe capacity reduction, and Asia/Kolkata boundaries', async () => {
    const { token: s1Token } = makeUser('own-1', 'student');
    const { token: s2Token } = makeUser('own-2', 'student');
    const { token: adminToken } = makeUser('adm-1', 'admin');
    const tomorrow = getFutureKolkataDate(1);
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      // Student cannot access admin routes
      const studAdminCfg = await fetch(`${baseUrl}/api/library/admin/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s1Token}` },
        body: JSON.stringify({ totalCapacity: 100 })
      });
      assert.strictEqual(studAdminCfg.status, 403);

      const studAdminBookings = await fetch(`${baseUrl}/api/library/admin/bookings`, {
        headers: { Authorization: `Bearer ${s1Token}` }
      });
      assert.strictEqual(studAdminBookings.status, 403);

      // Student 1 books 08:00-09:00 IST (exactly opening hour)
      const res1 = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s1Token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '08:00', durationMinutes: 60 })
      });
      assert.strictEqual(res1.status, 201);
      const b1 = (await res1.json()).booking;
      assert.strictEqual(b1.startTime, parseKolkataDateTime(tomorrow, '08:00').toISOString());

      // Student 2 cannot view or cancel Student 1's booking
      const s2Get = await fetch(`${baseUrl}/api/library/bookings/${b1.id}`, {
        headers: { Authorization: `Bearer ${s2Token}` }
      });
      assert.strictEqual(s2Get.status, 403);

      const s2Cancel = await fetch(`${baseUrl}/api/library/bookings/${b1.id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s2Token}` }
      });
      assert.strictEqual(s2Cancel.status, 403);

      // Admin can view overview and update capacity to 500, but cannot reduce below committed (if occupied=5)
      const startMs = parseKolkataDateTime(tomorrow, '08:00').getTime();
      const [firstBucket] = computeBucketStarts(startMs, startMs + 3600000);
      const slotId = getSlotDocId('main-library', firstBucket);
      stores.library_capacity_slots.get(slotId).occupiedCount = 5; // 1 reserved + 5 occupied = 6 committed

      const badCap = await fetch(`${baseUrl}/api/library/admin/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ totalCapacity: 4 })
      });
      assert.strictEqual(badCap.status, 409);

      const okCap = await fetch(`${baseUrl}/api/library/admin/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ totalCapacity: 500 })
      });
      assert.strictEqual(okCap.status, 200);
      assert.strictEqual((await okCap.json()).config.totalCapacity, 500);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should return HTTP 500 without partial writes when Firestore transaction fails', async () => {
    const { token } = makeUser('fail-u1', 'student');
    const tomorrow = getFutureKolkataDate(1);
    const { server, baseUrl } = await startTestServer(createApp());

    try {
      simulateTxFailure = true;
      const resp = await fetch(`${baseUrl}/api/library/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ date: tomorrow, startTime: '10:00', durationMinutes: 60 })
      });
      assert.strictEqual(resp.status, 500);
      assert.strictEqual(stores.library_bookings.size, 0);
      assert.strictEqual(stores.library_capacity_slots.size, 0);
    } finally {
      await stopTestServer(server);
    }
  });
});
