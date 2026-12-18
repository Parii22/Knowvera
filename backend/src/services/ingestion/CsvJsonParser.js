import { parse } from 'csv-parse/sync';
import { ValidationError } from '../../utils/errors.js';

export function parseCsvRecords(text) {
  return parse(text, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  });
}

export function parseUploadedDataset({ buffer, filename = '', mimetype = '' }) {
  if (!buffer || buffer.length === 0) {
    throw new ValidationError('Uploaded file is empty.');
  }

  const lowerName = String(filename).toLowerCase();
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new ValidationError('Uploaded file contains no data.');
  }

  const looksLikeJson =
    lowerName.endsWith('.json') ||
    mimetype.includes('json') ||
    text.startsWith('[') ||
    text.startsWith('{');

  if (looksLikeJson) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ValidationError('Malformed JSON file.');
    }
    const rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.records)
        ? parsed.records
        : Array.isArray(parsed?.tickets)
          ? parsed.tickets
          : Array.isArray(parsed?.articles)
            ? parsed.articles
            : null;
    if (!rows) {
      throw new ValidationError(
        'JSON must be an array of objects or an object containing records/tickets/articles array.'
      );
    }
    const headers = rows.length > 0 && typeof rows[0] === 'object' ? Object.keys(rows[0]) : [];
    return { sourceType: 'json', headers, rows };
  }

  const hasExtension = /\.[a-z0-9]+$/i.test(lowerName);
  if (hasExtension && !lowerName.endsWith('.csv')) {
    throw new ValidationError('Unsupported file format. Upload a .csv or .json file.');
  }
  if (!lowerName.endsWith('.csv') && mimetype && !mimetype.includes('csv') && !mimetype.includes('text/plain')) {
    throw new ValidationError('Unsupported file format. Upload a .csv or .json file.');
  }

  try {
    const records = parse(text, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });
    const headers = records.length > 0 ? Object.keys(records[0]) : extractCsvHeaders(text);
    return { sourceType: 'csv', headers, rows: records };
  } catch (err) {
    throw new ValidationError(`Malformed CSV file: ${err.message}`);
  }
}

function extractCsvHeaders(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  return firstLine
    .split(',')
    .map((h) => h.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

export function toCsv(rows, columns) {
  const escape = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headerLine = columns.map(escape).join(',');
  const lines = rows.map((row) => columns.map((col) => escape(row[col])).join(','));
  return [headerLine, ...lines].join('\n');
}

export function parseStrictIsoDate(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  // Require reasonable date structure (ISO YYYY-MM-DD or YYYY/MM/DD or RFC date)
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw) && !/^\d{4}\/\d{2}\/\d{2}/.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed) || !/[a-zA-Z]{3}|\d{4}/.test(raw)) return null;
    return new Date(parsed).toISOString();
  }
  const timestamp = Date.parse(raw);
  if (Number.isNaN(timestamp)) return null;
  const d = new Date(timestamp);
  if (d.getUTCFullYear() < 1990 || d.getUTCFullYear() > 2100) return null;
  return d.toISOString();
}
