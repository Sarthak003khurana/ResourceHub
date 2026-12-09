// Contributor: Shivani Jindal
// ============================================
// STORAGE.JS - Safe LocalStorage Utility
// Syllabus Point 31 / 43
// ============================================

const TAB_SCOPED_AUTH_KEYS = new Set(['token', 'user']);

export const Storage = {
  set(key, value) {
    const serialized = JSON.stringify(value);
    if (TAB_SCOPED_AUTH_KEYS.has(key)) {
      try {
        sessionStorage.setItem(key, serialized);
      } catch (err) {
        console.warn(`Error writing ${key} to sessionStorage:`, err);
      }
    }
    try {
      localStorage.setItem(key, serialized);
    } catch (err) {
      console.warn(`Error writing ${key} to localStorage:`, err);
    }
  },

  get(key, fallback = null) {
    let raw = null;
    if (TAB_SCOPED_AUTH_KEYS.has(key)) {
      try {
        raw = sessionStorage.getItem(key);
      } catch {
        raw = null;
      }
    }
    if (raw === null || raw === undefined) {
      raw = localStorage.getItem(key);
    }
    if (raw === null || raw === undefined) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return raw || fallback;
    }
  },

  remove(key) {
    if (TAB_SCOPED_AUTH_KEYS.has(key)) {
      try {
        sessionStorage.removeItem(key);
      } catch {}
    }
    localStorage.removeItem(key);
  },

  clear() {
    try {
      sessionStorage.clear();
    } catch {}
    localStorage.clear();
  }
};

export const SessionStorage = {
  set(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn(`Error writing ${key} to sessionStorage:`, err);
    }
  },

  get(key, fallback = null) {
    try {
      const raw = sessionStorage.getItem(key);
      if (raw === null || raw === undefined) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  },

  remove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      console.warn(`Error removing ${key} from sessionStorage:`, err);
    }
  },

  clear() {
    try {
      sessionStorage.clear();
    } catch (err) {
      console.warn('Error clearing sessionStorage:', err);
    }
  }
};

