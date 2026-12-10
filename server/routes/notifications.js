// ============================================
// NOTIFICATIONS ROUTES - Stage 2D Smart Notifications
// In-app inbox, SSE stream, preferences, devices, simulated voice call
// responses, admin announcements, and delivery monitoring.
// ============================================

const express = require('express');
const crypto = require('crypto');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const { getRepositoryCollection } = require('../services/unifiedRepository');
const {
  NOTIFICATIONS_COL,
  subscribeSse,
  emitSseToUser,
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
  recordCallResponse
} = require('../services/notificationService');
const {
  processPendingNotificationEvents,
  scanResourceReminders,
  getDeliveryMonitoringSummary,
  retryDeadLetterEvent
} = require('../services/notificationDeliveryService');
const {
  createAnnouncement,
  listAnnouncements,
  publishAnnouncement,
  cancelAnnouncement
} = require('../services/announcementService');

const router = express.Router();
const STAFF_ROLES = ['admin', 'lab_manager'];

function handleRouteError(res, err, fallbackMsg) {
  if (err && err.statusCode) {
    return res.status(err.statusCode).json({ message: err.message });
  }
  console.error(fallbackMsg, err);
  return res.status(500).json({ message: fallbackMsg });
}

// ============================================
// PATRON / AUTHENTICATED USER ROUTES
// ============================================

router.get('/', requireAuth, async (req, res) => {
  try {
    const result = await getUserNotifications(req.user.id, {
      category: req.query.category || null,
      unreadOnly: req.query.unreadOnly === 'true',
      includeArchived: req.query.includeArchived === 'true',
      limit: req.query.limit
    });
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to fetch notifications');
  }
});

router.get('/unread-count', requireAuth, async (req, res) => {
  try {
    const result = await getUnreadCount(req.user.id);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to get unread count');
  }
});

router.get('/stream', requireAuth, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const userId = req.user.id;
  res._userRole = req.user.role || 'student';
  const unsubscribe = subscribeSse(userId, res);

  try {
    const [unreadObj, inbox] = await Promise.all([
      getUnreadCount(userId),
      getUserNotifications(userId, { limit: 15 })
    ]);
    const unreadCount = Number(unreadObj?.unreadCount || 0);
    const pendingCalls = (inbox.notifications || []).filter(
      (n) => n.callRequired && (!n.callStatus || n.callStatus === 'PENDING' || n.callStatus === 'RINGING')
    );
    res.write(`event: connected\ndata: ${JSON.stringify({ unreadCount, pendingCalls, ts: Date.now() })}\n\n`);
  } catch {
    res.write(`event: connected\ndata: ${JSON.stringify({ unreadCount: 0, pendingCalls: [], ts: Date.now() })}\n\n`);
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(`: keepalive ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

router.patch('/:id/read', requireAuth, async (req, res) => {
  try {
    const updated = await markAsRead(req.params.id, req.user.id);
    res.json({ notification: updated });
  } catch (err) {
    handleRouteError(res, err, 'Failed to mark notification as read');
  }
});

router.post('/read-all', requireAuth, async (req, res) => {
  try {
    const result = await markAllAsRead(req.user.id);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to mark all notifications as read');
  }
});

router.patch('/:id/archive', requireAuth, async (req, res) => {
  try {
    const updated = await archiveNotification(req.params.id, req.user.id);
    res.json({ notification: updated });
  } catch (err) {
    handleRouteError(res, err, 'Failed to archive notification');
  }
});

router.post('/:id/call-response', requireAuth, async (req, res) => {
  try {
    const raw = String(req.body?.action || req.body?.responseStatus || '').toUpperCase();
    const map = {
      ACK: 'ACCEPTED',
      ACCEPTED: 'ACCEPTED',
      EXTEND_REQUEST: 'ACCEPTED',
      EXTENDED: 'ACCEPTED',
      SILENCE: 'DECLINED',
      DECLINE: 'DECLINED',
      DISMISS: 'DECLINED',
      DECLINED: 'DECLINED',
      ENDED: 'ENDED'
    };
    const updated = await recordCallResponse(req.params.id, req.user.id, map[raw] || raw);
    res.json({ notification: updated });
  } catch (err) {
    handleRouteError(res, err, 'Failed to record simulated call response');
  }
});

router.get('/preferences', requireAuth, async (req, res) => {
  try {
    const preferences = await getPreferences(req.user.id);
    res.json({ preferences });
  } catch (err) {
    handleRouteError(res, err, 'Failed to fetch notification preferences');
  }
});

router.put('/preferences', requireAuth, async (req, res) => {
  try {
    const preferences = await updatePreferences(req.user.id, req.body || {});
    res.json({ preferences });
  } catch (err) {
    handleRouteError(res, err, 'Failed to update notification preferences');
  }
});

router.get('/devices', requireAuth, async (req, res) => {
  try {
    const devices = await listUserDevices(req.user.id);
    res.json({ devices });
  } catch (err) {
    handleRouteError(res, err, 'Failed to list registered notification devices');
  }
});

router.post('/devices', requireAuth, async (req, res) => {
  try {
    const device = await registerDevice(req.user.id, req.body || {});
    res.status(201).json({ device });
  } catch (err) {
    handleRouteError(res, err, 'Failed to register notification device');
  }
});

router.delete('/devices/:id', requireAuth, async (req, res) => {
  try {
    const result = await revokeDevice(req.params.id, req.user.id);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to revoke notification device');
  }
});

// ============================================
// ADMIN / STAFF NOTIFICATION & ANNOUNCEMENT ROUTES
// ============================================

router.get('/admin/deliveries', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const summary = await getDeliveryMonitoringSummary({
      limit: Number(req.query.limit || 40)
    });
    res.json(summary);
  } catch (err) {
    handleRouteError(res, err, 'Failed to fetch delivery monitoring summary');
  }
});

router.get('/admin/health', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const summary = await getDeliveryMonitoringSummary();
    res.json({
      healthy: true,
      eventCounts: summary.eventCounts,
      channelStats: summary.channelStats,
      emailProvider: process.env.RESEND_API_KEY
        ? 'resend'
        : (process.env.EMAIL_USER ? 'gmail_smtp' : 'unconfigured'),
      fcmPushConfigured: Boolean(process.env.FIREBASE_WEB_VAPID_KEY || process.env.VITE_FIREBASE_VAPID_KEY)
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to get notification health status');
  }
});

router.post('/admin/retry/:id', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await retryDeadLetterEvent(req.params.id, req.user);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to retry notification event');
  }
});

router.post('/admin/process', async (req, res, next) => {
  const cronSecret = process.env.SCHEDULER_SECRET;
  const providedSecret = req.headers['x-scheduler-secret'];
  if (cronSecret && providedSecret && providedSecret === cronSecret) {
    return next();
  }
  return requireAuth(req, res, () => allowRoles(...STAFF_ROLES)(req, res, next));
}, async (req, res) => {
  try {
    const reminders = await scanResourceReminders();
    const delivery = await processPendingNotificationEvents({ limit: Number(req.body?.limit || 25) });
    res.json({ reminders, delivery });
  } catch (err) {
    handleRouteError(res, err, 'Failed to process pending notifications');
  }
});

router.get('/admin/announcements', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const announcements = await listAnnouncements(Number(req.query.limit || 50));
    res.json({ announcements });
  } catch (err) {
    handleRouteError(res, err, 'Failed to list announcements');
  }
});

router.post('/admin/announcements', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const announcement = await createAnnouncement(req.body || {}, req.user);
    res.status(201).json({ announcement });
  } catch (err) {
    handleRouteError(res, err, 'Failed to create announcement');
  }
});

router.post('/admin/announcements/:id/publish', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await publishAnnouncement(req.params.id, req.user);
    // Trigger immediate delivery pass for small batches
    processPendingNotificationEvents({ limit: 50 }).catch(() => {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to publish announcement');
  }
});

router.post('/admin/announcements/:id/cancel', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await cancelAnnouncement(req.params.id, req.user);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Failed to cancel announcement');
  }
});

router.post('/admin/demo-call', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const targetUserId = req.body?.userId || req.user.id;
    const nowIso = new Date().toISOString();
    const notifId = `demo_call_${crypto.randomUUID()}`;
    const doc = {
      id: notifId,
      userId: targetUserId,
      eventId: notifId,
      eventType: 'LIBRARY_OVERSTAY_DETECTED',
      category: 'LIBRARY',
      severity: 'critical',
      title: 'SIMULATED CALL: Library Session Overstay Alert',
      message: req.body?.message || 'Your Smart Library session has exceeded its end time. Please return to the exit kiosk or extend your session immediately.',
      actionUrl: '/library',
      actionLabel: 'Manage Library Session',
      relatedBookingId: req.body?.bookingId || null,
      relatedResourceId: null,
      readAt: null,
      archivedAt: null,
      callRequired: true,
      callStatus: 'PENDING',
      callRespondedAt: null,
      isSimulatedDemo: true,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    await getRepositoryCollection(NOTIFICATIONS_COL).doc(notifId).set(doc);
    emitSseToUser(targetUserId, 'notification', { notification: doc });
    emitSseToUser(targetUserId, 'simulated_call', { notification: doc });
    res.status(201).json({ notification: doc });
  } catch (err) {
    handleRouteError(res, err, 'Failed to trigger demo simulated call');
  }
});

module.exports = router;
