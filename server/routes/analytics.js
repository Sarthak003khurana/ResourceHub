// ============================================
// ANALYTICS ROUTES - Admin Dashboard Aggregates (Gemini-Powered + Verified)
// ============================================

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const { generateAiAnalytics } = require('../services/ai/analyticsAiService');

const router = express.Router();

const refreshTimestampsByUser = new Map();
function refreshLimiter(req, res, next) {
  if (req.query?.refresh !== 'true') return next();
  const userId = req.user?.id || req.ip || 'anon';
  const now = Date.now();
  const recent = (refreshTimestampsByUser.get(userId) || []).filter((ts) => now - ts < 60000);
  if (recent.length >= 6) {
    return res.status(429).json({ message: 'Too many AI analytics refresh requests. Please wait a minute.' });
  }
  recent.push(now);
  refreshTimestampsByUser.set(userId, recent);
  return next();
}

router.get('/overview', requireAuth, allowRoles('admin', 'lab_manager'), refreshLimiter, async (req, res, next) => {
  try {
    const forceRefresh = req.query?.refresh === 'true';
    const payload = await generateAiAnalytics({ forceRefresh });
    res.json(payload);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
