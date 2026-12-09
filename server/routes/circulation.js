// ============================================
// CIRCULATION.JS - Stage 2G Staff-Assisted Book Circulation Routes
// ============================================

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { allowRoles } = require('../middleware/rbac');
const {
  lookupPatron,
  lookupBookByCode,
  registerCopyBarcode,
  issueBook,
  returnBook,
  listRecentCirculation
} = require('../services/circulationService');

const router = express.Router();
const STAFF_ROLES = ['admin', 'lab_manager'];

function handleError(res, err, fallback) {
  if (err && err.statusCode) {
    return res.status(err.statusCode).json({ success: false, code: err.code || undefined, message: err.message });
  }
  console.error(fallback, err);
  return res.status(500).json({ success: false, message: fallback });
}

router.get('/patron', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await lookupPatron(req.query.q);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to lookup patron');
  }
});

router.get('/lookup', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await lookupBookByCode(req.query.code);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to lookup book barcode or ISBN');
  }
});

router.post('/copies', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const copy = await registerCopyBarcode(req.body || {}, req.user);
    return res.status(201).json({ success: true, copy });
  } catch (err) {
    return handleError(res, err, 'Failed to register copy barcode');
  }
});

router.post('/issue', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await issueBook(req.body || {}, req.user);
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to issue book');
  }
});

router.post('/return', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const result = await returnBook(req.body || {}, req.user);
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, 'Failed to return book');
  }
});

router.get('/recent', requireAuth, allowRoles(...STAFF_ROLES), async (req, res) => {
  try {
    const records = await listRecentCirculation(req.query.limit || 25);
    return res.json({ success: true, records });
  } catch (err) {
    return handleError(res, err, 'Failed to load recent circulation records');
  }
});

module.exports = router;
