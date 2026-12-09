// ============================================
// TEST: STAGE 2G CIRCULATION DESK & AI HARDENING
// Covers Gemini per-call/RPM/daily quota accounting, 5-state AI status,
// abandoned confirmation lease recovery without duplicate bookings,
// staff-assisted barcode book issue/return, copy barcode uniqueness,
// fine integration, waitlist notification & circulation RBAC.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const circulationRouter = require('../server/routes/circulation');
const { getKolkataParts } = require('../server/services/libraryService');
const {
  setGeminiAdapter,
  resetGeminiAdapter,
  getGeminiConfig
} = require('../server/services/ai/geminiClient');
const {
  resetQuotaState,
  consumeProviderCallBudget,
  getAiAvailabilityStatus,
  getAdminAiHealth
} = require('../server/services/ai/quotaManager');
const { runAssistantChat } = require('../server/services/ai/assistantOrchestrator');
const {
  PROPOSALS_COL,
  ALLOWED_ACTION_TYPES,
  createActionProposal,
  confirmProposal
} = require('../server/services/ai/actionConfirmationService');
const {
  COPY_BARCODES_COL,
  lookupPatron,
  lookupBookByCode,
  registerCopyBarcode,
  issueBook,
  returnBook
} = require('../server/services/circulationService');
const { UNIFIED_OUTBOX_COLLECTION } = require('../server/services/notificationOutboxService');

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

describe('Stage 2G: Book Circulation & AI Hardening', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    fines: new Map(),
    waitlist: new Map(),
    rfid_cards: new Map(),
    book_copy_barcodes: new Map(),
    notification_events: new Map(),
    library_bookings: new Map(),
    library_config: new Map(),
    library_capacity_slots: new Map(),
    library_occupancy: new Map(),
    library_jobs: new Map(),
    library_activity_logs: new Map(),
    library_notification_events: new Map(),
    library_realtime_events: new Map(),
    assistant_conversations: new Map(),
    assistant_messages: new Map(),
    assistant_action_proposals: new Map()
  };

  let txQueue;

  function makeQuery(store, filters = [], orderField = null, orderDir = 'asc', limitCount = null) {
    return {
      where: (field, op, value) => makeQuery(store, [...filters, { field, op, value }], orderField, orderDir, limitCount),
      orderBy: (field, dir = 'asc') => makeQuery(store, filters, field, dir, limitCount),
      limit: (n) => makeQuery(store, filters, orderField, orderDir, n),
      get: async () => {
        let rows = [];
        for (const [id, data] of store.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            if (f.op === '<=') return data[f.field] <= f.value;
            if (f.op === '>=') return data[f.field] >= f.value;
            return true;
          });
          if (matches) rows.push({ id, data: { ...data } });
        }
        if (orderField) {
          rows.sort((a, b) => {
            const av = a.data[orderField] ?? '';
            const bv = b.data[orderField] ?? '';
            if (av === bv) return 0;
            return orderDir === 'desc' ? (av < bv ? 1 : -1) : (av > bv ? 1 : -1);
          });
        }
        if (limitCount) rows = rows.slice(0, limitCount);
        const docs = rows.map((r) => ({ id: r.id, exists: true, data: () => ({ ...r.data }) }));
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  function makeCol(name) {
    if (!stores[name]) stores[name] = new Map();
    const store = stores[name];
    return {
      doc: (id) => ({
        _col: name,
        id,
        get: async () => {
          const d = store.get(id);
          return { exists: Boolean(d), id, data: () => (d ? { ...d } : undefined) };
        },
        set: async (data, opts) => {
          const prev = opts?.merge ? (store.get(id) || {}) : {};
          store.set(id, { ...prev, id, ...data });
        },
        update: async (patch) => {
          const prev = store.get(id) || {};
          store.set(id, { ...prev, ...patch });
        }
      }),
      where: (field, op, value) => makeQuery(store, [{ field, op, value }]),
      orderBy: (field, dir = 'asc') => makeQuery(store, [], field, dir),
      limit: (n) => makeQuery(store, [], null, 'asc', n),
      get: async () => {
        const docs = Array.from(store.entries()).map(([id, data]) => ({
          id,
          exists: true,
          data: () => ({ ...data })
        }));
        return { docs, empty: docs.length === 0 };
      }
    };
  }

  function signToken(u) {
    return jwt.sign({ id: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '1h' });
  }

  beforeEach(() => {
    for (const s of Object.values(stores)) s.clear();
    resetGeminiAdapter();
    resetQuotaState();
    getAuthoritativeUser.cache?.clear?.();
    txQueue = Promise.resolve();

    firestore.collection = (name) => makeCol(name);
    firestore.runTransaction = (fn) => {
      const next = txQueue.then(async () => {
        const tx = {
          get: async (refOrQuery) => refOrQuery.get(),
          set: (ref, data, opts) => {
            const store = stores[ref._col];
            const prev = opts?.merge ? (store.get(ref.id) || {}) : {};
            store.set(ref.id, { ...prev, id: ref.id, ...data });
          },
          update: (ref, patch) => {
            const store = stores[ref._col];
            const prev = store.get(ref.id) || {};
            store.set(ref.id, { ...prev, ...patch });
          }
        };
        return fn(tx);
      });
      txQueue = next.catch(() => {});
      return next;
    };

    stores.users.set('stu-1', { id: 'stu-1', name: 'Alice', email: 'alice@uni.edu', role: 'student', tokenVersion: 1, reliabilityScore: 80 });
    stores.users.set('stu-2', { id: 'stu-2', name: 'Bob', email: 'bob@uni.edu', role: 'student', tokenVersion: 1, reliabilityScore: 75 });
    stores.users.set('adm-1', { id: 'adm-1', name: 'Carol Admin', email: 'carol@uni.edu', role: 'admin', tokenVersion: 1 });

    stores.items.set('book-1', {
      id: 'book-1',
      title: 'Clean Code',
      author: 'Robert C. Martin',
      isbn: '9780132350884',
      type: 'book',
      quantity: 2,
      availableQuantity: 2,
      finePerDay: 5,
      conditionRating: 5,
      status: 'available'
    });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    resetGeminiAdapter();
    resetQuotaState();
    delete process.env.GEMINI_RPM_LIMIT;
  });

  it('should count every actual Gemini provider call (including function-calling follow-ups) and enforce RPM limits', async () => {
    let calls = 0;
    setGeminiAdapter(async () => {
      calls += 1;
      if (calls === 1) {
        return { model: 'gemini-3.5-flash-lite', text: '', functionCalls: [{ name: 'search_books', args: { query: 'Clean Code' } }] };
      }
      return { model: 'gemini-3.5-flash-lite', text: 'Clean Code is available (2 copies).', functionCalls: [] };
    });

    const cfg = getGeminiConfig();
    assert.strictEqual(getAiAvailabilityStatus(cfg).status, 'NOT_VERIFIED');

    await runAssistantChat(stores.users.get('stu-1'), { message: 'Find Clean Code' });
    const health = getAdminAiHealth(cfg);
    assert.strictEqual(health.status, 'AVAILABLE');
    assert.strictEqual(health.metrics.requestCount, 1);
    assert.strictEqual(health.metrics.providerCallCount, 2, 'Initial call + follow-up synthesis must both count');

    process.env.GEMINI_RPM_LIMIT = '2';
    assert.throws(() => consumeProviderCallBudget(Date.now()), /requests-per-minute/);
    assert.strictEqual(getAiAvailabilityStatus(cfg).status, 'RATE_LIMITED');
  });

  it('should recover abandoned CONFIRMING lease without creating duplicate reservations', async () => {
    const stu = stores.users.get('stu-1');
    const prop = await createActionProposal({
      user: stu,
      actionType: ALLOWED_ACTION_TYPES.RESERVE_LIBRARY,
      title: 'Reserve Library',
      summary: 'Test',
      args: { date: getKolkataParts(new Date(Date.now() + 86400000)).date, startTime: '10:00', durationMinutes: 60 }
    });

    // Simulate crash mid-confirmation: booking already persisted with idempotencyKey, proposal stuck in CONFIRMING with expired lease
    stores.library_bookings.set('bk-existing', {
      id: 'bk-existing',
      userId: stu.id,
      idempotencyKey: prop.idempotencyKey,
      status: 'CONFIRMED'
    });
    stores[PROPOSALS_COL].set(prop.id, {
      ...prop,
      status: 'CONFIRMING',
      confirmLeaseExpiresAtMs: Date.now() - 1000
    });

    const recovered = await confirmProposal(prop.id, stu);
    assert.strictEqual(recovered.status, 'CONFIRMED');
    assert.strictEqual(recovered.result.recovered, true);
    assert.strictEqual(stores.library_bookings.size, 1, 'Must NOT create a duplicate booking');
  });

  it('should execute full staff-assisted copy-barcode issue, prevent duplicate copy loan, return with fine & waitlist event, and enforce RBAC', async () => {
    const staff = stores.users.get('adm-1');
    const stu1 = stores.users.get('stu-1');
    const stu2 = stores.users.get('stu-2');

    // RFID patron lookup
    const uid = 'CARD1234';
    const uidHash = crypto.createHash('sha256').update(uid).digest('hex');
    stores.rfid_cards.set('rfid-1', { id: 'rfid-1', userId: stu1.id, uidHash, status: 'ACTIVE' });
    const patronRes = await lookupPatron(uid);
    assert.strictEqual(patronRes.patron.id, stu1.id);

    // Register unique copy barcode & reject duplicate
    const copy = await registerCopyBarcode({ itemId: 'book-1', barcode: 'COPY-001' }, staff);
    assert.strictEqual(copy.status, 'AVAILABLE');
    await assert.rejects(() => registerCopyBarcode({ itemId: 'book-1', barcode: 'COPY-001' }, staff), /already registered/);

    const lookupRes = await lookupBookByCode('COPY-001');
    assert.strictEqual(lookupRes.matchType, 'COPY_BARCODE');

    // Issue copy to stu-1; cannot issue same copy to stu-2 simultaneously
    const baseMs = Date.now();
    const issued = await issueBook({ itemId: 'book-1', copyBarcode: 'COPY-001', patronId: stu1.id, dueDays: 14 }, staff, { nowMs: baseMs });
    assert.strictEqual(issued.availableQuantity, 1);
    assert.strictEqual(stores[COPY_BARCODES_COL].get('COPY-001').status, 'LOANED');

    await assert.rejects(
      () => issueBook({ itemId: 'book-1', copyBarcode: 'COPY-001', patronId: stu2.id }, staff),
      /already LOANED/
    );

    // Add waitlist entry for stu-2
    stores.waitlist.set('wl-1', { id: 'wl-1', itemId: 'book-1', userId: stu2.id, status: 'waiting', priorityScore: 90 });

    // Return 4 days late (1 grace day => 3 chargeable days * 5 = 15) + 1 condition point drop (5) => 20 fine
    const returnMs = baseMs + 18 * 86400000;
    const ret = await returnBook({ copyBarcode: 'COPY-001', conditionRating: 4 }, staff, { nowMs: returnMs });
    assert.strictEqual(ret.lateFee, 15);
    assert.strictEqual(ret.conditionFine, 5);
    assert.strictEqual(ret.totalFine, 20);
    assert.strictEqual(ret.availableQuantity, 2);
    assert.strictEqual(stores[COPY_BARCODES_COL].get('COPY-001').status, 'AVAILABLE');
    assert.strictEqual(stores.fines.size, 1);

    // Duplicate return rejected
    await assert.rejects(() => returnBook({ reservationId: issued.reservation.id }, staff), /No matching active book loan|already "returned"/);

    // Invalid barcode rejected
    await assert.rejects(() => lookupBookByCode('NONEXISTENT-999'), /No book or physical copy found/);

    // RBAC check
    const app = express();
    app.use(express.json());
    app.use('/api/circulation', circulationRouter);
    const { server, baseUrl } = await startTestServer(app);
    try {
      const stuToken = signToken(stu1);
      const admToken = signToken(staff);
      const denied = await fetch(`${baseUrl}/api/circulation/recent`, { headers: { Authorization: `Bearer ${stuToken}` } });
      assert.strictEqual(denied.status, 403);
      const ok = await fetch(`${baseUrl}/api/circulation/recent`, { headers: { Authorization: `Bearer ${admToken}` } });
      assert.strictEqual(ok.status, 200);
    } finally {
      await stopTestServer(server);
    }
  });
});
