// ============================================
// ADMINDB.JS - Admin Database Status, Sync & Failover Controls
// Strictly admin-only. Never exposes connection strings or secrets.
// ============================================

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const {
  getDatabaseStatus,
  activateFailover,
  approveFailback
} = require('../services/databaseRouter');
const {
  runInitialSyncFromFirestore,
  reconcilePendingToFirestore
} = require('../services/syncService');
const { resetQuotaCircuit } = require('../utils/firestoreQuota');

const router = express.Router();

router.get('/status', requireAuth, allowRoles('admin'), (req, res) => {
  return res.json({
    success: true,
    ...getDatabaseStatus()
  });
});

router.post('/sync', requireAuth, allowRoles('admin'), async (req, res) => {
  try {
    if (req.body?.resetCircuit) {
      resetQuotaCircuit();
    }
    const summary = await runInitialSyncFromFirestore({
      overwriteConflicts: Boolean(req.body?.overwriteConflicts)
    });
    return res.json({
      success: true,
      summary,
      status: getDatabaseStatus()
    });
  } catch (err) {
    return res.status(503).json({
      success: false,
      message: err.message || 'Synchronization failed',
      status: getDatabaseStatus()
    });
  }
});

router.post('/failover', requireAuth, allowRoles('admin'), (req, res) => {
  const result = activateFailover(req.body?.reason || 'Manual administrator failover');
  if (!result.activated) {
    return res.status(409).json({
      success: false,
      message: result.reason,
      status: getDatabaseStatus()
    });
  }
  return res.json({
    success: true,
    message: 'Switched active database to MongoDB Atlas.',
    result,
    status: getDatabaseStatus()
  });
});

router.post('/failback', requireAuth, allowRoles('admin'), async (req, res) => {
  try {
    if (req.body?.resetCircuit) {
      resetQuotaCircuit();
    }
    const reconcile = await reconcilePendingToFirestore();
    const approval = approveFailback({
      pendingRemaining: reconcile.remaining,
      conflictsCount: reconcile.conflicts.length
    });
    if (!approval.switched) {
      return res.status(409).json({
        success: false,
        message: approval.message,
        reconcile,
        status: getDatabaseStatus()
      });
    }
    return res.json({
      success: true,
      message: 'Reconciled pending operations and switched primary ownership back to Firestore.',
      reconcile,
      status: getDatabaseStatus()
    });
  } catch (err) {
    return res.status(503).json({
      success: false,
      message: err.message || 'Failback reconciliation failed',
      status: getDatabaseStatus()
    });
  }
});

module.exports = router;
