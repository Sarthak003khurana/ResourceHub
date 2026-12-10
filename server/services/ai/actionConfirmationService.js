// ============================================
// ACTIONCONFIRMATIONSERVICE.JS - Two-Step Proposal & Confirmation
// Gemini creates PENDING proposals; mutations execute ONLY after
// explicit user confirmation and full backend re-validation.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection, runUnifiedTransaction } = require('../unifiedRepository');
const { createLibraryBooking, cancelLibraryBooking } = require('../libraryService');
const { extendLibraryBooking } = require('../librarySessionService');
const { joinWaitlist, acceptWaitlistOffer } = require('../libraryWaitlistService');
const { parseReservationRange, rangesOverlap } = require('../../utils/dateHelper');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('../notificationOutboxService');

const PROPOSALS_COL = 'assistant_action_proposals';
const PROPOSAL_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CONFIRM_LEASE_MS = 30 * 1000; // 30 seconds lease for crash recovery

const ALLOWED_ACTION_TYPES = Object.freeze({
  RESERVE_LIBRARY: 'RESERVE_LIBRARY',
  EXTEND_LIBRARY_SESSION: 'EXTEND_LIBRARY_SESSION',
  CANCEL_LIBRARY_BOOKING: 'CANCEL_LIBRARY_BOOKING',
  JOIN_LIBRARY_WAITLIST: 'JOIN_LIBRARY_WAITLIST',
  ACCEPT_LIBRARY_WAITLIST_OFFER: 'ACCEPT_LIBRARY_WAITLIST_OFFER',
  BORROW_BOOK: 'BORROW_BOOK',
  RESERVE_EQUIPMENT: 'RESERVE_EQUIPMENT'
});

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

async function createActionProposal({
  user,
  conversationId = null,
  actionType,
  title,
  summary,
  details = {},
  args = {},
  nowMs = Date.now()
}) {
  if (!ALLOWED_ACTION_TYPES[actionType]) {
    throw makeHttpError(400, `Unsupported action type: ${actionType}`);
  }
  const id = `prop_${crypto.randomUUID()}`;
  const nowIso = new Date(nowMs).toISOString();
  const record = {
    id,
    userId: user.id,
    conversationId,
    actionType,
    title,
    summary,
    details,
    args,
    status: 'PENDING',
    idempotencyKey: `ai_${id}`,
    expiresAtMs: nowMs + PROPOSAL_TTL_MS,
    expiresAt: new Date(nowMs + PROPOSAL_TTL_MS).toISOString(),
    result: null,
    errorMessage: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await getRepositoryCollection(PROPOSALS_COL).doc(id).set(record);
  return record;
}

async function getProposalForUser(proposalId, userId) {
  const doc = await getRepositoryCollection(PROPOSALS_COL).doc(proposalId).get();
  if (!doc.exists) throw makeHttpError(404, 'Action proposal not found.');
  const data = { id: doc.id, ...doc.data() };
  if (data.userId !== userId) throw makeHttpError(403, 'You do not have permission to access this proposal.');
  return data;
}

async function cancelProposal(proposalId, user) {
  const ref = getRepositoryCollection(PROPOSALS_COL).doc(proposalId);
  const existing = await getProposalForUser(proposalId, user.id);
  if (existing.status !== 'PENDING') {
    throw makeHttpError(409, `Proposal is already ${existing.status}.`);
  }
  const nowIso = new Date().toISOString();
  const patch = { status: 'CANCELLED', updatedAt: nowIso };
  await ref.update(patch);
  return { ...existing, ...patch };
}

async function executeBorrowBook(itemId, user, idempotencyKey = null) {
  const now = new Date();
  const due = new Date(now.getTime() + 14 * 86400000);

  const created = await runUnifiedTransaction(async (tx) => {
    const opts = { forceDb: tx._db, session: tx._session || null };
    const itemRef = getRepositoryCollection('items', opts).doc(itemId);
    const resRef = getRepositoryCollection('reservations', opts).doc(crypto.randomUUID());
    const itemDoc = await tx.get(itemRef);
    if (!itemDoc.exists) throw makeHttpError(404, 'Book not found.');
    const item = itemDoc.data();
    if (item.type && item.type !== 'book') throw makeHttpError(400, 'Selected item is not a book.');
    if (item.status === 'maintenance') throw makeHttpError(409, 'This book is under maintenance.');
    const avail = Number(item.availableQuantity ?? 0);
    if (avail <= 0) throw makeHttpError(409, 'No copies of this book are currently available.');

    const nextAvail = avail - 1;
    tx.update(itemRef, {
      availableQuantity: nextAvail,
      status: nextAvail > 0 ? 'available' : 'borrowed',
      updatedAt: now.toISOString()
    });
    const reservation = {
      id: resRef.id,
      userId: user.id,
      userName: user.name || 'Patron',
      itemId,
      itemTitle: item.title,
      itemType: 'book',
      idempotencyKey,
      status: 'active',
      startDate: now.toISOString(),
      dueDate: due.toISOString(),
      createdAt: now.toISOString()
    };
    tx.set(resRef, reservation);
    return reservation;
  });

  enqueueOutboxEvent(null, {
    eventType: NOTIFICATION_EVENT_TYPES.BOOK_BORROWED,
    recipientUserId: user.id,
    reservationId: created.id,
    resourceId: itemId,
    deduplicationKey: created.id,
    payload: { itemTitle: created.itemTitle, dueDate: created.dueDate }
  }).catch(() => {});

  return { reservation: created };
}

async function executeReserveEquipment(itemId, startDate, endDate, user, idempotencyKey = null) {
  const { start, end } = parseReservationRange(startDate, endDate);

  const created = await runUnifiedTransaction(async (tx) => {
    const opts = { forceDb: tx._db, session: tx._session || null };
    const itemRef = getRepositoryCollection('items', opts).doc(itemId);
    const resRef = getRepositoryCollection('reservations', opts).doc(crypto.randomUUID());
    const itemDoc = await tx.get(itemRef);
    if (!itemDoc.exists) throw makeHttpError(404, 'Equipment not found.');
    const item = itemDoc.data();
    if (item.status === 'maintenance') {
      throw makeHttpError(409, 'This equipment is currently under maintenance and cannot be reserved.');
    }
    const activeSnap = await tx.get(
      getRepositoryCollection('reservations', opts).where('itemId', '==', itemId).where('status', '==', 'active')
    );
    const conflict = activeSnap.docs.some((d) => {
      const ex = d.data();
      return rangesOverlap(start.getTime(), end.getTime(), new Date(ex.startDate).getTime(), new Date(ex.endDate).getTime());
    });
    if (conflict) {
      throw makeHttpError(409, 'This equipment time slot conflicts with an existing booking.');
    }
    const reservation = {
      id: resRef.id,
      userId: user.id,
      userName: user.name || 'Patron',
      itemId,
      itemTitle: item.title,
      itemType: 'equipment',
      idempotencyKey,
      status: 'active',
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      createdAt: new Date().toISOString()
    };
    tx.set(resRef, reservation);
    return reservation;
  });

  enqueueOutboxEvent(null, {
    eventType: NOTIFICATION_EVENT_TYPES.EQUIPMENT_BOOKING_CONFIRMED,
    recipientUserId: user.id,
    reservationId: created.id,
    resourceId: itemId,
    deduplicationKey: created.id,
    payload: { itemTitle: created.itemTitle, startDate: created.startDate, endDate: created.endDate }
  }).catch(() => {});

  return { reservation: created };
}

async function reconcileExistingExecution(proposal) {
  const args = proposal.args || {};
  if (proposal.actionType === ALLOWED_ACTION_TYPES.RESERVE_LIBRARY && proposal.idempotencyKey) {
    const snap = await getRepositoryCollection('library_bookings').where('idempotencyKey', '==', proposal.idempotencyKey).get();
    if (!snap.empty) {
      return { booking: { id: snap.docs[0].id, ...snap.docs[0].data() }, recovered: true };
    }
  }
  if (proposal.actionType === ALLOWED_ACTION_TYPES.EXTEND_LIBRARY_SESSION && args.bookingId && proposal.idempotencyKey) {
    const bDoc = await getRepositoryCollection('library_bookings').doc(args.bookingId).get();
    if (bDoc.exists) {
      const b = bDoc.data();
      const ext = Array.isArray(b.extensionHistory)
        ? b.extensionHistory.find((e) => e.idempotencyKey === proposal.idempotencyKey)
        : null;
      if (ext) return { booking: { id: bDoc.id, ...b }, extension: ext, recovered: true };
    }
  }
  if (proposal.actionType === ALLOWED_ACTION_TYPES.CANCEL_LIBRARY_BOOKING && args.bookingId) {
    const bDoc = await getRepositoryCollection('library_bookings').doc(args.bookingId).get();
    if (bDoc.exists && bDoc.data().status === 'CANCELLED') {
      return { booking: { id: bDoc.id, ...bDoc.data() }, recovered: true };
    }
  }
  if (proposal.actionType === ALLOWED_ACTION_TYPES.JOIN_LIBRARY_WAITLIST) {
    const wlSnap = await getRepositoryCollection('library_waitlist').where('userId', '==', proposal.userId).get();
    const match = wlSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .find((w) => w.date === args.date && w.preferredStartTime === args.preferredStartTime && w.status === 'WAITING');
    if (match) return { waitlistEntry: match, recovered: true };
  }
  if (proposal.actionType === ALLOWED_ACTION_TYPES.ACCEPT_LIBRARY_WAITLIST_OFFER && args.waitlistId) {
    const wlDoc = await getRepositoryCollection('library_waitlist').doc(args.waitlistId).get();
    if (wlDoc.exists && wlDoc.data().status === 'ACCEPTED') {
      return { waitlistEntry: { id: wlDoc.id, ...wlDoc.data() }, recovered: true };
    }
  }
  if (
    (proposal.actionType === ALLOWED_ACTION_TYPES.BORROW_BOOK ||
      proposal.actionType === ALLOWED_ACTION_TYPES.RESERVE_EQUIPMENT) &&
    proposal.idempotencyKey
  ) {
    const snap = await getRepositoryCollection('reservations').where('idempotencyKey', '==', proposal.idempotencyKey).get();
    if (!snap.empty) {
      return { reservation: { id: snap.docs[0].id, ...snap.docs[0].data() }, recovered: true };
    }
  }
  return null;
}

async function confirmProposal(proposalId, user, { nowMs = Date.now() } = {}) {
  const ref = getRepositoryCollection(PROPOSALS_COL).doc(proposalId);

  // Atomically claim PENDING (or expired CONFIRMING lease) -> CONFIRMING
  const claimed = await runUnifiedTransaction(async (tx) => {
    const txRef = getRepositoryCollection(PROPOSALS_COL, { forceDb: tx._db, session: tx._session || null }).doc(proposalId);
    const doc = await tx.get(txRef);
    if (!doc.exists) throw makeHttpError(404, 'Action proposal not found.');
    const p = { id: doc.id, ...doc.data() };
    if (p.userId !== user.id) throw makeHttpError(403, 'You are not authorized to confirm this proposal.');

    const isExpiredLease =
      p.status === 'CONFIRMING' &&
      typeof p.confirmLeaseExpiresAtMs === 'number' &&
      nowMs > p.confirmLeaseExpiresAtMs;

    if (p.status !== 'PENDING' && !isExpiredLease) {
      throw makeHttpError(409, `Proposal has already been ${p.status.toLowerCase()}.`);
    }
    if (p.status === 'PENDING' && nowMs > Number(p.expiresAtMs || 0)) {
      tx.update(txRef, { status: 'EXPIRED', updatedAt: new Date(nowMs).toISOString() });
      throw makeHttpError(410, 'This action proposal has expired. Please ask the assistant to prepare a fresh one.');
    }
    tx.update(txRef, {
      status: 'CONFIRMING',
      confirmLeaseExpiresAtMs: nowMs + CONFIRM_LEASE_MS,
      updatedAt: new Date(nowMs).toISOString()
    });
    return { ...p, wasRecoveredLease: isExpiredLease };
  });

  if (claimed.wasRecoveredLease) {
    const existingResult = await reconcileExistingExecution(claimed);
    if (existingResult) {
      const nowIso = new Date(nowMs).toISOString();
      const patch = { status: 'CONFIRMED', result: existingResult, confirmLeaseExpiresAtMs: null, updatedAt: nowIso };
      await ref.update(patch);
      return { ...claimed, ...patch };
    }
  }

  try {
    let result = null;
    const args = claimed.args || {};

    if (claimed.actionType === ALLOWED_ACTION_TYPES.RESERVE_LIBRARY) {
      result = await createLibraryBooking(
        {
          date: args.date,
          startTime: args.startTime,
          durationMinutes: args.durationMinutes,
          bookNow: Boolean(args.bookNow),
          startInMinutes: args.startInMinutes,
          isRapidTest: Boolean(args.isRapidTest),
          idempotencyKey: claimed.idempotencyKey
        },
        user,
        { nowMs }
      );
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.EXTEND_LIBRARY_SESSION) {
      result = await extendLibraryBooking(
        args.bookingId,
        user,
        {
          idempotencyKey: claimed.idempotencyKey,
          ...(args.extensionMinutes ? { extensionMinutes: Number(args.extensionMinutes) } : {})
        },
        { nowMs }
      );
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.CANCEL_LIBRARY_BOOKING) {
      result = await cancelLibraryBooking(args.bookingId, user, args.reason || 'Cancelled via AI Assistant', { nowMs });
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.JOIN_LIBRARY_WAITLIST) {
      result = await joinWaitlist(
        {
          date: args.date,
          preferredStartTime: args.preferredStartTime,
          durationMinutes: args.durationMinutes
        },
        user,
        { nowMs }
      );
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.ACCEPT_LIBRARY_WAITLIST_OFFER) {
      result = await acceptWaitlistOffer(args.waitlistId, user, { nowMs });
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.BORROW_BOOK) {
      result = await executeBorrowBook(args.itemId, user, claimed.idempotencyKey);
    } else if (claimed.actionType === ALLOWED_ACTION_TYPES.RESERVE_EQUIPMENT) {
      result = await executeReserveEquipment(args.itemId, args.startDate, args.endDate, user, claimed.idempotencyKey);
    }

    const nowIso = new Date().toISOString();
    const finalPatch = { status: 'CONFIRMED', result, updatedAt: nowIso };
    await ref.update(finalPatch);
    return { ...claimed, ...finalPatch };
  } catch (err) {
    await ref.update({
      status: 'FAILED',
      errorMessage: err.message,
      updatedAt: new Date().toISOString()
    });
    throw err;
  }
}

module.exports = {
  PROPOSALS_COL,
  ALLOWED_ACTION_TYPES,
  createActionProposal,
  getProposalForUser,
  cancelProposal,
  confirmProposal
};
