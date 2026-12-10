// ============================================
// FINES ROUTES - view and pay fines
//
// Firestore version
// All database operations are asynchronous.
// ============================================

const express = require('express');
const admin = require('firebase-admin');

const db = require('../db');
const { getRepositoryCollection, runUnifiedTransaction } = require('../services/unifiedRepository');

const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('../services/notificationOutboxService');
const { isQuotaExhaustedError } = require('../utils/firestoreQuota');

const router = express.Router();

const ADMIN_ROLES = ['admin', 'lab_manager'];


// ============================================
// GET ALL FINES
// ============================================
//
// GET /api/fines
//
// Normal users:
//   → See only their own fines
//
// Admin / Lab Manager:
//   → Can use ?all=true to see all fines
// ============================================

router.get(
  '/',
  requireAuth,
  async (req, res) => {

    try {

      const all =
        req.query.all === 'true' &&
        ADMIN_ROLES.includes(req.user.role);


      // Firestore db.get() is asynchronous
      const fines =
        await db.get('fines');


      let list = fines;


      // ----------------------------------------
      // Normal users only see their own fines
      // ----------------------------------------

      if (!all) {

        list =
          list.filter(
            fine =>
              fine.userId === req.user.id
          );

      }


      // ----------------------------------------
      // Sort newest fines first
      // ----------------------------------------

      list.sort(
        (a, b) =>
          new Date(b.createdAt) -
          new Date(a.createdAt)
      );

      const enrichedFines = list.map(fine => ({
        ...fine,
        paid: !!fine.paid,
        status: fine.paid ? 'paid' : 'unpaid'
      }));

      res.json(enrichedFines);

    }
    catch (error) {

      console.error(
        'Get fines error:',
        error
      );

      if (error.statusCode === 503 || isQuotaExhaustedError(error)) {
        return res.status(503).json({
          unavailable: true,
          code: error.code || 'SERVICE_UNAVAILABLE',
          message: error.message || 'Fines service is temporarily unavailable.'
        });
      }

      res.status(500).json({

        message:
          'Could not load fines'

      });

    }

  }
);


// ============================================
// PAY FINE
// ============================================
//
// POST /api/fines/:id/pay
//
// User can pay their own fine.
// Admin / Lab Manager can pay any fine.
// ============================================

router.post(
  '/:id/pay',
  requireAuth,
  async (req, res) => {

    try {

      const isAdminRole = ADMIN_ROLES.includes(req.user.role);

      const updated = await runUnifiedTransaction(async (transaction) => {
        const fineRef = getRepositoryCollection('fines', { forceDb: transaction._db, session: transaction._session || null }).doc(req.params.id);
        const fineDoc = await transaction.get(fineRef);
        if (!fineDoc.exists) {
          const err = new Error('Fine not found');
          err.statusCode = 404;
          throw err;
        }

        const fine = { id: fineDoc.id, ...fineDoc.data() };
        const isOwner = fine.userId === req.user.id;

        if (!isOwner && !isAdminRole) {
          const err = new Error('You can only pay your own fines');
          err.statusCode = 403;
          throw err;
        }

        if (fine.paid === true || fine.status === 'paid') {
          const err = new Error('This fine has already been paid');
          err.statusCode = 409;
          throw err;
        }

        const patch = {
          paid: true,
          status: 'paid',
          paidAt: new Date().toISOString()
        };
        transaction.update(fineRef, patch);
        return { ...fine, ...patch };
      });


      if (!updated) {

        return res.status(404).json({

          message:
            'Fine not found'

        });

      }


      enqueueOutboxEvent(null, {
        eventType: NOTIFICATION_EVENT_TYPES.FINE_PAID,
        recipientUserId: updated.userId,
        reservationId: updated.reservationId || null,
        deduplicationKey: `${updated.id}_paid`,
        payload: {
          fineId: updated.id,
          itemTitle: updated.itemTitle || 'Library Fine',
          amount: updated.amount,
          paidAt: updated.paidAt
        }
      }).catch((err) => console.warn('Outbox enqueue warning (fine paid):', err.message));

      res.json(updated);

    }
    catch (error) {

      console.error(
        'Pay fine error:',
        error
      );


      res.status(error.statusCode || 500).json({

        message:
          error.statusCode
            ? error.message
            : 'Could not process fine payment'

      });

    }

  }
);


// ============================================
// EXPORT ROUTER
// ============================================

module.exports = router;