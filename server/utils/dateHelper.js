// ============================================
// DATEHELPER.JS - Timezone-Safe Reservation Date Utilities
// Supports Asia/Kolkata (+05:30) date-only boundaries and ISO timestamps
// ============================================

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date (or date-like value) into YYYY-MM-DD in Asia/Kolkata timezone.
 */
function formatKolkataDate(value = new Date()) {
  const dateObj = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dateObj.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateObj);
}

/**
 * Parses startDate and endDate for equipment reservations.
 * Date-only strings (YYYY-MM-DD) are anchored to Asia/Kolkata (+05:30):
 * - startDate -> 00:00:00.000+05:30
 * - endDate   -> 23:59:59.999+05:30
 */
function parseReservationRange(startDate, endDate) {
  if (!startDate || !endDate) {
    return { valid: false, message: 'startDate and endDate are required for equipment bookings' };
  }

  const startStr = String(startDate).trim();
  const endStr = String(endDate).trim();

  const start = DATE_ONLY_REGEX.test(startStr)
    ? new Date(`${startStr}T00:00:00.000+05:30`)
    : new Date(startStr);

  const end = DATE_ONLY_REGEX.test(endStr)
    ? new Date(`${endStr}T23:59:59.999+05:30`)
    : new Date(endStr);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { valid: false, message: 'Invalid startDate or endDate' };
  }

  if (end <= start) {
    return { valid: false, message: 'endDate must be after startDate' };
  }

  const todayKolkataStart = new Date(`${formatKolkataDate(new Date())}T00:00:00.000+05:30`);
  if (start < todayKolkataStart) {
    return { valid: false, message: 'Start date cannot be in the past' };
  }

  return { valid: true, start, end };
}

/**
 * Checks whether two time intervals [aStart, aEnd] and [bStart, bEnd] overlap.
 * Strict inequality (<) allows back-to-back bookings where one ends exactly when the next begins.
 */
function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

module.exports = {
  formatKolkataDate,
  parseReservationRange,
  rangesOverlap
};
