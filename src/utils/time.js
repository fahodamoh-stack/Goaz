'use strict';

const UNIT_MS = {
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  ثانية: 1000,
  ثواني: 1000,
  m: 60000,
  min: 60000,
  mins: 60000,
  minute: 60000,
  minutes: 60000,
  دقيقة: 60000,
  دقائق: 60000,
  h: 3600000,
  hr: 3600000,
  hrs: 3600000,
  hour: 3600000,
  hours: 3600000,
  ساعة: 3600000,
  ساعات: 3600000,
  d: 86400000,
  day: 86400000,
  days: 86400000,
  يوم: 86400000,
  أيام: 86400000,
  w: 7 * 86400000,
  week: 7 * 86400000,
  weeks: 7 * 86400000,
  أسبوع: 7 * 86400000,
  أسابيع: 7 * 86400000,
};

const MAX_TIMEOUT_MS = 28 * 86400000;

// Arabic-Indic digits (١٢٣ / ۱۲۳) count as normal digits too.
function normalizeDigits(text) {
  return String(text)
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

// Parses "10m", "10h", "1.5h", "30 sec", "2ساعة", "5 يوم", "1h30m", "2d3h".
// Returns ms or null (a bare number with no unit is not a duration here).
function parseDuration(text) {
  if (!text) return null;
  const s = normalizeDigits(text).trim().toLowerCase();
  if (!/^(\d+(?:\.\d+)?\s*[a-z\u0600-\u06ff]+)+$/.test(s)) return null;
  let total = 0;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z\u0600-\u06ff]+)/g)) {
    const unit = UNIT_MS[m[2]];
    if (!unit) return null;
    const amount = Number(m[1]);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    total += Math.round(amount * unit);
  }
  return total > 0 ? total : null;
}

// Takes a duration from the head of an args array.
//   ["10h", ...] ["10m", ...] ["1h30m", ...] ["1h", "30m", ...] ["10", "m", ...]
// With { defaultUnit: 'm' } a bare normal number also counts: ["10"] = 10 minutes
// (used by .تايم). Without a defaultUnit a bare number is NOT a duration, so
// e.g. softban reasons starting with a number keep working as before.
// Returns {ms, consumed}.
function takeDuration(args, { defaultUnit = null } = {}) {
  if (!args.length) return { ms: null, consumed: 0 };
  let total = 0;
  let consumed = 0;
  while (consumed < args.length) {
    const part = parseDuration(args[consumed]);
    if (!part) break;
    total += part;
    consumed += 1;
  }
  if (consumed) return { ms: total, consumed };
  const first = normalizeDigits(args[0]).trim();
  if (args.length > 1 && /^\d+(?:\.\d+)?$/.test(first)) {
    const two = parseDuration(`${first}${normalizeDigits(args[1])}`);
    if (two) return { ms: two, consumed: 2 };
  }
  const bare = first.match(/^(\d+(?:\.\d+)?)$/);
  if (bare && defaultUnit && UNIT_MS[defaultUnit]) {
    const amount = Number(bare[1]);
    if (Number.isFinite(amount) && amount > 0) return { ms: Math.round(amount * UNIT_MS[defaultUnit]), consumed: 1 };
  }
  return { ms: null, consumed: 0 };
}

function formatDuration(ms) {
  const parts = [];
  let rest = Math.floor(ms / 1000);
  for (const [label, size] of [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ]) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)}${label}`);
      rest %= size;
    }
  }
  return parts.join(' ') || '0s';
}

module.exports = { parseDuration, takeDuration, formatDuration, MAX_TIMEOUT_MS, UNIT_MS };
