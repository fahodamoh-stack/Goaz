'use strict';

const { AudioSource } = require('./base');
const { Track } = require('../track');
const { runCommand, startProcess } = require('../../utils/process');
const { validateHttpUrl, assertSafeHttpUrl, SafeFetchError } = require('../../../utils/safeFetch');
const { UserError } = require('../../utils/errors');
const { cleanTmpDir, pickTmpDir } = require('../../ensureYtDlp');
const { formatSelector } = require('../quality');
const { searchTerms, rankTracks } = require('../query');
const path = require('node:path');

const YOUTUBE_URL = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i;
const ANY_URL = /^https?:\/\//i;
const SPOTIFY_URL = /^https?:\/\/(open\.)?spotify\.com\//i;

/** ffmpeg arguments: any audio input on stdin -> raw PCM on stdout for the opus encoder. */
const FFMPEG_ARGS = [
  '-hide_banner',
  '-loglevel',
  'error',
  '-i',
  'pipe:0',
  '-analyzeduration',
  '0',
  '-f',
  's16le',
  '-ar',
  '48000',
  '-ac',
  '2',
  'pipe:1',
];
const PLAYLIST_URL = /[?&]list=/i;

// Hosts whose extractor is a known public service. Their names cannot be
// pointed at the bot host's own network, so the literal URL check is enough
// for them. Every other link is resolved and checked as well: a name that
// looks public (anything.example) can still answer with 127.0.0.1 or a
// metadata address, and yt-dlp would happily fetch it.
const TRUSTED_EXTRACTOR_HOSTS = Object.freeze(['youtube.com', 'youtu.be', 'soundcloud.com', 'spotify.com']);

function isTrustedExtractorHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!host) return false;
  return TRUSTED_EXTRACTOR_HOSTS.some((base) => host === base || host.endsWith(`.${base}`));
}

function pickThumbnail(entry) {
  const list = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
  if (list.length === 0) {
    return entry.id ? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg` : null;
  }
  const sorted = [...list].sort((a, b) => (b.width || 0) - (a.width || 0));
  return sorted[0].url || null;
}

function detectSourceName(url, entry = {}) {
  const u = String(url || entry.webpage_url || entry.url || '').toLowerCase();
  if (u.includes('soundcloud.com')) return 'soundcloud';
  if (u.includes('spotify.com')) return 'spotify';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.startsWith('http')) return 'link';
  return 'youtube';
}

/** Milliseconds -> H:MM:SS for yt-dlp's --download-sections. */
function formatTimestamp(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function entryToTrack(entry, requester = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const id = entry.id;
  const url = entry.webpage_url || entry.url || (id ? `https://www.youtube.com/watch?v=${id}` : null);
  if (!url) return null;
  const duration = Number(entry.duration) || 0;
  return new Track({
    id: id || url,
    title: entry.title || 'Unknown title',
    artist: entry.artist || entry.uploader || entry.channel || null,
    duration,
    thumbnail: pickThumbnail(entry),
    url,
    source: detectSourceName(url, entry),
    requesterId: requester.id || null,
    requesterName: requester.name || null,
    isLive: entry.is_live === true || entry.live_status === 'is_live',
  });
}

/** YouTube source backed by the yt-dlp binary (no JS YouTube libraries). */
class YouTubeSource extends AudioSource {
  constructor({ config, logger }) {
    super();
    this.config = config;
    this.logger = logger;
    this.ffmpeg = config.ffmpegPath;
    // yt-dlp (the PyInstaller build) unpacks itself into TMPDIR on every run.
    // A small or noexec /tmp makes it die with "decompression resulted in
    // return code -1", so point it at the app's own data volume instead.
    const dataDir = config.databaseDir || path.join(config.root || process.cwd(), 'data');
    // Pick whichever temp dir has the most free space: extraction needs ~3x
    // the binary size and the host disk is small.
    const picked = pickTmpDir(dataDir);
    this.tmpDir = picked.dir;
    const sweptTmp = cleanTmpDir(this.tmpDir);
    if (sweptTmp) logger?.info?.('removed stale yt-dlp extraction folders', { count: sweptTmp });
    this.childEnv = { ...process.env, TMPDIR: this.tmpDir, TMP: this.tmpDir, TEMP: this.tmpDir };
  }

  get binary() {
    return this.config.ytdlpPath || 'yt-dlp';
  }

  get name() {
    return 'youtube';
  }

  baseArgs() {
    const args = [
      '--no-warnings',
      '--no-progress',
      '--ignore-config',
      '--no-call-home',
      '--retries',
      '3',
      '--socket-timeout',
      '15',
    ];
    if (this.config.ytdlpCookiesFile) args.push('--cookies', this.config.ytdlpCookiesFile);
    if (this.config.ytdlpExtractorArgs) args.push('--extractor-args', this.config.ytdlpExtractorArgs);
    return args;
  }

  /**
   * YouTube answers datacenter IPs with a sign-in wall. Say so plainly,
   * because the fix (a cookies file) is not obvious.
   */
  explainFailure(error) {
    const message = String(error && error.message ? error.message : error);
    if (/Sign in to confirm|not a bot|cookies/i.test(message)) {
      return new UserError(
        'YouTube blocked this server with a bot check. Add a cookies file on the host (set YTDLP_COOKIES_FILE in .env) and try again.',
        { code: 'YOUTUBE_BOT_CHECK' },
      );
    }
    if (/Video unavailable|Private video|removed/i.test(message)) {
      return new UserError('That video is private, removed or blocked in this region.', { code: 'VIDEO_UNAVAILABLE' });
    }
    return new UserError('I could not load that link. Check it and try again.', { code: 'RESOLVE_FAILED' });
  }

  canHandle(query) {
    return typeof query === 'string' && ANY_URL.test(query.trim());
  }

  // yt-dlp is handed whatever link a member sends, so the link is checked
  // before it reaches the child process: no loopback/private/link-local
  // targets (cloud metadata), no internal hostnames, no non-standard ports.
  // A hostname that is not one of the known music services is also resolved,
  // and every answer must be a public address - otherwise the music command
  // is an SSRF primitive against the bot host and its own network.
  async assertPlayableUrl(url) {
    const raw = String(url || '').trim();
    let info;
    try {
      info = validateHttpUrl(raw);
    } catch (err) {
      if (err instanceof SafeFetchError) {
        this.logger?.warn?.('blocked music url', { url: raw.slice(0, 200), reason: err.message });
      }
      return false;
    }
    if (isTrustedExtractorHost(info.hostname)) return true;
    try {
      await assertSafeHttpUrl(raw, this.config.lookup ? { lookup: this.config.lookup } : {});
      return true;
    } catch (err) {
      this.logger?.warn?.('blocked music url', {
        url: raw.slice(0, 200),
        reason: err && err.message ? err.message : 'could not verify the address',
      });
      return false;
    }
  }

  isPlaylist(query) {
    return this.canHandle(query) && PLAYLIST_URL.test(query);
  }

  async _searchWithPrefix(prefix, query, limit = 5, requester = {}) {
    const trimmed = String(query || '').trim();
    const target = `${prefix}${limit}:${trimmed}`;
    const args = [...this.baseArgs(), '--flat-playlist', '--dump-single-json', target];
    const { stdout } = await runCommand(this.binary, args, {
      timeoutMs: this.config.searchTimeoutMs,
      label: `yt-dlp search ${prefix}`,
      logger: this.logger,
      env: this.childEnv,
      tmpRoot: this.tmpDir,
    });
    const payload = JSON.parse(stdout);
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    return entries
      .map((entry) => entryToTrack(entry, requester))
      .filter(Boolean)
      .slice(0, limit);
  }

  async search(query, limit = 5, requester = {}) {
    const trimmed = String(query || '').trim();
    if (!trimmed) throw new UserError('Write a song name or a link first.', { code: 'EMPTY_QUERY' });

    // SoundCloud only (owner's choice): YouTube answers datacenter IPs with a
    // bot check, SoundCloud needs no cookies.
    //
    // The query is forgiving on both sides. It is cleaned of the words people
    // paste around a song ("official video", "lyrics"), and the provider is
    // asked for more results than needed so they can be ranked: an artist name
    // on its own, a partial title or a missing word still puts the real song on
    // top, and a remix, a cover or a clip does not win just by being uploaded
    // last. The raw query is a second attempt when cleaning changed it and the
    // cleaned one came back thin.
    const prefix = 'scsearch';
    const wanted = Math.min(Math.max(limit * 3, limit), 30);
    const collected = [];
    const seen = new Set();
    let lastError = null;
    for (const term of searchTerms(trimmed)) {
      try {
        const results = await this._searchWithPrefix(prefix, term, wanted, requester);
        for (const track of results) {
          const key = track.url || track.id;
          if (seen.has(key)) continue;
          seen.add(key);
          collected.push(track);
        }
      } catch (error) {
        lastError = error;
        this.logger.warn('search attempt failed', {
          prefix,
          query: term,
          error: error.message?.slice?.(0, 200) || String(error),
        });
      }
      // The first pass answered well enough; no second search.
      if (collected.length >= limit * 2) break;
    }
    if (!collected.length) {
      if (lastError) throw lastError;
      return [];
    }
    return rankTracks(collected, trimmed).slice(0, limit);
  }

  // Spotify supplies the metadata (title, artist, cover); the audio itself
  // comes from SoundCloud, because Spotify does not stream audio to bots.
  _spotifyIdFromUrl(url, type) {
    const m = String(url || '').match(new RegExp(`spotify\\.com/(?:intl-[a-z-]+/)?${type}/([A-Za-z0-9]+)`, 'i'));
    return m ? m[1] : null;
  }

  async _spotifyToken() {
    const id = this.config.spotifyClientId;
    const secret = this.config.spotifyClientSecret;
    if (!id || !secret)
      throw new UserError('Spotify support needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.', {
        code: 'SPOTIFY_CONFIG_MISSING',
      });
    const now = Date.now();
    if (this._spotifyTokenCache && this._spotifyTokenCache.exp > now + 30000) return this._spotifyTokenCache.value;
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok)
      throw new UserError('Spotify authentication failed. Check SPOTIFY_CLIENT_ID/SECRET.', {
        code: 'SPOTIFY_AUTH_FAILED',
      });
    const data = await res.json();
    this._spotifyTokenCache = { value: data.access_token, exp: now + (Number(data.expires_in) || 3600) * 1000 };
    return this._spotifyTokenCache.value;
  }

  async _spotifyApi(pathname) {
    const token = await this._spotifyToken();
    const url = pathname.startsWith('http') ? pathname : `https://api.spotify.com/v1/${pathname.replace(/^\//, '')}`;
    let res;
    for (let attempt = 0; ; attempt += 1) {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
      if (res.status !== 429 || attempt >= 2) break;
      const wait = Math.min(Number(res.headers?.get?.('retry-after')) || 1, 10);
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new UserError(`Spotify API error (${res.status}).`, {
        code: 'SPOTIFY_API_ERROR',
        meta: { status: res.status, body: text.slice(0, 200) },
      });
    }
    return await res.json();
  }

  async _spotifyPaged(firstUrl, pickItems, limit = 5000) {
    const out = [];
    let url = firstUrl;
    while (url && out.length < limit) {
      const data = await this._spotifyApi(url);
      const items = pickItems(data) || [];
      for (const it of items) {
        out.push(it);
        if (out.length >= limit) break;
      }
      url = data.next || null;
    }
    return out;
  }

  _spotifyTrackToMeta(item, fallbackArtist = null, albumMeta = null) {
    const t = item?.item || (typeof item?.track === 'object' ? item.track : item);
    if (!t || !t.name || t.is_local) return null;
    const artists = Array.isArray(t.artists) ? t.artists.map((a) => a.name).filter(Boolean) : [];
    const artist = artists.join(', ') || fallbackArtist || albumMeta?.artist || null;
    const images = t.album?.images || albumMeta?.images || [];
    const thumb = Array.isArray(images) && images.length ? images[0].url : null;
    return {
      id: t.id || t.uri || t.name,
      title: String(t.name).trim().slice(0, 120),
      artist: artist ? String(artist).trim().slice(0, 120) : null,
      duration: Math.round((Number(t.duration_ms) || 0) / 1000),
      thumbnail: thumb,
      url: t.external_urls?.spotify || (t.id ? `https://open.spotify.com/track/${t.id}` : null),
      source: 'spotify',
      isLive: false,
      _albumReleaseDate: albumMeta?.release_date || t.album?.release_date || null,
      _trackNumber: Number(t.track_number) || 0,
      _discNumber: Number(t.disc_number) || 0,
    };
  }

  _metaToTrack(meta, requester = {}) {
    return new Track({
      id: meta.id,
      title: meta.title,
      artist: meta.artist,
      duration: meta.duration,
      thumbnail: meta.thumbnail,
      url: meta.url,
      source: 'spotify',
      requesterId: requester.id || null,
      requesterName: requester.name || null,
      isLive: false,
    });
  }

  async resolveSpotify(url, requester = {}) {
    const trimmed = String(url || '').trim();
    const trackId = this._spotifyIdFromUrl(trimmed, 'track');
    const albumId = this._spotifyIdFromUrl(trimmed, 'album');
    const playlistId = this._spotifyIdFromUrl(trimmed, 'playlist');
    const artistId = this._spotifyIdFromUrl(trimmed, 'artist');

    if (artistId) return this.resolveSpotifyArtist(artistId, requester);
    if (albumId) return this.resolveSpotifyAlbum(albumId, requester);
    if (playlistId) return this.resolveSpotifyPlaylist(playlistId, requester);

    if (trackId) {
      try {
        const data = await this._spotifyApi(`tracks/${encodeURIComponent(trackId)}`);
        const meta = this._spotifyTrackToMeta(data);
        if (meta) return { tracks: [this._metaToTrack(meta, requester)], playlistTitle: null };
      } catch (e) {
        if (e?.code !== 'SPOTIFY_CONFIG_MISSING')
          this.logger.warn('spotify track api failed, falling back', { error: e.message });
      }
    }

    try {
      const oembed = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(trimmed)}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const title = String(oembed?.title || '')
        .replace(/\s*-\s*song.*$/i, '')
        .replace(/\s*\|\s*Spotify.*$/i, '')
        .trim();
      if (title) {
        const results = await this.search(title, 1, requester);
        if (results.length) {
          const track = results[0];
          if (oembed?.title) track.title = String(oembed.title).trim().slice(0, 100) || track.title;
          if (oembed?.author_name) track.artist = String(oembed.author_name).trim().slice(0, 100);
          if (oembed?.thumbnail_url) track.thumbnail = oembed.thumbnail_url;
          this.logger.info('spotify link: metadata from spotify, audio from soundcloud', { track: track.title });
          return { tracks: [track], playlistTitle: null };
        }
      }
    } catch {
      /* fall through to the resolve error below */
    }
    throw new UserError('I could not resolve that Spotify link. Try the song name or a YouTube/SoundCloud link.', {
      code: 'SPOTIFY_RESOLVE_FAILED',
    });
  }

  async resolveSpotifyPlaylist(playlistId, requester = {}) {
    const pl = await this._spotifyApi(`playlists/${encodeURIComponent(playlistId)}?fields=name`);
    const items = await this._spotifyPaged(
      `playlists/${encodeURIComponent(playlistId)}/items?limit=50`,
      (d) => d.items || [],
      5000,
    );
    const tracks = [];
    const seen = new Set();
    for (const it of items) {
      const meta = this._spotifyTrackToMeta(it);
      if (!meta) continue;
      const key = String(meta.id || meta.title + '|' + (meta.artist || '')).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tracks.push(this._metaToTrack(meta, requester));
    }
    if (!tracks.length)
      throw new UserError('That Spotify playlist is empty or unavailable.', { code: 'EMPTY_PLAYLIST' });
    return { tracks, playlistTitle: pl?.name || 'Spotify Playlist', sourceName: 'spotify' };
  }

  async resolveSpotifyAlbum(albumId, requester = {}) {
    const album = await this._spotifyApi(`albums/${encodeURIComponent(albumId)}`);
    const albumMeta = {
      artist: Array.isArray(album.artists)
        ? album.artists
            .map((a) => a.name)
            .filter(Boolean)
            .join(', ')
        : null,
      images: album.images || [],
      release_date: album.release_date || null,
      name: album.name || null,
    };
    const items = await this._spotifyPaged(
      `albums/${encodeURIComponent(albumId)}/tracks?limit=50`,
      (d) => d.items || [],
      5000,
    );
    const tracks = [];
    const seen = new Set();
    for (const it of items) {
      const meta = this._spotifyTrackToMeta(it, albumMeta.artist, albumMeta);
      if (!meta) continue;
      const key = String(meta.id || meta.title + '|' + (meta.artist || '')).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tracks.push(this._metaToTrack(meta, requester));
    }
    tracks.sort((a, b) => (a._discNumber || 0) - (b._discNumber || 0) || (a._trackNumber || 0) - (b._trackNumber || 0));
    if (!tracks.length) throw new UserError('That Spotify album is empty or unavailable.', { code: 'EMPTY_PLAYLIST' });
    return { tracks, playlistTitle: album?.name || 'Spotify Album', sourceName: 'spotify' };
  }

  async resolveSpotifyArtist(artistId, requester = {}) {
    const artist = await this._spotifyApi(`artists/${encodeURIComponent(artistId)}`);
    const albums = await this._spotifyPaged(
      `artists/${encodeURIComponent(artistId)}/albums?include_groups=album,single&limit=10&market=US`,
      (d) => d.items || [],
      5000,
    );
    const seenAlbum = new Set();
    const albumList = [];
    for (const al of albums) {
      if (!al || !al.id || seenAlbum.has(al.id)) continue;
      seenAlbum.add(al.id);
      albumList.push(al);
    }
    albumList.sort((a, b) => {
      const da = String(a.release_date || '9999');
      const db = String(b.release_date || '9999');
      return da.localeCompare(db) || String(a.name || '').localeCompare(String(b.name || ''));
    });

    const tracks = [];
    const seenTrack = new Set();
    for (const al of albumList) {
      let items;
      try {
        items = await this._spotifyPaged(
          `albums/${encodeURIComponent(al.id)}/tracks?limit=50`,
          (d) => d.items || [],
          500,
        );
      } catch (e) {
        this.logger.warn('spotify album tracks fetch failed', { album: al?.name, error: e.message });
        if (e && (e.code === 'SPOTIFY_API_ERROR' || e.code === 'SPOTIFY_AUTH_FAILED')) throw e;
        continue;
      }
      const albumMeta = {
        artist: artist?.name || null,
        images: al.images || [],
        release_date: al.release_date || null,
        name: al.name || null,
      };
      const albumTracks = [];
      for (const it of items) {
        const meta = this._spotifyTrackToMeta(it, artist?.name || null, albumMeta);
        if (!meta) continue;
        const idKey = String(meta.id || '').toLowerCase();
        const nameKey =
          String(meta.title)
            .toLowerCase()
            .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
            .trim() +
          '|' +
          String(meta.artist || '')
            .toLowerCase()
            .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
            .trim();
        if ((idKey && seenTrack.has(idKey)) || seenTrack.has(nameKey)) continue;
        if (idKey) seenTrack.add(idKey);
        seenTrack.add(nameKey);
        const t = this._metaToTrack(meta, requester);
        t._discNumber = meta._discNumber;
        t._trackNumber = meta._trackNumber;
        t._albumReleaseDate = meta._albumReleaseDate;
        albumTracks.push(t);
      }
      albumTracks.sort(
        (a, b) => (a._discNumber || 0) - (b._discNumber || 0) || (a._trackNumber || 0) - (b._trackNumber || 0),
      );
      tracks.push(...albumTracks);
    }
    if (!tracks.length) throw new UserError('No tracks found for that Spotify artist.', { code: 'EMPTY_ARTIST' });
    return {
      tracks,
      playlistTitle: artist?.name ? `Artist: ${artist.name}` : 'Spotify Artist',
      sourceName: 'spotify',
      artistName: artist?.name || null,
      totalAlbums: albumList.length,
    };
  }

  /**
   * A YouTube link is swapped for the same song on SoundCloud when one is
   * found: YouTube bot-checks datacenter IPs at stream time, SoundCloud does
   * not. Metadata (title/artist/duration) stays from the original.
   */
  async preferSoundCloud(track, requester = {}) {
    if (!track || track.source !== 'youtube') return track;
    const q = [track.artist, track.title].filter(Boolean).join(' - ').slice(0, 120);
    if (!q) return track;
    try {
      const found = await this._searchWithPrefix('scsearch', q, 1, requester);
      if (found.length) {
        track.url = found[0].url;
        track.source = 'soundcloud';
        track.id = found[0].id || track.id;
        if (found[0].thumbnail && !track.thumbnail) track.thumbnail = found[0].thumbnail;
        this.logger.info('youtube link switched to soundcloud', { track: track.title });
      }
    } catch (error) {
      this.logger.warn('soundcloud swap failed', {
        track: track.title,
        error: error.message?.slice?.(0, 200) || String(error),
      });
    }
    return track;
  }

  async resolve(url, requester = {}) {
    const trimmed = String(url || '').trim();
    if (!this.canHandle(trimmed))
      throw new UserError('That link is not supported. Send a supported song link or name.', { code: 'BAD_URL' });
    if (!(await this.assertPlayableUrl(trimmed)))
      throw new UserError('That link cannot be played. Send a YouTube, SoundCloud or Spotify link.', {
        code: 'BLOCKED_URL',
      });
    if (SPOTIFY_URL.test(trimmed)) return this.resolveSpotify(trimmed, requester);

    const playlist = this.isPlaylist(trimmed);
    const args = playlist
      ? [...this.baseArgs(), '--flat-playlist', '--dump-single-json', trimmed]
      : [...this.baseArgs(), '--no-playlist', '--dump-single-json', trimmed];

    let stdout;
    try {
      ({ stdout } = await runCommand(this.binary, args, {
        timeoutMs: this.config.searchTimeoutMs,
        label: 'yt-dlp resolve',
        logger: this.logger,
        env: this.childEnv,
        tmpRoot: this.tmpDir,
      }));
    } catch (error) {
      if (error.code === 'ETIMEDOUT') {
        throw new UserError('That link took too long to load. Try again.', { code: 'RESOLVE_TIMEOUT' });
      }
      this.logger.warn('yt-dlp resolve failed', { url: trimmed, error: error.message.slice(0, 300) });
      throw this.explainFailure(error);
    }

    const payload = JSON.parse(stdout);

    if (playlist || payload._type === 'playlist') {
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const tracks = entries
        .filter((entry) => entry && entry.title)
        .map((entry) => entryToTrack(entry, requester))
        .filter(Boolean);
      if (tracks.length === 0) throw new UserError('That playlist is empty or private.', { code: 'EMPTY_PLAYLIST' });
      return { tracks, playlistTitle: payload.title || null };
    }

    const track = entryToTrack(payload, requester);
    if (!track) throw new UserError('I could not read that video.', { code: 'BAD_VIDEO' });
    return { tracks: [await this.preferSoundCloud(track, requester)], playlistTitle: null };
  }

  /**
   * yt-dlp writes the audio to stdout, ffmpeg converts it to raw PCM for the
   * voice encoder. Both processes are killed by stop().
   */
  async _resolveSpotifyPlayable(track, requester = {}) {
    const query = [track.artist, track.title].filter(Boolean).join(' - ').trim() || track.title;
    if (!query) throw new UserError('Spotify track is missing title/artist.', { code: 'SPOTIFY_TRACK_INVALID' });
    const results = await this.search(query, 3, requester);
    const found = (results || []).find((r) => r && r.url);
    if (!found)
      throw new UserError(`No playable source found for: ${track.title}`, { code: 'SPOTIFY_PLAYBACK_NOT_FOUND' });
    return found;
  }

  async createStream(
    track,
    { timeoutMs = this.config.streamTimeoutMs, ffmpegArgs: customFfmpegArgs, seekMs = 0, quality } = {},
  ) {
    if (track && track.source === 'spotify') {
      const playable = await this._resolveSpotifyPlayable(track, { id: track.requesterId, name: track.requesterName });
      track.url = playable.url;
      track.source = playable.source || 'soundcloud';
      track.id = playable.id || track.id;
      this.logger.info('spotify track resolved for playback', {
        title: track.title,
        via: track.source,
        url: track.url,
      });
      return await this.createStream(track, { timeoutMs, ffmpegArgs: customFfmpegArgs, seekMs, quality });
    }
    if (
      track &&
      typeof track.url === 'string' &&
      ANY_URL.test(track.url) &&
      !(await this.assertPlayableUrl(track.url))
    ) {
      throw new UserError('That track link cannot be played.', { code: 'BLOCKED_URL' });
    }
    const selector = formatSelector(quality);
    const ytdlpArgs = [...this.baseArgs(), '--no-playlist', '-vn', '-f', selector.format];
    if (selector.sort) ytdlpArgs.push('-S', selector.sort);
    if (seekMs > 0) {
      // yt-dlp downloads only the section we ask for, so a seek costs a short
      // re-resolve instead of pulling the whole track again.
      ytdlpArgs.push('--download-sections', `*${formatTimestamp(seekMs)}-inf`);
    }
    ytdlpArgs.push('-o', '-', track.url);

    const ffmpegArgs = Array.isArray(customFfmpegArgs) && customFfmpegArgs.length ? customFfmpegArgs : FFMPEG_ARGS;

    const downloader = startProcess(this.binary, ytdlpArgs, {
      logger: this.logger,
      label: 'yt-dlp stream',
      env: this.childEnv,
      tmpRoot: this.tmpDir,
    });
    const encoder = startProcess(this.ffmpeg, ffmpegArgs, { logger: this.logger, label: 'ffmpeg' });

    const errorHandlers = [];
    const endHandlers = [];
    let stopped = false;

    const stop = () => {
      if (stopped) return;
      stopped = true;
      downloader.kill();
      encoder.kill();
    };

    downloader.stdout.pipe(encoder.child.stdin);
    downloader.stdout.on('error', () => {});
    encoder.child.stdin.on('error', () => {});

    const emitError = (error) => {
      if (stopped) return;
      for (const handler of errorHandlers) handler(error);
    };

    downloader.onError((error) => emitError(error));
    encoder.onError((error) => emitError(error));
    downloader.onExit((code) => {
      if (stopped) return;
      if (code !== 0 && code !== null) {
        const raw = new Error(`yt-dlp exited with code ${code}: ${downloader.stderrText().slice(-200)}`);
        emitError(this.explainFailure(raw));
      }
    });
    encoder.onExit((code) => {
      if (stopped) return;
      if (code !== 0 && code !== null) {
        emitError(new Error(`ffmpeg exited with code ${code}: ${encoder.stderrText().slice(-200)}`));
      }
    });

    encoder.stdout.on('end', () => {
      if (stopped) return;
      for (const handler of endHandlers) handler();
    });

    // If ffmpeg never produces audio, fail loudly instead of hanging forever.
    const startupTimer = setTimeout(() => {
      if (!stopped && encoder.stdout.readableLength === 0) {
        emitError(new Error(`ffmpeg produced no audio within ${timeoutMs}ms`));
        stop();
      }
    }, timeoutMs);
    encoder.stdout.once('data', () => clearTimeout(startupTimer));
    encoder.stdout.once('end', () => clearTimeout(startupTimer));

    return {
      stream: encoder.stdout,
      stop,
      onError: (handler) => errorHandlers.push(handler),
      onEnd: (handler) => endHandlers.push(handler),
      pids: [downloader.pid, encoder.pid],
    };
  }

  async healthCheck() {
    try {
      const { stdout } = await runCommand(this.binary, ['--version'], {
        timeoutMs: 8000,
        label: 'yt-dlp version',
        env: this.childEnv,
        tmpRoot: this.tmpDir,
      });
      return { ok: true, detail: `yt-dlp ${stdout.trim()}` };
    } catch (error) {
      return { ok: false, detail: `yt-dlp not usable: ${error.message}` };
    }
  }
}

module.exports = { YouTubeSource, entryToTrack, pickThumbnail, formatTimestamp, YOUTUBE_URL, FFMPEG_ARGS };
