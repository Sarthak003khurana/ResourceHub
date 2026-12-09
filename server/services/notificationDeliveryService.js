// ============================================
// NOTIFICATIONDELIVERYSERVICE.JS - Stage 2D Durable Delivery Processor
// Claims pending outbox events, suppresses obsolete events,
// builds in-app notifications, dispatches emails/FCM push,
// triggers simulated overstay calls, and manages retries/dead-letters.
// ============================================

const crypto = require('crypto');
const admin = require('firebase-admin');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const { getActiveDb, handlePrimaryFailure } = require('./databaseRouter');
const { sendNotificationEmail } = require('../utils/email');
const { formatKolkataDate } = require('../utils/dateHelper');
const {
  OUTBOX_COLLECTION,
  UNIFIED_OUTBOX_COLLECTION,
  NOTIFICATION_EVENT_TYPES,
  enqueueOutboxEvent
} = require('./notificationOutboxService');
const {
  NOTIFICATIONS_COL,
  DEVICES_COL,
  getPreferences,
  emitSseToUser,
  decryptDeviceToken
} = require('./notificationService');

const DELIVERIES_COL = 'notification_deliveries';
const DELIVERY_LEASE_MS = 60 * 1000;
const WORKER_ID = `notif-worker-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;

let deliveryTimer = null;
let lastDeliveryRunAt = null;
let isProcessingBatch = false;

// Injectable adapters for deterministic testing
const deliveryAdapters = {
  emailSender: sendNotificationEmail,
  pushSender: async (tokens, payload) => {
    if (typeof admin.messaging !== 'function') {
      throw new Error('Firebase Messaging is not available');
    }
    return admin.messaging().sendEachForMulticast({
      tokens,
      notification: {
        title: payload.title,
        body: payload.message
      },
      data: {
        url: payload.actionUrl || '/notifications',
        category: payload.category || 'Notification'
      }
    });
  }
};

function sanitizeActionUrl(url) {
  const s = String(url || '/notifications').trim();
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  return '/notifications';
}

function buildNotificationTemplate(event) {
  const p = event.payload || {};
  switch (event.eventType) {
    case NOTIFICATION_EVENT_TYPES.LIBRARY_BOOKING_CONFIRMED:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Reservation Confirmed',
        message: `Your library reservation for ${p.date || 'your selected date'} is confirmed. Present your QR/barcode pass at the gate.`,
        actionUrl: '/library',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_CHECKED_IN:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Check-In Verified',
        message: `Welcome to the library! Your visit has started at gate ${p.gateId || 'MAIN'}.`,
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_15_MIN:
      return {
        category: 'Library',
        priority: 'high',
        title: 'Library Session Ending in 15 Minutes',
        message: 'Your reserved library session ends in 15 minutes. Extend your session or prepare to check out.',
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_5_MIN:
      return {
        category: 'Library',
        priority: 'high',
        title: 'Final 5-Minute Library Warning',
        message: 'Only 5 minutes remain in your library session. Please extend or check out at the exit gate.',
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXTENDED:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Session Extended',
        message: `Your library session has been extended by ${p.addedMinutes || 30} minutes.`,
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXPIRED:
      return {
        category: 'Library',
        priority: 'high',
        title: 'Library Session Expired',
        message: 'Your library session end time has passed. Please extend if eligible or check out at the gate.',
        actionUrl: '/library',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_OVERSTAY_DETECTED:
      return {
        category: 'Library',
        priority: 'critical',
        title: 'Library Overstay Alert',
        message: 'Your ResourceHub library session has expired. Please extend your session or check out of the library.',
        actionUrl: '/library',
        emailEligible: true,
        supportsVoiceCall: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_NO_SHOW:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Reservation Marked No-Show',
        message: `Your reservation on ${p.date || ''} was not checked in within the grace period and capacity was released.`,
        actionUrl: '/library',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_BOOKING_CANCELLED:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Reservation Cancelled',
        message: `Your library reservation has been cancelled${p.reason ? ` (${p.reason})` : ''}.`,
        actionUrl: '/library',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_CHECKED_OUT:
      return {
        category: 'Library',
        priority: 'normal',
        title: 'Library Visit Completed',
        message: `Thank you for visiting! Your recorded visit duration was ${p.actualDurationMinutes ?? 0} minutes.`,
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_WAITLIST_OFFERED:
      return {
        category: 'Waitlist',
        priority: 'high',
        title: 'Library Capacity Offer Available!',
        message: `A spot opened for ${p.date || 'your requested slot'}. Accept your offer before it expires.`,
        actionUrl: '/library',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.LIBRARY_WAITLIST_OFFER_EXPIRED:
      return {
        category: 'Waitlist',
        priority: 'normal',
        title: 'Library Waitlist Offer Expired',
        message: 'Your temporary library waitlist offer expired without acceptance.',
        actionUrl: '/library',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_BORROWED:
      return {
        category: 'Books',
        priority: 'normal',
        title: 'Book Borrowed',
        message: `You borrowed "${p.itemTitle || 'a book'}". Due date: ${p.dueDateDisplay || ''}.`,
        actionUrl: '/',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_DUE_3_DAYS:
      return {
        category: 'Books',
        priority: 'normal',
        title: 'Book Due in 3 Days',
        message: `"${p.itemTitle || 'Your borrowed book'}" is due in 3 days (${p.dueDateDisplay || ''}).`,
        actionUrl: '/',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_DUE_1_DAY:
      return {
        category: 'Books',
        priority: 'high',
        title: 'Book Due Tomorrow',
        message: `"${p.itemTitle || 'Your borrowed book'}" is due tomorrow (${p.dueDateDisplay || ''}).`,
        actionUrl: '/',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_DUE_TODAY:
      return {
        category: 'Books',
        priority: 'high',
        title: 'Book Due Today',
        message: `"${p.itemTitle || 'Your borrowed book'}" is due today. Please return it to avoid late fees.`,
        actionUrl: '/',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_OVERDUE_DAILY:
      return {
        category: 'Books',
        priority: 'critical',
        title: 'Overdue Book Reminder',
        message: `"${p.itemTitle || 'Your borrowed book'}" is overdue. Please return it promptly to minimize late fines.`,
        actionUrl: '/',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.BOOK_RETURNED:
      return {
        category: 'Books',
        priority: 'normal',
        title: 'Book Returned',
        message: `"${p.itemTitle || 'Your book'}" has been returned.${p.totalFine > 0 ? ` Fine assessed: $${p.totalFine}.` : ''}`,
        actionUrl: '/',
        emailEligible: false
      };
    case NOTIFICATION_EVENT_TYPES.FINE_ASSESSED:
      return {
        category: 'Fines',
        priority: 'high',
        title: 'Fine Assessed',
        message: `A fine of $${p.amount || 0} was assessed for "${p.itemTitle || 'a resource'}" (${p.reason || 'Overdue/Damage'}).`,
        actionUrl: '/fines',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.FINE_PAID:
      return {
        category: 'Fines',
        priority: 'normal',
        title: 'Fine Settlement Recorded',
        message: `Your fine of $${p.amount || 0} for "${p.itemTitle || 'a resource'}" has been marked settled.`,
        actionUrl: '/fines',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.EQUIPMENT_BOOKING_CONFIRMED:
      return {
        category: 'Equipment',
        priority: 'normal',
        title: 'Equipment Booking Confirmed',
        message: `Equipment "${p.itemTitle || 'Lab Equipment'}" is reserved for ${p.dateRange || 'your selected dates'}.`,
        actionUrl: '/timeline',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.EQUIPMENT_BOOKING_CANCELLED:
      return {
        category: 'Equipment',
        priority: 'normal',
        title: 'Equipment Booking Cancelled',
        message: `Your equipment reservation for "${p.itemTitle || 'Lab Equipment'}" has been cancelled.`,
        actionUrl: '/timeline',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.EQUIPMENT_REMINDER_30_MIN:
      return {
        category: 'Equipment',
        priority: 'high',
        title: 'Upcoming Equipment Reservation',
        message: `Your reservation for "${p.itemTitle || 'Lab Equipment'}" begins soon (${p.dateRange || ''}).`,
        actionUrl: '/timeline',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.EQUIPMENT_MAINTENANCE_DISRUPTION:
      return {
        category: 'Equipment',
        priority: 'critical',
        title: 'Equipment Maintenance Notice',
        message: `"${p.itemTitle || 'Lab Equipment'}" has been placed under maintenance. Please check your active reservations.`,
        actionUrl: '/timeline',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.RESOURCE_WAITLIST_AVAILABLE:
      return {
        category: 'Waitlist',
        priority: 'high',
        title: 'Waitlisted Resource Available',
        message: `"${p.itemTitle || 'A waitlisted item'}" now has availability! Availability is not guaranteed until you borrow it.`,
        actionUrl: p.itemId ? `/catalog/${p.itemId}` : '/catalog',
        emailEligible: true
      };
    case NOTIFICATION_EVENT_TYPES.ADMIN_ANNOUNCEMENT:
      return {
        category: 'Announcements',
        priority: p.priority || 'normal',
        title: p.title || 'ResourceHub Announcement',
        message: p.message || '',
        actionUrl: '/notifications',
        emailEligible: Boolean(p.sendEmail)
      };
    default:
      return {
        category: 'Account',
        priority: 'normal',
        title: 'ResourceHub Update',
        message: p.message || 'You have a new update in ResourceHub.',
        actionUrl: '/notifications',
        emailEligible: false
      };
  }
}

function isPreferenceAllowed(prefs, category) {
  switch (category) {
    case 'Books': return prefs.bookReminders !== false;
    case 'Equipment': return prefs.equipmentReminders !== false;
    case 'Library': return prefs.libraryReminders !== false;
    case 'Waitlist': return prefs.waitlistAlerts !== false;
    case 'Announcements': return prefs.announcements !== false;
    default: return true; // Fines & Account are essential operational messages
  }
}

/**
 * Revalidates live entity state before delivery to suppress obsolete reminders.
 */
async function checkIfEventObsolete(event) {
  if (event.bookingId) {
    const bDoc = await getRepositoryCollection('library_bookings').doc(event.bookingId).get();
    if (bDoc.exists) {
      const b = bDoc.data();
      if (
        (event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_OVERSTAY_DETECTED ||
          event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXPIRED ||
          event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_15_MIN ||
          event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_5_MIN) &&
        (b.status === 'COMPLETED' || b.status === 'CANCELLED' || b.status === 'NO_SHOW')
      ) {
        return 'Booking already completed, cancelled, or marked no-show';
      }
      if (
        (event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_15_MIN ||
          event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_ENDING_5_MIN ||
          event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_SESSION_EXPIRED) &&
        event.payload?.revision != null &&
        Number(b.lifecycleRevision || 0) > Number(event.payload.revision)
      ) {
        return 'Superseded by session extension';
      }
    }
  }

  if (event.waitlistId && event.eventType === NOTIFICATION_EVENT_TYPES.LIBRARY_WAITLIST_OFFERED) {
    const wlDoc = await getRepositoryCollection('library_waitlist').doc(event.waitlistId).get();
    if (wlDoc.exists && wlDoc.data().status !== 'OFFERED') {
      return 'Waitlist offer is no longer active';
    }
  }

  if (
    event.reservationId &&
    (event.eventType === NOTIFICATION_EVENT_TYPES.BOOK_DUE_3_DAYS ||
      event.eventType === NOTIFICATION_EVENT_TYPES.BOOK_DUE_1_DAY ||
      event.eventType === NOTIFICATION_EVENT_TYPES.BOOK_DUE_TODAY ||
      event.eventType === NOTIFICATION_EVENT_TYPES.BOOK_OVERDUE_DAILY ||
      event.eventType === NOTIFICATION_EVENT_TYPES.EQUIPMENT_REMINDER_30_MIN)
  ) {
    const rDoc = await getRepositoryCollection('reservations').doc(event.reservationId).get();
    if (rDoc.exists && rDoc.data().status !== 'active') {
      return 'Reservation is no longer active';
    }
  }

  return null;
}

async function claimOutboxEvent(colName, eventId, nowMs) {
  const ref = getRepositoryCollection(colName).doc(eventId);
  return runUnifiedTransaction(async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists) return null;
    const ev = snap.data();
    const isPendingDue = ev.status === 'PENDING' && (ev.nextAttemptAtMs || 0) <= nowMs;
    const isExpiredLease = ev.status === 'PROCESSING' && typeof ev.leaseExpiresAtMs === 'number' && ev.leaseExpiresAtMs <= nowMs;
    if (!isPendingDue && !isExpiredLease) return null;

    const patch = {
      status: 'PROCESSING',
      attemptCount: Number(ev.attemptCount || 0) + 1,
      leaseOwner: WORKER_ID,
      leaseExpiresAtMs: nowMs + DELIVERY_LEASE_MS,
      updatedAt: new Date(nowMs).toISOString()
    };
    transaction.update(ref, patch);
    return { ...ev, ...patch, id: snap.id, sourceCollection: colName };
  });
}

async function recordDeliveryAttempt({ eventId, notificationId, userId, channel, status, detail = null, nowIso }) {
  const id = `${eventId}__${channel}`;
  await getRepositoryCollection(DELIVERIES_COL).doc(id).set({
    id,
    eventId,
    notificationId,
    userId,
    channel,
    status,
    detail,
    updatedAt: nowIso
  }, { merge: true });
}

async function processSingleEvent(event, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const obsoleteReason = await checkIfEventObsolete(event);
  const eventRef = getRepositoryCollection(event.sourceCollection).doc(event.id);

  if (obsoleteReason) {
    await eventRef.update({
      status: 'SUPPRESSED',
      lastError: obsoleteReason,
      leaseOwner: null,
      leaseExpiresAtMs: null,
      updatedAt: nowIso
    });
    return { status: 'SUPPRESSED' };
  }

  const tpl = buildNotificationTemplate(event);
  const prefs = await getPreferences(event.recipientUserId);

  if (!isPreferenceAllowed(prefs, tpl.category)) {
    await eventRef.update({
      status: 'SUPPRESSED',
      lastError: `User opted out of ${tpl.category}`,
      leaseOwner: null,
      leaseExpiresAtMs: null,
      updatedAt: nowIso
    });
    return { status: 'SUPPRESSED' };
  }

  // Deterministic notification ID prevents duplicate in-app notifications on retry
  const notifId = event.id;
  const notifRef = getRepositoryCollection(NOTIFICATIONS_COL).doc(notifId);
  const existingNotif = await notifRef.get();

  const callRequired = Boolean(tpl.supportsVoiceCall && prefs.voiceRemindersEnabled !== false);
  const notifDoc = existingNotif.exists
    ? { id: existingNotif.id, ...existingNotif.data() }
    : {
        id: notifId,
        userId: event.recipientUserId,
        eventType: event.eventType,
        category: tpl.category,
        title: tpl.title,
        message: tpl.message,
        priority: tpl.priority,
        relatedResourceId: event.resourceId || null,
        relatedBookingId: event.bookingId || null,
        relatedReservationId: event.reservationId || null,
        actionUrl: sanitizeActionUrl(tpl.actionUrl),
        read: false,
        readAt: null,
        archived: false,
        deduplicationKey: event.deduplicationKey,
        callRequired,
        callStatus: callRequired ? 'PENDING' : null,
        callHandledAt: null,
        createdAt: nowIso
      };

  if (!existingNotif.exists) {
    await notifRef.set(notifDoc);
    await recordDeliveryAttempt({
      eventId: event.id,
      notificationId: notifId,
      userId: event.recipientUserId,
      channel: 'IN_APP',
      status: 'DELIVERED',
      nowIso
    });
    emitSseToUser(event.recipientUserId, 'notification', notifDoc);
    if (callRequired) {
      emitSseToUser(event.recipientUserId, 'overstay_call', notifDoc);
    }
  }

  let channelError = null;

  // Email delivery (if enabled & eligible & not suppressed for rapid demo & not already sent)
  if (tpl.emailEligible && !event.payload?.suppressEmail && prefs.emailEnabled !== false) {
    const emailDelivRef = getRepositoryCollection(DELIVERIES_COL).doc(`${event.id}__EMAIL`);
    const emailDelivSnap = await emailDelivRef.get();
    if (!emailDelivSnap.exists || emailDelivSnap.data().status !== 'SENT') {
      try {
        const userSnap = await getRepositoryCollection('users').doc(event.recipientUserId).get();
        const userEmail = userSnap.exists ? userSnap.data().email : null;
        if (userEmail) {
          const emailRes = await deliveryAdapters.emailSender({
            to: userEmail,
            subject: `[ResourceHub] ${tpl.title}`,
            title: tpl.title,
            message: tpl.message,
            actionUrl: notifDoc.actionUrl,
            category: tpl.category
          });
          await recordDeliveryAttempt({
            eventId: event.id,
            notificationId: notifId,
            userId: event.recipientUserId,
            channel: 'EMAIL',
            status: 'SENT',
            detail: emailRes?.provider || 'sent',
            nowIso
          });
        }
      } catch (err) {
        channelError = err.message;
        await recordDeliveryAttempt({
          eventId: event.id,
          notificationId: notifId,
          userId: event.recipientUserId,
          channel: 'EMAIL',
          status: 'FAILED',
          detail: err.message,
          nowIso
        });
      }
    }
  }

  // Optional FCM Push delivery + invalid token cleanup
  if (prefs.pushEnabled) {
    const devSnap = await getRepositoryCollection(DEVICES_COL).where('userId', '==', event.recipientUserId).get();
    const activeDevices = devSnap.docs
      .map((d) => d.data())
      .filter((d) => d.active !== false && (d.encryptedToken || d.token))
      .map((d) => ({ ...d, plainToken: decryptDeviceToken(d) }))
      .filter((d) => Boolean(d.plainToken));
    if (activeDevices.length > 0) {
      try {
        const tokens = activeDevices.map((d) => d.plainToken);
        const pushRes = await deliveryAdapters.pushSender(tokens, notifDoc);
        if (pushRes?.responses) {
          for (let i = 0; i < pushRes.responses.length; i++) {
            const r = pushRes.responses[i];
            if (!r.success && (r.error?.code === 'messaging/registration-token-not-registered' || r.error?.code === 'messaging/invalid-registration-token')) {
              await getRepositoryCollection(DEVICES_COL).doc(activeDevices[i].id).update({ active: false, updatedAt: nowIso });
            }
          }
        }
        await recordDeliveryAttempt({
          eventId: event.id,
          notificationId: notifId,
          userId: event.recipientUserId,
          channel: 'PUSH',
          status: 'SENT',
          detail: `Sent to ${activeDevices.length} device(s)`,
          nowIso
        });
      } catch (err) {
        await recordDeliveryAttempt({
          eventId: event.id,
          notificationId: notifId,
          userId: event.recipientUserId,
          channel: 'PUSH',
          status: 'FAILED',
          detail: err.message,
          nowIso
        });
      }
    }
  }

  if (channelError) {
    const maxAttempts = event.maxAttempts || 5;
    const exhausted = event.attemptCount >= maxAttempts;
    const backoffMs = Math.min(300000, Math.pow(2, event.attemptCount) * 5000);
    await eventRef.update({
      status: exhausted ? 'DEAD_LETTER' : 'PENDING',
      nextAttemptAtMs: exhausted ? event.nextAttemptAtMs : nowMs + backoffMs,
      lastError: channelError,
      leaseOwner: null,
      leaseExpiresAtMs: null,
      updatedAt: nowIso
    });
    return { status: exhausted ? 'DEAD_LETTER' : 'RETRYING' };
  }

  await eventRef.update({
    status: 'DELIVERED',
    leaseOwner: null,
    leaseExpiresAtMs: null,
    lastError: null,
    updatedAt: nowIso
  });
  return { status: 'DELIVERED', notification: notifDoc };
}

/**
 * Processes pending outbox events from both `library_notification_events` and `notification_events`.
 */
async function processPendingNotificationEvents({ nowMs = Date.now(), limit = 50 } = {}) {
  const collections = [OUTBOX_COLLECTION, UNIFIED_OUTBOX_COLLECTION];
  let processed = 0;
  let delivered = 0;
  let suppressed = 0;
  let retrying = 0;
  let deadLettered = 0;

  for (const colName of collections) {
    const col = getRepositoryCollection(colName);
    const [pendingSnap, processingSnap] = await Promise.all([
      col.where('status', '==', 'PENDING').limit(Math.max(limit * 2, 50)).get(),
      col.where('status', '==', 'PROCESSING').limit(limit).get()
    ]);
    const seenIds = new Set();
    const allDocs = [];
    for (const d of [...pendingSnap.docs, ...processingSnap.docs]) {
      if (!seenIds.has(d.id)) {
        seenIds.add(d.id);
        allDocs.push(d);
      }
    }
    const candidates = allDocs
      .filter((d) => {
        const ev = d.data();
        return (
          (ev.status === 'PENDING' && (ev.nextAttemptAtMs || 0) <= nowMs) ||
          (ev.status === 'PROCESSING' && typeof ev.leaseExpiresAtMs === 'number' && ev.leaseExpiresAtMs <= nowMs)
        );
      })
      .slice(0, limit);

    for (const doc of candidates) {
      const claimed = await claimOutboxEvent(colName, doc.id, nowMs);
      if (!claimed) continue;
      processed += 1;
      const res = await processSingleEvent(claimed, nowMs);
      if (res.status === 'DELIVERED') delivered += 1;
      else if (res.status === 'SUPPRESSED') suppressed += 1;
      else if (res.status === 'RETRYING') retrying += 1;
      else if (res.status === 'DEAD_LETTER') deadLettered += 1;
    }
  }

  lastDeliveryRunAt = new Date(nowMs).toISOString();
  return { processed, delivered, suppressed, retrying, deadLettered, lastDeliveryRunAt };
}

/**
 * Scans active book and equipment reservations to enqueue due/overdue/upcoming reminders idempotently.
 */
async function scanResourceReminders({ nowMs = Date.now() } = {}) {
  const snap = await getRepositoryCollection('reservations').where('status', '==', 'active').get();
  const todayStr = formatKolkataDate(new Date(nowMs));
  let enqueued = 0;

  for (const doc of snap.docs) {
    const r = { id: doc.id, ...doc.data() };
    const itemTitle = r.itemTitle || r.itemName || 'Resource';

    if (r.itemType === 'book' && r.dueDate) {
      const dueStr = formatKolkataDate(new Date(r.dueDate));
      const dueMidnightMs = new Date(`${dueStr}T00:00:00.000+05:30`).getTime();
      const todayMidnightMs = new Date(`${todayStr}T00:00:00.000+05:30`).getTime();
      const daysUntilDue = Math.round((dueMidnightMs - todayMidnightMs) / 86400000);

      let eventType = null;
      let dedup = null;
      if (daysUntilDue === 3) {
        eventType = NOTIFICATION_EVENT_TYPES.BOOK_DUE_3_DAYS;
        dedup = `${r.id}_3d`;
      } else if (daysUntilDue === 1) {
        eventType = NOTIFICATION_EVENT_TYPES.BOOK_DUE_1_DAY;
        dedup = `${r.id}_1d`;
      } else if (daysUntilDue === 0) {
        eventType = NOTIFICATION_EVENT_TYPES.BOOK_DUE_TODAY;
        dedup = `${r.id}_0d`;
      } else if (daysUntilDue < 0) {
        eventType = NOTIFICATION_EVENT_TYPES.BOOK_OVERDUE_DAILY;
        dedup = `${r.id}_overdue_${todayStr}`;
      }

      if (eventType) {
        await enqueueOutboxEvent(null, {
          eventType,
          recipientUserId: r.userId,
          reservationId: r.id,
          resourceId: r.itemId,
          deduplicationKey: dedup,
          payload: { itemTitle, dueDateDisplay: dueStr },
          nowIso: new Date(nowMs).toISOString()
        });
        enqueued += 1;
      }
    } else if (r.itemType === 'equipment' && r.startDate) {
      const startMs = new Date(r.startDate).getTime();
      if (!Number.isNaN(startMs) && startMs > nowMs && startMs - nowMs <= 30 * 60000) {
        await enqueueOutboxEvent(null, {
          eventType: NOTIFICATION_EVENT_TYPES.EQUIPMENT_REMINDER_30_MIN,
          recipientUserId: r.userId,
          reservationId: r.id,
          resourceId: r.itemId,
          deduplicationKey: `${r.id}_30m`,
          payload: { itemTitle, dateRange: `${formatKolkataDate(r.startDate)} – ${formatKolkataDate(r.endDate || r.startDate)}` },
          nowIso: new Date(nowMs).toISOString()
        });
        enqueued += 1;
      }
    }
  }

  return { enqueued };
}

async function getDeliveryMonitoringSummary() {
  const [libSnap, uniSnap, notifSnap, delivSnap] = await Promise.all([
    getRepositoryCollection(OUTBOX_COLLECTION).get(),
    getRepositoryCollection(UNIFIED_OUTBOX_COLLECTION).get(),
    getRepositoryCollection(NOTIFICATIONS_COL).get(),
    getRepositoryCollection(DELIVERIES_COL).get()
  ]);

  const allEvents = [...libSnap.docs, ...uniSnap.docs].map((d) => d.data());
  const eventCounts = { PENDING: 0, PROCESSING: 0, DELIVERED: 0, SUPPRESSED: 0, DEAD_LETTER: 0 };
  const deadLetterEvents = [];
  for (const e of allEvents) {
    eventCounts[e.status] = (eventCounts[e.status] || 0) + 1;
    if (e.status === 'DEAD_LETTER') {
      deadLetterEvents.push({
        id: e.id,
        sourceCollection: e.sourceCollection || OUTBOX_COLLECTION,
        eventType: e.eventType,
        lastError: e.lastError,
        updatedAt: e.updatedAt
      });
    }
  }

  const deliveries = delivSnap.docs.map((d) => d.data());
  const channelStats = {
    IN_APP: { DELIVERED: 0 },
    EMAIL: { SENT: 0, FAILED: 0 },
    PUSH: { SENT: 0, FAILED: 0 }
  };
  for (const d of deliveries) {
    if (!channelStats[d.channel]) channelStats[d.channel] = {};
    channelStats[d.channel][d.status] = (channelStats[d.channel][d.status] || 0) + 1;
  }

  return {
    eventCounts,
    totalInAppNotifications: notifSnap.size,
    channelStats,
    deadLetterEvents: deadLetterEvents.slice(0, 25),
    recentDeliveries: deliveries
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 25),
    lastDeliveryRunAt,
    workerId: WORKER_ID
  };
}

async function retryDeadLetterEvent(eventId, adminUser) {
  for (const colName of [OUTBOX_COLLECTION, UNIFIED_OUTBOX_COLLECTION]) {
    const ref = getRepositoryCollection(colName).doc(eventId);
    const doc = await ref.get();
    if (doc.exists) {
      const data = doc.data();
      if (data.status !== 'DEAD_LETTER' && data.status !== 'FAILED') {
        const err = new Error(`Event "${eventId}" is in status "${data.status}" and cannot be retried.`);
        err.statusCode = 409;
        throw err;
      }
      const nowIso = new Date().toISOString();
      await ref.update({
        status: 'PENDING',
        attemptCount: 0,
        nextAttemptAtMs: Date.now(),
        lastError: null,
        retriedBy: adminUser.id,
        updatedAt: nowIso
      });
      return { id: eventId, status: 'PENDING' };
    }
  }
  const err = new Error('Notification event not found.');
  err.statusCode = 404;
  throw err;
}

const { isQuotaExhaustedError, tripQuotaCircuit, isQuotaCircuitOpen } = require('../utils/firestoreQuota');

let lastResourceScanMs = 0;
const RESOURCE_SCAN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

function startDeliveryWorker({ intervalMs = 60000 } = {}) {
  if (deliveryTimer || process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return;
  deliveryTimer = setInterval(async () => {
    if (isProcessingBatch || (getActiveDb() === 'firestore' && isQuotaCircuitOpen())) return;
    isProcessingBatch = true;
    try {
      const now = Date.now();
      if (now - lastResourceScanMs >= RESOURCE_SCAN_INTERVAL_MS) {
        await scanResourceReminders();
        lastResourceScanMs = now;
      }
      await processPendingNotificationEvents();
    } catch (err) {
      if (isQuotaExhaustedError(err)) {
        handlePrimaryFailure(err);
        const backoffMs = tripQuotaCircuit(err);
        console.warn(`Notification delivery quota circuit opened for ${Math.round(backoffMs / 1000)}s: ${err.message}`);
      } else {
        console.warn('Notification delivery worker warning:', err.message);
      }
    } finally {
      isProcessingBatch = false;
    }
  }, intervalMs);
  if (typeof deliveryTimer.unref === 'function') {
    deliveryTimer.unref();
  }
}

function stopDeliveryWorker() {
  if (deliveryTimer) {
    clearInterval(deliveryTimer);
    deliveryTimer = null;
  }
}

function rescheduleDeliveryWorker(intervalMs = 15000) {
  stopDeliveryWorker();
  startDeliveryWorker({ intervalMs });
}

module.exports = {
  DELIVERIES_COL,
  deliveryAdapters,
  buildNotificationTemplate,
  processSingleEvent,
  processPendingNotificationEvents,
  scanResourceReminders,
  getDeliveryMonitoringSummary,
  retryDeadLetterEvent,
  startDeliveryWorker,
  stopDeliveryWorker,
  rescheduleDeliveryWorker
};
