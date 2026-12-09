// ============================================
// WAITLIST ROUTES - smart priority queue
//
// Covers:
// - sort
// - map
// - filter
// - reduce
// - destructuring
// - Firestore async operations
// ============================================

const express = require('express');
const crypto = require('crypto');

const db = require('../db');

const { requireAuth } = require('../middleware/auth');

const {
  calculatePriority
} = require('../utils/priorityAlgorithm');
const { isQuotaExhaustedError } = require('../utils/firestoreQuota');

const router = express.Router();


// ============================================
// ENRICH WAITLIST ENTRY
// ============================================
//
// Adds:
// - itemTitle
// - userName
// - priorityScore
// - priority breakdown
//
// IMPORTANT:
// Firestore db methods are asynchronous,
// therefore this function must be async.
// ============================================

const ADMIN_ROLES = ['admin', 'lab_manager'];
const VALID_URGENCIES = ['normal', 'high', 'critical'];

async function enrich(entry, itemsMap = null, usersMap = null) {

  const item = itemsMap
    ? itemsMap.get(entry.itemId)
    : await db.findById('items', entry.itemId);

  const user = usersMap
    ? usersMap.get(entry.userId)
    : await db.findById('users', entry.userId);


  const {
    score,
    breakdown
  } = calculatePriority({

    userRole:
      user?.role,

    reliabilityScore:
      user?.reliabilityScore,

    urgency:
      entry.urgency,

    requestedAt:
      entry.requestedAt

  });


  return {

    ...entry,

    itemTitle:
      item
        ? item.title
        : 'Unknown item',

    userName:
      user
        ? user.name
        : 'Unknown user',

    priorityScore:
      score,

    breakdown

  };

}


// ============================================
// GET WAITLIST
// ============================================
//
// GET /api/waitlist
//
// Returns the complete waitlist sorted by
// priority score.
//
// ============================================

router.get(
  '/',
  requireAuth,
  async (req, res) => {

    try {

      // ----------------------------------------
      // Get waitlist from Firestore
      // ----------------------------------------

      const entries =
        await db.get(
          'waitlist'
        );

      // Batched lookups to avoid N+1 queries
      const [allItems, allUsers] = await Promise.all([
        db.get('items'),
        db.get('users')
      ]);
      const itemsMap = new Map((allItems || []).map(i => [i.id, i]));
      const usersMap = new Map((allUsers || []).map(u => [u.id, u]));

      const enriched =
        await Promise.all(
          entries.map(
            entry =>
              enrich(entry, itemsMap, usersMap)
          )
        );


      // ----------------------------------------
      // Sort by highest priority first, deterministic tie-breaker by requestedAt
      // ----------------------------------------

      const list =
        enriched.sort((a, b) => {
          if (b.priorityScore !== a.priorityScore) {
            return b.priorityScore - a.priorityScore;
          }
          return new Date(a.requestedAt || 0).getTime() - new Date(b.requestedAt || 0).getTime();
        });


      // ----------------------------------------
      // Attach queue position per item
      // ----------------------------------------

      const positionByItem = {};


      list.forEach(
        entry => {

          positionByItem[entry.itemId] =
            (
              positionByItem[entry.itemId] ||
              0
            ) + 1;


          entry.position =
            positionByItem[
              entry.itemId
            ];

        }
      );

      // Scope visibility: managers see all; students/faculty see only their own entries with true queue position
      const isManager = ADMIN_ROLES.includes(req.user.role);
      const visibleList = isManager
        ? list
        : list.filter(entry => entry.userId === req.user.id);

      res.json(visibleList);

    }
    catch (error) {

      console.error(
        'Get waitlist error:',
        error
      );

      if (error.statusCode === 503 || isQuotaExhaustedError(error)) {
        return res.status(503).json({
          unavailable: true,
          code: error.code || 'SERVICE_UNAVAILABLE',
          message: error.message || 'Waitlist service is temporarily unavailable.'
        });
      }

      res.status(500).json({

        message:
          'Could not load waitlist'

      });

    }

  }
);


// ============================================
// ADD TO WAITLIST
// ============================================
//
// POST /api/waitlist
//
// Body:
// {
//   itemId,
//   urgency
// }
//
// ============================================

router.post(
  '/',
  requireAuth,
  async (req, res) => {

    try {

      const {
        itemId,
        urgency = 'normal'
      } = req.body;


      // ----------------------------------------
      // Validate item ID
      // ----------------------------------------

      if (!itemId) {

        return res.status(400).json({

          message:
            'itemId is required'

        });

      }

      const normalizedUrgency = String(urgency || 'normal').trim().toLowerCase();
      if (!VALID_URGENCIES.includes(normalizedUrgency)) {
        return res.status(400).json({
          message: `Invalid urgency level. Allowed values: ${VALID_URGENCIES.join(', ')}`
        });
      }


      // ----------------------------------------
      // Check item
      // ----------------------------------------

      const item =
        await db.findById(
          'items',
          itemId
        );


      if (!item) {

        return res.status(404).json({

          message:
            'Item not found'

        });

      }


      // ----------------------------------------
      // Check duplicate waitlist entry
      // ----------------------------------------

      const already =
        await db.findOne(
          'waitlist',
          entry =>
            entry.itemId === itemId &&
            entry.userId === req.user.id
        );


      if (already) {

        return res.status(409).json({

          message:
            'You are already on the waitlist for this item'

        });

      }


      // ----------------------------------------
      // Create waitlist entry
      // ----------------------------------------

      const entry = {

        id:
          crypto.randomUUID(),

        itemId,

        userId:
          req.user.id,

        urgency,

        requestedAt:
          new Date().toISOString(),

        notified:
          false

      };


      const created =
        await db.insert(
          'waitlist',
          entry
        );


      // ----------------------------------------
      // Enrich created entry
      // ----------------------------------------

      const enriched =
        await enrich(created);


      res
        .status(201)
        .json(enriched);

    }
    catch (error) {

      console.error(
        'Create waitlist error:',
        error
      );


      res.status(500).json({

        message:
          'Could not add item to waitlist'

      });

    }

  }
);


// ============================================
// DELETE WAITLIST ENTRY
// ============================================
//
// DELETE /api/waitlist/:id
//
// Users can delete their own entry.
//
// Admin and Lab Manager can delete any entry.
// ============================================

router.delete(
  '/:id',
  requireAuth,
  async (req, res) => {

    try {

      // ----------------------------------------
      // Find waitlist entry
      // ----------------------------------------

      const entry =
        await db.findById(
          'waitlist',
          req.params.id
        );


      if (!entry) {

        return res.status(404).json({

          message:
            'Waitlist entry not found'

        });

      }


      // ----------------------------------------
      // Authorization
      // ----------------------------------------

      const isOwner =
        entry.userId ===
        req.user.id;


      const isAdminRole =
        [
          'admin',
          'lab_manager'
        ].includes(
          req.user.role
        );


      if (
        !isOwner &&
        !isAdminRole
      ) {

        return res.status(403).json({

          message:
            'You can only cancel your own waitlist request'

        });

      }


      // ----------------------------------------
      // Remove entry
      // ----------------------------------------

      const removed =
        await db.remove(
          'waitlist',
          req.params.id
        );


      if (!removed) {

        return res.status(404).json({

          message:
            'Waitlist entry not found'

        });

      }


      res
        .status(204)
        .end();

    }
    catch (error) {

      console.error(
        'Delete waitlist error:',
        error
      );


      res.status(500).json({

        message:
          'Could not remove waitlist entry'

      });

    }

  }
);


// ============================================
// EXPORT
// ============================================

module.exports = router;