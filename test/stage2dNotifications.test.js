// ============================================
// TEST: STAGE 2D SMART NOTIFICATIONS, REMINDERS & VOICE CALL SYSTEM
// Covers outbox deduplication, multi-channel delivery, user preferences,
// retries/dead-letter, concurrent worker claiming, obsolete suppression,
// book/equipment reminder scanning, simulated voice call lifecycle,
// announcements, device token masking, RBAC, and SSE endpoint security.
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { firestore } = require('../server/firebase');
const { getAuthoritativeUser, JWT_SECRET } = require('../server/middleware/auth');
const notificationsRouter = require('../server/routes/notifications');
const {
  NOTIFICATION_EVENT_TYPES,
  OUTBOX_COLLECTION,
  UNIFIED_OUTBOX_COLLECTION,
  enqueueOutboxEvent
} = require('../server/services/notificationOutboxService');
const {
  NOTIFICATIONS_COL,
  PREFERENCES_COL,
  DEVICES_COL,
  DEFAULT_PREFERENCES,
  getPreferences,
  updatePreferences,
  registerDevice,
  listUserDevices,
  getUserNotifications,
  markAsRead,
  markAllAsRead,
  archiveNotification,
  recordCallResponse,
  cancelObsoleteCallNotifications
} = require('../server/services/notificationService');
const {
  DELIVERIES_COL,
  deliveryAdapters,
  processPendingNotificationEvents,
  scanResourceReminders,
  getDeliveryMonitoringSummary,
  retryDeadLetterEvent
} = require('../server/services/notificationDeliveryService');
const {
  ANNOUNCEMENTS_COL,
  createAnnouncement,
  publishAnnouncement,
  cancelAnnouncement
} = require('../server/services/announcementService');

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

describe('Stage 2D: Smart Notifications, Automated Reminders & Simulated Voice Calls', () => {
  const origCollection = firestore.collection;
  const origRunTransaction = firestore.runTransaction;
  const origSendEmail = deliveryAdapters.emailSender;
  const origSendPush = deliveryAdapters.pushSender;

  const stores = {
    users: new Map(),
    items: new Map(),
    reservations: new Map(),
    library_bookings: new Map(),
    library_notification_events: new Map(),
    notification_events: new Map(),
    notifications: new Map(),
    notification_deliveries: new Map(),
    notification_preferences: new Map(),
    notification_devices: new Map(),
    announcements: new Map()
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

  function createApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/notifications', notificationsRouter);
    return app;
  }

  function signToken(u) {
    return jwt.sign({ id: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '1h' });
  }

  beforeEach(() => {
    for (const s of Object.values(stores)) s.clear();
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

    stores.users.set('stu-1', {
      id: 'stu-1',
      name: 'Alice Student',
      email: 'alice@uni.edu',
      role: 'student',
      tokenVersion: 1,
      mustChangePassword: false
    });
    stores.users.set('stu-2', {
      id: 'stu-2',
      name: 'Bob Student',
      email: 'bob@uni.edu',
      role: 'student',
      tokenVersion: 1,
      mustChangePassword: false
    });
    stores.users.set('adm-1', {
      id: 'adm-1',
      name: 'Carol Admin',
      email: 'carol@uni.edu',
      role: 'admin',
      tokenVersion: 1,
      mustChangePassword: false
    });

    deliveryAdapters.emailSender = async () => ({ delivered: true, provider: 'mock-email', messageId: 'msg-1' });
    deliveryAdapters.pushSender = async () => ({ responses: [] });
  });

  afterEach(() => {
    firestore.collection = origCollection;
    firestore.runTransaction = origRunTransaction;
    deliveryAdapters.emailSender = origSendEmail;
    deliveryAdapters.pushSender = origSendPush;
  });

  it('should persist outbox events cleanly, deduplicate notification docs, and deliver across in-app/email/push', async () => {
    let emailsSent = 0;
    let pushesSent = 0;
    deliveryAdapters.emailSender = async () => {
      emailsSent += 1;
      return { delivered: true, provider: 'mock', messageId: 'm1' };
    };
    deliveryAdapters.pushSender = async (tokens) => {
      pushesSent += tokens.length;
      return { responses: tokens.map(() => ({ success: true })) };
    };

    await updatePreferences('stu-1', { pushEnabled: true });
    await registerDevice('stu-1', { token: 'fcm-secret-token-1234567890abcdef', platform: 'web' });

    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.BOOK_BORROWED,
      recipientUserId: 'stu-1',
      reservationId: 'res-1',
      deduplicationKey: 'res-1',
      payload: { itemTitle: 'Clean Architecture', dueDate: '2026-12-20T00:00:00.000Z' }
    });
    // Duplicate enqueue of same eventType + deduplicationKey overwrites deterministically in outbox
    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.BOOK_BORROWED,
      recipientUserId: 'stu-1',
      reservationId: 'res-1',
      deduplicationKey: 'res-1',
      payload: { itemTitle: 'Clean Architecture', dueDate: '2026-12-20T00:00:00.000Z' }
    });

    assert.strictEqual(stores[UNIFIED_OUTBOX_COLLECTION].size, 1);

    const res1 = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(res1.processed, 1);
    assert.strictEqual(res1.delivered, 1);
    assert.strictEqual(stores[NOTIFICATIONS_COL].size, 1);
    assert.strictEqual(emailsSent, 1);
    assert.strictEqual(pushesSent, 1);

    // Concurrent second run should claim 0
    const res2 = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(res2.processed, 0);
    assert.strictEqual(emailsSent, 1);
  });

  it('should respect user channel preferences while preserving critical in-app alerts', async () => {
    let emailsSent = 0;
    deliveryAdapters.emailSender = async () => {
      emailsSent += 1;
      return { delivered: true };
    };

    await updatePreferences('stu-1', {
      emailEnabled: false,
      pushEnabled: false,
      bookReminders: false
    });

    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.FINE_ASSESSED,
      recipientUserId: 'stu-1',
      deduplicationKey: 'fine-crit-1',
      payload: { itemTitle: 'Oscilloscope', amount: 150, reason: 'Late return' }
    });

    const res = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(res.delivered, 1);
    // Email was suppressed by preference, but critical FINE_ASSESSED still writes in-app notification
    assert.strictEqual(emailsSent, 0);
    assert.strictEqual(stores[NOTIFICATIONS_COL].size, 1);
  });

  it('should retry transient email failures with backoff, transition to DEAD_LETTER, and support admin retry', async () => {
    deliveryAdapters.emailSender = async () => {
      throw new Error('SMTP connection timeout');
    };

    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.FINE_ASSESSED,
      recipientUserId: 'stu-1',
      deduplicationKey: 'fine-retry-1',
      payload: { itemTitle: 'Design Patterns', amount: 50, reason: 'Late return' }
    });

    const evId = Array.from(stores[UNIFIED_OUTBOX_COLLECTION].keys())[0];
    // Lower maxAttempts to 2 for deterministic test
    stores[UNIFIED_OUTBOX_COLLECTION].get(evId).maxAttempts = 2;

    const r1 = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(r1.retrying, 1);

    const evAfter1 = stores[UNIFIED_OUTBOX_COLLECTION].get(evId);
    assert.strictEqual(evAfter1.status, 'PENDING');
    assert.strictEqual(evAfter1.attemptCount, 1);

    const r2 = await processPendingNotificationEvents({ nowMs: evAfter1.nextAttemptAtMs + 1000 });
    assert.strictEqual(r2.deadLettered, 1);
    assert.strictEqual(stores[UNIFIED_OUTBOX_COLLECTION].get(evId).status, 'DEAD_LETTER');

    // Fix adapter and admin-retry
    deliveryAdapters.emailSender = async () => ({ delivered: true, provider: 'mock' });
    await retryDeadLetterEvent(evId, stores.users.get('adm-1'));
    assert.strictEqual(stores[UNIFIED_OUTBOX_COLLECTION].get(evId).status, 'PENDING');

    const r3 = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(r3.delivered, 1);
  });

  it('should suppress obsolete library reminders/overstay events when booking is already completed or cancelled', async () => {
    stores.library_bookings.set('lb-done', {
      id: 'lb-done',
      userId: 'stu-1',
      status: 'COMPLETED',
      endTime: '2026-12-10T10:00:00.000Z'
    });

    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_OVERSTAY_DETECTED,
      recipientUserId: 'stu-1',
      bookingId: 'lb-done',
      deduplicationKey: 'lb-done',
      payload: { endTime: '2026-12-10T10:00:00.000Z' }
    });

    const res = await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(res.suppressed, 1);
    assert.strictEqual(stores[NOTIFICATIONS_COL].size, 0);
  });

  it('should scan book due/overdue and equipment 30-min reminders idempotently without duplicates', async () => {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
    // Book due in ~24 hours (1d bucket)
    stores.reservations.set('res-book-1d', {
      id: 'res-book-1d',
      userId: 'stu-1',
      itemId: 'item-b1',
      itemTitle: 'Compilers',
      itemType: 'book',
      status: 'active',
      dueDate: new Date(nowMs + 22 * 3600000).toISOString()
    });
    // Equipment starting in 25 minutes
    stores.reservations.set('res-eq-30m', {
      id: 'res-eq-30m',
      userId: 'stu-2',
      itemId: 'item-e1',
      itemTitle: 'Logic Analyzer',
      itemType: 'equipment',
      status: 'active',
      startDate: new Date(nowMs + 25 * 60000).toISOString()
    });

    const s1 = await scanResourceReminders({ nowMs });
    assert.strictEqual(s1.enqueued, 2);
    assert.strictEqual(stores[UNIFIED_OUTBOX_COLLECTION].size, 2);

    const s2 = await scanResourceReminders({ nowMs: nowMs + 60000 });
    assert.strictEqual(stores[UNIFIED_OUTBOX_COLLECTION].size, 2, 'Duplicate reminder scan within same bucket should not create duplicate outbox docs');
  });

  it('should create simulated call alert on overstay, handle call-response API, and cancel obsolete calls on checkout/extend', async () => {
    stores.library_bookings.set('lb-over', {
      id: 'lb-over',
      userId: 'stu-1',
      status: 'OVERSTAY',
      endTime: '2026-12-10T09:00:00.000Z'
    });

    await enqueueOutboxEvent(null, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_OVERSTAY_DETECTED,
      recipientUserId: 'stu-1',
      bookingId: 'lb-over',
      deduplicationKey: 'lb-over',
      payload: { endTime: '2026-12-10T09:00:00.000Z' }
    });

    await processPendingNotificationEvents({ nowMs: Date.now() + 5000 });
    assert.strictEqual(stores[NOTIFICATIONS_COL].size, 1);
    const notif = Array.from(stores[NOTIFICATIONS_COL].values())[0];
    assert.strictEqual(notif.callRequired, true);
    assert.strictEqual(notif.callStatus, 'PENDING');

    // Cancel obsolete call on checkout/extend
    await cancelObsoleteCallNotifications('lb-over');
    assert.strictEqual(stores[NOTIFICATIONS_COL].get(notif.id).callStatus, 'CANCELLED');

    // Re-open pending call to test HTTP call-response API
    stores[NOTIFICATIONS_COL].get(notif.id).callStatus = 'PENDING';
    const { server, baseUrl } = await startTestServer(createApp());
    try {
      const stuToken = signToken(stores.users.get('stu-1'));
      const otherToken = signToken(stores.users.get('stu-2'));

      // Wrong user cannot respond
      const forbidRes = await fetch(`${baseUrl}/api/notifications/${notif.id}/call-response`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ACK' })
      });
      assert.strictEqual(forbidRes.status, 403);

      // Owner acknowledges
      const okRes = await fetch(`${baseUrl}/api/notifications/${notif.id}/call-response`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stuToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ACK' })
      });
      assert.strictEqual(okRes.status, 200);
      const body = await okRes.json();
      assert.strictEqual(body.notification.callStatus, 'ACCEPTED');
    } finally {
      await stopTestServer(server);
    }
  });

  it('should create, publish once with transactional guard, cancel drafts, and enforce RBAC & token masking on APIs', async () => {
    const ann = await createAnnouncement({
      title: 'Finals Hours',
      message: 'Open until midnight.',
      audience: 'STUDENTS'
    }, stores.users.get('adm-1'));

    const pub = await publishAnnouncement(ann.id, stores.users.get('adm-1'));
    assert.strictEqual(pub.deliveredCount, 2); // stu-1 and stu-2

    await assert.rejects(() => publishAnnouncement(ann.id, stores.users.get('adm-1')), /already/i);

    const draft2 = await createAnnouncement({ title: 'Draft 2', message: 'Test' }, stores.users.get('adm-1'));
    const cancelled = await cancelAnnouncement(draft2.id, stores.users.get('adm-1'));
    assert.strictEqual(cancelled.status, 'CANCELLED');

    await registerDevice('stu-1', { token: 'super-secret-device-push-token-9999', platform: 'web' });

    const { server, baseUrl } = await startTestServer(createApp());
    try {
      const stuToken = signToken(stores.users.get('stu-1'));
      const admToken = signToken(stores.users.get('adm-1'));

      // Student cannot hit admin monitoring
      const adminDenied = await fetch(`${baseUrl}/api/notifications/admin/deliveries`, {
        headers: { Authorization: `Bearer ${stuToken}` }
      });
      assert.strictEqual(adminDenied.status, 403);

      // Admin can hit monitoring
      const adminOk = await fetch(`${baseUrl}/api/notifications/admin/deliveries`, {
        headers: { Authorization: `Bearer ${admToken}` }
      });
      assert.strictEqual(adminOk.status, 200);

      // Device list masks raw token
      const devRes = await fetch(`${baseUrl}/api/notifications/devices`, {
        headers: { Authorization: `Bearer ${stuToken}` }
      });
      const devJson = await devRes.json();
      assert.strictEqual(devJson.devices.length, 1);
      assert.ok(!JSON.stringify(devJson).includes('super-secret-device-push-token-9999'));
      assert.ok(devJson.devices[0].maskedToken.startsWith('****'));

      // SSE rejects query param token without Authorization header
      const sseNoAuth = await fetch(`${baseUrl}/api/notifications/stream?token=${stuToken}`);
      assert.strictEqual(sseNoAuth.status, 401);
    } finally {
      await stopTestServer(server);
    }
  });
});
