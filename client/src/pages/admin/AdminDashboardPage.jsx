// ============================================
// ADMINDASHBOARDPAGE.JSX - Admin Analytics & KPI Metrics
// Covers Syllabus:
// - Point 31-33: Functional Components
// - Point 35: useState for Analytics Data & Canvas Refs
// - Point 39-40: useEffect with Chart.js Lifecycle Management & Cleanup (.destroy)
// - Point 44: Axios GET /api/analytics/overview
// ============================================

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Chart from 'chart.js/auto';
import { API } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';

export default function AdminDashboardPage() {
  const { success, error } = useToast();
  const [analytics, setAnalytics] = useState(null);
  const [dbStatus, setDbStatus] = useState(null);
  const [dbBusy, setDbBusy] = useState(false);
  const [aiRefreshing, setAiRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);

  // Canvas Refs
  const mostBorrowedCanvasRef = useRef(null);
  const categoryCanvasRef = useRef(null);
  const overdueCanvasRef = useRef(null);
  const seatDemandCanvasRef = useRef(null);

  // Chart instances ref for cleanup
  const chartInstancesRef = useRef({});

  const fetchAnalytics = useCallback(async (forceRefresh = false) => {
    const isRefresh = forceRefresh === true;
    try {
      if (isRefresh) {
        setAiRefreshing(true);
      } else {
        setLoading(true);
      }
      setFetchError(null);
      const endpoint = isRefresh ? '/api/analytics/overview?refresh=true' : '/api/analytics/overview';
      const [data, dbRes] = await Promise.all([
        API.get(endpoint),
        API.get('/api/admin/database/status').catch(() => null)
      ]);
      setAnalytics(data);
      if (dbRes) setDbStatus(dbRes);
      if (isRefresh) {
        if (data?.aiMeta?.aiGenerated) {
          success?.('AI analytics refreshed from Gemini');
        } else {
          error(data?.aiMeta?.reason || 'Gemini unavailable; showing verified fallback analytics');
        }
      }
    } catch (err) {
      const msg = err.message || 'Failed to load analytics overview';
      if (!isRefresh) setFetchError(msg);
      error(msg);
    } finally {
      setLoading(false);
      setAiRefreshing(false);
    }
  }, [error, success]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  // Render Chart.js charts upon data availability
  useEffect(() => {
    if (!analytics || loading) return;

    // Destroy existing chart instances before re-creating
    Object.values(chartInstancesRef.current).forEach((chart) => {
      if (chart && typeof chart.destroy === 'function') {
        chart.destroy();
      }
    });
    chartInstancesRef.current = {};

    // 1. Most Borrowed Chart (Bar)
    if (mostBorrowedCanvasRef.current && analytics.mostBorrowed) {
      const labels = analytics.mostBorrowed.map((i) => i.title || 'Item');
      const counts = analytics.mostBorrowed.map((i) => i.count || 0);

      chartInstancesRef.current.mostBorrowed = new Chart(mostBorrowedCanvasRef.current, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Times Borrowed',
              data: counts,
              backgroundColor: '#4F46E5',
              borderRadius: 8,
            },
          ],
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: false },
          },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // 2. Category Distribution Chart (Doughnut)
    if (categoryCanvasRef.current && analytics.categoryUsage) {
      const labels = Object.keys(analytics.categoryUsage);
      const values = Object.values(analytics.categoryUsage);

      chartInstancesRef.current.category = new Chart(categoryCanvasRef.current, {
        type: 'doughnut',
        data: {
          labels,
          datasets: [
            {
              data: values,
              backgroundColor: [
                '#4F46E5',
                '#10B981',
                '#F59E0B',
                '#F43F5E',
                '#0EA5E9',
                '#8B5CF6',
              ],
            },
          ],
        },
        options: {
          responsive: true,
          plugins: {
            legend: { position: 'bottom' },
          },
        },
      });
    }

    // 3. Overdue Trend Chart (Line)
    if (overdueCanvasRef.current && analytics.overdueTrend) {
      const labels = analytics.overdueTrend.map((t) => t.week || 'Week');
      const dataPoints = analytics.overdueTrend.map((t) => t.overdue || 0);

      chartInstancesRef.current.overdue = new Chart(overdueCanvasRef.current, {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: 'Overdue Items',
              data: dataPoints,
              borderColor: '#F43F5E',
              backgroundColor: 'rgba(244,63,94,0.1)',
              fill: true,
              tension: 0.35,
            },
          ],
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: false },
          },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // 4. Hourly Seat Demand Chart (Bar)
    if (seatDemandCanvasRef.current && Array.isArray(analytics.seatDemand?.hourlyDemand)) {
      const rows = analytics.seatDemand.hourlyDemand;
      chartInstancesRef.current.seatDemand = new Chart(seatDemandCanvasRef.current, {
        type: 'bar',
        data: {
          labels: rows.map((r) => r.hour),
          datasets: [
            {
              label: 'Avg Booking Demand',
              data: rows.map((r) => r.avgBookingDemand || 0),
              backgroundColor: '#4F46E5',
              borderRadius: 6,
            },
            {
              label: 'Avg Physical Occupancy',
              data: rows.map((r) => r.avgPhysicalOccupancy || 0),
              backgroundColor: '#10B981',
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom' },
          },
          scales: {
            y: { beginAtZero: true, ticks: { precision: 0 } },
          },
        },
      });
    }

    // Cleanup function: destroy charts on unmount or refresh (Point 39 cleanup)
    return () => {
      Object.values(chartInstancesRef.current).forEach((chart) => {
        if (chart && typeof chart.destroy === 'function') {
          chart.destroy();
        }
      });
      chartInstancesRef.current = {};
    };
  }, [analytics, loading]);

  if (loading) {
    return <LoadingSpinner text="Computing library & lab metrics..." />;
  }

  if (fetchError || !analytics) {
    return (
      <EmptyState
        icon="⚠️"
        title="Unable to Load Analytics"
        description={fetchError || 'Analytics data is currently unavailable.'}
        actionLabel="Retry"
        onAction={fetchAnalytics}
      />
    );
  }

  const kpis = [
    { label: 'Total Catalog Items', value: analytics?.totalItems ?? 0, icon: '📦', color: 'text-indigo-600', bg: 'bg-indigo-50 dark:bg-indigo-950/40' },
    { label: 'Active Loans', value: analytics?.activeLoans ?? 0, icon: '📖', color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-950/40' },
    { label: 'Overdue Penalties', value: analytics?.overdueCount ?? 0, icon: '⚠️', color: 'text-rose-600', bg: 'bg-rose-50 dark:bg-rose-950/40' },
    { label: 'Fines Collected', value: `$${(analytics?.finesCollected ?? 0).toFixed(2)}`, icon: '💰', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-950/40' },
  ];

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Title */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
              System Analytics &amp; Intelligence
            </h1>
            {analytics?.aiMeta?.aiGenerated ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                ✨ AI-Powered ({analytics.aiMeta.cached ? 'Cached' : 'Live'})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                Verified Fallback ({analytics?.aiMeta?.status || 'OFFLINE'})
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            High-level operational overview, resource turnover, and penalty metrics.
            {analytics?.aiMeta?.generatedAt && (
              <span className="ml-2 text-[11px] text-slate-400">
                • Last AI analysis: {new Date(analytics.aiMeta.generatedAt).toLocaleString()}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={aiRefreshing}
          onClick={() => fetchAnalytics(true)}
          className="px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 text-xs font-semibold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
        >
          {aiRefreshing ? 'Refreshing AI...' : '✨ Refresh AI Analysis'}
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center justify-between"
          >
            <div>
              <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                {kpi.label}
              </span>
              <div className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 mt-2">
                {kpi.value}
              </div>
            </div>
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center text-2xl ${kpi.bg} ${kpi.color}`}>
              {kpi.icon}
            </div>
          </div>
        ))}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Most Borrowed Resources */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-1">
            Top Borrowed Resources
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Most requested titles and lab equipment across all departments
          </p>
          <div className="h-64 flex items-center justify-center">
            <canvas ref={mostBorrowedCanvasRef} />
          </div>
        </div>

        {/* Category Breakdown */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-1">
            Category Utilization
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Distribution of resources across categories
          </p>
          <div className="h-64 flex items-center justify-center">
            <canvas ref={categoryCanvasRef} />
          </div>
        </div>

        {/* Overdue Items Trend */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm lg:col-span-2">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-1">
            Overdue Incident Trends
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Weekly count of items kept past their scheduled return date
          </p>
          <div className="h-64 flex items-center justify-center">
            <canvas ref={overdueCanvasRef} />
          </div>
        </div>
      </div>

      {/* Database & Failover Status Panel */}
      {dbStatus && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                Database &amp; Failover Status
              </h3>
              <p className="text-xs text-slate-400">
                Active: <strong>{dbStatus.activeDb}</strong> • Mode: <strong>{dbStatus.mode}</strong> • Pending ops: <strong>{dbStatus.sync?.pendingOperations ?? 0}</strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={dbBusy}
                onClick={async () => {
                  setDbBusy(true);
                  try {
                    const res = await API.post('/api/admin/database/sync', {});
                    setDbStatus(res.status);
                    success?.('Firestore → MongoDB sync complete');
                  } catch (err) {
                    error(err.message || 'Sync unavailable');
                  } finally {
                    setDbBusy(false);
                  }
                }}
                className="px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 text-xs font-semibold text-indigo-600 dark:text-indigo-300 disabled:opacity-50"
              >
                🔄 Sync Replica
              </button>
              {dbStatus.activeDb === 'firestore' ? (
                <button
                  type="button"
                  disabled={dbBusy || !dbStatus.mongodb?.isConnected || !dbStatus.sync?.replicaVerified}
                  onClick={async () => {
                    setDbBusy(true);
                    try {
                      const res = await API.post('/api/admin/database/failover', {});
                      setDbStatus(res.status);
                      success?.('Switched active DB to MongoDB Atlas');
                    } catch (err) {
                      error(err.message || 'Failover blocked');
                    } finally {
                      setDbBusy(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-700 dark:text-amber-300 disabled:opacity-50"
                >
                  ⚡ Switch to MongoDB
                </button>
              ) : (
                <button
                  type="button"
                  disabled={dbBusy}
                  onClick={async () => {
                    setDbBusy(true);
                    try {
                      const res = await API.post('/api/admin/database/failback', {});
                      setDbStatus(res.status);
                      success?.('Reconciled & restored Firestore primary');
                    } catch (err) {
                      error(err.message || 'Failback blocked');
                    } finally {
                      setDbBusy(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-800 text-xs font-semibold text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                >
                  ✓ Reconcile &amp; Failback
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Primary (Firestore)</div>
              <div className="font-bold mt-0.5">
                {dbStatus.firestore?.usingEmulator ? 'Local Emulator' : (dbStatus.firestore?.circuitOpen ? 'Circuit Open (Quota/Err)' : 'Connected')}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Secondary (MongoDB Atlas)</div>
              <div className="font-bold mt-0.5">
                {dbStatus.mongodb?.isConnected ? `Connected (${dbStatus.mongodb.activeDatabase})` : (dbStatus.mongodb?.isConfigured ? 'Unavailable / IP Whitelist' : 'Not Configured')}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Replica Readiness</div>
              <div className="font-bold mt-0.5">
                {dbStatus.sync?.replicaVerified ? `Verified (${dbStatus.sync.lastSyncAt?.slice(0, 19)})` : 'Not Yet Synced'}
              </div>
            </div>
          </div>
          {dbStatus.lastError && (
            <p className="text-[11px] text-rose-500">Last DB Notice: {dbStatus.lastError}</p>
          )}
        </div>
      )}

      {/* AI Seat Demand & Availability Analysis */}
      {analytics?.seatDemand && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-800 dark:text-slate-200">
                AI Seat Demand &amp; Availability Analysis
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {analytics.seatDemand.timezone} • Hours {analytics.seatDemand.operatingHours} • Capacity {analytics.seatDemand.totalCapacity.toLocaleString()} seats • Non-Viva sample: {analytics.seatDemand.sampleSizeBookings} booking(s)
              </p>
            </div>
            <div className="text-xs text-right text-slate-500 dark:text-slate-400">
              <div>
                Physical occupancy: <strong>{analytics.seatDemand.currentLiveSnapshot?.recordedPhysicalOccupancy ?? 0}</strong> • Reserved (not arrived): <strong>{analytics.seatDemand.currentLiveSnapshot?.reservedNotArrived ?? 0}</strong>
              </div>
              <div>
                Remaining bookable now: <strong>{(analytics.seatDemand.currentLiveSnapshot?.remainingBookableCapacity ?? analytics.seatDemand.totalCapacity).toLocaleString()}</strong> seats
              </div>
            </div>
          </div>

          {analytics.seatDemand.insufficientHistoricalData && (
            <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
              Insufficient historical booking data ({analytics.seatDemand.sampleSizeBookings} verified non-Viva booking(s) recorded). Peak/off-peak predictions are withheld until sufficient genuine history accumulates; live seat capacity remains available above.
            </div>
          )}

          <div className="h-64 flex items-center justify-center">
            <canvas ref={seatDemandCanvasRef} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Most Frequently Booked Hours</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.mostBookedHours?.length ? analytics.seatDemand.mostBookedHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Least Frequently Booked Hours</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.leastBookedHours?.length ? analytics.seatDemand.leastBookedHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Hours with Most Available Seats</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.mostAvailableHours?.length ? analytics.seatDemand.mostAvailableHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Highest Physical Occupancy Hours</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.highestOccupancyHours?.length ? analytics.seatDemand.highestOccupancyHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Peak Booking Hours</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.peakBookingHours?.length ? analytics.seatDemand.peakBookingHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
              <div className="text-slate-400">Recommended Visiting Hours</div>
              <div className="font-bold mt-0.5">
                {analytics.seatDemand.recommendedVisitingHours?.length ? analytics.seatDemand.recommendedVisitingHours.join(', ') : 'Insufficient data'}
              </div>
            </div>
          </div>

          {analytics.seatDemand.aiExplanation && (
            <div className="p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/60 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <div className="font-bold text-indigo-700 dark:text-indigo-300">Gemini Pattern Analysis</div>
              <p>{analytics.seatDemand.aiExplanation}</p>
              {analytics.seatDemand.analysisLimitations && (
                <p className="text-slate-500 dark:text-slate-400">Limitations: {analytics.seatDemand.analysisLimitations}</p>
              )}
              <p className="text-[11px] text-slate-400 pt-1">
                {analytics.seatDemand.disclaimer || 'Historical observations do not guarantee future seat availability.'}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
