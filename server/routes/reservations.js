// ============================================
// RESERVATIONS ROUTES - Firestore version
// ============================================
//
// Covers:
// - Book borrowing
// - Book quantity management
// - Equipment time-slot booking
// - Conflict detection
// - Returns
// - Cancellations
// - Condition-based fines
// - Reliability score
//
// BOOK QUANTITY SYSTEM:
// quantity          = total physical copies
// availableQuantity = currently available copies
//
// Example:
// quantity: 10
// availableQuantity: 9
//
// Means:
// 9 out of 10 copies are available.
//
// ============================================

const express = require('express');
const crypto = require('crypto');
const admin = require('firebase-admin');

const {
  requireAuth
} = require('../middleware/auth');

const {
  calculateLateFee,
  calculateConditionFine
} = require('../utils/fineCalculator');
const eventHub = require('../utils/eventEmitter');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('../services/notificationOutboxService');

const router = express.Router();

const ADMIN_ROLES = [
  'admin',
  'lab_manager'
];

const BOOK_LOAN_DAYS = 14;


// ============================================
// FIRESTORE
// ============================================

const firestore =
  admin.firestore();
const { getRepositoryCollection, runUnifiedTransaction } = require('../services/unifiedRepository');

function makeUnifiedCol(name) {
  return {
    doc: (id) => getRepositoryCollection(name).doc(id),
    where: (f, op, v) => getRepositoryCollection(name).where(f, op, v),
    orderBy: (f, d) => getRepositoryCollection(name).orderBy(f, d),
    limit: (n) => getRepositoryCollection(name).limit(n),
    get: () => getRepositoryCollection(name).get()
  };
}

const reservationsCollection = makeUnifiedCol('reservations');

const itemsCollection = makeUnifiedCol('items');

const usersCollection = makeUnifiedCol('users');

const finesCollection = makeUnifiedCol('fines');

const waitlistCollection = makeUnifiedCol('waitlist');

async function notifyTopResourceWaitlist(item) {
  if (!item?.id) return;
  try {
    const snap = await waitlistCollection.where('itemId', '==', item.id).get();
    if (snap.empty) return;
    const candidates = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((w) => !w.status || w.status === 'waiting' || w.status === 'active')
      .sort((a, b) => Number(b.priorityScore || 0) - Number(a.priorityScore || 0));
    const top = candidates[0];
    if (!top || !top.userId) return;
    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.RESOURCE_WAITLIST_AVAILABLE,
      recipientUserId: top.userId,
      resourceId: item.id,
      waitlistId: top.id,
      deduplicationKey: `${top.id}_${Date.now()}`,
      payload: {
        itemTitle: item.title || 'Requested Resource',
        itemType: item.type || 'book',
        itemId: item.id
      }
    });
  } catch (err) {
    console.warn('Waitlist notification skipped:', err.message);
  }
}

const { mongoose, getMongoStatus } = require('../mongodb');
const Book = require('../models/Book');
const { parseReservationRange, rangesOverlap } = require('../utils/dateHelper');

function isMongoConfiguredAndDown() {
  const status = getMongoStatus();
  return status.isConfigured && !status.isConnected;
}


// ============================================
// HELPERS
// ============================================

async function findItemById(itemId) {
  if (mongoose.connection.readyState === 1) {
    const book = await Book.findOne({ id: itemId }).lean();
    if (book) {
      const { _id, ...rest } = book;
      return { id: book.id, ...rest, type: book.type || 'book' };
    }
  }
  const itemDoc = await itemsCollection.doc(itemId).get();
  if (itemDoc.exists) {
    return { id: itemDoc.id, ...itemDoc.data() };
  }
  return null;
}


// ============================================
// EQUIPMENT RESERVATION SCHEDULE
// Privacy-safe endpoint returning occupied slots for equipment
// without exposing borrower identities.
// ============================================
router.get(
  '/equipment-schedule',
  requireAuth,
  async (req, res) => {
    try {
      const snapshot = await reservationsCollection.get();
      const currentUserId = req.user.id;

      const schedule = snapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(r => r.status === 'active' || r.status === 'borrowed')
        .map(r => ({
          id: r.id,
          itemId: r.itemId,
          itemType: r.itemType,
          startDate: r.startDate || r.borrowedAt || r.createdAt,
          endDate: r.endDate || r.dueDate,
          status: r.status,
          isMine: r.userId === currentUserId
        }));

      return res.json(schedule);
    } catch (err) {
      console.error('Equipment schedule error:', err);
      return res.status(500).json({ message: 'Could not load equipment schedule' });
    }
  }
);


// ============================================
// GET ALL RESERVATIONS
//
// Normal users:
// → only their own reservations
//
// Admin / Lab Manager:
// → ?all=true gives all reservations
// ============================================

router.get(
  '/',
  requireAuth,
  async (req, res) => {

    try {

      const all =
        req.query.all === 'true' &&
        ADMIN_ROLES.includes(
          req.user.role
        );


      const snapshot =
        await reservationsCollection.get();


      let list =
        snapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        }));


      // ----------------------------------------
      // Normal users only see their own records
      // ----------------------------------------

      if (!all) {

        list =
          list.filter(
            reservation =>
              reservation.userId ===
              req.user.id
          );

      }


      // ----------------------------------------
      // Add item title
      // ----------------------------------------

      const enriched =
        await Promise.all(

          list.map(
            async reservation => {

              const item =
                await findItemById(
                  reservation.itemId
                );


              return {
                ...reservation,

                itemTitle:
                  item?.title ||
                  'Unknown item',

                // Include quantity information
                // when available.
                quantity:
                  item?.quantity ??
                  null,

                availableQuantity:
                  item?.availableQuantity ??
                  null

              };

            }
          )

        );


      // ----------------------------------------
      // Sort newest first
      // ----------------------------------------

      enriched.sort(
        (a, b) =>
          new Date(b.borrowedAt) -
          new Date(a.borrowedAt)
      );


      res.json(enriched);

    }

    catch (error) {

      console.error(
        'Get reservations error:',
        error
      );


      res.status(500).json({
        message:
          'Failed to load reservations'
      });

    }

  }
);


// ============================================
// CREATE RESERVATION
//
// POST /api/reservations
//
// Body:
//
// {
//   itemId,
//   startDate,
//   endDate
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
        startDate,
        endDate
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


      // ----------------------------------------
      // Get item
      // ----------------------------------------

      const item =
        await findItemById(itemId);

      if (!item) {
        return res.status(404).json({
          message:
            'Item not found'
        });
      }


      if (isMongoConfiguredAndDown()) {
        return res.status(503).json({
          message: 'Book catalog database is temporarily unavailable. Please try again shortly.'
        });
      }

      if (item.status === 'maintenance') {
        return res.status(409).json({
          message: 'This resource is currently under maintenance and cannot be reserved.'
        });
      }

      const now =
        new Date();

      let start =
        startDate
          ? new Date(startDate)
          : now;

      let end;


      // ========================================
      // BOOK RESERVATION
      // ========================================

      if (item.type === 'book') {

        // --------------------------------------
        // QUANTITY SYSTEM
        // --------------------------------------
        //
        // Old books that don't have quantity
        // fields are treated as having 1 copy.
        //
        // This keeps existing Firestore data
        // compatible.
        // --------------------------------------

        const totalQuantity =
          Number(
            item.quantity ?? 1
          );


        const availableQuantity =
          Number(
            item.availableQuantity ??
            totalQuantity
          );


        // --------------------------------------
        // Validate quantity
        // --------------------------------------

        if (
          !Number.isFinite(
            totalQuantity
          ) ||
          totalQuantity < 1
        ) {

          return res.status(409).json({
            message:
              'This book has no valid quantity configured. Please ask the library manager to set the quantity.'
          });

        }


        // --------------------------------------
        // No copies available
        // --------------------------------------

        if (
          !Number.isFinite(
            availableQuantity
          ) ||
          availableQuantity <= 0
        ) {

          return res.status(409).json({
            message:
              'No copies of this book are currently available. Please join the waitlist.'
          });

        }


        // --------------------------------------
        // Books always get 14 days
        // --------------------------------------

        start =
          now;

        end =
          new Date(
            now.getTime() +
            BOOK_LOAN_DAYS *
            86400000
          );

      }


      // ========================================
      // EQUIPMENT RESERVATION
      // ========================================

      else {
        const parsedRange = parseReservationRange(startDate, endDate);
        if (!parsedRange.valid) {
          return res.status(400).json({
            message: parsedRange.message
          });
        }

        start = parsedRange.start;
        end = parsedRange.end;
      }


      // ========================================
      // CREATE RESERVATION
      // ========================================

      const reservationId =
        crypto.randomUUID();


      const reservation = {

        id:
          reservationId,

        itemId,

        userId:
          req.user.id,

        userName:
          req.user.name,

        itemType:
          item.type,

        startDate:
          start.toISOString(),

        endDate:
          end.toISOString(),

        dueDate:
          end.toISOString(),

        borrowedAt:
          now.toISOString(),

        returnedAt:
          null,

        status:
          'active',

        conditionBefore:
          item.conditionRating ??
          10,

        conditionAfter:
          null,

        fineCalculated:
          0

      };


      // ========================================
      // BOOK QUANTITY TRANSACTION
      // ========================================
      //
      // For books we use a Firestore transaction.
      //
      // This prevents two users from borrowing
      // the final copy at exactly the same time.
      //
      // Example:
      //
      // 1 available
      //
      // User A → gets the copy
      // User B → rejected
      //
      // ========================================

      let mongoUpdatedBook = null;

      if (item.type === 'book') {
        if (mongoose.connection.readyState === 1) {
          // Atomic MongoDB loan operation: decrements availableQuantity safely
          const updatedBook = await Book.findOneAndUpdate(
            { id: item.id, status: { $ne: 'maintenance' }, availableQuantity: { $gt: 0 } },
            {
              $inc: { availableQuantity: -1 },
              $set: { updatedAt: new Date().toISOString() }
            },
            { new: true }
          );

          if (!updatedBook) {
            return res.status(409).json({
              message:
                'No copies of this book are currently available. Please join the waitlist.'
            });
          }

          if (updatedBook.availableQuantity === 0 && updatedBook.status === 'available') {
            await Book.updateOne({ id: item.id }, { $set: { status: 'borrowed' } });
            updatedBook.status = 'borrowed';
          }

          mongoUpdatedBook = updatedBook;

          // Save reservation in Firestore with compensating rollback on failure
          try {
            await reservationsCollection
              .doc(reservationId)
              .set(reservation);
          } catch (firestoreErr) {
            try {
              await Book.findOneAndUpdate(
                { id: item.id },
                {
                  $inc: { availableQuantity: 1 },
                  $set: { status: 'available', updatedAt: new Date().toISOString() }
                }
              );
            } catch (compErr) {
              console.error('CRITICAL: MongoDB compensation failed after Firestore reservation error:', {
                itemId: item.id,
                reservationId,
                error: compErr.message
              });
              eventHub.emit('audit:log', {
                action: 'INVENTORY_COMPENSATION_FAILED',
                userId: req.user.id,
                details: { itemId: item.id, reservationId, error: compErr.message }
              });
            }
            throw firestoreErr;
          }
        } else {
          await runUnifiedTransaction(
            async transaction => {
              const transactionItemRef =
                itemsCollection.doc(
                  item.id
                );

              const latestItemDoc =
                await transaction.get(
                  transactionItemRef
                );

              if (
                !latestItemDoc.exists
              ) {
                throw new Error(
                  'Item not found'
                );
              }

              const latestItem =
                latestItemDoc.data();

              const totalQuantity =
                Number(
                  latestItem.quantity ??
                  1
                );

              const currentAvailable =
                Number(
                  latestItem.availableQuantity ??
                  totalQuantity
                );

              if (
                !Number.isFinite(
                  totalQuantity
                ) ||
                totalQuantity < 1
              ) {
                throw new Error(
                  'INVALID_QUANTITY'
                );
              }

              if (
                !Number.isFinite(
                  currentAvailable
                ) ||
                currentAvailable <= 0
              ) {
                throw new Error(
                  'NO_COPIES_AVAILABLE'
                );
              }

              const newAvailableQuantity =
                currentAvailable - 1;

              transaction.set(
                reservationsCollection.doc(
                  reservationId
                ),
                reservation
              );

              transaction.update(
                transactionItemRef,
                {
                  quantity:
                    totalQuantity,
                  availableQuantity:
                    newAvailableQuantity,
                  status:
                    newAvailableQuantity === 0
                      ? 'borrowed'
                      : 'available'
                }
              );
            }
          );
        }
      }


      // ========================================
      // EQUIPMENT RESERVATION
      // ========================================

      else {
        // Atomic Firestore transaction for equipment conflict detection + creation
        try {
          await runUnifiedTransaction(async (transaction) => {
            const itemRef = itemsCollection.doc(itemId);
            const latestItemDoc = await transaction.get(itemRef);
            if (!latestItemDoc.exists) {
              const err = new Error('Resource not found');
              err.statusCode = 404;
              throw err;
            }
            if (latestItemDoc.data().status === 'maintenance') {
              const err = new Error('This resource is currently under maintenance and cannot be reserved.');
              err.statusCode = 409;
              throw err;
            }

            const activeQuery = reservationsCollection
              .where('itemId', '==', itemId)
              .where('status', '==', 'active');
            const reservationSnapshot = await transaction.get(activeQuery);

            const hasConflict = reservationSnapshot.docs.some((doc) => {
              const existing = doc.data();
              const existingStart = new Date(existing.startDate).getTime();
              const existingEnd = new Date(existing.endDate).getTime();
              return rangesOverlap(
                start.getTime(),
                end.getTime(),
                existingStart,
                existingEnd
              );
            });

            if (hasConflict) {
              const err = new Error('This time slot conflicts with an existing booking');
              err.statusCode = 409;
              throw err;
            }

            transaction.set(reservationsCollection.doc(reservationId), reservation);
          });
        } catch (txError) {
          if (txError.statusCode) {
            return res.status(txError.statusCode).json({ message: txError.message });
          }
          throw txError;
        }
      }


      // ========================================
      // RESPONSE
      // ========================================

      let response = {
        ...reservation
      };


      // Add current quantity information
      // for books.

      if (item.type === 'book') {
        if (mongoUpdatedBook) {
          response = {
            ...response,
            quantity: Number(mongoUpdatedBook.quantity ?? 1),
            availableQuantity: Number(mongoUpdatedBook.availableQuantity ?? 0)
          };
        } else {
          const updatedItemDoc =
            await itemsCollection
              .doc(item.id)
              .get();

          if (updatedItemDoc.exists) {
            const updatedItem = updatedItemDoc.data();
            response = {
              ...response,
              quantity: Number(updatedItem.quantity ?? 1),
              availableQuantity: Number(updatedItem.availableQuantity ?? 0)
            };
          }
        }
      }


      // Point 52: Event-driven notification dispatch
      eventHub.emit('reservation:created', {
        reservation: response,
        user: req.user
      });

      enqueueOutboxEvent(null, {
        eventType: item.type === 'book'
          ? NOTIFICATION_EVENT_TYPES.BOOK_BORROWED
          : NOTIFICATION_EVENT_TYPES.EQUIPMENT_BOOKING_CONFIRMED,
        recipientUserId: req.user.id,
        reservationId: reservation.id,
        resourceId: item.id,
        deduplicationKey: reservation.id,
        payload: {
          itemTitle: item.title,
          itemType: item.type,
          startDate: reservation.startDate,
          dueDate: reservation.dueDate || reservation.endDate,
          endDate: reservation.endDate
        }
      }).catch((err) => console.warn('Outbox enqueue warning (create reservation):', err.message));

      res.status(201).json(
        response
      );

    }

    catch (error) {

      console.error(
        'Create reservation error:',
        error
      );


      // --------------------------------------
      // Quantity-specific errors
      // --------------------------------------

      if (
        error.message ===
        'NO_COPIES_AVAILABLE'
      ) {

        return res.status(409).json({
          message:
            'No copies of this book are currently available. Please join the waitlist.'
        });

      }


      if (
        error.message ===
        'INVALID_QUANTITY'
      ) {

        return res.status(409).json({
          message:
            'This book has no valid quantity configured. Please ask the library manager to set the quantity.'
        });

      }


      if (
        error.message ===
        'Item not found'
      ) {

        return res.status(404).json({
          message:
            'Item not found'
        });

      }


      res.status(500).json({
        message:
          'Failed to create reservation'
      });

    }

  }
);


// ============================================
// RETURN RESERVATION
//
// POST /api/reservations/:id/return
// ============================================

router.post(
  '/:id/return',
  requireAuth,
  async (req, res) => {

    try {

      const reservationDoc =
        await reservationsCollection
          .doc(req.params.id)
          .get();


      if (
        !reservationDoc.exists
      ) {

        return res.status(404).json({
          message:
            'Reservation not found'
        });

      }


      const reservation = {
        id:
          reservationDoc.id,

        ...reservationDoc.data()
      };


      // ----------------------------------------
      // Only owner or admin/lab manager
      // ----------------------------------------

      if (
        reservation.userId !==
          req.user.id &&
        !ADMIN_ROLES.includes(
          req.user.role
        )
      ) {

        return res.status(403).json({
          message:
            'You can only return your own items'
        });

      }


      // ----------------------------------------
      // Must be active
      // ----------------------------------------

      if (
        reservation.status !==
        'active'
      ) {

        return res.status(409).json({
          message:
            'This reservation is not active'
        });

      }


      const {
        conditionRating,
        damageDescription
      } = req.body;

      let parsedCondition = null;
      if (conditionRating !== undefined && conditionRating !== null && conditionRating !== '') {
        parsedCondition = Number(conditionRating);
        if (!Number.isFinite(parsedCondition) || parsedCondition < 1 || parsedCondition > 10) {
          return res.status(400).json({
            message: 'conditionRating must be a number between 1 and 10'
          });
        }
      }

      if (isMongoConfiguredAndDown()) {
        return res.status(503).json({
          message: 'Book catalog database is temporarily unavailable. Please try again shortly.'
        });
      }

      const isManager = ADMIN_ROLES.includes(req.user.role);
      const beforeCondition = Number(reservation.conditionBefore ?? 10);
      const effectiveCondition =
        parsedCondition != null
          ? (isManager ? parsedCondition : Math.min(parsedCondition, beforeCondition))
          : beforeCondition;


      // ----------------------------------------
      // Get item
      // ----------------------------------------

      const item =
        await findItemById(
          reservation.itemId
        );

      if (!item) {
        return res.status(404).json({
          message:
            'Item associated with this reservation was not found'
        });
      }


      const returnedAt =
        new Date().toISOString();


      // ========================================
      // CALCULATE LATE FEE
      // ========================================

      const dailyFineRate = Number.isFinite(Number(item.finePerDay))
        ? Number(item.finePerDay)
        : (item.type === 'equipment' ? 10 : 3);

      const lateFee =
        calculateLateFee({

          dueDate:
            reservation.dueDate,

          returnedAt,

          dailyRate:
            dailyFineRate,

          graceDays:
            1,

          cap:
            dailyFineRate *
            25

        });


      // ========================================
      // CALCULATE CONDITION FINE
      // ========================================

      const conditionFine =
        parsedCondition != null

          ? calculateConditionFine({

              ratingBefore:
                beforeCondition,

              ratingAfter:
                effectiveCondition

            })

          : 0;


      const totalFine =
        lateFee +
        conditionFine;


      // ========================================
      // ATOMIC RESERVATION RETURN TRANSITION
      // ========================================

      try {
        await runUnifiedTransaction(async (transaction) => {
          const resRef = reservationsCollection.doc(reservation.id);
          const latestResDoc = await transaction.get(resRef);
          if (!latestResDoc.exists) {
            const err = new Error('Reservation not found');
            err.statusCode = 404;
            throw err;
          }
          if (latestResDoc.data().status !== 'active') {
            const err = new Error('This reservation is not active');
            err.statusCode = 409;
            throw err;
          }

          transaction.update(resRef, {
            status: 'completed',
            returnedAt,
            conditionAfter: effectiveCondition,
            borrowerReportedCondition: !isManager && parsedCondition != null ? parsedCondition : null,
            pendingConditionReview: !isManager && parsedCondition != null && parsedCondition < beforeCondition,
            fineCalculated: totalFine,
            damageDescription: damageDescription ? String(damageDescription).trim() : null
          });
        });
      } catch (txErr) {
        if (txErr.statusCode) {
          return res.status(txErr.statusCode).json({ message: txErr.message });
        }
        throw txErr;
      }


      // ========================================
      // UPDATE ITEM
      // ========================================
      //
      // Books:
      // availableQuantity + 1
      //
      // Equipment:
      // status = available
      //
      // ========================================

      let mongoReturnedBook = null;

      if (item.type === 'book') {
        if (mongoose.connection.readyState === 1) {
          const updatedBook = await Book.findOneAndUpdate(
            { id: item.id },
            {
              $inc: { availableQuantity: 1 },
              $set: { updatedAt: new Date().toISOString() }
            },
            { new: true }
          );

          if (updatedBook) {
            const totalQty = Math.max(1, Number(updatedBook.quantity ?? 1));
            const clampedAvail = Math.min(totalQty, Math.max(0, Number(updatedBook.availableQuantity ?? 1)));
            const nextStatus = updatedBook.status === 'maintenance'
              ? 'maintenance'
              : (clampedAvail > 0 ? 'available' : 'borrowed');
            const nextCondition = isManager && parsedCondition != null
              ? parsedCondition
              : (parsedCondition != null ? Math.min(Number(updatedBook.conditionRating ?? 10), effectiveCondition) : updatedBook.conditionRating);

            await Book.updateOne(
              { id: item.id },
              {
                $set: {
                  availableQuantity: clampedAvail,
                  status: nextStatus,
                  conditionRating: nextCondition,
                  updatedAt: new Date().toISOString()
                }
              }
            );
            mongoReturnedBook = {
              quantity: totalQty,
              availableQuantity: clampedAvail
            };
          }
        } else {
          await runUnifiedTransaction(
            async transaction => {
              const transactionItemRef =
                itemsCollection.doc(
                  item.id
                );

              const latestItemDoc =
                await transaction.get(
                  transactionItemRef
                );

              if (
                !latestItemDoc.exists
              ) {
                throw new Error(
                  'RETURN_ITEM_NOT_FOUND'
                );
              }

              const latestItem =
                latestItemDoc.data();

              const totalQuantity =
                Number(
                  latestItem.quantity ??
                  1
                );

              const currentAvailable =
                Number(
                  latestItem.availableQuantity ??
                  0
                );

              const newAvailableQuantity =
                Math.min(
                  totalQuantity,
                  currentAvailable + 1
                );

              transaction.update(
                transactionItemRef,
                {
                  quantity:
                    totalQuantity,
                  availableQuantity:
                    newAvailableQuantity,
                  status:
                    newAvailableQuantity > 0
                      ? 'available'
                      : 'borrowed',
                  conditionRating:
                    conditionRating != null
                      ? Number(
                          conditionRating
                        )
                      : latestItem.conditionRating
                }
              );
            }
          );
        }
      }

      else {

        await itemsCollection
          .doc(item.id)
          .update({

            status:
              'available',

            conditionRating:
              conditionRating != null
                ? Number(
                    conditionRating
                  )
                : item.conditionRating

          });

      }


      // ========================================
      // CREATE FINE
      // ========================================

      if (
        totalFine > 0
      ) {

        const fineId =
          crypto.randomUUID();


        const reason =
          lateFee > 0 &&
          conditionFine > 0

            ? 'Late return + condition damage'

            : lateFee > 0

              ? 'Late return'

              : 'Condition damage';


        const existingFineSnap = await finesCollection
          .where('reservationId', '==', reservation.id)
          .limit(1)
          .get();

        if (existingFineSnap.empty) {
          const fineRecord = {
            id: fineId,
            userId: reservation.userId,
            reservationId: reservation.id,
            itemTitle: item.title,
            amount: totalFine,
            reason,
            paid: false,
            status: 'unpaid',
            createdAt: new Date().toISOString()
          };
          await finesCollection.doc(fineId).set(fineRecord);
          eventHub.emit('fine:assessed', fineRecord);
          enqueueOutboxEvent(null, {
            eventType: NOTIFICATION_EVENT_TYPES.FINE_ASSESSED,
            recipientUserId: reservation.userId,
            reservationId: reservation.id,
            resourceId: item.id,
            deduplicationKey: fineId,
            payload: {
              fineId,
              itemTitle: item.title,
              amount: totalFine,
              reason
            }
          }).catch((err) => console.warn('Outbox enqueue warning (fine assessed):', err.message));
        }

      }


      // ========================================
      // UPDATE RELIABILITY SCORE
      // ========================================

      const userDoc =
        await usersCollection
          .doc(
            reservation.userId
          )
          .get();


      if (
        userDoc.exists
      ) {

        const user =
          userDoc.data();


        const delta =
          totalFine > 0
            ? -5
            : 2;


        const currentScore =
          user.reliabilityScore ||
          75;


        const newScore =
          Math.max(

            0,

            Math.min(
              100,
              currentScore +
                delta
            )

          );


        await usersCollection
          .doc(
            reservation.userId
          )
          .update({

            reliabilityScore:
              newScore

          });

      }


      // ========================================
      // GET UPDATED ITEM QUANTITY
      // ========================================

      let availableQuantity =
        null;

      let quantity =
        null;


      if (
        item.type === 'book'
      ) {
        if (mongoReturnedBook) {
          quantity = mongoReturnedBook.quantity;
          availableQuantity = mongoReturnedBook.availableQuantity;
        } else {
          const updatedItemDoc =
            await itemsCollection
              .doc(item.id)
              .get();

          if (updatedItemDoc.exists) {
            const updatedItem = updatedItemDoc.data();
            quantity = Number(updatedItem.quantity ?? 1);
            availableQuantity = Number(updatedItem.availableQuantity ?? 0);
          }
        }
      }


      // ========================================
      // RESPONSE
      // ========================================

      if (item.type === 'book') {
        enqueueOutboxEvent(null, {
          eventType: NOTIFICATION_EVENT_TYPES.BOOK_RETURNED,
          recipientUserId: reservation.userId,
          reservationId: reservation.id,
          resourceId: item.id,
          deduplicationKey: `${reservation.id}_returned`,
          payload: {
            itemTitle: item.title,
            totalFine,
            lateFee,
            conditionFine
          }
        }).catch((err) => console.warn('Outbox enqueue warning (book returned):', err.message));
      }
      notifyTopResourceWaitlist(item).catch(() => {});

      res.json({

        message:
          'Item returned',

        lateFee,

        conditionFine,

        totalFine,

        quantity,

        availableQuantity

      });

    }

    catch (error) {

      console.error(
        'Return reservation error:',
        error
      );


      if (
        error.message ===
        'RETURN_ITEM_NOT_FOUND'
      ) {

        return res.status(404).json({
          message:
            'Item associated with this reservation was not found'
        });

      }


      res.status(500).json({
        message:
          'Failed to return item'
      });

    }

  }
);


// ============================================
// CANCEL RESERVATION
//
// POST /api/reservations/:id/cancel
// ============================================

router.post(
  '/:id/cancel',
  requireAuth,
  async (req, res) => {

    try {

      const reservationDoc =
        await reservationsCollection
          .doc(req.params.id)
          .get();


      if (
        !reservationDoc.exists
      ) {

        return res.status(404).json({
          message:
            'Reservation not found'
        });

      }


      const reservation = {
        id:
          reservationDoc.id,

        ...reservationDoc.data()
      };


      // ----------------------------------------
      // Owner or admin/lab manager only
      // ----------------------------------------

      if (
        reservation.userId !==
          req.user.id &&
        !ADMIN_ROLES.includes(
          req.user.role
        )
      ) {

        return res.status(403).json({
          message:
            'You can only cancel your own reservations'
        });

      }


      // ----------------------------------------
      // Must be active
      // ----------------------------------------

      if (
        reservation.status !==
        'active'
      ) {

        return res.status(409).json({
          message:
            'This reservation is not active'
        });

      }


      // ========================================
      // GET ITEM
      // ========================================

      const item =
        await findItemById(
          reservation.itemId
        );

      if (!item) {
        return res.status(404).json({
          message:
            'Item associated with this reservation was not found'
        });
      }


      // ========================================
      // CANCEL RESERVATION + RESTORE QUANTITY
      // ========================================

      if (item.type === 'book') {
        if (isMongoConfiguredAndDown()) {
          return res.status(503).json({
            message: 'Book catalog database is temporarily unavailable. Please try again shortly.'
          });
        }

        if (mongoose.connection.readyState === 1) {
          try {
            await runUnifiedTransaction(async (transaction) => {
              const resRef = reservationsCollection.doc(reservation.id);
              const latestResDoc = await transaction.get(resRef);
              if (!latestResDoc.exists) {
                const err = new Error('Reservation not found');
                err.statusCode = 404;
                throw err;
              }
              if (latestResDoc.data().status !== 'active') {
                const err = new Error('This reservation is not active');
                err.statusCode = 409;
                throw err;
              }
              transaction.update(resRef, {
                status: 'cancelled',
                cancelledAt: new Date().toISOString()
              });
            });
          } catch (txErr) {
            if (txErr.statusCode) {
              return res.status(txErr.statusCode).json({ message: txErr.message });
            }
            throw txErr;
          }

          const updatedBook = await Book.findOneAndUpdate(
            { id: reservation.itemId },
            {
              $inc: { availableQuantity: 1 },
              $set: { updatedAt: new Date().toISOString() }
            },
            { new: true }
          );
          if (updatedBook) {
            const totalQty = Math.max(1, Number(updatedBook.quantity ?? 1));
            const clampedAvail = Math.min(totalQty, Math.max(0, Number(updatedBook.availableQuantity ?? 1)));
            const nextStatus = updatedBook.status === 'maintenance' ? 'maintenance' : 'available';
            await Book.updateOne(
              { id: reservation.itemId },
              {
                $set: {
                  availableQuantity: clampedAvail,
                  status: nextStatus,
                  updatedAt: new Date().toISOString()
                }
              }
            );
          }
        } else {
          await runUnifiedTransaction(
            async transaction => {
              const reservationRef =
                reservationsCollection
                  .doc(
                    reservation.id
                  );

              const itemRef =
                itemsCollection
                  .doc(
                    reservation.itemId
                  );

              const latestReservationDoc =
                await transaction.get(
                  reservationRef
                );

              if (
                !latestReservationDoc.exists
              ) {
                throw new Error(
                  'RESERVATION_NOT_FOUND'
                );
              }

              const latestReservation =
                latestReservationDoc.data();

              if (
                latestReservation.status !==
                'active'
              ) {
                throw new Error(
                  'RESERVATION_NOT_ACTIVE'
                );
              }

              const latestItemDoc =
                await transaction.get(
                  itemRef
                );

              if (
                !latestItemDoc.exists
              ) {
                throw new Error(
                  'ITEM_NOT_FOUND'
                );
              }

              const latestItem =
                latestItemDoc.data();

              const totalQuantity =
                Number(
                  latestItem.quantity ??
                  1
                );

              const currentAvailable =
                Number(
                  latestItem.availableQuantity ??
                  0
                );

              const newAvailableQuantity =
                Math.min(
                  totalQuantity,
                  currentAvailable + 1
                );

              transaction.update(
                reservationRef,
                {
                  status:
                    'cancelled'
                }
              );

              transaction.update(
                itemRef,
                {
                  quantity:
                    totalQuantity,
                  availableQuantity:
                    newAvailableQuantity,
                  status:
                    newAvailableQuantity > 0
                      ? 'available'
                      : 'borrowed'
                }
              );
            }
          );
        }
      }

      else {

        // --------------------------------------
        // Equipment cancellation
        // --------------------------------------

        await reservationsCollection
          .doc(
            reservation.id
          )
          .update({

            status:
              'cancelled'

          });

        enqueueOutboxEvent(null, {
          eventType: NOTIFICATION_EVENT_TYPES.EQUIPMENT_BOOKING_CANCELLED,
          recipientUserId: reservation.userId,
          reservationId: reservation.id,
          resourceId: reservation.itemId,
          deduplicationKey: `${reservation.id}_cancelled`,
          payload: {
            itemTitle: item?.title || reservation.itemTitle || 'Lab Equipment',
            startDate: reservation.startDate,
            endDate: reservation.endDate
          }
        }).catch((err) => console.warn('Outbox enqueue warning (equipment cancel):', err.message));

      }

      if (item) {
        notifyTopResourceWaitlist(item).catch(() => {});
      }

      res.json({

        message:
          'Reservation cancelled'

      });

    }

    catch (error) {

      console.error(
        'Cancel reservation error:',
        error
      );


      if (
        error.message ===
        'RESERVATION_NOT_FOUND'
      ) {

        return res.status(404).json({
          message:
            'Reservation not found'
        });

      }


      if (
        error.message ===
        'RESERVATION_NOT_ACTIVE'
      ) {

        return res.status(409).json({
          message:
            'This reservation is not active'
        });

      }


      if (
        error.message ===
        'ITEM_NOT_FOUND'
      ) {

        return res.status(404).json({
          message:
            'Item associated with this reservation was not found'
        });

      }


      res.status(500).json({
        message:
          'Failed to cancel reservation'
      });

    }

  }
);


module.exports = router;