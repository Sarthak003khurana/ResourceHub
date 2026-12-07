import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import API from '../services/api.js';
import { useAuth } from './AuthContext.jsx';

const NotificationContext = createContext(null);

export function NotificationProvider({ children }) {
  const { user, token } = useAuth();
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
    if (!user || !token) return;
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
  }, [user, token]);

  const handleIncomingNotification = useCallback((notif) => {
    if (!notif?.id) return;
    setNotifications((prev) => {
      const idx = prev.findIndex((n) => n.id === notif.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = notif;
        return copy;
      }
      return [notif, ...prev].slice(0, 50);
    });
    if (!notif.readAt) {
      setUnreadCount((c) => c + 1);
    }
    if (notif.callRequired && (!notif.callStatus || notif.callStatus === 'PENDING' || notif.callStatus === 'RINGING')) {
      setPendingCall(notif);
    }
  }, []);

  // Fetch-based authenticated SSE stream (Authorization header, no JWT in URL)
  useEffect(() => {
    if (!user || !token) {
      if (abortRef.current) abortRef.current.abort();
      setNotifications([]);
      setUnreadCount(0);
      setPreferences(null);
      setPendingCall(null);
      setSseConnected(false);
      return;
    }

    refreshNotifications();

    let cancelled = false;
    let reconnectTimer = null;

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
                  } else if (currentEvent === 'notification') {
                    handleIncomingNotification(parsed.notification || parsed);
                  } else if (currentEvent === 'overstay_call' || currentEvent === 'simulated_call') {
                    setPendingCall(parsed.notification || parsed);
                  } else if (currentEvent.startsWith('library_')) {
                    setLastLibraryEvent(parsed);
                    setLibraryEventVersion((v) => v + 1);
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
          reconnectTimer = setTimeout(connectSse, 10000);
        }
      }
    }

    connectSse();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshNotifications();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (abortRef.current) abortRef.current.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, token, refreshNotifications, handleIncomingNotification]);

  // Polling fallback when SSE is disconnected (backs off to 60s when notifications service is 503 unavailable)
  useEffect(() => {
    if (!user || !token || sseConnected) return undefined;
    const id = setInterval(() => {
      refreshNotifications();
    }, notificationsUnavailable ? 60000 : 15000);
    return () => clearInterval(id);
  }, [user, token, sseConnected, notificationsUnavailable, refreshNotifications]);

  const markAsRead = async (id) => {
    const res = await API.patch(`/api/notifications/${id}/read`);
    const updated = res?.notification;
    if (updated) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? updated : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    return updated;
  };

  const markAllAsRead = async () => {
    await API.post('/api/notifications/read-all');
    const nowIso = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })));
    setUnreadCount(0);
  };

  const archiveNotification = async (id) => {
    await API.patch(`/api/notifications/${id}/archive`);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    refreshNotifications();
  };

  const respondToCall = async (id, action) => {
    const res = await API.post(`/api/notifications/${id}/call-response`, { action });
    const updated = res?.notification;
    if (updated) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? updated : n)));
    }
    setPendingCall(null);
    return updated;
  };

  const updatePreferences = async (patch) => {
    const res = await API.put('/api/notifications/preferences', patch);
    if (res?.preferences) setPreferences(res.preferences);
    return res?.preferences;
  };

  return (
    <NotificationContext.Provider
      value={{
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
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used inside NotificationProvider');
  return ctx;
}
