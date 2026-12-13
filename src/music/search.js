'use strict';

// Search/track helpers for Glory Music.
//
// Sources: YouTube + YouTube Music search through the Lavalink YouTube
// plugin, SoundCloud through the built-in source. Spotify and Apple Music
// links cannot play directly (no audio source for them), so they are
// resolved to "Title Artist" text here and then searched on YouTube for a
// playable copy — exactly what the spec asks the resolver to do.

function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const total = Math.floor(n / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function progressBar(positionMs, durationMs, width = 14) {
  const dur = Number(durationMs);
  if (!Number.isFinite(dur) || dur <= 0) return '░'.repeat(width);
  const ratio = Math.min(1, Math.max(0, Number(positionMs || 0) / dur));
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function isUrl(text) {
  return /^https?:\/\//i.test(String(text || '').trim());
}

function detectKind(text) {
  const s = String(text || '').trim();
  if (!isUrl(s)) return 'text';
  if (s.includes('open.spotify.com')) return 'spotify';
  if (s.includes('music.apple.com') || s.includes('itunes.apple.com')) return 'apple';
  if (/(youtube\.com|youtu\.be|youtube-nocookie\.com)/i.test(s)) return 'youtube';
  if (s.includes('soundcloud.com')) return 'soundcloud';
  return 'url';
}

function sourceEmojiKey(sourceName) {
  const s = String(sourceName || '').toLowerCase();
  if (s.includes('youtube') && s.includes('music')) return 'srcYouTubeMusic';
  if (s.includes('youtube')) return 'srcYouTube';
  if (s.includes('soundcloud')) return 'srcSoundCloud';
  if (s.includes('spotify')) return 'srcSpotify';
  if (s.includes('apple')) return 'srcAppleMusic';
  if (s.includes('deezer')) return 'srcDeezer';
  if (s.includes('vimeo')) return 'srcVimeo';
  return null;
}

function sourceLabel(sourceName) {
  const s = String(sourceName || '').toLowerCase();
  if (s.includes('youtube') && s.includes('music')) return 'YouTube Music';
  if (s.includes('youtube')) return 'YouTube';
  if (s.includes('soundcloud')) return 'SoundCloud';
  if (s.includes('spotify')) return 'Spotify';
  if (s.includes('apple')) return 'Apple Music';
  if (s.includes('deezer')) return 'Deezer';
  if (s.includes('vimeo')) return 'Vimeo';
  if (s.includes('bandcamp')) return 'Bandcamp';
  if (s.includes('twitch')) return 'Twitch';
  if (!s || s === 'unknown') return 'Unknown';
  return s;
}

// Normalizes a Lavalink Track (or an already-lite record) into the flat
// record the queues/panels/DB all share. Returns null for junk.
function normalizeTrack(raw, requester = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const req = requester || {};
  const info = raw.info && typeof raw.info === 'object' ? raw.info : raw;
  const title = info.title || raw.title;
  if (!title) return null;
  return {
    title: String(title),
    author: String(info.author || raw.author || 'Unknown'),
    uri: info.uri || raw.uri || null,
    artworkUrl: info.artworkUrl || raw.artworkUrl || null,
    durationMs: Number(info.length ?? info.durationMs ?? raw.durationMs) || 0,
    sourceName: String(info.sourceName || raw.sourceName || 'unknown'),
    identifier: info.identifier || raw.identifier || null,
    isStream: Boolean(info.isStream || raw.isStream),
    encoded: raw.encoded || info.encoded || null,
    requestedBy: req.id || raw.requestedBy || null,
    requestedByName: req.name || raw.requestedByName || null,
    requestedAt: raw.requestedAt || Date.now(),
  };
}

async function httpText(app, url) {
  if (app && typeof app.fetchBuffer === 'function') {
    const buf = await app.fetchBuffer(url);
    return Buffer.from(buf).toString('utf8');
  }
  const res = await fetch(url, { headers: { 'user-agent': 'GloryMusic/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Spotify track link -> "Title Artist" (oEmbed gives the title, the embed
// page JSON carries the artist). Returns null when nothing can be read.
async function resolveSpotifyQuery(app, url) {
  try {
    const oembed = JSON.parse(await httpText(app, `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`));
    const title = oembed && oembed.title ? String(oembed.title).trim() : '';
    if (!title) return null;
    let artist = '';
    try {
      const html = await httpText(app, `https://open.spotify.com/embed/track/${spotifyTrackId(url)}`);
      const m = html.match(/"name":"([^"]{1,80})","uri":"spotify:artist:/);
      if (m) artist = m[1];
    } catch (_) { /* title-only search still finds the song */ }
    return artist ? `${title} ${artist}` : title;
  } catch (_) {
    return null;
  }
}

function spotifyTrackId(url) {
  const m = String(url).match(/track\/([A-Za-z0-9]+)/);
  return m ? m[1] : '';
}

// Apple Music link -> "Title Artist" via the iTunes APIs (lookup by the
// song id, falling back to searching the URL slug).
async function resolveAppleQuery(app, url) {
  try {
    const u = new URL(url);
    const songId = u.searchParams.get('i') || (u.pathname.match(/\/(\d+)\s*$/) || [])[1] || null;
    if (songId) {
      const data = JSON.parse(await httpText(app, `https://itunes.apple.com/lookup?id=${songId}&entity=song`));
      const hit = data && Array.isArray(data.results) ? data.results[0] : null;
      if (hit && hit.trackName) return `${hit.trackName} ${hit.artistName || ''}`.trim();
    }
    const slug = (u.pathname.split('/').filter(Boolean).pop() || '').replace(/^\d+$/, '');
    const term = slug.replace(/-/g, ' ').trim();
    if (term) {
      const data = JSON.parse(
        await httpText(app, `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`),
      );
      const hit = data && Array.isArray(data.results) ? data.results[0] : null;
      if (hit && hit.trackName) return `${hit.trackName} ${hit.artistName || ''}`.trim();
      return term;
    }
    return null;
  } catch (_) {
    return null;
  }
}

// Turns user input (name or link) into the Lavalink identifier(s) to load.
// Returns { kind:'search', query } | { kind:'identifier', identifier } | null.
async function planQuery(app, rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) return null;
  const kind = detectKind(input);
  if (kind === 'spotify') {
    const query = await resolveSpotifyQuery(app, input);
    return query ? { kind: 'search', query } : null;
  }
  if (kind === 'apple') {
    const query = await resolveAppleQuery(app, input);
    return query ? { kind: 'search', query } : null;
  }
  if (kind === 'text') return { kind: 'search', query: input };
  return { kind: 'identifier', identifier: input };
}

module.exports = {
  truncate,
  formatDuration,
  progressBar,
  isUrl,
  detectKind,
  sourceEmojiKey,
  sourceLabel,
  normalizeTrack,
  resolveSpotifyQuery,
  resolveAppleQuery,
  planQuery,
};
