import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import API from '../services/api.js';
import { useAuth } from './AuthContext.jsx';
import { useToast } from './ToastContext.jsx';

const NotificationContext = createContext(null);

export function NotificationProvider({ children }) {
  const { user, token, updateUser, refreshUser } = useAuth();
  const toast = useToast();
  const seenToastIdsRef = useRef(new Set());
  const userId = user?.id || null;
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState(null);
  const [pendingCall, setPendingCall] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [notificationsUnavailable, setNotificationsUnavailable] = useState(false);
  const [lastLibraryEvent, setLastLibraryEvent] = useState(null);
  const [libraryEventVersion, setLibraryEventVersion] = useState(0);

  const abortRef = useRef(null);

  const refreshNotifications = useCallback(async ({ limit = 30 } = {}) => {
    if (!userId || !token) return;
    setLoading(true);
    try {
      const [listRes, prefRes] = await Promise.all([
        API.get(`/api/notifications?limit=${limit}`),
        API.get('/api/notifications/preferences').catch(() => null)
      ]);
      setNotificationsUnavailable(false);
      const items = listRes?.notifications || [];
      setNotifications(items);
      setUnreadCount(Number(listRes?.unreadCount || 0));
      if (prefRes?.preferences) setPreferences(prefRes.preferences);

      const activeCall = items.find(
        (n) => n.callRequired && (!n.callStatus || n.callStatus === 'PENDING' || n.callStatus === 'RINGING')
      );
      if (activeCall) {
        setPendingCall((prev) => prev || activeCall);
      }
    } catch (err) {
      if (err?.status === 503) {
        setNotificationsUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  }, [userId, token]);

  const handleIncomingNotification = useCallback((notif) => {
    if (!notif?.id) return;
    const evType = String(notif.eventType || notif.type || '');
    let addedNew = false;
    setNotifications((prev) => {
      const idx = prev.findIndex((n) => n.id === notif.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = notif;
        return copy;
      }
      addedNew = true;
      return [notif, ...prev].slice(0, 50);
    });
    if (addedNew && !notif.readAt) {
      setUnreadCount((c) => c + 1);
    }
    if (evType.startsWith('LIBRARY_')) {
      setLibraryEventVersion((v) => v + 1);
    }
    if (
      evType === 'LIBRARY_CHECKED_OUT' ||
      evType === 'LIBRARY_SESSION_EXTENDED' ||
      evType === 'LIBRARY_BOOKING_CANCELLED'
    ) {
      const targetBookingId = notif.relatedBookingId || notif.bookingId || notif.metadata?.bookingId;
      setPendingCall((curr) => {
        if (!curr) return null;
        const currBookingId = curr.relatedBookingId || curr.bookingId || curr.metadata?.bookingId;
        if (!targetBookingId || !currBookingId || String(currBookingId) === String(targetBookingId)) {
          return null;
        }
        return curr;
      });
    }
    if (notif.callRequired && (!notif.callStatus || notif.callStatus === 'PENDING' || notif.callStatus === 'RINGING')) {
      setPendingCall(notif);
    }
    if (toast && !seenToastIdsRef.current.has(notif.id)) {
      seenToastIdsRef.current.add(notif.id);
      if (seenToastIdsRef.current.size > 200) {
        const first = seenToastIdsRef.current.values().next().value;
        seenToastIdsRef.current.delete(first);
      }
      const label = notif.title ? `${notif.title}: ${notif.message || ''}`.trim() : notif.message;
      if (label) {
        const severity = String(notif.severity || '').toLowerCase();
        if (severity === 'critical' || severity === 'error') {
          toast.error?.(label, 6500);
        } else if (
          severity === 'warning' ||
          severity === 'warn' ||
          evType.includes('ENDING') ||
          evType.includes('EXPIRED') ||
          evType.includes('OVERSTAY')
        ) {
          toast.warning?.(label, 6000);
        } else {
          toast.info?.(label, 5000);
        }
      }
    }
  }, [toast]);

  const handlersRef = useRef({
    refreshNotifications,
    handleIncomingNotification,
    updateUser,
    refreshUser
  });
  useEffect(() => {
    handlersRef.current = {
      refreshNotifications,
      handleIncomingNotification,
      updateUser,
      refreshUser
    };
  }, [refreshNotifications, handleIncomingNotification, updateUser, refreshUser]);

  // Fetch-based authenticated SSE stream (Authorization header, no JWT in URL)
  useEffect(() => {
    if (!userId || !token) {
      if (abortRef.current) abortRef.current.abort();
      setNotifications([]);
      setUnreadCount(0);
      setPreferences(null);
      setPendingCall(null);
      setSseConnected(false);
      return;
    }

    handlersRef.current.refreshNotifications();

    let cancelled = false;
    let reconnectTimer = null;
    let retryAttempt = 0;
    let hasConnectedOnce = false;

    async function connectSse() {
      if (cancelled) return;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const baseUrl = import.meta.env.VITE_API_URL || '';
        const res = await fetch(`${baseUrl}/api/notifications/stream`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream'
          },
          credentials: 'include',
          signal: controller.signal
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }

        retryAttempt = 0;
        setSseConnected(true);
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let currentEvent = 'message';
        let currentData = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (line.startsWith(':')) continue;
            if (line === '') {
              if (currentData) {
                try {
                  const parsed = JSON.parse(currentData);
                  if (currentEvent === 'connected') {
                    if (typeof parsed.unreadCount === 'number') setUnreadCount(parsed.unreadCount);
                    if (Array.isArray(parsed.pendingCalls) && parsed.pendingCalls.length > 0) {
                      setPendingCall((prev) => prev || parsed.pendingCalls[0]);
                    }
                    if (hasConnectedOnce) {
                      handlersRef.current.refreshUser?.();
                      setLibraryEventVersion((v) => v + 1);
                    }
                    hasConnectedOnce = true;
                  } else if (currentEvent === 'USER_PERMISSIONS_UPDATED') {
                    if (typeof parsed.vivaModeAccess === 'boolean') {
                      handlersRef.current.updateUser?.({ vivaModeAccess: parsed.vivaModeAccess });
                    }
                    handlersRef.current.refreshUser?.();
                    setLibraryEventVersion((v) => v + 1);
                  } else if (currentEvent === 'notification') {
                    handlersRef.current.handleIncomingNotification(parsed.notification || parsed);
                  } else if (currentEvent === 'overstay_call' || currentEvent === 'simulated_call') {
                    const callNotif = parsed.notification || parsed;
                    setPendingCall(callNotif);
                    handlersRef.current.handleIncomingNotification(callNotif);
                  } else if (currentEvent.startsWith('library_')) {
                    setLastLibraryEvent(parsed);
                    setLibraryEventVersion((v) => v + 1);
                    const reason = parsed?.summary?.reason;
                    if (reason === 'CHECKED_OUT' || reason === 'SESSION_EXTENDED' || reason === 'BOOKING_CANCELLED') {
                      const targetId = parsed?.summary?.bookingId;
                      setPendingCall((curr) => {
                        if (!curr) return null;
                        const currId = curr.relatedBookingId || curr.bookingId || curr.metadata?.bookingId;
                        if (!targetId || !currId || String(currId) === String(targetId)) {
                          return null;
                        }
                        return curr;
                      });
                    }
                  }
                } catch {
                  // Ignore malformed frame
                }
              }
              currentEvent = 'message';
              currentData = '';
            } else if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              currentData += line.slice(5).trim();
            }
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setSseConnected(false);
        }
      } finally {
        setSseConnected(false);
        if (!cancelled) {
          const delayMs = Math.min(30000, 5000 * Math.pow(2, retryAttempt));
          retryAttempt = Math.min(retryAttempt + 1, 4);
          reconnectTimer = setTimeout(connectSse, delayMs);
        }
      }
    }

    connectSse();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        handlersRef.current.refreshNotifications();
        handlersRef.current.refreshUser?.();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (abortRef.current) abortRef.current.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [userId, token]);

  // Polling fallback when SSE is disconnected (backs off to 60s when notifications service is 503 unavailable)
  useEffect(() => {
    if (!userId || !token || sseConnected) return undefined;
    const id = setInterval(() => {
      handlersRef.current.refreshNotifications();
      handlersRef.current.refreshUser?.();
      setLibraryEventVersion((v) => v + 1);
    }, notificationsUnavailable ? 60000 : 15000);
    return () => clearInterval(id);
  }, [userId, token, sseConnected, notificationsUnavailable]);

  const markAsRead = useCallback(async (id) => {
    const res = await API.patch(`/api/notifications/${id}/read`);
    const updated = res?.notification;
    if (updated) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? updated : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    return updated;
  }, []);

  const markAllAsRead = useCallback(async () => {
    await API.post('/api/notifications/read-all');
    const nowIso = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })));
    setUnreadCount(0);
  }, []);

  const archiveNotification = useCallback(async (id) => {
    await API.patch(`/api/notifications/${id}/archive`);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    handlersRef.current.refreshNotifications();
  }, []);

  const respondToCall = useCallback(async (id, action) => {
    const res = await API.post(`/api/notifications/${id}/call-response`, { action });
    const updated = res?.notification;
    if (updated) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? updated : n)));
    }
    setPendingCall(null);
    return updated;
  }, []);

  const updatePreferences = useCallback(async (patch) => {
    const res = await API.put('/api/notifications/preferences', patch);
    if (res?.preferences) setPreferences(res.preferences);
    return res?.preferences;
  }, []);

  const contextValue = useMemo(
    () => ({
      notifications,
      unreadCount,
      loading,
      sseConnected,
      notificationsUnavailable,
      lastLibraryEvent,
      libraryEventVersion,
      preferences,
      pendingCall,
      setPendingCall,
      refreshNotifications,
      markAsRead,
      markAllAsRead,
      archiveNotification,
      respondToCall,
      updatePreferences
    }),
    [
      notifications,
      unreadCount,
      loading,
      sseConnected,
      notificationsUnavailable,
      lastLibraryEvent,
      libraryEventVersion,
      preferences,
      pendingCall,
      refreshNotifications,
      markAsRead,
      markAllAsRead,
      archiveNotification,
      respondToCall,
      updatePreferences
    ]
  );

  return (
    <NotificationContext.Provider value={contextValue}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used inside NotificationProvider');
  return ctx;
}
