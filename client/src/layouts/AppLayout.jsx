// ============================================
// APPLAYOUT.JSX - Master Application Layout
// Covers Syllabus:
// - Point 42: Route Parameters & Nested Routes (Outlet)
// - Point 32-33: Functional Component & Layout Composition
// - Point 35: useState for Mobile Menu State
// - Point 46: Forced Password Change UI Guard
// ============================================

import React, { useEffect, useRef, useState } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import Sidebar from '../components/layout/Sidebar.jsx';
import Navbar from '../components/layout/Navbar.jsx';
import ChangePasswordModal from '../components/auth/ChangePasswordModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export default function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { mustChangePassword } = useAuth();
  const location = useLocation();
  const mainRef = useRef(null);
  const showFloatingAi = location.pathname !== '/assistant' && !mustChangePassword;

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
  }, [location.pathname]);

  return (
    <div className="relative min-h-[100dvh] md:h-[100dvh] md:overflow-hidden bg-[#f8f9ff] dark:bg-transparent text-slate-800 dark:text-slate-100 flex flex-col md:flex-row transition-colors">
      {/* Mobile Top Navbar */}
      <Navbar onOpenMobile={() => setMobileOpen(true)} />

      {/* Desktop Sidebar (Fixed Height, Independent of Main Scroll) */}
      <div className="hidden md:flex md:flex-shrink-0 md:h-[calc(100dvh-2rem)] md:my-4 md:ml-4 z-30">
        <Sidebar />
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-50 p-4 max-w-xs w-full h-[100dvh]">
            <Sidebar onCloseMobile={() => setMobileOpen(false)} />
          </div>
        </div>
      )}

      {/* Main Content Area (Independently Scrollable on Desktop) */}
      <main
        ref={mainRef}
        className="relative z-10 flex-1 min-w-0 min-h-0 md:h-[100dvh] md:overflow-y-auto overflow-x-hidden p-4 md:p-8"
      >
        <div className="max-w-7xl mx-auto pb-12">
          <Outlet />
        </div>
      </main>

      {/* Compact Floating ResourceHub AI Launcher */}
      {showFloatingAi && (
        <Link
          to="/assistant"
          aria-label="Open ResourceHub AI"
          title="Ask ResourceHub AI"
          className="fixed bottom-5 right-5 z-30 flex items-center gap-2 px-4 py-2.5 rounded-full bg-gradient-to-r from-[#4648d4] to-[#8127cf] text-white text-xs font-bold shadow-lg shadow-indigo-500/30 hover:scale-105 transition-transform"
        >
          <span>✨</span>
          <span className="hidden sm:inline">ResourceHub AI</span>
        </Link>
      )}

      {/* Forced Password Change Modal */}
      {mustChangePassword && <ChangePasswordModal isOpen={true} isForced={true} />}
    </div>
  );
}
