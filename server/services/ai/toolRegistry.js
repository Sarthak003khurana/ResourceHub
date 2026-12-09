// ============================================
// TOOLREGISTRY.JS - Official Gemini Function Declarations
// Strict allowlisted read-only tools + confirmation-proposal tools.
// ============================================

const { Type } = require('./geminiClient');

const FUNCTION_DECLARATIONS = [
  {
    name: 'search_books',
    description: 'Search the ResourceHub book catalog by title, author, ISBN, category, or topic.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Search keywords, title, author, ISBN, or topic.' },
        category: { type: Type.STRING, description: 'Optional category filter.' },
        availableOnly: { type: Type.BOOLEAN, description: 'Only return books with available copies.' },
        limit: { type: Type.INTEGER, description: 'Maximum results (1-10).' }
      },
      required: ['query']
    }
  },
  {
    name: 'get_book_details',
    description: 'Get details for a specific book by ID.',
    parameters: {
      type: Type.OBJECT,
      properties: { bookId: { type: Type.STRING, description: 'Book document ID.' } },
      required: ['bookId']
    }
  },
  {
    name: 'get_book_availability',
    description: 'Check current available copies of a book by ID or title query.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookId: { type: Type.STRING, description: 'Optional book ID.' },
        query: { type: Type.STRING, description: 'Optional book title or ISBN.' }
      }
    }
  },
  {
    name: 'recommend_books',
    description: 'Get personalized or topic-based book recommendations from the ResourceHub catalog.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Optional topic or subject of interest.' },
        limit: { type: Type.INTEGER, description: 'Max recommendations (1-8).' }
      }
    }
  },
  {
    name: 'get_library_occupancy',
    description: 'Get live recorded library physical occupancy, remaining bookable capacity, pending arrivals, and timestamp.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_library_availability',
    description: 'Check Smart Library interval availability for a date (YYYY-MM-DD) or specific time window.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        date: { type: Type.STRING, description: 'Date in YYYY-MM-DD (Asia/Kolkata).' },
        startTime: { type: Type.STRING, description: 'Optional start time HH:MM.' },
        durationMinutes: { type: Type.INTEGER, description: 'Optional duration in minutes (30-240).' }
      }
    }
  },
  {
    name: 'get_recommended_visit_times',
    description: 'Get historically less-crowded library visit hours based on past recorded visits.',
    parameters: {
      type: Type.OBJECT,
      properties: { days: { type: Type.INTEGER, description: 'Lookback days (1-30, default 14).' } }
    }
  },
  {
    name: 'get_my_library_bookings',
    description: 'List the authenticated user own Smart Library seat reservations.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_active_library_session',
    description: 'Get the authenticated user current checked-in/overstay library session, remaining time, and extension eligibility.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_attendance_summary',
    description: 'Get the authenticated user personal library visit count and total study minutes.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_borrowed_books',
    description: 'List books currently borrowed or previously borrowed by the authenticated user.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_due_dates',
    description: 'Get active borrowed book due dates for the authenticated user.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_equipment_availability',
    description: 'Search lab equipment and check availability and maintenance status.',
    parameters: {
      type: Type.OBJECT,
      properties: { query: { type: Type.STRING, description: 'Equipment name or category.' } }
    }
  },
  {
    name: 'get_my_equipment_bookings',
    description: 'List lab equipment reservations belonging to the authenticated user.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_fines',
    description: 'Get unpaid and paid fines for the authenticated user.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_my_waitlist',
    description: 'Get library and resource waitlist entries and positions for the authenticated user.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_library_announcements',
    description: 'Get published library announcements and notices.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'get_library_policies',
    description: 'Get the effective library booking policy for the current user, including Viva Mode status, allowed durations, immediate booking, operating hours, total capacity, and extension options.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'propose_library_booking',
    description: 'Prepare a confirmation proposal to reserve a Smart Library place (supports immediate/short Viva Mode bookings when active, or scheduled Normal Mode bookings). Never confirms automatically.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        date: { type: Type.STRING, description: 'Optional reservation date YYYY-MM-DD (Asia/Kolkata). Defaults to today when bookNow or startInMinutes is set.' },
        startTime: { type: Type.STRING, description: 'Optional start time HH:MM (24-hour). Required for scheduled bookings when bookNow and startInMinutes are not set.' },
        durationMinutes: { type: Type.INTEGER, description: 'Duration in minutes per effective booking policy (e.g. 1, 2, 5 in Viva Mode or 30, 60, 120, 180, 240 in Normal Mode).' },
        bookNow: { type: Type.BOOLEAN, description: 'Set true for immediate booking starting right now when Viva Mode allows immediate booking.' },
        startInMinutes: { type: Type.INTEGER, description: 'Optional start delay in minutes from now (e.g. 2 for "after 2 minutes") when Viva Mode is active.' }
      },
      required: ['durationMinutes']
    }
  },
  {
    name: 'propose_extend_session',
    description: 'Prepare a confirmation proposal to extend the user current active library session.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookingId: { type: Type.STRING, description: 'Active library booking ID.' },
        extensionMinutes: { type: Type.INTEGER, description: 'Optional extension duration in minutes (e.g. 1, 2, 5 in Viva Mode).' }
      },
      required: ['bookingId']
    }
  },
  {
    name: 'propose_cancel_library_booking',
    description: 'Prepare a confirmation proposal to cancel an eligible reserved library booking.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookingId: { type: Type.STRING, description: 'Booking ID to cancel.' },
        reason: { type: Type.STRING, description: 'Optional cancellation reason.' }
      },
      required: ['bookingId']
    }
  },
  {
    name: 'propose_join_waitlist',
    description: 'Prepare a confirmation proposal to join the Smart Library FIFO waitlist.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        date: { type: Type.STRING, description: 'Date YYYY-MM-DD.' },
        preferredStartTime: { type: Type.STRING, description: 'Preferred start time HH:MM.' },
        durationMinutes: { type: Type.INTEGER, description: 'Duration in minutes.' }
      },
      required: ['date', 'preferredStartTime', 'durationMinutes']
    }
  },
  {
    name: 'propose_accept_waitlist_offer',
    description: 'Prepare a confirmation proposal to accept an active library waitlist offer.',
    parameters: {
      type: Type.OBJECT,
      properties: { waitlistId: { type: Type.STRING, description: 'Waitlist entry ID.' } },
      required: ['waitlistId']
    }
  },
  {
    name: 'propose_borrow_book',
    description: 'Prepare a confirmation proposal to borrow an available book.',
    parameters: {
      type: Type.OBJECT,
      properties: { itemId: { type: Type.STRING, description: 'Book ID.' } },
      required: ['itemId']
    }
  },
  {
    name: 'propose_reserve_equipment',
    description: 'Prepare a confirmation proposal to reserve available lab equipment.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        itemId: { type: Type.STRING, description: 'Equipment item ID.' },
        startDate: { type: Type.STRING, description: 'ISO start datetime or YYYY-MM-DD.' },
        endDate: { type: Type.STRING, description: 'ISO end datetime or YYYY-MM-DD.' }
      },
      required: ['itemId', 'startDate', 'endDate']
    }
  }
];

const ALLOWLISTED_TOOLS = new Set(FUNCTION_DECLARATIONS.map((f) => f.name));

module.exports = {
  FUNCTION_DECLARATIONS,
  ALLOWLISTED_TOOLS
};
