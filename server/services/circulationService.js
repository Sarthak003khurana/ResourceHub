// ============================================
// CIRCULATIONSERVICE.JS - Stage 2G Staff-Assisted Book Circulation
// Transactional barcode/ISBN lookup, unique physical copy mapping,
// issue/return, fine calculation, stock restoration & notifications.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const { mongoose } = require('../mongodb');
const Book = require('../models/Book');
const { calculateLateFee, calculateConditionFine } = require('../utils/fineCalculator');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('./notificationOutboxService');

const COPY_BARCODES_COL = 'book_copy_barcodes';

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function normalizeCode(raw) {
  return String(raw || '').trim();
}

async function lookupPatron(query) {
  const q = String(query || '').trim();
  if (!q) throw makeHttpError(400, 'Patron email, user ID, or RFID UID is required.');

  let userDoc = null;
  const byId = await getRepositoryCollection('users').doc(q).get();
  if (byId.exists) {
    userDoc = { id: byId.id, ...byId.data() };
  }

  if (!userDoc) {
    const byEmail = await getRepositoryCollection('users').where('email', '==', q.toLowerCase()).get();
    if (!byEmail.empty) {
      userDoc = { id: byEmail.docs[0].id, ...byEmail.docs[0].data() };
    }
  }

  if (!userDoc) {
    const rfidHash = crypto.createHash('sha256').update(q.toUpperCase()).digest('hex');
    const rfidSnap = await getRepositoryCollection('rfid_cards').where('uidHash', '==', rfidHash).get();
    const activeCard = rfidSnap.docs.map((d) => d.data()).find((c) => c.status === 'ACTIVE');
    if (activeCard?.userId) {
      const u = await getRepositoryCollection('users').doc(activeCard.userId).get();
      if (u.exists) userDoc = { id: u.id, ...u.data() };
    }
  }

  if (!userDoc) throw makeHttpError(404, 'Patron not found.');

  const activeLoansSnap = await getRepositoryCollection('reservations')
    .where('userId', '==', userDoc.id)
    .where('status', '==', 'active')
    .get();
  const activeBookLoans = activeLoansSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => !r.itemType || r.itemType === 'book');

  return {
    patron: {
      id: userDoc.id,
      name: userDoc.name,
      email: userDoc.email,
      role: userDoc.role,
      reliabilityScore: userDoc.reliabilityScore ?? 75
    },
    activeBookLoans
  };
}

async function lookupBookByCode(rawCode) {
  const code = normalizeCode(rawCode);
  if (!code) throw makeHttpError(400, 'Barcode or ISBN is required.');

  // 1. Check unique physical copy barcode
  const copyDoc = await getRepositoryCollection(COPY_BARCODES_COL).doc(code).get();
  if (copyDoc.exists) {
    const copy = { id: copyDoc.id, ...copyDoc.data() };
    if (mongoose.connection.readyState === 1) {
      const mongoBook = await Book.findOne({ id: copy.itemId }).lean();
      if (mongoBook) {
        return { matchType: 'COPY_BARCODE', copy, book: { id: mongoBook.id, ...mongoBook, type: 'book' } };
      }
    }
    const itemDoc = await getRepositoryCollection('items').doc(copy.itemId).get();
    if (!itemDoc.exists) throw makeHttpError(404, 'Linked book record no longer exists.');
    return {
      matchType: 'COPY_BARCODE',
      copy,
      book: { id: itemDoc.id, ...itemDoc.data() }
    };
  }

  // 2. Check edition ISBN or direct item ID (MongoDB first if connected, then Firestore)
  const cleanDigits = code.replace(/[^0-9Xx]/g, '').toLowerCase();
  if (mongoose.connection.readyState === 1) {
    const allMongo = await Book.find({}).lean();
    const mBook = allMongo.find((b) => {
      if (b.id === code) return true;
      const bIsbn = String(b.isbn || '').replace(/[^0-9Xx]/g, '').toLowerCase();
      return Boolean(cleanDigits && bIsbn && bIsbn === cleanDigits);
    });
    if (mBook) {
      const copiesSnap = await getRepositoryCollection(COPY_BARCODES_COL).where('itemId', '==', mBook.id).get();
      return {
        matchType: 'ISBN_EDITION',
        copy: null,
        registeredCopies: copiesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
        book: { id: mBook.id, ...mBook, type: 'book' }
      };
    }
  }

  const itemsSnap = await getRepositoryCollection('items').get();
  const matchedDoc = itemsSnap.docs.find((d) => {
    const data = d.data();
    if (data.type && data.type !== 'book') return false;
    if (d.id === code) return true;
    const itemIsbn = String(data.isbn || '').replace(/[^0-9Xx]/g, '').toLowerCase();
    return Boolean(cleanDigits && itemIsbn && itemIsbn === cleanDigits);
  });

  if (!matchedDoc) {
    throw makeHttpError(404, `No book or physical copy found for "${code}".`, 'BARCODE_NOT_FOUND');
  }

  const book = { id: matchedDoc.id, ...matchedDoc.data() };
  const copiesSnap = await getRepositoryCollection(COPY_BARCODES_COL).where('itemId', '==', book.id).get();
  return {
    matchType: 'ISBN_EDITION',
    copy: null,
    registeredCopies: copiesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    book
  };
}

async function registerCopyBarcode({ itemId, barcode }, staffUser) {
  const cleanCode = normalizeCode(barcode);
  if (!itemId || !cleanCode || cleanCode.length < 3) {
    throw makeHttpError(400, 'Valid itemId and physical copy barcode (min 3 chars) are required.');
  }

  const nowIso = new Date().toISOString();
  return runUnifiedTransaction(async (tx) => {
    const opts = { forceDb: tx._db, session: tx._session || null };
    const itemRef = getRepositoryCollection('items', opts).doc(itemId);
    const copyRef = getRepositoryCollection(COPY_BARCODES_COL, opts).doc(cleanCode);
    const [itemDoc, copyDoc] = await Promise.all([tx.get(itemRef), tx.get(copyRef)]);

    if (!itemDoc.exists) throw makeHttpError(404, 'Book not found.');
    const item = itemDoc.data();
    if (item.type && item.type !== 'book') throw makeHttpError(400, 'Copy barcodes apply to books only.');
    if (copyDoc.exists) throw makeHttpError(409, `Copy barcode "${cleanCode}" is already registered.`, 'DUPLICATE_COPY_BARCODE');

    const record = {
      id: cleanCode,
      barcode: cleanCode,
      itemId,
      itemTitle: item.title,
      status: 'AVAILABLE',
      activeReservationId: null,
      activeUserId: null,
      registeredBy: staffUser.id,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    tx.set(copyRef, record);
    return record;
  });
}

async function issueBook({ itemId, copyBarcode = null, patronId, dueDays = 14 }, staffUser, options = {}) {
  if (!itemId || !patronId) {
    throw makeHttpError(400, 'itemId and patronId are required to issue a book.');
  }
  const nowMs = options.nowMs || Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dueIso = new Date(nowMs + Math.max(1, Number(dueDays || 14)) * 86400000).toISOString();
  const cleanCopy = copyBarcode ? normalizeCode(copyBarcode) : null;

  const patronDoc = await getRepositoryCollection('users').doc(patronId).get();
  if (!patronDoc.exists) throw makeHttpError(404, 'Patron not found.');
  const patron = { id: patronDoc.id, ...patronDoc.data() };

  const reservationId = crypto.randomUUID();
  const isMongoConnected = mongoose.connection.readyState === 1;
  let mongoBookBefore = isMongoConnected ? await Book.findOne({ id: itemId }).lean() : null;

  if (mongoBookBefore) {
    if (mongoBookBefore.status === 'maintenance') throw makeHttpError(409, 'This book is currently under maintenance.');
    const decremented = await Book.findOneAndUpdate(
      { id: itemId, availableQuantity: { $gt: 0 }, status: { $ne: 'maintenance' } },
      { $inc: { availableQuantity: -1 }, $set: { updatedAt: nowIso } },
      { new: true }
    );
    if (!decremented) throw makeHttpError(409, 'No copies available to issue.', 'OUT_OF_STOCK');

    try {
      const issued = await runUnifiedTransaction(async (tx) => {
        const opts = { forceDb: tx._db, session: tx._session || null };
        const copyRef = cleanCopy ? getRepositoryCollection(COPY_BARCODES_COL, opts).doc(cleanCopy) : null;
        const copyDoc = copyRef ? await tx.get(copyRef) : null;
        if (copyRef) {
          if (!copyDoc.exists) throw makeHttpError(404, `Physical copy barcode "${cleanCopy}" is not registered.`);
          const copyData = copyDoc.data();
          if (copyData.itemId !== itemId) throw makeHttpError(409, 'Copy barcode belongs to a different book.');
          if (copyData.status !== 'AVAILABLE') {
            throw makeHttpError(409, `Physical copy "${cleanCopy}" is already ${copyData.status}.`, 'COPY_ALREADY_LOANED');
          }
          tx.update(copyRef, { status: 'LOANED', activeReservationId: reservationId, activeUserId: patron.id, updatedAt: nowIso });
        }
        const reservation = {
          id: reservationId,
          userId: patron.id,
          userName: patron.name || patron.email,
          itemId,
          itemTitle: decremented.title,
          itemType: 'book',
          copyBarcode: cleanCopy,
          status: 'active',
          startDate: nowIso,
          dueDate: dueIso,
          issuedByStaffId: staffUser.id,
          createdAt: nowIso
        };
        tx.set(getRepositoryCollection('reservations', { forceDb: tx._db, session: tx._session || null }).doc(reservationId), reservation);
        return { reservation, availableQuantity: decremented.availableQuantity };
      });
      await Book.updateOne(
        { id: itemId },
        { $set: { status: decremented.availableQuantity > 0 ? 'available' : 'borrowed', updatedAt: nowIso } }
      );
      enqueueOutboxEvent(null, {
        eventType: NOTIFICATION_EVENT_TYPES.BOOK_BORROWED,
        recipientUserId: patron.id,
        reservationId: issued.reservation.id,
        resourceId: itemId,
        deduplicationKey: issued.reservation.id,
        payload: { itemTitle: issued.reservation.itemTitle, dueDate: dueIso }
      }).catch(() => {});
      return issued;
    } catch (err) {
      await Book.updateOne({ id: itemId }, { $inc: { availableQuantity: 1 }, $set: { updatedAt: new Date().toISOString() } }).catch(() => {});
      throw err;
    }
  }

  const issued = await runUnifiedTransaction(async (tx) => {
    const opts = { forceDb: tx._db, session: tx._session || null };
    const itemRef = getRepositoryCollection('items', opts).doc(itemId);
    const copyRef = cleanCopy ? getRepositoryCollection(COPY_BARCODES_COL, opts).doc(cleanCopy) : null;

    const itemDoc = await tx.get(itemRef);
    const copyDoc = copyRef ? await tx.get(copyRef) : null;

    if (!itemDoc.exists) throw makeHttpError(404, 'Book not found.');
    const item = itemDoc.data();
    if (item.type && item.type !== 'book') throw makeHttpError(400, 'Circulation desk issues books only.');
    if (item.status === 'maintenance') throw makeHttpError(409, 'This book is currently under maintenance.');

    const avail = Number(item.availableQuantity ?? 0);
    if (avail <= 0) throw makeHttpError(409, 'No copies available to issue.', 'OUT_OF_STOCK');

    if (copyRef) {
      if (!copyDoc.exists) throw makeHttpError(404, `Physical copy barcode "${cleanCopy}" is not registered.`);
      const copyData = copyDoc.data();
      if (copyData.itemId !== itemId) throw makeHttpError(409, 'Copy barcode belongs to a different book.');
      if (copyData.status !== 'AVAILABLE') {
        throw makeHttpError(409, `Physical copy "${cleanCopy}" is already ${copyData.status}.`, 'COPY_ALREADY_LOANED');
      }
      tx.update(copyRef, {
        status: 'LOANED',
        activeReservationId: reservationId,
        activeUserId: patron.id,
        updatedAt: nowIso
      });
    } else {
      const copiesSnap = await tx.get(getRepositoryCollection(COPY_BARCODES_COL, { forceDb: tx._db, session: tx._session || null }).where('itemId', '==', itemId));
      const allCopies = copiesSnap.docs.map((d) => d.data());
      const loanedCopies = allCopies.filter((c) => c.status === 'LOANED').length;
      const totalQty = Math.max(1, Number(item.quantity ?? 1));
      if (allCopies.length >= totalQty && loanedCopies >= totalQty) {
        throw makeHttpError(409, 'All registered physical copies are currently loaned out.', 'COPY_ALREADY_LOANED');
      }
    }

    const nextAvail = avail - 1;
    tx.update(itemRef, {
      availableQuantity: nextAvail,
      status: nextAvail > 0 ? 'available' : 'borrowed',
      updatedAt: nowIso
    });

    const reservation = {
      id: reservationId,
      userId: patron.id,
      userName: patron.name || patron.email,
      itemId,
      itemTitle: item.title,
      itemType: 'book',
      copyBarcode: cleanCopy,
      status: 'active',
      startDate: nowIso,
      dueDate: dueIso,
      issuedByStaffId: staffUser.id,
      createdAt: nowIso
    };
    tx.set(getRepositoryCollection('reservations', { forceDb: tx._db, session: tx._session || null }).doc(reservationId), reservation);
    return { reservation, availableQuantity: nextAvail };
  });

  enqueueOutboxEvent(null, {
    eventType: NOTIFICATION_EVENT_TYPES.BOOK_BORROWED,
    recipientUserId: patron.id,
    reservationId: issued.reservation.id,
    resourceId: itemId,
    deduplicationKey: issued.reservation.id,
    payload: { itemTitle: issued.reservation.itemTitle, dueDate: dueIso }
  }).catch(() => {});

  return issued;
}

async function notifyTopWaitlist(item) {
  if (!item?.id) return;
  try {
    const snap = await getRepositoryCollection('waitlist').where('itemId', '==', item.id).get();
    const top = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((w) => !w.status || w.status === 'waiting' || w.status === 'active')
      .sort((a, b) => Number(b.priorityScore || 0) - Number(a.priorityScore || 0))[0];
    if (top?.userId) {
      await enqueueOutboxEvent(null, {
        eventType: NOTIFICATION_EVENT_TYPES.RESOURCE_WAITLIST_AVAILABLE,
        recipientUserId: top.userId,
        resourceId: item.id,
        waitlistId: top.id,
        deduplicationKey: `${top.id}_${Date.now()}`,
        payload: { itemTitle: item.title, itemType: 'book', itemId: item.id }
      });
    }
  } catch {
    // non-fatal
  }
}

async function returnBook({ reservationId = null, copyBarcode = null, code = null, patronId = null, conditionRating = null }, staffUser, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let targetResId = reservationId;
  const cleanCopy = copyBarcode ? normalizeCode(copyBarcode) : null;

  if (!targetResId && cleanCopy) {
    const copyDoc = await getRepositoryCollection(COPY_BARCODES_COL).doc(cleanCopy).get();
    if (copyDoc.exists && copyDoc.data().activeReservationId) {
      targetResId = copyDoc.data().activeReservationId;
    }
  }

  if (!targetResId && code && patronId) {
    const lookup = await lookupBookByCode(code);
    if (lookup.copy?.activeReservationId) {
      targetResId = lookup.copy.activeReservationId;
    } else {
      const snap = await firestore
        .collection('reservations')
        .where('itemId', '==', lookup.book.id)
        .where('status', '==', 'active')
        .get();
      const match = snap.docs.map((d) => ({ id: d.id, ...d.data() })).find((r) => r.userId === patronId);
      if (match) targetResId = match.id;
    }
  }

  if (!targetResId) {
    throw makeHttpError(404, 'No matching active book loan found for return.', 'ACTIVE_LOAN_NOT_FOUND');
  }

  const outcome = await runUnifiedTransaction(async (tx) => {
    const opts = { forceDb: tx._db, session: tx._session || null };
    const resRef = getRepositoryCollection('reservations', opts).doc(targetResId);
    const resDoc = await tx.get(resRef);
    if (!resDoc.exists) throw makeHttpError(404, 'Reservation not found.');
    const resData = { id: resDoc.id, ...resDoc.data() };
    if (resData.status !== 'active') {
      throw makeHttpError(409, `Loan is already "${resData.status}" and cannot be returned twice.`, 'ALREADY_RETURNED');
    }

    const itemRef = getRepositoryCollection('items', opts).doc(resData.itemId);
    const itemDoc = await tx.get(itemRef);
    if (!itemDoc.exists) throw makeHttpError(404, 'Book record not found.');
    const item = { id: itemDoc.id, ...itemDoc.data() };

    const effectiveCopy = cleanCopy || resData.copyBarcode || null;
    const copyRef = effectiveCopy ? getRepositoryCollection(COPY_BARCODES_COL, opts).doc(effectiveCopy) : null;
    const copyDoc = copyRef ? await tx.get(copyRef) : null;

    const lateFee = calculateLateFee({
      dueDate: resData.dueDate || resData.endDate,
      returnedAt: nowIso,
      dailyRate: Number(item.finePerDay ?? 3),
      graceDays: 1,
      cap: 100
    });
    const conditionFine = conditionRating != null
      ? calculateConditionFine({ ratingBefore: item.conditionRating || 5, ratingAfter: conditionRating, penaltyPerPoint: 5 })
      : 0;
    const totalFine = lateFee + conditionFine;

    tx.update(resRef, {
      status: 'returned',
      returnedAt: nowIso,
      returnedByStaffId: staffUser.id,
      returnConditionRating: conditionRating != null ? Number(conditionRating) : (item.conditionRating || 5)
    });

    const totalQty = Math.max(1, Number(item.quantity ?? 1));
    const nextAvail = Math.min(totalQty, Number(item.availableQuantity ?? 0) + 1);
    tx.update(itemRef, {
      availableQuantity: nextAvail,
      status: item.status === 'maintenance' ? 'maintenance' : 'available',
      conditionRating: conditionRating != null ? Number(conditionRating) : (item.conditionRating || 5),
      updatedAt: nowIso
    });

    if (copyRef && copyDoc?.exists) {
      tx.update(copyRef, {
        status: 'AVAILABLE',
        activeReservationId: null,
        activeUserId: null,
        updatedAt: nowIso
      });
    }

    let fineRecord = null;
    if (totalFine > 0) {
      const fineId = crypto.randomUUID();
      fineRecord = {
        id: fineId,
        userId: resData.userId,
        reservationId: resData.id,
        itemTitle: item.title,
        amount: totalFine,
        reason: lateFee > 0 && conditionFine > 0 ? 'Late return + condition damage' : (lateFee > 0 ? 'Late return' : 'Condition damage'),
        paid: false,
        status: 'unpaid',
        createdAt: nowIso
      };
      tx.set(getRepositoryCollection('fines', { forceDb: tx._db, session: tx._session || null }).doc(fineId), fineRecord);
    }

    return {
      reservation: { ...resData, status: 'returned', returnedAt: nowIso },
      item,
      availableQuantity: nextAvail,
      lateFee,
      conditionFine,
      totalFine,
      fineRecord
    };
  });

  enqueueOutboxEvent(null, {
    eventType: NOTIFICATION_EVENT_TYPES.BOOK_RETURNED,
    recipientUserId: outcome.reservation.userId,
    reservationId: outcome.reservation.id,
    resourceId: outcome.item.id,
    deduplicationKey: `${outcome.reservation.id}_returned`,
    payload: { itemTitle: outcome.item.title, totalFine: outcome.totalFine }
  }).catch(() => {});

  if (outcome.fineRecord) {
    enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.FINE_ASSESSED,
      recipientUserId: outcome.reservation.userId,
      reservationId: outcome.reservation.id,
      resourceId: outcome.item.id,
      deduplicationKey: outcome.fineRecord.id,
      payload: { fineId: outcome.fineRecord.id, itemTitle: outcome.item.title, amount: outcome.totalFine, reason: outcome.fineRecord.reason }
    }).catch(() => {});
  }

  notifyTopWaitlist(outcome.item).catch(() => {});
  return outcome;
}

async function listRecentCirculation(limit = 25) {
  const snap = await getRepositoryCollection('reservations').get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => !r.itemType || r.itemType === 'book')
    .sort((a, b) => new Date(b.returnedAt || b.createdAt || 0).getTime() - new Date(a.returnedAt || a.createdAt || 0).getTime())
    .slice(0, Math.min(100, Number(limit || 25)));
}

module.exports = {
  COPY_BARCODES_COL,
  lookupPatron,
  lookupBookByCode,
  registerCopyBarcode,
  issueBook,
  returnBook,
  listRecentCirculation
};
