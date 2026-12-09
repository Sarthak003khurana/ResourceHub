// ============================================
// ANALYTICSAISERVICE.JS - Gemini-Powered System & Seat Demand Analytics
// Pipeline:
//   Firestore/MongoDB -> Bounded Aggregation -> Gemini Structured Analysis
//   -> Numerical Verification -> Cached Response (with Deterministic Fallback)
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection } = require('../unifiedRepository');
const { getLibraryConfig, getKolkataParts, parseTimeToMinutes } = require('../libraryService');
const { getLiveOccupancySnapshot } = require('../libraryRealtimeService');
const {
  generateWithGemini,
  getGeminiConfig,
  classifyProviderError
} = require('./geminiClient');
const {
  consumeProviderCallBudget,
  recordProviderSuccess,
  recordProviderFailure,
  isCircuitOpen
} = require('./quotaManager');

const CACHE_TTL_MS = 10 * 60 * 1000;
const INSUFFICIENT_BOOKINGS_THRESHOLD = 5;

const analyticsCache = {
  datasetHash: null,
  cachedAtMs: 0,
  payload: null
};
let inFlightPromise = null;

function clearAnalyticsAiCache() {
  analyticsCache.datasetHash = null;
  analyticsCache.cachedAtMs = 0;
  analyticsCache.payload = null;
}

async function readBoundedCollection(colName, limit = 500) {
  const snap = await getRepositoryCollection(colName).limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function buildResourceMap(items, books, equipment) {
  const map = new Map();
  for (const b of books || []) {
    map.set(b.id, b);
  }
  for (const eq of equipment || []) {
    if (!map.has(eq.id)) map.set(eq.id, eq);
  }
  for (const it of items || []) {
    map.set(it.id, it);
  }
  return map;
}

function resolveResourceTitle(itemId, reservationsForItem, resourceMap) {
  const found = resourceMap.get(itemId);
  if (found) {
    return found.title || found.name || `Unresolved Resource (${String(itemId).slice(0, 8)})`;
  }
  for (const r of reservationsForItem || []) {
    const candidate = r.itemTitle || r.title || r.bookTitle || r.itemName;
    if (candidate && String(candidate).trim()) {
      return String(candidate).trim();
    }
  }
  return `Unresolved Resource (${String(itemId || 'missing').slice(0, 8)})`;
}

function computeHourlySeatDemand(bookings, attendanceRecords, config, liveOccupancy) {
  const openMin = parseTimeToMinutes(config?.openingTime || '08:00') ?? 8 * 60;
  const closeMin = parseTimeToMinutes(config?.closingTime || '22:00') ?? 22 * 60;
  const startHour = Math.floor(openMin / 60);
  const endHour = Math.max(startHour + 1, Math.ceil(closeMin / 60));
  const totalCapacity = Number(config?.totalCapacity || 2500);

  const normalBookings = (bookings || []).filter(
    (b) => !b.isRapidTest && String(b.status || '').toUpperCase() !== 'CANCELLED'
  );
  const excludedVivaCount = (bookings || []).filter((b) => Boolean(b.isRapidTest)).length;

  const attendanceByBooking = new Map((attendanceRecords || []).map((a) => [a.bookingId || a.id, a]));
  const distinctDays = new Set();
  const buckets = new Map();

  for (let h = startHour; h < endHour; h++) {
    const label = `${String(h).padStart(2, '0')}:00`;
    buckets.set(h, {
      hour: label,
      hourNum: h,
      bookingsCount: 0,
      checkedInCount: 0,
      reservedTotal: 0,
      occupiedTotal: 0
    });
  }

  for (const b of normalBookings) {
    const startMs = Number(b.startMs || Date.parse(b.startTime || b.createdAt || ''));
    if (!Number.isFinite(startMs) || startMs <= 0) continue;
    const parts = getKolkataParts(new Date(startMs));
    distinctDays.add(parts.date);
    const hourNum = Number(String(parts.time || '00:00').split(':')[0]);
    const bucket = buckets.get(hourNum);
    if (!bucket) continue;

    bucket.bookingsCount += 1;
    bucket.reservedTotal += 1;
    const att = attendanceByBooking.get(b.id);
    const wasCheckedIn =
      Boolean(b.checkInAt) ||
      ['CHECKED_IN', 'COMPLETED', 'OVERSTAY'].includes(String(b.status || '').toUpperCase()) ||
      Boolean(att?.checkInAt);
    if (wasCheckedIn) {
      bucket.checkedInCount += 1;
      bucket.occupiedTotal += 1;
    }
  }

  const dayDivisor = Math.max(1, distinctDays.size);
  const hourlyDemand = [...buckets.values()].map((b) => {
    const avgBookingDemand = Number((b.reservedTotal / dayDivisor).toFixed(2));
    const avgPhysicalOccupancy = Number((b.occupiedTotal / dayDivisor).toFixed(2));
    const avgSeatAvailability = Number(Math.max(0, totalCapacity - avgBookingDemand).toFixed(2));
    return {
      hour: b.hour,
      hourNum: b.hourNum,
      bookingsCount: b.bookingsCount,
      checkedInCount: b.checkedInCount,
      avgBookingDemand,
      avgPhysicalOccupancy,
      avgSeatAvailability
    };
  });

  const sampleSizeBookings = normalBookings.length;
  const insufficientHistoricalData = sampleSizeBookings < INSUFFICIENT_BOOKINGS_THRESHOLD;

  let mostBookedHours = [];
  let leastBookedHours = [];
  let mostAvailableHours = [];
  let highestOccupancyHours = [];
  let peakBookingHours = [];
  let recommendedVisitingHours = [];

  if (!insufficientHistoricalData) {
    const byBookingsDesc = [...hourlyDemand].sort((a, b) => b.bookingsCount - a.bookingsCount || a.hourNum - b.hourNum);
    const byBookingsAsc = [...hourlyDemand].sort((a, b) => a.bookingsCount - b.bookingsCount || a.hourNum - b.hourNum);
    const byAvailDesc = [...hourlyDemand].sort((a, b) => b.avgSeatAvailability - a.avgSeatAvailability || a.hourNum - b.hourNum);
    const byOccDesc = [...hourlyDemand].sort((a, b) => b.avgPhysicalOccupancy - a.avgPhysicalOccupancy || a.hourNum - b.hourNum);

    mostBookedHours = byBookingsDesc.slice(0, 3).map((x) => x.hour);
    leastBookedHours = byBookingsAsc.slice(0, 3).map((x) => x.hour);
    mostAvailableHours = byAvailDesc.slice(0, 3).map((x) => x.hour);
    highestOccupancyHours = byOccDesc.filter((x) => x.avgPhysicalOccupancy > 0).slice(0, 3).map((x) => x.hour);
    peakBookingHours = byBookingsDesc.filter((x) => x.bookingsCount > 0).slice(0, 2).map((x) => x.hour);
    recommendedVisitingHours = byAvailDesc.slice(0, 3).map((x) => x.hour);
  }

  return {
    timezone: 'Asia/Kolkata',
    operatingHours: `${config?.openingTime || '08:00'}–${config?.closingTime || '22:00'}`,
    totalCapacity,
    sampleSizeBookings,
    observedDays: distinctDays.size,
    excludedVivaBookingsCount: excludedVivaCount,
    insufficientHistoricalData,
    currentLiveSnapshot: {
      recordedPhysicalOccupancy: Number(liveOccupancy?.recordedPhysicalOccupancy ?? liveOccupancy?.currentInsideCount ?? 0),
      reservedNotArrived: Number(liveOccupancy?.reservedNotArrived ?? 0),
      remainingBookableCapacity: Number(liveOccupancy?.remainingBookableCapacity ?? liveOccupancy?.physicalSpaceAvailableNow ?? totalCapacity)
    },
    mostBookedHours,
    leastBookedHours,
    mostAvailableHours,
    highestOccupancyHours,
    peakBookingHours,
    recommendedVisitingHours,
    hourlyDemand
  };
}

/**
 * Builds the authoritative deterministic analytics snapshot directly from the database.
 */
async function buildAuthoritativeAnalyticsDataset({ nowMs = Date.now() } = {}) {
  const [items, books, equipment, reservations, fines, libraryBookings, libraryAttendance, config, liveOccupancy] =
    await Promise.all([
      readBoundedCollection('items', 500),
      readBoundedCollection('books', 500),
      readBoundedCollection('equipment', 500),
      readBoundedCollection('reservations', 500),
      readBoundedCollection('fines', 500),
      readBoundedCollection('library_bookings', 500),
      readBoundedCollection('library_attendance', 500),
      getLibraryConfig().catch(() => ({ totalCapacity: 2500, openingTime: '08:00', closingTime: '22:00' })),
      getLiveOccupancySnapshot().catch(() => null)
    ]);

  const resourceMap = buildResourceMap(items, books, equipment);
  const resByItem = new Map();
  const borrowCounts = {};
  for (const r of reservations) {
    if (r.itemId) {
      borrowCounts[r.itemId] = (borrowCounts[r.itemId] || 0) + 1;
      if (!resByItem.has(r.itemId)) resByItem.set(r.itemId, []);
      resByItem.get(r.itemId).push(r);
    }
  }

  const mostBorrowed = Object.entries(borrowCounts)
    .map(([itemId, count]) => ({
      itemId,
      title: resolveResourceTitle(itemId, resByItem.get(itemId), resourceMap),
      count
    }))
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
    .slice(0, 5);

  const categoryUsage = items.reduce((acc, item) => {
    const cat = item.category || 'General';
    acc[cat] = (acc[cat] || 0) + 1;
    return acc;
  }, {});

  const overdueCount = reservations.filter(
    (r) => (r.status === 'active' || r.status === 'borrowed') && r.dueDate && new Date(r.dueDate).getTime() < nowMs
  ).length;

  const finesCollected = Number(
    fines
      .filter((f) => f.paid || f.status === 'paid')
      .reduce((sum, f) => sum + (Number(f.amount) || 0), 0)
      .toFixed(2)
  );
  const finesOutstanding = Number(
    fines
      .filter((f) => !f.paid && f.status !== 'paid')
      .reduce((sum, f) => sum + (Number(f.amount) || 0), 0)
      .toFixed(2)
  );

  const overdueTrend = Array.from({ length: 6 }, (_, i) => {
    const weekStart = nowMs - (5 - i) * 7 * 86400000;
    const weekEnd = weekStart + 7 * 86400000;
    const count = reservations.filter((r) => {
      if (!r.dueDate) return false;
      const due = new Date(r.dueDate).getTime();
      return (
        due >= weekStart &&
        due < weekEnd &&
        ((r.status === 'active' || r.status === 'borrowed')
          ? due < nowMs
          : r.returnedAt && new Date(r.returnedAt).getTime() > due)
      );
    }).length;
    return { week: `W${i + 1}`, overdue: count };
  });

  const activeLoans = reservations.filter((r) => r.status === 'active' || r.status === 'borrowed').length;
  const seatDemand = computeHourlySeatDemand(libraryBookings, libraryAttendance, config, liveOccupancy);

  const dataset = {
    totalItems: items.length,
    totalReservations: reservations.length,
    activeLoans,
    overdueCount,
    finesCollected,
    finesOutstanding,
    mostBorrowed,
    categoryUsage,
    overdueTrend,
    seatDemand
  };

  const datasetHash = crypto.createHash('sha256').update(JSON.stringify(dataset)).digest('hex').slice(0, 16);
  return { dataset, datasetHash };
}

function parseAiJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Validates every numerical field returned by Gemini against the authoritative DB snapshot.
 */
function validateAiAnalyticsResponse(aiJson, authoritative) {
  if (!aiJson || typeof aiJson !== 'object') {
    return { valid: false, reason: 'Malformed Gemini JSON object' };
  }

  const cm = aiJson.catalogMetrics || {};
  const lm = aiJson.loanMetrics || {};
  const fm = aiJson.fineMetrics || {};

  if (Number(cm.totalItems) !== authoritative.totalItems) {
    return { valid: false, reason: `Mismatched totalItems (${cm.totalItems} vs ${authoritative.totalItems})` };
  }
  if (Number(lm.totalReservations) !== authoritative.totalReservations || Number(lm.activeLoans) !== authoritative.activeLoans) {
    return { valid: false, reason: 'Mismatched loanMetrics counts' };
  }
  if (
    Number(fm.overdueCount) !== authoritative.overdueCount ||
    Math.abs(Number(fm.finesCollected) - authoritative.finesCollected) > 0.01 ||
    Math.abs(Number(fm.finesOutstanding) - authoritative.finesOutstanding) > 0.01
  ) {
    return { valid: false, reason: 'Mismatched fineMetrics values' };
  }

  const aiTop = Array.isArray(aiJson.topBorrowedResources) ? aiJson.topBorrowedResources : [];
  if (aiTop.length !== authoritative.mostBorrowed.length) {
    return { valid: false, reason: 'Mismatched topBorrowedResources length' };
  }
  for (let i = 0; i < authoritative.mostBorrowed.length; i++) {
    if (
      String(aiTop[i]?.title || '') !== authoritative.mostBorrowed[i].title ||
      Number(aiTop[i]?.count) !== authoritative.mostBorrowed[i].count
    ) {
      return { valid: false, reason: `Mismatched topBorrowedResources item at index ${i}` };
    }
  }

  const aiCat = aiJson.categoryDistribution || {};
  for (const [k, v] of Object.entries(authoritative.categoryUsage)) {
    if (Number(aiCat[k]) !== v) {
      return { valid: false, reason: `Mismatched categoryDistribution for ${k}` };
    }
  }

  const aiTrend = Array.isArray(aiJson.overdueIncidentTrends) ? aiJson.overdueIncidentTrends : [];
  if (aiTrend.length !== authoritative.overdueTrend.length) {
    return { valid: false, reason: 'Mismatched overdueIncidentTrends length' };
  }
  for (let i = 0; i < authoritative.overdueTrend.length; i++) {
    if (
      String(aiTrend[i]?.week || '') !== authoritative.overdueTrend[i].week ||
      Number(aiTrend[i]?.overdue) !== authoritative.overdueTrend[i].overdue
    ) {
      return { valid: false, reason: `Mismatched overdueIncidentTrends at index ${i}` };
    }
  }

  const sda = aiJson.seatDemandAnalysis || {};
  if (authoritative.seatDemand.insufficientHistoricalData) {
    const inventedPeak = Array.isArray(sda.peakBookingPeriods) && sda.peakBookingPeriods.length > 0;
    const inventedLow = Array.isArray(sda.lowDemandPeriods) && sda.lowDemandPeriods.length > 0;
    if (inventedPeak || inventedLow) {
      return { valid: false, reason: 'Gemini invented peak/low hours despite insufficient historical data' };
    }
  }

  return { valid: true };
}

function buildAiAnalyticsPrompt(dataset) {
  return [
    'Analyze the following authoritative ResourceHub library & lab dataset and return ONLY valid JSON.',
    'STRICT RULES:',
    '1. Echo all numerical counts, currency amounts, resource titles, categories, and weekly trend values EXACTLY as given. Never invent or alter numbers or resource names.',
    '2. If seatDemand.insufficientHistoricalData is true, keep peakBookingPeriods, lowDemandPeriods, and recommendedVisitingTimes as empty arrays [] and clearly explain that historical data is insufficient.',
    '3. Keep explanations concise, evidence-based, and distinguish reserved seats from physically occupied seats.',
    '4. Required JSON shape:',
    JSON.stringify({
      catalogMetrics: { totalItems: 'number', interpretation: 'string' },
      loanMetrics: { totalReservations: 'number', activeLoans: 'number', interpretation: 'string' },
      fineMetrics: { overdueCount: 'number', finesCollected: 'number', finesOutstanding: 'number', interpretation: 'string' },
      topBorrowedResources: [{ itemId: 'string', title: 'string', count: 'number' }],
      categoryDistribution: { '<category>': 'number' },
      overdueIncidentTrends: [{ week: 'string', overdue: 'number' }],
      seatDemandAnalysis: {
        peakBookingPeriods: ['string'],
        lowDemandPeriods: ['string'],
        recommendedVisitingTimes: ['string'],
        observedPatternExplanation: 'string',
        supportingEvidence: 'string',
        analysisLimitations: 'string',
        disclaimer: 'string'
      }
    }),
    'AUTHORITATIVE_DATASET:',
    JSON.stringify(dataset)
  ].join('\n');
}

async function generateAiAnalytics({ forceRefresh = false, nowMs = Date.now() } = {}) {
  const { dataset, datasetHash } = await buildAuthoritativeAnalyticsDataset({ nowMs });

  if (
    !forceRefresh &&
    analyticsCache.payload &&
    analyticsCache.datasetHash === datasetHash &&
    nowMs - analyticsCache.cachedAtMs <= CACHE_TTL_MS
  ) {
    return {
      ...analyticsCache.payload,
      aiMeta: {
        ...analyticsCache.payload.aiMeta,
        status: 'CACHED',
        cached: true
      }
    };
  }

  if (inFlightPromise && !forceRefresh) {
    return inFlightPromise;
  }

  const runTask = async () => {
    const cfg = getGeminiConfig();
    if (!cfg.isConfigured) {
      return {
        ...dataset,
        aiMeta: {
          status: 'UNAVAILABLE',
          aiGenerated: false,
          cached: false,
          model: null,
          generatedAt: null,
          datasetHash,
          reason: 'Gemini API key is not configured.'
        }
      };
    }

    if (isCircuitOpen()) {
      return {
        ...dataset,
        aiMeta: {
          status: 'RATE_LIMITED',
          aiGenerated: false,
          cached: false,
          model: null,
          generatedAt: null,
          datasetHash,
          reason: 'Gemini circuit breaker is temporarily open.'
        }
      };
    }

    const quotaCheck = consumeProviderCallBudget();
    if (quotaCheck && quotaCheck.allowed === false) {
      return {
        ...dataset,
        aiMeta: {
          status: 'RATE_LIMITED',
          aiGenerated: false,
          cached: false,
          model: null,
          generatedAt: null,
          datasetHash,
          reason: quotaCheck.reason || 'Daily Gemini quota reached.'
        }
      };
    }

    try {
      const t0 = Date.now();
      const geminiRes = await generateWithGemini({
        contents: [{ role: 'user', parts: [{ text: buildAiAnalyticsPrompt(dataset) }] }],
        systemInstruction:
          'You are ResourceHub System Analytics Engine. Output strictly valid JSON matching the requested schema with exact database figures and zero fabrication.',
        maxOutputTokens: 1400,
        responseMimeType: 'application/json'
      });
      recordProviderSuccess({ latencyMs: Date.now() - t0 });

      const parsed = parseAiJson(geminiRes.text);
      const verification = validateAiAnalyticsResponse(parsed, dataset);
      if (!verification.valid) {
        return {
          ...dataset,
          aiMeta: {
            status: 'FALLBACK',
            aiGenerated: false,
            cached: false,
            model: geminiRes.model || cfg.primaryModel,
            generatedAt: null,
            datasetHash,
            reason: `AI response rejected by numerical verification: ${verification.reason}`
          }
        };
      }

      const generatedAt = new Date().toISOString();
      const sda = parsed.seatDemandAnalysis || {};
      const verifiedPayload = {
        totalItems: Number(parsed.catalogMetrics.totalItems),
        totalReservations: Number(parsed.loanMetrics.totalReservations),
        activeLoans: Number(parsed.loanMetrics.activeLoans),
        overdueCount: Number(parsed.fineMetrics.overdueCount),
        finesCollected: Number(parsed.fineMetrics.finesCollected),
        finesOutstanding: Number(parsed.fineMetrics.finesOutstanding),
        mostBorrowed: parsed.topBorrowedResources.map((r) => ({
          itemId: r.itemId || null,
          title: r.title,
          count: Number(r.count)
        })),
        categoryUsage: { ...parsed.categoryDistribution },
        overdueTrend: parsed.overdueIncidentTrends.map((t) => ({
          week: t.week,
          overdue: Number(t.overdue)
        })),
        seatDemand: {
          ...dataset.seatDemand,
          peakBookingHours: dataset.seatDemand.insufficientHistoricalData
            ? []
            : (sda.peakBookingPeriods || dataset.seatDemand.peakBookingHours),
          leastBookedHours: dataset.seatDemand.insufficientHistoricalData
            ? []
            : (sda.lowDemandPeriods || dataset.seatDemand.leastBookedHours),
          recommendedVisitingHours: dataset.seatDemand.insufficientHistoricalData
            ? []
            : (sda.recommendedVisitingTimes || dataset.seatDemand.recommendedVisitingHours),
          aiExplanation: sda.observedPatternExplanation || '',
          supportingEvidence: sda.supportingEvidence || '',
          analysisLimitations: sda.analysisLimitations || '',
          disclaimer:
            sda.disclaimer ||
            'Historical observations reflect past reservations and do not guarantee future seat availability.'
        },
        aiMeta: {
          status: 'LIVE',
          aiGenerated: true,
          cached: false,
          model: geminiRes.model || cfg.primaryModel,
          generatedAt,
          datasetHash,
          interpretations: {
            catalog: parsed.catalogMetrics?.interpretation || '',
            loans: parsed.loanMetrics?.interpretation || '',
            fines: parsed.fineMetrics?.interpretation || ''
          },
          limitations: sda.analysisLimitations || ''
        }
      };

      analyticsCache.datasetHash = datasetHash;
      analyticsCache.cachedAtMs = Date.now();
      analyticsCache.payload = verifiedPayload;
      return verifiedPayload;
    } catch (err) {
      const classified = classifyProviderError(err);
      recordProviderFailure(classified.category);
      return {
        ...dataset,
        aiMeta: {
          status: classified.category === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'UNAVAILABLE',
          aiGenerated: false,
          cached: false,
          model: null,
          generatedAt: null,
          datasetHash,
          reason: classified.message
        }
      };
    }
  };

  inFlightPromise = runTask();
  try {
    return await inFlightPromise;
  } finally {
    inFlightPromise = null;
  }
}

module.exports = {
  buildAuthoritativeAnalyticsDataset,
  computeHourlySeatDemand,
  validateAiAnalyticsResponse,
  generateAiAnalytics,
  clearAnalyticsAiCache,
  INSUFFICIENT_BOOKINGS_THRESHOLD
};
