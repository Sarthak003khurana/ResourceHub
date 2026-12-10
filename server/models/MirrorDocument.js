// ============================================
// MIRRORDOCUMENT.JS - Unified ResourceHub MongoDB Mirror Model
// Preserves exact Firestore document IDs, user IDs, bcrypt hashes,
// timestamps, and collection relationships inside the ResourceHub DB.
// ============================================

const mongoose = require('mongoose');

const MirrorDocumentSchema = new mongoose.Schema(
  {
    collectionName: {
      type: String,
      required: true,
      index: true,
      trim: true
    },
    docId: {
      type: String,
      required: true,
      index: true,
      trim: true
    },
    version: {
      type: Number,
      default: 1
    },
    updatedAtMs: {
      type: Number,
      default: () => Date.now(),
      index: true
    },
    deleted: {
      type: Boolean,
      default: false,
      index: true
    },
    data: {
      type: mongoose.Schema.Types.Mixed,
      required: true
    }
  },
  {
    collection: 'rh_documents',
    timestamps: false,
    strict: false
  }
);

MirrorDocumentSchema.index({ collectionName: 1, docId: 1 }, { unique: true });
MirrorDocumentSchema.index({ collectionName: 1, 'data.email': 1 });
MirrorDocumentSchema.index({ collectionName: 1, 'data.userId': 1 });
MirrorDocumentSchema.index({ collectionName: 1, 'data.status': 1 });
MirrorDocumentSchema.index({ collectionName: 1, 'data.libraryId': 1 });
MirrorDocumentSchema.index({ collectionName: 1, 'data.idempotencyKey': 1 });

module.exports = mongoose.models.MirrorDocument || mongoose.model('MirrorDocument', MirrorDocumentSchema);
