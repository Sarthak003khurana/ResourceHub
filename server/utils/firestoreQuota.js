// ============================================
// FIRESTORE QUOTA CIRCUIT BREAKER & BACKOFF
// Prevents background workers from hammering Firestore when daily Spark
// read/write quota is exhausted (gRPC code 8 / RESOURCE_EXHAUSTED).
// ============================================

const BASE_BACKOFF_MS = 60 * 1000;      // 1 minute
const MAX_BACKOFF_MS = 10 * 60 * 1000;  // 10 minutes

const quotaState = {
  openUntilMs: 0,
  consecutiveTrips: 0,
  lastErrorAt: null,
  lastErrorMessage: null
};

function isQuotaExhaustedError(err) {
  if (!err) return false;
  if (err.code === 8 || err.status === 8) return true;
  const msg = String(err.message || err.details || '');
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg);
}

function tripQuotaCircuit(err, nowMs = Date.now()) {
  quotaState.consecutiveTrips += 1;
  const backoffMs = Math.min(
    MAX_BACKOFF_MS,
    BASE_BACKOFF_MS * Math.pow(2, Math.min(4, quotaState.consecutiveTrips - 1))
  );
  quotaState.openUntilMs = nowMs + backoffMs;
  quotaState.lastErrorAt = new Date(nowMs).toISOString();
  quotaState.lastErrorMessage = String(err?.message || err?.details || 'Quota exceeded').slice(0, 200);
  return backoffMs;
}

function isQuotaCircuitOpen(nowMs = Date.now()) {
  return quotaState.openUntilMs > nowMs;
}

function resetQuotaCircuit() {
  quotaState.openUntilMs = 0;
  quotaState.consecutiveTrips = 0;
  quotaState.lastErrorAt = null;
  quotaState.lastErrorMessage = null;
}

function getQuotaCircuitStatus(nowMs = Date.now()) {
  return {
    open: isQuotaCircuitOpen(nowMs),
    openUntil: quotaState.openUntilMs > nowMs ? new Date(quotaState.openUntilMs).toISOString() : null,
    consecutiveTrips: quotaState.consecutiveTrips,
    lastErrorAt: quotaState.lastErrorAt,
    lastErrorMessage: quotaState.lastErrorMessage
  };
}

module.exports = {
  isQuotaExhaustedError,
  tripQuotaCircuit,
  isQuotaCircuitOpen,
  resetQuotaCircuit,
  getQuotaCircuitStatus
};
