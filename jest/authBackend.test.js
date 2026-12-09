/**
 * @jest-environment node
 */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

jest.mock('../server/firebase', () => {
  const usersStore = new Map();
  return {
    __usersStore: usersStore,
    firebaseAuth: { verifyIdToken: jest.fn() },
    firestore: {
      collection: (name) => ({
        doc: (id) => ({
          get: async () => {
            if (name === 'users' && usersStore.has(id)) {
              const data = usersStore.get(id);
              return { exists: true, id, data: () => data };
            }
            return { exists: false, id, data: () => null };
          }
        })
      })
    }
  };
});

const { __usersStore } = require('../server/firebase');
const { requireAuth } = require('../server/middleware/auth');
const { allowRoles } = require('../server/middleware/rbac');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

function makeMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe('Backend Authentication & RBAC Verification (Isolated Mock Repository)', () => {
  beforeEach(() => {
    __usersStore.clear();
  });

  test('verifies real bcrypt password hashes and rejects wrong passwords', async () => {
    const hash = await bcrypt.hash('TestEvalPass!2026', 10);
    expect(await bcrypt.compare('TestEvalPass!2026', hash)).toBe(true);
    expect(await bcrypt.compare('WrongPass!999', hash)).toBe(false);
  });

  test('requireAuth accepts valid JWT matching authoritative tokenVersion and rejects revoked tokens', async () => {
    __usersStore.set('u-stu-1', {
      id: 'u-stu-1',
      name: 'Eval Student',
      email: 'eval.stu@university.edu',
      role: 'student',
      tokenVersion: 2
    });

    const validToken = jwt.sign(
      { id: 'u-stu-1', email: 'eval.stu@university.edu', role: 'student', tokenVersion: 2 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
    const reqOk = { headers: { authorization: `Bearer ${validToken}` }, originalUrl: '/api/auth/me', path: '/me', baseUrl: '/api/auth' };
    const resOk = makeMockRes();
    const nextOk = jest.fn();
    await requireAuth(reqOk, resOk, nextOk);
    expect(nextOk).toHaveBeenCalledTimes(1);
    expect(reqOk.user.role).toBe('student');

    const staleToken = jwt.sign(
      { id: 'u-stu-1', email: 'eval.stu@university.edu', role: 'student', tokenVersion: 1 },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
    const reqStale = { headers: { authorization: `Bearer ${staleToken}` }, originalUrl: '/api/auth/me', path: '/me', baseUrl: '/api/auth' };
    const resStale = makeMockRes();
    const nextStale = jest.fn();
    await requireAuth(reqStale, resStale, nextStale);
    expect(nextStale).not.toHaveBeenCalled();
    expect(resStale.statusCode).toBe(401);
  });

  test('allowRoles enforces administrator RBAC and blocks student access', () => {
    const guard = allowRoles('admin');
    const resBlocked = makeMockRes();
    const nextBlocked = jest.fn();
    guard({ user: { id: 'u-stu-1', role: 'student' } }, resBlocked, nextBlocked);
    expect(nextBlocked).not.toHaveBeenCalled();
    expect(resBlocked.statusCode).toBe(403);

    const resAllowed = makeMockRes();
    const nextAllowed = jest.fn();
    guard({ user: { id: 'u-adm-1', role: 'admin' } }, resAllowed, nextAllowed);
    expect(nextAllowed).toHaveBeenCalledTimes(1);
  });
});
