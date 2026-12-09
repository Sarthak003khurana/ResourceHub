// ============================================
// DATABASEROUTER.JS - Centralized Failover & Ownership Router
// Primary: Cloud Firestore | Secondary: MongoDB Atlas
// Guarantees exclusive write ownership, replica-verified failover,
// controlled failback, and zero silent dual-write corruption.
// ============================================

const { isQuotaExhaustedError, tripQuotaCircuit, isQuotaCircuitOpen, getQuotaCircuitStatus } = require('../utils/firestoreQuota');
const { getMongoStatus, isMongoConnected } = require('../mongodb');
const RouterState = require('../models/RouterState');

const MODES = Object.freeze({
  NORMAL: 'NORMAL',
  DEGRADED_MONGODB: 'DEGRADED_MONGODB',
  RECOVERY_REQUIRED: 'RECOVERY_REQUIRED',
  BLOCKED: 'BLOCKED'
});

const routerState = {
  activeDb: 'firestore',
  writeOwner: 'firestore',
  mode: MODES.NORMAL,
  replicaVerified: false,
  expectedCollections: [],
  completedCollections: [],
  pendingCollections: [],
  collectionStats: {},
  conflictsCount: 0,
  lastSyncAt: null,
  lastSyncSummary: null,
  pendingOperations: 0,
  lastError: null,
  failoverActivatedAt: null,
  failoverReason: null
};

function getRouterConfig() {
  return {
    primary: (process.env.DB_PRIMARY || 'firestore').toLowerCase().trim(),
    secondary: (process.env.DB_SECONDARY || 'mongodb').toLowerCase().trim(),
    failoverEnabled: String(process.env.DB_FAILOVER_ENABLED || 'true').toLowerCase() !== 'false',
    autoFailback: String(process.env.DB_AUTO_FAILBACK || 'false').toLowerCase() === 'true'
  };
}

function isDbAvailabilityError(err) {
  if (!err) return false;
  if (isQuotaExhaustedError(err)) return true;
  // gRPC codes: 4 = DEADLINE_EXCEEDED, 8 = RESOURCE_EXHAUSTED, 14 = UNAVAILABLE
  if (err.code === 4 || err.code === 14 || err.status === 4 || err.status === 14) return true;
  const codeStr = String(err.code || '').toUpperCase();
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH'].includes(codeStr)) {
    return true;
  }
  const name = String(err.name || '');
  if (/MongoNetworkError|MongooseServerSelectionError|MongoServerSelectionError/i.test(name)) {
    return true;
  }
  const msg = String(err.message || err.details || '');
  return /UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|Quota exceeded|Server selection timed out|ECONNREFUSED|ETIMEDOUT/i.test(msg);
}

async function persistRouterState(stateModel = RouterState) {
  if (!isMongoConnected() && stateModel === RouterState) return false;
  try {
    await stateModel.updateOne(
      { key: 'primary_router' },
      {
        $set: {
          key: 'primary_router',
          activeDb: routerState.activeDb,
          writeOwner: routerState.writeOwner,
          mode: routerState.mode,
          replicaVerified: routerState.replicaVerified,
          expectedCollections: routerState.expectedCollections,
          completedCollections: routerState.completedCollections,
          pendingCollections: routerState.pendingCollections,
          collectionStats: routerState.collectionStats,
          conflictsCount: routerState.conflictsCount,
          lastSyncAt: routerState.lastSyncAt,
          lastSyncSummary: routerState.lastSyncSummary,
          pendingOperations: routerState.pendingOperations,
          failoverActivatedAt: routerState.failoverActivatedAt,
          failoverReason: routerState.failoverReason,
          lastError: routerState.lastError,
          updatedAt: new Date().toISOString()
        }
      },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
  }
}

async function hydrateRouterState(stateModel = RouterState) {
  if (!isMongoConnected() && stateModel === RouterState) return null;
  try {
    const saved = await stateModel.findOne({ key: 'primary_router' }).lean();
    if (!saved) return null;
    routerState.activeDb = saved.activeDb || 'firestore';
    routerState.writeOwner = saved.writeOwner || 'firestore';
    routerState.mode = saved.mode || MODES.NORMAL;
    routerState.replicaVerified = Boolean(saved.replicaVerified);
    routerState.expectedCollections = Array.isArray(saved.expectedCollections) ? saved.expectedCollections : [];
    routerState.completedCollections = Array.isArray(saved.completedCollections) ? saved.completedCollections : [];
    routerState.pendingCollections = Array.isArray(saved.pendingCollections) ? saved.pendingCollections : [];
    routerState.collectionStats = saved.collectionStats || {};
    routerState.conflictsCount = Number(saved.conflictsCount || 0);
    routerState.lastSyncAt = saved.lastSyncAt || null;
    routerState.lastSyncSummary = saved.lastSyncSummary || null;
    routerState.pendingOperations = Number(saved.pendingOperations || 0);
    routerState.failoverActivatedAt = saved.failoverActivatedAt || null;
    routerState.failoverReason = saved.failoverReason || null;
    routerState.lastError = saved.lastError || null;
    return saved;
  } catch {
    return null;
  }
}

function updateCollectionSyncState({
  expectedCollections = [],
  completedCollections = [],
  collectionStats = {},
  conflictsCount = 0,
  syncedAt = new Date().toISOString(),
  summary = null
} = {}) {
  routerState.expectedCollections = [...expectedCollections];
  routerState.completedCollections = [...completedCollections];
  routerState.pendingCollections = expectedCollections.filter((c) => !completedCollections.includes(c));
  routerState.collectionStats = { ...collectionStats };
  routerState.conflictsCount = Number(conflictsCount || 0);
  routerState.lastSyncAt = syncedAt;
  if (summary) routerState.lastSyncSummary = summary;
  // Strictly verified ONLY when ALL expected collections are completed with 0 conflicts
  routerState.replicaVerified =
    expectedCollections.length > 0 &&
    routerState.pendingCollections.length === 0 &&
    routerState.conflictsCount === 0;
  if (routerState.replicaVerified) {
    routerState.lastError = null;
  }
  persistRouterState().catch(() => {});
}

function canServeDomainInMongo(domain, options = {}) {
  const mongoOk = options.mongoConnected !== undefined ? Boolean(options.mongoConnected) : isMongoConnected();
  if (!mongoOk) return false;
  const done = new Set(routerState.completedCollections || []);
  if (domain === 'auth') return done.has('users');
  if (domain === 'catalog') return done.has('items') || done.has('books');
  if (domain === 'library') {
    return ['users', 'library_config', 'library_bookings', 'library_capacity_slots', 'library_occupancy'].every((c) => done.has(c));
  }
  return routerState.replicaVerified;
}

function markReplicaVerified({ syncedAt = new Date().toISOString(), summary = null } = {}) {
  routerState.replicaVerified = true;
  routerState.pendingCollections = [];
  routerState.lastSyncAt = syncedAt;
  if (summary) routerState.lastSyncSummary = summary;
  routerState.lastError = null;
  persistRouterState().catch(() => {});
}

function setPendingOperationsCount(count) {
  routerState.pendingOperations = Math.max(0, Number(count || 0));
}

function canFailoverToMongo(options = {}) {
  const cfg = getRouterConfig();
  if (!cfg.failoverEnabled || cfg.secondary !== 'mongodb') return false;
  const mongoOk = options.mongoConnected !== undefined ? Boolean(options.mongoConnected) : isMongoConnected();
  if (!mongoOk) return false;
  const replicaOk = options.replicaVerified !== undefined ? Boolean(options.replicaVerified) : routerState.replicaVerified;
  if (!replicaOk) return false;
  return true;
}

function activateFailover(reason = 'Primary database unavailable', options = {}) {
  if (!canFailoverToMongo(options)) {
    routerState.mode = MODES.BLOCKED;
    routerState.lastError = `Failover blocked: MongoDB connected=${options.mongoConnected ?? isMongoConnected()}, replicaVerified=${options.replicaVerified ?? routerState.replicaVerified}`;
    return { activated: false, reason: routerState.lastError, mode: routerState.mode };
  }

  routerState.activeDb = 'mongodb';
  routerState.writeOwner = 'mongodb';
  routerState.mode = MODES.DEGRADED_MONGODB;
  routerState.failoverActivatedAt = new Date().toISOString();
  routerState.failoverReason = String(reason || 'Primary unavailable').slice(0, 200);
  routerState.lastError = routerState.failoverReason;
  persistRouterState().catch(() => {});
  return {
    activated: true,
    activeDb: routerState.activeDb,
    writeOwner: routerState.writeOwner,
    mode: routerState.mode
  };
}

function handlePrimaryFailure(err, options = {}) {
  if (!isDbAvailabilityError(err)) {
    return { failoverTriggered: false, availabilityError: false };
  }
  if (isQuotaExhaustedError(err)) {
    tripQuotaCircuit(err);
  }
  routerState.lastError = String(err.message || err.details || 'Primary DB availability failure').slice(0, 200);
  const res = activateFailover(routerState.lastError, options);
  return {
    failoverTriggered: res.activated,
    availabilityError: true,
    mode: res.mode
  };
}

function approveFailback({ pendingRemaining = 0, conflictsCount = 0 } = {}) {
  if (pendingRemaining > 0 || conflictsCount > 0) {
    routerState.mode = MODES.RECOVERY_REQUIRED;
    return {
      switched: false,
      message: `Cannot fail back while ${pendingRemaining} pending operation(s) or ${conflictsCount} conflict(s) remain.`
    };
  }
  routerState.activeDb = 'firestore';
  routerState.writeOwner = 'firestore';
  routerState.mode = MODES.NORMAL;
  routerState.lastError = null;
  routerState.failoverReason = null;
  return {
    switched: true,
    activeDb: 'firestore',
    writeOwner: 'firestore',
    mode: MODES.NORMAL
  };
}

function getActiveDb() {
  const cfg = getRouterConfig();
  if (cfg.primary === 'mongodb' && isMongoConnected()) {
    return 'mongodb';
  }
  return routerState.activeDb;
}

function resetRouterForTests() {
  routerState.activeDb = 'firestore';
  routerState.writeOwner = 'firestore';
  routerState.mode = MODES.NORMAL;
  routerState.replicaVerified = false;
  routerState.expectedCollections = [];
  routerState.completedCollections = [];
  routerState.pendingCollections = [];
  routerState.collectionStats = {};
  routerState.conflictsCount = 0;
  routerState.lastSyncAt = null;
  routerState.lastSyncSummary = null;
  routerState.pendingOperations = 0;
  routerState.lastError = null;
  routerState.failoverActivatedAt = null;
  routerState.failoverReason = null;
}

function getDatabaseStatus() {
  const cfg = getRouterConfig();
  const quota = getQuotaCircuitStatus();
  const mongo = getMongoStatus();
  return {
    config: cfg,
    activeDb: routerState.activeDb,
    writeOwner: routerState.writeOwner,
    mode: routerState.mode,
    firestore: {
      role: 'primary',
      usingEmulator: Boolean(process.env.FIRESTORE_EMULATOR_HOST),
      circuitOpen: quota.open,
      circuitOpenUntil: quota.openUntil,
      lastError: quota.lastErrorMessage
    },
    mongodb: {
      role: 'secondary',
      isConfigured: mongo.isConfigured,
      isConnected: mongo.isConnected,
      targetDatabase: mongo.targetDatabase,
      activeDatabase: mongo.activeDatabase,
      readyStateName: mongo.readyStateName,
      error: mongo.error
    },
    sync: {
      replicaVerified: routerState.replicaVerified,
      expectedCollections: routerState.expectedCollections,
      completedCollections: routerState.completedCollections,
      pendingCollections: routerState.pendingCollections,
      collectionStats: routerState.collectionStats,
      conflictsCount: routerState.conflictsCount,
      lastSyncAt: routerState.lastSyncAt,
      pendingOperations: routerState.pendingOperations,
      summary: routerState.lastSyncSummary
    },
    failoverActivatedAt: routerState.failoverActivatedAt,
    failoverReason: routerState.failoverReason,
    lastError: routerState.lastError
  };
}

module.exports = {
  MODES,
  getRouterConfig,
  isDbAvailabilityError,
  persistRouterState,
  hydrateRouterState,
  updateCollectionSyncState,
  canServeDomainInMongo,
  markReplicaVerified,
  setPendingOperationsCount,
  canFailoverToMongo,
  activateFailover,
  handlePrimaryFailure,
  approveFailback,
  getActiveDb,
  getDatabaseStatus,
  resetRouterForTests
};
