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
const { spawn, execFile } = require('child_process');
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
    this._currentCacheFile = null;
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
  async _openLiveSource(record, tmpDest) {
    const bin = await ensureYtDlp(this.app);
    const yt = spawn(
      bin,
      ytDlpArgs(['-q', '--no-playlist', '--socket-timeout', '15', '--retries', '3', '--extractor-retries', '3', '--concurrent-fragments', '4', '-f', 'bestaudio[ext=m4a]/bestaudio/best', '-o', '-', record.uri]),
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const ff = spawn(ffmpegPath || 'ffmpeg', ['-analyzeduration', '0', '-loglevel', '0', '-i', 'pipe:0', '-vn', '-ar', '48000', '-ac', '2', '-f', 'opus', 'pipe:1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const ws = fs.createWriteStream(tmpDest);
    const live = { yt, ff, ws, tmp: tmpDest, ok: false, error: null, done: null };
    let errText = '';
    const noteErr = (d) => {
      errText = (errText + d.toString()).slice(-1200);
    };
    yt.stderr.on('data', noteErr);
    ff.stderr.on('data', noteErr);
    ws.on('error', () => {});
    live.done = new Promise((resolve) => {
      let ytClosed = false;
      let ffClosed = false;
      const maybeDone = () => {
        if (ytClosed && ffClosed) {
          if (!live.error) live.ok = true;
          resolve();
        }
      };
      yt.on('close', (code) => {
        if (code !== 0 && !live.error) {
          live.error = `yt-dlp exited with code ${code}`;
        }
        ytClosed = true;
        maybeDone();
      });
      ff.on('close', (code) => {
        if (code !== 0 && !live.error) {
          live.error = `ffmpeg exited with code ${code}`;
        }
        ffClosed = true;
        maybeDone();
      });
      yt.on('error', (err) => {
        if (!live.error) live.error = err.message;
        ytClosed = true;
        maybeDone();
      });
      ff.on('error', (err) => {
        if (!live.error) live.error = err.message;
        ffClosed = true;
        maybeDone();
      });
    });
    live.done.then(() => {
      if (live.error) {
        const detail = errText.trim().split('\n').filter(Boolean).slice(-2).join(' | ');
        live.error = detail ? `${live.error} — ${detail}` : live.error;
      }
    });
    yt.stdout.pipe(ff.stdin);
    ff.stdout.pipe(ws);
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
    }
    // yt-dlp (and the cache file it writes) emit an Ogg Opus CONTAINER
    // (starts with "OggS"), not raw packets. Declaring StreamType.Opus here
    // made the player treat container bytes as opus packets: the resource
    // "ended" instantly, the panel jumped to Now playing, and Discord heard
    // nothing. OggOpus runs the built-in demuxer, which extracts real opus
    // packets — and the player stays in Buffering (panel: "Loading...")
    // until audio actually flows.
    // NOTE: no inlineVolume either — volume transformers expect PCM frames
    // and crash ("offset is out of bounds") on opus packets. Native volume
    // is therefore store-only.
    this.resource = createAudioResource(input, {
      inputType: StreamType.OggOpus,
      metadata: record,
    });
    if (this.resource.volume) this.resource.volume.setVolume(Math.max(0, this.volumePct / 100));
    this.player.play(this.resource);
  }

  async stopTrack() {
    if (!this.player) return;
    this._stopping = true;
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

module.exports = { NativeAdapter, searchNative, resolveNative, ensureYtDlp, ytDlpPath, ytDlpArgs };
