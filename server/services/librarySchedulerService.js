// ============================================
// LIBRARYSCHEDULERSERVICE.JS - Stage 2C Persistent Background Scheduler
// Distributed-lease Firestore job queue for NO_SHOW_CHECK, SESSION_END,
// OVERSTAY_CHECK, reminders, and WAITLIST_OFFER_EXPIRY.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection, runUnifiedTransaction } = require('./unifiedRepository');
const { getActiveDb, handlePrimaryFailure } = require('./databaseRouter');

const JOBS_COLLECTION = 'library_jobs';
const LEASE_DURATION_MS = 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 5;

const JOB_TYPES = Object.freeze({
  NO_SHOW_CHECK: 'NO_SHOW_CHECK',
  SESSION_ENDING_15_MIN: 'SESSION_ENDING_15_MIN',
  SESSION_ENDING_5_MIN: 'SESSION_ENDING_5_MIN',
  SESSION_END: 'SESSION_END',
  OVERSTAY_CHECK: 'OVERSTAY_CHECK',
  WAITLIST_OFFER_EXPIRY: 'WAITLIST_OFFER_EXPIRY',
  CAPACITY_RECONCILIATION: 'CAPACITY_RECONCILIATION'
});

const JOB_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
  DEAD_LETTER: 'DEAD_LETTER'
});

const WORKER_ID = `worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
let pollTimer = null;
let lastRunAt = null;
let isRunningCycle = false;

// Registered job handlers (populated by librarySessionService to avoid circular require)
const jobHandlers = new Map();

function registerJobHandler(jobType, handlerFn) {
  jobHandlers.set(jobType, handlerFn);
}

function buildJobId(jobType, entityId, revision = 0) {
  return `${jobType}__${entityId}__r${revision}`;
}

/**
 * Schedules a persistent job inside a Firestore transaction (or standalone).
 */
async function scheduleJob(
  transaction,
  {
    jobType,
    bookingId = null,
    waitlistId = null,
    libraryId = 'main-library',
    scheduledAtMs,
    revision = 0,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    nowMs = Date.now()
  }
) {
  const entityId = bookingId || waitlistId || libraryId;
  const id = buildJobId(jobType, entityId, revision);
  const ref = getRepositoryCollection(JOBS_COLLECTION, {
    forceDb: transaction?._db,
    session: transaction?._session || null
  }).doc(id);
  const nowIso = new Date(nowMs).toISOString();

  const jobDoc = {
    id,
    jobType,
    bookingId,
    waitlistId,
    libraryId,
    scheduledAtMs,
    scheduledAt: new Date(scheduledAtMs).toISOString(),
    revision,
    status: JOB_STATUSES.PENDING,
    attemptCount: 0,
    maxAttempts,
    leaseOwner: null,
    leaseExpiresAtMs: null,
    lastExecutedAt: null,
    lastError: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  if (transaction) {
    transaction.set(ref, jobDoc);
  } else {
    await ref.set(jobDoc);
  }
  return jobDoc;
}

/**
 * Schedules all lifecycle jobs for a newly created booking.
 */
async function scheduleBookingLifecycleJobs(transaction, booking, config, nowMs = Date.now()) {
  const revision = booking.lifecycleRevision || 0;
  const entryGraceMs = booking.isRapidTest && booking.testPolicySnapshot
    ? Number(booking.testPolicySnapshot.entryGraceSeconds ?? 90) * 1000
    : (config.entryGraceMinutes ?? 15) * 60000;
  const noShowAtMs = Math.min(booking.startMs + entryGraceMs, booking.endMs);

  await scheduleJob(transaction, {
    jobType: JOB_TYPES.NO_SHOW_CHECK,
    bookingId: booking.id,
    libraryId: booking.libraryId,
    scheduledAtMs: noShowAtMs,
    revision,
    nowMs
  });

  await scheduleSessionEndJobs(transaction, booking, config, nowMs);
}

/**
 * Schedules session reminder, end, and overstay jobs for an active/extended booking.
 */
async function scheduleSessionEndJobs(transaction, booking, config, nowMs = Date.now()) {
  const revision = booking.lifecycleRevision || 0;
  const isRapid = Boolean(booking.isRapidTest && booking.testPolicySnapshot);
  const firstRemMs = isRapid
    ? Number(booking.testPolicySnapshot.firstReminderSecondsBeforeEnd ?? 60) * 1000
    : 15 * 60000;
  const finalRemMs = isRapid
    ? Number(booking.testPolicySnapshot.finalReminderSecondsBeforeEnd ?? 30) * 1000
    : 5 * 60000;
  const overstayGraceMs = isRapid
    ? Number(booking.testPolicySnapshot.overstayGraceSeconds ?? 15) * 1000
    : (config.overstayGraceMinutes ?? 10) * 60000;

  const rem15Ms = booking.endMs - firstRemMs;
  const rem5Ms = booking.endMs - finalRemMs;
  const overstayMs = booking.endMs + overstayGraceMs;

  if (rem15Ms > nowMs) {
    await scheduleJob(transaction, {
      jobType: JOB_TYPES.SESSION_ENDING_15_MIN,
      bookingId: booking.id,
      libraryId: booking.libraryId,
      scheduledAtMs: rem15Ms,
      revision,
      nowMs
    });
  }

  if (rem5Ms > nowMs) {
    await scheduleJob(transaction, {
      jobType: JOB_TYPES.SESSION_ENDING_5_MIN,
      bookingId: booking.id,
      libraryId: booking.libraryId,
      scheduledAtMs: rem5Ms,
      revision,
      nowMs
    });
  }

  await scheduleJob(transaction, {
    jobType: JOB_TYPES.SESSION_END,
    bookingId: booking.id,
    libraryId: booking.libraryId,
    scheduledAtMs: booking.endMs,
    revision,
    nowMs
  });

  await scheduleJob(transaction, {
    jobType: JOB_TYPES.OVERSTAY_CHECK,
    bookingId: booking.id,
    libraryId: booking.libraryId,
    scheduledAtMs: overstayMs,
    revision,
    nowMs
  });
}

/**
 * Atomically claims a due PENDING job (or an expired PROCESSING lease).
 */
async function claimJob(jobId, nowMs = Date.now(), workerId = WORKER_ID) {
  const jobRef = getRepositoryCollection(JOBS_COLLECTION).doc(jobId);

  return runUnifiedTransaction(async (transaction) => {
    const snap = await transaction.get(jobRef);
    if (!snap.exists) return null;
    const job = snap.data();

    const isDuePending =
      job.status === JOB_STATUSES.PENDING && job.scheduledAtMs <= nowMs;
    const isExpiredLease =
      job.status === JOB_STATUSES.PROCESSING &&
      typeof job.leaseExpiresAtMs === 'number' &&
      job.leaseExpiresAtMs <= nowMs;

    if (!isDuePending && !isExpiredLease) {
      return null;
    }

    const nextAttempts = Number(job.attemptCount || 0) + 1;
    const nowIso = new Date(nowMs).toISOString();
    const patch = {
      status: JOB_STATUSES.PROCESSING,
      attemptCount: nextAttempts,
      leaseOwner: workerId,
      leaseExpiresAtMs: nowMs + LEASE_DURATION_MS,
      lastExecutedAt: nowIso,
      updatedAt: nowIso
    };
    transaction.update(jobRef, patch);
    return { ...job, ...patch };
  });
}

/**
 * Processes due jobs using indexed PENDING queries and expired-lease recovery.
 */
async function runDueJobs({ nowMs = Date.now(), limit = 25, workerId = WORKER_ID } = {}) {
  const jobsCol = getRepositoryCollection(JOBS_COLLECTION);

  // Fetch PENDING due jobs (use composite index when deployed; fallback to single-field query if not yet indexed)
  let pendingSnap;
  try {
    pendingSnap = await jobsCol
      .where('status', '==', JOB_STATUSES.PENDING)
      .where('scheduledAtMs', '<=', nowMs)
      .limit(limit)
      .get();
  } catch (idxErr) {
    if (idxErr?.code === 9 || /FAILED_PRECONDITION|index/i.test(idxErr?.message || '')) {
      pendingSnap = await jobsCol
        .where('status', '==', JOB_STATUSES.PENDING)
        .limit(Math.max(limit * 4, 100))
        .get();
    } else {
      throw idxErr;
    }
  }

  // Also check PROCESSING jobs with expired leases
  const processingSnap = await jobsCol
    .where('status', '==', JOB_STATUSES.PROCESSING)
    .limit(limit)
    .get();

  const candidateIds = new Set();
  for (const d of pendingSnap.docs) {
    if ((d.data().scheduledAtMs || 0) <= nowMs) candidateIds.add(d.id);
  }
  for (const d of processingSnap.docs) {
    const data = d.data();
    if (typeof data.leaseExpiresAtMs === 'number' && data.leaseExpiresAtMs <= nowMs) {
      candidateIds.add(d.id);
    }
  }

  let processed = 0;
  let completed = 0;
  let failed = 0;
  let deadLettered = 0;

  for (const jobId of candidateIds) {
    const claimed = await claimJob(jobId, nowMs, workerId);
    if (!claimed) continue;
    processed += 1;

    const jobRef = jobsCol.doc(jobId);
    const handler = jobHandlers.get(claimed.jobType);

    if (!handler) {
      await jobRef.update({
        status: JOB_STATUSES.DEAD_LETTER,
        lastError: `No handler registered for ${claimed.jobType}`,
        leaseOwner: null,
        leaseExpiresAtMs: null,
        updatedAt: new Date(nowMs).toISOString()
      });
      deadLettered += 1;
      continue;
    }

    try {
      const outcome = await handler(claimed, nowMs);
      const nextStatus = outcome?.cancelled ? JOB_STATUSES.CANCELLED : JOB_STATUSES.COMPLETED;
      await jobRef.update({
        status: nextStatus,
        leaseOwner: null,
        leaseExpiresAtMs: null,
        lastError: null,
        updatedAt: new Date(nowMs).toISOString()
      });
      completed += 1;
    } catch (err) {
      const maxAttempts = claimed.maxAttempts || DEFAULT_MAX_ATTEMPTS;
      const exhausted = claimed.attemptCount >= maxAttempts;
      await jobRef.update({
        status: exhausted ? JOB_STATUSES.DEAD_LETTER : JOB_STATUSES.PENDING,
        scheduledAtMs: exhausted ? claimed.scheduledAtMs : nowMs + Math.min(60000, claimed.attemptCount * 10000),
        leaseOwner: null,
        leaseExpiresAtMs: null,
        lastError: err.message || 'Unknown job execution error',
        updatedAt: new Date(nowMs).toISOString()
      });
      if (exhausted) deadLettered += 1;
      else failed += 1;
    }
  }

  lastRunAt = new Date(nowMs).toISOString();
  return { processed, completed, failed, deadLettered, lastRunAt };
}

async function getSchedulerStatus() {
  const snap = await getRepositoryCollection(JOBS_COLLECTION).get();
  const counts = {
    PENDING: 0,
    PROCESSING: 0,
    COMPLETED: 0,
    CANCELLED: 0,
    DEAD_LETTER: 0
  };
  const deadLetterJobs = [];
  for (const doc of snap.docs) {
    const d = doc.data();
    counts[d.status] = (counts[d.status] || 0) + 1;
    if (d.status === JOB_STATUSES.DEAD_LETTER) {
      deadLetterJobs.push({ id: doc.id, jobType: d.jobType, bookingId: d.bookingId, lastError: d.lastError, updatedAt: d.updatedAt });
    }
  }
  return {
    workerId: WORKER_ID,
    pollingActive: Boolean(pollTimer),
    lastRunAt,
    counts,
    deadLetterJobs: deadLetterJobs.slice(0, 20)
  };
}

const { isQuotaExhaustedError, tripQuotaCircuit, isQuotaCircuitOpen } = require('../utils/firestoreQuota');

let currentPollIntervalMs = 60000;
let consecutiveIdleCycles = 0;

function startScheduler({ intervalMs = 60000 } = {}) {
  if (pollTimer || process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return;
  currentPollIntervalMs = intervalMs;
  pollTimer = setInterval(async () => {
    if (isRunningCycle || (getActiveDb() === 'firestore' && isQuotaCircuitOpen())) return;
    isRunningCycle = true;
    try {
      const cycleResult = await runDueJobs();
      if (cycleResult.processed === 0 && currentPollIntervalMs < 60000) {
        consecutiveIdleCycles += 1;
        if (consecutiveIdleCycles >= 12) {
          try {
            const { getLibraryConfig } = require('./libraryService');
            const cfg = await getLibraryConfig();
            if (!cfg?.testingMode?.enabled) {
              const jobsSnap = await getRepositoryCollection(JOBS_COLLECTION)
                .where('status', 'in', [JOB_STATUSES.PENDING, JOB_STATUSES.PROCESSING])
                .limit(1)
                .get();
              if (jobsSnap.empty) {
                consecutiveIdleCycles = 0;
                rescheduleScheduler(60000);
                const { rescheduleDeliveryWorker } = require('./notificationDeliveryService');
                rescheduleDeliveryWorker(60000);
              }
            }
          } catch {
            // Keep current interval on transient check errors
          }
        }
      } else if (cycleResult.processed > 0) {
        consecutiveIdleCycles = 0;
      }
    } catch (err) {
      if (isQuotaExhaustedError(err)) {
        handlePrimaryFailure(err);
        const backoffMs = tripQuotaCircuit(err);
        console.warn(`Scheduler quota circuit opened for ${Math.round(backoffMs / 1000)}s: ${err.message}`);
      } else {
        console.warn('Scheduler cycle warning:', err.message);
      }
    } finally {
      isRunningCycle = false;
    }
  }, intervalMs);
  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
}

function stopScheduler() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function rescheduleScheduler(intervalMs = 15000) {
  stopScheduler();
  startScheduler({ intervalMs });
}

module.exports = {
  JOBS_COLLECTION,
  LEASE_DURATION_MS,
  JOB_TYPES,
  JOB_STATUSES,
  registerJobHandler,
  buildJobId,
  scheduleJob,
  scheduleBookingLifecycleJobs,
  scheduleSessionEndJobs,
  claimJob,
  runDueJobs,
  getSchedulerStatus,
  startScheduler,
  stopScheduler,
  rescheduleScheduler
};
