// ============================================
// RBAC.JS - Role-Based Access Control
// Usage: router.post('/admin-only', requireAuth, allowRoles('admin','lab_manager'), handler)
// ============================================
function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Access denied for your role' });
    }
    next();
  };
}

module.exports = { allowRoles };
