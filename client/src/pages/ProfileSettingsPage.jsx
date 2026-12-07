import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { API } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../hooks/useTheme.js';
import { useToast } from '../context/ToastContext.jsx';
import ChangePasswordModal from '../components/auth/ChangePasswordModal.jsx';
import Badge from '../components/common/Badge.jsx';

export default function ProfileSettingsPage() {
  const { user, role } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const { success } = useToast();

  const [pwOpen, setPwOpen] = useState(false);
  const [aiPersonalize, setAiPersonalize] = useState(
    () => localStorage.getItem('rh_ai_personalize') !== 'false'
  );
  const [stats, setStats] = useState({ visits: 0, conversations: 0 });

  useEffect(() => {
    Promise.all([
      API.get('/api/library/attendance/me').catch(() => ({ attendance: [] })),
      API.get('/api/assistant/conversations').catch(() => ({ conversations: [] }))
    ]).then(([att, conv]) => {
      setStats({
        visits: (att?.attendance || []).length,
        conversations: (conv?.conversations || []).length
      });
    });
  }, []);

  const toggleAiPersonalize = () => {
    const next = !aiPersonalize;
    setAiPersonalize(next);
    localStorage.setItem('rh_ai_personalize', String(next));
    success(`AI borrowing-history personalization ${next ? 'enabled' : 'disabled'}`);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
          Profile &amp; Settings
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Manage your account security, appearance, notification channels, and AI personalization.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold">Account Identity</h2>
            <Badge variant="primary">{role}</Badge>
          </div>
          <div className="space-y-2 text-sm">
            <div>
              <p className="text-xs text-slate-400">Full Name</p>
              <p className="font-semibold">{user?.name || 'User'}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Email</p>
              <p className="font-semibold">{user?.email || '—'}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Library Visits Recorded</p>
              <p className="font-semibold">{stats.visits}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPwOpen(true)}
            className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold"
          >
            🔐 Change Password
          </button>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
          <h2 className="text-base font-bold">Preferences &amp; Privacy</h2>

          <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60">
            <div>
              <p className="text-sm font-semibold">Color Theme</p>
              <p className="text-xs text-slate-500">{isDark ? 'Dark mode active' : 'Light mode active'}</p>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold"
            >
              {isDark ? '☀️ Switch to Light' : '🌙 Switch to Dark'}
            </button>
          </div>

          <label className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 cursor-pointer">
            <div>
              <p className="text-sm font-semibold">AI History Personalization</p>
              <p className="text-xs text-slate-500">Use borrowing history for book recommendations</p>
            </div>
            <input
              type="checkbox"
              checked={aiPersonalize}
              onChange={toggleAiPersonalize}
              className="w-4 h-4 rounded text-indigo-600"
            />
          </label>

          <div className="flex flex-wrap gap-2 pt-1">
            <Link
              to="/notifications"
              className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold"
            >
              🔔 Notification Preferences →
            </Link>
            <Link
              to="/assistant"
              className="px-3.5 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 text-xs font-bold"
            >
              ✨ Saved AI Chats ({stats.conversations}) →
            </Link>
          </div>
        </div>
      </div>

      <ChangePasswordModal isOpen={pwOpen} onClose={() => setPwOpen(false)} isForced={false} />
    </div>
  );
}
