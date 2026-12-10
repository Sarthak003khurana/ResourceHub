// ============================================
// TEST: VIVA BOOKING & READ-PATH FAILOVER REGRESSION
// Verifies:
// 1. Normal booking on Firestore
// 2. 2-minute Viva booking when Firestore hits 8 RESOURCE_EXHAUSTED & MongoDB is active
//    (session-bound reads/writes across config, bookings, slots, jobs & outbox)
// 3. Idempotency key retry on failover without duplicate bookings/jobs/outbox
// 4. Two users competing for the last seat (atomic capacity guard)
// 5. QR check-in + QR checkout restoring occupancy & capacity counts
// 6. Live occupancy, availability timeline & recommended quiet times failover + 503
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const { firestore } = require('../server/firebase');
const { mongoose } = require('../server/mongodb');
const MirrorDocument = require('../server/models/MirrorDocument');
const SyncJournal = require('../server/models/SyncJournal');
const databaseRouter = require('../server/services/databaseRouter');
const quotaUtils = require('../server/utils/firestoreQuota');
const {
  DEFAULT_LIBRARY_CONFIG,
  createLibraryBooking,
  parseKolkataDateTime,
  getSlotDocId
} = require('../server/services/libraryService');
const { checkInBooking, checkOutBooking, getOrRefreshDigitalPass } = require('../server/services/libraryAccessService');
const {
  getLiveOccupancySnapshot,
  getAvailabilityTimeline,
  invalidateOccupancyCache
} = require('../server/services/libraryRealtimeService');
const { getRecommendedQuietTimes } = require('../server/services/libraryAnalyticsService');

function makeQuotaError() {
  const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
  err.code = 8;
  return err;
}

describe('Viva Booking & Library Read-Path Failover Regression', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;
  const origMirrorFindOne = MirrorDocument.findOne;
  const origMirrorFind = MirrorDocument.find;
  const origMirrorUpdateOne = MirrorDocument.updateOne;
  const origJournalFindOne = SyncJournal.findOne;
  const origJournalCreate = SyncJournal.create;
  const origJournalCountDocs = SyncJournal.countDocuments;
  const origStartSession = mongoose.startSession;
  const origReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

  let firestoreStores;
  let mongoRows;
  let journalRows;
  let sessionCallCount;
  let sessionBoundOps;
  let firestoreQuotaBroken;
  let firestoreReadCalls;
  let mongoBroken;
  let activeSessionToken;

  function makeFirestoreRef(store, id) {
    return {
      id,
      async get() {
        firestoreReadCalls += 1;
        if (firestoreQuotaBroken) throw makeQuotaError();
        const val = store.get(id);
        return { id, exists: val !== undefined, data: () => (val ? { ...val } : undefined) };
      },
      async set(data, opts = {}) {
        if (firestoreQuotaBroken) throw makeQuotaError();
        const prev = store.get(id) || {};
        store.set(id, opts.merge ? { ...prev, ...data } : { ...data });
      },
      async update(patch) {
        if (firestoreQuotaBroken) throw makeQuotaError();
        const prev = store.get(id) || {};
        store.set(id, { ...prev, ...patch });
      },
      async delete() {
        if (firestoreQuotaBroken) throw makeQuotaError();
        store.delete(id);
      }
    };
  }

  function installMocks() {
    firestoreStores = new Map();
    mongoRows = new Map();
    journalRows = [];
    sessionCallCount = 0;
    sessionBoundOps = 0;
    firestoreQuotaBroken = false;
    firestoreReadCalls = 0;
    mongoBroken = false;
    activeSessionToken = null;

    const getFsStore = (name) => {
      if (!firestoreStores.has(name)) firestoreStores.set(name, new Map());
      return firestoreStores.get(name);
    };

    firestore.collection = (name) => {
      const store = getFsStore(name);
      const makeQuery = (filters = [], limitN = null) => ({
        where(field, op, val) {
          return makeQuery([...filters, { field, op, val }], limitN);
        },
        orderBy() {
          return makeQuery(filters, limitN);
        },
        limit(n) {
          return makeQuery(filters, n);
        },
        async get() {
          firestoreReadCalls += 1;
          if (firestoreQuotaBroken) throw makeQuotaError();
          let entries = Array.from(store.entries()).filter(([, doc]) =>
            filters.every((f) => {
              if (f.op === '==') return doc[f.field] === f.val;
              if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(doc[f.field]);
              return true;
            })
          );
          if (limitN !== null) entries = entries.slice(0, limitN);
          const docs = entries.map(([id, data]) => ({ id, exists: true, data: () => ({ ...data }) }));
          return { empty: docs.length === 0, size: docs.length, docs };
        }
      });
      return {
        doc: (id) => makeFirestoreRef(store, id),
        where: (field, op, val) => makeQuery([{ field, op, val }]),
        orderBy: () => makeQuery([]),
        limit: (n) => makeQuery([], n),
        get: () => makeQuery([]).get()
      };
    };

    firestore.runTransaction = async (fn) => {
      if (firestoreQuotaBroken) throw makeQuotaError();
      const tx = {
        get: async (refOrQuery) => refOrQuery.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, patch) => ref.update(patch),
        delete: (ref) => ref.delete()
      };
      return fn(tx);
    };

    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => (mongoBroken ? 0 : 1)
    });

    mongoose.startSession = async () => {
      sessionCallCount += 1;
      const myToken = { id: `sess-${sessionCallCount}` };
      return {
        async withTransaction(cb) {
          activeSessionToken = myToken;
          // Snapshot mongoRows for rollback if cb throws
          const snapshot = new Map(Array.from(mongoRows.entries()).map(([k, v]) => [k, { ...v, data: { ...v.data } }]));
          const journalSnapshotLen = journalRows.length;
          try {
            await cb();
          } catch (err) {
            mongoRows = snapshot;
            journalRows.length = journalSnapshotLen;
            throw err;
          } finally {
            activeSessionToken = null;
          }
        },
        async endSession() {}
      };
    };

    const matchMongoQuery = (query, row) => {
      if (!row) return false;
      if (query.collectionName && row.collectionName !== query.collectionName) return false;
      if (query.docId && row.docId !== query.docId) return false;
      if (query.deleted && query.deleted.$ne === true && row.deleted === true) return false;
      for (const [k, cond] of Object.entries(query)) {
        if (!k.startsWith('data.')) continue;
        const field = k.slice(5);
        const val = row.data?.[field];
        if (cond && typeof cond === 'object' && '$in' in cond) {
          if (!cond.$in.includes(val)) return false;
        } else if (val !== cond) {
          return false;
        }
      }
      return true;
    };

    MirrorDocument.findOne = (query) => {
      let boundSess = null;
      const chain = {
        session(s) {
          boundSess = s;
          return chain;
        },
        async lean() {
          if (mongoBroken) throw new Error('Mongo disconnected');
          if (activeSessionToken && boundSess) sessionBoundOps += 1;
          const key = `${query.collectionName}::${query.docId}`;
          const row = mongoRows.get(key);
          return matchMongoQuery(query, row) ? { ...row, data: { ...row.data } } : null;
        }
      };
      return chain;
    };

    MirrorDocument.find = (query) => {
      let boundSess = null;
      let lim = null;
      const chain = {
        session(s) {
          boundSess = s;
          return chain;
        },
        sort() {
          return chain;
        },
        limit(n) {
          lim = n;
          return chain;
        },
        async lean() {
          if (mongoBroken) throw new Error('Mongo disconnected');
          if (activeSessionToken && boundSess) sessionBoundOps += 1;
          let rows = Array.from(mongoRows.values()).filter((r) => matchMongoQuery(query, r));
          if (lim !== null) rows = rows.slice(0, lim);
          return rows.map((r) => ({ ...r, data: { ...r.data } }));
        }
      };
      return chain;
    };

    MirrorDocument.updateOne = async (filter, update, opts = {}) => {
      if (mongoBroken) throw new Error('Mongo disconnected');
      if (activeSessionToken && opts.session) sessionBoundOps += 1;
      const key = `${filter.collectionName}::${filter.docId}`;
      const existing = mongoRows.get(key) || {
        collectionName: filter.collectionName,
        docId: filter.docId,
        data: {},
        version: 0,
        deleted: false
      };
      const nextData = { ...(existing.data || {}) };
      if (update.$set) {
        if (update.$set.data) {
          Object.assign(nextData, update.$set.data);
        }
        for (const [k, v] of Object.entries(update.$set)) {
          if (k.startsWith('data.')) nextData[k.slice(5)] = v;
        }
      }
      mongoRows.set(key, {
        ...existing,
        data: nextData,
        deleted: update.$set?.deleted ?? existing.deleted,
        version: (existing.version || 0) + 1
      });
    };

    SyncJournal.findOne = (query) => {
      const chain = {
        session() { return chain; },
        then(resolve, reject) {
          return Promise.resolve(journalRows.find((r) => r.opId === query.opId) || null).then(resolve, reject);
        }
      };
      return chain;
    };

    SyncJournal.create = async (docOrArr, opts = {}) => {
      if (activeSessionToken && opts.session) sessionBoundOps += 1;
      const arr = Array.isArray(docOrArr) ? docOrArr : [docOrArr];
      journalRows.push(...arr);
      return Array.isArray(docOrArr) ? arr : arr[0];
    };

    SyncJournal.countDocuments = async (query = {}) => {
      if (query.status) return journalRows.filter((r) => r.status === query.status).length;
      return journalRows.length;
    };
  }

  function seedMongoConfig(overrides = {}) {
    const cfg = {
      ...DEFAULT_LIBRARY_CONFIG,
      id: 'main-library',
      isOpen: true,
      totalCapacity: 2500,
      testingMode: {
        ...DEFAULT_LIBRARY_CONFIG.testingMode,
        enabled: true,
        entryGraceSeconds: 90,
        firstReminderSecondsBeforeEnd: 60,
        finalReminderSecondsBeforeEnd: 30,
        overstayGraceSeconds: 10
      },
      ...overrides
    };
    mongoRows.set('library_config::main-library', {
      collectionName: 'library_config',
      docId: 'main-library',
      data: cfg,
      version: 1,
      deleted: false
    });
    return cfg;
  }

  function seedUser(user) {
    firestoreStores.get('users')?.set(user.id, user);
    if (!firestoreStores.has('users')) {
      firestoreStores.set('users', new Map([[user.id, user]]));
    }
    mongoRows.set(`users::${user.id}`, {
      collectionName: 'users',
      docId: user.id,
      data: user,
      version: 1,
      deleted: false
    });
  }

  beforeEach(() => {
    installMocks();
    databaseRouter.resetRouterForTests();
    quotaUtils.resetQuotaCircuit();
    invalidateOccupancyCache('main-library');
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    MirrorDocument.findOne = origMirrorFindOne;
    MirrorDocument.find = origMirrorFind;
    MirrorDocument.updateOne = origMirrorUpdateOne;
    SyncJournal.findOne = origJournalFindOne;
    SyncJournal.create = origJournalCreate;
    SyncJournal.countDocuments = origJournalCountDocs;
    mongoose.startSession = origStartSession;
    if (origReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDescriptor);
    }
    databaseRouter.resetRouterForTests();
    quotaUtils.resetQuotaCircuit();
    invalidateOccupancyCache('main-library');
  });

  it('creates a normal booking cleanly on Firestore primary', async () => {
    const nowMs = parseKolkataDateTime('2026-12-10', '09:00').getTime();
    firestoreStores.set('library_config', new Map([
      ['main-library', { ...DEFAULT_LIBRARY_CONFIG, id: 'main-library', isOpen: true, totalCapacity: 2500 }]
    ]));
    const student = { id: 'stu-fs-1', name: 'Normal Student', email: 'n@example.edu', role: 'student' };

    const res = await createLibraryBooking(
      { date: '2026-12-10', startTime: '11:00', durationMinutes: 60, idempotencyKey: 'fs-norm-1' },
      student,
      { nowMs }
    );

    assert.strictEqual(res.idempotent, false);
    assert.strictEqual(res.booking.durationMinutes, 60);
    assert.strictEqual(databaseRouter.getActiveDb(), 'firestore');
    assert.strictEqual(firestoreStores.get('library_bookings').size, 1);
    assert.ok(firestoreStores.get('library_jobs').size >= 4);
    assert.strictEqual(firestoreStores.get('library_notification_events').size, 1);
  });

  it('handles 2-min Viva booking after 8 RESOURCE_EXHAUSTED on MongoDB with session-bound writes, idempotency, last-seat race, and QR checkout', async () => {
    databaseRouter.markReplicaVerified();
    const nowMs = parseKolkataDateTime('2026-12-10', '10:00').getTime();
    seedMongoConfig({ totalCapacity: 1 });
    const stu1 = { id: 'viva-stu-1', name: 'Viva Student 1', email: 'v1@example.edu', role: 'student', vivaModeAccess: true };
    const stu2 = { id: 'viva-stu-2', name: 'Viva Student 2', email: 'v2@example.edu', role: 'student', vivaModeAccess: true };
    seedUser(stu1);
    seedUser(stu2);

    // Simulate Firestore quota exhaustion right as booking starts
    firestoreQuotaBroken = true;

    const first = await createLibraryBooking(
      { bookNow: true, durationMinutes: 2, isRapidTest: true, idempotencyKey: 'viva-idem-1' },
      stu1,
      { nowMs }
    );

    assert.strictEqual(first.idempotent, false);
    assert.strictEqual(first.booking.isRapidTest, true);
    assert.strictEqual(first.booking.durationMinutes, 2);
    assert.strictEqual(databaseRouter.getActiveDb(), 'mongodb');
    assert.ok(sessionCallCount >= 1, 'Expected MongoDB session.withTransaction to be used');
    assert.ok(sessionBoundOps >= 5, 'Expected MongoDB reads/writes to be bound to the session');

    // Verify lifecycle jobs and notification outbox were created once in MongoDB
    const jobKeys = Array.from(mongoRows.keys()).filter((k) => k.startsWith('library_jobs::'));
    const outboxKeys = Array.from(mongoRows.keys()).filter((k) => k.startsWith('library_notification_events::'));
    assert.strictEqual(outboxKeys.length, 1);
    assert.ok(jobKeys.length >= 4);

    // Retry with same idempotencyKey: must return idempotent: true without duplicating booking/jobs/outbox
    const retry = await createLibraryBooking(
      { bookNow: true, durationMinutes: 2, isRapidTest: true, idempotencyKey: 'viva-idem-1' },
      stu1,
      { nowMs }
    );
    assert.strictEqual(retry.idempotent, true);
    assert.strictEqual(retry.booking.id, first.booking.id);
    assert.strictEqual(
      Array.from(mongoRows.keys()).filter((k) => k.startsWith('library_bookings::')).length,
      1
    );
    assert.strictEqual(
      Array.from(mongoRows.keys()).filter((k) => k.startsWith('library_notification_events::')).length,
      1
    );

    // Competing user for the last seat (capacity=1): must fail with 409
    await assert.rejects(
      () => createLibraryBooking({ bookNow: true, durationMinutes: 2, isRapidTest: true }, stu2, { nowMs }),
      (err) => err.statusCode === 409 && /capacity is full/i.test(err.message)
    );

    // QR Check-In + QR Check-Out on MongoDB must restore occupancy and capacity counts
    const staff = { id: 'admin-1', name: 'Admin', role: 'admin' };
    const checkedIn = await checkInBooking(
      { method: 'QR', credential: first.booking.activeEntryToken },
      staff,
      { nowMs: nowMs + 1000 }
    );
    assert.strictEqual(checkedIn.booking.status, 'CHECKED_IN');
    assert.strictEqual(mongoRows.get('library_occupancy::main-library').data.currentInsideCount, 1);

    const exitPass = await getOrRefreshDigitalPass(first.booking.id, stu1, { nowMs: nowMs + 2000 });
    const checkedOut = await checkOutBooking(
      { method: 'QR', credential: exitPass.qr.token },
      staff,
      { nowMs: nowMs + 60000 }
    );
    assert.strictEqual(checkedOut.booking.status, 'COMPLETED');
    assert.strictEqual(mongoRows.get('library_occupancy::main-library').data.currentInsideCount, 0);

    // Capacity bucket should have reservedCount=0 and occupiedCount=0
    const bucketMs = Math.floor(nowMs / (30 * 60000)) * (30 * 60000);
    const slotRow = mongoRows.get(`library_capacity_slots::${getSlotDocId('main-library', bucketMs)}`);
    assert.strictEqual(slotRow.data.reservedCount, 0);
    assert.strictEqual(slotRow.data.occupiedCount, 0);
  });

  it('routes live occupancy, availability timeline, and recommended quiet times to MongoDB on failover and returns 503 when both DBs fail', async () => {
    databaseRouter.markReplicaVerified();
    const nowMs = parseKolkataDateTime('2026-12-10', '10:00').getTime();
    seedMongoConfig({ totalCapacity: 2500 });
    firestoreQuotaBroken = true;

    const fsCallsBefore = firestoreReadCalls;
    const live = await getLiveOccupancySnapshot('main-library', { nowMs, forceRefresh: true });
    assert.strictEqual(live.totalCapacity, 2500);
    assert.strictEqual(databaseRouter.getActiveDb(), 'mongodb');

    const timeline = await getAvailabilityTimeline('2026-12-10', 'main-library', { nowMs, forceRefresh: true });
    assert.ok(Array.isArray(timeline.slots) && timeline.slots.length > 0);

    const quiet = await getRecommendedQuietTimes({ days: 7, libraryId: 'main-library', nowMs });
    assert.strictEqual(quiet.libraryId, 'main-library');

    // After initial getLibraryConfig tripped failover on the 1st Firestore call,
    // subsequent live/timeline/recommended reads must not hammer Firestore
    assert.strictEqual(firestoreReadCalls - fsCallsBefore, 1);

    // When MongoDB also becomes unavailable, all 3 read paths must return clear 503
    mongoBroken = true;
    await assert.rejects(
      () => getLiveOccupancySnapshot('main-library', { nowMs, forceRefresh: true }),
      (err) => err.statusCode === 503 && err.code === 'DATABASE_UNAVAILABLE'
    );
    await assert.rejects(
      () => getAvailabilityTimeline('2026-12-10', 'main-library', { nowMs, forceRefresh: true }),
      (err) => err.statusCode === 503 && err.code === 'DATABASE_UNAVAILABLE'
    );
    await assert.rejects(
      () => getRecommendedQuietTimes({ days: 7, libraryId: 'main-library', nowMs }),
      (err) => err.statusCode === 503 && err.code === 'DATABASE_UNAVAILABLE'
    );
  });
});
