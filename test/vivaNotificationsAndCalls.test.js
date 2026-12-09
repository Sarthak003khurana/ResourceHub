const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

describe('Viva Mode Automatic Notifications & Simulated Call Regression Suite', () => {
  it('wires rescheduleScheduler and rescheduleDeliveryWorker and guards test environments', () => {
    const schedSrc = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'librarySchedulerService.js'),
      'utf8'
    );
    const deliverySrc = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'notificationDeliveryService.js'),
      'utf8'
    );

    assert.match(schedSrc, /function rescheduleScheduler\(intervalMs/);
    assert.match(schedSrc, /NODE_TEST_CONTEXT/);
    assert.match(deliverySrc, /function rescheduleDeliveryWorker\(intervalMs/);
    assert.match(deliverySrc, /NODE_TEST_CONTEXT/);
  });

  it('auto-boosts scheduler and delivery worker intervals when creating a rapid test booking', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'libraryService.js'),
      'utf8'
    );
    assert.match(src, /result\.booking\?\.isRapidTest/);
    assert.match(src, /rescheduleScheduler\(fastIntervalMs\)/);
    assert.match(src, /rescheduleDeliveryWorker\(fastIntervalMs\)/);
  });

  it('displays live toasts, refreshes library views, and auto-dismisses pending calls on checkout/extension', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'NotificationContext.jsx'),
      'utf8'
    );
    assert.match(src, /useToast/);
    assert.match(src, /notif\.eventType \|\| notif\.type/);
    assert.match(src, /LIBRARY_CHECKED_OUT/);
    assert.match(src, /LIBRARY_SESSION_EXTENDED/);
    assert.match(src, /setPendingCall/);
    assert.match(src, /setLibraryEventVersion/);
    assert.match(src, /\}, \[userId, token\]\);/);
    assert.match(src, /Math\.pow\(2, retryAttempt\)/);
  });

  it('memoizes ToastContext and AuthContext values to prevent SSE reconnect and re-render loops', () => {
    const toastSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'ToastContext.jsx'),
      'utf8'
    );
    const authSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'context', 'AuthContext.jsx'),
      'utf8'
    );
    assert.match(toastSrc, /const contextValue = useMemo/);
    assert.match(authSrc, /const value = useMemo/);
    assert.match(authSrc, /\(prev\.tokenVersion \?\? 0\) === \(fresh\.tokenVersion \?\? 0\)/);
  });

  it('filters expected ZXing frame misses and stabilizes CameraScanner lifecycle', () => {
    const camSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'components', 'common', 'CameraScanner.jsx'),
      'utf8'
    );
    assert.match(camSrc, /onScanRef\.current = onScan/);
    assert.match(camSrc, /DecodeHintType\.POSSIBLE_FORMATS/);
    assert.match(camSrc, /delayBetweenScanAttempts:\s*250/);
    assert.match(camSrc, /isExpectedFrameMiss/);
    assert.match(camSrc, /\}, \[active, selectedDeviceId, cooldownMs\]\);/);
  });

  it('handles browser audio autoplay unlock, repeating ringtone loop, and exact overstay voice prompt', () => {
    const src = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'client',
        'src',
        'components',
        'notifications',
        'SimulatedCallOverlay.jsx'
      ),
      'utf8'
    );
    assert.match(src, /pointerdown/);
    assert.match(src, /ctx\.resume\(\)/);
    assert.match(src, /ringIntervalRef\.current = setInterval/);
    assert.match(src, /Enable Audio Alerts & Play/);
    assert.match(
      src,
      /Your ResourceHub library session has expired\. Please extend your session or check out of the library\./
    );
  });
});
