// ============================================
// SMARTLIBRARYPAGE.JSX - Stage 2A Capacity-Based Library Booking
// ============================================

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { API } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useNotifications } from '../context/NotificationContext.jsx';
import LoadingSpinner from '../components/common/LoadingSpinner.jsx';
import EmptyState from '../components/common/EmptyState.jsx';
import Badge from '../components/common/Badge.jsx';
import Modal from '../components/common/Modal.jsx';
import DigitalPassModal from '../components/library/DigitalPassModal.jsx';

function getKolkataToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function addDaysToDateStr(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00.000+05:30`);
  d.setUTCDate(d.getUTCDate() + days);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function getKolkataMinutesNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const map = {};
  parts.forEach((p) => { if (p.type !== 'literal') map[p.type] = p.value; });
  const h = map.hour === '24' ? 0 : Number(map.hour);
  return h * 60 + Number(map.minute);
}

function timeToMinutes(hhmm) {
  if (!hhmm || !hhmm.includes(':')) return 0;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minutesToHHMM(total) {
  const h = String(Math.floor(total / 60)).padStart(2, '0');
  const m = String(total % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function formatDurationLabel(mins) {
  if (mins < 60) return `${mins} min`;
  const hrs = mins / 60;
  return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`;
}

function formatKolkataTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

export default function SmartLibraryPage() {
  const { isAdmin } = useAuth();
  const { success, error } = useToast();
  const { sseConnected, libraryEventVersion } = useNotifications();
  const [config, setConfig] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [occupancy, setOccupancy] = useState(null);
  const [liveSnapshot, setLiveSnapshot] = useState(null);
  const [recommended, setRecommended] = useState(null);
  const [timeline, setTimeline] = useState(null);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState(null);
  const [availability, setAvailability] = useState(null);
  const [activeSession, setActiveSession] = useState(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);
  const [checkingAvail, setCheckingAvail] = useState(false);

  // Booking selection state
  const todayStr = getKolkataToday();
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [selectedStartTime, setSelectedStartTime] = useState('');
  const [selectedDuration, setSelectedDuration] = useState(60);

  // Modals & submission state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [extendModalOpen, setExtendModalOpen] = useState(false);
  const [extending, setExtending] = useState(false);
  const [joiningWaitlist, setJoiningWaitlist] = useState(false);
  const [passBookingId, setPassBookingId] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [activeTab, setActiveTab] = useState('upcoming');
  const [rapidDuration, setRapidDuration] = useState(2);
  const [rapidStartMode, setRapidStartMode] = useState('now'); // 'now' | 'in1' | 'in2' | 'custom'
  const [rapidStartTime, setRapidStartTime] = useState('');
  const [rapidEndTime, setRapidEndTime] = useState('');
  const [rapidBooking, setRapidBooking] = useState(false);
  const [selectedExtMinutes, setSelectedExtMinutes] = useState(2);
  const [togglingViva, setTogglingViva] = useState(false);

  const handleToggleGlobalViva = async (nextEnabled) => {
    if (!isAdmin) return;
    setTogglingViva(true);
    try {
      await API.put('/api/library/admin/config', {
        testingMode: {
          ...(config?.testingMode || {}),
          enabled: Boolean(nextEnabled)
        }
      });
      success(
        nextEnabled
          ? 'Global Viva Mode enabled! Rapid booking is now active for authorized accounts.'
          : 'Normal booking mode restored.'
      );
      await fetchInitialData();
    } catch (err) {
      error(err.message || 'Failed to update Global Viva Mode');
    } finally {
      setTogglingViva(false);
    }
  };

  const handleRapidTestBook = async () => {
    setRapidBooking(true);
    try {
      const payload = {
        isRapidTest: true,
        bookNow: rapidStartMode === 'now',
        startInMinutes: rapidStartMode === 'in1' ? 1 : rapidStartMode === 'in2' ? 2 : undefined,
        durationMinutes: Number(rapidDuration || 2),
        date: todayStr,
        startTime: rapidStartMode === 'custom' ? rapidStartTime : undefined,
        endTime: rapidStartMode === 'custom' && rapidEndTime ? rapidEndTime : undefined
      };
      const res = await API.post('/api/library/bookings', payload);
      success(
        `Viva session booked (${res?.booking?.durationMinutes || rapidDuration} min). Open Digital Pass to check in!`
      );
      await fetchInitialData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to create rapid test booking');
    } finally {
      setRapidBooking(false);
    }
  };

  const fetchInitialData = useCallback(async () => {
    try {
      setLoading(true);
      setFetchError(null);
      const [cfgRes, myRes, occRes, liveRes, recRes, tlRes, attRes, wlRes] = await Promise.all([
        API.get('/api/library/config'),
        API.get('/api/library/bookings/me'),
        API.get('/api/library/occupancy').catch(() => null),
        API.get('/api/library/live').catch(() => null),
        API.get('/api/library/recommended-times').catch(() => null),
        API.get('/api/library/availability/timeline').catch(() => null),
        API.get('/api/library/attendance/me').catch(() => ({ attendance: [] })),
        API.get('/api/library/waitlist/me').catch(() => ({ waitlist: [] }))
      ]);
      const cfg = cfgRes.config;
      const myBookings = myRes.bookings || [];
      setConfig(cfg);
      setBookings(myBookings);
      setOccupancy(occRes);
      if (liveRes) {
        setLiveSnapshot(liveRes);
        setLastSyncedAtMs(Date.now());
      }
      if (recRes) setRecommended(recRes);
      if (tlRes) setTimeline(tlRes);
      setAttendance(attRes?.attendance || []);
      setWaitlist(wlRes?.waitlist || []);

      const activeCheckedIn = myBookings.find(
        (b) => b.status === 'CHECKED_IN' || b.status === 'OVERSTAY'
      );
      if (activeCheckedIn) {
        const sessRes = await API.get(`/api/library/bookings/${activeCheckedIn.id}/session`).catch(() => null);
        if (sessRes?.serverNowMs) {
          setServerOffsetMs(sessRes.serverNowMs - Date.now());
          setActiveSession(sessRes);
        }
      } else {
        setActiveSession(null);
      }
      if (cfg?.durationOptionsMinutes?.length) {
        setSelectedDuration((prev) =>
          cfg.durationOptionsMinutes.includes(prev) ? prev : cfg.durationOptionsMinutes[0]
        );
      }
    } catch (err) {
      const msg = err.message || 'Failed to load Smart Library data';
      setFetchError(msg);
      error(msg);
    } finally {
      setLoading(false);
    }
  }, [error]);

  useEffect(() => {
    fetchInitialData();
  }, [fetchInitialData, libraryEventVersion]);

  // Display-only 1s ticker synced to server offset + re-sync on tab visibility
  useEffect(() => {
    if (!activeSession) return;
    const timer = setInterval(() => setNowTickMs(Date.now()), 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchInitialData();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeSession, fetchInitialData]);

  const handleExtendSession = async () => {
    if (!activeSession?.booking?.id) return;
    setExtending(true);
    try {
      await API.post(`/api/library/bookings/${activeSession.booking.id}/extend`, {
        idempotencyKey: `ext-${activeSession.booking.id}-${activeSession.extensionsUsed}`,
        extensionMinutes: activeSession.booking.isRapidTest ? Number(selectedExtMinutes || activeSession.extensionMinutes || 2) : undefined
      });
      success('Session extended successfully!');
      setExtendModalOpen(false);
      await fetchInitialData();
    } catch (err) {
      error(err.message || 'Could not extend session');
    } finally {
      setExtending(false);
    }
  };

  const handleJoinWaitlist = async () => {
    setJoiningWaitlist(true);
    try {
      await API.post('/api/library/waitlist', {
        date: selectedDate,
        startTime: selectedStartTime,
        durationMinutes: selectedDuration
      });
      success('Added to library waitlist!');
      await fetchInitialData();
      setActiveTab('waitlist');
    } catch (err) {
      error(err.message || 'Could not join waitlist');
    } finally {
      setJoiningWaitlist(false);
    }
  };

  const handleWaitlistAction = async (id, action) => {
    try {
      if (action === 'accept') {
        await API.post(`/api/library/waitlist/${id}/accept`, {});
        success('Offer accepted! Reservation confirmed.');
      } else if (action === 'decline') {
        await API.post(`/api/library/waitlist/${id}/decline`, {});
        success('Waitlist offer declined.');
      } else {
        await API.delete(`/api/library/waitlist/${id}`);
        success('Waitlist request cancelled.');
      }
      await fetchInitialData();
    } catch (err) {
      error(err.message || 'Waitlist action failed');
    }
  };

  // Compute valid 30-min start slots for selectedDate
  const startTimeOptions = useMemo(() => {
    if (!config) return [];
    const openMin = timeToMinutes(config.openingTime || '08:00');
    const closeMin = timeToMinutes(config.closingTime || '22:00');
    const minDur = config.minDurationMinutes || 30;
    const isToday = selectedDate === getKolkataToday();
    const nowMin = isToday ? getKolkataMinutesNow() : -1;

    const slots = [];
    for (let m = openMin; m + minDur <= closeMin; m += 30) {
      if (!isToday || m > nowMin) {
        slots.push(minutesToHHMM(m));
      }
    }
    return slots;
  }, [config, selectedDate]);

  useEffect(() => {
    if (startTimeOptions.length === 0) {
      setSelectedStartTime('');
    } else if (!startTimeOptions.includes(selectedStartTime)) {
      setSelectedStartTime(startTimeOptions[0]);
    }
  }, [startTimeOptions, selectedStartTime]);

  // Filter duration options so session does not exceed closingTime
  const validDurations = useMemo(() => {
    if (!config || !selectedStartTime) return config?.durationOptionsMinutes || [];
    const startMin = timeToMinutes(selectedStartTime);
    const closeMin = timeToMinutes(config.closingTime || '22:00');
    return (config.durationOptionsMinutes || [30, 60, 120, 180, 240]).filter(
      (d) => startMin + d <= closeMin
    );
  }, [config, selectedStartTime]);

  useEffect(() => {
    if (validDurations.length > 0 && !validDurations.includes(selectedDuration)) {
      setSelectedDuration(validDurations[0]);
    }
  }, [validDurations, selectedDuration]);

  // Fetch interval availability whenever selection changes
  const fetchAvailability = useCallback(async () => {
    if (!config || !selectedDate || !selectedStartTime || !selectedDuration) {
      setAvailability(null);
      return;
    }
    try {
      setCheckingAvail(true);
      const data = await API.get('/api/library/availability', {
        params: {
          date: selectedDate,
          startTime: selectedStartTime,
          durationMinutes: selectedDuration
        }
      });
      setAvailability(data);
    } catch {
      setAvailability(null);
    } finally {
      setCheckingAvail(false);
    }
  }, [config, selectedDate, selectedStartTime, selectedDuration]);

  useEffect(() => {
    fetchAvailability();
  }, [fetchAvailability]);

  const handleOpenConfirm = () => {
    const key = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setIdempotencyKey(key);
    setConfirmOpen(true);
  };

  const handleConfirmBooking = async () => {
    setSubmitting(true);
    try {
      const res = await API.post('/api/library/bookings', {
        date: selectedDate,
        startTime: selectedStartTime,
        durationMinutes: selectedDuration,
        idempotencyKey
      });
      success(res.message || 'Library reservation confirmed!');
      setConfirmOpen(false);
      await Promise.all([fetchInitialData(), fetchAvailability()]);
    } catch (err) {
      error(err.message || 'Could not confirm library reservation');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await API.post(`/api/library/bookings/${cancelTarget.id}/cancel`, {
        reason: cancelReason.trim()
      });
      success('Library reservation cancelled and capacity restored.');
      setCancelTarget(null);
      setCancelReason('');
      await Promise.all([fetchInitialData(), fetchAvailability()]);
    } catch (err) {
      error(err.message || 'Failed to cancel reservation');
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return <LoadingSpinner text="Loading Smart Library capacity..." />;
  }

  if (fetchError || !config) {
    return (
      <EmptyState
        icon="🏛️"
        title="Unable to Load Smart Library"
        description={fetchError || 'Library configuration is currently unavailable.'}
        actionLabel="Retry"
        onAction={fetchInitialData}
      />
    );
  }

  const maxDateStr = addDaysToDateStr(todayStr, config.maxAdvanceDays ?? 14);
  const expectedEndHHMM = selectedStartTime
    ? minutesToHHMM(timeToMinutes(selectedStartTime) + Number(selectedDuration || 0))
    : '—';

  const remaining = availability?.remainingBookableCapacity ?? (config.isOpen ? config.totalCapacity : 0);
  const reserved = availability?.reservedCapacity ?? 0;
  const pctAvailable = config.totalCapacity > 0
    ? Math.round((remaining / config.totalCapacity) * 100)
    : 0;

  const upcomingBookings = bookings.filter((b) =>
    ['RESERVED', 'CHECKED_IN', 'OVERSTAY'].includes(b.status)
  );
  const historyBookings = bookings.filter((b) =>
    !['RESERVED', 'CHECKED_IN', 'OVERSTAY'].includes(b.status)
  );
  const displayedBookings = activeTab === 'upcoming' ? upcomingBookings : historyBookings;

  const statusBadgeVariant = (status) => {
    if (status === 'RESERVED') return 'primary';
    if (status === 'CHECKED_IN' || status === 'COMPLETED') return 'success';
    if (status === 'OVERSTAY') return 'danger';
    if (status === 'CANCELLED' || status === 'NO_SHOW' || status === 'EXPIRED') return 'default';
    return 'default';
  };

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
              {config.name}
            </h1>
            <Badge variant={config.isOpen ? 'success' : 'danger'}>
              {config.isOpen ? 'Open for Booking' : 'Closed'}
            </Badge>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Capacity-based library reservations ({config.openingTime} – {config.closingTime} IST). Sit anywhere inside upon entry.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-bold ${
              sseConnected
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${sseConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            {sseConnected ? 'Live Sync' : 'Polling Fallback'}
          </span>
          {lastSyncedAtMs && (
            <span className="text-slate-400">
              Synced {Math.max(0, Math.round((nowTickMs - lastSyncedAtMs) / 1000))}s ago
            </span>
          )}
        </div>
      </div>

      {/* Stage 2E Live Occupancy & Quiet-Time Recommendations */}
      {liveSnapshot && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Recorded Physical Occupancy
              </p>
              <Badge
                variant={
                  liveSnapshot.utilizationBand === 'FULL' || liveSnapshot.utilizationBand === 'NEARLY_FULL'
                    ? 'danger'
                    : liveSnapshot.utilizationBand === 'BUSY'
                      ? 'warning'
                      : 'success'
                }
              >
                {liveSnapshot.utilizationBand?.replace('_', ' ')} ({liveSnapshot.occupancyPercentage}%)
              </Badge>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-3xl font-black text-slate-900 dark:text-slate-100">
                {liveSnapshot.recordedPhysicalOccupancy}
              </span>
              <span className="text-sm text-slate-500">
                / {liveSnapshot.totalCapacity} places • {liveSnapshot.remainingBookableCapacity} bookable now
              </span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-600 to-purple-600 transition-all"
                style={{ width: `${Math.min(100, liveSnapshot.occupancyPercentage || 0)}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-400">
              {liveSnapshot.reservedNotArrived} reserved pending arrival • {liveSnapshot.activeWaitlistHolds} waitlist hold(s).{' '}
              {liveSnapshot.dataFreshnessNote}
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm space-y-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Less-Crowded Time Recommendations
            </p>
            <p className="text-xs text-slate-700 dark:text-slate-300">
              {recommended?.summary || 'Loading historical visit averages...'}
            </p>
            {(recommended?.recommendedWindows || []).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {recommended.recommendedWindows.map((w) => (
                  <span
                    key={w.hour}
                    className="px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold"
                  >
                    {w.windowLabel} ({w.utilizationPct}% avg)
                  </span>
                ))}
              </div>
            )}
            {(timeline?.slots || []).length > 0 && (
              <div className="flex items-end gap-0.5 h-8 pt-1" title="Today's 30-minute interval utilization">
                {timeline.slots.slice(0, 30).map((sl) => (
                  <div
                    key={sl.label}
                    title={`${sl.label} — ${sl.availableToBook} available (${sl.utilizationPct}% allocated)`}
                    className={`flex-1 rounded-t ${
                      sl.isPast
                        ? 'bg-slate-200 dark:bg-slate-800'
                        : sl.utilizationPct >= 85
                          ? 'bg-rose-500'
                          : sl.utilizationPct >= 55
                            ? 'bg-amber-400'
                            : 'bg-emerald-500'
                    }`}
                    style={{ height: `${Math.max(20, Math.min(100, sl.utilizationPct || 20))}%` }}
                  />
                ))}
              </div>
            )}
            <p className="text-[10px] text-slate-400">
              {recommended?.disclaimer || 'Historical averages do not guarantee future availability.'}
            </p>
          </div>
        </div>
      )}

      {/* Capacity Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
            Total Library Capacity
          </p>
          <p className="text-3xl font-black text-slate-900 dark:text-slate-100 mt-2">
            {config.totalCapacity.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-1">Configured patron places</p>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
              Interval Availability
            </p>
            {checkingAvail && <span className="text-[10px] text-indigo-500 font-semibold">Updating...</span>}
          </div>
          <p className="text-3xl font-black text-emerald-600 dark:text-emerald-400 mt-2">
            {remaining.toLocaleString()}
          </p>
          <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden mt-3">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-indigo-500 transition-all duration-300"
              style={{ width: `${pctAvailable}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 mt-1.5">
            {reserved.toLocaleString()} reserved for selected slot ({pctAvailable}% open)
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
            Physical Occupancy
          </p>
          <p className="text-3xl font-black text-indigo-600 dark:text-indigo-400 mt-2">
            {liveSnapshot ? liveSnapshot.recordedPhysicalOccupancy.toLocaleString() : (occupancy ? occupancy.currentInsideCount.toLocaleString() : 0)}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {liveSnapshot
              ? `Reserved: ${liveSnapshot.reservedNotArrived} • Overstay: ${liveSnapshot.overstayingOccupants} • Space left: ${liveSnapshot.physicalSpaceRemaining.toLocaleString()}`
              : (occupancy ? `${occupancy.physicalSpaceAvailableNow.toLocaleString()} physical spaces open right now` : 'Live gate check-in occupancy')}
          </p>
        </div>
      </div>

      {/* Active Checked-In Session Card with Server-Synced Countdown */}
      {activeSession && (() => {
        const authNowMs = nowTickMs + serverOffsetMs;
        const remSec = Math.max(0, Math.floor((activeSession.booking.endMs - authNowMs) / 1000));
        const hrs = String(Math.floor(remSec / 3600)).padStart(2, '0');
        const mins = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
        const secs = String(remSec % 60).padStart(2, '0');
        const isExpiredNow = authNowMs >= activeSession.booking.endMs;
        const overstayMins = isExpiredNow ? Math.floor((authNowMs - activeSession.booking.endMs) / 60000) : 0;

        return (
          <div className={`rounded-3xl p-6 border-2 shadow-sm space-y-4 ${
            activeSession.booking.status === 'OVERSTAY' || isExpiredNow
              ? 'bg-rose-50/70 dark:bg-rose-950/20 border-rose-400'
              : 'bg-indigo-50/70 dark:bg-indigo-950/20 border-indigo-400'
          }`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                    Active Library Session
                  </span>
                  {activeSession.booking.isRapidTest && <Badge variant="warning">RAPID TEST</Badge>}
                  <Badge variant={isExpiredNow ? 'danger' : 'success'}>
                    {isExpiredNow ? `EXPIRED (+${overstayMins}m)` : activeSession.booking.status}
                  </Badge>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  Checked in: {formatKolkataTime(activeSession.booking.checkInAt)} • Ends: <strong>{formatKolkataTime(activeSession.effectiveEndTime)} IST</strong>
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Extensions used: {activeSession.extensionsUsed} / {activeSession.maxExtensions} (Remaining: {activeSession.remainingExtensions})
                </p>
              </div>

              <div className="text-left sm:text-right">
                <div className="text-3xl font-black font-mono text-slate-900 dark:text-slate-100">
                  {isExpiredNow ? `-${overstayMins}m` : `${hrs}:${mins}:${secs}`}
                </div>
                <span className="text-[11px] text-slate-500">
                  {isExpiredNow ? 'Please extend or check out at gate' : 'Server-synced time remaining'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setPassBookingId(activeSession.booking.id)}
                className="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              >
                🎫 Exit Pass
              </button>
              <button
                type="button"
                disabled={!activeSession.canExtend}
                onClick={() => setExtendModalOpen(true)}
                title={activeSession.extendDisabledReason || 'Extend session'}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
              >
                ⏱️ Extend +{activeSession.extensionMinutes} min
              </button>
              {!activeSession.canExtend && activeSession.extendDisabledReason && (
                <span className="text-[11px] text-slate-500">{activeSession.extendDisabledReason}</span>
              )}
            </div>

            {activeSession.extensionHistory?.length > 0 && (
              <div className="text-[11px] text-slate-600 dark:text-slate-400 pt-2 border-t border-black/10 dark:border-white/10">
                <strong>Extensions:</strong>{' '}
                {activeSession.extensionHistory.map((e, i) => `+${e.addedMinutes}m (to ${formatKolkataTime(e.newEndTime)})`).join(', ')}
              </div>
            )}
          </div>
        );
      })()}

      {/* Reservation Builder */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-100 dark:border-slate-800 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Reserve a Library Session
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Max {config.maxActiveReservationsPerUser} active reservation at a time • Up to {config.maxAdvanceDays} days in advance
            </p>
          </div>
        </div>

        {!config.isOpen && (
          <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 font-medium">
            The library is currently closed for new reservations by administration.
          </div>
        )}

        {isAdmin && (
          <div className="p-4 rounded-2xl bg-slate-50/90 dark:bg-white/[0.04] border border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  ⚡ Admin Global Viva Mode Controls
                </span>
                <Badge variant={config.testingMode?.enabled ? 'warning' : 'default'}>
                  {config.testingMode?.enabled ? 'GLOBAL VIVA ACTIVE' : 'NORMAL MODE ACTIVE'}
                </Badge>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Enable Global Viva Mode to unlock 1–10 min rapid booking &amp; simulated calls for authorized accounts.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!config.testingMode?.enabled ? (
                <button
                  type="button"
                  disabled={togglingViva}
                  onClick={() => handleToggleGlobalViva(true)}
                  className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-sm disabled:opacity-60"
                >
                  {togglingViva ? 'Enabling...' : 'Enable Viva Mode'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={togglingViva}
                  onClick={() => handleToggleGlobalViva(false)}
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-400 text-amber-800 dark:text-amber-200 text-xs font-bold hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-60"
                >
                  {togglingViva ? 'Updating...' : 'Disable Viva Mode'}
                </button>
              )}
              <Link
                to="/admin/library"
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/15 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                All Viva Settings
              </Link>
            </div>
          </div>
        )}

        {Boolean(config?.effectivePolicy?.vivaModeActive ?? config?.effectiveVivaMode) && (
          <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/20 border border-amber-300 dark:border-amber-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Viva / Rapid Session Mode
                  </span>
                  <Badge variant="warning">VIVA ACTIVE</Badge>
                </div>
                <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                  Book an immediate or minute-level (1–10 min) session to test live countdown, reminders, overstay ({config.testingMode.overstayGraceSeconds ?? 10}s grace), and automated simulated call.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'now', label: '⚡ Book Now' },
                  { id: 'in1', label: 'Start in 1m' },
                  { id: 'in2', label: 'Start in 2m' },
                  { id: 'custom', label: 'Custom Time' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRapidStartMode(opt.id)}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border ${
                      rapidStartMode === opt.id
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-white dark:bg-slate-900 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-wrap gap-1.5">
                {[1, 2, 3, 5, 10].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setRapidDuration(m)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                      Number(rapidDuration) === m
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-white dark:bg-slate-900 border-amber-200 dark:border-amber-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {m} min
                  </button>
                ))}
                <input
                  type="number"
                  min={config.testingMode.minDurationMinutes || 1}
                  max={config.testingMode.maxDurationMinutes || 10}
                  value={rapidDuration}
                  onChange={(e) => setRapidDuration(e.target.value)}
                  aria-label="Custom test duration in minutes"
                  className="w-16 px-2.5 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-bold"
                />
              </div>

              {rapidStartMode === 'custom' && (
                <div className="flex items-end gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-amber-800 dark:text-amber-300 mb-0.5">
                      Start (HH:MM IST)
                    </label>
                    <input
                      type="time"
                      value={rapidStartTime}
                      onChange={(e) => setRapidStartTime(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-amber-800 dark:text-amber-300 mb-0.5">
                      End (Optional)
                    </label>
                    <input
                      type="time"
                      value={rapidEndTime}
                      onChange={(e) => setRapidEndTime(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs"
                    />
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={rapidBooking || !config.isOpen || (rapidStartMode === 'custom' && !rapidStartTime)}
                onClick={handleRapidTestBook}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow disabled:opacity-50"
              >
                {rapidBooking
                  ? 'Booking...'
                  : rapidStartMode === 'now'
                    ? `⚡ Book Now (${rapidDuration}m)`
                    : rapidStartMode === 'in1'
                      ? `Book in 1m (${rapidDuration}m)`
                      : rapidStartMode === 'in2'
                        ? `Book in 2m (${rapidDuration}m)`
                        : `Book Custom (${rapidDuration}m)`}
              </button>
            </div>
            <p className="text-[11px] text-amber-800 dark:text-amber-300">
              Expected window: <strong>
                {rapidStartMode === 'custom'
                  ? `${rapidStartTime || '—'} → ${rapidEndTime || `+${rapidDuration}m`}`
                  : `${new Date(Date.now() + (rapidStartMode === 'in1' ? 60000 : rapidStartMode === 'in2' ? 120000 : 0) + Number(rapidDuration || 2) * 60000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} end`} IST
              </strong> • Entry grace: {config.testingMode.entryGraceSeconds}s • Overstay grace: {config.testingMode.overstayGraceSeconds ?? 10}s
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <label htmlFor="lib-date" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Booking Date (IST)
            </label>
            <input
              id="lib-date"
              type="date"
              value={selectedDate}
              min={todayStr}
              max={maxDateStr}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="lib-start" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Start Time (30-min slots)
            </label>
            <select
              id="lib-start"
              value={selectedStartTime}
              onChange={(e) => setSelectedStartTime(e.target.value)}
              disabled={startTimeOptions.length === 0}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60"
            >
              {startTimeOptions.length === 0 ? (
                <option value="">No remaining slots today</option>
              ) : (
                startTimeOptions.map((t) => (
                  <option key={t} value={t}>{t} IST</option>
                ))
              )}
            </select>
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Session Duration
            </span>
            <div className="flex flex-wrap gap-2">
              {validDurations.map((dur) => (
                <button
                  key={dur}
                  type="button"
                  onClick={() => setSelectedDuration(dur)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                    selectedDuration === dur
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                  }`}
                >
                  {formatDurationLabel(dur)}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Summary & CTA */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
          <div className="text-xs space-y-1 text-slate-600 dark:text-slate-300">
            <p>
              <strong>Selected Slot:</strong> {selectedDate} • {selectedStartTime || '—'} to {expectedEndHHMM} IST ({formatDurationLabel(selectedDuration)})
            </p>
            <p>
              <strong>Availability:</strong> {remaining.toLocaleString()} of {config.totalCapacity.toLocaleString()} places open • Entry grace: {config.entryGraceMinutes} min
            </p>
          </div>
          <div className="flex gap-2">
            {remaining <= 0 && config.isOpen && selectedStartTime && (
              <button
                type="button"
                disabled={joiningWaitlist}
                onClick={handleJoinWaitlist}
                className="px-5 py-3 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-md disabled:opacity-50"
              >
                {joiningWaitlist ? 'Joining...' : '⏳ Join Waitlist'}
              </button>
            )}
            <button
              type="button"
              disabled={!config.isOpen || !selectedStartTime || remaining <= 0 || validDurations.length === 0}
              onClick={handleOpenConfirm}
              className="px-6 py-3 rounded-2xl bg-gradient-to-r from-[#4648d4] to-[#8127cf] hover:from-[#3c3eb8] hover:to-[#721fb8] text-white text-xs font-bold shadow-lg shadow-indigo-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
              Review &amp; Reserve
            </button>
          </div>
        </div>
      </div>

      {/* My Reservations */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            My Library Reservations
          </h2>
          <div className="flex gap-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setActiveTab('upcoming')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'upcoming'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Upcoming ({upcomingBookings.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'history'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              History ({historyBookings.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('attendance')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'attendance'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Attendance ({attendance.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('waitlist')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'waitlist'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Waitlist ({waitlist.length})
            </button>
          </div>
        </div>

        {activeTab === 'waitlist' ? (
          waitlist.length === 0 ? (
            <EmptyState
              icon="⏳"
              title="No Library Waitlist Entries"
              description="Join a waitlist when your desired library slot is at full capacity."
            />
          ) : (
            <div className="space-y-3">
              {waitlist.map((w) => (
                <div
                  key={w.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 dark:text-slate-100">{w.date}</span>
                      <Badge variant={w.status === 'OFFERED' ? 'success' : w.status === 'WAITING' ? 'primary' : 'default'}>
                        {w.status}
                      </Badge>
                      {w.queuePosition && <span className="text-indigo-600 font-bold">Queue #{w.queuePosition}</span>}
                    </div>
                    <p className="text-slate-500">
                      {formatKolkataTime(w.startTime)} – {formatKolkataTime(w.endTime)} IST ({w.durationMinutes} min)
                    </p>
                    {w.status === 'OFFERED' && w.offerExpiresAt && (
                      <p className="text-emerald-600 font-semibold">
                        Offer valid until {formatKolkataTime(w.offerExpiresAt)} IST
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {w.status === 'OFFERED' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleWaitlistAction(w.id, 'accept')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold"
                        >
                          Accept Offer
                        </button>
                        <button
                          type="button"
                          onClick={() => handleWaitlistAction(w.id, 'decline')}
                          className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 font-semibold"
                        >
                          Decline
                        </button>
                      </>
                    )}
                    {w.status === 'WAITING' && (
                      <button
                        type="button"
                        onClick={() => handleWaitlistAction(w.id, 'cancel')}
                        className="px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 text-rose-600 font-semibold"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : activeTab === 'attendance' ? (
          attendance.length === 0 ? (
            <EmptyState
              icon="🪪"
              title="No Attendance Records Yet"
              description="Verified gate check-in and check-out visits will appear here."
            />
          ) : (
            <div className="space-y-3">
              {attendance.map((a) => (
                <div
                  key={a.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 dark:text-slate-100">
                        Entry: {new Date(a.entryTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      </span>
                      <Badge variant={a.status === 'INSIDE' ? 'success' : 'default'}>{a.status}</Badge>
                    </div>
                    <p className="text-slate-500 mt-1">
                      Exit: {a.exitTime ? new Date(a.exitTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Still inside'} • Methods: {a.entryMethod}{a.exitMethod ? ` → ${a.exitMethod}` : ''}
                    </p>
                  </div>
                  {a.actualDurationMinutes != null && (
                    <span className="font-bold text-indigo-600 dark:text-indigo-400">
                      {a.actualDurationMinutes} min
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        ) : displayedBookings.length === 0 ? (
          <EmptyState
            icon="📅"
            title={activeTab === 'upcoming' ? 'No Upcoming Reservations' : 'No Past Reservations'}
            description={
              activeTab === 'upcoming'
                ? 'Select a date, start time, and duration above to reserve a library spot.'
                : 'Completed or cancelled library reservations will appear here.'
            }
          />
        ) : (
          <div className="space-y-3">
            {displayedBookings.map((b) => (
              <div
                key={b.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {b.date}
                    </span>
                    <Badge variant={statusBadgeVariant(b.status)}>{b.status}</Badge>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {formatKolkataTime(b.startTime)} – {formatKolkataTime(b.endTime)} IST ({formatDurationLabel(b.durationMinutes)})
                  </p>
                  <p className="text-[11px] text-slate-400 font-mono">
                    ID: {b.id}
                  </p>
                  {b.checkInAt && (
                    <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                      Checked in: {formatKolkataTime(b.checkInAt)}
                      {b.checkOutAt ? ` • Checked out: ${formatKolkataTime(b.checkOutAt)}` : ''}
                    </p>
                  )}
                  {b.cancellationReason && (
                    <p className="text-xs text-rose-500">Reason: {b.cancellationReason}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {b.status !== 'CANCELLED' && (
                    <button
                      type="button"
                      onClick={() => setPassBookingId(b.id)}
                      className="px-4 py-2 rounded-xl text-xs font-bold text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 transition-colors"
                    >
                      🎫 Digital Pass
                    </button>
                  )}
                  {b.status === 'RESERVED' && config.allowCancellation && (
                    <button
                      type="button"
                      onClick={() => {
                        setCancelTarget(b);
                        setCancelReason('');
                      }}
                      className="px-4 py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/50 transition-colors"
                    >
                      Cancel Reservation
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      <Modal isOpen={confirmOpen} onClose={() => setConfirmOpen(false)} title="Confirm Library Reservation">
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-xs space-y-2">
            <p><strong>Library:</strong> {config.name}</p>
            <p><strong>Date:</strong> {selectedDate}</p>
            <p><strong>Time:</strong> {selectedStartTime} – {expectedEndHHMM} IST</p>
            <p><strong>Duration:</strong> {formatDurationLabel(selectedDuration)}</p>
            <p><strong>Seating:</strong> General open seating (any available place inside)</p>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Back
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleConfirmBooking}
              className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-60"
            >
              {submitting ? 'Confirming...' : 'Confirm Booking'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Digital Pass Modal */}
      <DigitalPassModal
        isOpen={!!passBookingId}
        onClose={() => setPassBookingId(null)}
        bookingId={passBookingId}
      />

      {/* Extend Session Confirmation Modal */}
      <Modal isOpen={extendModalOpen} onClose={() => setExtendModalOpen(false)} title="Extend Library Session">
        <div className="space-y-4 text-xs">
          {activeSession?.booking?.isRapidTest ? (
            <div className="space-y-2">
              <p className="text-slate-600 dark:text-slate-300">Choose demo extension duration:</p>
              <div className="flex gap-2">
                {(activeSession.extensionOptionsMinutes || [1, 2, 5]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSelectedExtMinutes(m)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                      Number(selectedExtMinutes) === m
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    +{m} min
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-slate-600 dark:text-slate-300">
              Extend your current session by <strong>{activeSession?.extensionMinutes || 30} minutes</strong>?
            </p>
          )}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-1">
            <p><strong>Current End:</strong> {formatKolkataTime(activeSession?.effectiveEndTime)} IST</p>
            <p>
              <strong>Proposed New End:</strong>{' '}
              {activeSession?.booking?.isRapidTest && activeSession?.booking?.endMs
                ? formatKolkataTime(new Date(activeSession.booking.endMs + Number(selectedExtMinutes || 2) * 60000).toISOString())
                : formatKolkataTime(activeSession?.proposedNewEndTime)}{' '}
              IST
            </p>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setExtendModalOpen(false)}
              className="px-4 py-2 rounded-xl font-semibold text-slate-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={extending}
              onClick={handleExtendSession}
              className="px-5 py-2 rounded-xl bg-indigo-600 text-white font-bold disabled:opacity-50"
            >
              {extending ? 'Extending...' : 'Confirm Extension'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Cancel Modal */}
      <Modal isOpen={!!cancelTarget} onClose={() => setCancelTarget(null)} title="Cancel Library Reservation">
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Cancel your reservation on <strong>{cancelTarget?.date}</strong> ({formatKolkataTime(cancelTarget?.startTime)} – {formatKolkataTime(cancelTarget?.endTime)})? Capacity will be restored immediately.
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Reason (Optional)
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Schedule changed..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Keep Booking
            </button>
            <button
              type="button"
              disabled={cancelling}
              onClick={handleConfirmCancel}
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
