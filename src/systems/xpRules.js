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

// UTC calendar day ('YYYY-MM-DD') used for the daily message cap.
function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

module.exports = { isXpWorthy, meaningfulText, dayKey };
