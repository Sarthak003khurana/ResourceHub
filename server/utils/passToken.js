// ============================================
// PASSTOKEN.JS - Cryptographic Digital Pass Credentials
// Generates and verifies purpose-bound QR tokens (HMAC-SHA256)
// and opaque Code 128 barcode tokens without exposing PII.
// ============================================

const crypto = require('crypto');
const { JWT_SECRET } = require('../middleware/auth');

const PASS_PREFIX = 'RH2';
const QR_TTL_SECONDS = 10 * 60; // 10 minutes short-lived rotating QR credential

function getSigningSecret() {
  if (process.env.PASS_SIGNING_SECRET) {
    return process.env.PASS_SIGNING_SECRET;
  }
  // Domain-separated derived key from JWT_SECRET when PASS_SIGNING_SECRET is not set
  return crypto.createHmac('sha256', JWT_SECRET).update('resourcehub-pass-v2').digest();
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function toBase64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input) {
  const padded = String(input)
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(input.length + ((4 - (input.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64').toString('utf-8');
}

function signPayload(encodedPayload) {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Generates a short-lived, purpose-bound QR credential:
 * RH2.<base64url(payload)>.<hmacSig>
 * Contains NO raw userId, email, password, or JWT.
 */
function createQrPassToken({ bookingId, passId, purpose, ttlSeconds = QR_TTL_SECONDS, nowMs = Date.now() }) {
  if (purpose !== 'ENTRY' && purpose !== 'EXIT') {
    throw new Error('Invalid pass purpose');
  }
  const jti = crypto.randomBytes(12).toString('hex');
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const payload = {
    v: 2,
    jti,
    bid: bookingId,
    pid: passId,
    pur: purpose,
    exp
  };
  const encoded = toBase64Url(JSON.stringify(payload));
  const sig = signPayload(encoded);
  const token = `${PASS_PREFIX}.${encoded}.${sig}`;
  return {
    token,
    jti,
    tokenHash: sha256Hex(token),
    expiresAt: new Date(exp * 1000).toISOString(),
    exp
  };
}

/**
 * Verifies a QR credential signature, structure, purpose, and expiry.
 */
function verifyQrPassToken(token, expectedPurpose, nowMs = Date.now()) {
  if (!token || typeof token !== 'string') {
    return { valid: false, code: 'INVALID_PASS', message: 'Pass credential is missing.' };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== PASS_PREFIX) {
    return { valid: false, code: 'INVALID_PASS', message: 'Unrecognized pass format.' };
  }

  const [, encoded, providedSig] = parts;
  const expectedSig = signPayload(encoded);
  const sigBufA = Buffer.from(providedSig);
  const sigBufB = Buffer.from(expectedSig);
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, code: 'FORGED_PASS', message: 'Invalid pass signature.' };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(encoded));
  } catch {
    return { valid: false, code: 'INVALID_PASS', message: 'Malformed pass payload.' };
  }

  if (!payload || payload.v !== 2 || !payload.bid || !payload.jti || !payload.pur || !payload.exp) {
    return { valid: false, code: 'INVALID_PASS', message: 'Incomplete pass claims.' };
  }

  if (expectedPurpose && payload.pur !== expectedPurpose) {
    return {
      valid: false,
      code: 'WRONG_PASS_PURPOSE',
      message: `This credential is for ${payload.pur} and cannot be used for ${expectedPurpose}.`
    };
  }

  if (Math.floor(nowMs / 1000) > payload.exp) {
    return {
      valid: false,
      code: 'EXPIRED_PASS',
      message: 'Digital pass has expired. Please refresh the pass on your device.'
    };
  }

  return {
    valid: true,
    payload,
    tokenHash: sha256Hex(token.trim())
  };
}

/**
 * Generates an opaque Code 128 compatible barcode string: RH-<12 hex chars>
 */
function createBarcodeCredential() {
  const code = `RH-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  return {
    code,
    codeHash: sha256Hex(code)
  };
}

module.exports = {
  QR_TTL_SECONDS,
  sha256Hex,
  createQrPassToken,
  verifyQrPassToken,
  createBarcodeCredential
};
