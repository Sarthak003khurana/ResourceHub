import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../services/api.js';
import { useNotifications } from '../context/NotificationContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import Badge from '../components/common/Badge.jsx';

const CATEGORIES = ['ALL', 'LIBRARY', 'BOOK', 'EQUIPMENT', 'FINES', 'WAITLIST', 'ANNOUNCEMENT'];

export default function NotificationsPage() {
  const {
    notifications,
    unreadCount,
    preferences,
    sseConnected,
    refreshNotifications,
    markAsRead,
    markAllAsRead,
    archiveNotification,
    setPendingCall,
    updatePreferences
  } = useNotifications();
  const { success, error } = useToast();
  const navigate = useNavigate();

  const [tab, setTab] = useState('inbox'); // 'inbox' | 'preferences'
  const [category, setCategory] = useState('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [devices, setDevices] = useState([]);
  const [browserPerm, setBrowserPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const [savingPrefs, setSavingPrefs] = useState(false);

  const loadDevices = async () => {
    try {
      const res = await API.get('/api/notifications/devices');
      setDevices(res?.devices || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refreshNotifications({ limit: 50 });
    loadDevices();
  }, [refreshNotifications]);

  const filtered = notifications.filter((n) => {
    if (category !== 'ALL' && n.category !== category) return false;
    if (unreadOnly && n.readAt) return false;
    return true;
  });

  const togglePref = async (key) => {
    if (!preferences) return;
    setSavingPrefs(true);
    try {
      const nextVal = !Boolean(preferences[key]);
      await updatePreferences({ [key]: nextVal });
      success('Notification preferences updated');
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to update preferences');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleRequestBrowserPermission = async () => {
    if (typeof Notification === 'undefined') {
      error('Browser notifications are not supported in this browser.');
      return;
    }
    const perm = await Notification.requestPermission();
    setBrowserPerm(perm);
    if (perm === 'granted') {
      success('Browser notification permission granted.');
    } else {
      error('Browser notification permission was not granted.');
    }
  };

  const handleRevokeDevice = async (id) => {
    try {
      await API.delete(`/api/notifications/devices/${id}`);
      setDevices((prev) => prev.filter((d) => d.id !== id));
      success('Device removed');
    } catch {
      error('Failed to remove device');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Notification Centre
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {unreadCount} unread • Stream:{' '}
            <span className={sseConnected ? 'text-emerald-600 font-semibold' : 'text-amber-600 font-semibold'}>
              {sseConnected ? 'Real-Time SSE' : 'Polling Fallback'}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('inbox')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
              tab === 'inbox'
                ? 'bg-indigo-600 text-white'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            Inbox ({notifications.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('preferences')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
              tab === 'preferences'
                ? 'bg-indigo-600 text-white'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            Preferences &amp; Devices
          </button>
        </div>
      </div>

      {tab === 'inbox' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap gap-1.5">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                    category === cat
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Unread only
              </label>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => markAllAsRead()}
                  className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-300 text-xs font-bold"
                >
                  Mark all read
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            {filtered.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-10 text-center border border-slate-100 dark:border-slate-800 text-sm text-slate-500">
                No notifications matching the selected filters.
              </div>
            ) : (
              filtered.map((n) => (
                <div
                  key={n.id}
                  className={`bg-white dark:bg-slate-900 rounded-2xl p-5 border transition-colors ${
                    !n.readAt
                      ? 'border-indigo-300 dark:border-indigo-700 bg-indigo-50/20 dark:bg-indigo-950/10'
                      : 'border-slate-100 dark:border-slate-800'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={n.severity === 'critical' ? 'danger' : n.severity === 'warning' ? 'warning' : 'primary'}>
                          {n.category}
                        </Badge>
                        {n.callRequired && (
                          <Badge variant="danger">SIMULATED CALL</Badge>
                        )}
                        {!n.readAt && (
                          <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                            • UNREAD
                          </span>
                        )}
                        <span className="text-xs text-slate-400">
                          {n.createdAt ? new Date(n.createdAt).toLocaleString() : ''}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {n.title}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        {n.message}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                      {n.callRequired && (!n.callStatus || n.callStatus === 'PENDING' || n.callStatus === 'RINGING') && (
                        <button
                          type="button"
                          onClick={() => setPendingCall(n)}
                          className="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold"
                        >
                          Open Call Prompt
                        </button>
                      )}
                      {n.actionUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!n.readAt) markAsRead(n.id).catch(() => {});
                            navigate(n.actionUrl);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold"
                        >
                          {n.actionLabel || 'View'}
                        </button>
                      )}
                      {!n.readAt && (
                        <button
                          type="button"
                          onClick={() => markAsRead(n.id)}
                          className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold"
                        >
                          Mark read
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => archiveNotification(n.id)}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-semibold hover:text-rose-600"
                      >
                        Archive
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Delivery Channels
            </h2>
            <p className="text-xs text-slate-500">
              In-app notifications stay enabled for critical safety &amp; account alerts.
            </p>
            <div className="space-y-3">
              {[
                { key: 'emailEnabled', label: 'Email Alerts (Resend / SMTP)' },
                { key: 'pushEnabled', label: 'Web Push Notifications (FCM)' },
                { key: 'voiceRemindersEnabled', label: 'Simulated Overstay Voice Call (Browser TTS)' },
                { key: 'soundEnabled', label: 'Alert Chime Sound' }
              ].map((ch) => (
                <label
                  key={ch.key}
                  className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 cursor-pointer"
                >
                  <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">{ch.label}</span>
                  <input
                    type="checkbox"
                    disabled={savingPrefs}
                    checked={Boolean(preferences?.[ch.key] ?? (ch.key !== 'pushEnabled'))}
                    onChange={() => togglePref(ch.key)}
                    className="w-4 h-4 rounded text-indigo-600"
                  />
                </label>
              ))}
            </div>

            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 pt-2">
              Categories
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                { key: 'libraryReminders', label: 'Smart Library' },
                { key: 'bookReminders', label: 'Book Loans & Due Dates' },
                { key: 'equipmentReminders', label: 'Lab Equipment' },
                { key: 'waitlistAlerts', label: 'Waitlist Availability' },
                { key: 'announcements', label: 'Admin Announcements' }
              ].map((cat) => (
                <label
                  key={cat.key}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 cursor-pointer text-xs font-semibold"
                >
                  <span>{cat.label}</span>
                  <input
                    type="checkbox"
                    disabled={savingPrefs}
                    checked={Boolean(preferences?.[cat.key] ?? true)}
                    onChange={() => togglePref(cat.key)}
                    className="w-4 h-4 rounded text-indigo-600"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Browser Push &amp; Registered Devices
            </h2>
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Browser Permission Status
                </span>
                <Badge variant={browserPerm === 'granted' ? 'success' : 'warning'}>
                  {browserPerm}
                </Badge>
              </div>
              <p className="text-xs text-slate-500">
                FCM web push requires VAPID configuration (`VITE_FIREBASE_VAPID_KEY`). Real-time SSE and in-app alerts work automatically without push setup.
              </p>
              {browserPerm !== 'granted' && browserPerm !== 'unsupported' && (
                <button
                  type="button"
                  onClick={handleRequestBrowserPermission}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold"
                >
                  Enable Browser Notifications
                </button>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                Registered Devices ({devices.length})
              </h3>
              {devices.length === 0 ? (
                <p className="text-xs text-slate-500">No FCM push tokens registered yet.</p>
              ) : (
                devices.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs"
                  >
                    <div>
                      <p className="font-bold text-slate-800 dark:text-slate-200">
                        {d.platform} • {d.maskedToken}
                      </p>
                      <p className="text-[11px] text-slate-500">{d.label}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRevokeDevice(d.id)}
                      className="text-rose-600 font-bold hover:underline"
                    >
                      Revoke
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
