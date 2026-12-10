// ============================================
// UNIFIEDREPOSITORY.JS - Common Firestore / MongoDB Repository Layer
// Routes reads, writes, queries, atomic increments, and transactions
// to either Firestore (primary) or MongoDB MirrorDocument (failover),
// recording failover mutations in SyncJournal for safe reconciliation.
// ============================================

const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const txContextStorage = new AsyncLocalStorage();
const { firestore } = require('../firebase');
const { mongoose } = require('../mongodb');
const MirrorDocument = require('../models/MirrorDocument');
const SyncJournal = require('../models/SyncJournal');
const { getActiveDb, getRouterConfig, handlePrimaryFailure, getDatabaseStatus } = require('./databaseRouter');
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
    else if (f.op === 'not-in') query[key] = { $nin: Array.isArray(f.val) ? f.val : [] };
    else if (f.op === 'array-contains') query[key] = f.val;
    else if (f.op === 'array-contains-any') query[key] = { $in: Array.isArray(f.val) ? f.val : [] };
  }
  return query;
}

function makeMongoQuery(collectionName, filters = [], sortSpec = null, limitCount = null, mirrorModel = MirrorDocument, session = null) {
  const q = {
    where(field, op, val) {
      return makeMongoQuery(collectionName, [...filters, { field, op, val }], sortSpec, limitCount, mirrorModel, session);
    },
    orderBy(field, dir = 'asc') {
      return makeMongoQuery(collectionName, filters, { [`data.${field}`]: dir === 'desc' ? -1 : 1 }, limitCount, mirrorModel, session);
    },
    limit(n) {
      return makeMongoQuery(collectionName, filters, sortSpec, n, mirrorModel, session);
    },
    async get() {
      const mongoQuery = buildMongoFilter(collectionName, filters);
      let cursor = mirrorModel.find(mongoQuery);
      if (session && typeof cursor.session === 'function') cursor = cursor.session(session);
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
        journalModel,
        session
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
        journalModel,
        session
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
        journalModel,
        session
      });
    }
  };
}

function getRepositoryCollection(collectionName, options = {}) {
  const ctx = txContextStorage.getStore();
  const activeDb = options.forceDb || ctx?.db || getActiveDb();
  if (activeDb === 'mongodb') {
    const mirrorModel = options.mirrorModel || MirrorDocument;
    const journalModel = options.journalModel || SyncJournal;
    const session = options.session !== undefined ? options.session : (ctx?.session || null);
    return {
      doc: (id) => makeMongoDocRef(collectionName, id, { mirrorModel, journalModel, session }),
      where: (field, op, val) => makeMongoQuery(collectionName, [{ field, op, val }], null, null, mirrorModel, session),
      orderBy: (field, dir) => makeMongoQuery(collectionName, [], { [`data.${field}`]: dir === 'desc' ? -1 : 1 }, null, mirrorModel, session),
      limit: (n) => makeMongoQuery(collectionName, [], null, n, mirrorModel, session),
      get: () => makeMongoQuery(collectionName, [], null, null, mirrorModel, session).get()
    };
  }
  return firestore.collection(collectionName);
}

async function executeWithFailover(firestoreFn, mongoFn) {
  const primary = getRouterConfig().primary;
  const activeDb = getActiveDb();

  if (activeDb === 'mongodb') {
    if (primary === 'mongodb') {
      try {
        return await mongoFn();
      } catch (err) {
        const failover = handlePrimaryFailure(err);
        if (failover.failoverTriggered) {
          return firestoreFn();
        }
        throw err;
      }
    }
    return mongoFn();
  }

  try {
    return await firestoreFn();
  } catch (err) {
    if (primary === 'firestore') {
      const failover = handlePrimaryFailure(err);
      if (failover.failoverTriggered) {
        return mongoFn();
      }
    }
    throw err;
  }
}

function makeMongoUnavailableError(message = 'Database is temporarily unavailable. Please try again shortly.') {
  const err = new Error(message);
  err.statusCode = 503;
  err.code = 'DATABASE_UNAVAILABLE';
  err.unavailable = true;
  return err;
}

function createMongoTxWrapper(pendingWrites, session = null) {
  const track = (promise) => {
    const p = Promise.resolve(promise);
    pendingWrites.push(p);
    return p;
  };
  const tx = {
    _db: 'mongodb',
    _session: session,
    get: async (refOrQuery) => refOrQuery.get(),
    set: (ref, data, opts) => track(ref.set(data, opts)),
    update: (ref, patch) => track(ref.update(patch)),
    delete: (ref) => track(ref.delete())
  };
  return tx;
}

async function runUnifiedTransaction(fn, options = {}) {
  const primary = getRouterConfig().primary;
  const activeDb = options.forceDb || getActiveDb();
  if (activeDb === 'mongodb') {
    const hasConnectedMongo = mongoose.connection.readyState === 1 && typeof mongoose.startSession === 'function';
    if (!hasConnectedMongo) {
      if (options.mockSession || options.allowNonTransactionalMock) {
        const pendingWrites = [];
        const tx = createMongoTxWrapper(pendingWrites, options.mockSession || null);
        const result = await txContextStorage.run({ db: 'mongodb', session: options.mockSession || null }, () =>
          fn(tx, options.mockSession || null)
        );
        if (pendingWrites.length > 0) await Promise.all(pendingWrites);
        return result;
      }
      const unavailErr = makeMongoUnavailableError('Primary MongoDB database session is currently unavailable.');
      if (primary === 'mongodb' && !options.disableFailoverRetry) {
        const failover = handlePrimaryFailure(unavailErr);
        if (failover.failoverTriggered) {
          return runUnifiedTransaction(fn, { ...options, forceDb: 'firestore', disableFailoverRetry: true });
        }
      }
      throw unavailErr;
    }

    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        const pendingWrites = [];
        const tx = createMongoTxWrapper(pendingWrites, session);
        result = await txContextStorage.run({ db: 'mongodb', session }, () => fn(tx, session));
        if (pendingWrites.length > 0) {
          await Promise.all(pendingWrites);
        }
      });
      return result;
    } catch (err) {
      if (primary === 'mongodb' && !options.disableFailoverRetry) {
        const failover = handlePrimaryFailure(err);
        if (failover.failoverTriggered) {
          return runUnifiedTransaction(fn, { ...options, forceDb: 'firestore', disableFailoverRetry: true });
        }
      }
      throw err;
    } finally {
      await session.endSession().catch(() => {});
    }
  }

  try {
    return await firestore.runTransaction(async (transaction) => {
      transaction._db = 'firestore';
      transaction._session = null;
      return txContextStorage.run({ db: 'firestore', session: null }, () => fn(transaction, null));
    });
  } catch (err) {
    if (primary === 'firestore' && !options.disableFailoverRetry) {
      const failover = handlePrimaryFailure(err);
      if (failover.failoverTriggered) {
        return runUnifiedTransaction(fn, { ...options, forceDb: 'mongodb', disableFailoverRetry: true });
      }
    }
    throw err;
  }
}

function isCollectionSyncedInMongo(collectionName) {
  if (getRouterConfig().primary === 'mongodb') return true;
  const status = getDatabaseStatus();
  const completed = status.sync?.completedCollections || [];
  if (status.sync?.replicaVerified) return true;
  return completed.includes(collectionName);
}

function assertMongoCollectionReady(collectionName) {
  if (getActiveDb() !== 'mongodb') return;
  if (getRouterConfig().primary === 'mongodb') return;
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
