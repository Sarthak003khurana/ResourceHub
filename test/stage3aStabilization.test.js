// ============================================
// TEST: STAGE 3A FUNCTIONAL AUDIT REGRESSION SUITE
// Covers DEF-01 (scheduler index fallback), DEF-04 (all-action crash recovery),
// DEF-05 (persistent daily quota hydration), DEF-08 (thoughtSignature preservation),
// and QR/Code 128 pass token round-trip integrity.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const { firestore } = require('../server/firebase');
const { runDueJobs, registerJobHandler } = require('../server/services/librarySchedulerService');
const {
  QUOTA_COL,
  resetQuotaState,
  consumeProviderCallBudget,
  hydrateDailyQuota,
  getAdminAiHealth
} = require('../server/services/ai/quotaManager');
const {
  setGeminiAdapter,
  resetGeminiAdapter,
  getGeminiConfig
} = require('../server/services/ai/geminiClient');
const { runAssistantChat } = require('../server/services/ai/assistantOrchestrator');
const {
  PROPOSALS_COL,
  ALLOWED_ACTION_TYPES,
  createActionProposal,
  confirmProposal
} = require('../server/services/ai/actionConfirmationService');
const {
  createQrPassToken,
  verifyQrPassToken,
  createBarcodeCredential
} = require('../server/utils/passToken');
const { getLiveOccupancySnapshot } = require('../server/services/libraryRealtimeService');
const { createConversation, appendMessage } = require('../server/services/ai/conversationService');

describe('Stage 3A: Functional Audit & Stabilization Regressions', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    library_jobs: new Map(),
    library_bookings: new Map(),
    library_waitlist: new Map(),
    ai_quota_state: new Map(),
    assistant_conversations: new Map(),
    assistant_messages: new Map(),
    assistant_action_proposals: new Map()
  };

  let txQueue;
  let simulateIndexMissing = false;

  function makeQuery(store, filters = [], limitCount = null) {
    return {
      where: (field, op, value) => makeQuery(store, [...filters, { field, op, value }], limitCount),
      limit: (n) => makeQuery(store, filters, n),
      get: async () => {
        if (simulateIndexMissing && filters.length >= 2) {
          const err = new Error('9 FAILED_PRECONDITION: The query requires an index.');
          err.code = 9;
          throw err;
        }
        let rows = [];
        for (const [id, data] of store.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            if (f.op === '<=') return data[f.field] <= f.value;
            return true;
          });
          if (matches) rows.push({ id, data: { ...data } });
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
      limit: (n) => makeQuery(store, [], n),
      get: async () => ({
        docs: Array.from(store.entries()).map(([id, data]) => ({ id, exists: true, data: () => ({ ...data }) })),
        empty: store.size === 0
      })
    };
  }

  beforeEach(() => {
    for (const s of Object.values(stores)) s.clear();
    simulateIndexMissing = false;
    resetQuotaState();
    resetGeminiAdapter();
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

    stores.users.set('stu-1', { id: 'stu-1', name: 'Alice', email: 'alice@uni.edu', role: 'student' });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    resetQuotaState();
    resetGeminiAdapter();
  });

  it('DEF-01: scheduler runDueJobs should fall back cleanly when composite index is missing', async () => {
    simulateIndexMissing = true;
    let executed = 0;
    registerJobHandler('STAGE3A_TEST_JOB', async () => {
      executed += 1;
      return { ok: true };
    });

    const nowMs = Date.now();
    stores.library_jobs.set('job-idx-1', {
      id: 'job-idx-1',
      jobType: 'STAGE3A_TEST_JOB',
      status: 'PENDING',
      scheduledAtMs: nowMs - 1000,
      attemptCount: 0,
      maxAttempts: 3
    });

    const res = await runDueJobs({ nowMs });
    assert.strictEqual(res.processed, 1);
    assert.strictEqual(res.completed, 1);
    assert.strictEqual(executed, 1);
  });

  it('DEF-04: confirmation recovery should reconcile abandoned BORROW_BOOK & EXTEND_LIBRARY_SESSION leases without duplicates', async () => {
    const stu = stores.users.get('stu-1');

    // 1. BORROW_BOOK recovery
    const borrowProp = await createActionProposal({
      user: stu,
      actionType: ALLOWED_ACTION_TYPES.BORROW_BOOK,
      title: 'Borrow Book',
      summary: 'Borrow',
      args: { itemId: 'book-x' }
    });
    stores.reservations.set('res-done', {
      id: 'res-done',
      userId: stu.id,
      itemId: 'book-x',
      idempotencyKey: borrowProp.idempotencyKey,
      status: 'active'
    });
    stores[PROPOSALS_COL].set(borrowProp.id, {
      ...borrowProp,
      status: 'CONFIRMING',
      confirmLeaseExpiresAtMs: Date.now() - 500
    });
    const recBorrow = await confirmProposal(borrowProp.id, stu);
    assert.strictEqual(recBorrow.status, 'CONFIRMED');
    assert.strictEqual(recBorrow.result.recovered, true);
    assert.strictEqual(stores.reservations.size, 1);

    // 2. EXTEND_LIBRARY_SESSION recovery
    const extProp = await createActionProposal({
      user: stu,
      actionType: ALLOWED_ACTION_TYPES.EXTEND_LIBRARY_SESSION,
      title: 'Extend',
      summary: 'Extend',
      args: { bookingId: 'lb-1' }
    });
    stores.library_bookings.set('lb-1', {
      id: 'lb-1',
      userId: stu.id,
      status: 'CHECKED_IN',
      extensionHistory: [{ id: 'e1', idempotencyKey: extProp.idempotencyKey }]
    });
    stores[PROPOSALS_COL].set(extProp.id, {
      ...extProp,
      status: 'CONFIRMING',
      confirmLeaseExpiresAtMs: Date.now() - 500
    });
    const recExt = await confirmProposal(extProp.id, stu);
    assert.strictEqual(recExt.status, 'CONFIRMED');
    assert.strictEqual(recExt.result.recovered, true);
  });

  it('DEF-05: quotaManager should persist and hydrate daily provider calls across restarts', async () => {
    const nowMs = Date.now();
    consumeProviderCallBudget(nowMs);
    consumeProviderCallBudget(nowMs);
    await new Promise((r) => setTimeout(r, 15));

    // Simulate process restart by resetting in-memory counters, keeping Firestore store intact
    resetQuotaState();
    const hydrated = await hydrateDailyQuota(nowMs);
    assert.strictEqual(hydrated, 2);
    const health = getAdminAiHealth(getGeminiConfig());
    assert.strictEqual(health.metrics.projectProviderCallsToday, 2);
  });

  it('DEF-08: assistantOrchestrator should preserve candidates[0].content.parts (thoughtSignature) across function-calling turns', async () => {
    const seenContents = [];
    let turn = 0;
    setGeminiAdapter(async ({ contents }) => {
      seenContents.push(JSON.parse(JSON.stringify(contents)));
      turn += 1;
      if (turn === 1) {
        return {
          model: 'gemini-3.5-flash-lite',
          text: '',
          functionCalls: [{ name: 'get_library_policies', args: {} }],
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: { name: 'get_library_policies', args: {} },
                    thoughtSignature: 'sig_abc123_verified'
                  }
                ]
              }
            }
          ]
        };
      }
      return {
        model: 'gemini-3.5-flash-lite',
        text: 'Library policies loaded.',
        functionCalls: []
      };
    });

    await runAssistantChat(stores.users.get('stu-1'), { message: 'What are the library policies?' });
    assert.strictEqual(seenContents.length, 2);
    const modelTurn = seenContents[1].find((c) => c.role === 'model');
    assert.ok(modelTurn);
    assert.strictEqual(modelTurn.parts[0].thoughtSignature, 'sig_abc123_verified');
  });

  it('should generate and verify QR and Code 128 credentials round-trip', () => {
    const qr = createQrPassToken({
      bookingId: 'bk-qr-1',
      passId: 'pass-1',
      purpose: 'ENTRY',
      ttlSeconds: 120
    });
    const decoded = verifyQrPassToken(qr.token, 'ENTRY');
    assert.strictEqual(decoded.valid, true);
    assert.strictEqual(decoded.payload.bid, 'bk-qr-1');

    const bc = createBarcodeCredential();
    assert.ok(bc.code.startsWith('RH-'));
    assert.ok(bc.codeHash.length === 64);
  });

  it('DEF-09: getLiveOccupancySnapshot & appendMessage should never emit undefined Firestore values', async () => {
    const snap = await getLiveOccupancySnapshot('main-library', { forceRefresh: true });
    assert.ok(typeof snap.libraryName === 'string' && snap.libraryName.length > 0);
    assert.ok(typeof snap.openTime === 'string' && snap.openTime.length > 0);
    assert.ok(typeof snap.closeTime === 'string' && snap.closeTime.length > 0);

    const conv = await createConversation(stores.users.get('stu-1'), { title: 'Sanitize' });
    const msg = await appendMessage({
      conversationId: conv.id,
      userId: 'stu-1',
      role: 'assistant',
      content: 'Live check',
      cards: [{ type: 'library_occupancy', data: { ...snap, optionalMissing: undefined } }]
    });
    assert.strictEqual('optionalMissing' in msg.cards[0].data, false);
  });
});
