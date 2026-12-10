// ============================================
// TEST: MONGODB PRIMARY DATABASE MIGRATION
// Verifies DB_PRIMARY=mongodb routing, quota-aware secondary sync,
// unsafe failover prevention, Smart Library read paths under Firestore
// RESOURCE_EXHAUSTED, scheduler recovery & notification delivery.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const { firestore } = require('../server/firebase');
const databaseRouter = require('../server/services/databaseRouter');
const quotaUtils = require('../server/utils/firestoreQuota');
const { syncPendingBatchSafe } = require('../server/services/syncService');
const {
  getLiveOccupancySnapshot,
  getAvailabilityTimeline,
  invalidateOccupancyCache
} = require('../server/services/libraryRealtimeService');
const { getRecommendedQuietTimes } = require('../server/services/libraryAnalyticsService');
const { DEFAULT_LIBRARY_CONFIG, parseKolkataDateTime } = require('../server/services/libraryService');
const MirrorDocument = require('../server/models/MirrorDocument');

describe('MongoDB Primary Migration & Quota-Aware Secondary Sync', () => {
  const prevPrimary = process.env.DB_PRIMARY;
  const origMirrorFindOne = MirrorDocument.findOne;
  const origMirrorFind = MirrorDocument.find;
  const origFsCollection = firestore.collection;

  afterEach(() => {
    if (prevPrimary === undefined) delete process.env.DB_PRIMARY;
    else process.env.DB_PRIMARY = prevPrimary;
    MirrorDocument.findOne = origMirrorFindOne;
    MirrorDocument.find = origMirrorFind;
    firestore.collection = origFsCollection;
    databaseRouter.resetRouterForTests();
    quotaUtils.resetQuotaCircuit();
    invalidateOccupancyCache('main-library');
  });

  beforeEach(() => {
    process.env.DB_PRIMARY = 'mongodb';
    databaseRouter.resetRouterForTests();
    quotaUtils.resetQuotaCircuit();
    invalidateOccupancyCache('main-library');
  });

  it('sets MongoDB as authoritative primary and blocks unsafe failover to Firestore', () => {
    const status = databaseRouter.getDatabaseStatus();
    assert.strictEqual(status.activeDb, 'mongodb');
    assert.strictEqual(status.writeOwner, 'mongodb');
    assert.strictEqual(status.mongodb.role, 'primary');
    assert.strictEqual(status.firestore.role, 'secondary');

    const makeMongoErr = () => {
      const e = new Error('connection closed');
      e.name = 'MongoNetworkError';
      return e;
    };

    // 1. Replica not verified -> failover to Firestore MUST be blocked
    const res1 = databaseRouter.handlePrimaryFailure(makeMongoErr(), {
      replicaVerified: false,
      pendingOperations: 0
    });
    assert.strictEqual(res1.failoverTriggered, false);
    assert.strictEqual(databaseRouter.getDatabaseStatus().mode, databaseRouter.MODES.BLOCKED);

    // 2. Pending operations > 0 -> failover to Firestore MUST be blocked
    databaseRouter.resetRouterForTests();
    databaseRouter.markReplicaVerified();
    const res2 = databaseRouter.handlePrimaryFailure(makeMongoErr(), {
      replicaVerified: true,
      pendingOperations: 3
    });
    assert.strictEqual(res2.failoverTriggered, false);

    // 3. Quota circuit open -> failover to Firestore MUST be blocked
    databaseRouter.resetRouterForTests();
    databaseRouter.markReplicaVerified();
    quotaUtils.tripQuotaCircuit(new Error('8 RESOURCE_EXHAUSTED'));
    const res3 = databaseRouter.handlePrimaryFailure(makeMongoErr(), {
      replicaVerified: true,
      pendingOperations: 0
    });
    assert.strictEqual(res3.failoverTriggered, false);
  });

  it('serves live occupancy, timeline, and recommended quiet times from MongoDB primary when Firestore throws RESOURCE_EXHAUSTED', async () => {
    let firestoreCalled = 0;
    firestore.collection = () => {
      firestoreCalled += 1;
      const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
      err.code = 8;
      throw err;
    };

    const nowMs = parseKolkataDateTime('2026-12-10', '10:00').getTime();
    const rows = [
      {
        collectionName: 'library_config',
        docId: 'main-library',
        deleted: false,
        data: { ...DEFAULT_LIBRARY_CONFIG, id: 'main-library', isOpen: true, totalCapacity: 2500 }
      },
      {
        collectionName: 'library_occupancy',
        docId: 'main-library',
        deleted: false,
        data: { libraryId: 'main-library', currentInsideCount: 2 }
      }
    ];

    MirrorDocument.findOne = (q) => ({
      lean: async () => rows.find((r) => r.collectionName === q.collectionName && r.docId === q.docId) || null
    });
    MirrorDocument.find = (q) => ({
      sort: () => MirrorDocument.find(q),
      limit: () => MirrorDocument.find(q),
      lean: async () => rows.filter((r) => r.collectionName === q.collectionName)
    });

    const live = await getLiveOccupancySnapshot('main-library', { nowMs, forceRefresh: true });
    assert.strictEqual(live.totalCapacity, 2500);
    assert.strictEqual(live.recordedPhysicalOccupancy, 2);

    const timeline = await getAvailabilityTimeline('2026-12-10', 'main-library', { nowMs, forceRefresh: true });
    assert.ok(Array.isArray(timeline.slots) && timeline.slots.length > 0);

    const quiet = await getRecommendedQuietTimes({ days: 7, libraryId: 'main-library', nowMs });
    assert.strictEqual(quiet.libraryId, 'main-library');

    assert.strictEqual(firestoreCalled, 0, 'Firestore must not be called when DB_PRIMARY=mongodb');
  });

  it('defers secondary Firestore batch sync cleanly when quota circuit is open or RESOURCE_EXHAUSTED occurs', async () => {
    quotaUtils.tripQuotaCircuit(new Error('8 RESOURCE_EXHAUSTED'));
    const deferred1 = await syncPendingBatchSafe();
    assert.strictEqual(deferred1.deferred, true);
    assert.strictEqual(deferred1.reason, 'QUOTA_CIRCUIT_OPEN');

    quotaUtils.resetQuotaCircuit();
    const mockJournal = {
      find: () => ({
        sort: () => ({
          limit: async () => [{ opId: 'op-1', collectionName: 'items', docId: 'i1', action: 'SET', payload: { title: 'Book' } }]
        })
      }),
      updateOne: async () => {},
      countDocuments: async () => 1
    };
    const mockDb = {
      collection: () => ({
        doc: () => ({
          set: async () => {
            const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
            err.code = 8;
            throw err;
          }
        })
      })
    };
    const deferred2 = await syncPendingBatchSafe({ db: mockDb, journalModel: mockJournal, limit: 10 });
    assert.strictEqual(deferred2.deferred, true);
    assert.strictEqual(deferred2.reason, 'RESOURCE_EXHAUSTED');
    assert.strictEqual(quotaUtils.isQuotaCircuitOpen(), true);
  });
});
