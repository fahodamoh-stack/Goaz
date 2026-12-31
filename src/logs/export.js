'use strict';

const fs = require('fs');
const path = require('path');
const journal = require('./journal');
const catalog = require('./catalog');

// CSV export of one logging category over a date range, written to a file the
// owner can download: the command replies with the file attached, so nothing is
// uploaded anywhere and the data never leaves the server the bot runs on.
//
// Range: [from, to] as ms timestamps, both inclusive; either may be null for
// "everything recorded".

const HEADER = ['at_iso', 'category', 'event', 'moderator_id', 'target_id', 'channel_id', 'reason', 'summary'];

function cell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  // Quote when the value could break a CSV reader, and escape inner quotes.
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildCsv(app, { category, from = null, to = null }) {
  const cat = catalog.category(category);
  if (!cat) throw new Error(`unknown logging category "${category}"`);
  const rows = journal.query(app, { category: cat.key, from, to });
  const lines = [HEADER.join(',')];
  for (const row of rows) {
    lines.push(
      [
        new Date(row.at).toISOString(),
        row.category,
        row.event,
        row.actorId || '',
        row.targetId || '',
        row.channelId || '',
        row.reason || '',
        row.summary || '',
      ]
        .map(cell)
        .join(','),
    );
  }
  return { csv: `${lines.join('\r\n')}\r\n`, count: rows.length, category: cat.key };
}

function exportDir(app) {
  const root = app?.rootDir || process.cwd();
  return path.join(root, 'data', 'exports');
}

/**
 * Write the CSV to data/exports and return its path, size and row count.
 * The filename carries the category and the range so two exports never
 * overwrite each other.
 */
function writeCsvExport(app, { category, from = null, to = null }) {
  const { csv, count, category: key } = buildCsv(app, { category, from, to });
  const dir = exportDir(app);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = (ms) => (ms == null ? 'all' : new Date(ms).toISOString().slice(0, 10));
  const name = `logs-${key}-${stamp(from)}_${stamp(to)}-${Date.now().toString(36)}.csv`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, csv, 'utf8');
  const stat = fs.statSync(file);
  return { path: file, filename: name, bytes: stat.size, count, category: key };
}

/** Parse YYYY-MM-DD (or a full ISO date) into a ms timestamp; null when empty. */
function parseDate(value, endOfDay = false) {
  if (!value) return null;
  const text = String(value).trim();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0,
    );
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

module.exports = { buildCsv, writeCsvExport, parseDate, HEADER, exportDir };
