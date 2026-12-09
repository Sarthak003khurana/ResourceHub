const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  computeHourlySeatDemand,
  validateAiAnalyticsResponse,
  generateAiAnalytics,
  clearAnalyticsAiCache
} = require('../server/services/ai/analyticsAiService');
const { setGeminiAdapter, resetGeminiAdapter } = require('../server/services/ai/geminiClient');

describe('Gemini-Powered System & Seat Demand Analytics', () => {
  afterEach(() => {
    resetGeminiAdapter();
    clearAnalyticsAiCache();
  });

  it('excludes Viva rapid bookings and flags insufficient historical data when < 5 genuine bookings exist', () => {
    const bookings = [
      { id: 'v1', isRapidTest: true, status: 'COMPLETED', startMs: Date.parse('2026-12-09T05:00:00.000Z') },
      { id: 'n1', isRapidTest: false, status: 'RESERVED', startMs: Date.parse('2026-12-09T04:30:00.000Z') }
    ];
    const demand = computeHourlySeatDemand(bookings, [], { totalCapacity: 2500, openingTime: '08:00', closingTime: '22:00' }, {
      recordedPhysicalOccupancy: 0,
      reservedNotArrived: 1,
      remainingBookableCapacity: 2499
    });
    assert.strictEqual(demand.sampleSizeBookings, 1);
    assert.strictEqual(demand.excludedVivaBookingsCount, 1);
    assert.strictEqual(demand.insufficientHistoricalData, true);
    assert.deepStrictEqual(demand.peakBookingHours, []);
    assert.deepStrictEqual(demand.recommendedVisitingHours, []);
    assert.strictEqual(demand.hourlyDemand.length, 14);
  });

  it('validates Gemini JSON strictly against authoritative metrics and rejects fabricated values', () => {
    const authoritative = {
      totalItems: 61,
      totalReservations: 16,
      activeLoans: 2,
      overdueCount: 1,
      finesCollected: 25,
      finesOutstanding: 10,
      mostBorrowed: [{ itemId: 'b1', title: 'Clean Code', count: 4 }],
      categoryUsage: { 'Computer Science': 10 },
      overdueTrend: [{ week: 'W1', overdue: 1 }],
      seatDemand: { insufficientHistoricalData: true }
    };

    const validPayload = {
      catalogMetrics: { totalItems: 61, interpretation: '61 items' },
      loanMetrics: { totalReservations: 16, activeLoans: 2, interpretation: '2 active' },
      fineMetrics: { overdueCount: 1, finesCollected: 25, finesOutstanding: 10, interpretation: '1 overdue' },
      topBorrowedResources: [{ itemId: 'b1', title: 'Clean Code', count: 4 }],
      categoryDistribution: { 'Computer Science': 10 },
      overdueIncidentTrends: [{ week: 'W1', overdue: 1 }],
      seatDemandAnalysis: {
        peakBookingPeriods: [],
        lowDemandPeriods: [],
        recommendedVisitingTimes: [],
        observedPatternExplanation: 'Insufficient history'
      }
    };
    assert.strictEqual(validateAiAnalyticsResponse(validPayload, authoritative).valid, true);

    const hallucinated = {
      ...validPayload,
      catalogMetrics: { totalItems: 999, interpretation: 'Hallucinated' }
    };
    assert.strictEqual(validateAiAnalyticsResponse(hallucinated, authoritative).valid, false);

    const inventedPeak = {
      ...validPayload,
      seatDemandAnalysis: { peakBookingPeriods: ['14:00'], lowDemandPeriods: [], recommendedVisitingTimes: [] }
    };
    assert.strictEqual(validateAiAnalyticsResponse(inventedPeak, authoritative).valid, false);
  });

  it('caches verified Gemini responses and falls back cleanly on Gemini error without throwing', async () => {
    const { firestore } = require('../server/firebase');
    const origCol = firestore.collection.bind(firestore);

    const fakeSnap = (docs) => ({
      docs: docs.map((d) => ({ id: d.id, data: () => d })),
      size: docs.length,
      empty: docs.length === 0
    });
    const fakeCol = (docs) => ({
      limit: () => ({ get: async () => fakeSnap(docs) }),
      doc: (id) => ({ get: async () => ({ exists: Boolean(docs[0]), id, data: () => docs[0] }) }),
      get: async () => fakeSnap(docs)
    });

    firestore.collection = (name) => {
      if (name === 'items') return fakeCol([{ id: 'i1', title: 'DDIA', category: 'CS' }]);
      if (name === 'reservations') return fakeCol([{ id: 'r1', itemId: 'i1', status: 'active' }]);
      if (name === 'fines') return fakeCol([{ id: 'f1', amount: 15, paid: true }]);
      if (name === 'library_config') return fakeCol([{ id: 'main-library', totalCapacity: 2500, openingTime: '08:00', closingTime: '22:00' }]);
      return fakeCol([]);
    };

    try {
      let geminiCalls = 0;
      setGeminiAdapter(async () => {
        geminiCalls += 1;
        return {
          model: 'gemini-3.5-flash-lite',
          text: JSON.stringify({
            catalogMetrics: { totalItems: 1, interpretation: '1 item' },
            loanMetrics: { totalReservations: 1, activeLoans: 1, interpretation: '1 active' },
            fineMetrics: { overdueCount: 0, finesCollected: 15, finesOutstanding: 0, interpretation: 'All paid' },
            topBorrowedResources: [{ itemId: 'i1', title: 'DDIA', count: 1 }],
            categoryDistribution: { CS: 1 },
            overdueIncidentTrends: Array.from({ length: 6 }, (_, i) => ({ week: `W${i + 1}`, overdue: 0 })),
            seatDemandAnalysis: {
              peakBookingPeriods: [],
              lowDemandPeriods: [],
              recommendedVisitingTimes: [],
              observedPatternExplanation: 'Insufficient booking history.',
              supportingEvidence: '0 non-Viva bookings.',
              analysisLimitations: 'Fresh database.',
              disclaimer: 'Does not guarantee future availability.'
            }
          })
        };
      });

      const first = await generateAiAnalytics({ forceRefresh: false });
      assert.strictEqual(first.aiMeta.aiGenerated, true);
      assert.strictEqual(first.aiMeta.status, 'LIVE');
      assert.strictEqual(geminiCalls, 1);

      const second = await generateAiAnalytics({ forceRefresh: false });
      assert.strictEqual(second.aiMeta.aiGenerated, true);
      assert.strictEqual(second.aiMeta.status, 'CACHED');
      assert.strictEqual(geminiCalls, 1);

      // Force refresh with failing Gemini -> safe fallback
      setGeminiAdapter(async () => {
        const err = new Error('429 Quota exceeded');
        err.status = 429;
        throw err;
      });
      const fallback = await generateAiAnalytics({ forceRefresh: true });
      assert.strictEqual(fallback.aiMeta.aiGenerated, false);
      assert.strictEqual(fallback.aiMeta.status, 'RATE_LIMITED');
      assert.strictEqual(fallback.totalItems, 1);
    } finally {
      firestore.collection = origCol;
    }
  });

  it('enforces admin/lab_manager RBAC on /api/analytics/overview', () => {
    const routeSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'analytics.js'), 'utf8');
    assert.match(routeSrc, /allowRoles\('admin',\s*'lab_manager'\)/);
  });
});
