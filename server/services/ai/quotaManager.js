// ============================================
// QUOTAMANAGER.JS - Stage 2G Hardened Quota & Status Accounting
// Counts every actual provider call (including tool follow-ups,
// retries & fallbacks), enforces configurable daily & RPM limits,
// and exposes 5-state AI availability without consuming quota.
// ============================================

const { getRepositoryCollection } = require('../unifiedRepository');

const QUOTA_COL = 'ai_quota_state';
const USER_WINDOW_MS = 10 * 60 * 1000;
const CONFIRM_RPM_WINDOW_MS = 60 * 1000;
const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BREAKER_COOLDOWN_MS = 60 * 1000;

function getQuotaLimits() {
  return {
    dailyBudget: Math.max(1, Number(process.env.GEMINI_DAILY_BUDGET || 500)),
    rpmLimit: Math.max(1, Number(process.env.GEMINI_RPM_LIMIT || 15)),
    userWindowLimit: Math.max(1, Number(process.env.GEMINI_USER_WINDOW_LIMIT || 20))
  };
}

const userWindows = new Map();
let projectDayKey = '';
let projectDayProviderCalls = 0;
let rpmTimestamps = [];

const circuit = {
  consecutiveFailures: 0,
  openUntilMs: 0
};

const metrics = {
  requestCount: 0,
  providerCallCount: 0,
  successCount: 0,
  failureCount: 0,
  rateLimitedCount: 0,
  fallbackCount: 0,
  toolExecutionCounts: {},
  totalLatencyMs: 0,
  lastErrorCategory: null,
  lastErrorAt: null,
  lastSuccessAt: null,
  estimatedTotalTokens: 0
};

function currentDayKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function pruneRpm(nowMs) {
  const cutoff = nowMs - CONFIRM_RPM_WINDOW_MS;
  rpmTimestamps = rpmTimestamps.filter((ts) => ts > cutoff);
}

function checkAndConsumeUserQuota(userId, nowMs = Date.now()) {
  const { dailyBudget, userWindowLimit } = getQuotaLimits();
  const day = currentDayKey(nowMs);
  if (projectDayKey !== day) {
    projectDayKey = day;
    projectDayProviderCalls = 0;
  }

  if (projectDayProviderCalls >= dailyBudget) {
    metrics.rateLimitedCount += 1;
    const err = new Error('Daily AI assistant request budget reached. Deterministic quick actions remain available.');
    err.statusCode = 429;
    err.code = 'AI_PROJECT_BUDGET_EXCEEDED';
    throw err;
  }

  const entry = userWindows.get(userId) || { windowStartMs: nowMs, count: 0 };
  if (nowMs - entry.windowStartMs > USER_WINDOW_MS) {
    entry.windowStartMs = nowMs;
    entry.count = 0;
  }

  if (entry.count >= userWindowLimit) {
    metrics.rateLimitedCount += 1;
    const err = new Error('Too many assistant requests. Please wait a few minutes or use quick actions.');
    err.statusCode = 429;
    err.code = 'AI_USER_RATE_LIMITED';
    throw err;
  }

  entry.count += 1;
  userWindows.set(userId, entry);
}

/**
 * Counts every actual provider HTTP call (initial, tool follow-up, retry, fallback).
 */
function consumeProviderCallBudget(nowMs = Date.now()) {
  const { dailyBudget, rpmLimit } = getQuotaLimits();
  const day = currentDayKey(nowMs);
  if (projectDayKey !== day) {
    projectDayKey = day;
    projectDayProviderCalls = 0;
  }

  if (projectDayProviderCalls >= dailyBudget) {
    metrics.rateLimitedCount += 1;
    const err = new Error('Daily Gemini provider call budget reached.');
    err.status = 429;
    err.code = 'AI_PROJECT_BUDGET_EXCEEDED';
    throw err;
  }

  pruneRpm(nowMs);
  if (rpmTimestamps.length >= rpmLimit) {
    metrics.rateLimitedCount += 1;
    const err = new Error('Gemini requests-per-minute limit reached. Degrading to deterministic fallback.');
    err.status = 429;
    err.code = 'AI_RPM_LIMITED';
    throw err;
  }

  rpmTimestamps.push(nowMs);
  projectDayProviderCalls += 1;
  metrics.providerCallCount += 1;

  try {
    getRepositoryCollection(QUOTA_COL).doc(`daily_${day}`).set(
      { day, providerCalls: projectDayProviderCalls, updatedAt: new Date(nowMs).toISOString() },
      { merge: true }
    ).catch(() => {});
  } catch {
    // non-fatal persistence
  }
}

async function hydrateDailyQuota(nowMs = Date.now()) {
  const day = currentDayKey(nowMs);
  try {
    const doc = await getRepositoryCollection(QUOTA_COL).doc(`daily_${day}`).get();
    if (doc.exists) {
      const persisted = Number(doc.data().providerCalls || 0);
      if (projectDayKey !== day) {
        projectDayKey = day;
        projectDayProviderCalls = persisted;
      } else {
        projectDayProviderCalls = Math.max(projectDayProviderCalls, persisted);
      }
    }
  } catch {
    // non-fatal
  }
  return projectDayProviderCalls;
}

function isCircuitOpen(nowMs = Date.now()) {
  return circuit.openUntilMs > nowMs;
}

function recordProviderSuccess({ latencyMs = 0, tokens = 0, nowMs = Date.now() } = {}) {
  circuit.consecutiveFailures = 0;
  circuit.openUntilMs = 0;
  metrics.successCount += 1;
  metrics.lastSuccessAt = new Date(nowMs).toISOString();
  metrics.totalLatencyMs += Number(latencyMs || 0);
  metrics.estimatedTotalTokens += Number(tokens || 0);
}

function recordProviderFailure(category = 'PROVIDER_ERROR', nowMs = Date.now()) {
  metrics.failureCount += 1;
  metrics.lastErrorCategory = category;
  metrics.lastErrorAt = new Date(nowMs).toISOString();
  circuit.consecutiveFailures += 1;
  if (circuit.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
    circuit.openUntilMs = nowMs + CIRCUIT_BREAKER_COOLDOWN_MS;
  }
}

function recordRequestStart() {
  metrics.requestCount += 1;
}

function recordFallbackUse() {
  metrics.fallbackCount += 1;
}

function recordToolExecution(toolName) {
  metrics.toolExecutionCounts[toolName] = (metrics.toolExecutionCounts[toolName] || 0) + 1;
}

/**
 * Computes accurate 5-state AI availability without making a live quota-consuming probe.
 */
function getAiAvailabilityStatus(geminiCfg, nowMs = Date.now()) {
  if (!geminiCfg.isConfigured) {
    return { status: 'UNAVAILABLE', label: 'Provider Unavailable', available: false };
  }
  if (isCircuitOpen(nowMs)) {
    return { status: 'FALLBACK_ACTIVE', label: 'Deterministic Fallback Active', available: false };
  }
  const { dailyBudget, rpmLimit } = getQuotaLimits();
  pruneRpm(nowMs);
  if (projectDayProviderCalls >= dailyBudget || rpmTimestamps.length >= rpmLimit || metrics.lastErrorCategory === 'RATE_LIMITED') {
    return { status: 'RATE_LIMITED', label: 'Temporarily Rate-Limited', available: false };
  }
  if (metrics.lastSuccessAt) {
    return { status: 'AVAILABLE', label: 'Available', available: true };
  }
  return { status: 'NOT_VERIFIED', label: 'Configured (Not Yet Verified)', available: true };
}

function getAdminAiHealth(geminiCfg) {
  const completed = metrics.successCount;
  const limits = getQuotaLimits();
  const availability = getAiAvailabilityStatus(geminiCfg);
  return {
    provider: geminiCfg.provider,
    configured: geminiCfg.isConfigured,
    status: availability.status,
    statusLabel: availability.label,
    primaryModel: geminiCfg.primaryModel,
    fallbackModel: geminiCfg.fallbackModel,
    circuitBreakerOpen: isCircuitOpen(),
    singleInstanceNote: 'Quota counters are tracked per server instance; use Google AI Studio for authoritative project billing/quota.',
    metrics: {
      requestCount: metrics.requestCount,
      providerCallCount: metrics.providerCallCount,
      successCount: metrics.successCount,
      failureCount: metrics.failureCount,
      rateLimitedCount: metrics.rateLimitedCount,
      fallbackCount: metrics.fallbackCount,
      averageLatencyMs: completed > 0 ? Math.round(metrics.totalLatencyMs / completed) : 0,
      toolExecutionCounts: { ...metrics.toolExecutionCounts },
      lastErrorCategory: metrics.lastErrorCategory,
      lastErrorAt: metrics.lastErrorAt,
      lastSuccessAt: metrics.lastSuccessAt,
      estimatedTotalTokens: metrics.estimatedTotalTokens,
      projectProviderCallsToday: projectDayProviderCalls,
      projectDailyBudget: limits.dailyBudget,
      rpmLimit: limits.rpmLimit
    }
  };
}

function resetQuotaState() {
  userWindows.clear();
  projectDayKey = '';
  projectDayProviderCalls = 0;
  rpmTimestamps = [];
  circuit.consecutiveFailures = 0;
  circuit.openUntilMs = 0;
  metrics.requestCount = 0;
  metrics.providerCallCount = 0;
  metrics.successCount = 0;
  metrics.failureCount = 0;
  metrics.rateLimitedCount = 0;
  metrics.fallbackCount = 0;
  metrics.toolExecutionCounts = {};
  metrics.totalLatencyMs = 0;
  metrics.lastErrorCategory = null;
  metrics.lastErrorAt = null;
  metrics.lastSuccessAt = null;
  metrics.estimatedTotalTokens = 0;
}

module.exports = {
  QUOTA_COL,
  getQuotaLimits,
  hydrateDailyQuota,
  checkAndConsumeUserQuota,
  consumeProviderCallBudget,
  isCircuitOpen,
  recordRequestStart,
  recordProviderSuccess,
  recordProviderFailure,
  recordFallbackUse,
  recordToolExecution,
  getAiAvailabilityStatus,
  getAdminAiHealth,
  resetQuotaState
};
