// ============================================
// CSVHELPER.JS - Safe CSV Parsing, Escaping & Import Grouping
// ============================================

/**
 * Escapes a single CSV field and neutralizes spreadsheet formula injection.
 * Prefixes values starting with =, +, -, @, \t, or \r with a single quote.
 */
function escapeCsvField(val) {
  if (val === null || val === undefined) return '';
  let str = String(val);

  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }

  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Parses a single RFC-4180 CSV line supporting quoted fields and escaped quotes ("").
 */
function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current.trim());
  return fields;
}

/**
 * Parses CSV text into an array of objects keyed by header names.
 */
function parseCsvText(csvText) {
  const normalized = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^"|"$/g, '').trim());
  const rows = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) {
        obj[h] = values[idx] !== undefined ? values[idx] : '';
      }
    });
    rows.push(obj);
  }

  return rows;
}

function normalizeImportText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function parseImportQuantity(value, fallback = 1) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) {
    return fallback;
  }
  return Math.floor(num);
}

/**
 * Validates and groups import rows by ISBN (preferred) or normalized title,
 * summing quantities across duplicates and recording skipped-row reasons.
 */
function groupImportRows(rows) {
  const grouped = new Map();
  const errors = [];

  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object') {
      errors.push({ row: index + 1, reason: 'Row is not a valid object' });
      return;
    }

    const title = row.title ? String(row.title).trim() : '';
    if (!title) {
      errors.push({ row: index + 1, reason: 'Missing required title' });
      return;
    }

    const rawType = row.type ? String(row.type).trim().toLowerCase() : 'book';
    if (rawType !== 'book' && rawType !== 'equipment') {
      errors.push({ row: index + 1, reason: `Invalid type "${row.type}" (must be book or equipment)` });
      return;
    }

    const isbn = row.isbn ? String(row.isbn).trim() : '';
    const key = isbn
      ? `isbn:${normalizeImportText(isbn)}`
      : `title:${rawType}:${normalizeImportText(title)}`;

    const rowQuantity = parseImportQuantity(row.quantity, 1);

    if (grouped.has(key)) {
      const existing = grouped.get(key);
      existing.quantity += rowQuantity;
      if (!existing.author && row.author) existing.author = String(row.author).trim();
      if (!existing.category && row.category) existing.category = String(row.category).trim();
      if (!existing.location && row.location) existing.location = String(row.location).trim();
      if (!existing.isbn && isbn) existing.isbn = isbn;
      if (!existing.coverUrl && row.coverUrl) existing.coverUrl = String(row.coverUrl).trim();
    } else {
      grouped.set(key, {
        title,
        type: rawType,
        category: row.category ? String(row.category).trim() : 'General',
        location: row.location ? String(row.location).trim() : 'Unassigned',
        finePerDay: Number(row.finePerDay) > 0 ? Number(row.finePerDay) : (rawType === 'equipment' ? 10 : 3),
        isbn: isbn || null,
        author: row.author ? String(row.author).trim() : null,
        coverUrl: row.coverUrl ? String(row.coverUrl).trim() : null,
        quantity: rowQuantity
      });
    }
  });

  return { grouped, errors };
}

module.exports = {
  escapeCsvField,
  parseCsvLine,
  parseCsvText,
  groupImportRows
};
