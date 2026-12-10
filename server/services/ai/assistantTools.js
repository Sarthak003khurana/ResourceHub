// ============================================
// ASSISTANTTOOLS.JS - Authorized Tool Executor
// Strictly derives identity from req.user, enforces allowlist,
// timeouts, bounded outputs, and emits structured UI cards.
// ============================================

const { getRepositoryCollection } = require('../unifiedRepository');
const {
  getLibraryConfig,
  getEffectiveBookingPolicy,
  getIntervalAvailability,
  getUserBookings,
  getKolkataParts
} = require('../libraryService');
const { getLiveOccupancySnapshot, getAvailabilityTimeline } = require('../libraryRealtimeService');
const { getRecommendedQuietTimes } = require('../libraryAnalyticsService');
const { getSessionDetails } = require('../librarySessionService');
const { getStudentWaitlist } = require('../libraryWaitlistService');
const { listAnnouncements } = require('../announcementService');
const {
  projectBook,
  searchCatalogBooks,
  getPersonalizedBookRecommendations
} = require('./recommendationService');
const { ALLOWED_ACTION_TYPES, createActionProposal } = require('./actionConfirmationService');
const { ALLOWLISTED_TOOLS } = require('./toolRegistry');
const { recordToolExecution } = require('./quotaManager');

const TOOL_TIMEOUT_MS = 8000;

function withTimeout(promise, ms = TOOL_TIMEOUT_MS) {
  let timer = null;
  const tp = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Tool execution timed out')), ms);
  });
  return Promise.race([promise, tp]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function executeAssistantTool(name, args = {}, context = {}) {
  const { user, conversationId = null, personalizationEnabled = true, nowMs = Date.now() } = context;

  if (!ALLOWLISTED_TOOLS.has(name)) {
    throw Object.assign(new Error(`Unauthorized or unknown tool: ${name}`), { statusCode: 403 });
  }
  if (!user || !user.id) {
    throw Object.assign(new Error('Authenticated user context required.'), { statusCode: 401 });
  }

  recordToolExecution(name);
  const cards = [];
  const proposals = [];

  const run = async () => {
    switch (name) {
      case 'search_books': {
        const books = await searchCatalogBooks({
          query: String(args.query || ''),
          category: args.category || null,
          availableOnly: Boolean(args.availableOnly),
          limit: args.limit || 6
        });
        books.forEach((b) => cards.push({ type: 'book', data: b }));
        return { count: books.length, books };
      }

      case 'get_book_details':
      case 'get_book_availability': {
        if (args.bookId) {
          const doc = await getRepositoryCollection('items').doc(String(args.bookId)).get();
          if (!doc.exists) return { found: false, message: 'Book not found in ResourceHub catalog.' };
          const book = projectBook({ id: doc.id, ...doc.data() });
          cards.push({ type: 'book', data: book });
          return { found: true, book };
        }
        const books = await searchCatalogBooks({ query: String(args.query || ''), limit: 4 });
        books.forEach((b) => cards.push({ type: 'book', data: b }));
        return { found: books.length > 0, books };
      }

      case 'recommend_books': {
        const rec = await getPersonalizedBookRecommendations(user, {
          query: String(args.query || ''),
          personalizationEnabled,
          limit: args.limit || 5
        });
        rec.recommendations.forEach((b) => cards.push({ type: 'book', data: b }));
        return rec;
      }

      case 'get_library_occupancy': {
        const live = await getLiveOccupancySnapshot(undefined, { nowMs });
        cards.push({ type: 'library_occupancy', data: live });
        return live;
      }

      case 'get_library_availability': {
        const date = args.date || getKolkataParts(new Date(nowMs)).date;
        if (args.startTime && args.durationMinutes) {
          const avail = await getIntervalAvailability({
            date,
            startTime: args.startTime,
            durationMinutes: Number(args.durationMinutes)
          }, { nowMs });
          cards.push({ type: 'library_availability', data: avail });
          return avail;
        }
        const tl = await getAvailabilityTimeline(date, undefined, { nowMs });
        const upcoming = (tl.slots || []).filter((s) => !s.isPast).slice(0, 12);
        return { date: tl.date, isOpen: tl.isOpen, totalCapacity: tl.totalCapacity, upcomingSlots: upcoming, serverTimestamp: tl.serverTimestamp };
      }

      case 'get_recommended_visit_times': {
        return getRecommendedQuietTimes({ days: Number(args.days || 14), nowMs });
      }

      case 'get_my_library_bookings': {
        const res = await getUserBookings(user.id);
        const list = (res?.bookings || []).slice(0, 10);
        return { bookings: list };
      }

      case 'get_my_active_library_session': {
        const res = await getUserBookings(user.id);
        const active = (res?.bookings || []).find((b) => b.status === 'CHECKED_IN' || b.status === 'OVERSTAY');
        if (!active) return { hasActiveSession: false };
        const details = await getSessionDetails(active.id, user, { nowMs });
        cards.push({ type: 'library_session', data: details });
        return { hasActiveSession: true, session: details };
      }

      case 'get_my_attendance_summary': {
        const snap = await getRepositoryCollection('library_attendance').where('userId', '==', user.id).get();
        const records = snap.docs.map((d) => d.data());
        const totalMinutes = records.reduce((sum, r) => sum + Number(r.actualDurationMinutes || 0), 0);
        return {
          totalVisits: records.length,
          totalMinutes,
          recentVisits: records.slice(0, 10)
        };
      }

      case 'get_my_borrowed_books':
      case 'get_my_due_dates': {
        const snap = await getRepositoryCollection('reservations').where('userId', '==', user.id).get();
        const loans = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((r) => !r.itemType || r.itemType === 'book')
          .slice(0, 15);
        return {
          activeLoans: loans.filter((l) => l.status === 'active'),
          pastLoansCount: loans.filter((l) => l.status !== 'active').length
        };
      }

      case 'get_equipment_availability': {
        const q = String(args.query || '').trim().toLowerCase();
        const snap = await getRepositoryCollection('items').get();
        const items = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((i) => i.type === 'equipment')
          .filter((i) => !q || String(i.title || '').toLowerCase().includes(q) || String(i.category || '').toLowerCase().includes(q))
          .slice(0, 8)
          .map((i) => ({
            id: i.id,
            title: i.title,
            category: i.category || 'Lab Equipment',
            status: i.status,
            isMaintenance: i.status === 'maintenance',
            catalogUrl: `/catalog/${i.id}`
          }));
        items.forEach((eq) => cards.push({ type: 'equipment', data: eq }));
        return { count: items.length, equipment: items };
      }

      case 'get_my_equipment_bookings': {
        const snap = await getRepositoryCollection('reservations').where('userId', '==', user.id).get();
        const bookings = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((r) => r.itemType === 'equipment')
          .slice(0, 10);
        return { bookings };
      }

      case 'get_my_fines': {
        const snap = await getRepositoryCollection('fines').where('userId', '==', user.id).get();
        const fines = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const unpaid = fines.filter((f) => f.paid !== true && f.status !== 'paid');
        const totalUnpaid = unpaid.reduce((s, f) => s + Number(f.amount || 0), 0);
        return { totalUnpaid, unpaidCount: unpaid.length, fines: fines.slice(0, 15) };
      }

      case 'get_my_waitlist': {
        const [libWl, resSnap] = await Promise.all([
          getStudentWaitlist(user.id).catch(() => []),
          getRepositoryCollection('waitlist').where('userId', '==', user.id).get()
        ]);
        const resourceWaitlist = resSnap.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 10);
        return { libraryWaitlist: libWl, resourceWaitlist };
      }

      case 'get_library_announcements': {
        const list = await listAnnouncements(20);
        return { announcements: list.filter((a) => a.status === 'PUBLISHED').slice(0, 8) };
      }

      case 'get_library_policies': {
        return getEffectiveBookingPolicy(user);
      }

      // ---- TWO-STEP ACTION PROPOSALS (NO DIRECT MUTATION) ----
      case 'propose_library_booking': {
        const policy = await getEffectiveBookingPolicy(user);
        const durationMinutes = Number(args.durationMinutes || policy.defaultDurationMinutes || 2);
        const bookNow = Boolean(args.bookNow);
        const startInMinutes = args.startInMinutes !== undefined && args.startInMinutes !== null
          ? Number(args.startInMinutes)
          : undefined;

        const nowKp = getKolkataParts(new Date(nowMs));
        const isCurrentMinute =
          args.startTime &&
          String(args.startTime).trim() === nowKp.time &&
          (!args.date || String(args.date).trim() === nowKp.date);
        const wantsVivaImmediate =
          policy.vivaModeActive &&
          (bookNow || isCurrentMinute || (!args.startTime && startInMinutes === undefined));
        const isRapidViva =
          policy.vivaModeActive &&
          (wantsVivaImmediate || startInMinutes !== undefined || durationMinutes < 30);

        const intervalQuery = {
          date: args.date || nowKp.date,
          startTime: wantsVivaImmediate ? undefined : args.startTime,
          durationMinutes,
          bookNow: wantsVivaImmediate ? Boolean(policy.allowImmediateBooking) : bookNow,
          startInMinutes,
          isRapidTest: isRapidViva
        };

        const avail = await getIntervalAvailability(intervalQuery, { nowMs, user });
        const startParts = getKolkataParts(new Date(avail.interval.startTime));
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.RESERVE_LIBRARY,
          title: `Reserve Smart Library (${durationMinutes} min)`,
          summary: intervalQuery.bookNow
            ? `Reserve 1 library place immediately (${startParts.date} at ${startParts.time} IST) for ${durationMinutes} minute(s).`
            : `Reserve 1 library place on ${startParts.date} at ${startParts.time} IST for ${durationMinutes} minute(s).`,
          details: {
            date: startParts.date,
            startTime: startParts.time,
            durationMinutes,
            vivaModeActive: policy.vivaModeActive,
            bookNow: Boolean(intervalQuery.bookNow),
            startInMinutes: intervalQuery.startInMinutes ?? null,
            remainingBookableCapacity: avail.remainingBookableCapacity,
            eligible: avail.remainingBookableCapacity > 0
          },
          args: {
            date: startParts.date,
            startTime: args.startTime || startParts.time,
            durationMinutes,
            bookNow: Boolean(intervalQuery.bookNow),
            ...(intervalQuery.startInMinutes !== undefined ? { startInMinutes: intervalQuery.startInMinutes } : {}),
            isRapidTest: Boolean(intervalQuery.isRapidTest)
          },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_extend_session': {
        const details = await getSessionDetails(String(args.bookingId), user, { nowMs });
        const extMins = args.extensionMinutes !== undefined && args.extensionMinutes !== null
          ? Number(args.extensionMinutes)
          : undefined;
        const stepMins = extMins || details.extensionStepMinutes || 30;
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.EXTEND_LIBRARY_SESSION,
          title: 'Extend Active Library Session',
          summary: `Extend booking ${args.bookingId} by ${stepMins} minute(s).`,
          details: {
            bookingId: args.bookingId,
            extensionMinutes: stepMins,
            canExtend: details.canExtend,
            reason: details.extensionBlockedReason || null
          },
          args: {
            bookingId: String(args.bookingId),
            ...(extMins ? { extensionMinutes: extMins } : {})
          },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_cancel_library_booking': {
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.CANCEL_LIBRARY_BOOKING,
          title: 'Cancel Library Reservation',
          summary: `Cancel library booking ${args.bookingId}.`,
          details: { bookingId: String(args.bookingId), reason: args.reason || 'Cancelled via AI Assistant' },
          args: { bookingId: String(args.bookingId), reason: args.reason || 'Cancelled via AI Assistant' },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_join_waitlist': {
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.JOIN_LIBRARY_WAITLIST,
          title: 'Join Smart Library Waitlist',
          summary: `Join waitlist for ${args.date} at ${args.preferredStartTime} (${args.durationMinutes} min).`,
          details: {
            date: args.date,
            preferredStartTime: args.preferredStartTime,
            durationMinutes: Number(args.durationMinutes)
          },
          args: {
            date: args.date,
            preferredStartTime: args.preferredStartTime,
            durationMinutes: Number(args.durationMinutes)
          },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_accept_waitlist_offer': {
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.ACCEPT_LIBRARY_WAITLIST_OFFER,
          title: 'Accept Library Waitlist Offer',
          summary: `Accept waitlist offer ${args.waitlistId} and confirm booking.`,
          details: { waitlistId: String(args.waitlistId) },
          args: { waitlistId: String(args.waitlistId) },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_borrow_book': {
        const doc = await getRepositoryCollection('items').doc(String(args.itemId)).get();
        if (!doc.exists) return { proposalCreated: false, error: 'Book not found.' };
        const book = projectBook({ id: doc.id, ...doc.data() });
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.BORROW_BOOK,
          title: `Borrow "${book.title}"`,
          summary: `Borrow 1 copy of "${book.title}" by ${book.author} (14-day loan).`,
          details: { itemId: book.id, title: book.title, availableQuantity: book.availableQuantity },
          args: { itemId: book.id },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      case 'propose_reserve_equipment': {
        const doc = await getRepositoryCollection('items').doc(String(args.itemId)).get();
        if (!doc.exists) return { proposalCreated: false, error: 'Equipment not found.' };
        const item = doc.data();
        const proposal = await createActionProposal({
          user,
          conversationId,
          actionType: ALLOWED_ACTION_TYPES.RESERVE_EQUIPMENT,
          title: `Reserve "${item.title}"`,
          summary: `Reserve ${item.title} from ${args.startDate} to ${args.endDate}.`,
          details: {
            itemId: doc.id,
            title: item.title,
            startDate: args.startDate,
            endDate: args.endDate,
            isMaintenance: item.status === 'maintenance'
          },
          args: { itemId: doc.id, startDate: args.startDate, endDate: args.endDate },
          nowMs
        });
        proposals.push(proposal);
        return { proposalCreated: true, proposal };
      }

      default:
        throw new Error(`Unhandled tool: ${name}`);
    }
  };

  const result = await withTimeout(run(), TOOL_TIMEOUT_MS);
  return { result, cards, proposals };
}

module.exports = {
  executeAssistantTool
};
