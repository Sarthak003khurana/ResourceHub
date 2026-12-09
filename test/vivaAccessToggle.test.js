const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_LIBRARY_CONFIG,
  resolveAndValidateInterval,
  getEffectiveBookingPolicy
} = require('../server/services/libraryService');

describe('PATCH API Client & Dual-Gate Viva Mode Permission', () => {
  it('exposes API.patch in client/src/services/api.js for AdminUsersPage viva-access toggles', () => {
    const apiSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'services', 'api.js'),
      'utf8'
    );
    const adminUsersSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'pages', 'admin', 'AdminUsersPage.jsx'),
      'utf8'
    );

    assert.match(apiSource, /patch\s*\(\s*endpoint\s*,\s*body\s*,\s*config\s*=\s*\{\}\s*\)\s*\{\s*return apiClient\.patch\(endpoint,\s*body,\s*config\);/s);
    assert.match(adminUsersSource, /API\.patch\(`\/api\/auth\/users\/\$\{encodeURIComponent\(user\.id\)\}\/viva-access`/);
  });

  it('requires BOTH global testingMode.enabled and user vivaModeAccess for student short bookings', () => {
    const authStudent = { id: 'stu-viva', role: 'student', vivaModeAccess: true };
    const unauthStudent = { id: 'stu-std', role: 'student', vivaModeAccess: false };

    const globalOffCfg = {
      ...DEFAULT_LIBRARY_CONFIG,
      testingMode: { ...DEFAULT_LIBRARY_CONFIG.testingMode, enabled: false }
    };
    const resGlobalOff = resolveAndValidateInterval(
      { isRapidTest: true, bookNow: true, durationMinutes: 2 },
      globalOffCfg,
      { user: authStudent }
    );
    assert.strictEqual(resGlobalOff.valid, false);
    assert.strictEqual(resGlobalOff.statusCode, 403);

    const globalOnCfg = {
      ...DEFAULT_LIBRARY_CONFIG,
      testingMode: { ...DEFAULT_LIBRARY_CONFIG.testingMode, enabled: true, allowedUserIds: [] }
    };

    const resUnauth = resolveAndValidateInterval(
      { isRapidTest: true, bookNow: true, durationMinutes: 2 },
      globalOnCfg,
      { user: unauthStudent }
    );
    assert.strictEqual(resUnauth.valid, false);
    assert.strictEqual(resUnauth.statusCode, 403);

    const resAuth = resolveAndValidateInterval(
      { isRapidTest: true, bookNow: true, durationMinutes: 2 },
      globalOnCfg,
      { user: authStudent }
    );
    assert.strictEqual(resAuth.valid, true);
    assert.strictEqual(resAuth.durationMinutes, 2);
  });

  it('evaluates getEffectiveBookingPolicy accurately for authorized vs unauthorized students', async () => {
    const { firestore } = require('../server/firebase');
    const origCollection = firestore.collection.bind(firestore);
    let mockEnabled = true;

    firestore.collection = (name) => {
      if (name === 'library_config') {
        return {
          doc: (id) => ({
            get: async () => ({
              exists: true,
              id,
              data: () => ({
                ...DEFAULT_LIBRARY_CONFIG,
                testingMode: { ...DEFAULT_LIBRARY_CONFIG.testingMode, enabled: mockEnabled }
              })
            })
          })
        };
      }
      return origCollection(name);
    };

    try {
      const authStudent = { id: 'stu-viva', role: 'student', vivaModeAccess: true };
      const unauthStudent = { id: 'stu-std', role: 'student', vivaModeAccess: false };

      const policyAuthOn = await getEffectiveBookingPolicy(authStudent);
      const policyUnauthOn = await getEffectiveBookingPolicy(unauthStudent);
      assert.strictEqual(policyAuthOn.vivaModeActive, true);
      assert.strictEqual(policyUnauthOn.vivaModeActive, false);

      mockEnabled = false;
      const policyAuthOff = await getEffectiveBookingPolicy(authStudent);
      assert.strictEqual(policyAuthOff.vivaModeActive, false);
    } finally {
      firestore.collection = origCollection;
    }
  });

  it('wires USER_PERMISSIONS_UPDATED SSE propagation across auth route, AuthContext, and NotificationContext', () => {
    const authRouteSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'routes', 'auth.js'),
      'utf8'
    );
    const authCtxSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'AuthContext.jsx'),
      'utf8'
    );
    const notifCtxSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'NotificationContext.jsx'),
      'utf8'
    );
    const authMiddlewareSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'middleware', 'auth.js'),
      'utf8'
    );

    assert.match(authRouteSource, /emitSseToUser\(userId,\s*'USER_PERMISSIONS_UPDATED'/);
    assert.match(authRouteSource, /recordMutation\(\{[\s\S]*?collectionName:\s*'users'/);
    assert.match(authMiddlewareSource, /vivaModeAccess:\s*Boolean\(authoritativeUser\.vivaModeAccess\)/);
    assert.match(authCtxSource, /refreshUser/);
    assert.match(notifCtxSource, /currentEvent === 'USER_PERMISSIONS_UPDATED'/);
  });
});
