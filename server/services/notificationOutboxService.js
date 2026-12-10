// ============================================
// NOTIFICATIONOUTBOXSERVICE.JS - Unified Event Outbox (Stage 2C + 2D)
// Persists durable notification events across library, books,
// equipment, waitlists, fines, and announcements.
// ============================================

const { getRepositoryCollection } = require('./unifiedRepository');

const OUTBOX_COLLECTION = 'library_notification_events';
const UNIFIED_OUTBOX_COLLECTION = 'notification_events';

const NOTIFICATION_EVENT_TYPES = Object.freeze({
  // Library session events (Stage 2C)
  LIBRARY_BOOKING_CONFIRMED: 'LIBRARY_BOOKING_CONFIRMED',
  LIBRARY_CHECKED_IN: 'LIBRARY_CHECKED_IN',
  LIBRARY_SESSION_ENDING_15_MIN: 'LIBRARY_SESSION_ENDING_15_MIN',
  LIBRARY_SESSION_ENDING_5_MIN: 'LIBRARY_SESSION_ENDING_5_MIN',
  LIBRARY_SESSION_EXTENDED: 'LIBRARY_SESSION_EXTENDED',
  LIBRARY_SESSION_EXPIRED: 'LIBRARY_SESSION_EXPIRED',
  LIBRARY_OVERSTAY_DETECTED: 'LIBRARY_OVERSTAY_DETECTED',
  LIBRARY_NO_SHOW: 'LIBRARY_NO_SHOW',
  LIBRARY_BOOKING_CANCELLED: 'LIBRARY_BOOKING_CANCELLED',
  LIBRARY_CHECKED_OUT: 'LIBRARY_CHECKED_OUT',
  LIBRARY_WAITLIST_OFFERED: 'LIBRARY_WAITLIST_OFFERED',
  LIBRARY_WAITLIST_OFFER_EXPIRED: 'LIBRARY_WAITLIST_OFFER_EXPIRED',

  // Book reservation & fine events (Stage 2D)
  BOOK_BORROWED: 'BOOK_BORROWED',
  BOOK_DUE_3_DAYS: 'BOOK_DUE_3_DAYS',
  BOOK_DUE_1_DAY: 'BOOK_DUE_1_DAY',
  BOOK_DUE_TODAY: 'BOOK_DUE_TODAY',
  BOOK_OVERDUE_DAILY: 'BOOK_OVERDUE_DAILY',
  BOOK_RETURNED: 'BOOK_RETURNED',
  FINE_ASSESSED: 'FINE_ASSESSED',
  FINE_PAID: 'FINE_PAID',

  // Equipment & waitlist events (Stage 2D)
  EQUIPMENT_BOOKING_CONFIRMED: 'EQUIPMENT_BOOKING_CONFIRMED',
  EQUIPMENT_BOOKING_CANCELLED: 'EQUIPMENT_BOOKING_CANCELLED',
  EQUIPMENT_REMINDER_30_MIN: 'EQUIPMENT_REMINDER_30_MIN',
  EQUIPMENT_MAINTENANCE_DISRUPTION: 'EQUIPMENT_MAINTENANCE_DISRUPTION',
  RESOURCE_WAITLIST_AVAILABLE: 'RESOURCE_WAITLIST_AVAILABLE',

  // Announcements & account (Stage 2D)
  ADMIN_ANNOUNCEMENT: 'ADMIN_ANNOUNCEMENT'
});

function sanitizeDocId(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

/**
 * Enqueues a durable outbox event.
 * Library events write to `library_notification_events` for Stage 2C compatibility;
 * all other ResourceHub events write to `notification_events`.
 */
async function enqueueOutboxEvent(
  transaction,
  {
    eventType,
    recipientUserId,
    bookingId = null,
    reservationId = null,
    resourceId = null,
    waitlistId = null,
    announcementId = null,
    deduplicationKey,
    payload = {},
    nowIso = new Date().toISOString()
  }
) {
  if (!eventType || !recipientUserId || !deduplicationKey) {
    throw new Error('eventType, recipientUserId, and deduplicationKey are required for outbox events.');
  }

  const isLibraryEvent = String(eventType).startsWith('LIBRARY_');
  const colName = isLibraryEvent ? OUTBOX_COLLECTION : UNIFIED_OUTBOX_COLLECTION;
  const eventId = sanitizeDocId(`${eventType}__${deduplicationKey}`);
  const col = getRepositoryCollection(colName, {
    forceDb: transaction?._db,
    session: transaction?._session || null
  });
  const ref = col.doc(eventId);

  const record = {
    id: eventId,
    sourceCollection: colName,
    eventType,
    recipientUserId,
    bookingId,
    reservationId,
    resourceId,
    waitlistId,
    announcementId,
    status: 'PENDING',
    attemptCount: 0,
    maxAttempts: 5,
    nextAttemptAtMs: Date.now(),
    leaseOwner: null,
    leaseExpiresAtMs: null,
    lastError: null,
    deduplicationKey: String(deduplicationKey),
    payload,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  if (transaction) {
    transaction.set(ref, record, { merge: true });
  } else {
    await ref.set(record, { merge: true });
  }
  return record;
}

module.exports = {
  OUTBOX_COLLECTION,
  UNIFIED_OUTBOX_COLLECTION,
  NOTIFICATION_EVENT_TYPES,
  sanitizeDocId,
  enqueueOutboxEvent
};
