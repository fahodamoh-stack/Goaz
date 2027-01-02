'use strict';

// Hard-mode XP rules (pure, unit-tested, no Discord objects in here).
//
// A message only counts towards the level curve when it carries real
// conversation content. Everything that is cheap to spam earns nothing:
//   - empty / whitespace-only messages
//   - messages that are only emoji, links, mentions, punctuation or symbols
//     (after stripping them, fewer than `minChars` letters/digits remain)
//   - command messages (they are handled before XP and earn nothing anyway;
//     this is a second line of defence so handleText stays safe on its own)
//
// The per-user cooldown (textCooldownSeconds) and the daily cap
// (dailyMessageCap) live in levels.handleText — they need the record, so they
// are not part of this pure helper.

const STRIP_PATTERNS = [
  /https?:\/\/\S+/gi, // urls
  /www\.\S+/gi, // bare www links
  /<a?:\w+:\d+>/g, // custom emoji
  /<@!?\d+>/g, // user mentions
  /<@&\d+>/g, // role mentions
  /<#\d+>/g, // channel mentions
  /@\w+/g, // plain-text @mentions
  /[\s\p{P}\p{S}\p{Z}]/gu, // whitespace, punctuation, symbols (incl. emoji)
];

// Removes everything that is not "typed words" and returns what is left.
function meaningfulText(content) {
  let t = String(content || '');
  for (const re of STRIP_PATTERNS) t = t.replace(re, ' ');
  return t.replace(/\s+/g, '');
}

// True when the message should count as XP. `prefix` is the command prefix
// ('.' by default); a leading backtick is the alternate command prefix too.
function isXpWorthy(content, { prefix = '.', minChars = 3 } = {}) {
  const raw = String(content || '').trim();
  if (!raw) return false;
  if (prefix && (raw.startsWith(prefix) || raw.startsWith(`\`${prefix}`) || raw.startsWith('`'))) return false;
  return meaningfulText(raw).length >= minChars;
}

// The daily counters roll over at midnight in the server's own timezone, not
// UTC: the owner is in Cairo, and a UTC rollover resets them at 2am (winter) or
// 3am (summer) his time.
const ROLLOVER_TIMEZONE = 'Africa/Cairo';
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: ROLLOVER_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const WALL_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: ROLLOVER_TIMEZONE,
  hour12: false,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function at0(now) {
  return now instanceof Date ? now : new Date(now === undefined ? Date.now() : now);
}

// Calendar day ('YYYY-MM-DD') in the rollover timezone.
function dayKey(now) {
  const at = at0(now);
  const text = DAY_FORMAT.format(at);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return at.toISOString().slice(0, 10);
}

// The key the counters used before the boundary moved. Kept so a record written
// on the old boundary can be recognised during the changeover.
function utcDayKey(now) {
  return at0(now).toISOString().slice(0, 10);
}

// Milliseconds the zone is ahead of UTC at that instant.
function zoneOffsetMs(at) {
  const parts = {};
  for (const part of WALL_FORMAT.formatToParts(at)) parts[part.type] = part.value;
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

// The instant the rollover day containing `now` started.
function dayStart(now) {
  const at = at0(now);
  const [y, m, d] = dayKey(at).split('-').map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  return utcMidnight - zoneOffsetMs(new Date(utcMidnight));
}

module.exports = { isXpWorthy, meaningfulText, dayKey, utcDayKey, dayStart, ROLLOVER_TIMEZONE };
