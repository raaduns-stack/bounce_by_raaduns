'use strict';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 10000;
const MAX_COLUMNS = 100;

function parseCsv(input) {
  if (typeof input !== 'string') throw new Error('CSV content is required.');
  const bytes = Buffer.byteLength(input, 'utf8');
  if (bytes > MAX_BYTES) throw new Error('CSV exceeds the 5 MB upload limit.');
  const source = input.replace(/^\uFEFF/, '');
  if (source.includes('\uFFFD')) throw new Error('CSV must be valid UTF-8. Re-save the file using UTF-8 encoding.');
  if (!source.trim()) throw new Error('CSV file is empty.');
  const rows = [];
  let row = [], field = '', quoted = false, afterQuote = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; afterQuote = true; }
      else field += ch;
      continue;
    }
    if (afterQuote && ch !== ',' && ch !== '\r' && ch !== '\n' && ch !== ' ' && ch !== '\t') {
      throw new Error('CSV contains an unexpected character after a quoted field.');
    }
    if (ch === '"') {
      if (field.length || afterQuote) throw new Error('CSV contains an invalid quote in an unquoted field.');
      quoted = true; afterQuote = false;
    } else if (ch === ',') {
      row.push(field); field = ''; afterQuote = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(field); field = ''; afterQuote = false;
      if (row.some(value => value.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS + 1) throw new Error('CSV exceeds the 10,000 data-row limit.');
    } else if (!afterQuote) field += ch;
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.');
  row.push(field);
  if (row.some(value => value.trim() !== '')) rows.push(row);
  if (rows.length < 2) throw new Error('CSV must contain a header row and at least one data row.');
  const headers = rows.shift().map(value => value.trim());
  if (headers.length > MAX_COLUMNS) throw new Error('CSV exceeds the 100-column limit.');
  if (headers.some(value => !value)) throw new Error('CSV headers cannot be empty.');
  const normalized = headers.map(value => value.toLowerCase());
  if (new Set(normalized).size !== normalized.length) throw new Error('CSV contains duplicate column headers.');
  const records = rows.map((values, index) => {
    if (values.length > headers.length && values.slice(headers.length).some(value => value.trim())) {
      throw new Error('CSV row ' + (index + 2) + ' has more columns than the header.');
    }
    const padded = values.slice(0, headers.length);
    while (padded.length < headers.length) padded.push('');
    return { rowNumber: index + 2, values: padded };
  });
  if (records.length > MAX_ROWS) throw new Error('CSV exceeds the 10,000 data-row limit.');
  return { headers, records, byteLength: bytes };
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function normalizeMapping(headers, mapping) {
  const allowed = new Set(headers);
  const result = {};
  for (const key of ['email', 'name', 'phone']) {
    const value = mapping && mapping[key] ? String(mapping[key]) : '';
    if (value && !allowed.has(value)) throw new Error('The selected ' + key + ' column is not present in this CSV.');
    result[key] = value;
  }
  if (!result.email) throw new Error('Map a CSV column to Email address before importing.');
  return result;
}

function mapRecords(parsed, mapping) {
  const indexes = Object.fromEntries(Object.entries(mapping).map(([key, header]) => [key, header ? parsed.headers.indexOf(header) : -1]));
  const seen = new Set();
  return parsed.records.map(record => {
    const emailRaw = indexes.email >= 0 ? record.values[indexes.email] : '';
    const email = normalizeEmail(emailRaw);
    const name = indexes.name >= 0 ? String(record.values[indexes.name] || '').trim().slice(0, 190) : '';
    const phone = indexes.phone >= 0 ? String(record.values[indexes.phone] || '').trim().slice(0, 40) : '';
    let eligibility = email ? 'eligible' : 'invalid';
    if (email && seen.has(email)) eligibility = 'duplicate';
    if (email) seen.add(email);
    return { rowNumber: record.rowNumber, email, name: name || null, phone: phone || null, eligibility };
  });
}

function safeFileName(value) {
  const name = String(value || 'audience.csv').split(/[\\/]/).pop().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return name.toLowerCase().endsWith('.csv') ? name : 'audience.csv';
}

module.exports = { MAX_BYTES, MAX_ROWS, parseCsv, normalizeEmail, normalizeMapping, mapRecords, safeFileName };
