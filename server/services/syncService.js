// ============================================
// SYNCSERVICE.JS - Controlled Initial Sync, Durable Mutation Journal & Reconciliation
// Preserves exact Firestore document IDs, user IDs, bcrypt hashes, roles,
// timestamps, and detects version conflicts without silent overwrites.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { isMongoConnected } = require('../mongodb');
const { isQuotaCircuitOpen, isQuotaExhaustedError, tripQuotaCircuit } = require('../utils/firestoreQuota');
const { setPendingOperationsCount, updateCollectionSyncState, getDatabaseStatus, persistRouterState } = require('./databaseRouter');
const MirrorDocument = require('../models/MirrorDocument');
const SyncJournal = require('../models/SyncJournal');

const SYNC_COLLECTIONS = [
  'users',
  'items',
  'books',
  'book_copies',
  'book_copy_barcodes',
  'book_loans',
  'equipment',
  'reservations',
  'library_config',
  'library_bookings',
  'library_capacity_slots',
  'library_occupancy',
  'library_attendance',
  'library_access_logs',
  'library_activity_logs',
  'library_waitlist',
  'library_jobs',
  'library_rfid_cards',
  'library_operational_alerts',
  'library_occupancy_snapshots',
  'library_analytics_daily',
  'library_analytics_hourly',
  'library_realtime_events',
  'fines',
  'notifications',
  'notification_events',
  'library_notification_events',
  'notification_deliveries',
  'notification_preferences',
  'notification_devices',
  'announcements',
  'ai_conversations',
  'assistant_conversations',
  'assistant_messages',
  'assistant_action_proposals',
  'ai_quota_state'
];

function normalizeFirestoreValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(normalizeFirestoreValue);
  }
  if (typeof value === 'object') {
    if (typeof value.path === 'string' && typeof value.id === 'string' && value.firestore) {
      return value.path;
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = normalizeFirestoreValue(v);
      }
    }
    return out;
  }
  return value;
}

function computeDocTimestampMs(data) {
  const candidates = [data?.updatedAt, data?.createdAt, data?.passwordChangedAt];
  for (const c of candidates) {
    if (c) {
      const ms = new Date(c).getTime();
      if (Number.isFinite(ms)) return ms;
    }
  }
  return 0;
}

async function runInitialSyncFromFirestore({
  db = firestore,
  collections = SYNC_COLLECTIONS,
  mirrorModel = MirrorDocument,
  overwriteConflicts = false,
  resume = true,
  checkpointState = null
} = {}) {
  if (!isMongoConnected() && mirrorModel === MirrorDocument) {
    throw new Error('MongoDB Atlas is not connected. Cannot run synchronization.');
  }
  if (isQuotaCircuitOpen()) {
    throw new Error('Firestore quota circuit breaker is open. Skipping synchronization to avoid quota exhaustion.');
  }

  const currentSync = checkpointState || getDatabaseStatus().sync || {};
  const completedSet = new Set(resume && Array.isArray(currentSync.completedCollections) ? currentSync.completedCollections : []);
  const collectionStats = resume && currentSync.collectionStats ? { ...currentSync.collectionStats } : {};

  const summary = {
    startedAt: new Date().toISOString(),
    resumedFromCheckpoint: completedSet.size > 0,
    skippedCompleted: 0,
    collectionsSynced: 0,
    recordsProcessed: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    conflicts: []
  };

  for (const colName of collections) {
    if (resume && completedSet.has(colName)) {
      summary.skippedCompleted += 1;
      continue;
    }

    let snap;
    try {
      snap = await db.collection(colName).get();
    } catch (err) {
      if (isQuotaExhaustedError(err)) {
        tripQuotaCircuit(err);
      }
      updateCollectionSyncState({
        expectedCollections: collections,
        completedCollections: [...completedSet],
        collectionStats,
        conflictsCount: summary.conflicts.length,
        summary
      });
      await persistRouterState().catch(() => {});
      throw err;
    }

    summary.collectionsSynced += 1;
    let colInserted = 0;
    let colUpdated = 0;
    let colConflicts = 0;

    for (const doc of snap.docs) {
      summary.recordsProcessed += 1;
      const docId = doc.id;
      const normalized = normalizeFirestoreValue({ id: docId, ...doc.data() });
      const fsUpdatedMs = computeDocTimestampMs(normalized);

      const existing = await mirrorModel.findOne({ collectionName: colName, docId });
      if (!existing) {
        await mirrorModel.create({
          collectionName: colName,
          docId,
          version: 1,
          updatedAtMs: fsUpdatedMs || Date.now(),
          deleted: false,
          data: normalized
        });
        summary.inserted += 1;
        colInserted += 1;
        continue;
      }

      const existingJson = JSON.stringify(existing.data || {});
      const incomingJson = JSON.stringify(normalized);
      if (existingJson === incomingJson && !existing.deleted) {
        summary.unchanged += 1;
        continue;
      }

      if (!overwriteConflicts && existing.updatedAtMs > fsUpdatedMs && fsUpdatedMs > 0) {
        summary.conflicts.push({
          collectionName: colName,
          docId,
          mongoUpdatedAtMs: existing.updatedAtMs,
          firestoreUpdatedAtMs: fsUpdatedMs,
          reason: 'MongoDB record has a newer timestamp than Firestore'
        });
        colConflicts += 1;
        continue;
      }

      await mirrorModel.updateOne(
        { collectionName: colName, docId },
        {
          $set: {
            data: normalized,
            updatedAtMs: fsUpdatedMs || Date.now(),
            deleted: false
          },
          $inc: { version: 1 }
        }
      );
      summary.updated += 1;
      colUpdated += 1;
    }

    completedSet.add(colName);
    collectionStats[colName] = {
      count: snap.docs.length,
      inserted: colInserted,
      updated: colUpdated,
      conflicts: colConflicts,
      lastSyncedAt: new Date().toISOString()
    };

    updateCollectionSyncState({
      expectedCollections: collections,
      completedCollections: [...completedSet],
      collectionStats,
      conflictsCount: summary.conflicts.length,
      summary
    });
    await persistRouterState().catch(() => {});
  }

  summary.completedAt = new Date().toISOString();
  return summary;
}

async function recordMutation({
  opId = crypto.randomUUID(),
  collectionName,
  docId,
  action,
  payload = null,
  version = 1,
  sourceDb = 'mongodb',
  targetDb = 'firestore',
  journalModel = SyncJournal,
  session = null
} = {}) {
  const findQuery = journalModel.findOne({ opId });
  const existing = session && typeof findQuery?.session === 'function'
    ? await findQuery.session(session)
    : await findQuery;
  if (existing) {
    return { recorded: false, duplicate: true, opId };
  }
  const entryDoc = {
    opId,
    collectionName,
    docId,
    action,
    payload: normalizeFirestoreValue(payload),
    version,
    sourceDb,
    targetDb,
    status: 'PENDING',
    createdAtMs: Date.now()
  };
  const created = session
    ? await journalModel.create([entryDoc], { session })
    : await journalModel.create(entryDoc);
  const entry = Array.isArray(created) ? created[0] : created;
  const pendingCount = await journalModel.countDocuments({ status: 'PENDING' });
  setPendingOperationsCount(pendingCount);
  return { recorded: true, duplicate: false, entry };
}

async function reconcilePendingToFirestore({
  db = firestore,
  journalModel = SyncJournal,
  limit = 100
} = {}) {
  if (isQuotaCircuitOpen()) {
    throw new Error('Firestore quota circuit is open. Reconciliation deferred.');
  }

  const pendingOps = await journalModel
    .find({ status: 'PENDING', targetDb: 'firestore' })
    .sort({ createdAtMs: 1 })
    .limit(limit);

  let replayed = 0;
  const conflicts = [];
  const failed = [];

  for (const op of pendingOps) {
    try {
      const docRef = db.collection(op.collectionName).doc(op.docId);
      if (op.action === 'DELETE') {
        await docRef.delete();
      } else if (op.action === 'UPDATE') {
        await docRef.set(op.payload || {}, { merge: true });
      } else {
        await docRef.set(op.payload || {});
      }

      await journalModel.updateOne(
        { opId: op.opId },
        { $set: { status: 'APPLIED', appliedAtMs: Date.now(), error: null } }
      );
      replayed += 1;
    } catch (err) {
      if (isQuotaExhaustedError(err)) {
        tripQuotaCircuit(err);
        throw err;
      }
      await journalModel.updateOne(
        { opId: op.opId },
        { $set: { status: 'FAILED', error: err.message } }
      );
      failed.push({ opId: op.opId, error: err.message });
    }
  }

  const remaining = await journalModel.countDocuments({ status: 'PENDING' });
  setPendingOperationsCount(remaining);
  return { replayed, conflicts, failed, remaining };
}

/**
 * Quota-aware, non-throwing batch sync from MongoDB SyncJournal to secondary Firestore.
 * Defers cleanly when Firestore quota circuit is open or Firestore returns RESOURCE_EXHAUSTED.
 */
async function syncPendingBatchSafe({ db = firestore, journalModel = SyncJournal, limit = 25 } = {}) {
  if (isQuotaCircuitOpen()) {
    return { deferred: true, reason: 'QUOTA_CIRCUIT_OPEN', replayed: 0, remaining: null };
  }
  try {
    const result = await reconcilePendingToFirestore({ db, journalModel, limit });
    return { deferred: false, ...result };
  } catch (err) {
    if (isQuotaExhaustedError(err)) {
      return { deferred: true, reason: 'RESOURCE_EXHAUSTED', replayed: 0, error: err.message };
    }
    return { deferred: true, reason: 'SYNC_ERROR', replayed: 0, error: err.message };
  }
}

module.exports = {
  SYNC_COLLECTIONS,
  normalizeFirestoreValue,
  computeDocTimestampMs,
  runInitialSyncFromFirestore,
  recordMutation,
  reconcilePendingToFirestore,
  syncPendingBatchSafe
};
