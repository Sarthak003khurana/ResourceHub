// ============================================
// TEST: STAGE 1.1 CONCURRENCY & CROSS-DB COMPENSATION SUITE
// Simulates concurrent requests using Promise.all against actual
// Express routers with serialized in-memory Firestore transaction semantics.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const { formatKolkataDate } = require('../server/utils/dateHelper');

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

describe('Stage 1.1 Concurrency & Cross-DB Compensation', () => {
  const { firestore } = require('../server/firebase');
  const { mongoose } = require('../server/mongodb');
  const Book = require('../server/models/Book');

  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;
  const origBookFindOneAndUpdate = Book.findOneAndUpdate;
  const origBookFindOne = Book.findOne;
  const origBookUpdateOne = Book.updateOne;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    fines: new Map(),
    mongoBooks: new Map()
  };
  let txQueue;
  let forceReservationWriteFail;

  function makeCollectionMock(name) {
    const store = stores[name];
    return {
      doc: (id) => ({
        id,
        get: async () => {
          const d = store.get(id);
          return { exists: Boolean(d), id, data: () => (d ? { ...d } : undefined) };
        },
        set: async (data) => {
          if (name === 'reservations' && forceReservationWriteFail) {
            throw new Error('Simulated Firestore reservation write crash');
          }
          store.set(id, { id, ...data });
        },
        update: async (patch) => {
          const existing = store.get(id) || {};
          store.set(id, { ...existing, ...patch });
        }
      }),
      where: (field, op, value) => {
        const filters = [{ field, op, value }];
        const queryObj = {
          where: (f2, o2, v2) => {
            filters.push({ field: f2, op: o2, value: v2 });
            return queryObj;
          },
          limit: () => queryObj,
          get: async () => {
            const docs = [];
            for (const [id, data] of store.entries()) {
              const matches = filters.every((f) => f.op === '==' && data[f.field] === f.value);
              if (matches) {
                docs.push({ id, exists: true, data: () => ({ ...data }) });
              }
            }
            return { docs, empty: docs.length === 0 };
          }
        };
        return queryObj;
      }
    };
  }

  beforeEach(() => {
    forceReservationWriteFail = false;
    txQueue = Promise.resolve();
    Object.values(stores).forEach((m) => m.clear());

    getAuthoritativeUser.resolver = async (id) => stores.users.get(id) || null;
    firestore.collection = (name) => makeCollectionMock(name);

    // Serialize Firestore transactions to model optimistic concurrency locking
    firestore.runTransaction = (fn) => {
      const run = txQueue.then(async () => {
        const tx = {
          get: async (refOrQuery) => {
            if (typeof refOrQuery.get === 'function') {
              return refOrQuery.get();
            }
            return { exists: false };
          },
          set: (ref, data) => {
            stores.reservations.set(ref.id, { id: ref.id, ...data });
          },
          update: (ref, patch) => {
            for (const colName of ['reservations', 'items', 'fines', 'users']) {
              if (stores[colName].has(ref.id)) {
                stores[colName].set(ref.id, { ...stores[colName].get(ref.id), ...patch });
                return;
              }
            }
          }
        };
        return fn(tx);
      });
      txQueue = run.catch(() => {});
      return run;
    };
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    Book.findOneAndUpdate = origBookFindOneAndUpdate;
    Book.findOne = origBookFindOne;
    Book.updateOne = origBookUpdateOne;
    getAuthoritativeUser.resolver = null;
  });

  function makeToken(user) {
    stores.users.set(user.id, user);
    return jwt.sign({ id: user.id, role: user.role, tokenVersion: 0 }, JWT_SECRET, { expiresIn: '1h' });
  }

  it('should allow only 1 of 5 concurrent borrows of the final book copy (Firestore-only mode)', async () => {
    stores.items.set('book-final-1', {
      id: 'book-final-1',
      title: 'Clean Architecture',
      type: 'book',
      status: 'available',
      quantity: 1,
      availableQuantity: 1,
      finePerDay: 3,
      conditionRating: 10
    });

    const tokens = [1, 2, 3, 4, 5].map((i) =>
      makeToken({ id: `u-${i}`, name: `User ${i}`, email: `u${i}@uni.edu`, role: 'student', tokenVersion: 0 })
    );

    const reservationsRouter = require('../server/routes/reservations');
    const app = express();
    app.use(express.json());
    app.use('/api/reservations', reservationsRouter);
    const { server, baseUrl } = await startTestServer(app);

    try {
      const results = await Promise.all(
        tokens.map((t) =>
          fetch(`${baseUrl}/api/reservations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
            body: JSON.stringify({ itemId: 'book-final-1' })
          })
        )
      );

      const statuses = results.map((r) => r.status);
      assert.strictEqual(statuses.filter((s) => s === 201).length, 1);
      assert.strictEqual(statuses.filter((s) => s === 409).length, 4);
      assert.strictEqual(stores.items.get('book-final-1').availableQuantity, 0);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should prevent double-booking when 2 users concurrently reserve the same equipment slot', async () => {
    stores.items.set('equip-osc-1', {
      id: 'equip-osc-1',
      title: 'Oscilloscope 100MHz',
      type: 'equipment',
      status: 'available',
      finePerDay: 10,
      conditionRating: 10
    });

    const t1 = makeToken({ id: 'eq-u1', name: 'Eq User 1', email: 'eq1@uni.edu', role: 'student', tokenVersion: 0 });
    const t2 = makeToken({ id: 'eq-u2', name: 'Eq User 2', email: 'eq2@uni.edu', role: 'faculty', tokenVersion: 0 });
    const today = formatKolkataDate(new Date());

    const reservationsRouter = require('../server/routes/reservations');
    const app = express();
    app.use(express.json());
    app.use('/api/reservations', reservationsRouter);
    const { server, baseUrl } = await startTestServer(app);

    try {
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/reservations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t1}` },
          body: JSON.stringify({ itemId: 'equip-osc-1', startDate: today, endDate: today })
        }),
        fetch(`${baseUrl}/api/reservations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t2}` },
          body: JSON.stringify({ itemId: 'equip-osc-1', startDate: today, endDate: today })
        })
      ]);

      const statuses = [r1.status, r2.status].sort();
      assert.deepStrictEqual(statuses, [201, 409]);
      assert.strictEqual(stores.reservations.size, 1);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should prevent duplicate concurrent returns and duplicate concurrent cancellations', async () => {
    const token = makeToken({
      id: 'ret-u1',
      name: 'Returner',
      email: 'ret@uni.edu',
      role: 'student',
      reliabilityScore: 80,
      tokenVersion: 0
    });

    stores.items.set('book-ret-1', {
      id: 'book-ret-1',
      title: 'Design Patterns',
      type: 'book',
      status: 'borrowed',
      quantity: 1,
      availableQuantity: 0,
      finePerDay: 3,
      conditionRating: 10
    });

    const futureDue = new Date(Date.now() + 7 * 86400000).toISOString();
    stores.reservations.set('res-ret-1', {
      id: 'res-ret-1',
      itemId: 'book-ret-1',
      userId: 'ret-u1',
      itemType: 'book',
      status: 'active',
      dueDate: futureDue,
      conditionBefore: 10
    });

    stores.reservations.set('res-can-1', {
      id: 'res-can-1',
      itemId: 'book-ret-1',
      userId: 'ret-u1',
      itemType: 'book',
      status: 'active',
      dueDate: futureDue,
      conditionBefore: 10
    });

    const reservationsRouter = require('../server/routes/reservations');
    const app = express();
    app.use(express.json());
    app.use('/api/reservations', reservationsRouter);
    const { server, baseUrl } = await startTestServer(app);

    try {
      const returnCalls = await Promise.all([1, 2, 3].map(() =>
        fetch(`${baseUrl}/api/reservations/res-ret-1/return`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ conditionRating: 10 })
        })
      ));
      const retStatuses = returnCalls.map((r) => r.status);
      assert.strictEqual(retStatuses.filter((s) => s === 200).length, 1);
      assert.strictEqual(retStatuses.filter((s) => s === 409).length, 2);

      // Reset availableQuantity to 0 for cancellation test
      stores.items.get('book-ret-1').availableQuantity = 0;
      const cancelCalls = await Promise.all([1, 2, 3].map(() =>
        fetch(`${baseUrl}/api/reservations/res-can-1/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        })
      ));
      const canStatuses = cancelCalls.map((r) => r.status);
      assert.strictEqual(canStatuses.filter((s) => s === 200).length, 1);
      assert.strictEqual(canStatuses.filter((s) => s === 409).length, 2);
      assert.strictEqual(stores.items.get('book-ret-1').availableQuantity, 1);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should prevent duplicate concurrent fine settlements', async () => {
    const token = makeToken({ id: 'fine-u1', name: 'Fine User', email: 'fine@uni.edu', role: 'student', tokenVersion: 0 });
    stores.fines.set('fine-1', {
      id: 'fine-1',
      userId: 'fine-u1',
      amount: 15,
      paid: false,
      status: 'unpaid'
    });

    const finesRouter = require('../server/routes/fines');
    const app = express();
    app.use(express.json());
    app.use('/api/fines', finesRouter);
    const { server, baseUrl } = await startTestServer(app);

    try {
      const calls = await Promise.all([1, 2, 3].map(() =>
        fetch(`${baseUrl}/api/fines/fine-1/pay`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        })
      ));
      const statuses = calls.map((r) => r.status);
      assert.strictEqual(statuses.filter((s) => s === 200).length, 1);
      assert.strictEqual(statuses.filter((s) => s === 409).length, 2);
      assert.strictEqual(stores.fines.get('fine-1').paid, true);
    } finally {
      await stopTestServer(server);
    }
  });

  it('should compensate MongoDB book availableQuantity if Firestore reservation write fails', async () => {
    const token = makeToken({ id: 'comp-u1', name: 'Comp User', email: 'comp@uni.edu', role: 'student', tokenVersion: 0 });
    const mongoBook = {
      id: 'mongo-book-1',
      title: 'Distributed Systems',
      type: 'book',
      status: 'available',
      quantity: 2,
      availableQuantity: 2,
      finePerDay: 3,
      conditionRating: 10
    };
    stores.mongoBooks.set('mongo-book-1', mongoBook);

    // Simulate MongoDB connected for this test
    const origDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    Book.findOne = (query) => ({
      lean: async () => stores.mongoBooks.get(query.id) || null
    });
    Book.findOneAndUpdate = async (filter, update) => {
      const doc = stores.mongoBooks.get(filter.id);
      if (!doc) return null;
      if (filter.availableQuantity?.$gt !== undefined && doc.availableQuantity <= filter.availableQuantity.$gt) {
        return null;
      }
      if (update.$inc?.availableQuantity) {
        doc.availableQuantity += update.$inc.availableQuantity;
      }
      if (update.$set?.status) {
        doc.status = update.$set.status;
      }
      return { ...doc };
    };
    Book.updateOne = async () => ({ acknowledged: true });

    forceReservationWriteFail = true;

    const reservationsRouter = require('../server/routes/reservations');
    const app = express();
    app.use(express.json());
    app.use('/api/reservations', reservationsRouter);
    const { server, baseUrl } = await startTestServer(app);

    try {
      const resp = await fetch(`${baseUrl}/api/reservations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ itemId: 'mongo-book-1' })
      });
      assert.strictEqual(resp.status, 500);
      // Verify compensation restored availableQuantity back to 2
      assert.strictEqual(stores.mongoBooks.get('mongo-book-1').availableQuantity, 2);
    } finally {
      if (origDescriptor) {
        Object.defineProperty(mongoose.connection, 'readyState', origDescriptor);
      } else {
        delete mongoose.connection.readyState;
      }
      await stopTestServer(server);
    }
  });
});
