// ============================================
// AUTHCONTEXT.JSX - Global Authentication State
// Covers Syllabus:
// - Point 43: Context API and Global State
// - Point 46: Authentication State and Role Authorization
// - Point 35: useState for Auth Status & User Info
// - Point 39: useEffect for Initial Session Loading
// ============================================

import React, { createContext, useContext, useState, useEffect } from 'react';
import { authService } from '../services/authService.js';
import { Storage } from '../utils/storage.js';

const AuthContext = createContext(null);

function isTokenExpired(token) {
  if (!token || typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3) return true;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded));
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function getInitialSession() {
  const storedUser = Storage.get('user', null);
  const storedToken = Storage.get('token', null);

  if (!storedUser || !storedToken || isTokenExpired(storedToken)) {
    Storage.remove('token');
    Storage.remove('user');
    return { user: null, token: null };
  }

  return { user: storedUser, token: storedToken };
}

export function AuthProvider({ children }) {
  const initialSession = getInitialSession();
  const [user, setUser] = useState(initialSession.user);
  const [token, setToken] = useState(initialSession.token);
  const [loading, setLoading] = useState(true);

  // Initialize, verify session on load, and listen for 401 unauthorized events
  useEffect(() => {
    try {
      const { user: validUser, token: validToken } = getInitialSession();
      setUser(validUser);
      setToken(validToken);
    } catch (err) {
      console.error('Failed to load user session:', err);
      setUser(null);
      setToken(null);
    } finally {
      setLoading(false);
    }

    const handleUnauthorized = () => {
      setUser(null);
      setToken(null);
    };

    window.addEventListener('auth:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('auth:unauthorized', handleUnauthorized);
  }, []);

  const login = async (email, password) => {
    const res = await authService.login(email, password);
    setUser(res.user);
    setToken(res.token);
    return res;
  };

  const register = async (name, email, password, role) => {
    const res = await authService.register(name, email, password, role);
    setUser(res.user);
    setToken(res.token);
    return res;
  };

  const loginWithGoogle = async () => {
    const res = await authService.loginWithGoogle();
    setUser(res.user);
    setToken(res.token);
    return res;
  };

  const changePassword = async (currentPassword, newPassword) => {
    const res = await authService.changePassword(currentPassword, newPassword);
    if (res.user) {
      setUser(res.user);
    } else {
      setUser((prev) => prev ? { ...prev, mustChangePassword: false } : null);
    }
    if (res.token) {
      setToken(res.token);
    }
    return res;
  };

  const logout = async () => {
    await authService.logout();
    setUser(null);
    setToken(null);
  };

  const updateUser = (updated) => {
    setUser((prev) => {
      const next = { ...prev, ...updated };
      Storage.set('user', next);
      return next;
    });
  };

  // Role helper utilities
  const role = user?.role || 'student';
  const isAdmin = role === 'admin';
  const isLabManager = role === 'lab_manager';
  const isManager = isAdmin || isLabManager;
  const isFaculty = role === 'faculty';
  const isStudent = role === 'student';
  const mustChangePassword = user?.mustChangePassword === true;

  const value = {
    user,
    token,
    isAuthenticated: !!token && !!user,
    loading,
    mustChangePassword,
    role,
    isAdmin,
    isLabManager,
    isManager,
    isFaculty,
    isStudent,
    login,
    register,
    loginWithGoogle,
    changePassword,
    logout,
    updateUser
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export default AuthContext;
