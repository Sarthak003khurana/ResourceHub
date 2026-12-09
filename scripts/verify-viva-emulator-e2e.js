// ============================================
// VERIFY-VIVA-EMULATOR-E2E.JS
// Real HTTP + Local Firestore Emulator End-to-End Verification for:
// - Phase 2 Test A: Rapid reservations (Book Now, +1m, +2m, 2m duration)
// - Phase 2 Test B: Live seat vacancy (2500 -> 2499 -> inside 1 -> 2500 + cancel + dup scan)
// - Phase 2 Test C: Automated overstay simulated voice call + ACK + checkout cleanup
// - Phase 3: Auth, Library, Books, Equipment, Notifications, AI, and Admin smoke tests
// ============================================

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'resourcehub-viva-local';
process.env.PORT = process.env.PORT || '5055';

require('dotenv').config();
const assert = require('node:assert');

// Start actual Express server against local Firestore Emulator
require('../server/server');

const { runDueJobs } = require('../server/services/librarySchedulerService');
const { processPendingNotificationEvents } = require('../server/services/notificationDeliveryService');

const BASE = `http://127.0.0.1:${process.env.PORT}`;

async function api(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function run() {
  // Wait briefly for Express listener
  await new Promise((r) => setTimeout(r, 1200));

  console.log('\n=== PHASE 2 & 3 LIVE EMULATOR VERIFICATION ===');

  // 1. Health & Auth
  const health = await api('/api/health');
  assert.strictEqual(health.status, 200, 'Health endpoint should return 200');

  const adminLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'viva-admin@resourcehub.local', password: 'VivaAdmin!234' }
  });
  assert.strictEqual(adminLogin.status, 200, 'Admin login must succeed');
  const adminToken = adminLogin.data.token;

  const studentLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'viva-student@resourcehub.local', password: 'VivaStudent!234' }
  });
  assert.strictEqual(studentLogin.status, 200, 'Student login must succeed');
  const studentToken = studentLogin.data.token;

  // RBAC check: student cannot update admin config
  const forbiddenCfg = await api('/api/library/admin/config', {
    method: 'PUT',
    token: studentToken,
    body: { testingMode: { enabled: false } }
  });
  assert.strictEqual(forbiddenCfg.status, 403, 'Student must be rejected from admin config');

  // Admin enables Viva Mode for viva-student-demo with 10s overstay grace
  const cfgRes = await api('/api/library/admin/config', {
    method: 'PUT',
    token: adminToken,
    body: {
      testingMode: {
        enabled: true,
        overstayGraceSeconds: 10,
        allowedUserIds: ['viva-student-demo']
      }
    }
  });
  assert.strictEqual(cfgRes.status, 200, 'Admin config update must succeed');
  console.log('✓ Auth + RBAC + Admin Viva Mode config verified');

  // 2. Test A & B: Initial vacancy 2500 -> +1m booking -> cancel restores 2500 -> +2m booking -> cancel -> Book Now 2m
  const live0 = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(live0.data.totalCapacity, 2500);
  assert.strictEqual(live0.data.remainingBookableCapacity, 2500);
  assert.strictEqual(live0.data.reservedNotArrived, 0);
  assert.strictEqual(live0.data.recordedPhysicalOccupancy, 0);

  const bookIn1 = await api('/api/library/bookings', {
    method: 'POST',
    token: studentToken,
    body: { isRapidTest: true, startInMinutes: 1, durationMinutes: 2 }
  });
  assert.strictEqual(bookIn1.status, 201, `Start in 1m failed: ${JSON.stringify(bookIn1.data)}`);
  assert.strictEqual(bookIn1.data.booking.durationMinutes, 2);

  const liveAfter1m = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(liveAfter1m.data.remainingBookableCapacity, 2499);
  assert.strictEqual(liveAfter1m.data.reservedNotArrived, 1);

  const cancel1 = await api(`/api/library/bookings/${bookIn1.data.booking.id}/cancel`, {
    method: 'POST',
    token: studentToken,
    body: { reason: 'Testing cancellation restoration' }
  });
  assert.strictEqual(cancel1.status, 200);

  const liveAfterCancel = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(liveAfterCancel.data.remainingBookableCapacity, 2500);
  assert.strictEqual(liveAfterCancel.data.reservedNotArrived, 0);

  const bookIn2 = await api('/api/library/bookings', {
    method: 'POST',
    token: studentToken,
    body: { isRapidTest: true, startInMinutes: 2, durationMinutes: 2 }
  });
  assert.strictEqual(bookIn2.status, 201);
  await api(`/api/library/bookings/${bookIn2.data.booking.id}/cancel`, {
    method: 'POST',
    token: studentToken,
    body: { reason: 'Cleanup before Book Now' }
  });

  // Book Now 2-min session
  const bookNow = await api('/api/library/bookings', {
    method: 'POST',
    token: studentToken,
    body: { isRapidTest: true, bookNow: true, durationMinutes: 2 }
  });
  assert.strictEqual(bookNow.status, 201);
  const bookingId = bookNow.data.booking.id;
  console.log('✓ Test A (+1m, +2m, Book Now 2m, Cancel restoration) verified');

  // Generate QR pass + Check in via scanner endpoint
  const passRes = await api(`/api/library/bookings/${bookingId}/pass`, { token: studentToken });
  assert.strictEqual(passRes.status, 200);
  const qrToken = passRes.data.pass?.qr?.token;
  assert.ok(qrToken, `QR credential must be issued: ${JSON.stringify(passRes.data)}`);

  const scanIn = await api('/api/library/access/check-in', {
    method: 'POST',
    token: adminToken,
    body: { method: 'QR', credential: qrToken, gateId: 'VIVA-GATE-1' }
  });
  assert.strictEqual(scanIn.status, 200, `Check-in failed: ${JSON.stringify(scanIn.data)}`);

  // Duplicate check-in must be rejected
  const dupIn = await api('/api/library/access/check-in', {
    method: 'POST',
    token: adminToken,
    body: { method: 'QR', credential: qrToken, gateId: 'VIVA-GATE-1' }
  });
  assert.ok(dupIn.status >= 400, 'Duplicate check-in must be rejected');

  const liveInside = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(liveInside.data.remainingBookableCapacity, 2499);
  assert.strictEqual(liveInside.data.reservedNotArrived, 0);
  assert.strictEqual(liveInside.data.recordedPhysicalOccupancy, 1);

  // Test C: Advance scheduler clock past 2m + 10s overstay grace
  const tOverstay = bookNow.data.booking.endMs + 11000;
  const schedOut = await runDueJobs({ nowMs: tOverstay });
  const delivOut = await processPendingNotificationEvents({ nowMs: tOverstay });
  console.log('Scheduler:', schedOut, 'Delivery:', delivOut);

  const notifs = await api('/api/notifications?limit=20', { token: studentToken });
  assert.strictEqual(notifs.status, 200);
  const callNotif = (notifs.data.notifications || []).find((n) => n.callRequired && n.relatedBookingId === bookingId);
  assert.ok(callNotif, `Automated simulated call notification must be created (got ${JSON.stringify(notifs.data)})`);
  assert.strictEqual(
    callNotif.message,
    'Your ResourceHub library session has expired. Please extend your session or check out of the library.'
  );

  // Acknowledge simulated call
  const ackRes = await api(`/api/notifications/${callNotif.id}/call-response`, {
    method: 'POST',
    token: studentToken,
    body: { action: 'ACK' }
  });
  assert.strictEqual(ackRes.status, 200);

  // Overstay live occupancy still 1
  const liveOverstay = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(liveOverstay.data.recordedPhysicalOccupancy, 1);
  assert.strictEqual(liveOverstay.data.overstayingOccupants, 1);

  // Fetch fresh EXIT QR pass & scan exit -> restores 2500 available, 0 inside, 0 overstay
  const passOutRes = await api(`/api/library/bookings/${bookingId}/pass`, { token: studentToken });
  assert.strictEqual(passOutRes.status, 200);
  const exitQrToken = passOutRes.data.pass?.qr?.token;
  assert.ok(exitQrToken, 'Exit QR credential must be issued');

  const scanOut = await api('/api/library/access/check-out', {
    method: 'POST',
    token: adminToken,
    body: { method: 'QR', credential: exitQrToken, gateId: 'VIVA-EXIT-1' }
  });
  assert.strictEqual(scanOut.status, 200, `Check-out failed: ${JSON.stringify(scanOut.data)}`);

  // Duplicate checkout rejected
  const dupOut = await api('/api/library/access/check-out', {
    method: 'POST',
    token: adminToken,
    body: { method: 'QR', credential: exitQrToken, gateId: 'VIVA-EXIT-1' }
  });
  assert.ok(dupOut.status >= 400, 'Duplicate check-out must be rejected');

  const liveFinal = await api('/api/library/live', { token: studentToken });
  assert.strictEqual(liveFinal.data.remainingBookableCapacity, 2500);
  assert.strictEqual(liveFinal.data.recordedPhysicalOccupancy, 0);
  assert.strictEqual(liveFinal.data.overstayingOccupants, 0);
  console.log('✓ Test B & C (Live Vacancy 2500->2499->1->2500, QR scan, 10s overstay call, ACK, checkout) verified');

  // Phase 3 Smoke Checks across Items (Books & Equipment), Reservations, Fines, Admin, Gemini AI
  const items = await api('/api/items', { token: studentToken });
  assert.strictEqual(items.status, 200);

  const reservations = await api('/api/reservations', { token: studentToken });
  assert.strictEqual(reservations.status, 200);

  const fines = await api('/api/fines', { token: studentToken });
  assert.strictEqual(fines.status, 200);

  const overview = await api('/api/library/admin/overview', { token: adminToken });
  assert.strictEqual(overview.status, 200);

  const aiRes = await api('/api/assistant/chat', {
    method: 'POST',
    token: studentToken,
    body: { message: 'What is the current library capacity and availability?' }
  });
  assert.strictEqual(aiRes.status, 200, `AI chat failed: ${JSON.stringify(aiRes.data)}`);

  console.log('✓ Phase 3 Smoke Tests (Items, Reservations, Fines, Admin Overview, Gemini AI) verified');
  console.log('ALL LIVE EMULATOR E2E CHECKS PASSED!\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('✕ LIVE EMULATOR E2E FAILED:', err);
  process.exit(1);
});
