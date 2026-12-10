// ============================================
// LIBRARY.JS - Stage 2A Smart Library REST Routes
// Capacity-based library booking, availability, and admin control.
// ============================================

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const { createRateLimiter } = require('../middleware/rateLimit');
const eventHub = require('../utils/eventEmitter');
const {
  getLibraryConfig,
  getEffectiveBookingPolicy,
  updateLibraryConfig,
  getIntervalAvailability,
  createLibraryBooking,
  cancelLibraryBooking,
  getUserBookings,
  getBookingById,
  getAdminBookings,
  getAdminOverview
} = require('../services/libraryService');
const {
  getOrRefreshDigitalPass,
  checkInBooking,
  checkOutBooking,
  getOccupancySummary,
  cleanupExpiredReservedBookings,
  getStudentAttendance,
  getAdminAttendance,
  getAdminAccessLogs
} = require('../services/libraryAccessService');
const {
  registerRfidCard,
  revokeRfidCard,
  listRfidCards,
  isRfidSimulatorAllowed
} = require('../services/rfidService');
const {
  getSessionDetails,
  extendLibraryBooking,
  createWalkInBooking,
  reconcileCapacity
} = require('../services/librarySessionService');
const {
  joinWaitlist,
  getStudentWaitlist,
  getAdminWaitlist,
  acceptWaitlistOffer,
  releaseWaitlistHold,
  WAITLIST_STATUSES
} = require('../services/libraryWaitlistService');
const {
  getSchedulerStatus,
  runDueJobs,
  rescheduleScheduler
} = require('../services/librarySchedulerService');
const { rescheduleDeliveryWorker } = require('../services/notificationDeliveryService');
const {
  getLiveOccupancySnapshot,
  getAvailabilityTimeline,
  getRealtimeBackfill
} = require('../services/libraryRealtimeService');
const {
  captureOccupancySnapshot,
  getAnalyticsOverview,
  getRecommendedQuietTimes
} = require('../services/libraryAnalyticsService');
const {
  evaluateOperationalAlerts,
  listOperationalAlerts,
  resolveOperationalAlert,
  generateCsvReport
} = require('../services/libraryAlertService');
const { getRepositoryCollection } = require('../services/unifiedRepository');
const { isQuotaExhaustedError } = require('../utils/firestoreQuota');

const router = express.Router();

const scannerLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many gate scan requests. Please wait a moment.'
});

function handleError(res, err, fallbackMessage) {
  if (err && err.statusCode) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code || undefined,
      message: err.message
    });
  }
  if (err && (err.unavailable || isQuotaExhaustedError(err))) {
    return res.status(503).json({
      success: false,
      code: 'DATABASE_UNAVAILABLE',
      message: 'Library service is temporarily unavailable due to database quota or connectivity. Please try again shortly.'
    });
  }
  console.error(fallbackMessage, err);
  return res.status(500).json({
    success: false,
    message: fallbackMessage
  });
}

// ============================================
// PUBLIC AUTHENTICATED ENDPOINTS (ALL ROLES)
// ============================================

// GET /api/library/config
router.get('/config', requireAuth, async (req, res) => {
  try {
    const config = await getLibraryConfig(req.query.libraryId);
    const effectivePolicy = await getEffectiveBookingPolicy(req.user, req.query.libraryId);
    return res.json({
      success: true,
      config: {
        ...config,
        effectiveVivaMode: Boolean(effectivePolicy.vivaModeActive),
        effectivePolicy
      }
    });
  } catch (err) {
    return handleError(res, err, 'Failed to load library configuration');
  }
});

// GET /api/library/availability
router.get('/availability', requireAuth, async (req, res) => {
  try {
    const availability = await getIntervalAvailability({
      libraryId: req.query.libraryId,
      date: req.query.date,
      startTime: req.query.startTime,
      endTime: req.query.endTime,
      durationMinutes: req.query.durationMinutes,
      isRapidTest: req.query.isRapidTest === 'true',
      bookNow: req.query.bookNow === 'true'
    }, { user: req.user });
    return res.json({ success: true, ...availability });
  } catch (err) {
    return handleError(res, err, 'Failed to check library availability');
  }
});

// POST /api/library/bookings
router.post('/bookings', requireAuth, async (req, res) => {
  try {
    const idempotencyKey =
      req.headers['x-idempotency-key'] ||
      req.body.idempotencyKey ||
      null;

    const { booking, idempotent } = await createLibraryBooking(
      { ...req.body, idempotencyKey },
      req.user
    );

    if (!idempotent) {
      eventHub.emit('audit:log', {
        action: 'LIBRARY_BOOKING_CREATED',
        userId: req.user.id,
        details: { bookingId: booking.id, date: booking.date, durationMinutes: booking.durationMinutes }
      });
    }

    return res.status(idempotent ? 200 : 201).json({
      success: true,
      idempotent,
      message: idempotent ? 'Existing reservation returned' : 'Library reservation confirmed',
      booking
    });
  } catch (err) {
    return handleError(res, err, 'Failed to create library reservation');
  }
});

// GET /api/library/bookings/me
router.get('/bookings/me', requireAuth, async (req, res) => {
  try {
    const data = await getUserBookings(req.user.id, req.query);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load your library bookings');
  }
});

// GET /api/library/bookings/:id
router.get('/bookings/:id', requireAuth, async (req, res) => {
  try {
    const booking = await getBookingById(req.params.id, req.user);
    return res.json({ success: true, booking });
  } catch (err) {
    return handleError(res, err, 'Failed to load library booking');
  }
});

// POST /api/library/bookings/:id/cancel
router.post('/bookings/:id/cancel', requireAuth, async (req, res) => {
  try {
    const { booking, idempotent } = await cancelLibraryBooking(
      req.params.id,
      req.user,
      req.body?.reason || ''
    );

    if (!idempotent) {
      eventHub.emit('audit:log', {
        action: 'LIBRARY_BOOKING_CANCELLED',
        userId: req.user.id,
        details: { bookingId: booking.id, reason: booking.cancellationReason }
      });
    }

    return res.json({
      success: true,
      idempotent,
      message: idempotent ? 'Booking was already cancelled' : 'Library reservation cancelled',
      booking
    });
  } catch (err) {
    return handleError(res, err, 'Failed to cancel library reservation');
  }
});

// ============================================
// ADMIN & LAB MANAGER ENDPOINTS
// ============================================

// GET /api/library/admin/bookings
router.get('/admin/bookings', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const data = await getAdminBookings(req.query);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load library reservations');
  }
});

// PUT /api/library/admin/config (Admin only)
router.put('/admin/config', requireAuth, allowRoles('admin'), async (req, res) => {
  try {
    const config = await updateLibraryConfig(req.body || {}, req.user);
    if (req.body?.testingMode !== undefined) {
      const intervalMs = config.testingMode?.enabled
        ? Math.max(3000, Number(config.testingMode.schedulerIntervalMs || 5000))
        : 15000;
      rescheduleScheduler(intervalMs);
      rescheduleDeliveryWorker(intervalMs);
    }
    eventHub.emit('audit:log', {
      action: 'LIBRARY_CONFIG_UPDATED',
      userId: req.user.id,
      details: { totalCapacity: config.totalCapacity, isOpen: config.isOpen }
    });
    return res.json({
      success: true,
      message: 'Library configuration updated',
      config
    });
  } catch (err) {
    return handleError(res, err, 'Failed to update library configuration');
  }
});

// GET /api/library/admin/overview
router.get('/admin/overview', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAdminOverview(req.query.libraryId);
    const occupancy = await getOccupancySummary(req.query.libraryId);
    overview.stats.physicallyOccupiedCapacity = occupancy.currentInsideCount;
    overview.stats.physicalOccupancyTracked = true;
    overview.occupancy = occupancy;
    return res.json({ success: true, ...overview });
  } catch (err) {
    return handleError(res, err, 'Failed to load library overview');
  }
});

// ============================================
// STAGE 2B: DIGITAL PASS, GATE ACCESS, OCCUPANCY, ATTENDANCE & RFID
// ============================================

// GET /api/library/bookings/:id/pass
router.get('/bookings/:id/pass', requireAuth, async (req, res) => {
  try {
    const pass = await getOrRefreshDigitalPass(req.params.id, req.user, { forceRefresh: false });
    return res.json({ success: true, pass });
  } catch (err) {
    return handleError(res, err, 'Failed to generate digital access pass');
  }
});

// POST /api/library/bookings/:id/pass/refresh
router.post('/bookings/:id/pass/refresh', requireAuth, async (req, res) => {
  try {
    const pass = await getOrRefreshDigitalPass(req.params.id, req.user, { forceRefresh: true });
    return res.json({ success: true, pass });
  } catch (err) {
    return handleError(res, err, 'Failed to refresh digital access pass');
  }
});

// POST /api/library/access/check-in (Staff / Scanner Operator only)
router.post('/access/check-in', scannerLimiter, requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await checkInBooking(req.body || {}, req.user);
    return res.json({
      success: true,
      message: `Entry verified for ${result.booking.userName}`,
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Entrance verification failed');
  }
});

// POST /api/library/access/check-out (Staff / Scanner Operator only)
router.post('/access/check-out', scannerLimiter, requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await checkOutBooking(req.body || {}, req.user);
    return res.json({
      success: true,
      message: `Exit verified for ${result.booking.userName}`,
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Exit verification failed');
  }
});

// GET /api/library/occupancy
router.get('/occupancy', requireAuth, async (req, res) => {
  try {
    const summary = await getOccupancySummary(req.query.libraryId);
    const isStaff = req.user.role === 'admin' || req.user.role === 'lab_manager';
    if (!isStaff) {
      delete summary.checkedInVisits;
    }
    return res.json({
      success: true,
      rfidSimulatorAllowed: isStaff ? isRfidSimulatorAllowed() : false,
      ...summary
    });
  } catch (err) {
    return handleError(res, err, 'Failed to load library occupancy');
  }
});

// GET /api/library/attendance/me
router.get('/attendance/me', requireAuth, async (req, res) => {
  try {
    const data = await getStudentAttendance(req.user.id, req.query);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load your attendance history');
  }
});

// GET /api/library/admin/attendance
router.get('/admin/attendance', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const data = await getAdminAttendance(req.query);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load library attendance records');
  }
});

// GET /api/library/admin/access-logs
router.get('/admin/access-logs', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const data = await getAdminAccessLogs(req.query);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load gate access logs');
  }
});

// POST /api/library/admin/rfid/register
router.post('/admin/rfid/register', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const card = await registerRfidCard(req.body || {}, req.user);
    return res.status(201).json({
      success: true,
      message: `RFID card (${card.cardLast4}) linked to ${card.userName}`,
      card
    });
  } catch (err) {
    return handleError(res, err, 'Failed to register RFID card');
  }
});

// POST /api/library/admin/rfid/revoke
router.post('/admin/rfid/revoke', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const card = await revokeRfidCard(req.body?.cardId || req.body?.cardUid, req.user);
    return res.json({
      success: true,
      message: `RFID card (${card.cardLast4}) revoked`,
      card
    });
  } catch (err) {
    return handleError(res, err, 'Failed to revoke RFID card');
  }
});

// GET /api/library/admin/rfid/cards
router.get('/admin/rfid/cards', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const cards = await listRfidCards();
    return res.json({ success: true, cards, simulatorAllowed: isRfidSimulatorAllowed() });
  } catch (err) {
    return handleError(res, err, 'Failed to list RFID cards');
  }
});

// POST /api/library/admin/manual-checkout
router.post('/admin/manual-checkout', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const { bookingId, reason } = req.body || {};
    if (!bookingId) {
      return res.status(400).json({ success: false, message: 'bookingId is required' });
    }
    const result = await checkOutBooking(
      { method: 'MANUAL', bookingId, reason: reason || 'Authorized manual departure recorded' },
      req.user
    );
    return res.json({
      success: true,
      message: `Manual checkout recorded for ${result.booking.userName}`,
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Failed to process manual checkout');
  }
});

// POST /api/library/admin/cleanup-expired
router.post('/admin/cleanup-expired', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await cleanupExpiredReservedBookings(req.body?.libraryId);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to clean up expired reservations');
  }
});

// ============================================
// STAGE 2C: SESSION COUNTDOWN, EXTENSIONS, WAITLIST, WALK-IN & SCHEDULER
// ============================================

// GET /api/library/bookings/:id/session
router.get('/bookings/:id/session', requireAuth, async (req, res) => {
  try {
    const session = await getSessionDetails(req.params.id, req.user);
    return res.json({ success: true, ...session });
  } catch (err) {
    return handleError(res, err, 'Failed to load session details');
  }
});

// POST /api/library/bookings/:id/extend
router.post('/bookings/:id/extend', requireAuth, async (req, res) => {
  try {
    const idempotencyKey =
      req.headers['x-idempotency-key'] ||
      req.body?.idempotencyKey ||
      null;
    const extensionMinutes = req.body?.extensionMinutes ? Number(req.body.extensionMinutes) : null;
    const result = await extendLibraryBooking(req.params.id, req.user, { idempotencyKey, extensionMinutes });
    return res.json({
      success: true,
      message: result.idempotent ? 'Extension already applied' : 'Session extended successfully',
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Failed to extend library session');
  }
});

// GET /api/library/waitlist/me
router.get('/waitlist/me', requireAuth, async (req, res) => {
  try {
    const waitlist = await getStudentWaitlist(req.user.id);
    return res.json({ success: true, waitlist });
  } catch (err) {
    return handleError(res, err, 'Failed to load your waitlist entries');
  }
});

// POST /api/library/waitlist
router.post('/waitlist', requireAuth, async (req, res) => {
  try {
    const entry = await joinWaitlist(req.body || {}, req.user);
    return res.status(201).json({
      success: true,
      message: 'Added to library waitlist',
      entry
    });
  } catch (err) {
    return handleError(res, err, 'Failed to join library waitlist');
  }
});

// DELETE /api/library/waitlist/:id
router.delete('/waitlist/:id', requireAuth, async (req, res) => {
  try {
    const entry = await releaseWaitlistHold(req.params.id, req.user, WAITLIST_STATUSES.CANCELLED);
    return res.json({ success: true, message: 'Waitlist entry cancelled', entry });
  } catch (err) {
    return handleError(res, err, 'Failed to cancel waitlist entry');
  }
});

// POST /api/library/waitlist/:id/accept
router.post('/waitlist/:id/accept', requireAuth, async (req, res) => {
  try {
    const result = await acceptWaitlistOffer(req.params.id, req.user);
    return res.json({
      success: true,
      message: result.idempotent ? 'Offer already accepted' : 'Waitlist offer accepted and reservation confirmed!',
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Failed to accept waitlist offer');
  }
});

// POST /api/library/waitlist/:id/decline
router.post('/waitlist/:id/decline', requireAuth, async (req, res) => {
  try {
    const entry = await releaseWaitlistHold(req.params.id, req.user, WAITLIST_STATUSES.CANCELLED);
    return res.json({ success: true, message: 'Waitlist offer declined', entry });
  } catch (err) {
    return handleError(res, err, 'Failed to decline waitlist offer');
  }
});

// POST /api/library/admin/walk-in
router.post('/admin/walk-in', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await createWalkInBooking(req.body || {}, req.user);
    return res.status(201).json({
      success: true,
      message: `Walk-in session registered for ${result.booking.userName}`,
      ...result
    });
  } catch (err) {
    return handleError(res, err, 'Failed to register walk-in visitor');
  }
});

// GET /api/library/admin/sessions
router.get('/admin/sessions', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const snap = await getRepositoryCollection('library_bookings').get();
    const nowMs = Date.now();
    const sessions = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => b.status === 'CHECKED_IN' || b.status === 'OVERSTAY')
      .map((b) => ({
        ...b,
        remainingSeconds: Math.max(0, Math.floor((b.endMs - nowMs) / 1000)),
        endingSoon: b.endMs - nowMs <= 15 * 60000 && b.endMs > nowMs,
        isExpired: nowMs >= b.endMs
      }))
      .sort((a, b) => a.endMs - b.endMs);
    return res.json({ success: true, serverNow: new Date(nowMs).toISOString(), sessions });
  } catch (err) {
    return handleError(res, err, 'Failed to load active sessions');
  }
});

// GET /api/library/admin/overstays
router.get('/admin/overstays', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const snap = await getRepositoryCollection('library_bookings').get();
    const nowMs = Date.now();
    const overstays = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => b.status === 'OVERSTAY' || (b.status === 'CHECKED_IN' && nowMs >= b.endMs))
      .map((b) => ({
        ...b,
        overstayMinutes: Math.max(0, Math.floor((nowMs - b.endMs) / 60000))
      }))
      .sort((a, b) => b.overstayMinutes - a.overstayMinutes);
    return res.json({ success: true, overstays });
  } catch (err) {
    return handleError(res, err, 'Failed to load overstay records');
  }
});

// GET /api/library/admin/no-shows
router.get('/admin/no-shows', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const snap = await getRepositoryCollection('library_bookings').where('status', '==', 'NO_SHOW').get();
    const noShows = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => new Date(b.noShowMarkedAt || b.updatedAt).getTime() - new Date(a.noShowMarkedAt || a.updatedAt).getTime());
    return res.json({ success: true, noShows });
  } catch (err) {
    return handleError(res, err, 'Failed to load no-show records');
  }
});

// GET /api/library/admin/waitlist
router.get('/admin/waitlist', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const waitlist = await getAdminWaitlist(req.query);
    return res.json({ success: true, waitlist });
  } catch (err) {
    return handleError(res, err, 'Failed to load library waitlist');
  }
});

// GET /api/library/admin/scheduler
router.get('/admin/scheduler', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const status = await getSchedulerStatus();
    return res.json({ success: true, ...status });
  } catch (err) {
    return handleError(res, err, 'Failed to load scheduler status');
  }
});

// POST /api/library/admin/scheduler/run
router.post('/admin/scheduler/run', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await runDueJobs();
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to run due lifecycle jobs');
  }
});

// POST /api/library/admin/reconcile
router.post('/admin/reconcile', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await reconcileCapacity(req.body?.libraryId, req.user, {
      reason: req.body?.reason || '',
      applyFix: Boolean(req.body?.applyFix)
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to reconcile capacity');
  }
});

// ============================================
// STAGE 2E: LIVE OCCUPANCY, ANALYTICS, ALERTS & EXPORTS
// ============================================

// GET /api/library/live (student-safe aggregate live occupancy)
router.get('/live', requireAuth, async (req, res) => {
  try {
    const snapshot = await getLiveOccupancySnapshot(req.query.libraryId || undefined, {
      forceRefresh: req.query.refresh === 'true'
    });
    return res.json({ success: true, ...snapshot });
  } catch (err) {
    return handleError(res, err, 'Failed to load live library occupancy');
  }
});

// GET /api/library/availability/timeline
router.get('/availability/timeline', requireAuth, async (req, res) => {
  try {
    const data = await getAvailabilityTimeline(req.query.date || null, req.query.libraryId || undefined);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load availability timeline');
  }
});

// GET /api/library/recommended-times
router.get('/recommended-times', requireAuth, async (req, res) => {
  try {
    const data = await getRecommendedQuietTimes({
      days: req.query.days ? Number(req.query.days) : 14,
      libraryId: req.query.libraryId || undefined
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load recommended quiet times');
  }
});

// GET /api/library/realtime/backfill
router.get('/realtime/backfill', requireAuth, async (req, res) => {
  try {
    const events = await getRealtimeBackfill(req.query.sinceMs || 0, req.user.role);
    return res.json({ success: true, events });
  } catch (err) {
    return handleError(res, err, 'Failed to load realtime event backfill');
  }
});

// Staff Analytics Endpoints
function analyticsQueryParams(req) {
  return {
    range: req.query.range || '7d',
    startDate: req.query.startDate || null,
    endDate: req.query.endDate || null,
    libraryId: req.query.libraryId || undefined,
    forceRefresh: req.query.refresh === 'true'
  };
}

router.get('/analytics/overview', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, ...overview });
  } catch (err) {
    return handleError(res, err, 'Failed to load library analytics overview');
  }
});

router.get('/analytics/occupancy', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, occupancy: overview.occupancy, efficiency: overview.efficiency });
  } catch (err) {
    return handleError(res, err, 'Failed to load occupancy analytics');
  }
});

router.get('/analytics/visitors', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, visitors: overview.visitors });
  } catch (err) {
    return handleError(res, err, 'Failed to load visitor analytics');
  }
});

router.get('/analytics/heatmap', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, heatmap: overview.heatmap });
  } catch (err) {
    return handleError(res, err, 'Failed to load occupancy heatmap');
  }
});

router.get('/analytics/peak-hours', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({
      success: true,
      range: overview.range,
      peakHours: overview.occupancy.peakHours,
      busiestHours: overview.occupancy.busiestHours,
      leastCrowdedHours: overview.occupancy.leastCrowdedHours
    });
  } catch (err) {
    return handleError(res, err, 'Failed to load peak-hour analytics');
  }
});

router.get('/analytics/bookings', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, bookings: overview.bookings, efficiency: overview.efficiency });
  } catch (err) {
    return handleError(res, err, 'Failed to load booking analytics');
  }
});

router.get('/analytics/overstays', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, overstays: overview.overstays });
  } catch (err) {
    return handleError(res, err, 'Failed to load overstay analytics');
  }
});

router.get('/analytics/waitlist', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const overview = await getAnalyticsOverview(analyticsQueryParams(req));
    return res.json({ success: true, range: overview.range, waitlist: overview.waitlist });
  } catch (err) {
    return handleError(res, err, 'Failed to load waitlist analytics');
  }
});

router.post('/admin/snapshots/capture', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await captureOccupancySnapshot(req.body?.libraryId || undefined);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to capture occupancy snapshot');
  }
});

router.get('/admin/alerts', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const alerts = await listOperationalAlerts({
      status: req.query.status || null,
      limit: req.query.limit || 50
    });
    return res.json({ success: true, alerts });
  } catch (err) {
    return handleError(res, err, 'Failed to load operational alerts');
  }
});

router.post('/admin/alerts/evaluate', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const result = await evaluateOperationalAlerts(req.body?.libraryId || undefined);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to evaluate operational alerts');
  }
});

router.post('/admin/alerts/:id/resolve', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const alert = await resolveOperationalAlert(req.params.id, req.user, req.body?.note || '');
    return res.json({ success: true, alert });
  } catch (err) {
    return handleError(res, err, 'Failed to resolve operational alert');
  }
});

router.get('/admin/reports/export', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const { filename, csv } = await generateCsvReport({
      type: req.query.type || 'occupancy',
      range: req.query.range || '7d',
      startDate: req.query.startDate || null,
      endDate: req.query.endDate || null,
      libraryId: req.query.libraryId || undefined
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(csv);
  } catch (err) {
    return handleError(res, err, 'Failed to export CSV report');
  }
});

module.exports = router;
