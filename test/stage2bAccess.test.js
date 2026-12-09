// ============================================
// TEST: STAGE 2B DIGITAL ACCESS CONTROL, QR, BARCODE & RFID
// Covers pass tokens, replay/forgery protection, check-in/out,
// occupancy accounting, concurrency, attendance, RFID, and book barcodes.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const libraryRouter = require('../server/routes/library');
let itemsRouter = null;
const {
  DEFAULT_LIBRARY_CONFIG,
  LIBRARY_BOOKING_STATUSES,
  computeBucketStarts,
  getSlotDocId
} = require('../server/services/libraryService');
const {
  createQrPassToken,
  verifyQrPassToken,
  createBarcodeCredential,
  sha256Hex
} = require('../server/utils/passToken');
const {
  checkInBooking,
  checkOutBooking,
  getOccupancySummary
} = require('../server/services/libraryAccessService');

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

describe('Stage 2B: Digital Pass Security (QR & Code 128 Barcode)', () => {
  it('should generate signed QR token without PII and reject forged, expired, or wrong-purpose tokens', () => {
    const nowMs = Date.now();
    const qr = createQrPassToken({
      bookingId: 'bk-123',
      passId: 'pass-abc',
      purpose: 'ENTRY',
      ttlSeconds: 600,
      nowMs
    });

    assert.ok(qr.token.startsWith('RH2.'));
    // Must NOT contain raw email or JWT-like user claims
    assert.ok(!qr.token.includes('@'));

    const validRes = verifyQrPassToken(qr.token, 'ENTRY', nowMs + 1000);
    assert.strictEqual(validRes.valid, true);
    assert.strictEqual(validRes.payload.bid, 'bk-123');

    // Wrong purpose
    const wrongPurpose = verifyQrPassToken(qr.token, 'EXIT', nowMs + 1000);
    assert.strictEqual(wrongPurpose.valid, false);
    assert.strictEqual(wrongPurpose.code, 'WRONG_PASS_PURPOSE');

    // Expired
    const expired = verifyQrPassToken(qr.token, 'ENTRY', nowMs + 601 * 1000);
    assert.strictEqual(expired.valid, false);
    assert.strictEqual(expired.code, 'EXPIRED_PASS');

    // Forged signature
    const parts = qr.token.split('.');
    const forged = `${parts[0]}.${parts[1]}.tamperedSignature`;
    const forgedRes = verifyQrPassToken(forged, 'ENTRY', nowMs + 1000);
    assert.strictEqual(forgedRes.valid, false);
    assert.strictEqual(forgedRes.code, 'FORGED_PASS');
  });

  it('should generate opaque Code 128 compatible barcode credentials', () => {
    const bc = createBarcodeCredential();
    assert.match(bc.code, /^RH-[A-F0-9]{12}$/);
    assert.strictEqual(bc.codeHash, sha256Hex(bc.code));
  });
});

describe('Stage 2B: Access Control, Occupancy, Concurrency, RFID & Book Barcodes', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    items: new Map(),
    library_config: new Map(),
    library_bookings: new Map(),
    library_capacity_slots: new Map(),
    library_occupancy: new Map(),
    library_attendance: new Map(),
    library_access_logs: new Map(),
    library_activity_logs: new Map(),
    library_rfid_cards: new Map(),
    library_jobs: new Map(),
    library_notification_events: new Map(),
    library_waitlist: new Map()
  };

  let txQueue;
  let simulateTxFailure;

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
        if (simulateTxFailure) throw new Error('Simulated Firestore DB failure');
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

  function makeUser(id, role = 'student', extra = {}) {
    const u = { id, name: `User ${id}`, email: `${id}@uni.edu`, role, tokenVersion: 0, ...extra };
    stores.users.set(id, u);
    const token = jwt.sign({ id, role, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '1h' });
    return { user: u, token };
  }

  function seedActiveBooking(id, userId, startMs, endMs, extra = {}) {
    const buckets = computeBucketStarts(startMs, endMs);
    for (const bMs of buckets) {
      const slotId = getSlotDocId('main-library', bMs);
      const prev = stores.library_capacity_slots.get(slotId) || { reservedCount: 0, occupiedCount: 0 };
      stores.library_capacity_slots.set(slotId, {
        libraryId: 'main-library',
        bucketStartMs: bMs,
        reservedCount: prev.reservedCount + 1,
        occupiedCount: prev.occupiedCount
      });
    }
    const booking = {
      id,
      userId,
      userName: stores.users.get(userId)?.name || 'Student',
      userEmail: stores.users.get(userId)?.email || 's@uni.edu',
      libraryId: 'main-library',
      date: '2026-12-05',
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      startMs,
      endMs,
      durationMinutes: Math.round((endMs - startMs) / 60000),
      status: LIBRARY_BOOKING_STATUSES.RESERVED,
      createdAt: new Date(startMs - 3600000).toISOString(),
      ...extra
    };
    stores.library_bookings.set(id, booking);
    return booking;
  }

  function createApp() {
    if (!itemsRouter) {
      itemsRouter = require('../server/routes/items');
    }
    const app = express();
    app.use(express.json());
    app.use('/api/library', libraryRouter);
    app.use('/api/items', itemsRouter);
    return app;
  }

  it('should execute full QR pass -> check-in -> no double-counting -> check-out -> restore capacity + attendance', async () => {
    const { token: studentToken } = makeUser('stu-1', 'student');
    const { token: staffToken } = makeUser('staff-1', 'lab_manager');
    const startMs = Date.now() - 2 * 60000; // started 2 min ago (within 15 min grace)
    const endMs = startMs + 60 * 60000; // 1 hour (2 buckets)
    seedActiveBooking('bk-flow-1', 'stu-1', startMs, endMs);

    const { server, baseUrl } = await startTestServer(createApp());
    try {
      // 1. Student fetches digital pass
      const passRes = await fetch(`${baseUrl}/api/library/bookings/bk-flow-1/pass`, {
        headers: { Authorization: `Bearer ${studentToken}` }
      }).then((r) => r.json());
      assert.strictEqual(passRes.pass.passValid, true);
      assert.strictEqual(passRes.pass.purpose, 'ENTRY');
      const entryQr = passRes.pass.qr.token;

      // 2. Unauthorized student cannot invoke scanner check-in
      const unauthScan = await fetch(`${baseUrl}/api/library/access/check-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentToken}` },
        body: JSON.stringify({ method: 'QR', credential: entryQr })
      });
      assert.strictEqual(unauthScan.status, 403);

      // 3. Staff checks student in via QR
      const inRes = await fetch(`${baseUrl}/api/library/access/check-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'QR', credential: entryQr, gateId: 'GATE_A' })
      });
      assert.strictEqual(inRes.status, 200);
      const inBody = await inRes.json();
      assert.strictEqual(inBody.booking.status, 'CHECKED_IN');
      assert.strictEqual(inBody.currentInsideCount, 1);

      // Verify reserved -> occupied conversion without double-counting (0 reserved, 1 occupied)
      const buckets = computeBucketStarts(startMs, endMs);
      for (const bMs of buckets) {
        const slot = stores.library_capacity_slots.get(getSlotDocId('main-library', bMs));
        assert.strictEqual(slot.reservedCount, 0);
        assert.strictEqual(slot.occupiedCount, 1);
      }

      // 4. Token replay must fail
      const replayRes = await fetch(`${baseUrl}/api/library/access/check-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'QR', credential: entryQr })
      });
      assert.strictEqual(replayRes.status, 409);

      // 5. Checked-in booking cannot be cancelled by student
      const cancelCheckedIn = await fetch(`${baseUrl}/api/library/bookings/bk-flow-1/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` }
      });
      assert.strictEqual(cancelCheckedIn.status, 409);

      // 6. Student fetches EXIT pass & checks out
      const exitPass = await fetch(`${baseUrl}/api/library/bookings/bk-flow-1/pass`, {
        headers: { Authorization: `Bearer ${studentToken}` }
      }).then((r) => r.json());
      assert.strictEqual(exitPass.pass.purpose, 'EXIT');

      const outRes = await fetch(`${baseUrl}/api/library/access/check-out`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'QR', credential: exitPass.pass.qr.token })
      });
      assert.strictEqual(outRes.status, 200);
      const outBody = await outRes.json();
      assert.strictEqual(outBody.booking.status, 'COMPLETED');
      assert.strictEqual(outBody.currentInsideCount, 0);

      // Verify all buckets restored to 0 occupied
      for (const bMs of buckets) {
        const slot = stores.library_capacity_slots.get(getSlotDocId('main-library', bMs));
        assert.strictEqual(slot.occupiedCount, 0);
      }

      // 7. Duplicate checkout fails with 409
      const dupOut = await fetch(`${baseUrl}/api/library/access/check-out`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'QR', credential: exitPass.pass.qr.token })
      });
      assert.strictEqual(dupOut.status, 409);

      // 8. Student attendance history & privacy
      const attRes = await fetch(`${baseUrl}/api/library/attendance/me`, {
        headers: { Authorization: `Bearer ${studentToken}` }
      }).then((r) => r.json());
      assert.strictEqual(attRes.attendance.length, 1);
      assert.strictEqual(attRes.attendance[0].status, 'COMPLETED');

      const occStudent = await fetch(`${baseUrl}/api/library/occupancy`, {
        headers: { Authorization: `Bearer ${studentToken}` }
      }).then((r) => r.json());
      assert.strictEqual(occStudent.checkedInVisits, undefined);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should enforce early/late entry, disabled user, physical capacity exhaustion, and checkout after expiry', async () => {
    const { user: staff } = makeUser('staff-2', 'admin');
    makeUser('stu-early', 'student');
    makeUser('stu-late', 'student');
    makeUser('stu-dis', 'student', { disabled: true });
    makeUser('stu-full', 'student');

    const nowMs = Date.now();
    seedActiveBooking('bk-early', 'stu-early', nowMs + 30 * 60000, nowMs + 90 * 60000);
    seedActiveBooking('bk-late', 'stu-late', nowMs - 25 * 60000, nowMs + 35 * 60000);
    seedActiveBooking('bk-dis', 'stu-dis', nowMs - 1 * 60000, nowMs + 59 * 60000);
    seedActiveBooking('bk-full', 'stu-full', nowMs - 1 * 60000, nowMs + 59 * 60000);

    await assert.rejects(
      () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-early' }, staff, { nowMs }),
      (e) => e.statusCode === 409 && e.code === 'EARLY_ENTRY'
    );

    await assert.rejects(
      () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-late' }, staff, { nowMs }),
      (e) => e.statusCode === 409 && e.code === 'LATE_ENTRY_EXPIRED'
    );

    await assert.rejects(
      () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-dis' }, staff, { nowMs }),
      (e) => e.statusCode === 403 && e.code === 'ACCOUNT_DISABLED'
    );

    // Exhaust physical capacity = 1
    stores.library_config.set('main-library', { ...DEFAULT_LIBRARY_CONFIG, totalCapacity: 1 });
    stores.library_occupancy.set('main-library', { libraryId: 'main-library', currentInsideCount: 1 });
    await assert.rejects(
      () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-full' }, staff, { nowMs }),
      (e) => e.statusCode === 409 && e.code === 'PHYSICAL_CAPACITY_EXHAUSTED'
    );

    // Checkout after booking endTime MUST still succeed (never trap a patron)
    const pastEndBooking = seedActiveBooking('bk-overstay', 'stu-full', nowMs - 120 * 60000, nowMs - 30 * 60000, {
      status: LIBRARY_BOOKING_STATUSES.CHECKED_IN,
      checkInAt: new Date(nowMs - 120 * 60000).toISOString()
    });
    const occBefore = await getOccupancySummary('main-library', nowMs);
    assert.strictEqual(occBefore.overdueOccupantsCount, 1);

    const outAfterExpiry = await checkOutBooking({ method: 'MANUAL', bookingId: pastEndBooking.id }, staff, { nowMs });
    assert.strictEqual(outAfterExpiry.booking.status, 'COMPLETED');
  });

  it('should prevent concurrent duplicate check-ins and concurrent duplicate checkouts', async () => {
    const { user: staff } = makeUser('staff-conc', 'admin');
    makeUser('stu-conc', 'student');
    const nowMs = Date.now();
    seedActiveBooking('bk-conc', 'stu-conc', nowMs - 60000, nowMs + 59 * 60000);

    const inResults = await Promise.allSettled([
      checkInBooking({ method: 'MANUAL', bookingId: 'bk-conc' }, staff, { nowMs }),
      checkInBooking({ method: 'MANUAL', bookingId: 'bk-conc' }, staff, { nowMs }),
      checkInBooking({ method: 'MANUAL', bookingId: 'bk-conc' }, staff, { nowMs })
    ]);
    assert.strictEqual(inResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.strictEqual(inResults.filter((r) => r.status === 'rejected').length, 2);

    const outResults = await Promise.allSettled([
      checkOutBooking({ method: 'MANUAL', bookingId: 'bk-conc' }, staff, { nowMs }),
      checkOutBooking({ method: 'MANUAL', bookingId: 'bk-conc' }, staff, { nowMs })
    ]);
    assert.strictEqual(outResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.strictEqual(outResults.filter((r) => r.status === 'rejected').length, 1);
  });

  it('should support RFID registration, duplicate/revoked rejection, simulator check-in, and book barcode lookup', async () => {
    const { token: staffToken } = makeUser('staff-rfid', 'admin');
    makeUser('stu-rfid', 'student');
    makeUser('stu-rfid-2', 'student');
    const nowMs = Date.now();
    seedActiveBooking('bk-rfid', 'stu-rfid', nowMs - 60000, nowMs + 59 * 60000);

    stores.items.set('book-bc-1', {
      id: 'book-bc-1',
      title: 'Clean Code',
      type: 'book',
      isbn: '978-0132350884',
      quantity: 3,
      availableQuantity: 2
    });

    const { server, baseUrl } = await startTestServer(createApp());
    try {
      // Register RFID card
      const reg1 = await fetch(`${baseUrl}/api/library/admin/rfid/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ cardUid: 'AA:BB:CC:DD', userId: 'stu-rfid', label: 'ID Card' })
      });
      assert.strictEqual(reg1.status, 201);
      const card = (await reg1.json()).card;
      assert.strictEqual(card.cardLast4, '****CCDD');

      // Duplicate assignment rejected
      const dupReg = await fetch(`${baseUrl}/api/library/admin/rfid/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ cardUid: 'AABBCCDD', userId: 'stu-rfid-2' })
      });
      assert.strictEqual(dupReg.status, 409);

      // Simulator check-in succeeds
      const simIn = await fetch(`${baseUrl}/api/library/access/check-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'RFID_SIMULATOR', credential: 'aabbccdd' })
      });
      assert.strictEqual(simIn.status, 200);

      // Revoke card -> subsequent RFID scan rejected
      const rev = await fetch(`${baseUrl}/api/library/admin/rfid/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ cardId: card.id })
      });
      assert.strictEqual(rev.status, 200);

      const simOutRevoked = await fetch(`${baseUrl}/api/library/access/check-out`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ method: 'RFID_SIMULATOR', credential: 'AABBCCDD' })
      });
      assert.strictEqual(simOutRevoked.status, 403);

      // Barcode ISBN lookup
      const bcLookup = await fetch(`${baseUrl}/api/items/barcode/9780132350884`, {
        headers: { Authorization: `Bearer ${staffToken}` }
      });
      assert.strictEqual(bcLookup.status, 200);
      const bcData = await bcLookup.json();
      assert.strictEqual(bcData.isEditionLevelMatch, true);
      assert.strictEqual(bcData.matches[0].id, 'book-bc-1');
    } finally {
      await stopTestServer(server);
    }
  });

  it('should roll back cleanly on Firestore transaction failure without partial attendance/occupancy', async () => {
    const { user: staff } = makeUser('staff-fail', 'admin');
    makeUser('stu-fail', 'student');
    const nowMs = Date.now();
    seedActiveBooking('bk-fail', 'stu-fail', nowMs - 60000, nowMs + 59 * 60000);

    simulateTxFailure = true;
    await assert.rejects(
      () => checkInBooking({ method: 'MANUAL', bookingId: 'bk-fail' }, staff, { nowMs })
    );
    assert.strictEqual(stores.library_attendance.size, 0);
    assert.strictEqual(stores.library_occupancy.size, 0);
    assert.strictEqual(stores.library_bookings.get('bk-fail').status, 'RESERVED');
  });
});
