'use strict';

// Arabic-first text helpers for the ! games. Typing in a Discord chat is noisy:
// hamza forms, taa marbuta, diacritics, Arabic-Indic digits and stray spaces all
// have to collapse before an answer can be compared.
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalize(value) {
  let s = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  s = s
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '') // diacritics / Quranic marks
    .replace(/\u0640/g, '') // tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // "الرياض" and "رياض" are the same answer; dropping one leading "ال" on both
  // sides keeps the comparison symmetric.
  if (s.startsWith('ال') && s.length > 3) s = s.slice(2);
  return s;
}

function squash(value) {
  return normalize(value).replace(/\s+/g, '');
}

// Numbers may arrive as digits or as Arabic-Indic digits. The sign is kept:
// "-5" must never compare equal to "5".
function toNumber(value) {
  const s = String(value == null ? '' : value)
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

function answerMatches(input, expected, options = {}) {
  const raw = String(input == null ? '' : input);
  if (!raw.trim()) return false;
  const candidates = Array.isArray(expected) ? expected : [expected];
  const kind = options.kind || 'text';
  for (const candidate of candidates) {
    if (candidate == null) continue;
    if (kind === 'number') {
      const a = toNumber(raw);
      const b = toNumber(candidate);
      if (a !== null && b !== null && a === b) return true;
      continue;
    }
    const a = normalize(raw);
    const b = normalize(candidate);
    if (!a || !b) continue;
    if (a === b) return true;
    if (squash(raw) === squash(candidate)) return true;
  }
  return false;
}

// Command names keep their "ال" so "!الالعاب" (games help) cannot be mistaken
// for the bot's own "العاب" command.
function normalizeCommand(value) {
  let s = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  s = s
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/\u0640/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[\u0660-\u0669]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
  return s;
}

// A message that is a command, not an answer to a running race game.
function looksLikeCommand(content) {
  const text = String(content || '').trim();
  return text.startsWith('!') || text.startsWith('.') || text.startsWith('/');
}

module.exports = { normalize, normalizeCommand, squash, toNumber, answerMatches, looksLikeCommand };
