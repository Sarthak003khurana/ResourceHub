// ============================================
// APP.JSX - Root Application Component & React Router Configuration
// Covers Syllabus:
// - Point 31: React Fundamentals & JSX Entry Component
// - Point 41: React Router Navigation
// - Point 42: Nested Routes with Shared AppLayout
// - Point 43: AuthProvider & ToastProvider Contexts
// - Point 45: Tailwind CSS Integrated Design System
// ============================================

import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { NotificationProvider } from './context/NotificationContext.jsx';
import ProtectedRoute from './components/common/ProtectedRoute.jsx';
import LoadingSpinner from './components/common/LoadingSpinner.jsx';
import AppLayout from './layouts/AppLayout.jsx';
import SimulatedCallOverlay from './components/notifications/SimulatedCallOverlay.jsx';
import GlobalBackground from './components/backgrounds/GlobalBackground.jsx';

import AuthPage from './pages/AuthPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';

const CatalogPage = lazy(() => import('./pages/CatalogPage.jsx'));
const ItemDetailPage = lazy(() => import('./pages/ItemDetailPage.jsx'));
const TimelinePage = lazy(() => import('./pages/TimelinePage.jsx'));
const WaitlistPage = lazy(() => import('./pages/WaitlistPage.jsx'));
const FinesPage = lazy(() => import('./pages/FinesPage.jsx'));
const SmartLibraryPage = lazy(() => import('./pages/SmartLibraryPage.jsx'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage.jsx'));
const AssistantPage = lazy(() => import('./pages/AssistantPage.jsx'));
const ProfileSettingsPage = lazy(() => import('./pages/ProfileSettingsPage.jsx'));
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage.jsx'));
const AdminItemsPage = lazy(() => import('./pages/admin/AdminItemsPage.jsx'));
const AdminUsersPage = lazy(() => import('./pages/admin/AdminUsersPage.jsx'));
const AdminLibraryPage = lazy(() => import('./pages/admin/AdminLibraryPage.jsx'));
const AdminNotificationsPage = lazy(() => import('./pages/admin/AdminNotificationsPage.jsx'));
const AdminCirculationPage = lazy(() => import('./pages/admin/AdminCirculationPage.jsx'));
const GateScannerPage = lazy(() => import('./pages/admin/GateScannerPage.jsx'));

export default function App() {
  return (
    <AuthProvider>
      <GlobalBackground />
      <div className="rh-app-content">
        <ToastProvider>
          <NotificationProvider>
          <SimulatedCallOverlay />
          <Suspense fallback={<div className="p-8"><LoadingSpinner text="Loading page..." /></div>}>
          <Routes>
          {/* Public Authentication Route */}
          <Route path="/auth" element={<AuthPage />} />

          {/* Protected Application Routes with Shared Layout */}
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            {/* User Routes */}
            <Route index element={<DashboardPage />} />
            <Route path="catalog" element={<CatalogPage />} />
            <Route path="catalog/:id" element={<ItemDetailPage />} />
            <Route path="timeline" element={<TimelinePage />} />
            <Route path="waitlist" element={<WaitlistPage />} />
            <Route path="fines" element={<FinesPage />} />
            <Route path="library" element={<SmartLibraryPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="assistant" element={<AssistantPage />} />
            <Route path="profile" element={<ProfileSettingsPage />} />

            {/* Admin & Lab Manager Routes */}
            <Route
              path="admin"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <AdminDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin/library"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <AdminLibraryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin/library/scanner"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <GateScannerPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin/notifications"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <AdminNotificationsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin/circulation"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <AdminCirculationPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin/items"
              element={
                <ProtectedRoute allowedRoles={['admin', 'lab_manager']}>
                  <AdminItemsPage />
                </ProtectedRoute>
              }
            />

            {/* Admin Only Route */}
            <Route
              path="admin/users"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminUsersPage />
                </ProtectedRoute>
              }
            />
          </Route>

          {/* Catch-all Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
          </Suspense>
        </NotificationProvider>
        </ToastProvider>
      </div>
    </AuthProvider>
  );
}
