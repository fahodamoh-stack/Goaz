'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
} = require('@discordjs/voice');
const { warn } = require('../utils/errors');

// Native engine audio source: yt-dlp (auto-downloaded binary, actively
// maintained against YouTube changes — play-dl/youtubei.js both broke in
// 2026) transcoded with the npm-shipped static ffmpeg. No Java, no system
// ffmpeg, and no postinstall luck needed on locked-down hosts.
const { spawn, execFile, execFileSync } = require('child_process');
const { normalizeTrack } = require('./search');

let ffmpegPath = null;
try {
  const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
  if (ffmpegInstaller && ffmpegInstaller.path) {
    ffmpegPath = ffmpegInstaller.path;
    // Some hosts (Pterodactyl npm policies) block the installer's chmod
    // postinstall — make the binary executable ourselves, best-effort.
    try {
      fs.chmodSync(ffmpegPath, 0o755);
    } catch (_) { /* already executable or read-only filesystem */ }
    const dir = path.dirname(ffmpegPath);
    if (!(process.env.PATH || '').split(path.delimiter).includes(dir)) {
      process.env.PATH = `${dir}${path.delimiter}${process.env.PATH || ''}`;
    }
  }
} catch (_) { /* falls back to a system ffmpeg on PATH */ }

function ytDlpAssetName() {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  return 'yt-dlp_linux';
}

// No audio at all after this long means the extraction is stalled (blocked
// IP, dead pipe): fail with a reason instead of hanging until the manager's
// 60s load timeout and telling the room the track was "skipped".
const NO_AUDIO_MS = 40000;

// The play path decodes Ogg Opus to PCM so the player can apply volume
// live (inline volume only exists on PCM). Needs the same ffmpeg the
// encoder stage already uses — checked once, and playback falls back to the
// plain Ogg stream (store-only volume) when it is missing.
let ffmpegUsableCache = null;
function ffmpegUsable() {
  if (ffmpegUsableCache === null) {
    try {
      execFileSync(ffmpegPath || 'ffmpeg', ['-version'], { timeout: 10000, stdio: 'ignore' });
      ffmpegUsableCache = true;
    } catch (_) {
      ffmpegUsableCache = false;
    }
  }
  return ffmpegUsableCache;
}

function ytDlpPath(app) {
  return path.join(app.rootDir, 'data', 'bin', ytDlpAssetName());
}

let ytDlpDownload = null;
async function ensureYtDlp(app) {
  const dest = ytDlpPath(app);
  if (fs.existsSync(dest)) return dest;
  if (!ytDlpDownload) {
    ytDlpDownload = (async () => {
      const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytDlpAssetName()}`;
      console.log(`[music] downloading yt-dlp audio extractor (one time) from ${url}`);
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`yt-dlp download HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.download`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, dest);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(dest, 0o755); } catch (_) { /* best-effort */ }
      }
      console.log(`[music] yt-dlp ready (${Math.round(buf.length / 1024 / 1024)} MB)`);
      return dest;
    })().catch((err) => {
      ytDlpDownload = null;
      throw err;
    });
  }
  return ytDlpDownload;
}

function ytDlpRecord(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const thumbs = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
  return normalizeTrack(
    {
      title: entry.title,
      author: entry.uploader || entry.channel || 'Unknown',
      uri: entry.webpage_url || (entry.id ? `https://www.youtube.com/watch?v=${entry.id}` : null),
      artworkUrl: (thumbs.length && thumbs[thumbs.length - 1].url) || entry.thumbnail || null,
      durationMs: (Number(entry.duration) || 0) * 1000,
      sourceName: 'youtube',
      identifier: entry.id || null,
    },
    null,
  );
}

// YouTube now guards every player response behind a JavaScript challenge and
// yt-dlp only enables deno by default — this host has neither deno nor a
// system node on PATH, so every request died with "No supported JavaScript
// runtime" and then "Sign in to confirm you're not a bot". Point yt-dlp at
// the node binary already running the bot: the challenge gets solved and the
// sign-in wall goes away.
function ytDlpJsArgs() {
  return ['--js-runtimes', `node:${process.execPath}`];
}

// The wall also hits flagged IPs (datacenter/shared hosts) on the default
// web client. Other player clients are served without it, so a blocked run
// retries on them instead of failing the song.
const YT_BOT_BLOCK = /sign in to confirm|not a bot|confirm you'?re (a )?bot|too many requests/i;
const YT_CLIENTS = ['', 'youtube:player_client=android', 'youtube:player_client=tv_embedded'];
let ytClientGood = ''; // client that last worked — live downloads reuse it

function ytDlpArgs(rest, client = ytClientGood) {
  return [...ytDlpJsArgs(), ...(client ? ['--extractor-args', client] : []), ...rest];
}

async function runYtDlpJson(app, args) {
  const bin = await ensureYtDlp(app);
  const start = Math.max(0, YT_CLIENTS.indexOf(ytClientGood));
  let lastErr = null;
  for (let i = 0; i < YT_CLIENTS.length; i++) {
    const client = YT_CLIENTS[(start + i) % YT_CLIENTS.length];
    const data = await new Promise((resolve, reject) => {
      execFile(bin, ytDlpArgs(args, client), { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      });
    }).catch((err) => {
      lastErr = err;
      if (!YT_BOT_BLOCK.test(String((err && err.message) || ''))) throw err;
      return null; // bot wall: try the next player client
    });
    if (data) {
      ytClientGood = client;
      return data;
    }
  }
  throw lastErr || new Error('yt-dlp failed');
}

// Audio quality ladder keyed off the measured download speed (bytes/sec) —
// the YouTube idea at track granularity: a slow connection gets a stream it
// can actually sustain (50-70kbps) instead of a 256kbps one that stutters,
// a fast one gets the best available. An unknown speed starts on the middle
// rung and adapts from the first measurement on.
const SLOW_BPS = 25000;
const FAST_BPS = 70000;
function audioFormatFor(bps) {
  if (!bps) return '251/140/250/bestaudio/best';
  if (bps < SLOW_BPS) return '249/250/139/140/worstaudio/best';
  if (bps < FAST_BPS) return '251/140/250/bestaudio/best';
  return 'bestaudio[ext=m4a]/bestaudio/best';
}

async function searchNative(app, query) {
  try {
    const [yt, ytm] = await Promise.allSettled([
      runYtDlpJson(app, ['--flat-playlist', '-J', `ytsearch10:${query}`]),
      runYtDlpJson(app, ['--flat-playlist', '-J', `ytmsearch5:${query}`]),
    ]);
    const seen = new Set();
    const out = [];
    for (const settled of [yt, ytm]) {
      if (settled.status !== 'fulfilled') continue;
      for (const entry of (settled.value && settled.value.entries) || []) {
        const rec = ytDlpRecord(entry);
        if (!rec) continue;
        const key = rec.identifier || rec.uri || rec.title;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(rec);
        if (out.length >= 10) return out;
      }
    }
    return out;
  } catch (err) {
    warn('music', 'native search failed', err);
    return [];
  }
}

async function resolveNative(app, identifier) {
  try {
    const text = String(identifier || '');
    const isPlaylist = /[?&]list=/.test(text) && !/[?&]v=/.test(text);
    if (isPlaylist) {
      const data = await runYtDlpJson(app, ['--flat-playlist', '-J', identifier]);
      return ((data && data.entries) || []).map(ytDlpRecord).filter(Boolean);
    }
    const data = await runYtDlpJson(app, ['-J', '--no-playlist', identifier]);
    const rec = ytDlpRecord(data);
    return rec ? [rec] : [];
  } catch (err) {
    warn('music', 'native resolve failed', err);
    return [];
  }
}

// Native (Lavalink-free) adapter: @discordjs/voice + yt-dlp audio.
// Implements the same surface as ShoukakuAdapter so the MusicManager can
// fall back to it on hosts without Java/Lavalink (e.g. Pterodactyl Node
// eggs). Filters are not supported by this engine (volume still works).
class NativeAdapter {
  constructor(guildId, app, callbacks = {}) {
    this.guildId = guildId;
    this.app = app;
    this.callbacks = callbacks;
    this.isNative = true;
    this.connection = null;
    this.player = null;
    this.resource = null;
    this.current = null;
    this.channelId = null;
    this.volumePct = 80;
    this._started = false;
    this._stopping = false;
    this._readStream = null;
    this._live = null;
    this._decode = null;
    this._currentCacheFile = null;
    // Downloaded bytes/sec, smoothed across pipelines: the audio quality
    // ladder below only asks for a stream the connection can actually keep
    // up with (YouTube's idea of adaptive quality, at track granularity).
    this._netBps = 0;
    // Shared background pipelines (preflight/prefetch/play), keyed by cache path.
    this._bg = new Map();
    // Prune stale cached tracks (bot keeps replays instant + smooth).
    try {
      fs.mkdirSync(this._cacheDir(), { recursive: true });
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
      for (const name of fs.readdirSync(this._cacheDir())) {
        try {
          const p = path.join(this._cacheDir(), name);
          if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
        } catch (_) { /* racing another adapter — ignore */ }
      }
    } catch (_) { /* cache is best-effort */ }
  }

  _cacheDir() {
    return path.join(this.app.rootDir, 'data', 'music-cache');
  }

  _cachePath(record) {
    const key = record.identifier || record.uri || record.title || 'track';
    const hash = crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 24);
    return path.join(this._cacheDir(), `${hash}.opus`);
  }

  // Starts a live yt-dlp -> ffmpeg pipeline writing an Ogg Opus temp file.
  // The output streams progressively (first audio in seconds, not after a
  // full download); when the pipeline finishes the file becomes the cache
  // copy. Single transcode only: yt-dlp streams the raw bestaudio and our
  // ffmpeg does the opus encode once (the old --extract-audio path encoded
  // twice).
  //
  // Three guards keep a bad extraction from wedging the queue:
  //  * a first-audio watchdog — a stalled download used to sit silent until
  //    the manager's 60s load timeout and the room only saw "skipped";
  //  * peer shutdown — a dead ffmpeg left yt-dlp blocked on a full pipe, so
  //    the pipeline never settled and nothing could report why;
  //  * one retry when YouTube answers with its bot wall (the stream URLs
  //    are gated separately from the metadata fetch).
  async _openLiveSource(record, tmpDest) {
    const bin = await ensureYtDlp(this.app);
    const format = audioFormatFor(this._netBps); // quality the link can sustain
    const t0 = Date.now();
    const live = { yt: null, ff: null, ws: null, tmp: tmpDest, ok: false, error: null, done: null, attempts: 0 };
    let settle = null;
    live.done = new Promise((resolve) => { settle = resolve; });
    let errText = '';
    let settled = false;
    let watchdog = null;
    let ytClosed = false;
    let ffClosed = false;
    let bytes = 0;

    const noteErr = (d) => { errText = (errText + d.toString()).slice(-1500); };
    const detail = () => errText.trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    const killAll = () => {
      try { live.yt?.kill(); } catch (_) { /* already gone */ }
      try { live.ff?.kill(); } catch (_) { /* already gone */ }
      try { live.ws?.destroy(); } catch (_) { /* already closed */ }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      live.ok = !live.error;
      if (live.error) {
        const d = detail();
        if (d) live.error = `${live.error} — ${d}`;
      }
      // Remember how fast this link actually delivered audio, so the next
      // track asks for a quality it can keep up with (tiny samples — a skip
      // after two seconds — say nothing about the connection).
      const secs = (Date.now() - t0) / 1000;
      if (bytes >= 50000 && secs >= 3) {
        const bps = bytes / secs;
        this._netBps = this._netBps ? Math.round(this._netBps * 0.6 + bps * 0.4) : Math.round(bps);
      }
      settle();
    };

    // Both processes are gone: succeed, or decide whether to try again.
    const closeOut = () => {
      if (settled || !ytClosed || !ffClosed) return;
      if (!live.error) return finish();
      // Bot wall on an empty temp file: switch player client and run once
      // more. Anything already written is left alone (no retry mid-audio).
      if (live.attempts < 1 && bytes === 0 && YT_BOT_BLOCK.test(errText)) {
        live.attempts += 1;
        const i = Math.max(0, YT_CLIENTS.indexOf(ytClientGood));
        ytClientGood = YT_CLIENTS[(i + 1) % YT_CLIENTS.length];
        try { live.ws?.destroy(); } catch (_) { /* already closed */ }
        errText = '';
        live.error = null;
        startAttempt();
        armWatchdog();
        return;
      }
      finish();
    };

    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (settled || bytes > 0) return;
        live.error = `yt-dlp produced no audio in ${NO_AUDIO_MS / 1000}s`;
        killAll();
        ytClosed = true;
        ffClosed = true;
        finish();
      }, NO_AUDIO_MS);
      if (typeof watchdog.unref === 'function') watchdog.unref();
    };

    const startAttempt = () => {
      ytClosed = false;
      ffClosed = false;
      const yt = spawn(
        bin,
        ytDlpArgs(['-q', '--no-playlist', '--socket-timeout', '15', '--retries', '3', '--extractor-retries', '3', '--concurrent-fragments', '4', '-f', format, '-o', '-', record.uri]),
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const ff = spawn(ffmpegPath || 'ffmpeg', ['-analyzeduration', '0', '-loglevel', '0', '-i', 'pipe:0', '-vn', '-ar', '48000', '-ac', '2', '-f', 'opus', 'pipe:1'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const ws = fs.createWriteStream(tmpDest, { flags: 'w' }); // truncate on retry
      live.yt = yt;
      live.ff = ff;
      live.ws = ws;
      yt.stderr.on('data', noteErr);
      ff.stderr.on('data', noteErr);
      ws.on('error', () => {});
      ff.stdout.on('data', (d) => {
        bytes += d.length;
        if (watchdog) { clearTimeout(watchdog); watchdog = null; } // audio is flowing
      });
      yt.on('close', (code) => {
        if (code !== 0 && !live.error) live.error = `yt-dlp exited with code ${code}`;
        ytClosed = true;
        // A failed extractor must not leave ffmpeg (and then yt-dlp itself)
        // blocked on a pipe nobody drains any more.
        if (code !== 0) { try { ff.kill(); } catch (_) { /* already gone */ } }
        closeOut();
      });
      ff.on('close', (code) => {
        if (code !== 0 && !live.error) live.error = `ffmpeg exited with code ${code}`;
        ffClosed = true;
        closeOut();
      });
      yt.on('error', (err) => {
        if (!live.error) live.error = err.message;
        ytClosed = true;
        closeOut();
      });
      ff.on('error', (err) => {
        if (!live.error) live.error = err.message;
        ffClosed = true;
        try { yt.kill(); } catch (_) { /* already gone */ }
        closeOut();
      });
      yt.stdout.pipe(ff.stdin);
      ff.stdout.pipe(ws);
    };

    startAttempt();
    armWatchdog();
    return { live };
  }

  _killLive(live, discard = true) {
    if (!live) return;
    try { live.yt?.kill(); } catch (_) { /* already gone */ }
    try { live.ff?.kill(); } catch (_) { /* already gone */ }
    try { live.ws?.destroy(); } catch (_) { /* already closed */ }
    if (discard) {
      try { fs.unlinkSync(live.tmp); } catch (_) { /* already renamed/removed */ }
    }
  }

  _cleanupLive(discard = true) {
    const live = this._live;
    this._live = null;
    this._killLive(live, discard);
  }

  // Shared background pipelines, one per cache path. play() adopts whatever
  // is already running (preflight from the search-results window, prefetch
  // of the next queue track) instead of spawning a second yt-dlp — so the
  // download that started earlier is reused and playback begins at once.
  async _openShared(record, origin = 'play') {
    const key = this._cachePath(record);
    let entry = this._bg.get(key);
    if (entry) {
      if (origin === 'play') entry.origin = 'play'; // play owns it: never cancelled as a preflight
      return entry.promise;
    }
    const tmp = `${key}.part`;
    const e = { key, tmp, origin, live: null, promise: null };
    e.promise = this._openLiveSource(record, tmp)
      .then(({ live }) => {
        e.live = live;
        live.done.then(() => {
          if (live.ok) {
            try {
              if (!fs.existsSync(key)) fs.renameSync(tmp, key);
            } catch (_) { /* cache is best-effort */ }
          } else {
            try { fs.unlinkSync(tmp); } catch (_) { /* partial cleanup */ }
          }
          if (this._bg.get(key) === e) this._bg.delete(key);
        });
        return e;
      })
      .catch((err) => {
        if (this._bg.get(key) === e) this._bg.delete(key);
        throw err;
      });
    this._bg.set(key, e);
    return e.promise;
  }

  // Kicks off a download while the user is still looking at the search
  // results (or otherwise idling). Best-effort: never throws, one
  // background job at a time, skipped entirely when already cached.
  preflight(record) {
    if (!record?.uri) return;
    if (this._bg.size > 0) return;
    if (fs.existsSync(this._cachePath(record))) return;
    this._openShared(record, 'preflight').catch(() => {});
  }

  // The user picked a different result — free the bandwidth.
  cancelPreflight() {
    for (const [key, entry] of [...this._bg.entries()]) {
      if (entry.origin !== 'preflight') continue;
      this._bg.delete(key);
      if (entry.live) this._killLive(entry.live, true);
      else entry.promise.then((e) => this._killLive(e.live, true)).catch(() => {});
    }
  }

  // Fully downloads the next queue track into the cache in the background
  // so it starts instantly when its turn comes. Returns when done.
  async prefetchToCache(record) {
    if (!record?.uri) return false;
    if (fs.existsSync(this._cachePath(record))) return true;
    if (this._bg.size > 0) return false;
    try {
      const entry = await this._openShared(record, 'prefetch');
      await entry.live.done;
      return fs.existsSync(this._cachePath(record));
    } catch (_) {
      return false;
    }
  }

  // Reads a temp file WHILE the pipeline writes it: playback starts from
  // byte 0 (the Ogg header is already on disk) and the reader waits at the
  // current end-of-file until more data lands, so audio never stutters as
  // long as the download keeps up with playback. Ends quietly when the
  // pipeline fails — the player goes Idle and the Idle handler reports
  // live.error (with the usual retry).
  _growingReadStream(file, live) {
    let fd = null;
    let pos = 0;
    let closed = false;
    let pending = false;
    let settled = false;
    let timer = null;
    live.done.then(
      () => { settled = true; },
      () => { settled = true; },
    );
    const closeFd = () => {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) { /* already closed */ }
        fd = null;
      }
    };
    const stream = new Readable({
      read() { tryPull(); },
      destroy(err, cb) {
        closed = true;
        if (timer) clearTimeout(timer);
        closeFd();
        cb(err);
      },
    });
    const tryPull = () => {
      if (pending || closed) return;
      pending = true;
      try {
        if (fd === null) fd = fs.openSync(file, 'r');
        const buf = Buffer.allocUnsafe(65536);
        const n = fs.readSync(fd, buf, 0, buf.length, pos);
        if (n > 0) {
          pos += n;
          pending = false;
          stream.push(buf.subarray(0, n));
          return;
        }
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          pending = false; // writer has not created the file yet
          timer = setTimeout(tryPull, 150);
          return;
        }
        pending = false;
        if (!closed) stream.destroy(err);
        return;
      }
      if (settled) {
        pending = false;
        stream.push(null);
        closeFd();
        return;
      }
      pending = false;
      timer = setTimeout(tryPull, 150);
    };
    return stream;
  }

  _signalLive(signal) {
    const live = this._live;
    if (!live) return;
    try { live.yt?.kill(signal); } catch (_) { /* unsupported signal here */ }
    try { live.ff?.kill(signal); } catch (_) { /* unsupported signal here */ }
  }

  isConnected() {
    return Boolean(this.connection && this.player);
  }

  async connect(channelId) {
    if (this.connection && this.channelId === channelId && this.player) return this.connection;
    await ensureYtDlp(this.app).catch(() => {}); // warm the download; play() surfaces real errors
    const guild = this.app.client.guilds.cache.get(this.guildId);
    if (!guild) throw new Error('guild not found');
    if (this.connection) {
      try {
        this.connection.destroy();
      } catch (_) { /* already gone */ }
      this.connection = null;
      this.player = null;
    }
    const existing = getVoiceConnection(this.guildId);
    if (existing && existing.joinConfig?.channelId !== channelId) {
      try {
        existing.destroy();
      } catch (_) { /* already gone */ }
    }
    this.connection = joinVoiceChannel({
      channelId,
      guildId: this.guildId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
    this.player = createAudioPlayer();
    this.player.on('stateChange', (oldState, newState) => {
      if (newState.status === AudioPlayerStatus.Playing && this.current && !this._started) {
        this._started = true;
        if (this.callbacks.onStart) this.callbacks.onStart(this.current);
      }
      if (newState.status === AudioPlayerStatus.Idle && this.current) {
        const record = this.current;
        const live = this._live;
        const wasStopping = this._stopping;
        this._stopping = false;
        this.current = null;
        this.resource = null;
        this._live = null;
        if (live && live.error && !wasStopping) {
          try { live.ws?.destroy(); } catch (_) { /* already closed */ }
          try { fs.unlinkSync(live.tmp); } catch (_) { /* already removed */ }
          if (this.callbacks.onException) this.callbacks.onException(new Error(live.error), record);
          return;
        }
        if (live) {
          if (!wasStopping && live.ok) {
            // Full playthrough: promote the temp file to the cache copy.
            try {
              if (this._currentCacheFile && !fs.existsSync(this._currentCacheFile)) {
                fs.renameSync(live.tmp, this._currentCacheFile);
              } else {
                fs.unlinkSync(live.tmp);
              }
            } catch (_) { /* cache is best-effort */ }
          } else {
            try { live.yt?.kill(); } catch (_) { /* already gone */ }
            try { live.ff?.kill(); } catch (_) { /* already gone */ }
            try { live.ws?.destroy(); } catch (_) { /* already closed */ }
            try { fs.unlinkSync(live.tmp); } catch (_) { /* already removed */ }
          }
        }
        if (this.callbacks.onEnd) this.callbacks.onEnd(wasStopping ? 'stopped' : 'finished', record);
      }
    });
    this.player.on('error', (err) => {
      if (this.callbacks.onException) this.callbacks.onException(err, this.current);
    });
    this.connection.subscribe(this.player);
    this.channelId = channelId;
    await entersState(this.connection, VoiceConnectionStatus.Ready, 20000).catch(() => {});
    return this.connection;
  }

  // Waits until `file` holds roughly `rate * 3` bytes of audio (never more
  // than 8 seconds wall-clock), so playback does not start into a starving
  // pipe. Returns early when the pipeline finished or failed.
  async _bufferBeforeStart(live, file) {
    if (!live) return;
    const rate = this._netBps || 16000;
    const need = Math.min(Math.round(rate * 3), 500000);
    const t0 = Date.now();
    let done = false;
    live.done.then(() => { done = true; }, () => { done = true; });
    while (Date.now() - t0 < 8000) {
      if (done || live.error) return;
      let size = 0;
      try { size = fs.statSync(file).size; } catch (_) { size = 0; }
      if (size >= need) return;
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 150);
        if (typeof t.unref === 'function') t.unref();
      });
    }
  }

  async play(record) {
    if (!this.player || !this.connection) throw new Error('native player is not connected');
    if (!record || !record.uri) throw new Error('track has no URL');
    this.current = record;
    this._started = false;
    this._stopping = false;
    this._currentCacheFile = this._cachePath(record);
    let input;
    if (fs.existsSync(this._currentCacheFile)) {
      this._readStream = fs.createReadStream(this._currentCacheFile);
      input = this._readStream;
    } else {
      // Adopt an already-running pipeline (preflight from the search
      // results, prefetch of this very track) or start a new one. Playback
      // reads the temp file as it grows: the first audio lands as soon as
      // extraction + the first fragments finish, and anything already
      // downloaded is playable from byte 0 immediately.
      const entry = await this._openShared(record, 'play');
      if (this._stopping || this.current !== record) {
        if (entry.origin === 'play') this._killLive(entry.live, true);
        return; // stopped while opening the source
      }
      this._live = entry.live;
      input = this._growingReadStream(entry.tmp, entry.live);
      // YouTube-style lead-in: hold the first frame until a few seconds of
      // audio are on disk (scaled to the estimated link speed) so a slow
      // connection does not chop the opening words. Capped at 8s so a
      // stalled pipeline still fails visibly instead of hiding behind it.
      await this._bufferBeforeStart(entry.live, entry.tmp);
      if (this._stopping || this.current !== record) {
        if (entry.origin === 'play') this._killLive(entry.live, true);
        return; // stopped while buffering
      }
    }
    // Volume has to run on PCM: inline volume transformers only exist on
    // PCM resources (they crash on opus packets), so the Ogg Opus stream is
    // decoded once here and the player applies the volume itself — live,
    // no re-encode when the slider moves. The Ogg path stays as the
    // fallback when no usable ffmpeg is around (volume then only takes
    // effect on the next track).
    this._killDecode();
    let resource;
    if (ffmpegUsable()) {
      const dec = spawn(ffmpegPath || 'ffmpeg', ['-loglevel', '0', '-i', 'pipe:0', '-vn', '-ar', '48000', '-ac', '2', '-f', 's16le', 'pipe:1'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      dec.on('error', () => {});
      dec.stdin.on('error', () => {}); // player stopped mid-stream: EPIPE is normal
      dec.stdout.on('error', () => {});
      dec.stderr.on('data', () => {});
      this._decode = dec;
      input.pipe(dec.stdin);
      resource = createAudioResource(dec.stdout, {
        inputType: StreamType.Raw,
        metadata: record,
        inlineVolume: true,
      });
    } else {
      // Ogg Opus container straight into the player (see the note above
      // about StreamType.Opus vs OggOpus) — no live volume on this path.
      resource = createAudioResource(input, {
        inputType: StreamType.OggOpus,
        metadata: record,
      });
    }
    this.resource = resource;
    if (this.resource.volume) this.resource.volume.setVolume(Math.max(0, this.volumePct / 100));
    this.player.play(this.resource);
  }

  _killDecode() {
    const dec = this._decode;
    this._decode = null;
    if (!dec) return;
    try { dec.stdin?.destroy(); } catch (_) { /* already closed */ }
    try { dec.stdout?.destroy(); } catch (_) { /* already closed */ }
    try { dec.kill(); } catch (_) { /* already gone */ }
  }

  async stopTrack() {
    if (!this.player) return;
    this._stopping = true;
    this._killDecode();
    this._cleanupLive(true);
    try {
      this.player.stop(true);
    } catch (_) { /* already idle */ }
  }

  async setPaused(paused) {
    if (!this.player) return;
    if (paused) {
      this.player.pause();
      this._signalLive('SIGSTOP');
    } else {
      this.player.unpause();
      this._signalLive('SIGCONT');
    }
  }

  async setVolume(percent) {
    this.volumePct = Math.min(100, Math.max(0, Number(percent) || 0));
    if (this.resource && this.resource.volume) {
      this.resource.volume.setVolume(this.volumePct / 100);
    }
  }

  async setFilters() {
    // The native engine has no equalizer/timescale filters; volume boost
    // above 100% is handled by capping at the player volume instead.
  }

  getPosition() {
    return this.resource ? Number(this.resource.playbackDuration) || 0 : 0;
  }

  async destroy() {
    this.current = null;
    this.resource = null;
    this._killDecode();
    this._cleanupLive(true);
    // Kill any background downloads (preflight/prefetch) this adapter owns.
    for (const [key, entry] of [...this._bg.entries()]) {
      this._bg.delete(key);
      if (entry.live) this._killLive(entry.live, true);
      else entry.promise.then((e) => this._killLive(e.live, true)).catch(() => {});
    }
    try {
      if (this._readStream) this._readStream.destroy();
    } catch (_) { /* already closed */ }
    this._readStream = null;
    try {
      if (this.player) this.player.stop(true);
    } catch (_) { /* already stopped */ }
    try {
      if (this.connection) this.connection.destroy();
    } catch (_) { /* already gone */ }
    this.connection = null;
    this.player = null;
    this.channelId = null;
  }
}

module.exports = { NativeAdapter, searchNative, resolveNative, ensureYtDlp, ytDlpPath, ytDlpArgs, audioFormatFor };
