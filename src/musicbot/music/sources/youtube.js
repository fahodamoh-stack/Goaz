'use strict';

const { AudioSource } = require('./base');
const { Track } = require('../track');
const { runCommand, startProcess } = require('../../utils/process');
const { UserError } = require('../../utils/errors');
const { cleanTmpDir, pickTmpDir } = require('../../ensureYtDlp');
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
    });
    const payload = JSON.parse(stdout);
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    return entries.map((entry) => entryToTrack(entry, requester)).filter(Boolean).slice(0, limit);
  }

  async search(query, limit = 5, requester = {}) {
    const trimmed = String(query || '').trim();
    if (!trimmed) throw new UserError('Write a song name or a link first.', { code: 'EMPTY_QUERY' });

    // SoundCloud only (owner's choice): YouTube answers datacenter IPs with a
    // bot check, SoundCloud needs no cookies.
    const attempts = ['scsearch'];
    let lastError = null;
    for (const prefix of attempts) {
      try {
        const results = await this._searchWithPrefix(prefix, trimmed, limit, requester);
        if (results.length) return results;
      } catch (error) {
        lastError = error;
        this.logger.warn('search attempt failed', { prefix, query: trimmed, error: error.message?.slice?.(0, 200) || String(error) });
      }
    }
    if (lastError) throw lastError;
    return [];
  }

  // Spotify supplies the metadata (title, artist, cover); the audio itself
  // comes from SoundCloud, because Spotify does not stream audio to bots.
  async resolveSpotify(url, requester = {}) {
    try {
      const oembed = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`).then((r) => r.ok ? r.json() : null).catch(() => null);
      const title = String(oembed?.title || '').replace(/\s*-\s*song.*$/i, '').replace(/\s*\|\s*Spotify.*$/i, '').trim();
      if (title) {
        const results = await this.search(title, 1, requester);
        if (results.length) {
          const track = results[0];
          // Show Spotify's data, play SoundCloud's audio.
          if (oembed?.title) track.title = String(oembed.title).trim().slice(0, 100) || track.title;
          if (oembed?.author_name) track.artist = String(oembed.author_name).trim().slice(0, 100);
          if (oembed?.thumbnail_url) track.thumbnail = oembed.thumbnail_url;
          this.logger.info('spotify link: metadata from spotify, audio from soundcloud', { track: track.title });
          return { tracks: [track], playlistTitle: null };
        }
      }
    } catch (_) {}
    throw new UserError('I could not resolve that Spotify link. Try the song name or a YouTube/SoundCloud link.', { code: 'SPOTIFY_RESOLVE_FAILED' });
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
      this.logger.warn('soundcloud swap failed', { track: track.title, error: error.message?.slice?.(0, 200) || String(error) });
    }
    return track;
  }

  async resolve(url, requester = {}) {
    const trimmed = String(url || '').trim();
    if (!this.canHandle(trimmed)) throw new UserError('That link is not supported. Send a supported song link or name.', { code: 'BAD_URL' });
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
  async createStream(track, { timeoutMs = this.config.streamTimeoutMs, ffmpegArgs: customFfmpegArgs } = {}) {
    const ytdlpArgs = [
      ...this.baseArgs(),
      '--no-playlist',
      '-f',
      'bestaudio/best',
      '-o',
      '-',
      track.url,
    ];

    const ffmpegArgs = Array.isArray(customFfmpegArgs) && customFfmpegArgs.length ? customFfmpegArgs : FFMPEG_ARGS;

    const downloader = startProcess(this.binary, ytdlpArgs, { logger: this.logger, label: 'yt-dlp stream', env: this.childEnv });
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
      const { stdout } = await runCommand(this.binary, ['--version'], { timeoutMs: 8000, label: 'yt-dlp version', env: this.childEnv });
      return { ok: true, detail: `yt-dlp ${stdout.trim()}` };
    } catch (error) {
      return { ok: false, detail: `yt-dlp not usable: ${error.message}` };
    }
  }
}

module.exports = { YouTubeSource, entryToTrack, pickThumbnail, YOUTUBE_URL, FFMPEG_ARGS };
