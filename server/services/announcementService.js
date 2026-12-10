// ============================================
// ANNOUNCEMENTSERVICE.JS - Stage 2D Administrative Announcements
// Queued, paginated fan-out across target audiences with duplicate guard.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('./notificationOutboxService');

const ANNOUNCEMENTS_COL = 'announcements';
const VALID_AUDIENCES = ['ALL', 'STUDENTS', 'FACULTY', 'STAFF', 'LIBRARY_ACTIVE'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'critical'];

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

async function createAnnouncement(payload, adminUser) {
  const title = String(payload.title || '').trim();
  const message = String(payload.message || '').trim();
  if (!title || !message) {
    throw makeHttpError(400, 'Announcement title and message are required.');
  }

  const audience = String(payload.audience || 'ALL').toUpperCase();
  if (!VALID_AUDIENCES.includes(audience)) {
    throw makeHttpError(400, `Invalid audience. Allowed: ${VALID_AUDIENCES.join(', ')}`);
  }

  const priority = String(payload.priority || 'normal').toLowerCase();
  if (!VALID_PRIORITIES.includes(priority)) {
    throw makeHttpError(400, `Invalid priority. Allowed: ${VALID_PRIORITIES.join(', ')}`);
  }

  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const record = {
    id,
    title: title.slice(0, 150),
    message: message.slice(0, 2000),
    priority,
    audience,
    sendEmail: Boolean(payload.sendEmail),
    scheduledAt: payload.scheduledAt ? new Date(payload.scheduledAt).toISOString() : null,
    expiresAt: payload.expiresAt ? new Date(payload.expiresAt).toISOString() : null,
    status: payload.scheduledAt ? 'SCHEDULED' : 'DRAFT',
    createdBy: adminUser.id,
    deliveredCount: 0,
    publishedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await getRepositoryCollection(ANNOUNCEMENTS_COL).doc(id).set(record);
  return record;
}

async function listAnnouncements() {
  const snap = await getRepositoryCollection(ANNOUNCEMENTS_COL).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

async function resolveAudienceUserIds(audience) {
  if (audience === 'LIBRARY_ACTIVE') {
    const bkSnap = await getRepositoryCollection('library_bookings').get();
    const ids = new Set();
    for (const d of bkSnap.docs) {
      const b = d.data();
      if (b.status === 'RESERVED' || b.status === 'CHECKED_IN' || b.status === 'OVERSTAY') {
        ids.add(b.userId);
      }
    }
    return [...ids];
  }

  const usersSnap = await getRepositoryCollection('users').get();
  const users = usersSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((u) => !u.disabled && u.status !== 'disabled');

  if (audience === 'ALL') return users.map((u) => u.id);
  if (audience === 'STUDENTS') return users.filter((u) => u.role === 'student').map((u) => u.id);
  if (audience === 'FACULTY') return users.filter((u) => u.role === 'faculty').map((u) => u.id);
  if (audience === 'STAFF') return users.filter((u) => u.role === 'admin' || u.role === 'lab_manager').map((u) => u.id);
  return [];
}

/**
 * Publishes an announcement using paginated batching (100 users per batch)
 * to avoid single-transaction Firestore limits.
 */
async function publishAnnouncement(announcementId, adminUser) {
  // Atomic state claim prevents duplicate publication
  const claimed = await runUnifiedTransaction(async (transaction) => {
    const ref = getRepositoryCollection(ANNOUNCEMENTS_COL, { forceDb: transaction._db, session: transaction._session || null }).doc(announcementId);
    const doc = await transaction.get(ref);
    if (!doc.exists) throw makeHttpError(404, 'Announcement not found.');
    const data = { id: doc.id, ...doc.data() };
    if (data.status === 'PUBLISHED' || data.status === 'PUBLISHING') {
      throw makeHttpError(409, 'Announcement has already been published.');
    }
    if (data.status === 'CANCELLED') {
      throw makeHttpError(409, 'Cancelled announcements cannot be published.');
    }
    transaction.update(ref, { status: 'PUBLISHING', updatedAt: new Date().toISOString() });
    return data;
  });

  const userIds = await resolveAudienceUserIds(claimed.audience);
  const nowIso = new Date().toISOString();
  const BATCH_SIZE = 100;

  for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
    const chunk = userIds.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map((uid) =>
        enqueueOutboxEvent(null, {
          eventType: NOTIFICATION_EVENT_TYPES.ADMIN_ANNOUNCEMENT,
          recipientUserId: uid,
          announcementId: claimed.id,
          deduplicationKey: `ann_${claimed.id}_${uid}`,
          payload: {
            title: claimed.title,
            message: claimed.message,
            priority: claimed.priority,
            sendEmail: claimed.sendEmail
          },
          nowIso
        })
      )
    );
  }

  const finalPatch = {
    status: 'PUBLISHED',
    publishedAt: nowIso,
    publishedBy: adminUser.id,
    deliveredCount: userIds.length,
    updatedAt: nowIso
  };
  const ref = getRepositoryCollection(ANNOUNCEMENTS_COL).doc(announcementId);
  await ref.update(finalPatch);
  return { ...claimed, ...finalPatch };
}

async function cancelAnnouncement(announcementId, adminUser) {
  const ref = getRepositoryCollection(ANNOUNCEMENTS_COL).doc(announcementId);
  const doc = await ref.get();
  if (!doc.exists) throw makeHttpError(404, 'Announcement not found.');
  if (doc.data().status === 'PUBLISHED') {
    throw makeHttpError(409, 'Cannot cancel an already published announcement.');
  }
  const patch = { status: 'CANCELLED', cancelledBy: adminUser.id, updatedAt: new Date().toISOString() };
  await ref.update(patch);
  return { id: doc.id, ...doc.data(), ...patch };
}

module.exports = {
  ANNOUNCEMENTS_COL,
  createAnnouncement,
  listAnnouncements,
  publishAnnouncement,
  cancelAnnouncement
};
