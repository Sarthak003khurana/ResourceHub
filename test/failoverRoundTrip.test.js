const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const databaseRouter = require('../server/services/databaseRouter');

describe('Phase 18 Controlled Failover & Failback Safety', () => {
  afterEach(() => {
    databaseRouter.approveFailback({ pendingRemaining: 0, conflictsCount: 0 });
  });

  it('transitions from Firestore NORMAL to DEGRADED_MONGODB on availability failure and blocks unsafe failback while pending ops remain', () => {
    databaseRouter.updateCollectionSyncState({
      expectedCollections: ['users', 'library_bookings', 'library_jobs'],
      completedCollections: ['users', 'library_bookings', 'library_jobs'],
      collectionStats: {},
    });

    const initial = databaseRouter.getDatabaseStatus();
    assert.strictEqual(initial.activeDb, 'firestore');
    assert.strictEqual(initial.writeOwner, 'firestore');
    assert.strictEqual(initial.mode, 'NORMAL');
    assert.strictEqual(initial.sync.replicaVerified, true);

    const quotaErr = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
    quotaErr.code = 8;
    const failover = databaseRouter.handlePrimaryFailure(quotaErr, { mongoConnected: true });
    assert.strictEqual(failover.availabilityError, true);
    assert.strictEqual(failover.failoverTriggered, true);
    assert.strictEqual(failover.mode, 'DEGRADED_MONGODB');

    const degraded = databaseRouter.getDatabaseStatus();
    assert.strictEqual(degraded.activeDb, 'mongodb');
    assert.strictEqual(degraded.writeOwner, 'mongodb');

    // Refuse failback while pending sync journal operations remain
    const blocked = databaseRouter.approveFailback({ pendingRemaining: 3, conflictsCount: 0 });
    assert.strictEqual(blocked.switched, false);
    assert.strictEqual(databaseRouter.getActiveDb(), 'mongodb');

    // Controlled manual failback succeeds once pending ops and conflicts are 0
    const restored = databaseRouter.approveFailback({ pendingRemaining: 0, conflictsCount: 0 });
    assert.strictEqual(restored.switched, true);
    assert.strictEqual(restored.activeDb, 'firestore');
    assert.strictEqual(restored.writeOwner, 'firestore');
    assert.strictEqual(restored.mode, 'NORMAL');
  });
});
