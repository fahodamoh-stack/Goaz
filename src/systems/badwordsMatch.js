'use strict';

// Pure text matching for the bad-word filter (no Discord, no storage).

// Cyrillic / Greek letters that look like Latin ones. Only applied to words that
// already mix in Latin letters, so real Russian or Greek text is left alone.
const LOOKALIKES = {
  а: 'a',
  е: 'e',
  о: 'o',
  р: 'p',
  с: 'c',
  х: 'x',
  у: 'y',
  і: 'i',
  ѕ: 's',
  ο: 'o',
  α: 'a',
  ε: 'e',
};
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const LEET_CHARS = '013457@$';

const ARABIC_RE = /[\u0600-\u06FF]/;
const LATIN_RE = /^[a-z]+$/;
const WORD_RE = /[\p{L}\p{N}]+/gu;

// Normalization is deliberately conservative about Arabic orthography:
// - harakat, hamza marks, tatweel and invisible characters are removed;
// - fullwidth / presentation forms are folded by NFKD;
// - Persian kaf/yeh and ta-marbuta variants are folded to their Arabic forms;
// - Arabic alef maksura (ى) is NOT folded into yeh (ي): "كسى" (covered, verb)
//   must not match "كسي" (insult), and "على" must not match "علي".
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
      .replace(/[ةہھەۀ]/g, 'ه')
      .replace(/[کڪ]/g, 'ك')
      .replace(/ی/g, 'ي')
  );
}

// Arabic proclitics allowed in front of a stored word (token side only).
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

// Arabic plural / dual / possessive suffixes. They are only stripped when a
// stem of 3+ letters remains. Single-letter suffixes on the token side need a
// 4-letter stem so names like "نيكي" (Nicky) do not collapse into "نيك".
const ARABIC_SUFFIXES = [
  'اتين',
  'هما',
  'كما',
  'كم',
  'كن',
  'نا',
  'ها',
  'هم',
  'هن',
  'ات',
  'ون',
  'ين',
  'ان',
  'كو',
  'كي',
  'ك',
  'ي',
  'م',
];

// English inflections (bitches -> bitch, fucking -> fuck). A 3-letter stem
// guard keeps "class"/"assassin" from collapsing into "ass".
// Agentive/comparative suffixes (er/ers/est) are intentionally omitted: they
// create false positives like "cocker"->"cock" and "heller"->"hell".
const LATIN_SUFFIXES = ['ing', 'ed', 'es', 's'];

// Curated Arabizi spellings. Only the explicitly listed Latin/digit spellings
// are matched, and only while the corresponding Arabic word is still stored;
// we never transliterate arbitrary Latin text into Arabic. Ambiguous spellings
// (for example "nik"/"nick" for نيك) are intentionally omitted.
const ARABIZI_WORDS = {
  كسمك: ['kosomak', 'kossomak', 'kessomak', 'kosmak', 'ksmak', 'kosmk', 'kesmk', 'ksmk'],
  كسم: ['kosom', 'kossom', 'kessom', 'ksm', 'kesm', 'kosm'],
  خول: ['khawal', '5awal', 'khwal', '5wal', 'khawl', 'khwl'],
  خوال: ['khawalat', '5awalat', 'khawlat'],
  شرموطة: ['sharmota', 'sharmouta', 'sharmoota', 'charmota', 'sharmoteh'],
  شرموط: ['sharmot', 'sharmout', 'sharmoot'],
  متناكة: ['metnaka', 'matnaka', 'mitnaka', 'metnakeh'],
  متناك: ['metnak', 'matnak', 'mitnak'],
  قحبة: ['qahba', '2ahba', 'ahba', 'kahba', '2ahbeh', 'qahbah'],
  زبي: ['zaby', 'zeby', 'zabi', 'zebi'],
  زب: ['zab', 'zeb'],
  طيز: ['teez', 'tiz', '6eez', '6iz', 'tez', 'tee2'],
  لبوة: ['labwa', 'labwah', 'labua'],
  نيك: ['neek', 'nek'],
  دينك: ['denak', 'dinak', 'deenak', 'denk'],
  أمك: ['omak', 'omk', 'ommak', 'umak'],
  أبوك: ['abook', 'abuk', 'abouk'],
  يلعن: ['yala3n', 'yal3an', 'yalaan', 'yela3n', 'yl3n'],
};

const ARABIZI_PHRASES = {
  'كس امك': ['kos omak', 'koss omak', 'kos omk', 'kossomak', 'kossomk'],
  'كسم امك': ['kosom omak', 'kossom omak', 'kosom omk'],
  'كسم ابوك': ['kosom abook', 'kossom abuk', 'kosom abouk'],
  'يلعن دينك': ['yala3n denak', 'yal3an dinak', 'yalaan denak', 'yala3n dinak'],
  'ابن المتناكة': ['ibn el metnaka', 'ebn el metnaka', 'ibn el metnak'],
  'يا خول': ['ya khawal', 'ya 5awal'],
};

// Explicit Arabic broken-plural/variant forms for common insults whose plural
// is not a simple suffix (so the suffix stripper cannot derive it safely).
// Only applied when the base word is already in the stored bad-word list.
const ARABIC_ALIASES = {
  شرموط: ['شراميط'],
  شرموطة: ['شراميطة', 'شراميط'],
  خول: ['خوال', 'خولات'],
  قحبة: ['قحاب'],
  متناك: ['منايك'],
  متناكة: ['منيك', 'منيوك'],
};

// Raw stream keeps Arabizi digits (5awal, 3ala) intact and skips leet/lookalike
// conversion, so alias spellings are matched as typed while the normal stream
// handles English leet and mixed-script words.
function deobfuscate(chunk) {
  if (!/[a-z]/.test(chunk)) return chunk;
  const out = chunk.replace(/\P{ASCII}/gu, (c) => LOOKALIKES[c] || c);
  const letters = (out.match(/[a-z]/g) || []).length;
  const leet = (out.match(new RegExp(`[${LEET_CHARS}]`, 'g')) || []).length;
  // Single-letter chunks such as "a$$" are converted only when the combined
  // token has 3+ characters; "$5" and "100%" have no Latin letter and stay.
  if (letters < 2 && letters + leet < 3) return out;
  // Convert leet runs that touch a Latin letter (possibly through other leet
  // characters): "$hit" -> "shit", "a$$" -> "ass", "b1tch" -> "bitch".
  return out.replace(/[013457@$]+/g, (run, offset, whole) => {
    const before = whole[offset - 1] || '';
    const after = whole[offset + run.length] || '';
    if (!/[a-z]/.test(before) && !/[a-z]/.test(after)) return run;
    return run.replace(/[013457@$]/g, (c) => LEET[c]);
  });
}

function cleanInput(text) {
  return String(text || '')
    .replace(/<a?:\w+:\d+>|<(?:@[!&]?|#)\d+>/g, ' ') // emoji names and mentions
    .replace(/https?:\/\/[^\s/]+\.[^\s]+/gi, ' ') // links
    .replace(/[*~`|]/g, ''); // markdown inside a word: f**u**ck
}

function tokenize(text) {
  const clean = normalizeText(cleanInput(text));
  return clean.split(/\s+/).flatMap((chunk) => deobfuscate(chunk).match(WORD_RE) || []);
}

function tokenizeRaw(text) {
  const clean = normalizeText(cleanInput(text));
  return clean.split(/\s+/).flatMap((chunk) => chunk.match(WORD_RE) || []);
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

// True when `token` is `word` with letters stretched ("fuuuck", "fuuck",
// "كسمممك", "كسممك"). A single letter may double in words of 4+ letters (or
// any Arabic word); short English words like "ass" need 3+ (so "aass" and
// especially "as" never turn into "ass").
function isStretched(token, word) {
  if (token.length <= word.length || token[0] !== word[0]) return false;
  const a = runs(token);
  const b = runs(word);
  if (a.length !== b.length) return false;
  const arabic = ARABIC_RE.test(word);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i][0] !== b[i][0]) return false;
    const tokenRun = a[i].length;
    const wordRun = b[i].length;
    if (tokenRun === wordRun) continue;
    if (tokenRun < wordRun) return false;
    if (wordRun >= 2) continue;
    if (tokenRun >= 3) continue;
    // tokenRun === 2, wordRun === 1
    if (arabic || word.length >= 4) continue;
    return false;
  }
  return true;
}

const sameWord = (token, word) => token === word || isStretched(token, word);

function arabicFinalEquivalent(a, b) {
  if (a.length !== b.length || a.length < 2) return false;
  const head = a.slice(0, -1);
  if (head !== b.slice(0, -1)) return false;
  const ea = a.slice(-1);
  const eb = b.slice(-1);
  const pair = (ea === 'ي' && eb === 'ى') || (ea === 'ى' && eb === 'ي');
  if (!pair) return false;
  // Real ambiguity: "كسي" (insult) vs "كسى" (covered). Keep distinct.
  if (head === 'كس') return false;
  return true;
}

function sameArabicWord(token, word) {
  return sameWord(token, word) || arabicFinalEquivalent(token, word);
}

function storedArabicForms(word) {
  // Stored words are matched as written (after normalization). Suffix stripping
  // is applied on message tokens, not on stored words, otherwise a stored word
  // like "دينك" would collapse to "دين" and match unrelated text.
  return new Set([word]);
}

function latinForms(word) {
  const out = new Set([word]);
  if (word.length < 4 || !LATIN_RE.test(word)) return out;
  for (const suffix of LATIN_SUFFIXES) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);
    if (stem.length >= 3 && LATIN_RE.test(stem)) out.add(stem);
  }
  return out;
}

// Stored Arabic word forms are computed once in compilePattern; token forms
// include allowed proclitic prefixes and suffixes and are cached per token.
function tokenForms(token) {
  if (token._forms) return token._forms;
  const forms = new Set();
  if (token.arabic) {
    const add = (piece) => {
      const queue = [[piece, 0]];
      const local = new Set([piece]);
      forms.add(piece);
      while (queue.length) {
        const [cur, depth] = queue.shift();
        if (depth >= 2) continue;
        for (const suffix of ARABIC_SUFFIXES) {
          if (!cur.endsWith(suffix)) continue;
          const stem = cur.slice(0, -suffix.length);
          // Single-char possessive "م" is only safe after ك/ه (e.g. كسمكم -> كسمك).
          if (suffix === 'م' && !/[كه]$/.test(stem)) continue;
          const minStem = suffix.length === 1 ? 4 : 3;
          if (stem.length < minStem || local.has(stem)) continue;
          local.add(stem);
          forms.add(stem);
          queue.push([stem, depth + 1]);
        }
      }
    };
    add(token.text);
    for (let i = 1; i <= 3 && i < token.text.length; i += 1) {
      if (ARABIC_PREFIXES.has(token.text.slice(0, i))) add(token.text.slice(i));
    }
  } else if (token.latin) {
    for (const f of latinForms(token.text)) forms.add(f);
  }
  token._forms = forms;
  return forms;
}

function compilePattern(parts) {
  return {
    parts: parts.map((text) => ({
      text,
      kind: ARABIC_RE.test(text) ? 'arabic' : LATIN_RE.test(text) ? 'latin' : 'literal',
      forms: ARABIC_RE.test(text) ? storedArabicForms(text) : LATIN_RE.test(text) ? latinForms(text) : new Set([text]),
    })),
  };
}

function tokenMatchesPart(token, part) {
  if (sameWord(token.text, part.text)) return true;
  if (part.kind === 'arabic') {
    if (!token.arabic) return false;
    for (const form of tokenForms(token)) {
      for (const stored of part.forms) if (sameArabicWord(form, stored)) return true;
    }
    return false;
  }
  if (part.kind === 'latin') {
    // Allow pure Latin tokens, and mixed tokens where an Arabic proclitic was
    // attached to a Latin bad word (e.g. "الbadword").
    if (!token.latin && !token.arabic) return false;
    for (const form of tokenForms(token)) {
      if (!LATIN_RE.test(form)) continue;
      for (const stored of part.forms) if (sameWord(form, stored)) return true;
    }
    return false;
  }
  // Aliases containing Arabizi digits (5awal, 2ahba) only match exactly or stretched.
  return false;
}

function tokenMatchesWord(token, word) {
  const single = compilePattern([word]).parts[0];
  return tokenMatchesPart(token, single);
}

function compileTokens(tokens) {
  return tokens.map((text) => ({
    text,
    arabic: ARABIC_RE.test(text),
    latin: LATIN_RE.test(text),
  }));
}

function tokenizeAlias(alias) {
  return normalizeText(alias)
    .split(/\s+/)
    .flatMap((chunk) => chunk.match(WORD_RE) || []);
}

function isSafeArabiziAlias(parts) {
  if (!parts.length) return false;
  // Drop very short pure-Latin aliases (zeb/tez/nek/tiz/omk...) because they
  // collide with names and ordinary words. Keep digit-based Arabizi (5awal,
  // 2ahba, 6eez) and longer phrases/words.
  return parts.every((p) => {
    if (!LATIN_RE.test(p)) return /[0-9]/.test(p) ? p.length >= 4 : p.length >= 2;
    if (/[0-9]/.test(p)) return p.length >= 4;
    return p.length >= 4;
  });
}

const normalizeKey = (text) => normalizeText(text).trim().split(/\s+/).filter(Boolean).join(' ');

const ARABIZI_WORD_MAP = new Map(
  Object.entries(ARABIZI_WORDS).map(([word, aliases]) => [
    normalizeText(word),
    aliases.map(tokenizeAlias).filter(isSafeArabiziAlias),
  ]),
);
const ARABIZI_PHRASE_MAP = new Map(
  Object.entries(ARABIZI_PHRASES).map(([phrase, aliases]) => [
    normalizeKey(phrase),
    aliases.map(tokenizeAlias).filter(isSafeArabiziAlias),
  ]),
);
const ARABIC_ALIAS_WORD_MAP = new Map(
  Object.entries(ARABIC_ALIASES).map(([word, aliases]) => [normalizeText(word), aliases.map((a) => tokenize(a))]),
);

function uniquePatterns(partsList) {
  const seen = new Set();
  const out = [];
  for (const parts of partsList) {
    if (!parts || !parts.length) continue;
    const key = parts.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parts);
  }
  return out;
}

/**
 * Compiles one stored bad word / phrase for matching.
 * @param {string} word stored word or phrase
 */
function compileEntry(word) {
  const norm = normalizeText(word);
  const parts = tokenize(word);
  const aliasParts = [];
  if (parts.length) {
    if (parts.length === 1) {
      const single = ARABIZI_WORD_MAP.get(parts[0]);
      if (single) aliasParts.push(...single);
      const arabic = ARABIC_ALIAS_WORD_MAP.get(parts[0]);
      if (arabic) aliasParts.push(...arabic);
    }
    const phrase = ARABIZI_PHRASE_MAP.get(parts.join(' '));
    if (phrase) aliasParts.push(...phrase);
  }
  const aliases = uniquePatterns(aliasParts);
  return {
    norm,
    parts,
    word,
    aliases,
    patterns: [compilePattern(parts), ...aliases.map(compilePattern)],
  };
}

// Words that address someone. Used only for the configured context words.
const CUES = new Set([
  'يا',
  'انت',
  'انتي',
  'انتى',
  'انتو',
  'انتم',
  'انتوا',
  'ابن',
  'بنت',
  'you',
  'u',
  'ur',
  'youre',
  'ya',
]);

function isTargeted(tokens, start, content) {
  if (tokens.length === 1) return true;
  if (/<@!?\d+>/.test(content)) return true;
  if (tokens[start].text.startsWith('يا') && tokens[start].text.length > 2) return true;
  return tokens.slice(Math.max(0, start - 3), start).some((t) => CUES.has(t.text));
}

function findSpans(tokens, parts, match) {
  const spans = [];
  for (let start = 0; start + parts.length <= tokens.length; start += 1) {
    if (parts.every((p, i) => match(tokens[start + i], p))) spans.push([start, start + parts.length]);
  }
  return spans;
}

// Variant token streams: normal (deobfuscated) and raw (Arabizi digits kept),
// each also with spelled-out single letters joined.
function buildStreams(content) {
  const streams = [];
  const seen = new Set();
  const push = (tokens) => {
    const key = tokens.join(' ');
    if (seen.has(key)) return;
    seen.add(key);
    streams.push(compileTokens(tokens));
  };
  for (const base of [tokenize(content), tokenizeRaw(content)]) {
    push(base);
    push(joinSpelledOut(base));
  }
  return streams;
}

/**
 * @param {string} content message text
 * @param {{word: string, parts: string[], patterns?: object[]}[]} entries compiled bad words
 * @param {{allow?: string[][], contextual?: Set<string>}} [options]
 * @returns {string|null} the stored word that matched
 */
function matchContent(content, entries, { allow = [], contextual = new Set() } = {}) {
  const streams = buildStreams(content);
  for (const stream of streams) {
    const tokens = stream;
    // An allowed word or phrase protects only the tokens it covers itself.
    const covered = new Set();
    for (const parts of allow) {
      for (const [from, to] of findSpans(tokens, parts, (t, p) => t.text === p)) {
        for (let i = from; i < to; i += 1) covered.add(i);
      }
    }
    for (const entry of entries) {
      const patterns = entry.patterns || [compilePattern(entry.parts)];
      for (const pattern of patterns) {
        for (const [from, to] of findSpans(tokens, pattern.parts, tokenMatchesPart)) {
          let allowed = true;
          for (let i = from; i < to; i += 1) {
            if (!covered.has(i)) allowed = false;
          }
          if (allowed) continue;
          if (contextual.has(entry.parts.join(' ')) && !isTargeted(tokens, from, content)) continue;
          return entry.word;
        }
      }
    }
  }
  return null;
}

module.exports = {
  normalizeText,
  tokenize,
  tokenizeRaw,
  compileEntry,
  compilePattern,
  tokenMatchesWord,
  matchContent,
};
