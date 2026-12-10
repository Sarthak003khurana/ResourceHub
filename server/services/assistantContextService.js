// ============================================
// ASSISTANTCONTEXTSERVICE.JS - Stage 2E Gemini-Ready Read-Only Facade
// Narrow, authorization-aware backend data accessors for Stage 2F.
// Does NOT invoke Gemini or expose unrestricted DB access.
// ============================================

const { getRepositoryCollection } = require('./unifiedRepository');
const { DEFAULT_LIBRARY_ID, getUserBookings } = require('./libraryService');
const { getLiveOccupancySnapshot, getAvailabilityTimeline } = require('./libraryRealtimeService');
const { getRecommendedQuietTimes } = require('./libraryAnalyticsService');
const { listAnnouncements } = require('./announcementService');

async function getPublicLibraryContext({ date = null, libraryId = DEFAULT_LIBRARY_ID } = {}) {
  const [live, timeline, recommendations, announcements] = await Promise.all([
    getLiveOccupancySnapshot(libraryId),
    getAvailabilityTimeline(date, libraryId),
    getRecommendedQuietTimes({ days: 14, libraryId }),
    listAnnouncements()
  ]);

  return {
    liveOccupancy: live,
    availabilityTimeline: timeline,
    recommendedQuietTimes: recommendations,
    publishedAnnouncements: (announcements || []).filter((a) => a.status === 'PUBLISHED').slice(0, 10)
  };
}

async function getPersonalContext(user) {
  if (!user || !user.id) {
    throw new Error('Authenticated user is required.');
  }

  const [libraryBookings, attendanceSnap, reservationsSnap, finesSnap, waitlistSnap] = await Promise.all([
    getUserBookings(user.id),
    getRepositoryCollection('library_attendance').where('userId', '==', user.id).get(),
    getRepositoryCollection('reservations').where('userId', '==', user.id).get(),
    getRepositoryCollection('fines').where('userId', '==', user.id).get(),
    getRepositoryCollection('waitlist').where('userId', '==', user.id).get()
  ]);

  const bookingsArr = Array.isArray(libraryBookings) ? libraryBookings : (libraryBookings?.bookings || []);
  return {
    userId: user.id,
    libraryBookings: bookingsArr.slice(0, 15),
    attendanceHistory: attendanceSnap.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 20),
    resourceReservations: reservationsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 20),
    fines: finesSnap.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 20),
    waitlistEntries: waitlistSnap.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 20)
  };
}

async function getCatalogAvailabilitySummary({ query = '', type = null, limit = 20 } = {}) {
  const snap = await getRepositoryCollection('items').get();
  const q = String(query || '').trim().toLowerCase();
  const cleanLimit = Math.min(50, Math.max(1, Number(limit || 20)));

  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((item) => {
      if (type && item.type !== type) return false;
      if (!q) return true;
      return (
        String(item.title || '').toLowerCase().includes(q) ||
        String(item.author || '').toLowerCase().includes(q) ||
        String(item.category || '').toLowerCase().includes(q)
      );
    })
    .slice(0, cleanLimit)
    .map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      status: item.status,
      quantity: Number(item.quantity || 1),
      availableQuantity: item.availableQuantity != null ? Number(item.availableQuantity) : (item.status === 'available' ? 1 : 0),
      category: item.category || null
    }));
}

module.exports = {
  getPublicLibraryContext,
  getPersonalContext,
  getCatalogAvailabilitySummary
};
