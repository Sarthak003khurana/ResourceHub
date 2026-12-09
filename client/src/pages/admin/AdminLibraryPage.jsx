// ============================================
// ADMINLIBRARYPAGE.JSX - Stage 2A Admin Library Control & Configuration
// ============================================

import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { API } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { useNotifications } from '../../context/NotificationContext.jsx';
import AdminLibraryAnalyticsSection from '../../components/library/AdminLibraryAnalyticsSection.jsx';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import Badge from '../../components/common/Badge.jsx';
import Modal from '../../components/common/Modal.jsx';

export default function AdminLibraryPage() {
  const { isAdmin } = useAuth();
  const { success, error } = useToast();
  const { sseConnected, libraryEventVersion } = useNotifications();

  const [overview, setOverview] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [rfidCards, setRfidCards] = useState([]);
  const [accessLogs, setAccessLogs] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [activeSessions, setActiveSessions] = useState([]);
  const [overstays, setOverstays] = useState([]);
  const [noShows, setNoShows] = useState([]);
  const [adminWaitlist, setAdminWaitlist] = useState([]);
  const [schedulerStatus, setSchedulerStatus] = useState(null);
  const [reconcileResult, setReconcileResult] = useState(null);
  const [reconcileReason, setReconcileReason] = useState('');
  const [walkInEmail, setWalkInEmail] = useState('');
  const [walkInDuration, setWalkInDuration] = useState(60);
  const [walkInSubmitting, setWalkInSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);

  // RFID register form
  const [rfidUid, setRfidUid] = useState('');
  const [rfidUserId, setRfidUserId] = useState('');
  const [rfidLabel, setRfidLabel] = useState('Student ID Card');
  const [registeringRfid, setRegisteringRfid] = useState(false);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');

  // Config form state
  const [cfgForm, setCfgForm] = useState(null);
  const [savingCfg, setSavingCfg] = useState(false);

  // Cancel modal state
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setFetchError(null);
      const [ovRes, bkRes, rfidRes, logsRes, attRes, usersRes, sessRes, overRes, nsRes, wlRes, schedRes] = await Promise.all([
        API.get('/api/library/admin/overview'),
        API.get('/api/library/admin/bookings', {
          params: {
            q: searchQ || undefined,
            status: statusFilter || undefined,
            date: dateFilter || undefined
          }
        }),
        API.get('/api/library/admin/rfid/cards').catch(() => ({ cards: [] })),
        API.get('/api/library/admin/access-logs', { params: { limit: 20 } }).catch(() => ({ logs: [] })),
        API.get('/api/library/admin/attendance', { params: { limit: 20 } }).catch(() => ({ attendance: [] })),
        isAdmin ? API.get('/api/auth/users').catch(() => []) : Promise.resolve([]),
        API.get('/api/library/admin/sessions').catch(() => ({ sessions: [] })),
        API.get('/api/library/admin/overstays').catch(() => ({ overstays: [] })),
        API.get('/api/library/admin/no-shows').catch(() => ({ noShows: [] })),
        API.get('/api/library/admin/waitlist').catch(() => ({ waitlist: [] })),
        API.get('/api/library/admin/scheduler').catch(() => null)
      ]);
      setOverview(ovRes);
      setCfgForm(ovRes.config);
      setBookings(bkRes.bookings || []);
      setRfidCards(rfidRes.cards || []);
      setAccessLogs(logsRes.logs || []);
      setAttendance(attRes.attendance || []);
      setUsersList(Array.isArray(usersRes) ? usersRes : []);
      setActiveSessions(sessRes.sessions || []);
      setOverstays(overRes.overstays || []);
      setNoShows(nsRes.noShows || []);
      setAdminWaitlist(wlRes.waitlist || []);
      setSchedulerStatus(schedRes);
    } catch (err) {
      const msg = err.message || 'Failed to load library admin console';
      setFetchError(msg);
      error(msg);
    } finally {
      setLoading(false);
    }
  }, [error, searchQ, statusFilter, dateFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData, libraryEventVersion]);

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    if (!isAdmin || !cfgForm) return;
    setSavingCfg(true);
    try {
      const payload = {
        ...cfgForm,
        totalCapacity: Number(cfgForm.totalCapacity),
        minDurationMinutes: Number(cfgForm.minDurationMinutes),
        maxDurationMinutes: Number(cfgForm.maxDurationMinutes),
        minAdvanceMinutes: Number(cfgForm.minAdvanceMinutes || 0),
        maxAdvanceDays: Number(cfgForm.maxAdvanceDays),
        maxActiveReservationsPerUser: Number(cfgForm.maxActiveReservationsPerUser),
        entryGraceMinutes: Number(cfgForm.entryGraceMinutes),
        overstayGraceMinutes: Number(cfgForm.overstayGraceMinutes),
        maxExtensions: Number(cfgForm.maxExtensions),
        extensionMinutes: Number(cfgForm.extensionMinutes),
        maxTotalSessionMinutes: Number(cfgForm.maxTotalSessionMinutes || 300),
        waitlistOfferValidityMinutes: Number(cfgForm.waitlistOfferValidityMinutes || 10),
        allowWalkIn: Boolean(cfgForm.allowWalkIn),
        cancellationCutoffMinutes: Number(cfgForm.cancellationCutoffMinutes),
        testingMode: cfgForm.testingMode
          ? {
              ...cfgForm.testingMode,
              enabled: Boolean(cfgForm.testingMode.enabled),
              allowImmediateBooking: cfgForm.testingMode.allowImmediateBooking !== false,
              minAdvanceBookingMinutes: Number(cfgForm.testingMode.minAdvanceBookingMinutes || 0),
              minDurationMinutes: Number(cfgForm.testingMode.minDurationMinutes || 1),
              defaultDurationMinutes: Number(cfgForm.testingMode.defaultDurationMinutes || 2),
              maxDurationMinutes: Number(cfgForm.testingMode.maxDurationMinutes || 10),
              entryGraceSeconds: Number(cfgForm.testingMode.entryGraceSeconds || 90),
              firstReminderSecondsBeforeEnd: Number(cfgForm.testingMode.firstReminderSecondsBeforeEnd || 60),
              finalReminderSecondsBeforeEnd: Number(cfgForm.testingMode.finalReminderSecondsBeforeEnd || 30),
              overstayGraceSeconds: Number(cfgForm.testingMode.overstayGraceSeconds || 10),
              schedulerIntervalMs: Number(cfgForm.testingMode.schedulerIntervalMs || 5000),
              allowedUserIds: Array.isArray(cfgForm.testingMode.allowedUserIds)
                ? cfgForm.testingMode.allowedUserIds
                : []
            }
          : undefined
      };
      const res = await API.put('/api/library/admin/config', payload);
      setCfgForm(res.config);
      success('Library configuration saved!');
      fetchData();
    } catch (err) {
      error(err.message || 'Failed to update library configuration');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleSaveVivaSettings = async (overrideEnabled = null) => {
    if (!isAdmin || !cfgForm) return;
    setSavingCfg(true);
    const tm = cfgForm.testingMode || {};
    const nextEnabled = overrideEnabled !== null ? Boolean(overrideEnabled) : Boolean(tm.enabled);
    const extArr = Array.isArray(tm.extensionOptionsMinutes)
      ? tm.extensionOptionsMinutes.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : String(tm.extensionOptionsMinutes || '1,2,5')
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0);

    try {
      const res = await API.put('/api/library/admin/config', {
        testingMode: {
          ...tm,
          enabled: nextEnabled,
          allowImmediateBooking: tm.allowImmediateBooking !== false,
          minAdvanceBookingMinutes: Number(tm.minAdvanceBookingMinutes ?? 0),
          minDurationMinutes: Number(tm.minDurationMinutes ?? 1),
          defaultDurationMinutes: Number(tm.defaultDurationMinutes ?? 2),
          maxDurationMinutes: Number(tm.maxDurationMinutes ?? 10),
          entryGraceSeconds: Number(tm.entryGraceSeconds ?? 90),
          firstReminderSecondsBeforeEnd: Number(tm.firstReminderSecondsBeforeEnd ?? 60),
          finalReminderSecondsBeforeEnd: Number(tm.finalReminderSecondsBeforeEnd ?? 30),
          overstayGraceSeconds: Number(tm.overstayGraceSeconds ?? 10),
          schedulerIntervalMs: Number(tm.schedulerIntervalMs ?? 5000),
          extensionOptionsMinutes: extArr.length > 0 ? extArr : [1, 2, 5],
          allowOutsideOperatingHours: tm.allowOutsideOperatingHours !== false,
          allowedUserIds: Array.isArray(tm.allowedUserIds) ? tm.allowedUserIds : []
        }
      });
      setCfgForm(res.config);
      success(
        nextEnabled
          ? 'Global Viva Mode enabled and settings saved.'
          : 'Normal operating mode restored. Active demo sessions remain intact.'
      );
      fetchData();
    } catch (err) {
      error(err.message || 'Failed to save Viva Mode settings');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleAdminCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await API.post(`/api/library/bookings/${cancelTarget.id}/cancel`, {
        reason: cancelReason.trim() || 'Cancelled by administrator'
      });
      success('Reservation cancelled and capacity restored.');
      setCancelTarget(null);
      setCancelReason('');
      fetchData();
    } catch (err) {
      error(err.message || 'Failed to cancel reservation');
    } finally {
      setCancelling(false);
    }
  };

  const handleWalkIn = async (e) => {
    e.preventDefault();
    if (!walkInEmail.trim()) {
      error('Enter patron email for walk-in registration');
      return;
    }
    setWalkInSubmitting(true);
    try {
      const res = await API.post('/api/library/admin/walk-in', {
        email: walkInEmail.trim(),
        durationMinutes: Number(walkInDuration)
      });
      success(res.message || 'Walk-in visitor checked in!');
      setWalkInEmail('');
      fetchData();
    } catch (err) {
      error(err.message || 'Walk-in registration failed');
    } finally {
      setWalkInSubmitting(false);
    }
  };

  const handleRunScheduler = async () => {
    try {
      const res = await API.post('/api/library/admin/scheduler/run', {});
      success(`Scheduler ran: ${res.completed} completed, ${res.failed} failed`);
      fetchData();
    } catch (err) {
      error(err.message || 'Scheduler run failed');
    }
  };

  const handleReconcile = async (applyFix) => {
    try {
      const res = await API.post('/api/library/admin/reconcile', {
        applyFix,
        reason: reconcileReason.trim()
      });
      setReconcileResult(res);
      if (applyFix) {
        success('Capacity counters reconciled!');
        setReconcileReason('');
        fetchData();
      }
    } catch (err) {
      error(err.message || 'Reconciliation failed');
    }
  };

  const handleManualCheckout = async (bookingId) => {
    try {
      await API.post('/api/library/admin/manual-checkout', {
        bookingId,
        reason: 'Manual departure recorded from Library Control'
      });
      success('Manual checkout recorded!');
      fetchData();
    } catch (err) {
      error(err.message || 'Manual checkout failed');
    }
  };

  const handleRegisterRfid = async (e) => {
    e.preventDefault();
    if (!rfidUid.trim() || !rfidUserId) {
      error('Select a user and enter an RFID UID');
      return;
    }
    setRegisteringRfid(true);
    try {
      const res = await API.post('/api/library/admin/rfid/register', {
        cardUid: rfidUid.trim(),
        userId: rfidUserId,
        label: rfidLabel.trim() || 'Student ID Card'
      });
      success(res.message || 'RFID card linked!');
      setRfidUid('');
      fetchData();
    } catch (err) {
      error(err.message || 'Failed to register RFID card');
    } finally {
      setRegisteringRfid(false);
    }
  };

  const handleRevokeRfid = async (cardId) => {
    try {
      await API.post('/api/library/admin/rfid/revoke', { cardId });
      success('RFID card revoked');
      fetchData();
    } catch (err) {
      error(err.message || 'Failed to revoke RFID card');
    }
  };

  if (loading && !overview) {
    return <LoadingSpinner text="Loading Smart Library administration..." />;
  }

  if (fetchError && !overview) {
    return (
      <EmptyState
        icon="🎛️"
        title="Unable to Load Library Control"
        description={fetchError}
        actionLabel="Retry"
        onAction={fetchData}
      />
    );
  }

  const stats = overview?.stats || {};
  const occupancy = overview?.occupancy || {};

  return (
    <div className="space-y-8 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
            Smart Library Control Centre
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Configure capacity, operating hours, RFID cards, and monitor live physical occupancy.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ${
              sseConnected
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${sseConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            {sseConnected ? 'Live Control Sync' : 'Polling Fallback'}
          </span>
          <Link
            to="/admin/library/scanner"
            className="px-5 py-2.5 rounded-2xl bg-gradient-to-r from-[#4648d4] to-[#8127cf] text-white text-xs font-bold shadow-lg shadow-indigo-500/20 w-fit"
          >
            🛂 Open Gate Scanner
          </Link>
        </div>
      </div>

      {/* Prominent Global Viva Mode Controls */}
      {cfgForm && (
        <section className="p-6 rounded-3xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-700/60 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-sm sm:text-base font-black text-amber-950 dark:text-amber-100 uppercase tracking-wider">
                  ⚡ Viva Mode Controls
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    cfgForm.testingMode?.enabled
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {cfgForm.testingMode?.enabled ? 'GLOBAL VIVA MODE ACTIVE' : 'NORMAL MODE ACTIVE'}
                </span>
              </div>
              <p className="text-xs text-amber-800 dark:text-amber-200/90 mt-1">
                Both Global Viva Mode and individual student Viva Mode permission (in Manage Users) are required for short 1–10 minute bookings across Smart Library and ResourceHub AI. Active demo sessions:{' '}
                <strong>{activeSessions.filter((s) => s.booking?.isRapidTest).length}</strong>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {isAdmin && !cfgForm.testingMode?.enabled && (
                <button
                  type="button"
                  disabled={savingCfg}
                  onClick={() => handleSaveVivaSettings(true)}
                  className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-60"
                >
                  Enable Viva Mode
                </button>
              )}
              {cfgForm.testingMode?.enabled && isAdmin && (
                <button
                  type="button"
                  disabled={savingCfg}
                  onClick={() => handleSaveVivaSettings(false)}
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-400 text-amber-900 dark:text-amber-200 text-xs font-bold hover:bg-amber-100 disabled:opacity-60"
                >
                  Disable Viva Mode (Restore Normal)
                </button>
              )}
              <label className="flex items-center gap-2 text-xs font-bold text-amber-950 dark:text-amber-100 cursor-pointer bg-white/70 dark:bg-slate-900/70 px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-700">
                <input
                  type="checkbox"
                  disabled={!isAdmin || savingCfg}
                  checked={Boolean(cfgForm.testingMode?.enabled)}
                  onChange={(e) => handleSaveVivaSettings(e.target.checked)}
                  className="rounded border-amber-400 text-amber-600"
                />
                Enable Global Viva Mode
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Min Advance (min)</label>
              <input
                type="number"
                min="0"
                max="60"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.minAdvanceBookingMinutes ?? 0}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), minAdvanceBookingMinutes: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Min Duration (min)</label>
              <input
                type="number"
                min="1"
                max="30"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.minDurationMinutes ?? 1}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), minDurationMinutes: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Default Duration (min)</label>
              <input
                type="number"
                min="1"
                max="30"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.defaultDurationMinutes ?? 2}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), defaultDurationMinutes: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Max Duration (min)</label>
              <input
                type="number"
                min="1"
                max="60"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.maxDurationMinutes ?? 10}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), maxDurationMinutes: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Entry Grace (sec)</label>
              <input
                type="number"
                min="5"
                max="300"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.entryGraceSeconds ?? 90}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), entryGraceSeconds: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">1st Reminder (sec)</label>
              <input
                type="number"
                min="10"
                max="600"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.firstReminderSecondsBeforeEnd ?? 60}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), firstReminderSecondsBeforeEnd: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Final Reminder (sec)</label>
              <input
                type="number"
                min="5"
                max="300"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.finalReminderSecondsBeforeEnd ?? 30}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), finalReminderSecondsBeforeEnd: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Overstay Grace (sec)</label>
              <input
                type="number"
                min="5"
                max="300"
                disabled={!isAdmin}
                value={cfgForm.testingMode?.overstayGraceSeconds ?? 10}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), overstayGraceSeconds: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Extensions (min)</label>
              <input
                type="text"
                disabled={!isAdmin}
                value={
                  Array.isArray(cfgForm.testingMode?.extensionOptionsMinutes)
                    ? cfgForm.testingMode.extensionOptionsMinutes.join(', ')
                    : cfgForm.testingMode?.extensionOptionsMinutes || '1, 2, 5'
                }
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), extensionOptionsMinutes: e.target.value } })
                }
                className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={cfgForm.testingMode?.allowOutsideOperatingHours !== false}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, testingMode: { ...(cfgForm.testingMode || {}), allowOutsideOperatingHours: e.target.checked } })
                  }
                  className="rounded border-amber-400 text-amber-600"
                />
                Allow Outside Hours
              </label>
            </div>
          </div>

          {usersList.length > 0 && (
            <div className="pt-1">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Approved Viva Mode Accounts (managed via Manage Users ⚡ Viva Enabled toggle or optional allowlist):
              </label>
              <div className="flex flex-wrap gap-1.5">
                {usersList
                  .filter((u) => u.vivaModeAccess || (cfgForm.testingMode?.allowedUserIds || []).includes(u.id))
                  .map((u) => (
                    <span
                      key={u.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-900 dark:text-amber-200 text-[11px] font-semibold"
                    >
                      <span>⚡</span>
                      <span>{u.name} ({u.email})</span>
                    </span>
                  ))}
                {usersList.filter((u) => u.vivaModeAccess || (cfgForm.testingMode?.allowedUserIds || []).includes(u.id)).length === 0 && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    No student accounts currently have Viva Mode access enabled. Grant access in Manage Users (/admin/users).
                  </span>
                )}
              </div>
            </div>
          )}

          {isAdmin && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingCfg}
                onClick={() => handleSaveVivaSettings(null)}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-60"
              >
                {savingCfg ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          )}
        </section>
      )}

      <AdminLibraryAnalyticsSection libraryEventVersion={libraryEventVersion} />

      {occupancy.overstayAdmissionWarning && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 font-semibold">
          ⚠️ Capacity Warning: Recorded inside occupants ({occupancy.currentInsideCount}) + pending arrivals ({occupancy.pendingArrivalsCount}) exceed configured capacity ({occupancy.totalCapacity}). {occupancy.overdueOccupantsCount} occupant(s) are past their booking end time.
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <span className="text-xs font-semibold text-slate-400">Configured Capacity</span>
          <div className="text-2xl font-black text-slate-900 dark:text-slate-100 mt-2">
            {(stats.totalCapacity ?? 0).toLocaleString()}
          </div>
          <span className="text-[11px] text-slate-500">
            Status: {stats.isOpen ? 'Open' : 'Closed'}
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <span className="text-xs font-semibold text-slate-400">Pending Arrivals</span>
          <div className="text-2xl font-black text-indigo-600 dark:text-indigo-400 mt-2">
            {occupancy.pendingArrivalsCount ?? stats.activeReservations ?? 0}
          </div>
          <span className="text-[11px] text-slate-500">
            {stats.todayActiveReservations ?? 0} scheduled today
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <span className="text-xs font-semibold text-slate-400">Overdue Occupants</span>
          <div className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-2">
            {occupancy.overdueOccupantsCount ?? 0}
          </div>
          <span className="text-[11px] text-slate-500">
            Cancelled: {stats.cancelledCount ?? 0}
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <span className="text-xs font-semibold text-slate-400">Recorded Physical Occupancy</span>
          <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-2">
            {occupancy.currentInsideCount ?? 0}
          </div>
          <span className="text-[11px] text-slate-500">
            {(occupancy.physicalSpaceAvailableNow ?? stats.totalCapacity ?? 0).toLocaleString()} physical spaces open
          </span>
        </div>
      </div>

      {/* Configuration Form */}
      {cfgForm && (
        <form
          onSubmit={handleSaveConfig}
          className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-5"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Library Configuration
              </h2>
              {!isAdmin && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                  View-only for Lab Managers. Only Administrators can update configuration.
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={!!cfgForm.isOpen}
                onChange={(e) => setCfgForm({ ...cfgForm, isOpen: e.target.checked })}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Accepting Bookings (Open)
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Library Name</label>
              <input
                type="text"
                disabled={!isAdmin}
                value={cfgForm.name || ''}
                onChange={(e) => setCfgForm({ ...cfgForm, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Total Capacity</label>
              <input
                type="number"
                min="1"
                disabled={!isAdmin}
                value={cfgForm.totalCapacity}
                onChange={(e) => setCfgForm({ ...cfgForm, totalCapacity: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Opening Hour (IST)</label>
              <input
                type="time"
                disabled={!isAdmin}
                value={cfgForm.openingTime || '08:00'}
                onChange={(e) => setCfgForm({ ...cfgForm, openingTime: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Closing Hour (IST)</label>
              <input
                type="time"
                disabled={!isAdmin}
                value={cfgForm.closingTime || '22:00'}
                onChange={(e) => setCfgForm({ ...cfgForm, closingTime: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Max Advance Days</label>
              <input
                type="number"
                min="0"
                disabled={!isAdmin}
                value={cfgForm.maxAdvanceDays}
                onChange={(e) => setCfgForm({ ...cfgForm, maxAdvanceDays: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Max Active / User</label>
              <input
                type="number"
                min="1"
                disabled={!isAdmin}
                value={cfgForm.maxActiveReservationsPerUser}
                onChange={(e) => setCfgForm({ ...cfgForm, maxActiveReservationsPerUser: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Entry Grace (min)</label>
              <input
                type="number"
                min="0"
                disabled={!isAdmin}
                value={cfgForm.entryGraceMinutes}
                onChange={(e) => setCfgForm({ ...cfgForm, entryGraceMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Overstay Grace (min)</label>
              <input
                type="number"
                min="0"
                disabled={!isAdmin}
                value={cfgForm.overstayGraceMinutes}
                onChange={(e) => setCfgForm({ ...cfgForm, overstayGraceMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Extension (min)</label>
              <input
                type="number"
                min="30"
                step="30"
                disabled={!isAdmin}
                value={cfgForm.extensionMinutes ?? 30}
                onChange={(e) => setCfgForm({ ...cfgForm, extensionMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Normal Min Advance (min)</label>
              <input
                type="number"
                min="0"
                max="1440"
                disabled={!isAdmin}
                value={cfgForm.minAdvanceMinutes ?? 0}
                onChange={(e) => setCfgForm({ ...cfgForm, minAdvanceMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Max Extensions</label>
              <input
                type="number"
                min="0"
                disabled={!isAdmin}
                value={cfgForm.maxExtensions ?? 2}
                onChange={(e) => setCfgForm({ ...cfgForm, maxExtensions: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Max Total Session (min)</label>
              <input
                type="number"
                min="30"
                step="30"
                disabled={!isAdmin}
                value={cfgForm.maxTotalSessionMinutes ?? 300}
                onChange={(e) => setCfgForm({ ...cfgForm, maxTotalSessionMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Waitlist Offer (min)</label>
              <input
                type="number"
                min="1"
                disabled={!isAdmin}
                value={cfgForm.waitlistOfferValidityMinutes ?? 10}
                onChange={(e) => setCfgForm({ ...cfgForm, waitlistOfferValidityMinutes: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>

            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={cfgForm.allowWalkIn !== false}
                  onChange={(e) => setCfgForm({ ...cfgForm, allowWalkIn: e.target.checked })}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Allow Walk-In Registration
              </label>
            </div>
          </div>

          {isAdmin && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingCfg}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-60"
              >
                {savingCfg ? 'Saving...' : 'Save Configuration'}
              </button>
            </div>
          )}
        </form>
      )}

      {/* Reservations Management */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            All Library Reservations ({bookings.length})
          </h2>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              placeholder="Search patron or ID..."
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            />
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            >
              <option value="">All Statuses</option>
              <option value="RESERVED">RESERVED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="CHECKED_IN">CHECKED_IN</option>
              <option value="COMPLETED">COMPLETED</option>
            </select>
          </div>
        </div>

        {bookings.length === 0 ? (
          <EmptyState
            icon="📋"
            title="No Matching Reservations"
            description="Adjust your filters or wait for patrons to create library reservations."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-400">
                  <th className="py-3 pr-4">Patron</th>
                  <th className="py-3 pr-4">Date &amp; Duration</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {bookings.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-850/40">
                    <td className="py-3 pr-4">
                      <div className="font-bold text-slate-900 dark:text-slate-100">{b.userName}</div>
                      <div className="text-slate-500">{b.userEmail}</div>
                    </td>
                    <td className="py-3 pr-4 text-slate-700 dark:text-slate-300">
                      <div>{b.date} ({b.durationMinutes} min)</div>
                      <div className="text-[11px] text-slate-400">{new Date(b.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} – {new Date(b.endTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST</div>
                    </td>
                    <td className="py-3 pr-4">
                      <Badge variant={b.status === 'RESERVED' ? 'primary' : b.status === 'CANCELLED' ? 'default' : 'success'}>
                        {b.status}
                      </Badge>
                    </td>
                    <td className="py-3 text-right">
                      {b.status === 'RESERVED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setCancelTarget(b);
                            setCancelReason('');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-100"
                        >
                          Cancel
                        </button>
                      )}
                      {(b.status === 'CHECKED_IN' || b.status === 'OVERSTAY') && (
                        <button
                          type="button"
                          onClick={() => handleManualCheckout(b.id)}
                          className="px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 font-semibold hover:bg-indigo-100"
                        >
                          Manual Checkout
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* RFID Student Card Management */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          RFID Student Card Associations ({rfidCards.length})
        </h2>
        <form onSubmit={handleRegisterRfid} className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input
            type="text"
            placeholder="RFID UID (e.g. A1B2C3D4)"
            value={rfidUid}
            onChange={(e) => setRfidUid(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono uppercase"
          />
          {usersList.length > 0 ? (
            <select
              value={rfidUserId}
              onChange={(e) => setRfidUserId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            >
              <option value="">Select Student / Patron...</option>
              {usersList.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              placeholder="User ID"
              value={rfidUserId}
              onChange={(e) => setRfidUserId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
            />
          )}
          <input
            type="text"
            placeholder="Card Label"
            value={rfidLabel}
            onChange={(e) => setRfidLabel(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
          />
          <button
            type="submit"
            disabled={registeringRfid}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
          >
            {registeringRfid ? 'Linking...' : 'Link RFID Card'}
          </button>
        </form>

        {rfidCards.length > 0 && (
          <div className="space-y-2">
            {rfidCards.map((c) => (
              <div key={c.id} className="flex items-center justify-between text-xs p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                <div>
                  <span className="font-bold text-slate-900 dark:text-slate-100">{c.userName}</span>
                  <span className="ml-2 font-mono text-slate-500">{c.cardLast4}</span>
                  <span className="ml-2 text-slate-400">({c.label})</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={c.status === 'ACTIVE' ? 'success' : 'default'}>{c.status}</Badge>
                  {c.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => handleRevokeRfid(c.id)}
                      className="px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400 font-semibold"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Access Gate Logs & Attendance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Recent Gate Access Events
          </h2>
          {accessLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No gate scan events yet.</p>
          ) : (
            <div className="space-y-2">
              {accessLogs.slice(0, 10).map((ev) => (
                <div key={ev.id} className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                  <div>
                    <Badge variant={ev.allowed ? 'success' : 'danger'}>{ev.code}</Badge>
                    <span className="ml-2 font-semibold">{ev.direction} ({ev.method})</span>
                    {ev.userName && <span className="ml-1 text-slate-500">— {ev.userName}</span>}
                  </div>
                  <span className="text-slate-400">{new Date(ev.createdAt).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Recent Library Attendance
          </h2>
          {attendance.length === 0 ? (
            <p className="text-xs text-slate-500">No attendance records yet.</p>
          ) : (
            <div className="space-y-2">
              {attendance.slice(0, 10).map((att) => (
                <div key={att.id} className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                  <div>
                    <Badge variant={att.status === 'INSIDE' ? 'success' : 'default'}>{att.status}</Badge>
                    <span className="ml-2 font-mono text-slate-600 dark:text-slate-300">{att.bookingId?.slice(0, 8)}</span>
                    <span className="ml-2 text-slate-500">{att.entryMethod}{att.exitMethod ? ` → ${att.exitMethod}` : ''}</span>
                  </div>
                  <span className="text-slate-400">
                    {att.actualDurationMinutes != null ? `${att.actualDurationMinutes} min` : 'Inside'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Walk-In Registration & Scheduler / Reconciliation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={handleWalkIn} className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Walk-In Visitor Registration
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="email"
              placeholder="Patron email..."
              value={walkInEmail}
              onChange={(e) => setWalkInEmail(e.target.value)}
              className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            />
            <select
              value={walkInDuration}
              onChange={(e) => setWalkInDuration(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            >
              {(cfgForm?.durationOptionsMinutes || [30, 60, 120, 180, 240]).map((d) => (
                <option key={d} value={d}>{d} min</option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={walkInSubmitting}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
          >
            {walkInSubmitting ? 'Registering...' : 'Register & Check In Walk-In'}
          </button>
        </form>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Scheduler Health &amp; Reconciliation
            </h2>
            <button
              type="button"
              onClick={handleRunScheduler}
              className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 text-xs font-bold"
            >
              ▶ Run Due Jobs
            </button>
          </div>
          {schedulerStatus && (
            <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap gap-3">
              <span>Pending: <strong>{schedulerStatus.counts?.PENDING ?? 0}</strong></span>
              <span>Completed: <strong>{schedulerStatus.counts?.COMPLETED ?? 0}</strong></span>
              <span>Dead-Letter: <strong className="text-rose-600">{schedulerStatus.counts?.DEAD_LETTER ?? 0}</strong></span>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              placeholder="Reason for manual reconciliation..."
              value={reconcileReason}
              onChange={(e) => setReconcileReason(e.target.value)}
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            />
            <button
              type="button"
              onClick={() => handleReconcile(false)}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold"
            >
              Audit Drift
            </button>
            <button
              type="button"
              onClick={() => handleReconcile(true)}
              className="px-3 py-2 rounded-xl bg-amber-600 text-white text-xs font-bold"
            >
              Apply Fix
            </button>
          </div>
          {reconcileResult && (
            <p className="text-[11px] text-slate-500">
              Occupancy drift: <strong>{reconcileResult.occupancy?.drift}</strong> (recorded {reconcileResult.occupancy?.recorded} vs expected {reconcileResult.occupancy?.expected}) • Slot drifts: <strong>{reconcileResult.slotDriftsCount}</strong>
            </p>
          )}
        </div>
      </div>

      {/* Active Sessions, Overstays, No-Shows & Waitlist Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Active &amp; Overstay Sessions ({activeSessions.length} active / {overstays.length} overstay)
          </h2>
          {activeSessions.length === 0 ? (
            <p className="text-xs text-slate-500">No active checked-in sessions.</p>
          ) : (
            <div className="space-y-2">
              {activeSessions.slice(0, 8).map((s) => (
                <div key={s.id} className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                  <div>
                    <span className="font-bold">{s.userName}</span>
                    {s.isExpired && <Badge variant="danger">EXPIRED</Badge>}
                    {!s.isExpired && s.endingSoon && <Badge variant="warning">ENDING SOON</Badge>}
                    <span className="ml-2 text-slate-500">
                      {s.isExpired ? 'Past end time' : `${Math.ceil(s.remainingSeconds / 60)}m left`}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(s.isExpired || s.status === 'OVERSTAY') && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await API.post('/api/notifications/admin/demo-call', {
                              userId: s.userId,
                              bookingId: s.id,
                              message: `Overstay alert for ${s.userName || 'patron'}: your Smart Library session has exceeded its scheduled end time. Please check out or extend immediately.`
                            });
                            success('Overstay alert & simulated call sent');
                          } catch {
                            error('Failed to send overstay alert');
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-600 font-semibold"
                      >
                        Send Alert
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleManualCheckout(s.id)}
                      className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-600 font-semibold"
                    >
                      Checkout
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Waitlist Queue ({adminWaitlist.length}) &amp; No-Shows ({noShows.length})
          </h2>
          {adminWaitlist.length === 0 ? (
            <p className="text-xs text-slate-500">No library waitlist entries.</p>
          ) : (
            <div className="space-y-2">
              {adminWaitlist.slice(0, 8).map((w) => (
                <div key={w.id} className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                  <span><strong>{w.userName}</strong> • {w.date} ({w.durationMinutes}m)</span>
                  <Badge variant={w.status === 'OFFERED' ? 'success' : 'primary'}>{w.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Activity Logs */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          Recent Library Activity
        </h2>
        {(overview?.recentActivity || []).length === 0 ? (
          <p className="text-xs text-slate-500">No activity recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {overview.recentActivity.slice(0, 10).map((log) => (
              <div key={log.id} className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                <span className="font-semibold text-slate-800 dark:text-slate-200">{log.action}</span>
                <span className="text-slate-500">{new Date(log.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Admin Cancel Modal */}
      <Modal isOpen={!!cancelTarget} onClose={() => setCancelTarget(null)} title="Cancel Patron Reservation">
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Cancel reservation for <strong>{cancelTarget?.userName}</strong> on <strong>{cancelTarget?.date}</strong>?
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Cancellation Reason
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Administrative maintenance / policy..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            />
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="button"
              disabled={cancelling}
              onClick={handleAdminCancel}
              className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-60"
            >
              {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
