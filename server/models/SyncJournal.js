// ============================================
// SYNCJOURNAL.JS - Durable Mutation Journal for Failover & Recovery
// Tracks every mutation during failover/sync with unique opId,
// record version, idempotent replay state, and conflict detection.
// ============================================

const mongoose = require('mongoose');

const SyncJournalSchema = new mongoose.Schema(
  {
    opId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    collectionName: {
      type: String,
      required: true,
      index: true
    },
    docId: {
      type: String,
      required: true,
      index: true
    },
    action: {
      type: String,
      enum: ['SET', 'UPDATE', 'DELETE'],
      required: true
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    version: {
      type: Number,
      default: 1
    },
    sourceDb: {
      type: String,
      enum: ['firestore', 'mongodb'],
      required: true
    },
    targetDb: {
      type: String,
      enum: ['firestore', 'mongodb'],
      required: true
    },
    status: {
      type: String,
      enum: ['PENDING', 'APPLIED', 'CONFLICT', 'FAILED'],
      default: 'PENDING',
      index: true
    },
    error: {
      type: String,
      default: null
    },
    createdAtMs: {
      type: Number,
      default: () => Date.now(),
      index: true
    },
    appliedAtMs: {
      type: Number,
      default: null
    }
  },
  {
    collection: 'rh_sync_journal',
    timestamps: false
  }
);

module.exports = mongoose.models.SyncJournal || mongoose.model('SyncJournal', SyncJournalSchema);
