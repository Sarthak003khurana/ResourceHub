// ============================================
// LIBRARYSERVICE.JS - Stage 2A Smart Library Capacity Engine
// Capacity-based library reservations using 30-minute atomic
// Firestore capacity buckets and Asia/Kolkata timezone rules.
// ============================================

const crypto = require('crypto');
const { firestore } = require('../firebase');
const { getRepositoryCollection, executeWithFailover, runUnifiedTransaction } = require('./unifiedRepository');
const { scheduleBookingLifecycleJobs } = require('./librarySchedulerService');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('./notificationOutboxService');
const { QR_TTL_SECONDS, createQrPassToken, createBarcodeCredential } = require('../utils/passToken');

const DEFAULT_LIBRARY_ID = 'main-library';
const BUCKET_MINUTES = 30;
const BUCKET_MS = BUCKET_MINUTES * 60 * 1000;
const TIMEZONE = 'Asia/Kolkata';

const LIBRARY_BOOKING_STATUSES = Object.freeze({
  RESERVED: 'RESERVED',
  CHECKED_IN: 'CHECKED_IN',     // Reserved for Stage 2B
  COMPLETED: 'COMPLETED',       // Reserved for Stage 2B
  CANCELLED: 'CANCELLED',
  NO_SHOW: 'NO_SHOW',           // Reserved for Stage 2C
  EXPIRED: 'EXPIRED',           // Reserved for Stage 2C
  OVERSTAY: 'OVERSTAY'          // Reserved for Stage 2C
});

const ACTIVE_OCCUPANCY_OR_RESERVATION_STATUSES = [
  LIBRARY_BOOKING_STATUSES.RESERVED,
  LIBRARY_BOOKING_STATUSES.CHECKED_IN,
  LIBRARY_BOOKING_STATUSES.OVERSTAY
];

const DEFAULT_TESTING_MODE = Object.freeze({
  enabled: false,
  allowImmediateBooking: true,
  minAdvanceBookingMinutes: 0,
  minDurationMinutes: 1,
  defaultDurationMinutes: 2,
  maxDurationMinutes: 10,
  entryGraceSeconds: 90,
  firstReminderSecondsBeforeEnd: 60,
  finalReminderSecondsBeforeEnd: 30,
  overstayGraceSeconds: 10,
  schedulerIntervalMs: 5000,
  extensionOptionsMinutes: [1, 2, 5],
  allowOutsideOperatingHours: true,
  suppressExternalEmails: true,
  allowedUserIds: []
});

const DEFAULT_LIBRARY_CONFIG = Object.freeze({
  id: DEFAULT_LIBRARY_ID,
  name: 'ResourceHub Central Library',
  totalCapacity: 2500,
  isOpen: true,
  openingTime: '08:00',
  closingTime: '22:00',
  minDurationMinutes: 30,
  maxDurationMinutes: 240,
  durationOptionsMinutes: [30, 60, 120, 180, 240],
  minAdvanceMinutes: 0,
  maxAdvanceDays: 14,
  maxActiveReservationsPerUser: 1,
  entryGraceMinutes: 15,
  overstayGraceMinutes: 10,
  maxExtensions: 2,
  extensionMinutes: 30,
  maxTotalSessionMinutes: 300,
  waitlistOfferValidityMinutes: 10,
  allowWalkIn: true,
  allowCancellation: true,
  cancellationCutoffMinutes: 0,
  timezone: TIMEZONE,
  testingMode: DEFAULT_TESTING_MODE
});

// ============================================
// MODULAR HOOKS FOR FUTURE STAGES (2B - 2F)
// Not implemented in Stage 2A; clean integration points only.
// ============================================
const libraryLifecycleHooks = {
  // Stage 2B: QR / Barcode / RFID entry & exit validation
  onCheckIn: null,
  onCheckOut: null,
  // Stage 2C: Attendance, extensions, no-show & overstay
  onExtend: null,
  onNoShow: null,
  onOverstay: null,
  // Stage 2D: Persistent notifications & voice alerts
  onNotify: null,
  // Stage 2E: Real-time occupancy & peak-hour analytics
  getRealTimeOccupancy: null,
  // Stage 2F: Google Gemini AI assistant adapter
  aiAssistantAdapter: null
};

// ============================================
// ASIA/KOLKATA TIMEZONE & BUCKET HELPERS
// ============================================

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseTimeToMinutes(hhmm) {
  if (!TIME_REGEX.test(String(hhmm || ''))) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function getKolkataParts(dateObj) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(dateObj);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    time: `${hour}:${map.minute}`,
    minutesOfDay: Number(hour) * 60 + Number(map.minute),
    seconds: Number(map.second)
  };
}

function parseKolkataDateTime(dateStr, timeStr) {
  if (!DATE_REGEX.test(String(dateStr || '')) || !TIME_REGEX.test(String(timeStr || ''))) {
    return null;
  }
  const d = new Date(`${dateStr}T${timeStr}:00.000+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function alignToBucketStartMs(ms) {
  return Math.floor(ms / BUCKET_MS) * BUCKET_MS;
}

function computeBucketStarts(startMs, endMs) {
  const buckets = [];
  const firstBucket = alignToBucketStartMs(startMs);
  for (let t = firstBucket; t < endMs; t += BUCKET_MS) {
    buckets.push(t);
  }
  return buckets;
}

function getSlotDocId(libraryId, bucketStartMs) {
  return `${libraryId}_${bucketStartMs}`;
}

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Validates and resolves a requested booking interval against library config
 * in Asia/Kolkata timezone.
 */
function evaluateVivaEligibility(config, user = null) {
  const testingMode = { ...DEFAULT_TESTING_MODE, ...(config?.testingMode || {}) };
  const allowedUsers = Array.isArray(testingMode.allowedUserIds) ? testingMode.allowedUserIds : [];
  const isStaff = Boolean(user && (user.role === 'admin' || user.role === 'lab_manager'));
  const userHasVivaAccess = Boolean(user && user.vivaModeAccess === true);
  const isAuthorized = Boolean(
    testingMode.enabled &&
      (isStaff ||
        userHasVivaAccess ||
        (allowedUsers.length > 0 && user && allowedUsers.includes(user.id)))
  );
  return {
    testingMode,
    allowedUsers,
    isStaff,
    userHasVivaAccess,
    globalEnabled: Boolean(testingMode.enabled),
    vivaModeActive: isAuthorized
  };
}

function resolveAndValidateInterval(input, config, options = {}) {
  const {
    allowClosed = false,
    allowPast = false,
    nowMs = Date.now(),
    user = null
  } = options;

  if (!allowClosed && config.isOpen === false) {
    return { valid: false, statusCode: 409, message: 'Library reservations are currently closed by administration.' };
  }

  const eligibility = evaluateVivaEligibility(config, user);
  const testingMode = eligibility.testingMode;
  const isRapidTest = Boolean(input.isRapidTest || input.bookNow || input.startInMinutes !== undefined);

  if (isRapidTest) {
    if (!eligibility.globalEnabled) {
      return { valid: false, statusCode: 403, message: 'Viva / Rapid Session Testing Mode is currently disabled by administration.' };
    }
    if (user && !eligibility.vivaModeActive) {
      return { valid: false, statusCode: 403, message: 'Your account is not in the approved Rapid Testing allowlist (Viva Mode access required).' };
    }
    if (input.bookNow && !testingMode.allowImmediateBooking) {
      return { valid: false, statusCode: 403, message: 'Immediate "Book Now" reservations are disabled in Viva Mode.' };
    }
  }

  let start;
  let end;
  let durationMinutes;

  if (isRapidTest && (input.bookNow || input.startInMinutes !== undefined)) {
    const startOffsetMin = input.bookNow ? 0 : Math.max(0, Number(input.startInMinutes || 0));
    if (!Number.isFinite(startOffsetMin) || startOffsetMin < 0 || startOffsetMin > 1440) {
      return { valid: false, statusCode: 400, message: 'Invalid startInMinutes offset.' };
    }
    start = new Date(Math.floor(nowMs / 1000) * 1000 + startOffsetMin * 60000);
    durationMinutes = Number(input.durationMinutes || testingMode.defaultDurationMinutes || 2);
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      return { valid: false, statusCode: 400, message: 'Valid durationMinutes is required.' };
    }
    end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  } else if (input.date && input.startTime && !String(input.startTime).includes('T')) {
    start = parseKolkataDateTime(String(input.date).trim(), String(input.startTime).trim());
    if (!start) {
      return { valid: false, statusCode: 400, message: 'Invalid date (YYYY-MM-DD) or startTime (HH:MM).' };
    }
    if (input.endTime && !String(input.endTime).includes('T')) {
      end = parseKolkataDateTime(String(input.date).trim(), String(input.endTime).trim());
      if (!end) {
        return { valid: false, statusCode: 400, message: 'Invalid endTime (HH:MM).' };
      }
      durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
    } else {
      durationMinutes = Number(input.durationMinutes);
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
        return { valid: false, statusCode: 400, message: 'Valid durationMinutes is required.' };
      }
      end = new Date(start.getTime() + durationMinutes * 60 * 1000);
    }
  } else if (input.startTime && (input.durationMinutes || input.endTime)) {
    start = new Date(input.startTime);
    if (Number.isNaN(start.getTime())) {
      return { valid: false, statusCode: 400, message: 'Invalid startTime timestamp.' };
    }
    if (input.endTime) {
      end = new Date(input.endTime);
      if (Number.isNaN(end.getTime())) {
        return { valid: false, statusCode: 400, message: 'Invalid endTime timestamp.' };
      }
      durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
    } else {
      durationMinutes = Number(input.durationMinutes);
      end = new Date(start.getTime() + durationMinutes * 60 * 1000);
    }
  } else {
    return { valid: false, statusCode: 400, message: 'date, startTime, and durationMinutes are required.' };
  }

  // Clock skew / UI-to-server latency tolerance for rapid custom start at current minute
  if (isRapidTest && !allowPast && start.getTime() < nowMs && start.getTime() >= nowMs - 60000) {
    const durMs = end.getTime() - start.getTime();
    start = new Date(Math.floor(nowMs / 1000) * 1000);
    end = new Date(start.getTime() + durMs);
  }

  const startMs = start.getTime();
  const endMs = end.getTime();

  if (endMs <= startMs) {
    return { valid: false, statusCode: 400, message: 'End time must be after start time.' };
  }

  if (!allowPast && !(isRapidTest && input.bookNow) && startMs < nowMs) {
    return { valid: false, statusCode: 400, message: 'Cannot create or check reservations in the past.' };
  }

  if (!isRapidTest && !allowPast && Number(config.minAdvanceMinutes || 0) > 0) {
    const leadMs = Number(config.minAdvanceMinutes) * 60000;
    if (startMs - nowMs < leadMs) {
      return {
        valid: false,
        statusCode: 400,
        message: `Bookings in normal mode must be made at least ${config.minAdvanceMinutes} minutes in advance.`
      };
    }
  }

  if (isRapidTest && !allowPast && Number(testingMode.minAdvanceBookingMinutes || 0) > 0 && !input.bookNow) {
    const demoLeadMs = Number(testingMode.minAdvanceBookingMinutes) * 60000;
    if (startMs - nowMs < demoLeadMs) {
      return {
        valid: false,
        statusCode: 400,
        message: `Viva Mode requires at least ${testingMode.minAdvanceBookingMinutes} minute(s) advance booking.`
      };
    }
  }

  const startParts = getKolkataParts(start);
  if (isRapidTest) {
    if (durationMinutes < testingMode.minDurationMinutes || durationMinutes > testingMode.maxDurationMinutes) {
      return {
        valid: false,
        statusCode: 400,
        message: `Rapid test duration must be between ${testingMode.minDurationMinutes} and ${testingMode.maxDurationMinutes} minutes.`
      };
    }
  } else {
    // Bucket alignment check (30-min boundaries in Asia/Kolkata)
    if (startParts.minutesOfDay % BUCKET_MINUTES !== 0 || startParts.seconds !== 0 || start.getUTCMilliseconds() !== 0) {
      return { valid: false, statusCode: 400, message: `Start time must align to ${BUCKET_MINUTES}-minute intervals (:00 or :30).` };
    }

    // Duration validation
    if (durationMinutes < config.minDurationMinutes || durationMinutes > config.maxDurationMinutes) {
      return {
        valid: false,
        statusCode: 400,
        message: `Session duration must be between ${config.minDurationMinutes} and ${config.maxDurationMinutes} minutes.`
      };
    }

    const allowedDurations = Array.isArray(config.durationOptionsMinutes) && config.durationOptionsMinutes.length > 0
      ? config.durationOptionsMinutes
      : DEFAULT_LIBRARY_CONFIG.durationOptionsMinutes;

    if (!allowedDurations.includes(durationMinutes)) {
      return {
        valid: false,
        statusCode: 400,
        message: `Invalid duration. Allowed durations (minutes): ${allowedDurations.join(', ')}.`
      };
    }
  }

  // Advance booking limit check
  const nowParts = getKolkataParts(new Date(nowMs));
  const todayKolkataStart = parseKolkataDateTime(nowParts.date, '00:00').getTime();
  const bookingKolkataStart = parseKolkataDateTime(startParts.date, '00:00').getTime();
  const daysAhead = Math.round((bookingKolkataStart - todayKolkataStart) / 86400000);
  if (daysAhead > config.maxAdvanceDays) {
    return {
      valid: false,
      statusCode: 400,
      message: `Bookings can only be made up to ${config.maxAdvanceDays} days in advance.`
    };
  }

  const endParts = getKolkataParts(end);

  // Operating hours check (same Kolkata calendar day within [openingTime, closingTime])
  // Rapid/Viva Mode allows outside-hours demonstrations when allowOutsideOperatingHours is enabled
  if (!(isRapidTest && testingMode.allowOutsideOperatingHours !== false)) {
    const openMin = parseTimeToMinutes(config.openingTime);
    const closeMin = parseTimeToMinutes(config.closingTime);

    // If end is exactly 00:00 next day and closingTime is not 23:59, reject cross-day; allow exact closingTime on same day
    const endMinEffective =
      endParts.date === startParts.date
        ? endParts.minutesOfDay
        : (endParts.minutesOfDay === 0 && endMs - bookingKolkataStart === 86400000 ? 1440 : null);

    if (
      openMin === null ||
      closeMin === null ||
      endMinEffective === null ||
      startParts.minutesOfDay < openMin ||
      endMinEffective > closeMin
    ) {
      return {
        valid: false,
        statusCode: 400,
        message: `Booking must fall within library operating hours (${config.openingTime} - ${config.closingTime} IST).`
      };
    }
  }

  return {
    valid: true,
    start,
    end,
    startMs,
    endMs,
    durationMinutes,
    date: startParts.date,
    startTimeFormatted: startParts.time,
    endTimeFormatted: endParts.time,
    bucketStarts: computeBucketStarts(startMs, endMs)
  };
}

// ============================================
// FIRESTORE COLLECTION ACCESSORS
// ============================================

function collections(tx = null) {
  const opts = tx && tx._db
    ? { forceDb: tx._db, session: tx._session || null }
    : {};
  return {
    config: getRepositoryCollection('library_config', opts),
    bookings: getRepositoryCollection('library_bookings', opts),
    slots: getRepositoryCollection('library_capacity_slots', opts),
    logs: getRepositoryCollection('library_activity_logs', opts)
  };
}

const libraryConfigCache = new Map();
const CONFIG_CACHE_TTL_MS = 60 * 1000;

function invalidateLibraryConfigCache(libraryId = DEFAULT_LIBRARY_ID) {
  if (libraryId) {
    libraryConfigCache.delete(libraryId);
  } else {
    libraryConfigCache.clear();
  }
}

async function getLibraryConfig(libraryId = DEFAULT_LIBRARY_ID) {
  const skipCache = process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
  if (!skipCache) {
    const cached = libraryConfigCache.get(libraryId);
    if (cached && Date.now() - cached.cachedAtMs <= CONFIG_CACHE_TTL_MS) {
      return cached.data;
    }
  }
  let doc;
  try {
    doc = await executeWithFailover(
      () => getRepositoryCollection('library_config', { forceDb: 'firestore' }).doc(libraryId).get(),
      () => getRepositoryCollection('library_config', { forceDb: 'mongodb' }).doc(libraryId).get()
    );
  } catch (err) {
    if (err && err.statusCode) throw err;
    const unavailable = new Error('Library configuration is temporarily unavailable. Please try again shortly.');
    unavailable.statusCode = 503;
    unavailable.code = 'DATABASE_UNAVAILABLE';
    unavailable.unavailable = true;
    throw unavailable;
  }
  const resolved = doc.exists
    ? { ...DEFAULT_LIBRARY_CONFIG, ...doc.data(), id: doc.id }
    : { ...DEFAULT_LIBRARY_CONFIG, id: libraryId };
  if (!skipCache) {
    libraryConfigCache.set(libraryId, { cachedAtMs: Date.now(), data: resolved });
  }
  return resolved;
}

/**
 * Single source of truth for effective booking policy (Normal vs Viva Mode)
 * for the authenticated user.
 */
async function getEffectiveBookingPolicy(user = null, libraryId = DEFAULT_LIBRARY_ID) {
  const config = await getLibraryConfig(libraryId);
  const eligibility = evaluateVivaEligibility(config, user);
  const testingMode = eligibility.testingMode;
  const vivaModeActive = eligibility.vivaModeActive;

  const minDur = vivaModeActive
    ? Number(testingMode.minDurationMinutes || 1)
    : Number(config.minDurationMinutes || 30);
  const maxDur = vivaModeActive
    ? Number(testingMode.maxDurationMinutes || 10)
    : Number(config.maxDurationMinutes || 240);
  const vivaDurations = [1, 2, 5, 10].filter((d) => d >= minDur && d <= maxDur);
  const durationOptionsMinutes = vivaModeActive
    ? (vivaDurations.length > 0 ? vivaDurations : [minDur])
    : (Array.isArray(config.durationOptionsMinutes) && config.durationOptionsMinutes.length > 0
        ? config.durationOptionsMinutes
        : DEFAULT_LIBRARY_CONFIG.durationOptionsMinutes);

  return {
    libraryId: config.id || libraryId,
    libraryName: config.name || DEFAULT_LIBRARY_CONFIG.name,
    isOpen: Boolean(config.isOpen),
    openTime: config.openingTime || DEFAULT_LIBRARY_CONFIG.openingTime,
    closeTime: config.closingTime || DEFAULT_LIBRARY_CONFIG.closingTime,
    totalCapacity: Number(config.totalCapacity || DEFAULT_LIBRARY_CONFIG.totalCapacity),
    vivaModeActive,
    testingModeEnabled: Boolean(testingMode.enabled),
    allowImmediateBooking: vivaModeActive ? Boolean(testingMode.allowImmediateBooking) : false,
    minDurationMinutes: minDur,
    maxDurationMinutes: maxDur,
    defaultDurationMinutes: vivaModeActive ? Number(testingMode.defaultDurationMinutes || 2) : 60,
    durationOptionsMinutes,
    minAdvanceBookingMinutes: vivaModeActive
      ? Number(testingMode.minAdvanceBookingMinutes || 0)
      : Number(config.minAdvanceMinutes || 0),
    allowOutsideOperatingHours: vivaModeActive ? testingMode.allowOutsideOperatingHours !== false : false,
    extensionOptionsMinutes: vivaModeActive
      ? (Array.isArray(testingMode.extensionOptionsMinutes) && testingMode.extensionOptionsMinutes.length > 0
          ? testingMode.extensionOptionsMinutes
          : DEFAULT_TESTING_MODE.extensionOptionsMinutes)
      : [Number(config.extensionMinutes || 30)],
    maxExtensionsPerBooking: Number(config.maxExtensions ?? 2),
    entryGraceSeconds: vivaModeActive
      ? Number(testingMode.entryGraceSeconds ?? 30)
      : Number(config.entryGraceMinutes || 15) * 60,
    overstayGraceSeconds: vivaModeActive
      ? Number(testingMode.overstayGraceSeconds ?? 10)
      : Number(config.overstayGraceMinutes || 10) * 60,
    firstReminderSecondsBeforeEnd: vivaModeActive ? Number(testingMode.firstReminderSecondsBeforeEnd ?? 60) : 600,
    finalReminderSecondsBeforeEnd: vivaModeActive ? Number(testingMode.finalReminderSecondsBeforeEnd ?? 30) : 300,
    bookLoanDays: 14
  };
}

function validateConfigPatch(patch, existingConfig) {
  const merged = { ...existingConfig, ...patch, id: existingConfig.id || DEFAULT_LIBRARY_ID, timezone: TIMEZONE };

  if (!merged.name || !String(merged.name).trim()) {
    return { valid: false, message: 'Library name is required.' };
  }
  merged.name = String(merged.name).trim();

  const totalCapacity = Number(merged.totalCapacity);
  if (!Number.isInteger(totalCapacity) || totalCapacity < 1 || totalCapacity > 100000) {
    return { valid: false, message: 'totalCapacity must be an integer between 1 and 100000.' };
  }
  merged.totalCapacity = totalCapacity;
  merged.isOpen = Boolean(merged.isOpen);

  const openMin = parseTimeToMinutes(merged.openingTime);
  const closeMin = parseTimeToMinutes(merged.closingTime);
  if (openMin === null || closeMin === null || closeMin <= openMin) {
    return { valid: false, message: 'closingTime must be after openingTime in HH:MM 24-hour format.' };
  }

  const minDur = Number(merged.minDurationMinutes);
  const maxDur = Number(merged.maxDurationMinutes);
  if (!Number.isInteger(minDur) || minDur < BUCKET_MINUTES || minDur % BUCKET_MINUTES !== 0) {
    return { valid: false, message: `minDurationMinutes must be a multiple of ${BUCKET_MINUTES}.` };
  }
  if (!Number.isInteger(maxDur) || maxDur < minDur || maxDur > 720 || maxDur % BUCKET_MINUTES !== 0) {
    return { valid: false, message: `maxDurationMinutes must be between minDurationMinutes and 720 in ${BUCKET_MINUTES}-minute steps.` };
  }
  merged.minDurationMinutes = minDur;
  merged.maxDurationMinutes = maxDur;

  if (!Array.isArray(merged.durationOptionsMinutes) || merged.durationOptionsMinutes.length === 0) {
    return { valid: false, message: 'durationOptionsMinutes must be a non-empty array of integers.' };
  }
  const cleanDurations = [...new Set(merged.durationOptionsMinutes.map(Number))].sort((a, b) => a - b);
  for (const d of cleanDurations) {
    if (!Number.isInteger(d) || d < minDur || d > maxDur || d % BUCKET_MINUTES !== 0) {
      return {
        valid: false,
        message: `Each duration option (${d}) must be a multiple of ${BUCKET_MINUTES} between ${minDur} and ${maxDur}.`
      };
    }
  }
  merged.durationOptionsMinutes = cleanDurations;

  const numericIntFields = [
    ['minAdvanceMinutes', 0, 1440],
    ['maxAdvanceDays', 0, 90],
    ['maxActiveReservationsPerUser', 1, 10],
    ['entryGraceMinutes', 0, 120],
    ['overstayGraceMinutes', 0, 120],
    ['maxExtensions', 0, 10],
    ['extensionMinutes', 0, 180],
    ['maxTotalSessionMinutes', 30, 720],
    ['waitlistOfferValidityMinutes', 1, 120],
    ['cancellationCutoffMinutes', 0, 1440]
  ];
  for (const [key, min, max] of numericIntFields) {
    const val = Number(merged[key]);
    if (!Number.isInteger(val) || val < min || val > max) {
      return { valid: false, message: `${key} must be an integer between ${min} and ${max}.` };
    }
    merged[key] = val;
  }

  merged.allowCancellation = Boolean(merged.allowCancellation);
  merged.allowWalkIn = Boolean(merged.allowWalkIn);
  return { valid: true, config: merged };
}

async function updateLibraryConfig(patch, adminUser, libraryId = DEFAULT_LIBRARY_ID) {
  const { config: configCol, slots: slotsCol, logs: logsCol } = collections();
  const current = await getLibraryConfig(libraryId);

  const allowedKeys = [
    'name',
    'totalCapacity',
    'isOpen',
    'openingTime',
    'closingTime',
    'minDurationMinutes',
    'maxDurationMinutes',
    'durationOptionsMinutes',
    'minAdvanceMinutes',
    'maxAdvanceDays',
    'maxActiveReservationsPerUser',
    'entryGraceMinutes',
    'overstayGraceMinutes',
    'maxExtensions',
    'extensionMinutes',
    'maxTotalSessionMinutes',
    'waitlistOfferValidityMinutes',
    'allowWalkIn',
    'allowCancellation',
    'cancellationCutoffMinutes',
    'testingMode'
  ];
  const filteredPatch = {};
  for (const key of allowedKeys) {
    if (patch[key] !== undefined) filteredPatch[key] = patch[key];
  }

  if (filteredPatch.testingMode && typeof filteredPatch.testingMode === 'object') {
    const prevTm = { ...DEFAULT_TESTING_MODE, ...(current.testingMode || {}) };
    const tm = filteredPatch.testingMode;
    filteredPatch.testingMode = {
      ...prevTm,
      enabled: tm.enabled !== undefined ? Boolean(tm.enabled) : prevTm.enabled,
      allowImmediateBooking: tm.allowImmediateBooking !== undefined ? Boolean(tm.allowImmediateBooking) : prevTm.allowImmediateBooking,
      minAdvanceBookingMinutes: Math.max(0, Math.min(60, Number(tm.minAdvanceBookingMinutes ?? prevTm.minAdvanceBookingMinutes ?? 0))),
      minDurationMinutes: Math.max(1, Math.min(10, Number(tm.minDurationMinutes ?? prevTm.minDurationMinutes))),
      defaultDurationMinutes: Math.max(1, Math.min(10, Number(tm.defaultDurationMinutes ?? prevTm.defaultDurationMinutes))),
      maxDurationMinutes: Math.max(1, Math.min(10, Number(tm.maxDurationMinutes ?? prevTm.maxDurationMinutes))),
      entryGraceSeconds: Math.max(5, Math.min(300, Number(tm.entryGraceSeconds ?? prevTm.entryGraceSeconds))),
      firstReminderSecondsBeforeEnd: Math.max(10, Math.min(600, Number(tm.firstReminderSecondsBeforeEnd ?? prevTm.firstReminderSecondsBeforeEnd))),
      finalReminderSecondsBeforeEnd: Math.max(5, Math.min(300, Number(tm.finalReminderSecondsBeforeEnd ?? prevTm.finalReminderSecondsBeforeEnd))),
      overstayGraceSeconds: Math.max(5, Math.min(300, Number(tm.overstayGraceSeconds ?? prevTm.overstayGraceSeconds))),
      schedulerIntervalMs: Math.max(3000, Math.min(30000, Number(tm.schedulerIntervalMs ?? prevTm.schedulerIntervalMs))),
      extensionOptionsMinutes: Array.isArray(tm.extensionOptionsMinutes) && tm.extensionOptionsMinutes.length > 0
        ? tm.extensionOptionsMinutes.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : prevTm.extensionOptionsMinutes,
      allowOutsideOperatingHours: tm.allowOutsideOperatingHours !== undefined ? Boolean(tm.allowOutsideOperatingHours) : prevTm.allowOutsideOperatingHours !== false,
      suppressExternalEmails: tm.suppressExternalEmails !== undefined ? Boolean(tm.suppressExternalEmails) : prevTm.suppressExternalEmails !== false,
      allowedUserIds: Array.isArray(tm.allowedUserIds) ? tm.allowedUserIds.map(String) : prevTm.allowedUserIds
    };
  }

  const validation = validateConfigPatch(filteredPatch, current);
  if (!validation.valid) {
    throw makeHttpError(400, validation.message);
  }

  const nextConfig = {
    ...validation.config,
    updatedAt: new Date().toISOString(),
    updatedBy: adminUser.id
  };

  // Safe capacity reduction check: never drop below already committed capacity in current/future slots
  if (nextConfig.totalCapacity < current.totalCapacity) {
    const currentBucketStartMs = alignToBucketStartMs(Date.now());
    const activeSlotsSnap = await slotsCol
      .where('libraryId', '==', libraryId)
      .get();

    let maxCommitted = 0;
    for (const doc of activeSlotsSnap.docs) {
      const s = doc.data();
      if ((s.bucketStartMs || 0) >= currentBucketStartMs) {
        const committed = Number(s.reservedCount || 0) + Number(s.occupiedCount || 0);
        if (committed > maxCommitted) maxCommitted = committed;
      }
    }

    if (nextConfig.totalCapacity < maxCommitted) {
      throw makeHttpError(
        409,
        `Cannot reduce capacity to ${nextConfig.totalCapacity}; ${maxCommitted} places are already reserved or occupied in upcoming slots.`
      );
    }
  }

  await configCol.doc(libraryId).set(nextConfig, { merge: true });
  invalidateLibraryConfigCache(libraryId);

  // Record in durable SyncJournal and keep MongoDB replica synchronized
  try {
    const { recordMutation } = require('./syncService');
    const { getDatabaseStatus } = require('./databaseRouter');
    await recordMutation({
      collectionName: 'library_config',
      docId: libraryId,
      operation: 'update',
      data: nextConfig,
      sourceDb: getDatabaseStatus().activeDb || 'firestore'
    });
  } catch {
    // Non-blocking in unit tests without MongoDB
  }
  try {
    const { isMongoConnected } = require('../mongodb');
    if (isMongoConnected()) {
      await getRepositoryCollection('library_config', { forceDb: 'mongodb' }).doc(libraryId).set(nextConfig);
    }
  } catch {
    // Failover journal handles offline replica
  }

  await logsCol.doc(crypto.randomUUID()).set({
    id: crypto.randomUUID(),
    libraryId,
    bookingId: null,
    userId: adminUser.id,
    action: 'CONFIG_UPDATED',
    details: {
      previousCapacity: current.totalCapacity,
      newCapacity: nextConfig.totalCapacity,
      isOpen: nextConfig.isOpen
    },
    createdAt: new Date().toISOString()
  });

  try {
    const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
    publishLibraryRealtimeEvent({
      type: 'library_occupancy_updated',
      libraryId,
      summary: { reason: 'CONFIG_UPDATED', totalCapacity: nextConfig.totalCapacity, isOpen: nextConfig.isOpen }
    }).catch(() => {});
  } catch {
    // ignore
  }

  return nextConfig;
}

/**
 * Computes interval-specific capacity breakdown across all affected 30-min buckets.
 */
async function getIntervalAvailability(query, options = {}) {
  const libraryId = query.libraryId || DEFAULT_LIBRARY_ID;
  const config = await getLibraryConfig(libraryId);

  const parsed = resolveAndValidateInterval(query, config, {
    allowClosed: true,
    allowPast: Boolean(options.allowPast),
    nowMs: options.nowMs,
    user: options.user || null
  });
  if (!parsed.valid) {
    throw makeHttpError(parsed.statusCode, parsed.message);
  }

  const { slots: slotsCol } = collections();
  const slotRefs = parsed.bucketStarts.map((b) => slotsCol.doc(getSlotDocId(libraryId, b)));
  const slotDocs = await Promise.all(slotRefs.map((ref) => ref.get()));

  let peakReserved = 0;
  let peakOccupied = 0;
  let peakTotalUsed = 0;

  for (const doc of slotDocs) {
    if (doc.exists) {
      const data = doc.data();
      const reserved = Number(data.reservedCount || 0);
      const occupied = Number(data.occupiedCount || 0);
      const totalUsed = reserved + occupied;
      if (reserved > peakReserved) peakReserved = reserved;
      if (occupied > peakOccupied) peakOccupied = occupied;
      if (totalUsed > peakTotalUsed) peakTotalUsed = totalUsed;
    }
  }

  const remainingBookableCapacity = config.isOpen
    ? Math.max(0, config.totalCapacity - peakTotalUsed)
    : 0;

  return {
    libraryId,
    libraryName: config.name,
    isOpen: config.isOpen,
    timezone: TIMEZONE,
    interval: {
      date: parsed.date,
      startTime: parsed.start.toISOString(),
      endTime: parsed.end.toISOString(),
      durationMinutes: parsed.durationMinutes,
      bucketCount: parsed.bucketStarts.length
    },
    totalCapacity: config.totalCapacity,
    reservedCapacity: peakReserved,
    // Stage 2B physical occupancy is not yet tracked; never fabricate data
    physicallyOccupiedCapacity: null,
    physicalOccupancyTracked: false,
    remainingBookableCapacity
  };
}

/**
 * Atomically creates a capacity-based library booking across all affected 30-min buckets.
 */
async function createLibraryBooking(payload, user, options = {}) {
  const libraryId = payload.libraryId || DEFAULT_LIBRARY_ID;
  const config = await getLibraryConfig(libraryId);

  const parsed = resolveAndValidateInterval(payload, config, {
    allowClosed: false,
    allowPast: false,
    nowMs: options.nowMs,
    user
  });
  if (!parsed.valid) {
    throw makeHttpError(parsed.statusCode, parsed.message);
  }

  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : null;

  const result = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings: bookingsCol, slots: slotsCol, logs: logsCol } = collections(transaction);
    const configDoc = await transaction.get(configCol.doc(libraryId));
    const liveConfig = configDoc.exists
      ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data(), id: configDoc.id }
      : config;

    if (!liveConfig.isOpen) {
      throw makeHttpError(409, 'Library reservations are currently closed by administration.');
    }

    // 1. Check user's existing bookings for idempotency, max active limit, and personal overlaps
    const userBookingsSnap = await transaction.get(
      bookingsCol.where('userId', '==', user.id)
    );

    if (idempotencyKey) {
      const existingIdempotent = userBookingsSnap.docs.find(
        (d) => d.data().idempotencyKey === idempotencyKey
      );
      if (existingIdempotent) {
        return { booking: { id: existingIdempotent.id, ...existingIdempotent.data() }, idempotent: true };
      }
    }

    const activeBookings = userBookingsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((b) => ACTIVE_OCCUPANCY_OR_RESERVATION_STATUSES.includes(b.status));

    const hasPersonalOverlap = activeBookings.some(
      (b) => b.startMs < parsed.endMs && parsed.startMs < b.endMs
    );
    if (hasPersonalOverlap) {
      throw makeHttpError(409, 'You already have an active library reservation that overlaps this time slot.');
    }

    if (activeBookings.length >= liveConfig.maxActiveReservationsPerUser) {
      throw makeHttpError(
        409,
        `Maximum active library reservations reached (${liveConfig.maxActiveReservationsPerUser}). Cancel or complete your existing reservation first.`
      );
    }

    // 2. Read all affected capacity bucket docs inside the transaction
    const slotRefs = parsed.bucketStarts.map((bStartMs) => ({
      bucketStartMs: bStartMs,
      ref: slotsCol.doc(getSlotDocId(libraryId, bStartMs))
    }));
    const slotDocs = await Promise.all(slotRefs.map((s) => transaction.get(s.ref)));

    // 3. Verify capacity invariant across EVERY bucket
    for (let i = 0; i < slotDocs.length; i++) {
      const doc = slotDocs[i];
      const existing = doc.exists ? doc.data() : {};
      const reserved = Number(existing.reservedCount || 0);
      const occupied = Number(existing.occupiedCount || 0);
      if (reserved + occupied + 1 > liveConfig.totalCapacity) {
        throw makeHttpError(409, 'Library capacity is full for the selected time interval.');
      }
    }

    // 4. Write updated capacity buckets & create booking + activity log
    const nowIso = new Date(options.nowMs || Date.now()).toISOString();
    const bookingId = crypto.randomUUID();

    for (let i = 0; i < slotRefs.length; i++) {
      const { bucketStartMs, ref } = slotRefs[i];
      const doc = slotDocs[i];
      const existing = doc.exists ? doc.data() : {};
      const nextReserved = Number(existing.reservedCount || 0) + 1;
      const occupied = Number(existing.occupiedCount || 0);

      transaction.set(ref, {
        libraryId,
        bucketStartMs,
        bucketStart: new Date(bucketStartMs).toISOString(),
        bucketEnd: new Date(bucketStartMs + BUCKET_MS).toISOString(),
        reservedCount: nextReserved,
        occupiedCount: occupied,
        updatedAt: nowIso
      }, { merge: true });
    }

    const isRapid = Boolean(payload.isRapidTest || payload.bookNow || payload.startInMinutes !== undefined);
    const entryGraceSec = isRapid
      ? Number(liveConfig.testingMode?.entryGraceSeconds ?? 90)
      : Number(liveConfig.entryGraceMinutes ?? 15) * 60;
    const entryDeadlineMs = Math.min(parsed.startMs + entryGraceSec * 1000, parsed.endMs);
    const passId = crypto.randomBytes(8).toString('hex');
    const initialQr = createQrPassToken({
      bookingId,
      passId,
      purpose: 'ENTRY',
      ttlSeconds: QR_TTL_SECONDS,
      nowMs: Date.now()
    });
    const initialBarcode = createBarcodeCredential();

    const booking = {
      id: bookingId,
      userId: user.id,
      userName: user.name || 'Patron',
      userEmail: user.email || '',
      libraryId,
      date: parsed.date,
      startTime: parsed.start.toISOString(),
      endTime: parsed.end.toISOString(),
      originalEndTime: parsed.end.toISOString(),
      startMs: parsed.startMs,
      endMs: parsed.endMs,
      entryDeadlineMs,
      entryDeadlineAt: new Date(entryDeadlineMs).toISOString(),
      durationMinutes: parsed.durationMinutes,
      status: LIBRARY_BOOKING_STATUSES.RESERVED,
      isRapidTest: isRapid,
      testPolicySnapshot: isRapid
        ? {
            entryGraceSeconds: Number(liveConfig.testingMode?.entryGraceSeconds ?? 90),
            firstReminderSecondsBeforeEnd: Number(liveConfig.testingMode?.firstReminderSecondsBeforeEnd ?? 60),
            finalReminderSecondsBeforeEnd: Number(liveConfig.testingMode?.finalReminderSecondsBeforeEnd ?? 30),
            overstayGraceSeconds: Number(liveConfig.testingMode?.overstayGraceSeconds ?? 10),
            extensionOptionsMinutes: Array.isArray(liveConfig.testingMode?.extensionOptionsMinutes)
              ? liveConfig.testingMode.extensionOptionsMinutes
              : [1, 2, 5],
            allowOutsideOperatingHours: liveConfig.testingMode?.allowOutsideOperatingHours !== false,
            suppressExternalEmails: liveConfig.testingMode?.suppressExternalEmails !== false
          }
        : null,
      passId,
      activeEntryToken: initialQr.token,
      activeEntryTokenHash: initialQr.tokenHash,
      activeEntryTokenExp: initialQr.expiresAt,
      barcodeTokenHash: initialBarcode.codeHash,
      lifecycleRevision: 0,
      idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso,
      cancelledAt: null,
      cancelledBy: null,
      cancellationReason: null,
      // Reserved for future stages (2B/2C)
      checkInAt: null,
      checkOutAt: null,
      extensionHistory: [],
      passToken: null
    };

    transaction.set(bookingsCol.doc(bookingId), booking);

    await scheduleBookingLifecycleJobs(transaction, booking, liveConfig, options.nowMs || Date.now());
    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_BOOKING_CONFIRMED,
      recipientUserId: user.id,
      bookingId,
      deduplicationKey: bookingId,
      payload: {
        date: parsed.date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        isRapidTest: booking.isRapidTest,
        suppressEmail: Boolean(booking.isRapidTest && booking.testPolicySnapshot?.suppressExternalEmails !== false)
      },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logsCol.doc(logId), {
      id: logId,
      libraryId,
      bookingId,
      userId: user.id,
      action: 'BOOKING_CREATED',
      details: {
        date: parsed.date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        durationMinutes: parsed.durationMinutes
      },
      createdAt: nowIso
    });

    return { booking, idempotent: false };
  }, {
    allowNonTransactionalMock: Boolean(options.allowNonTransactionalMock),
    mockSession: options.mockSession || null
  });

  if (!result.idempotent) {
    if (result.booking?.isRapidTest && process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) {
      try {
        const fastIntervalMs = Math.max(3000, Number(config?.testingMode?.schedulerIntervalMs || 5000));
        const { rescheduleScheduler } = require('./librarySchedulerService');
        const { rescheduleDeliveryWorker } = require('./notificationDeliveryService');
        rescheduleScheduler(fastIntervalMs);
        rescheduleDeliveryWorker(fastIntervalMs);
      } catch {
        // ignore scheduler boost errors in non-server contexts
      }
    }
    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_availability_updated',
        libraryId,
        summary: { reason: 'BOOKING_CREATED', bookingId: result.booking.id }
      }).catch(() => {});
    } catch {
      // ignore
    }
  }

  return result;
}

/**
 * Atomically cancels a RESERVED library booking and restores reservedCount across its buckets.
 */
async function cancelLibraryBooking(bookingId, actor, reason = '', options = {}) {
  const isAdminOrManager = actor.role === 'admin' || actor.role === 'lab_manager';

  const result = await runUnifiedTransaction(async (transaction) => {
    const { config: configCol, bookings: bookingsCol, slots: slotsCol, logs: logsCol } = collections(transaction);
    const bookingRef = bookingsCol.doc(bookingId);
    const bookingDoc = await transaction.get(bookingRef);

    if (!bookingDoc.exists) {
      throw makeHttpError(404, 'Library booking not found.');
    }

    const booking = { id: bookingDoc.id, ...bookingDoc.data() };

    if (booking.userId !== actor.id && !isAdminOrManager) {
      throw makeHttpError(403, 'You are not authorized to cancel this library booking.');
    }

    // Idempotent duplicate cancellation
    if (booking.status === LIBRARY_BOOKING_STATUSES.CANCELLED) {
      return { booking, idempotent: true };
    }

    if (booking.status !== LIBRARY_BOOKING_STATUSES.RESERVED) {
      throw makeHttpError(
        409,
        `Cannot cancel booking in status "${booking.status}". Only RESERVED bookings can be cancelled.`
      );
    }

    const configDoc = await transaction.get(configCol.doc(booking.libraryId || DEFAULT_LIBRARY_ID));
    const liveConfig = configDoc.exists
      ? { ...DEFAULT_LIBRARY_CONFIG, ...configDoc.data(), id: configDoc.id }
      : DEFAULT_LIBRARY_CONFIG;

    const nowMs = options.nowMs || Date.now();
    if (!isAdminOrManager) {
      if (!liveConfig.allowCancellation) {
        throw makeHttpError(403, 'Self-service cancellations are currently disabled.');
      }
      if (liveConfig.cancellationCutoffMinutes > 0) {
        const cutoffMs = booking.startMs - liveConfig.cancellationCutoffMinutes * 60000;
        if (nowMs > cutoffMs) {
          throw makeHttpError(
            409,
            `Cancellations must be made at least ${liveConfig.cancellationCutoffMinutes} minutes before the session starts.`
          );
        }
      }
    }

    const bucketStarts = computeBucketStarts(booking.startMs, booking.endMs);
    const slotRefs = bucketStarts.map((bStartMs) =>
      slotsCol.doc(getSlotDocId(booking.libraryId || DEFAULT_LIBRARY_ID, bStartMs))
    );
    const slotDocs = await Promise.all(slotRefs.map((ref) => transaction.get(ref)));

    const nowIso = new Date(nowMs).toISOString();

    for (let i = 0; i < slotRefs.length; i++) {
      const doc = slotDocs[i];
      if (doc.exists) {
        const existing = doc.data();
        const nextReserved = Math.max(0, Number(existing.reservedCount || 0) - 1);
        transaction.update(slotRefs[i], {
          reservedCount: nextReserved,
          updatedAt: nowIso
        });
      }
    }

    const cleanReason = reason ? String(reason).trim() : (isAdminOrManager ? 'Cancelled by administrator' : 'Cancelled by patron');
    const updatedFields = {
      status: LIBRARY_BOOKING_STATUSES.CANCELLED,
      cancelledAt: nowIso,
      cancelledBy: actor.id,
      cancellationReason: cleanReason,
      updatedAt: nowIso
    };

    transaction.update(bookingRef, updatedFields);

    await enqueueOutboxEvent(transaction, {
      eventType: NOTIFICATION_EVENT_TYPES.LIBRARY_BOOKING_CANCELLED,
      recipientUserId: booking.userId,
      bookingId: booking.id,
      deduplicationKey: booking.id,
      payload: { reason: cleanReason },
      nowIso
    });

    const logId = crypto.randomUUID();
    transaction.set(logsCol.doc(logId), {
      id: logId,
      libraryId: booking.libraryId || DEFAULT_LIBRARY_ID,
      bookingId: booking.id,
      userId: actor.id,
      action: isAdminOrManager && booking.userId !== actor.id ? 'ADMIN_BOOKING_CANCELLED' : 'BOOKING_CANCELLED',
      details: {
        targetUserId: booking.userId,
        reason: cleanReason
      },
      createdAt: nowIso
    });

    return { booking: { ...booking, ...updatedFields }, idempotent: false };
  });

  if (!result.idempotent && result.booking.endMs > (options.nowMs || Date.now())) {
    const { processWaitlistOffersForInterval } = require('./libraryWaitlistService');
    await processWaitlistOffersForInterval(
      result.booking.libraryId || DEFAULT_LIBRARY_ID,
      result.booking.startMs,
      result.booking.endMs,
      options.nowMs || Date.now()
    ).catch(() => {});
  }

  if (!result.idempotent) {
    try {
      const { publishLibraryRealtimeEvent } = require('./libraryRealtimeService');
      publishLibraryRealtimeEvent({
        type: 'library_availability_updated',
        libraryId: result.booking.libraryId || DEFAULT_LIBRARY_ID,
        summary: { reason: 'BOOKING_CANCELLED', bookingId: result.booking.id }
      }).catch(() => {});
    } catch {
      // ignore
    }
  }

  return result;
}

async function getUserBookings(userId, query = {}) {
  const { bookings: bookingsCol } = collections();
  const snap = await bookingsCol.where('userId', '==', userId).get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  if (query.status) {
    const statusFilter = String(query.status).toUpperCase();
    list = list.filter((b) => b.status === statusFilter);
  }

  list.sort((a, b) => new Date(b.startTime || b.createdAt).getTime() - new Date(a.startTime || a.createdAt).getTime());

  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);

  return {
    bookings: list.slice(offset, offset + limit),
    total: list.length,
    limit,
    offset
  };
}

async function getBookingById(bookingId, actor) {
  const { bookings: bookingsCol } = collections();
  const doc = await bookingsCol.doc(bookingId).get();
  if (!doc.exists) {
    throw makeHttpError(404, 'Library booking not found.');
  }
  const booking = { id: doc.id, ...doc.data() };
  const isAdminOrManager = actor.role === 'admin' || actor.role === 'lab_manager';
  if (booking.userId !== actor.id && !isAdminOrManager) {
    throw makeHttpError(403, 'You are not authorized to view this library booking.');
  }
  return booking;
}

async function getAdminBookings(query = {}) {
  const { bookings: bookingsCol } = collections();
  const snap = await bookingsCol.get();
  let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  if (query.status) {
    const statusFilter = String(query.status).toUpperCase();
    list = list.filter((b) => b.status === statusFilter);
  }
  if (query.date) {
    list = list.filter((b) => b.date === String(query.date).trim());
  }
  if (query.q) {
    const needle = String(query.q).trim().toLowerCase();
    list = list.filter(
      (b) =>
        (b.userName || '').toLowerCase().includes(needle) ||
        (b.userEmail || '').toLowerCase().includes(needle) ||
        (b.id || '').toLowerCase().includes(needle)
    );
  }

  list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);

  return {
    bookings: list.slice(offset, offset + limit),
    total: list.length,
    limit,
    offset
  };
}

async function getAdminOverview(libraryId = DEFAULT_LIBRARY_ID) {
  const { bookings: bookingsCol, logs: logsCol } = collections();
  const [config, bookingsSnap, logsSnap] = await Promise.all([
    getLibraryConfig(libraryId),
    bookingsCol.get(),
    logsCol.get()
  ]);

  const bookings = bookingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const logs = logsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 25);

  const todayKolkata = getKolkataParts(new Date()).date;
  const activeReservations = bookings.filter((b) => b.status === LIBRARY_BOOKING_STATUSES.RESERVED);
  const todayReservations = activeReservations.filter((b) => b.date === todayKolkata);
  const cancelledCount = bookings.filter((b) => b.status === LIBRARY_BOOKING_STATUSES.CANCELLED).length;

  return {
    config,
    stats: {
      totalCapacity: config.totalCapacity,
      isOpen: config.isOpen,
      totalBookings: bookings.length,
      activeReservations: activeReservations.length,
      todayActiveReservations: todayReservations.length,
      cancelledCount,
      physicallyOccupiedCapacity: null,
      physicalOccupancyTracked: false
    },
    recentActivity: logs
  };
}

module.exports = {
  DEFAULT_LIBRARY_ID,
  BUCKET_MINUTES,
  BUCKET_MS,
  TIMEZONE,
  LIBRARY_BOOKING_STATUSES,
  DEFAULT_LIBRARY_CONFIG,
  libraryLifecycleHooks,
  parseTimeToMinutes,
  parseKolkataDateTime,
  getKolkataParts,
  computeBucketStarts,
  getSlotDocId,
  resolveAndValidateInterval,
  getLibraryConfig,
  getEffectiveBookingPolicy,
  updateLibraryConfig,
  getIntervalAvailability,
  createLibraryBooking,
  cancelLibraryBooking,
  getUserBookings,
  getBookingById,
  getAdminBookings,
  getAdminOverview
};
