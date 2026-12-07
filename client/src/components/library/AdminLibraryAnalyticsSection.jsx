import React, { useCallback, useEffect, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import { API } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import Badge from '../common/Badge.jsx';

const REPORT_TYPES = [
  { id: 'occupancy', label: 'Occupancy' },
  { id: 'daily-visitors', label: 'Daily Visitors' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'no-shows', label: 'No-Shows' },
  { id: 'overstays', label: 'Overstays' },
  { id: 'waitlist', label: 'Waitlist' },
  { id: 'capacity-utilization', label: 'Capacity Utilization' }
];

export default function AdminLibraryAnalyticsSection({ libraryEventVersion = 0 }) {
  const { token } = useAuth();
  const { success, error } = useToast();

  const [range, setRange] = useState('7d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [analytics, setAnalytics] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exportingType, setExportingType] = useState('');

  const occChartRef = useRef(null);
  const peakChartRef = useRef(null);
  const chartInstances = useRef({});

  const loadAnalyticsAndAlerts = useCallback(async () => {
    try {
      setLoading(true);
      const params = { range };
      if (range === 'custom' && customStart && customEnd) {
        params.startDate = customStart;
        params.endDate = customEnd;
      }
      const [anRes, alRes] = await Promise.all([
        API.get('/api/library/analytics/overview', { params }),
        API.get('/api/library/admin/alerts').catch(() => ({ alerts: [] }))
      ]);
      setAnalytics(anRes);
      setAlerts(alRes?.alerts || []);
    } catch (err) {
      error(err?.message || 'Failed to load library analytics');
    } finally {
      setLoading(false);
    }
  }, [range, customStart, customEnd, error]);

  useEffect(() => {
    if (range === 'custom' && (!customStart || !customEnd)) return;
    loadAnalyticsAndAlerts();
  }, [loadAnalyticsAndAlerts, libraryEventVersion, range, customStart, customEnd]);

  // Render Chart.js visualizations
  useEffect(() => {
    if (!analytics) return undefined;

    if (chartInstances.current.occ) {
      chartInstances.current.occ.destroy();
    }
    if (chartInstances.current.peak) {
      chartInstances.current.peak.destroy();
    }

    const series = analytics.occupancy?.hourlySeries || [];
    if (occChartRef.current && series.length > 0) {
      chartInstances.current.occ = new Chart(occChartRef.current, {
        type: 'line',
        data: {
          labels: series.map((s) => s.label),
          datasets: [
            {
              label: 'Recorded Occupancy',
              data: series.map((s) => s.occupancy),
              borderColor: '#4f46e5',
              backgroundColor: 'rgba(79,70,229,0.12)',
              tension: 0.25,
              fill: true
            },
            {
              label: 'Allocated Capacity',
              data: series.map((s) => s.allocated),
              borderColor: '#f59e0b',
              borderDash: [5, 5],
              tension: 0.25,
              fill: false
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: { y: { beginAtZero: true } }
        }
      });
    }

    const peakHours = analytics.occupancy?.peakHours || [];
    if (peakChartRef.current && peakHours.length > 0) {
      chartInstances.current.peak = new Chart(peakChartRef.current, {
        type: 'bar',
        data: {
          labels: peakHours.map((h) => h.label),
          datasets: [
            {
              label: 'Avg Simultaneous Occupancy',
              data: peakHours.map((h) => h.avgOccupancy ?? 0),
              backgroundColor: '#7c3aed',
              borderRadius: 6
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: { y: { beginAtZero: true } }
        }
      });
    }

    return () => {
      if (chartInstances.current.occ) chartInstances.current.occ.destroy();
      if (chartInstances.current.peak) chartInstances.current.peak.destroy();
    };
  }, [analytics]);

  const handleEvaluateAlerts = async () => {
    try {
      const res = await API.post('/api/library/admin/alerts/evaluate');
      success(`Evaluated alerts: ${res?.triggeredCount || 0} new alert(s) triggered.`);
      loadAnalyticsAndAlerts();
    } catch (err) {
      error(err?.message || 'Failed to evaluate alerts');
    }
  };

  const handleResolveAlert = async (alertId) => {
    try {
      await API.post(`/api/library/admin/alerts/${alertId}/resolve`, {
        note: 'Resolved via Smart Control Centre'
      });
      success('Operational alert resolved.');
      loadAnalyticsAndAlerts();
    } catch (err) {
      error(err?.message || 'Failed to resolve alert');
    }
  };

  const handleExportCsv = async (reportType) => {
    if (!token) return;
    setExportingType(reportType);
    try {
      const qs = new URLSearchParams({ type: reportType, range });
      if (range === 'custom' && customStart && customEnd) {
        qs.set('startDate', customStart);
        qs.set('endDate', customEnd);
      }
      const baseUrl = import.meta.env.VITE_API_URL || '';
      const res = await fetch(`${baseUrl}/api/library/admin/reports/export?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include'
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `library-${reportType}-${range}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      success(`Exported ${reportType} CSV report.`);
    } catch (err) {
      error(err?.message || 'Failed to export CSV report');
    } finally {
      setExportingType('');
    }
  };

  const openAlerts = alerts.filter((a) => a.status === 'OPEN');

  const heatCellColor = (cell) => {
    if (!cell.hasData) return 'bg-slate-100 dark:bg-slate-800/60 text-slate-400';
    if (cell.utilizationPct >= 80) return 'bg-rose-500 text-white';
    if (cell.utilizationPct >= 55) return 'bg-amber-400 text-slate-900';
    if (cell.utilizationPct >= 25) return 'bg-indigo-400 text-white';
    return 'bg-emerald-200 dark:bg-emerald-900/50 text-emerald-900 dark:text-emerald-200';
  };

  return (
    <div className="space-y-6">
      {/* Operational Alerts Panel */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Operational Alerts ({openAlerts.length} Open)
            </h2>
            <p className="text-xs text-slate-500">
              Threshold, capacity exhaustion, overstay conflict, and counter drift alerts.
            </p>
          </div>
          <button
            type="button"
            onClick={handleEvaluateAlerts}
            className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold"
          >
            Evaluate Alerts Now
          </button>
        </div>

        {openAlerts.length === 0 ? (
          <p className="text-xs text-emerald-600 font-semibold">No open operational alerts.</p>
        ) : (
          <div className="space-y-2">
            {openAlerts.map((a) => (
              <div
                key={a.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <Badge variant={a.severity === 'critical' ? 'danger' : 'warning'}>{a.severity}</Badge>
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{a.title}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{a.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleResolveAlert(a.id)}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold flex-shrink-0"
                >
                  Resolve
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Analytics Filter Bar & CSV Reports */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Historical Occupancy &amp; Utilization Analytics
            </h2>
            <p className="text-xs text-slate-500">
              Asia/Kolkata calendar boundaries • Computed from genuine bookings, attendance, waitlist &amp; snapshots.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {['today', 'yesterday', '7d', '30d', 'custom'].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize ${
                  range === r
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {r}
              </button>
            ))}
            {range === 'custom' && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
              </div>
            )}
          </div>
        </div>

        {loading && !analytics ? (
          <p className="text-xs text-slate-500 py-4">Loading historical analytics...</p>
        ) : analytics && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
                <p className="text-[11px] text-slate-500 font-semibold">Peak Simultaneous</p>
                <p className="text-xl font-bold text-indigo-600 mt-0.5">{analytics.occupancy.peakSimultaneousOccupancy}</p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
                <p className="text-[11px] text-slate-500 font-semibold">Unique / Total Visits</p>
                <p className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {analytics.visitors.uniqueVisitors} / {analytics.visitors.totalVisits}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
                <p className="text-[11px] text-slate-500 font-semibold">Seat-Hours Utilized</p>
                <p className="text-xl font-bold text-emerald-600 mt-0.5">
                  {analytics.efficiency.occupiedSeatHours}h ({analytics.efficiency.bookingUtilizationPct}%)
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
                <p className="text-[11px] text-slate-500 font-semibold">Completion / Waitlist Conv.</p>
                <p className="text-xl font-bold text-purple-600 mt-0.5">
                  {analytics.bookings.completionRatePct}% / {analytics.waitlist.conversionRatePct}%
                </p>
              </div>
            </div>

            {/* Chart.js Row */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40">
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-3">
                  Hourly Occupancy vs Allocated Capacity
                </h3>
                <div className="h-56">
                  {(analytics.occupancy.hourlySeries || []).length === 0 ? (
                    <p className="text-xs text-slate-500">No occupancy intervals recorded in this date range.</p>
                  ) : (
                    <canvas ref={occChartRef} />
                  )}
                </div>
              </div>
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40">
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-3">
                  Average Occupancy by Hour of Day
                </h3>
                <div className="h-56">
                  <canvas ref={peakChartRef} />
                </div>
              </div>
            </div>

            {/* Weekly Heatmap */}
            <div className="pt-2 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Weekly Occupancy Heatmap (Day × Operating Hour)
                </h3>
                <div className="flex items-center gap-2 text-[10px] text-slate-500">
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">No data</span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-200 text-emerald-900">&lt;25%</span>
                  <span className="px-1.5 py-0.5 rounded bg-indigo-400 text-white">25–54%</span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-900">55–79%</span>
                  <span className="px-1.5 py-0.5 rounded bg-rose-500 text-white">80%+</span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[10px] border-separate border-spacing-1">
                  <thead>
                    <tr>
                      <th className="text-left text-slate-500 pr-2">Day</th>
                      {(analytics.heatmap?.[0]?.hours || []).map((h) => (
                        <th key={h.hour} className="text-center text-slate-500 font-medium">
                          {String(h.hour).padStart(2, '0')}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(analytics.heatmap || []).map((row) => (
                      <tr key={row.dayOfWeek}>
                        <td className="font-bold text-slate-700 dark:text-slate-300 pr-2">{row.dayLabel}</td>
                        {row.hours.map((cell) => (
                          <td
                            key={cell.hour}
                            title={
                              cell.hasData
                                ? `${row.dayLabel} ${cell.hour}:00 — Avg ${cell.avgOccupancy} (${cell.utilizationPct}%, ${cell.sampleCount} samples)`
                                : `${row.dayLabel} ${cell.hour}:00 — Insufficient data`
                            }
                            className={`text-center py-1 rounded ${heatCellColor(cell)}`}
                          >
                            {cell.hasData ? Math.round(cell.avgOccupancy) : '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* CSV Exports */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2">
                Export Date-Filtered CSV Reports
              </p>
              <div className="flex flex-wrap gap-2">
                {REPORT_TYPES.map((rep) => (
                  <button
                    key={rep.id}
                    type="button"
                    disabled={exportingType === rep.id}
                    onClick={() => handleExportCsv(rep.id)}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-slate-200 text-xs font-semibold disabled:opacity-50"
                  >
                    {exportingType === rep.id ? 'Exporting...' : `⬇ ${rep.label}`}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
