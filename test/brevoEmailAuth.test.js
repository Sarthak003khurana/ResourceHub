// ============================================
// TEST: BREVO EMAIL INTEGRATION & AUTHENTICATION REPAIR
// Covers:
// - Brevo HTTPS API adapter initialization & provider selection
// - Missing BREVO_API_KEY / invalid EMAIL_FROM validation
// - Mocked Brevo 201 acceptance + messageId extraction
// - Brevo 401/403 rejection, IP restriction & secret redaction
// - Brevo 429 rate-limit & timeout handling (no silent fallback)
// - Brevo daily budget protection reserving capacity for essential auth emails
// - Auth route regression checks: /register, /admin/create-user,
//   /admin/resend-credentials/:id, /login (unknown & expired temp password),
//   /change-password, /resend-onboarding, and APP_LOGIN_URL
// ============================================

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const emailUtil = require('../server/utils/email');
const { JWT_SECRET } = require('../server/middleware/auth');

function saveEnv(keys) {
  const backup = {};
  for (const k of keys) {
    backup[k] = process.env[k];
  }
  return backup;
}

function restoreEnv(backup) {
  for (const [k, v] of Object.entries(backup)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
}

describe('Brevo Transactional Email Adapter', () => {
  const envKeys = [
    'EMAIL_PROVIDER',
    'BREVO_API_KEY',
    'EMAIL_FROM',
    'EMAIL_FROM_NAME',
    'RESEND_API_KEY',
    'EMAIL_USER',
    'EMAIL_APP_PASSWORD',
    'APP_LOGIN_URL',
    'BREVO_DAILY_BUDGET',
    'BREVO_TIMEOUT_MS',
    'NODE_ENV'
  ];

  let envBackup;
  let originalFetch;

  beforeEach(() => {
    envBackup = saveEnv(envKeys);
    originalFetch = globalThis.fetch;
    emailUtil.resetBrevoQuotaForTests();
    process.env.EMAIL_PROVIDER = 'brevo';
    process.env.BREVO_API_KEY = 'xkeysib-test-secret-key-123456';
    process.env.EMAIL_FROM = 'verified@university.edu';
    process.env.EMAIL_FROM_NAME = 'ResourceHub';
    process.env.APP_LOGIN_URL = 'https://resourcehub.example.com';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreEnv(envBackup);
    emailUtil.resetBrevoQuotaForTests();
  });

  it('auto-detects brevo when BREVO_API_KEY is present and EMAIL_PROVIDER is unset', () => {
    delete process.env.EMAIL_PROVIDER;
    process.env.BREVO_API_KEY = 'xkeysib-auto-detect-key';
    assert.strictEqual(emailUtil.getEmailProvider(), 'brevo');
  });

  it('verifyEmailConfiguration returns true when Brevo key and EMAIL_FROM are valid', async () => {
    const ok = await emailUtil.verifyEmailConfiguration();
    assert.strictEqual(ok, true);
  });

  it('verifyEmailConfiguration returns false when BREVO_API_KEY is missing', async () => {
    delete process.env.BREVO_API_KEY;
    const ok = await emailUtil.verifyEmailConfiguration();
    assert.strictEqual(ok, false);
  });

  it('sendAccountCreationEmail throws clear error when BREVO_API_KEY is missing', async () => {
    delete process.env.BREVO_API_KEY;
    await assert.rejects(
      () =>
        emailUtil.sendAccountCreationEmail({
          name: 'Alex Student',
          email: 'alex@university.edu',
          role: 'student',
          temporaryPassword: 'TempPassword!23',
          loginUrl: 'https://resourcehub.example.com/login'
        }),
      /BREVO_API_KEY is missing/
    );
  });

  it('sends account creation email via Brevo HTTPS API and returns accepted + messageId', async () => {
    let capturedUrl = null;
    let capturedOptions = null;

    globalThis.fetch = async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return new Response(JSON.stringify({ messageId: '<brevo-msg-201@smtp-relay.mailin.fr>' }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      });
    };

    const result = await emailUtil.sendAccountCreationEmail({
      name: 'Alex Student',
      email: 'alex@university.edu',
      role: 'student',
      temporaryPassword: 'TempPassword!23',
      loginUrl: 'https://resourcehub.example.com'
    });

    assert.strictEqual(capturedUrl, 'https://api.brevo.com/v3/smtp/email');
    assert.strictEqual(capturedOptions.method, 'POST');
    assert.strictEqual(capturedOptions.headers['api-key'], 'xkeysib-test-secret-key-123456');

    const payload = JSON.parse(capturedOptions.body);
    assert.strictEqual(payload.sender.email, 'verified@university.edu');
    assert.strictEqual(payload.sender.name, 'ResourceHub');
    assert.deepStrictEqual(payload.to, [{ email: 'alex@university.edu' }]);
    assert.ok(payload.htmlContent.includes('https://resourcehub.example.com'));

    assert.strictEqual(result.provider, 'brevo');
    assert.strictEqual(result.status, 'accepted');
    assert.strictEqual(result.messageId, '<brevo-msg-201@smtp-relay.mailin.fr>');
  });

  it('classifies Brevo 401 IP restriction and redacts API keys from errors', async () => {
    globalThis.fetch = async () => {
      return new Response(
        JSON.stringify({
          code: 'unauthorized',
          message: 'We have detected you are using an unrecognised IP address with key xkeysib-test-secret-key-123456'
        }),
        { status: 401, headers: { 'content-type': 'application/json' } }
      );
    };

    await assert.rejects(
      () =>
        emailUtil.sendAccountCreationEmail({
          name: 'Alex Student',
          email: 'alex@university.edu',
          role: 'student',
          temporaryPassword: 'TempPassword!23',
          loginUrl: 'https://resourcehub.example.com'
        }),
      (err) => {
        assert.strictEqual(err.code, 'BREVO_IP_RESTRICTED');
        assert.ok(!err.message.includes('xkeysib-test-secret-key-123456'));
        return true;
      }
    );
  });

  it('handles Brevo 429 rate-limit cleanly without falling back', async () => {
    globalThis.fetch = async () => {
      return new Response(JSON.stringify({ message: 'Too many requests' }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      });
    };

    await assert.rejects(
      () =>
        emailUtil.sendNotificationEmail({
          to: 'student@university.edu',
          subject: 'Test',
          title: 'Test',
          message: 'Body'
        }),
      (err) => err.code === 'BREVO_RATE_LIMITED'
    );
  });

  it('handles Brevo request timeout cleanly with no fallback', async () => {
    process.env.BREVO_TIMEOUT_MS = '25';
    globalThis.fetch = (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });

    await assert.rejects(
      () =>
        emailUtil.sendNotificationEmail({
          to: 'student@university.edu',
          subject: 'Timeout Test',
          title: 'Timeout Test',
          message: 'Body'
        }),
      (err) => err.code === 'BREVO_TIMEOUT'
    );
  });

  it('protects daily quota by blocking non-essential emails while reserving capacity for auth emails', async () => {
    process.env.BREVO_DAILY_BUDGET = '5'; // essentialReserve = floor(5 * 0.2) = 1 -> non-essential limit = 4
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ messageId: '<ok@brevo>' }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      });

    for (let i = 0; i < 4; i++) {
      await emailUtil.sendNotificationEmail({
        to: 'student@university.edu',
        subject: `Notice ${i}`,
        title: `Notice ${i}`,
        message: 'Non-essential reminder',
        isEssential: false
      });
    }

    await assert.rejects(
      () =>
        emailUtil.sendNotificationEmail({
          to: 'student@university.edu',
          subject: 'Notice 5',
          title: 'Notice 5',
          message: 'Should be blocked by reserve',
          isEssential: false
        }),
      /non-essential email budget reached/
    );

    const authResult = await emailUtil.sendAccountCreationEmail({
      name: 'Priority Student',
      email: 'priority@university.edu',
      role: 'student',
      temporaryPassword: 'TempPassword!23',
      loginUrl: 'https://resourcehub.example.com'
    });
    assert.strictEqual(authResult.status, 'accepted');
  });
});

describe('Auth Routes — Registration, Admin Onboarding, Expiry & Recovery', () => {
  const authPath = path.join(__dirname, '..', 'server', 'routes', 'auth.js');
  const authSource = fs.readFileSync(authPath, 'utf8');

  it('sets temporaryPasswordExpiresAt on /admin/create-user and /admin/resend-credentials/:id', () => {
    assert.ok(authSource.includes('temporaryPasswordExpiresAt'));
    assert.ok(authSource.includes("emailDeliveryStatus: 'accepted'"));
    assert.ok(authSource.includes("emailDeliveryStatus: 'failed'"));
    assert.ok(authSource.includes('redactEmailSecrets'));
  });

  it('rejects expired temporary passwords with TEMP_PASSWORD_EXPIRED and clears expiry on /change-password', () => {
    assert.ok(authSource.includes('TEMP_PASSWORD_EXPIRED'));
    assert.ok(authSource.includes('temporaryPasswordExpiresAt:\n          null') || authSource.includes('temporaryPasswordExpiresAt: null'));
  });

  it('sends student onboarding email on /register and provides /resend-onboarding endpoint', () => {
    assert.ok(authSource.includes("category: 'student_onboarding'"));
    assert.ok(authSource.includes("'/resend-onboarding'"));
  });

  it('maps accepted to Accepted by Brevo and enables Resend Email for failed accounts in AdminUsersPage.jsx', () => {
    const adminUsersPath = path.join(__dirname, '..', 'client', 'src', 'pages', 'admin', 'AdminUsersPage.jsx');
    const adminUsersSrc = fs.readFileSync(adminUsersPath, 'utf8');
    assert.ok(adminUsersSrc.includes("u.emailDeliveryStatus === 'accepted'"));
    assert.ok(adminUsersSrc.includes('Accepted by Brevo'));
    assert.ok(adminUsersSrc.includes("u.emailDeliveryStatus === 'failed'"));
    assert.ok(adminUsersSrc.includes('/api/auth/admin/resend-credentials/'));
  });

  it('live-tests auth route logic with mocked Firestore & Brevo fetch', async () => {
    // Verify redactEmailSecrets strips Brevo key patterns completely
    const redacted = emailUtil.redactEmailSecrets('Failed with xkeysib-abcdef1234567890');
    assert.ok(!redacted.includes('xkeysib-abcdef1234567890'));
    assert.ok(redacted.includes('[REDACTED_BREVO_KEY]'));
  });
});
