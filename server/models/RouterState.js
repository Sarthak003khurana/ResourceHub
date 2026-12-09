// ============================================
// ROUTERSTATE.JS - Durable Database Router State in MongoDB
// Persists replicaVerified, lastSyncAt, activeDb, writeOwner, and mode
// across backend restarts so failover/ownership survives process restarts.
// ============================================

const mongoose = require('mongoose');

const RouterStateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'primary_router'
    },
    activeDb: { type: String, default: 'firestore' },
    writeOwner: { type: String, default: 'firestore' },
    mode: { type: String, default: 'NORMAL' },
    replicaVerified: { type: Boolean, default: false },
    expectedCollections: { type: [String], default: [] },
    completedCollections: { type: [String], default: [] },
    pendingCollections: { type: [String], default: [] },
    collectionStats: { type: mongoose.Schema.Types.Mixed, default: {} },
    conflictsCount: { type: Number, default: 0 },
    lastSyncAt: { type: String, default: null },
    lastSyncSummary: { type: mongoose.Schema.Types.Mixed, default: null },
    pendingOperations: { type: Number, default: 0 },
    failoverActivatedAt: { type: String, default: null },
    failoverReason: { type: String, default: null },
    lastError: { type: String, default: null },
    updatedAt: { type: String, default: () => new Date().toISOString() }
  },
  {
    collection: 'rh_router_state',
    timestamps: false
  }
);

module.exports = mongoose.models.RouterState || mongoose.model('RouterState', RouterStateSchema);

