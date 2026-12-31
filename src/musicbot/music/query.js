'use strict';

// Song search has to forgive what people actually type. The owner types an
// artist name on its own, half a title, or pastes "official video" along with
// it, and the song still has to come up. This module cleans the query before it
// goes to the provider and re-ranks what comes back, so the real song lands on
// top instead of a remix, a cover, a live take or a thirty-second clip.
//
// Ranking never invents a match: a token the results do not carry simply scores
// nothing, and the provider's own order stays the tiebreaker. That keeps a
// transliterated or cross-script query exactly as good as the provider made it.

// Words people add around a song name that are not part of it.
const NOISE = [
  /\bofficial\s+(?:music\s+)?video\b/g,
  /\bofficial\s+audio\b/g,
  /\bofficial\s+lyric\s+video\b/g,
  /\bofficial\b/g,
  /\blyric\s+video\b/g,
  /\blyrics?\b/g,
  /\bmusic\s+video\b/g,
  /\bfull\s+(?:song|track|album)\b/g,
  /\b(?:hd|hq|4k|8k)\b/g,
  /\bm\/?v\b/g,
  /\baudio\b/g,
  /كلمات/g,
  /فيديو\s*كليب/g,
  /الرسمية|الرسمى|رسمية|رسمى/g,
  /أوديو|اوديو/g,
  /أغنية|اغنية/g,
];

// A version of the song the owner did not ask for.
const VARIANTS = {
  remix: /\bremix\b|\bmix\b|ريمكس|ریمکس/,
  cover: /\bcover\b|\bcovered\b|كوفر|كفر/,
  karaoke: /\bkaraoke\b|كاراوكي|كاراوكى/,
  instrumental: /\binstrumental\b|\bbeat\b|موسيقى/,
  sped: /\bsped\s*up\b|\bspeed\s*up\b|مسرع/,
  slowed: /\bslowed\b|\breverb\b|\b8d\b|\bnightcore\b|مبطء/,
  live: /\blive\b|\bconcert\b|لايف|حفلة/,
};

const SONG_SECONDS = 60;
const CLIP_SECONDS = 20;

/** Lowercase, drop the noise words, and reduce the rest to plain words. */
function cleanQuery(raw) {
  let text = String(raw || '')
    .toLowerCase()
    .replace(/[’'`´]/g, ' ');
  for (const pattern of NOISE) text = text.replace(pattern, ' ');
  return text
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The words a result has to carry to be the song the owner meant. */
function queryTokens(raw) {
  return cleanQuery(raw)
    .split(' ')
    .filter((token) => token.length > 1 || /^\d+$/.test(token));
}

/**
 * The search terms to try, in order: the cleaned query first, then the query as
 * typed when cleaning changed it. A query that is nothing but noise words keeps
 * its original form rather than becoming empty.
 */
function searchTerms(raw) {
  const trimmed = String(raw || '').trim();
  const cleaned = cleanQuery(trimmed);
  if (!cleaned) return trimmed ? [trimmed] : [];
  if (cleaned === trimmed.toLowerCase()) return [trimmed];
  return [cleaned, trimmed];
}

/** Which versions of the song the query itself asks for. */
function wantedVariants(raw) {
  const text = String(raw || '').toLowerCase();
  const wanted = {};
  for (const [name, pattern] of Object.entries(VARIANTS)) wanted[name] = pattern.test(text);
  return wanted;
}

function durationSeconds(track) {
  if (Number.isFinite(track?.durationMs)) return track.durationMs / 1000;
  const seconds = Number(track?.duration);
  return Number.isFinite(seconds) ? seconds : 0;
}

function variantOf(track) {
  const text = `${track?.title || ''} ${track?.artist || ''}`.toLowerCase();
  for (const [name, pattern] of Object.entries(VARIANTS)) {
    if (pattern.test(text)) return name;
  }
  return null;
}

/**
 * How well one result answers the query. Title matches count most, then the
 * artist line (which is what carries an artist-only query), then the shape of
 * the track: a song is long, a clip is short, and a version nobody asked for is
 * pushed down.
 */
function scoreTrack(track, { tokens, wanted }) {
  const title = String(track?.title || '').toLowerCase();
  const artist = String(track?.artist || '').toLowerCase();
  let score = 0;
  let hits = 0;
  for (const token of tokens) {
    if (title.includes(token)) {
      score += 3;
      hits += 1;
    } else if (artist.includes(token)) {
      score += 2;
      hits += 1;
    } else {
      score -= 1;
    }
  }
  if (tokens.length && hits === tokens.length) score += 4;

  const seconds = durationSeconds(track);
  if (seconds >= SONG_SECONDS) score += 2;
  else if (seconds >= CLIP_SECONDS + 10) score += 1;
  else if (seconds > 0 && seconds < CLIP_SECONDS) score -= 5;
  else if (seconds === 0) score -= 1;

  const variant = variantOf(track);
  if (variant && !wanted[variant]) score -= 6;
  if (track?.isLive && !wanted.live) score -= 4;
  if (/\/shorts\//i.test(String(track?.url || '')) && !wanted.shorts) score -= 5;
  return score;
}

/**
 * Rank the provider's results for the query. Provider order stays the
 * tiebreaker, so a query the results do not share words with is left exactly
 * as the provider ranked it.
 */
function rankTracks(tracks, raw) {
  const list = Array.isArray(tracks) ? tracks.slice() : [];
  if (list.length < 2) return list;
  const tokens = queryTokens(raw);
  if (!tokens.length) return list;
  const wanted = wantedVariants(raw);
  const scored = list.map((track, index) => ({ track, index, score: scoreTrack(track, { tokens, wanted }) }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  // A clip only survives when nothing longer answered the query at all.
  const songs = scored.filter((entry) => durationSeconds(entry.track) >= CLIP_SECONDS);
  const kept = songs.length ? songs : scored;
  return kept.map((entry) => entry.track);
}

module.exports = {
  cleanQuery,
  queryTokens,
  searchTerms,
  wantedVariants,
  variantOf,
  scoreTrack,
  rankTracks,
};
