'use strict';

// Pure text matching for the bad-word filter (no Discord, no storage).

// Cyrillic / Greek letters that look like Latin ones. Only applied to words that
// already mix in Latin letters, so real Russian or Greek text is left alone.
const LOOKALIKES = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ѕ: 's', ο: 'o', α: 'a', ε: 'e' };
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };

function normalizeText(text) {
  return (
    String(text || '')
      // NFKD folds fullwidth and Arabic presentation forms and splits off marks.
      .normalize('NFKD')
      // Harakat, hamza above/below, accents; then tatweel and invisible characters.
      .replace(/[\p{Mn}\p{Cf}\u0640]/gu, '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/ٱ/g, 'ا')
      .replace(/[ىی]/g, 'ي')
      .replace(/[ةہھە]/g, 'ه')
      .replace(/ک/g, 'ك')
  );
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

// Arabic proclitics allowed in front of a stored word. No suffixes: a longer
// ending makes it a different word.
const ARABIC_PREFIXES = new Set([
  'و',
  'ف',
  'ب',
  'ك',
  'ل',
  'ال',
  'وال',
  'فال',
  'بال',
  'كال',
  'لل',
  'ولل',
  'ول',
  'فل',
  'بل',
  'كل',
  'يا',
]);

function deobfuscate(chunk) {
  if (!/[a-z]/.test(chunk)) return chunk;
  const out = chunk.replace(/\P{ASCII}/gu, (c) => LOOKALIKES[c] || c);
  // Digits/symbols stand for letters only inside a word ("b1tch", "$hit"),
  // never in prices or plain numbers.
  if ((out.match(/[a-z]/g) || []).length < 2) return out;
  return out.replace(/[013457@$](?=[a-z013457@$])|(?<=[a-z])[013457@$]/g, (c) => LEET[c]);
}

function tokenize(text) {
  const clean = normalizeText(
    String(text || '')
      .replace(/<a?:\w+:\d+>|<(?:@[!&]?|#)\d+>/g, ' ') // emoji names and mentions
      .replace(/https?:\/\/[^\s/]+\.[^\s]+/gi, ' ') // links
      .replace(/[*~`|]/g, ''), // markdown inside a word: f**u**ck
  );
  return clean.split(/\s+/).flatMap((chunk) => deobfuscate(chunk).match(WORD_RE) || []);
}

// Joins "f u c k" / "f.u.c.k" (3+ single letters) into one extra candidate.
function joinSpelledOut(tokens) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 3) out.push(run.join(''));
    else out.push(...run);
    run = [];
  };
  for (const t of tokens) {
    if ([...t].length === 1 && /\p{L}/u.test(t)) run.push(t);
    else {
      flush();
      out.push(t);
    }
  }
  flush();
  return out;
}

const runs = (s) => s.match(/(.)\1*/gu) || [];

// True when `token` is `word` with letters stretched to 3+ ("fuuuck", "كسمممك").
// Single or double letters must match exactly, so "as" never becomes "ass".
function isStretched(token, word) {
  if (token.length <= word.length || token[0] !== word[0]) return false; // cheap early exit
  const a = runs(token);
  const b = runs(word);
  return (
    a.length === b.length &&
    a.every((r, i) => r[0] === b[i][0] && (r.length === b[i].length || (r.length >= 3 && r.length > b[i].length)))
  );
}

const sameWord = (token, word) => token === word || isStretched(token, word);

function tokenMatchesWord(token, word) {
  if (!token || !word) return false;
  if (sameWord(token, word)) return true;
  for (let i = 1; i <= 3 && i < token.length; i += 1) {
    if (ARABIC_PREFIXES.has(token.slice(0, i)) && sameWord(token.slice(i), word)) return true;
  }
  return false;
}

// Words that address someone. Used only for the configured context words.
const CUES = new Set(['يا', 'انت', 'انتي', 'انتو', 'ابن', 'بنت', 'you', 'u', 'ur', 'youre']);

function isTargeted(tokens, start, content) {
  if (tokens.length === 1) return true;
  if (/<@!?\d+>/.test(content)) return true;
  if (tokens[start].startsWith('يا') && tokens[start].length > 2) return true;
  return tokens.slice(Math.max(0, start - 3), start).some((t) => CUES.has(t));
}

function findSpans(tokens, parts, match) {
  const spans = [];
  for (let start = 0; start + parts.length <= tokens.length; start += 1) {
    if (parts.every((p, i) => match(tokens[start + i], p))) spans.push([start, start + parts.length]);
  }
  return spans;
}

/**
 * @param {string} content message text
 * @param {{word: string, parts: string[]}[]} entries tokenized bad words
 * @param {{allow?: string[][], contextual?: Set<string>}} [options]
 * @returns {string|null} the stored word that matched
 */
function matchContent(content, entries, { allow = [], contextual = new Set() } = {}) {
  const plain = tokenize(content);
  const joined = joinSpelledOut(plain);
  const variants = joined.join(' ') === plain.join(' ') ? [plain] : [plain, joined];
  for (const tokens of variants) {
    // An allowed word or phrase protects only the tokens it covers itself.
    const covered = new Set();
    for (const parts of allow) {
      for (const [from, to] of findSpans(tokens, parts, (t, p) => t === p)) {
        for (let i = from; i < to; i += 1) covered.add(i);
      }
    }
    for (const entry of entries) {
      for (const [from, to] of findSpans(tokens, entry.parts, tokenMatchesWord)) {
        let allowed = true;
        for (let i = from; i < to; i += 1) if (!covered.has(i)) allowed = false;
        if (allowed) continue;
        if (contextual.has(entry.parts.join(' ')) && !isTargeted(tokens, from, content)) continue;
        return entry.word;
      }
    }
  }
  return null;
}

module.exports = { normalizeText, tokenize, matchContent };
