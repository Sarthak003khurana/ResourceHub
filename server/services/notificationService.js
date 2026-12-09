// ============================================
// NOTIFICATIONSERVICE.JS - Stage 2D Notifications, Preferences, Devices & SSE
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { getRepositoryCollection, assertMongoCollectionReady } = require('./unifiedRepository');

const NOTIFICATIONS_COL = 'notifications';
const PREFERENCES_COL = 'notification_preferences';
const DEVICES_COL = 'notification_devices';

const DEFAULT_PREFERENCES = Object.freeze({
  bookReminders: true,
  equipmentReminders: true,
  libraryReminders: true,
  waitlistAlerts: true,
  announcements: true,
  emailEnabled: true,
  pushEnabled: false,
  voiceRemindersEnabled: true,
  soundEnabled: true
});

// Active SSE connections keyed by userId -> Set<res>
const sseClients = new Map();

function getDeviceEncryptionKey() {
  const secret = process.env.FCM_TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET || 'resourcehub-dev-fcm-key';
  return crypto.scryptSync(secret, 'resourcehub-fcm-salt', 32);
}

function encryptDeviceToken(plainToken) {
  const key = getDeviceEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plainToken), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptDeviceToken(deviceDoc) {
  if (!deviceDoc) return null;
  if (deviceDoc.encryptedToken) {
    try {
      const [ivHex, tagHex, dataHex] = String(deviceDoc.encryptedToken).split(':');
      if (!ivHex || !tagHex || !dataHex) return null;
      const key = getDeviceEncryptionKey();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
  return deviceDoc.token || null;
}

function makeHttpError(statusCode, message, code = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function subscribeSse(userId, res) {
  if (!sseClients.has(userId)) {
    sseClients.set(userId, new Set());
  }
  sseClients.get(userId).add(res);
  return () => {
    const set = sseClients.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(userId);
    }
  };
}

function emitSseToUser(userId, eventName, data) {
  const clients = sseClients.get(userId);
  if (!clients || clients.size === 0) return 0;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  let sent = 0;
  for (const res of clients) {
    try {
      res.write(payload);
      sent += 1;
    } catch {
      clients.delete(res);
    }
  }
  return sent;
}

function emitSseToAll(eventName, data, { roles = null } = {}) {
  if (sseClients.size === 0) return 0;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  let sent = 0;
  for (const [, clients] of sseClients.entries()) {
    for (const res of clients) {
      if (roles && res._userRole && !roles.includes(res._userRole)) continue;
      try {
        res.write(payload);
        sent += 1;
      } catch {
        clients.delete(res);
      }
    }
  }
  return sent;
}

async function getPreferences(userId) {
  assertMongoCollectionReady(PREFERENCES_COL);
  const doc = await getRepositoryCollection(PREFERENCES_COL).doc(userId).get();
  if (!doc.exists) {
    return { userId, ...DEFAULT_PREFERENCES };
  }
  return { userId, ...DEFAULT_PREFERENCES, ...doc.data() };
}

async function updatePreferences(userId, patch = {}) {
  const current = await getPreferences(userId);
  const allowed = [
    'bookReminders',
    'equipmentReminders',
    'libraryReminders',
    'waitlistAlerts',
    'announcements',
    'emailEnabled',
    'pushEnabled',
    'voiceRemindersEnabled',
    'soundEnabled'
  ];
  const next = { ...current, userId, updatedAt: new Date().toISOString() };
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      next[key] = Boolean(patch[key]);
    }
  }
  await firestore.collection(PREFERENCES_COL).doc(userId).set(next, { merge: true });
  return next;
}

async function registerDevice(userId, { token, platform = 'web', label = 'Browser' }) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 16) {
    throw makeHttpError(400, 'Valid push registration token is required.');
  }
  const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
  const nowIso = new Date().toISOString();

  const record = {
    id: tokenHash,
    userId,
    tokenHash,
    tokenLast6: cleanToken.slice(-6),
    encryptedToken: encryptDeviceToken(cleanToken),
    platform: String(platform || 'web').slice(0, 30),
    label: String(label || 'Browser').slice(0, 60),
    active: true,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  await firestore.collection(DEVICES_COL).doc(tokenHash).set(record, { merge: true });

  return {
    id: record.id,
    maskedToken: `****${record.tokenLast6}`,
    platform: record.platform,
    label: record.label,
    active: record.active,
    updatedAt: record.updatedAt
  };
}

async function listUserDevices(userId) {
  const snap = await firestore.collection(DEVICES_COL).where('userId', '==', userId).get();
  return snap.docs
    .map((d) => d.data())
    .filter((d) => d.active !== false)
    .map((d) => ({
      id: d.id,
      maskedToken: `****${d.tokenLast6 || '******'}`,
      platform: d.platform,
      label: d.label,
      active: d.active,
      updatedAt: d.updatedAt
    }));
}

async function revokeDevice(deviceId, userId) {
  const ref = firestore.collection(DEVICES_COL).doc(deviceId);
  const doc = await ref.get();
  if (!doc.exists) {
    throw makeHttpError(404, 'Device registration not found.');
  }
  if (doc.data().userId !== userId) {
    throw makeHttpError(403, 'You cannot revoke another user’s device.');
  }
  await ref.update({ active: false, updatedAt: new Date().toISOString() });
  return { id: deviceId, revoked: true };
}

async function getUserNotifications(userId, query = {}) {
  assertMongoCollectionReady(NOTIFICATIONS_COL);
  const snap = await getRepositoryCollection(NOTIFICATIONS_COL).where('userId', '==', userId).get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  if (query.includeArchived !== 'true') {
    list = list.filter((n) => !n.archived);
  }
  if (query.category && query.category !== 'all') {
    const cat = String(query.category).toLowerCase();
    list = list.filter((n) => String(n.category || '').toLowerCase() === cat);
  }
  if (query.unreadOnly === 'true') {
    list = list.filter((n) => !n.read);
  }

  list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));
  const offset = Math.max(0, Number(query.offset) || 0);
  const unreadCount = snap.docs.filter((d) => !d.data().read && !d.data().archived).length;

  return {
    notifications: list.slice(offset, offset + limit),
    total: list.length,
    unreadCount,
    limit,
    offset
  };
}

async function getUnreadCount(userId) {
  assertMongoCollectionReady(NOTIFICATIONS_COL);
  const snap = await getRepositoryCollection(NOTIFICATIONS_COL).where('userId', '==', userId).get();
  const unreadCount = snap.docs.filter((d) => !d.data().read && !d.data().archived).length;
  return { unreadCount };
}

async function markAsRead(notificationId, userId) {
  const ref = firestore.collection(NOTIFICATIONS_COL).doc(notificationId);
  const doc = await ref.get();
  if (!doc.exists) {
    throw makeHttpError(404, 'Notification not found.');
  }
  if (doc.data().userId !== userId) {
    throw makeHttpError(403, 'You are not authorized to modify this notification.');
  }
  if (doc.data().read) {
    return { id: doc.id, ...doc.data() };
  }
  const patch = { read: true, readAt: new Date().toISOString() };
  await ref.update(patch);
  return { id: doc.id, ...doc.data(), ...patch };
}

async function markAllAsRead(userId) {
  const snap = await firestore.collection(NOTIFICATIONS_COL).where('userId', '==', userId).get();
  const nowIso = new Date().toISOString();
  let updated = 0;
  for (const doc of snap.docs) {
    if (!doc.data().read) {
      await firestore.collection(NOTIFICATIONS_COL).doc(doc.id).update({ read: true, readAt: nowIso });
      updated += 1;
    }
  }
  return { updated };
}

async function archiveNotification(notificationId, userId) {
  const ref = firestore.collection(NOTIFICATIONS_COL).doc(notificationId);
  const doc = await ref.get();
  if (!doc.exists) throw makeHttpError(404, 'Notification not found.');
  if (doc.data().userId !== userId) throw makeHttpError(403, 'Forbidden.');
  await ref.update({ archived: true, updatedAt: new Date().toISOString() });
  return { id: notificationId, archived: true };
}

async function recordCallResponse(notificationId, userId, responseStatus) {
  const valid = ['ACCEPTED', 'DECLINED', 'ENDED'];
  const cleanStatus = String(responseStatus || '').toUpperCase();
  if (!valid.includes(cleanStatus)) {
    throw makeHttpError(400, `Invalid call response. Allowed: ${valid.join(', ')}`);
  }

  const ref = firestore.collection(NOTIFICATIONS_COL).doc(notificationId);
  const doc = await ref.get();
  if (!doc.exists) throw makeHttpError(404, 'Notification not found.');
  if (doc.data().userId !== userId) throw makeHttpError(403, 'Forbidden.');

  const nowIso = new Date().toISOString();
  const patch = {
    callStatus: cleanStatus,
    callHandledAt: nowIso,
    read: cleanStatus === 'ACCEPTED' || cleanStatus === 'ENDED' ? true : doc.data().read,
    readAt: cleanStatus === 'ACCEPTED' || cleanStatus === 'ENDED' ? nowIso : (doc.data().readAt || null)
  };
  await ref.update(patch);
  return { id: doc.id, ...doc.data(), ...patch };
}

async function cancelObsoleteCallNotifications(bookingId) {
  if (!bookingId) return;
  const snap = await firestore.collection(NOTIFICATIONS_COL).where('relatedBookingId', '==', bookingId).get();
  const nowIso = new Date().toISOString();
  for (const doc of snap.docs) {
    const d = doc.data();
    if (d.callRequired && d.callStatus === 'PENDING') {
      await firestore.collection(NOTIFICATIONS_COL).doc(doc.id).update({
        callStatus: 'CANCELLED',
        callHandledAt: nowIso
      });
    }
  }
}

function getConnectedSseClientCount() {
  let count = 0;
  for (const clients of sseClients.values()) {
    count += clients.size;
  }
  return count;
}

module.exports = {
  NOTIFICATIONS_COL,
  PREFERENCES_COL,
  DEVICES_COL,
  DEFAULT_PREFERENCES,
  subscribeSse,
  emitSseToUser,
  emitSseToAll,
  getConnectedSseClientCount,
  encryptDeviceToken,
  decryptDeviceToken,
  getPreferences,
  updatePreferences,
  registerDevice,
  listUserDevices,
  revokeDevice,
  getUserNotifications,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  archiveNotification,
  recordCallResponse,
  cancelObsoleteCallNotifications
};
