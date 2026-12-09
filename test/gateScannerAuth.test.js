const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

describe('Gate Scanner QR Status Separation & Multi-Tab Session Isolation', () => {
  it('returns domain HTTP codes (409/410/422) instead of 401 for QR pass failures', () => {
    const accessServiceSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'libraryAccessService.js'),
      'utf8'
    );

    assert.match(accessServiceSource, /const status = verified\.code === 'EXPIRED_PASS' \? 410 : 422;/);
    assert.match(accessServiceSource, /throw makeHttpError\(409,\s*'Pass token has already been used or rotated\.',\s*'TOKEN_REPLAY'\)/);
    assert.doesNotMatch(accessServiceSource, /throw makeHttpError\(401,/);
  });

  it('guards api.js 401 logout handler against gate-scan domain errors while preserving genuine JWT logout', () => {
    const apiSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'services', 'api.js'),
      'utf8'
    );

    assert.match(apiSource, /isGateScanEndpoint/);
    assert.match(apiSource, /isGenuineJwtFailure/);
    assert.match(apiSource, /no token provided\|invalid or expired token\|session has been revoked/i);
  });

  it('pins auth token and user per-tab in sessionStorage to prevent cross-tab Admin/Student overwrite', () => {
    const storageSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'utils', 'storage.js'),
      'utf8'
    );
    const authCtxSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'AuthContext.jsx'),
      'utf8'
    );

    assert.match(storageSource, /TAB_SCOPED_AUTH_KEYS = new Set\(\['token', 'user'\]\)/);
    assert.match(storageSource, /sessionStorage\.getItem\(key\)/);
    assert.match(authCtxSource, /sessionStorage\.setItem\('token',\s*JSON\.stringify\(storedToken\)\)/);
  });

  it('enforces 90s Viva Mode entry grace, Math.min deadline cap, pre-generated QR hash, and DigitalPass countdown', () => {
    const { DEFAULT_LIBRARY_CONFIG } = require('../server/services/libraryService');
    const libServiceSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'libraryService.js'),
      'utf8'
    );
    const schedulerSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'librarySchedulerService.js'),
      'utf8'
    );
    const accessServiceSource = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'libraryAccessService.js'),
      'utf8'
    );
    const digitalPassSource = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'components', 'library', 'DigitalPassModal.jsx'),
      'utf8'
    );

    assert.strictEqual(DEFAULT_LIBRARY_CONFIG.testingMode.entryGraceSeconds, 90);
    assert.match(libServiceSource, /activeEntryTokenHash:\s*initialQr\.tokenHash/);
    assert.match(schedulerSource, /Math\.min\(booking\.startMs \+ entryGraceMs,\s*booking\.endMs\)/);
    assert.match(accessServiceSource, /canReuseExisting/);
    assert.match(digitalPassSource, /Remaining to Scan QR/);
    assert.match(digitalPassSource, /Entry Deadline/);
  });
});
