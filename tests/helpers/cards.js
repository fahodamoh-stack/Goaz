'use strict';

// Shared walkers for the card tests: every string a member can read, every
// custom id a message carries, and the mixed-language check.

const ARABIC = /[\u0600-\u06FF]/;
const LATIN_RUN = /[A-Za-z][A-Za-z0-9_'-]*/g;
const VISIBLE_KEYS = new Set(['content', 'label', 'placeholder', 'description', 'title', 'name']);

function jsonOf(payload) {
  return typeof payload?.toJSON === 'function' ? payload.toJSON() : payload;
}

// Every human-readable string inside a payload or component tree.
function textsOf(payload) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') {
        if (VISIBLE_KEYS.has(key)) out.push(value);
      } else if (Array.isArray(value)) {
        for (const item of value) walk(item);
      } else if (value && typeof value === 'object') {
        walk(value);
      }
    }
  };
  walk(jsonOf(payload));
  return out;
}

// Every custom id inside a payload or component tree.
function customIdsOf(payload) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'custom_id' && typeof value === 'string') out.push(value);
      else if (Array.isArray(value)) for (const item of value) walk(item);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(jsonOf(payload));
  return out;
}

function duplicates(list) {
  const seen = new Set();
  const dupes = new Set();
  for (const item of list) {
    if (seen.has(item)) dupes.add(item);
    seen.add(item);
  }
  return [...dupes];
}

// Latin words sitting inside an Arabic line. Mentions, channel links, inline
// code (command names) and the allow list are not part of the sentence, so they
// never count; a word with Arabic on both sides does.
function mixedLatin(text, allow = []) {
  const allowed = new Set(allow.map((w) => String(w).toLowerCase()));
  const cleaned = String(text || '')
    .replace(/\\[nrt]/g, ' ')
    .replace(/<[^>\n]*>/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b[\w-]+\.(?:com|gg|net|io|dev|app|org)(?:\/\S*)?/gi, ' ');
  if (!ARABIC.test(cleaned)) return [];
  const found = [];
  for (const match of cleaned.matchAll(LATIN_RUN)) {
    const word = match[0];
    if (allowed.has(word.toLowerCase())) continue;
    const before = cleaned.slice(0, match.index);
    const after = cleaned.slice(match.index + word.length);
    if (ARABIC.test(before) && ARABIC.test(after)) found.push(word);
  }
  return found;
}



// A log card is a Components V2 row layout now (a title, then one row per
// fact); an older surface still sends an embed. This reads either into
// { title, fields: [{ value }] } so a logging assertion stays about content.
function logCardData(payload) {
  if (!payload) return { title: '', fields: [{ value: '' }] };
  if (payload.embeds) return payload.embeds[0].data;
  const json = payload.components[0].toJSON();
  const texts = [];
  const pills = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.content === 'string') texts.push(node.content);
    if (typeof node.label === 'string') {
      texts.push(node.label);
      if (node.style === 2) pills.push(node.label);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value);
  };
  walk(json);
  // The card has no heading any more: the event is the first row, so its value
  // pill is the title.
  const heading = texts.find((text) => text.startsWith('## ')) || '';
  const title = (heading ? heading.replace(/^## /, '') : pills[0] || '')
    .replace(/<a?:\w+:\d+>\s*/g, '')
    .trim();
  return { title, fields: [{ value: texts.join('\n') }] };
}

module.exports = { textsOf, customIdsOf, duplicates, mixedLatin, jsonOf, logCardData };
