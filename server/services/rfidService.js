// ============================================
// RFIDSERVICE.JS - Modular RFID Student Card Integration
// Supports hashed card UID storage, unique assignment, revocation,
// keyboard-wedge input, future serial adapter interface, and dev simulator.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const { JWT_SECRET } = require('../middleware/auth');
const { sha256Hex } = require('../utils/passToken');

const RFID_COLLECTION = 'library_rfid_cards';

function getRfidHmacSecret() {
  if (process.env.RFID_HMAC_SECRET) {
    return process.env.RFID_HMAC_SECRET;
  }
  return crypto.createHmac('sha256', JWT_SECRET).update('resourcehub-rfid-v1').digest();
}

function hmacRfidUid(normalizedUid) {
  return crypto.createHmac('sha256', getRfidHmacSecret()).update(String(normalizedUid)).digest('hex');
}

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function normalizeRfidUid(rawUid) {
  const cleaned = String(rawUid || '').trim().toUpperCase().replace(/[\s:-]+/g, '');
  if (!cleaned || cleaned.length < 4 || cleaned.length > 64 || !/^[A-Z0-9]+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function maskUid(normalizedUid) {
  if (!normalizedUid) return '****';
  const tail = normalizedUid.slice(-4);
  return `****${tail}`;
}

/**
 * Adapter interface for future serial / PC-SC / HID device readers.
 */
class RfidReaderAdapter {
  constructor(type = 'keyboard_wedge') {
    this.type = type;
  }
  parseRawScan(rawInput) {
    return normalizeRfidUid(rawInput);
  }
}

async function registerRfidCard({ cardUid, userId, label = 'Student ID Card', readerType = 'keyboard_wedge' }, adminUser) {
  const normalized = normalizeRfidUid(cardUid);
  if (!normalized) {
    throw makeHttpError(400, 'Invalid RFID card identifier. Must be 4–64 alphanumeric characters.');
  }
  if (!userId) {
    throw makeHttpError(400, 'userId is required to link an RFID card.');
  }

  const usersSnap = await getRepositoryCollection('users').doc(userId).get();
  if (!usersSnap.exists) {
    throw makeHttpError(404, 'Target student/user account not found.');
  }
  const targetUser = usersSnap.data();

  const cardHash = hmacRfidUid(normalized);
  const legacyHash = sha256Hex(normalized);

  const result = await runUnifiedTransaction(async (transaction) => {
    const cardsCol = getRepositoryCollection(RFID_COLLECTION, { forceDb: transaction._db, session: transaction._session || null });
    const cardRef = cardsCol.doc(cardHash);
    const legacyRef = cardsCol.doc(legacyHash);
    const [existingDoc, legacyDoc] = await Promise.all([
      transaction.get(cardRef),
      legacyHash !== cardHash ? transaction.get(legacyRef) : Promise.resolve({ exists: false })
    ]);

    if (existingDoc.exists && existingDoc.data().status === 'ACTIVE') {
      throw makeHttpError(409, 'This RFID card is already actively linked to an account.', 'DUPLICATE_RFID');
    }
    if (legacyDoc.exists && legacyDoc.data().status === 'ACTIVE') {
      throw makeHttpError(409, 'This RFID card is already actively linked to an account.', 'DUPLICATE_RFID');
    }

    const nowIso = new Date().toISOString();
    const record = {
      id: cardHash,
      cardLast4: maskUid(normalized),
      userId,
      userName: targetUser.name || 'Patron',
      label: String(label || 'Student ID Card').trim().slice(0, 80),
      readerType: ['keyboard_wedge', 'serial_adapter', 'simulator'].includes(readerType)
        ? readerType
        : 'keyboard_wedge',
      status: 'ACTIVE',
      registeredBy: adminUser.id,
      createdAt: existingDoc.exists ? existingDoc.data().createdAt : nowIso,
      updatedAt: nowIso,
      revokedAt: null,
      revokedBy: null
    };

    transaction.set(cardRef, record);
    return record;
  });

  return result;
}

async function revokeRfidCard(cardIdOrUid, adminUser) {
  const cardsCol = getRepositoryCollection(RFID_COLLECTION);
  const normalized = normalizeRfidUid(cardIdOrUid);
  const byHashId = String(cardIdOrUid || '').trim();

  // Support revoking by stored hash ID, keyed HMAC UID, or legacy SHA-256 UID
  let docRef = cardsCol.doc(byHashId);
  let snap = await docRef.get();
  if (!snap.exists && normalized) {
    docRef = cardsCol.doc(hmacRfidUid(normalized));
    snap = await docRef.get();
    if (!snap.exists) {
      docRef = cardsCol.doc(sha256Hex(normalized));
      snap = await docRef.get();
    }
  }

  if (!snap.exists) {
    throw makeHttpError(404, 'RFID card association not found.');
  }

  const data = snap.data();
  if (data.status === 'REVOKED') {
    return { ...data, id: snap.id };
  }

  const nowIso = new Date().toISOString();
  const patch = {
    status: 'REVOKED',
    revokedAt: nowIso,
    revokedBy: adminUser.id,
    updatedAt: nowIso
  };
  await docRef.update(patch);
  return { ...data, ...patch, id: snap.id };
}

async function listRfidCards() {
  const snap = await getRepositoryCollection(RFID_COLLECTION).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime());
}

async function lookupActiveRfidUser(rawUid) {
  const normalized = normalizeRfidUid(rawUid);
  if (!normalized) {
    throw makeHttpError(400, 'Invalid RFID scan format.', 'INVALID_RFID');
  }
  const cardHash = hmacRfidUid(normalized);
  let doc = await getRepositoryCollection(RFID_COLLECTION).doc(cardHash).get();
  if (!doc.exists) {
    // Backward-compatible lookup for cards registered with unkeyed SHA-256
    doc = await getRepositoryCollection(RFID_COLLECTION).doc(sha256Hex(normalized)).get();
  }
  if (!doc.exists) {
    throw makeHttpError(404, 'Unregistered RFID card.', 'UNREGISTERED_RFID');
  }
  const card = { id: doc.id, ...doc.data() };
  if (card.status !== 'ACTIVE') {
    throw makeHttpError(403, 'This RFID card has been revoked.', 'REVOKED_RFID');
  }
  return card;
}

function isRfidSimulatorAllowed() {
  return process.env.NODE_ENV !== 'production' || process.env.ENABLE_RFID_SIMULATOR === 'true';
}

module.exports = {
  RFID_COLLECTION,
  RfidReaderAdapter,
  normalizeRfidUid,
  maskUid,
  registerRfidCard,
  revokeRfidCard,
  listRfidCards,
  lookupActiveRfidUser,
  isRfidSimulatorAllowed
};
