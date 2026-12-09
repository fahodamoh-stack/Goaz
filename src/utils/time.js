'use strict';

const UNIT_MS = {
  s: 1000,
  sec: 1000,
  'ثانية': 1000,
  m: 60000,
  min: 60000,
  'دقيقة': 60000,
  h: 3600000,
  'ساعة': 3600000,
  d: 86400000,
  'يوم': 86400000,
};

const MAX_TIMEOUT_MS = 28 * 86400000;

// Parses "10m", "30 sec", "2ساعة", "5 يوم". Returns ms or null.
function parseDuration(text) {
  if (!text) return null;
  const m = String(text).trim().toLowerCase().match(/^(\d+)\s*([a-z\u0600-\u06ff]+)$/);
  if (!m) return null;
  const unit = UNIT_MS[m[2]];
  if (!unit) return null;
  const amount = Number(m[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  return amount * unit;
}

// Takes duration from the head of an args array: ["10m", ...] or ["10", "m", ...]. Returns {ms, consumed}.
function takeDuration(args) {
  if (!args.length) return { ms: null, consumed: 0 };
  const single = parseDuration(args[0]);
  if (single) return { ms: single, consumed: 1 };
  if (args.length > 1 && /^\d+$/.test(args[0])) {
    const two = parseDuration(`${args[0]}${args[1]}`);
    if (two) return { ms: two, consumed: 2 };
  }
  return { ms: null, consumed: 0 };
}

function formatDuration(ms) {
  const parts = [];
  let rest = Math.floor(ms / 1000);
  for (const [label, size] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)}${label}`);
      rest %= size;
    }
  }
  return parts.join(' ') || '0s';
}

module.exports = { parseDuration, takeDuration, formatDuration, MAX_TIMEOUT_MS, UNIT_MS };
