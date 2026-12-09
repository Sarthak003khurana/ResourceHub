// ============================================
// TEST: STAGE 2F GEMINI-POWERED AI LIBRARY ASSISTANT
// Covers Gemini client config, secret redaction, function-calling loop,
// tool allowlist/ownership, NL book search, personalized recommendations,
// two-step action proposals & confirmation, conversation ownership,
// quota/429/circuit breaker, fallback model & deterministic non-AI fallback.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const assistantRouter = require('../server/routes/assistant');
const { getKolkataParts } = require('../server/services/libraryService');
const {
  getGeminiConfig,
  redactSecrets,
  setGeminiAdapter,
  resetGeminiAdapter
} = require('../server/services/ai/geminiClient');
const {
  resetQuotaState,
  checkAndConsumeUserQuota,
  isCircuitOpen,
  recordProviderFailure
} = require('../server/services/ai/quotaManager');
const { executeAssistantTool } = require('../server/services/ai/assistantTools');
const { runAssistantChat } = require('../server/services/ai/assistantOrchestrator');
const {
  CONVERSATIONS_COL,
  MESSAGES_COL,
  getConversationWithMessages,
  deleteConversation
} = require('../server/services/ai/conversationService');
const {
  PROPOSALS_COL,
  confirmProposal,
  cancelProposal
} = require('../server/services/ai/actionConfirmationService');
const {
  searchCatalogBooks,
  getPersonalizedBookRecommendations
} = require('../server/services/ai/recommendationService');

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

function futureKolkataDate(days = 2) {
  return getKolkataParts(new Date(Date.now() + days * 86400000)).date;
}

describe('Stage 2F: ResourceHub AI (Gemini Assistant, Tools, Proposals & Security)', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    fines: new Map(),
    waitlist: new Map(),
    announcements: new Map(),
    library_config: new Map(),
    library_bookings: new Map(),
    library_capacity_slots: new Map(),
    library_occupancy: new Map(),
    library_attendance: new Map(),
    library_waitlist: new Map(),
    library_activity_logs: new Map(),
    library_jobs: new Map(),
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
        },
        delete: async () => {
          store.delete(id);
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

    stores.users.set('stu-1', { id: 'stu-1', name: 'Alice Student', email: 'alice@uni.edu', role: 'student', tokenVersion: 1 });
    stores.users.set('stu-2', { id: 'stu-2', name: 'Bob Student', email: 'bob@uni.edu', role: 'student', tokenVersion: 1 });
    stores.users.set('adm-1', { id: 'adm-1', name: 'Carol Admin', email: 'carol@uni.edu', role: 'admin', tokenVersion: 1 });

    stores.library_config.set('main-library', {
      id: 'main-library',
      name: 'Main Smart Library',
      libraryName: 'Main Smart Library',
      totalCapacity: 50,
      isOpen: true,
      openingTime: '08:00',
      closingTime: '22:00',
      openTime: '08:00',
      closeTime: '22:00',
      durationOptionsMinutes: [60, 120, 180],
      maxAdvanceDays: 14
    });

    stores.items.set('book-py', {
      id: 'book-py',
      title: 'Python Crash Course',
      author: 'Eric Matthes',
      category: 'Programming',
      type: 'book',
      quantity: 3,
      availableQuantity: 2,
      status: 'available'
    });
    stores.items.set('book-dbms', {
      id: 'book-dbms',
      title: 'Database System Concepts',
      author: 'Silberschatz',
      category: 'Databases',
      type: 'book',
      quantity: 2,
      availableQuantity: 1,
      status: 'available'
    });
    stores.items.set('eq-osc', {
      id: 'eq-osc',
      title: 'Digital Oscilloscope',
      category: 'Electronics',
      type: 'equipment',
      status: 'maintenance'
    });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    resetGeminiAdapter();
    resetQuotaState();
  });

  it('should redact Gemini secrets, validate tool allowlist, and search & recommend books accurately', async () => {
    const fakeLeak = 'Error AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456';
    assert.ok(!redactSecrets(fakeLeak).includes('AIzaSy'));

    await assert.rejects(
      () => executeAssistantTool('drop_database', {}, { user: stores.users.get('stu-1') }),
      /Unauthorized or unknown tool/
    );

    const search = await searchCatalogBooks({ query: 'dbms' });
    assert.strictEqual(search.length, 1);
    assert.strictEqual(search[0].id, 'book-dbms');

    const none = await searchCatalogBooks({ query: 'quantum underwater basket weaving' });
    assert.strictEqual(none.length, 0);

    // Cold-start recommendation
    const cold = await getPersonalizedBookRecommendations(stores.users.get('stu-1'), {});
    assert.strictEqual(cold.coldStart, true);
    assert.ok(cold.recommendations.length >= 1);

    // History-based recommendation + opt-out
    stores.reservations.set('r-hist', {
      id: 'r-hist', userId: 'stu-1', itemId: 'book-py', itemType: 'book', status: 'returned'
    });
    const warm = await getPersonalizedBookRecommendations(stores.users.get('stu-1'), { personalizationEnabled: true });
    assert.strictEqual(warm.personalizationUsed, true);

    const optOut = await getPersonalizedBookRecommendations(stores.users.get('stu-1'), { personalizationEnabled: false });
    assert.strictEqual(optOut.personalizationUsed, false);
  });

  it('should run Gemini function-calling loop, enforce ownership, and generate structured cards', async () => {
    let turn = 0;
    setGeminiAdapter(async () => {
      turn += 1;
      if (turn === 1) {
        return {
          model: 'gemini-3.5-flash-lite',
          text: '',
          functionCalls: [{ name: 'search_books', args: { query: 'Python' } }],
          usageMetadata: { totalTokenCount: 120 }
        };
      }
      return {
        model: 'gemini-3.5-flash-lite',
        text: 'Python Crash Course by Eric Matthes is available (2 copies).',
        functionCalls: [],
        usageMetadata: { totalTokenCount: 80 }
      };
    });

    const chatRes = await runAssistantChat(stores.users.get('stu-1'), {
      message: 'Mujhe Python ki beginner books chahiye'
    });
    assert.strictEqual(chatRes.isAiGenerated, true);
    assert.ok(chatRes.message.content.includes('Python Crash Course'));
    assert.strictEqual(chatRes.message.cards.length, 1);
    assert.strictEqual(chatRes.message.cards[0].type, 'book');

    // Ownership isolation on conversations
    await assert.rejects(
      () => getConversationWithMessages(chatRes.conversationId, 'stu-2'),
      /do not have access/
    );
    const del = await deleteConversation(chatRes.conversationId, 'stu-1');
    assert.strictEqual(del.deleted, true);
  });

  it('should enforce two-step action proposal confirmation, expiry, duplicate guard & equipment maintenance check', async () => {
    const date = futureKolkataDate(2);
    let turn = 0;
    setGeminiAdapter(async () => {
      turn += 1;
      if (turn === 1) {
        return {
          model: 'gemini-3.5-flash-lite',
          text: '',
          functionCalls: [{
            name: 'propose_library_booking',
            args: { date, startTime: '10:00', durationMinutes: 120 }
          }]
        };
      }
      return {
        model: 'gemini-3.5-flash-lite',
        text: 'Please confirm your 2-hour library reservation below.',
        functionCalls: []
      };
    });

    const chatRes = await runAssistantChat(stores.users.get('stu-1'), {
      message: `Reserve library on ${date} at 10:00 for 120 minutes`
    });
    assert.strictEqual(stores.library_bookings.size, 0, 'Must NOT mutate bookings before user confirmation');
    assert.strictEqual(chatRes.message.proposals.length, 1);
    const prop = chatRes.message.proposals[0];
    assert.strictEqual(prop.status, 'PENDING');

    // Wrong user cannot confirm
    await assert.rejects(
      () => confirmProposal(prop.id, stores.users.get('stu-2')),
      /not authorized/
    );

    // Legitimate user confirms
    const confirmed = await confirmProposal(prop.id, stores.users.get('stu-1'));
    assert.strictEqual(confirmed.status, 'CONFIRMED');
    assert.strictEqual(stores.library_bookings.size, 1);

    // Duplicate confirm rejected
    await assert.rejects(
      () => confirmProposal(prop.id, stores.users.get('stu-1')),
      /already been confirmed/
    );

    // Equipment under maintenance proposal fails on confirm
    const eqTool = await executeAssistantTool(
      'propose_reserve_equipment',
      {
        itemId: 'eq-osc',
        startDate: new Date(Date.now() + 3600000).toISOString(),
        endDate: new Date(Date.now() + 7200000).toISOString()
      },
      { user: stores.users.get('stu-1') }
    );
    await assert.rejects(
      () => confirmProposal(eqTool.proposals[0].id, stores.users.get('stu-1')),
      /maintenance/
    );
  });

  it('should handle fallback model, HTTP 429, circuit breaker, deterministic fallback & admin RBAC', async () => {
    // 1. Primary model 503 triggers single fallback model call
    let modelsCalled = [];
    setGeminiAdapter(async ({ model }) => {
      modelsCalled.push(model);
      if (modelsCalled.length === 1) {
        const err = new Error('Primary temporarily unavailable');
        err.status = 503;
        throw err;
      }
      return { model, text: 'Fallback model succeeded.', functionCalls: [] };
    });

    const fbRes = await runAssistantChat(stores.users.get('stu-1'), { message: 'Hello' });
    assert.strictEqual(fbRes.isAiGenerated, true);
    assert.strictEqual(modelsCalled.length, 2);

    // 2. Circuit breaker opens after repeated 429/provider failures and degrades to deterministic fallback
    setGeminiAdapter(async () => {
      const err = new Error('Quota exceeded');
      err.status = 429;
      throw err;
    });
    const degRes = await runAssistantChat(stores.users.get('stu-1'), { message: 'How many library seats are available?' });
    assert.strictEqual(degRes.isAiGenerated, false);
    assert.strictEqual(degRes.message.mode, 'DETERMINISTIC_FALLBACK');
    assert.ok(degRes.message.content.includes('Deterministic Fallback'));

    for (let i = 0; i < 5; i++) recordProviderFailure('RATE_LIMITED');
    assert.strictEqual(isCircuitOpen(), true);

    // 3. Admin health RBAC & secret non-exposure
    const app = express();
    app.use(express.json());
    app.use('/api/assistant', assistantRouter);
    const { server, baseUrl } = await startTestServer(app);
    try {
      const stuToken = signToken(stores.users.get('stu-1'));
      const admToken = signToken(stores.users.get('adm-1'));

      const denied = await fetch(`${baseUrl}/api/assistant/admin/health`, {
        headers: { Authorization: `Bearer ${stuToken}` }
      });
      assert.strictEqual(denied.status, 403);

      const allowed = await fetch(`${baseUrl}/api/assistant/admin/health`, {
        headers: { Authorization: `Bearer ${admToken}` }
      });
      assert.strictEqual(allowed.status, 200);
      const body = await allowed.json();
      assert.ok(body.primaryModel);
      assert.ok(!JSON.stringify(body).includes('AIza'));
    } finally {
      await stopTestServer(server);
    }

    // 4. Per-user rate limit check (2 prior requests + 18 = 20 window limit)
    const now = Date.now();
    for (let i = 0; i < 18; i++) checkAndConsumeUserQuota('stu-1', now);
    assert.throws(() => checkAndConsumeUserQuota('stu-1', now), /Too many assistant requests/);
  });

  it('should dynamically enforce Normal Mode vs Viva Mode booking policy in Gemini tools and prompt', async () => {
    const { buildSystemInstruction } = require('../server/services/ai/promptBuilder');
    const { getEffectiveBookingPolicy } = require('../server/services/libraryService');
    const stu = stores.users.get('stu-1');

    // 1. Normal Mode: 2-minute duration is rejected, policy lists 30-240 min
    stores.library_config.set('main-library', {
      id: 'main-library',
      name: 'ResourceHub Central Library',
      isOpen: true,
      openingTime: '08:00',
      closingTime: '22:00',
      totalCapacity: 2500,
      minDurationMinutes: 30,
      maxDurationMinutes: 240,
      durationOptionsMinutes: [30, 60, 120, 180, 240],
      testingMode: { enabled: false, allowedUserIds: [] }
    });

    const normalPolicyRes = await executeAssistantTool('get_library_policies', {}, { user: stu });
    assert.strictEqual(normalPolicyRes.result.vivaModeActive, false);
    assert.deepStrictEqual(normalPolicyRes.result.durationOptionsMinutes, [30, 60, 120, 180, 240]);

    await assert.rejects(
      () => executeAssistantTool('propose_library_booking', { date: futureKolkataDate(2), startTime: '10:00', durationMinutes: 2 }, { user: stu }),
      /Session duration must be between 30 and 240/
    );

    // 2. Viva Mode enabled for stu-1: 2-minute Book Now succeeds and prompt reflects Viva Mode
    stores.library_config.set('main-library', {
      id: 'main-library',
      name: 'ResourceHub Central Library',
      isOpen: true,
      openingTime: '08:00',
      closingTime: '22:00',
      totalCapacity: 2500,
      minDurationMinutes: 30,
      maxDurationMinutes: 240,
      durationOptionsMinutes: [30, 60, 120, 180, 240],
      testingMode: {
        enabled: true,
        allowImmediateBooking: true,
        minDurationMinutes: 1,
        defaultDurationMinutes: 2,
        maxDurationMinutes: 10,
        extensionOptionsMinutes: [1, 2, 5],
        allowOutsideOperatingHours: true,
        allowedUserIds: ['stu-1']
      }
    });

    const vivaPolicy = await getEffectiveBookingPolicy(stu);
    assert.strictEqual(vivaPolicy.vivaModeActive, true);
    assert.strictEqual(vivaPolicy.allowImmediateBooking, true);
    assert.deepStrictEqual(vivaPolicy.durationOptionsMinutes, [1, 2, 5, 10]);

    const sysPrompt = buildSystemInstruction(stu, { nowMs: Date.now(), policy: vivaPolicy });
    assert.ok(sysPrompt.includes('VIVA / RAPID TESTING MODE'));

    const res = await executeAssistantTool(
      'propose_library_booking',
      { durationMinutes: 2, bookNow: true },
      { user: stu, conversationId: 'conv-viva' }
    );
    assert.strictEqual(res.result.proposalCreated, true);
    assert.strictEqual(res.result.proposal.args.durationMinutes, 2);
    assert.strictEqual(res.result.proposal.args.bookNow, true);
    assert.strictEqual(res.result.proposal.args.isRapidTest, true);
  });
});
