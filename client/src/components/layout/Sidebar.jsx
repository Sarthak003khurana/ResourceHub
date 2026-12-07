// ============================================
// SIDEBAR.JSX - Tactile Navigation Sidebar
// Covers Syllabus:
// - Point 32-33: Functional Component & Reusability
// - Point 34: Props & State
// - Point 38: Role-based Conditional Rendering & Lists
// - Point 41: React Router NavLink navigation
// ============================================

import React, { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Building2,
  Sparkles,
  BookOpen,
  Calendar,
  Hourglass,
  CircleDollarSign,
  Bell,
  Settings,
  BarChart3,
  SlidersHorizontal,
  QrCode,
  BookMarked,
  Megaphone,
  Boxes,
  Users,
  KeyRound,
  LogOut,
  Sun,
  Moon,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useTheme } from '../../hooks/useTheme.js';
import { useNotifications } from '../../context/NotificationContext.jsx';
import NotificationBell from '../notifications/NotificationBell.jsx';
import ChangePasswordModal from '../auth/ChangePasswordModal.jsx';

export default function Sidebar({ onCloseMobile }) {
  const { user, role, logout } = useAuth();
  const { unreadCount } = useNotifications();
  const { theme, toggleTheme, isDark } = useTheme();
  const navigate = useNavigate();
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);

  // Navigation Items by Role
  const commonNav = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/library', label: 'Smart Library', icon: Building2 },
    { to: '/assistant', label: 'ResourceHub AI', icon: Sparkles },
    { to: '/catalog', label: 'Browse Items', icon: BookOpen },
    { to: '/timeline', label: 'Booking Timeline', icon: Calendar },
    { to: '/waitlist', label: 'Waitlist', icon: Hourglass },
    { to: '/fines', label: 'Fines', icon: CircleDollarSign },
    { to: '/notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
    { to: '/profile', label: 'Profile & Settings', icon: Settings },
  ];

  const adminNav = [
    ...commonNav,
    { to: '/admin', label: 'Analytics', icon: BarChart3 },
    { to: '/admin/library', label: 'Library Control', icon: SlidersHorizontal },
    { to: '/admin/library/scanner', label: 'Gate Scanner', icon: QrCode },
    { to: '/admin/circulation', label: 'Book Circulation', icon: BookMarked },
    { to: '/admin/notifications', label: 'Alerts Console', icon: Megaphone },
    { to: '/admin/items', label: 'Manage Items', icon: Boxes },
    { to: '/admin/users', label: 'Manage Users', icon: Users },
  ];

  const labManagerNav = [
    ...commonNav,
    { to: '/admin', label: 'Analytics', icon: BarChart3 },
    { to: '/admin/library', label: 'Library Control', icon: SlidersHorizontal },
    { to: '/admin/library/scanner', label: 'Gate Scanner', icon: QrCode },
    { to: '/admin/circulation', label: 'Book Circulation', icon: BookMarked },
    { to: '/admin/notifications', label: 'Alerts Console', icon: Megaphone },
    { to: '/admin/items', label: 'Manage Items', icon: Boxes },
  ];

  let navItems = commonNav;
  if (role === 'admin') navItems = adminNav;
  else if (role === 'lab_manager') navItems = labManagerNav;

  const roleDisplay = {
    student: 'Student',
    faculty: 'Faculty',
    admin: 'Administrator',
    lab_manager: 'Lab Manager',
  }[role] || 'Student';

  const roleAccent = {
    student: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-300',
    faculty: 'bg-purple-50 text-purple-600 dark:bg-purple-900/30 dark:text-purple-300',
    admin: 'bg-rose-50 text-rose-600 dark:bg-rose-900/30 dark:text-rose-300',
    lab_manager: 'bg-amber-50 text-amber-600 dark:bg-amber-900/30 dark:text-amber-300',
  }[role] || 'bg-indigo-50 text-indigo-600';

  const userName = user?.name || 'User';
  const initials = userName
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleLogout = async () => {
    await logout();
    navigate('/auth');
  };

  return (
    <aside className="w-64 h-full rh-glass-panel rounded-3xl shadow-[0_20px_50px_rgba(15,23,42,0.10)] flex flex-col overflow-hidden">
      {/* Sidebar Header (Fixed Top) */}
      <div className="flex-shrink-0">
        {/* Brand Header */}
        <div className="px-6 py-6 border-b border-slate-100 dark:border-white/10 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#6d28d9] to-[#a855f7] flex items-center justify-center text-white shadow-[0_8px_20px_rgba(139,92,246,0.35)] select-none">
            <BookOpen className="w-5 h-5" strokeWidth={2.1} />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-[#6d28d9] to-[#d946ef] dark:from-[#c4b5fd] dark:to-[#f0abfc] bg-clip-text text-transparent">
              ResourceHub
            </h1>
            <p className="text-[10px] text-slate-400 dark:text-[#aaa3b8] mt-0.5 tracking-wider font-semibold">
              LIBRARY &amp; LAB
            </p>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="md:hidden text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Role Badge */}
      <div className="px-4 pt-4">
        <div className={`px-4 py-3 rounded-2xl ${roleAccent} border border-black/5 dark:border-white/5 shadow-sm`}>
          <p className="text-[10px] uppercase tracking-[0.12em] font-semibold opacity-70">
            Logged in as
          </p>
          <p className="text-sm font-bold mt-0.5">
            {roleDisplay}
          </p>
        </div>
      </div>
      </div>

      {/* Navigation (Independently Scrollable) */}
      <nav className="flex-1 min-h-0 px-4 py-4 space-y-1.5 overflow-y-auto overflow-x-hidden">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/' || item.to === '/admin'}
              onClick={onCloseMobile}
              className={({ isActive }) =>
                `flex items-center gap-3 px-4 py-3 rounded-2xl text-sm font-medium transition-all duration-200 select-none ${
                  isActive
                    ? 'bg-gradient-to-r from-[#6d28d9] to-[#a855f7] text-white shadow-[0_8px_24px_rgba(139,92,246,0.35)] font-semibold'
                    : 'text-slate-600 dark:text-[#aaa3b8] hover:bg-slate-100/80 dark:hover:bg-white/[0.06] hover:text-slate-900 dark:hover:text-[#f5f3ff]'
                }`
              }
            >
              <Icon className="w-[18px] h-[18px] shrink-0" strokeWidth={1.9} />
              <span className="flex-1">{item.label}</span>
              {item.badge > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>

      {/* Bottom Profile & Controls (Fixed Bottom) */}
      <div className="flex-shrink-0 mt-auto p-4 border-t border-slate-100 dark:border-white/10 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 font-bold text-xs flex items-center justify-center flex-shrink-0">
              {initials}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                {userName}
              </p>
              <p className="text-[10px] text-slate-400 truncate">
                {user?.email || ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <NotificationBell align="left" />
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center text-slate-600 dark:text-amber-300 transition-colors"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4 text-indigo-600" />}
            </button>
          </div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPasswordModalOpen(true)}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-200 bg-slate-100 dark:bg-white/[0.08] hover:bg-slate-200 dark:hover:bg-white/[0.14] transition-colors"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Password</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      <ChangePasswordModal
        isOpen={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
        isForced={false}
      />
    </aside>
  );
}
