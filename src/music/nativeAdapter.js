'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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

// Make play-dl's ffmpeg lookups find the npm-shipped static binary even on
// hosts without ffmpeg installed (e.g. Pterodactyl Node containers).
try {
  const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
  if (ffmpegInstaller && ffmpegInstaller.path) {
    // Some hosts (Pterodactyl npm policies) block the installer's chmod
    // postinstall — make the binary executable ourselves, best-effort.
    try {
      fs.chmodSync(ffmpegInstaller.path, 0o755);
    } catch (_) { /* already executable or read-only filesystem */ }
    const dir = path.dirname(ffmpegInstaller.path);
    if (!(process.env.PATH || '').split(path.delimiter).includes(dir)) {
      process.env.PATH = `${dir}${path.delimiter}${process.env.PATH || ''}`;
    }
  }
} catch (_) { /* play-dl will fall back to a system ffmpeg if present */ }

let playdl = null;
try {
  playdl = require('play-dl');
} catch (_) {
  playdl = null;
}

// Native (Lavalink-free) adapter: @discordjs/voice + play-dl streams.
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

  // Downloads the full transcoded track to a local file first. Playing
  // from disk afterwards makes mid-song network jitter (the usual cause
  // of cuts/stutter) irrelevant — only the initial load waits.
  _downloadToCache(record, dest) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { fs.unlinkSync(dest); } catch (_) { /* partial file cleanup */ }
        reject(err);
      };
      playdl
        .stream(record.uri, { discordPlayer: true, quality: 2 })
        .then((streamed) => {
          const ws = fs.createWriteStream(dest);
          ws.on('error', fail);
          ws.on('finish', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
          streamed.stream.on('error', fail);
          streamed.stream.pipe(ws);
        })
        .catch(fail);
    });
  }

  isConnected() {
    return Boolean(this.connection && this.player);
  }

  async connect(channelId) {
    if (this.connection && this.channelId === channelId && this.player) return this.connection;
    if (!playdl) throw new Error('native music engine unavailable (play-dl not installed)');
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
        const reason = this._stopping ? 'stopped' : 'finished';
        this._stopping = false;
        this.current = null;
        this.resource = null;
        if (this.callbacks.onEnd) this.callbacks.onEnd(reason, record);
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
    const cacheFile = this._cachePath(record);
    if (!fs.existsSync(cacheFile)) {
      await this._downloadToCache(record, cacheFile);
    }
    if (this._stopping || this.current !== record) return; // stopped while downloading
    this._readStream = fs.createReadStream(cacheFile);
    this.resource = createAudioResource(this._readStream, {
      inputType: StreamType.Opus,
      inlineVolume: true,
      metadata: record,
    });
    if (this.resource.volume) this.resource.volume.setVolume(Math.max(0, this.volumePct / 100));
    this.player.play(this.resource);
  }

  async stopTrack() {
    if (!this.player) return;
    this._stopping = true;
    try {
      this.player.stop(true);
    } catch (_) { /* already idle */ }
  }

  async setPaused(paused) {
    if (!this.player) return;
    if (paused) this.player.pause();
    else this.player.unpause();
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

module.exports = { NativeAdapter, hasPlaydl: () => Boolean(playdl) };
