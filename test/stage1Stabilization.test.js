// ============================================
// TEST: STAGE 1 STABILIZATION REGRESSION SUITE
// Exercises actual Express routers, middleware, CSV/date helpers,
// token-versioning, deleted/disabled user checks, and rate limiting.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const {
  requireAuth,
  getAuthoritativeUser,
  JWT_SECRET
} = require('../server/middleware/auth');
const { createRateLimiter } = require('../server/middleware/rateLimit');
const {
  escapeCsvField,
  parseCsvText,
  groupImportRows
} = require('../server/utils/csvHelper');
const {
  formatKolkataDate,
  parseReservationRange,
  rangesOverlap
} = require('../server/utils/dateHelper');

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function stopTestServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('Stage 1 Regression: Auth Middleware, Token Versioning & Rate Limiting', () => {
  const mockUsers = new Map();

  beforeEach(() => {
    mockUsers.clear();
    getAuthoritativeUser.resolver = async (id) => mockUsers.get(id) || null;
  });

  afterEach(() => {
    getAuthoritativeUser.resolver = null;
    mockUsers.clear();
  });

  it('should reject deleted users with HTTP 401 even with a valid JWT', async () => {
    const token = jwt.sign(
      { id: 'deleted-user-1', role: 'student', tokenVersion: 0 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const app = express();
    app.get('/protected', requireAuth, (req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await startTestServer(app);

    try {
      const resp = await fetch(`${baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.strictEqual(resp.status, 401);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should reject disabled users with HTTP 403', async () => {
    mockUsers.set('disabled-1', {
      id: 'disabled-1',
      role: 'student',
      disabled: true,
      tokenVersion: 0
    });
    const token = jwt.sign(
      { id: 'disabled-1', role: 'student', tokenVersion: 0 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const app = express();
    app.get('/protected', requireAuth, (req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await startTestServer(app);

    try {
      const resp = await fetch(`${baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.strictEqual(resp.status, 403);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should reject revoked tokens when tokenVersion increments', async () => {
    mockUsers.set('user-tv-1', {
      id: 'user-tv-1',
      role: 'student',
      mustChangePassword: false,
      tokenVersion: 2
    });
    const staleToken = jwt.sign(
      { id: 'user-tv-1', role: 'student', tokenVersion: 1 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const app = express();
    app.get('/protected', requireAuth, (req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await startTestServer(app);

    try {
      const resp = await fetch(`${baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${staleToken}` }
      });
      assert.strictEqual(resp.status, 401);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should enforce rate limiting with HTTP 429 after max requests', async () => {
    const prev = process.env.DISABLE_RATE_LIMIT;
    delete process.env.DISABLE_RATE_LIMIT;

    const app = express();
    app.get('/limited', createRateLimiter({ windowMs: 60000, max: 2 }), (req, res) => {
      res.json({ ok: true });
    });
    const { server, baseUrl } = await startTestServer(app);

    try {
      const r1 = await fetch(`${baseUrl}/limited`);
      const r2 = await fetch(`${baseUrl}/limited`);
      const r3 = await fetch(`${baseUrl}/limited`);
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r3.status, 429);
    } finally {
      if (prev !== undefined) process.env.DISABLE_RATE_LIMIT = prev;
      await stopTestServer(server);
    }
  });
});

describe('Stage 1 Regression: Live Change-Password Route & MongoDemo RBAC', () => {
  const { firestore } = require('../server/firebase');
  const origCollection = firestore.collection;
  const fakeUsers = new Map();

  beforeEach(() => {
    fakeUsers.clear();
    getAuthoritativeUser.resolver = async (id) => fakeUsers.get(id) || null;
    firestore.collection = (name) => {
      if (name === 'users') {
        return {
          doc: (id) => ({
            get: async () => {
              const data = fakeUsers.get(id);
              return {
                exists: Boolean(data),
                id,
                data: () => data
              };
            },
            set: async (data) => {
              fakeUsers.set(id, { id, ...data });
            },
            update: async (patch) => {
              const existing = fakeUsers.get(id) || {};
              fakeUsers.set(id, { ...existing, ...patch });
            }
          })
        };
      }
      return origCollection.call(firestore, name);
    };
  });

  afterEach(() => {
    firestore.collection = origCollection;
    getAuthoritativeUser.resolver = null;
    fakeUsers.clear();
  });

  it('should execute POST /api/auth/change-password end-to-end and revoke old token', async () => {
    const tempPass = 'TempPass123!';
    const userId = 'temp-user-e2e-1';
    fakeUsers.set(userId, {
      id: userId,
      name: 'Temp Student',
      email: 'temp@uni.edu',
      role: 'student',
      password: bcrypt.hashSync(tempPass, 10),
      mustChangePassword: true,
      tokenVersion: 0
    });

    const oldToken = jwt.sign(
      { id: userId, role: 'student', mustChangePassword: true, tokenVersion: 0 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const authRouter = require('../server/routes/auth');
    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.get('/api/protected-check', requireAuth, (req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await startTestServer(app);

    try {
      // 1. Wrong current password -> 401
      const badResp = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${oldToken}`
        },
        body: JSON.stringify({ currentPassword: 'WrongPassword', newPassword: 'NewStrongPassword1!' })
      });
      assert.strictEqual(badResp.status, 401);

      // 2. Valid password change -> 200 + cleared flag + fresh token
      const goodResp = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${oldToken}`
        },
        body: JSON.stringify({ currentPassword: tempPass, newPassword: 'NewStrongPassword1!' })
      });
      assert.strictEqual(goodResp.status, 200);
      const body = await goodResp.json();
      assert.strictEqual(body.mustChangePassword, false);
      assert.ok(body.token);
      assert.strictEqual(fakeUsers.get(userId).mustChangePassword, false);
      assert.strictEqual(bcrypt.compareSync('NewStrongPassword1!', fakeUsers.get(userId).password), true);

      // 3. Old token is revoked (401), new token succeeds (200)
      const oldCheck = await fetch(`${baseUrl}/api/protected-check`, {
        headers: { Authorization: `Bearer ${oldToken}` }
      });
      assert.strictEqual(oldCheck.status, 401);

      const newCheck = await fetch(`${baseUrl}/api/protected-check`, {
        headers: { Authorization: `Bearer ${body.token}` }
      });
      assert.strictEqual(newCheck.status, 200);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should block unauthenticated and non-admin access to /api/mongo-demo/*', async () => {
    const mongoDemoRouter = require('../server/routes/mongoDemo');
    const app = express();
    app.use(express.json());
    app.use('/api/mongo-demo', mongoDemoRouter);
    const { server, baseUrl } = await startTestServer(app);

    fakeUsers.set('student-1', { id: 'student-1', role: 'student', tokenVersion: 0 });
    const studentToken = jwt.sign(
      { id: 'student-1', role: 'student', tokenVersion: 0 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    try {
      const unauth = await fetch(`${baseUrl}/api/mongo-demo/items`);
      assert.strictEqual(unauth.status, 401);

      const studentSeed = await fetch(`${baseUrl}/api/mongo-demo/seed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` }
      });
      assert.strictEqual(studentSeed.status, 403);
    } finally {
      await stopTestServer(server);
    }
  });
});

describe('Stage 1 Regression: CSV Export Escaping, Quoted CSV Import & Grouping', () => {
  it('should neutralize CSV formula injection and quote commas/quotes', () => {
    assert.strictEqual(escapeCsvField('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
    assert.strictEqual(escapeCsvField('+1+1'), "'+1+1");
    assert.strictEqual(escapeCsvField('Clean Code, 2nd Ed'), '"Clean Code, 2nd Ed"');
  });

  it('should parse quoted CSV rows with embedded commas and escaped quotes', () => {
    const csv = [
      'title,type,category,quantity,isbn',
      '"Clean Code, 2nd Ed",book,Software,3,9780132350884',
      '"Oscilloscope ""Pro""",equipment,Electronics,1,'
    ].join('\r\n');

    const rows = parseCsvText(csv);
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].title, 'Clean Code, 2nd Ed');
    assert.strictEqual(rows[0].quantity, '3');
    assert.strictEqual(rows[1].title, 'Oscilloscope "Pro"');
    assert.strictEqual(rows[1].type, 'equipment');
  });

  it('should group duplicate ISBNs, sum quantities, and report invalid rows', () => {
    const { grouped, errors } = groupImportRows([
      { title: 'Clean Code', type: 'book', isbn: '978-0132350884', quantity: 2 },
      { title: 'Clean Code Copy', type: 'book', isbn: '978-0132350884', quantity: 3 },
      { title: '', type: 'book' },
      { title: 'Invalid Type', type: 'spaceship' }
    ]);

    assert.strictEqual(grouped.size, 1);
    assert.strictEqual(Array.from(grouped.values())[0].quantity, 5);
    assert.strictEqual(errors.length, 2);
  });
});

describe('Stage 1 Regression: Asia/Kolkata Date Parsing & Overlap Detection', () => {
  it('should accept same-day Asia/Kolkata date-only booking and reject past dates', () => {
    const todayKolkata = formatKolkataDate(new Date());
    const valid = parseReservationRange(todayKolkata, todayKolkata);
    assert.strictEqual(valid.valid, true);
    assert.ok(valid.end > valid.start);

    const past = parseReservationRange('2020-01-01', '2020-01-02');
    assert.strictEqual(past.valid, false);
  });

  it('should allow back-to-back intervals without false overlap', () => {
    const t1Start = new Date('2026-12-10T00:00:00.000+05:30').getTime();
    const t1End = new Date('2026-12-10T12:00:00.000+05:30').getTime();
    const t2Start = new Date('2026-12-10T12:00:00.000+05:30').getTime();
    const t2End = new Date('2026-12-10T23:59:59.999+05:30').getTime();

    assert.strictEqual(rangesOverlap(t1Start, t1End, t2Start, t2End), false);
    assert.strictEqual(rangesOverlap(t1Start, t1End + 1, t2Start, t2End), true);
  });
});
