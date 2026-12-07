import React, { useCallback, useEffect, useState } from 'react';
import API from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import Badge from '../../components/common/Badge.jsx';

export default function AdminNotificationsPage() {
  const { success, error } = useToast();
  const [summary, setSummary] = useState(null);
  const [health, setHealth] = useState(null);
  const [announcements, setAnnouncements] = useState([]);
  const [loading, setLoading] = useState(true);

  const [form, setForm] = useState({
    title: '',
    message: '',
    priority: 'normal',
    audience: 'ALL'
  });
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [delivRes, healthRes, annRes] = await Promise.all([
        API.get('/api/notifications/admin/deliveries'),
        API.get('/api/notifications/admin/health'),
        API.get('/api/notifications/admin/announcements')
      ]);
      setSummary(delivRes);
      setHealth(healthRes);
      setAnnouncements(annRes?.announcements || []);
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to load notification monitoring');
    } finally {
      setLoading(false);
    }
  }, [error]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunWorkerNow = async () => {
    try {
      const res = await API.post('/api/notifications/admin/process');
      success(
        `Processed ${res?.delivery?.processed || 0} outbox event(s), queued ${res?.reminders?.enqueued || 0} reminder(s).`
      );
      loadData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to run delivery processor');
    }
  };

  const handleRetryDeadLetter = async (ev) => {
    try {
      await API.post(`/api/notifications/admin/retry/${ev.id}`);
      success('Event requeued for delivery');
      loadData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to retry event');
    }
  };

  const handleCreateAnnouncement = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await API.post('/api/notifications/admin/announcements', form);
      success('Announcement draft created');
      setForm({ title: '', message: '', priority: 'normal', audience: 'ALL' });
      loadData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to create announcement');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishAnnouncement = async (id) => {
    try {
      const res = await API.post(`/api/notifications/admin/announcements/${id}/publish`);
      success(`Published to ${res?.deliveredCount || 0} recipient(s)`);
      loadData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to publish announcement');
    }
  };

  const handleCancelAnnouncement = async (id) => {
    try {
      await API.post(`/api/notifications/admin/announcements/${id}/cancel`);
      success('Announcement cancelled');
      loadData();
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to cancel announcement');
    }
  };

  const handleDemoSimulatedCall = async () => {
    try {
      await API.post('/api/notifications/admin/demo-call', {
        message: 'Simulated overstay test call from Admin Notifications Console. Please acknowledge or extend your session.'
      });
      success('Simulated voice call triggered');
    } catch (err) {
      error(err?.response?.data?.message || err?.message || 'Failed to trigger simulated call');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Notifications &amp; Announcements Console
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Monitor multi-channel delivery health, retry dead-letter events, and broadcast announcements.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleDemoSimulatedCall}
            title="Quick UI popup test (does not create attendance or booking records)"
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
          >
            📞 Quick UI Call Test (No Booking)
          </button>
          <button
            type="button"
            onClick={handleRunWorkerNow}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold"
          >
            ⚡ Run Reminders &amp; Delivery Now
          </button>
        </div>
      </div>

      {/* Health & Counts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
          <p className="text-xs text-slate-500 font-semibold">Outbox Pending</p>
          <p className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
            {summary?.eventCounts?.PENDING ?? 0}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
          <p className="text-xs text-slate-500 font-semibold">Outbox Completed</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">
            {summary?.eventCounts?.COMPLETED ?? 0}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
          <p className="text-xs text-slate-500 font-semibold">Dead-Letter Events</p>
          <p className="text-2xl font-bold text-rose-600 mt-1">
            {summary?.eventCounts?.DEAD_LETTER ?? 0}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
          <p className="text-xs text-slate-500 font-semibold">Email Provider</p>
          <p className="text-base font-bold text-indigo-600 mt-2 uppercase">
            {health?.emailProvider || 'unconfigured'}
          </p>
        </div>
      </div>

      {/* Announcements Composer & List */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleCreateAnnouncement}
          className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4"
        >
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Create Announcement
          </h2>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Title</label>
            <input
              type="text"
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g., Library Extended Hours for Finals Week"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Message</label>
            <textarea
              rows={3}
              required
              value={form.message}
              onChange={(e) => setForm({ ...form, message: e.target.value })}
              placeholder="Announcement details..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Audience</label>
              <select
                value={form.audience}
                onChange={(e) => setForm({ ...form, audience: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
              >
                <option value="ALL">All Users</option>
                <option value="STUDENTS">Students Only</option>
                <option value="FACULTY">Faculty Only</option>
                <option value="STAFF">Staff Only</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Priority</label>
              <select
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
              >
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {submitting ? 'Saving...' : 'Save Draft'}
          </button>
        </form>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Announcements ({announcements.length})
          </h2>
          {loading ? (
            <p className="text-xs text-slate-500">Loading...</p>
          ) : announcements.length === 0 ? (
            <p className="text-xs text-slate-500">No announcements created yet.</p>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto">
              {announcements.map((a) => (
                <div key={a.id} className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{a.title}</span>
                    <Badge variant={a.status === 'PUBLISHED' ? 'success' : a.status === 'CANCELLED' ? 'danger' : 'warning'}>
                      {a.status}
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{a.message}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Audience: {a.audience} • Recipients: {a.recipientCount || 0}</span>
                    <div className="flex gap-2">
                      {a.status === 'DRAFT' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handlePublishAnnouncement(a.id)}
                            className="text-indigo-600 font-bold hover:underline"
                          >
                            Publish Now
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCancelAnnouncement(a.id)}
                            className="text-rose-600 font-bold hover:underline"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Dead-Letter Retries & Recent Channel Deliveries */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          Dead-Letter Events ({(summary?.deadLetterEvents || []).length}) &amp; Recent Channel Deliveries
        </h2>
        {(summary?.deadLetterEvents || []).length > 0 && (
          <div className="space-y-2">
            {summary.deadLetterEvents.map((ev) => (
              <div key={ev.id} className="flex items-center justify-between p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 text-xs">
                <div>
                  <span className="font-bold text-rose-700 dark:text-rose-300">{ev.eventType}</span>
                  <span className="ml-2 text-slate-500">{ev.lastError || 'Max attempts reached'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleRetryDeadLetter(ev)}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-bold"
                >
                  Retry
                </button>
              </div>
            ))}
          </div>
        )}
        {(summary?.recentDeliveries || []).length === 0 ? (
          <p className="text-xs text-slate-500">No channel deliveries recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-3">Channel</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">User</th>
                  <th className="py-2 pr-3">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(summary?.recentDeliveries || []).slice(0, 15).map((d) => (
                  <tr key={d.id}>
                    <td className="py-2.5 pr-3 font-semibold text-slate-800 dark:text-slate-200">{d.channel}</td>
                    <td className="py-2.5 pr-3">
                      <Badge variant={d.status === 'SENT' ? 'success' : d.status === 'FAILED' ? 'danger' : 'warning'}>
                        {d.status}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3">{d.userId}</td>
                    <td className="py-2.5 pr-3 text-slate-500">
                      {d.updatedAt ? new Date(d.updatedAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
