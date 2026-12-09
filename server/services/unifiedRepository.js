// ============================================
// UNIFIEDREPOSITORY.JS - Common Firestore / MongoDB Repository Layer
// Routes reads, writes, queries, atomic increments, and transactions
// to either Firestore (primary) or MongoDB MirrorDocument (failover),
// recording failover mutations in SyncJournal for safe reconciliation.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { mongoose } = require('../mongodb');
const MirrorDocument = require('../models/MirrorDocument');
const SyncJournal = require('../models/SyncJournal');
const { getActiveDb, handlePrimaryFailure, getDatabaseStatus } = require('./databaseRouter');
const { recordMutation, normalizeFirestoreValue } = require('./syncService');

function buildMongoFilter(collectionName, filters = []) {
  const query = { collectionName, deleted: { $ne: true } };
  for (const f of filters) {
    const key = `data.${f.field}`;
    if (f.op === '==') query[key] = f.val;
    else if (f.op === '!=') query[key] = { $ne: f.val };
    else if (f.op === '<') query[key] = { $lt: f.val };
    else if (f.op === '<=') query[key] = { $lte: f.val };
    else if (f.op === '>') query[key] = { $gt: f.val };
    else if (f.op === '>=') query[key] = { $gte: f.val };
    else if (f.op === 'in') query[key] = { $in: Array.isArray(f.val) ? f.val : [] };
  }
  return query;
}

function makeMongoQuery(collectionName, filters = [], sortSpec = null, limitCount = null, mirrorModel = MirrorDocument) {
  const q = {
    where(field, op, val) {
      return makeMongoQuery(collectionName, [...filters, { field, op, val }], sortSpec, limitCount, mirrorModel);
    },
    orderBy(field, dir = 'asc') {
      return makeMongoQuery(collectionName, filters, { [`data.${field}`]: dir === 'desc' ? -1 : 1 }, limitCount, mirrorModel);
    },
    limit(n) {
      return makeMongoQuery(collectionName, filters, sortSpec, n, mirrorModel);
    },
    async get() {
      const mongoQuery = buildMongoFilter(collectionName, filters);
      let cursor = mirrorModel.find(mongoQuery);
      if (sortSpec) cursor = cursor.sort(sortSpec);
      if (limitCount !== null) cursor = cursor.limit(limitCount);
      const rows = await cursor.lean();
      const docs = rows.map((r) => ({
        id: r.docId,
        exists: true,
        data: () => ({ ...(r.data || {}) })
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs
      };
    }
  };
  return q;
}

function makeMongoDocRef(collectionName, docId, { mirrorModel = MirrorDocument, journalModel = SyncJournal, session = null } = {}) {
  return {
    id: docId,
    async get() {
      const q = mirrorModel.findOne({ collectionName, docId, deleted: { $ne: true } });
      if (session) q.session(session);
      const row = await q.lean();
      return {
        id: docId,
        exists: Boolean(row),
        data: () => (row ? { ...(row.data || {}) } : undefined)
      };
    },
    async set(data, opts = {}) {
      const cleanData = normalizeFirestoreValue(data || {});
      const nowMs = Date.now();
      let nextData = cleanData;
      if (opts.merge) {
        const prevQ = mirrorModel.findOne({ collectionName, docId });
        if (session) prevQ.session(session);
        const prev = await prevQ.lean();
        nextData = { ...(prev?.data || {}), ...cleanData };
      }
      await mirrorModel.updateOne(
        { collectionName, docId },
        {
          $set: { data: nextData, updatedAtMs: nowMs, deleted: false },
          $inc: { version: 1 }
        },
        { upsert: true, session: session || undefined }
      );
      await recordMutation({
        opId: crypto.randomUUID(),
        collectionName,
        docId,
        action: opts.merge ? 'UPDATE' : 'SET',
        payload: cleanData,
        sourceDb: 'mongodb',
        targetDb: 'firestore',
        journalModel
      });
    },
    async update(patch) {
      const cleanPatch = normalizeFirestoreValue(patch || {});
      const nowMs = Date.now();
      const setOps = { updatedAtMs: nowMs, deleted: false };
      for (const [k, v] of Object.entries(cleanPatch)) {
        setOps[`data.${k}`] = v;
      }
      await mirrorModel.updateOne(
        { collectionName, docId },
        { $set: setOps, $inc: { version: 1 } },
        { session: session || undefined }
      );
      await recordMutation({
        opId: crypto.randomUUID(),
        collectionName,
        docId,
        action: 'UPDATE',
        payload: cleanPatch,
        sourceDb: 'mongodb',
        targetDb: 'firestore',
        journalModel
      });
    },
    async delete() {
      const nowMs = Date.now();
      await mirrorModel.updateOne(
        { collectionName, docId },
        { $set: { deleted: true, updatedAtMs: nowMs }, $inc: { version: 1 } },
        { session: session || undefined }
      );
      await recordMutation({
        opId: crypto.randomUUID(),
        collectionName,
        docId,
        action: 'DELETE',
        payload: null,
        sourceDb: 'mongodb',
        targetDb: 'firestore',
        journalModel
      });
    }
  };
}

function getRepositoryCollection(collectionName, options = {}) {
  const activeDb = options.forceDb || getActiveDb();
  if (activeDb === 'mongodb') {
    const mirrorModel = options.mirrorModel || MirrorDocument;
    const journalModel = options.journalModel || SyncJournal;
    return {
      doc: (id) => makeMongoDocRef(collectionName, id, { mirrorModel, journalModel, session: options.session || null }),
      where: (field, op, val) => makeMongoQuery(collectionName, [{ field, op, val }], null, null, mirrorModel),
      orderBy: (field, dir) => makeMongoQuery(collectionName, [], { [`data.${field}`]: dir === 'desc' ? -1 : 1 }, null, mirrorModel),
      limit: (n) => makeMongoQuery(collectionName, [], null, n, mirrorModel),
      get: () => makeMongoQuery(collectionName, [], null, null, mirrorModel).get()
    };
  }
  return firestore.collection(collectionName);
}

async function executeWithFailover(firestoreFn, mongoFn) {
  if (getActiveDb() === 'mongodb') {
    return mongoFn();
  }
  try {
    return await firestoreFn();
  } catch (err) {
    const failover = handlePrimaryFailure(err);
    if (failover.failoverTriggered) {
      return mongoFn();
    }
    throw err;
  }
}

async function runUnifiedTransaction(fn, options = {}) {
  const activeDb = options.forceDb || getActiveDb();
  if (activeDb === 'mongodb') {
    const useSession = mongoose.connection.readyState === 1 && typeof mongoose.startSession === 'function';
    if (!useSession) {
      return fn({
        get: async (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, patch) => ref.update(patch),
        delete: (ref) => ref.delete()
      });
    }
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        const tx = {
          get: async (ref) => ref.get(),
          set: (ref, data, opts) => ref.set(data, opts),
          update: (ref, patch) => ref.update(patch),
          delete: (ref) => ref.delete()
        };
        result = await fn(tx, session);
      });
      return result;
    } finally {
      await session.endSession().catch(() => {});
    }
  }
  return firestore.runTransaction(fn);
}

function isCollectionSyncedInMongo(collectionName) {
  const status = getDatabaseStatus();
  const completed = status.sync?.completedCollections || [];
  if (status.sync?.replicaVerified) return true;
  return completed.includes(collectionName);
}

function assertMongoCollectionReady(collectionName) {
  if (getActiveDb() !== 'mongodb') return;
  const status = getDatabaseStatus();
  const completed = status.sync?.completedCollections || [];
  if (!status.sync?.replicaVerified && !completed.includes(collectionName)) {
    const err = new Error(
      `Collection "${collectionName}" is temporarily unavailable while Cloud Firestore synchronization completes.`
    );
    err.statusCode = 503;
    err.code = 'COLLECTION_NOT_SYNCED';
    err.unavailable = true;
    throw err;
  }
}

module.exports = {
  getRepositoryCollection,
  executeWithFailover,
  runUnifiedTransaction,
  isCollectionSyncedInMongo,
  assertMongoCollectionReady,
  makeMongoDocRef,
  makeMongoQuery
};
