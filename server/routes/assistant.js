// ============================================
// ASSISTANT.JS - Stage 2F ResourceHub AI REST Routes
// ============================================

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const { createRateLimiter } = require('../middleware/rateLimit');
const { getGeminiConfig } = require('../services/ai/geminiClient');
const { getAiAvailabilityStatus, getAdminAiHealth } = require('../services/ai/quotaManager');
const { runAssistantChat } = require('../services/ai/assistantOrchestrator');
const {
  createConversation,
  listUserConversations,
  getConversationWithMessages,
  renameConversation,
  deleteConversation
} = require('../services/ai/conversationService');
const { confirmProposal, cancelProposal } = require('../services/ai/actionConfirmationService');

const router = express.Router();

const chatLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Too many AI assistant requests. Please wait a moment.'
});

function handleError(res, err, fallback) {
  if (err && err.statusCode) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code || undefined,
      message: err.message
    });
  }
  console.error(fallback, err);
  return res.status(500).json({ success: false, message: fallback });
}

router.post('/chat', chatLimiter, requireAuth, async (req, res) => {
  try {
    const result = await runAssistantChat(req.user, {
      conversationId: req.body?.conversationId || null,
      message: req.body?.message,
      personalizationEnabled: req.body?.personalizationEnabled !== false
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to process assistant message');
  }
});

router.get('/conversations', requireAuth, async (req, res) => {
  try {
    const conversations = await listUserConversations(req.user.id, req.query.limit || 25);
    return res.json({ success: true, conversations });
  } catch (err) {
    return handleError(res, err, 'Failed to list conversations');
  }
});

router.post('/conversations', requireAuth, async (req, res) => {
  try {
    const conversation = await createConversation(req.user, { title: req.body?.title });
    return res.status(201).json({ success: true, conversation });
  } catch (err) {
    return handleError(res, err, 'Failed to create conversation');
  }
});

router.get('/conversations/:id', requireAuth, async (req, res) => {
  try {
    const data = await getConversationWithMessages(req.params.id, req.user.id, req.query.limit || 50);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, 'Failed to load conversation');
  }
});

router.patch('/conversations/:id', requireAuth, async (req, res) => {
  try {
    const conversation = await renameConversation(req.params.id, req.user.id, req.body?.title);
    return res.json({ success: true, conversation });
  } catch (err) {
    return handleError(res, err, 'Failed to rename conversation');
  }
});

router.delete('/conversations/:id', requireAuth, async (req, res) => {
  try {
    const result = await deleteConversation(req.params.id, req.user.id);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to delete conversation');
  }
});

router.post('/actions/:id/confirm', requireAuth, async (req, res) => {
  try {
    const proposal = await confirmProposal(req.params.id, req.user);
    return res.json({ success: true, proposal });
  } catch (err) {
    return handleError(res, err, 'Failed to confirm action proposal');
  }
});

router.post('/actions/:id/cancel', requireAuth, async (req, res) => {
  try {
    const proposal = await cancelProposal(req.params.id, req.user);
    return res.json({ success: true, proposal });
  } catch (err) {
    return handleError(res, err, 'Failed to cancel action proposal');
  }
});

router.get('/status', requireAuth, async (req, res) => {
  const cfg = getGeminiConfig();
  const avail = getAiAvailabilityStatus(cfg);
  return res.json({
    success: true,
    provider: cfg.provider,
    available: avail.available,
    status: avail.status,
    statusLabel: avail.label,
    primaryModel: cfg.primaryModel,
    fallbackModel: cfg.fallbackModel
  });
});

router.get('/suggestions', requireAuth, async (req, res) => {
  return res.json({
    success: true,
    suggestions: [
      'Find beginner-friendly Python or Data Structures books',
      'Recommend books based on my borrowing history',
      'How many library seats are available right now?',
      'Which time is historically less crowded to visit?',
      'Check my borrowed books, due dates, and fines',
      'Reserve a 2-hour library slot tomorrow at 10:00 AM',
      'Mujhe DBMS ki available books dikhao'
    ]
  });
});

router.get('/admin/health', requireAuth, allowRoles('admin', 'lab_manager'), async (req, res) => {
  try {
    const cfg = getGeminiConfig();
    return res.json({ success: true, ...getAdminAiHealth(cfg) });
  } catch (err) {
    return handleError(res, err, 'Failed to load AI health status');
  }
});

module.exports = router;
