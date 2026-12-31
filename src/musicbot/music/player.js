'use strict';

const { createAudioPlayer, AudioPlayerStatus, NoSubscriberBehavior } = require('@discordjs/voice');
const { Queue } = require('./queue');
const { normalizeQuality, qualityLabel, isHd, toggleHd } = require('./quality');
const { UserError, describeError } = require('../utils/errors');
const em = require('../emojis');

// "Fry" mode: intentionally extreme amplification + cave-like echo.
// Note: volume is clipped by audio pipeline; multiplier is capped to a huge but parseable value.
const FRY_FFMPEG_ARGS = [
  '-hide_banner',
  '-loglevel',
  'error',
  '-i',
  'pipe:0',
  '-analyzeduration',
  '0',
  '-af',
  'volume=999999999,aecho=0.95:0.98:1200|700|350|120:0.85|0.7|0.55|0.35,aecho=0.9:0.9:1800:0.4',
  '-f',
  's16le',
  '-ar',
  '48000',
  '-ac',
  '2',
  'pipe:1',
];

/**
 * One guild's playback session: queue, audio player, voice connection and
 * panel. Every mutation runs through the guild lock so two commands can never
 * fight over the same player.
 */
class GuildPlayer {
  constructor({
    guildId,
    config,
    logger,
    engine,
    voice,
    panel,
    settings,
    lock,
    bots = null,
    uploads = null,
    createPlayer = createAudioPlayer,
  }) {
    this.guildId = guildId;
    this.config = config;
    this.logger = logger;
    this.engine = engine;
    this.voice = voice;
    this.panel = panel;
    this.settings = settings;
    this.lock = lock;

    this.queue = new Queue({
      limit: settings.queueLimit ?? config.queueLimit,
      loopMode: settings.loopMode ?? config.defaultLoopMode,
    });
    this.volume = settings.volume ?? config.defaultVolume;
    // Quality: the configured tier, plus the per-guild HD toggle on top.
    this.baseQuality = normalizeQuality(config.audioQuality);
    this.quality = normalizeQuality(settings.quality ?? this.baseQuality);
    // Where the current stream started (a seek restarts the stream at an
    // offset, so the position is offset + how long this stream has played).
    this.positionOffsetMs = 0;
    // The music bot account serving this guild, from the pool (null = the
    // main bot client, which is what a single-bot setup always uses).
    this.bot = null;
    this.bots = bots;
    // Uploaded files on disk: deleted when they leave the player or age out.
    this.uploads = uploads;
    this.lastSweep = 0;
    this.fry = false;
    this.volumeBeforeFry = null;
    this.failedTrackKey = null;
    this.failedTrackCount = 0;
    this.connection = null;
    this.resourceHandle = null;
    this.textChannelId = settings.panelChannelId || null;
    this.panelMessageId = settings.panelMessageId || null;
    this.destroyed = false;
    this._lastEnqueueUrls = new Map();
    this.idleTimer = null;
    // Set while we stop the player ourselves, so the Idle transition we cause
    // is not mistaken for a track that finished.
    this.suppressIdle = false;
    // 'play' | 'skip' | null - used to show loading GIFs in the panel.
    this.loading = null;

    this.audioPlayer = createPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    this.audioPlayer.on('stateChange', (oldState, newState) => {
      this.onStateChange(oldState, newState);
    });
    this.audioPlayer.on('error', (error) => {
      this.logger.error('audio player error', {
        guildId: this.guildId,
        track: this.queue.current ? this.queue.current.title : null,
        error: describeError(error),
      });
      this.handleFailure();
    });
  }

  get status() {
    const status = this.audioPlayer.state.status;
    if (status === AudioPlayerStatus.Playing || status === AudioPlayerStatus.Buffering) return 'playing';
    if (status === AudioPlayerStatus.Paused || status === AudioPlayerStatus.AutoPaused) return 'paused';
    return 'idle';
  }

  get current() {
    return this.queue.current;
  }

  get elapsedMs() {
    const resource = this.audioPlayer.state.resource || (this.resourceHandle && this.resourceHandle.resource);
    const played = resource && Number.isFinite(resource.playbackDuration) ? resource.playbackDuration : 0;
    const total = this.positionOffsetMs + played;
    const duration = this.current ? this.current.durationMs : 0;
    if (duration > 0) return Math.min(total, duration);
    return Math.max(0, total);
  }

  snapshot() {
    return {
      guildId: this.guildId,
      status: this.status,
      current: this.current,
      elapsedMs: this.elapsedMs,
      positionMs: this.elapsedMs,
      volume: this.volume,
      maxVolume: this.config.maxVolume,
      loopMode: this.queue.loopMode,
      queue: this.queue.upcoming,
      queueSize: this.queue.size,
      connectedChannelId: this.connection ? this.connection.joinConfig.channelId : null,
      destroyed: this.destroyed,
      loading: this.loading || null,
      quality: this.quality,
      qualityLabel: qualityLabel(this.quality),
      hd: isHd(this.quality),
      seekStepSeconds: this.config.seekStepSeconds ?? 10,
      botId: this.bot ? this.bot.id : null,
      botLabel: this.bot ? this.bot.label : this.config.primaryBotLabel || 'Main bot',
    };
  }

  onStateChange(oldState, newState) {
    this.logger.debug('player state', { guildId: this.guildId, from: oldState.status, to: newState.status });

    if (newState.status === AudioPlayerStatus.Idle && oldState.status !== AudioPlayerStatus.Idle) {
      if (this.suppressIdle) {
        this.refreshPanel();
        return;
      }
      this.handleTrackEnd().catch((error) => {
        this.logger.error('handleTrackEnd failed', { guildId: this.guildId, error: describeError(error) });
      });
      return;
    }
    this.refreshPanel();
  }

  async handleTrackEnd() {
    if (this.destroyed) return;
    this.cleanupResource();

    await this.lock.run(this.guildId, async () => {
      if (this.destroyed) return;
      const loopMode = this.queue.loopMode;

      if (loopMode === 'track' && this.queue.current) {
        const track = this.queue.current;
        const key = track.url || track.title || 'unknown';
        if (this.failedTrackKey === key && this.failedTrackCount >= 3) {
          this.logger.warn('stopping track loop after repeated failures', {
            guildId: this.guildId,
            track: track.title,
            failures: this.failedTrackCount,
          });
          this.queue.current = null;
          this.failedTrackKey = null;
          this.failedTrackCount = 0;
          this.scheduleAutoLeave();
          this.refreshPanel();
          this.syncVoiceStatus().catch(() => {});
          return;
        }
        this.logger.info('looping track', { guildId: this.guildId, track: track.title });
        try {
          await this.startTrack(track);
        } catch (_) {
          // Failure counter is tracked in startTrack; next idle/end will stop after limit.
          this.stopPlayerSilently();
          this.scheduleAutoLeave();
          this.refreshPanel();
          this.syncVoiceStatus().catch(() => {});
        }
        return;
      }

      if (loopMode === 'queue' && this.queue.current) {
        this.queue.requeueCurrent();
      }

      const next = await this.startNext();
      this.sweepUploads();
      if (!next) {
        this.logger.info('queue finished', { guildId: this.guildId });
        this.scheduleAutoLeave();
        this.refreshPanel();
        if (this.panel && typeof this.panel.cleanupPanelMessage === 'function') {
          await this.panel.cleanupPanelMessage(this).catch(() => {});
        }
      }
    });
  }

  /**
   * Start the next queued track, stepping over unplayable ones so one bad entry
   * does not stall the queue. Gives up after 5 failures in a row (source down).
   * Assumes the lock is held. Returns the track that started, or null.
   */
  async startNext(options) {
    for (let failures = 0; failures < 5; failures += 1) {
      const next = this.queue.shift();
      if (!next) break;
      try {
        await this.startTrack(next, options);
        return this.queue.current;
      } catch (error) {
        this.logger.warn('skipping unplayable track', {
          guildId: this.guildId,
          track: next.title,
          error: describeError(error),
        });
      }
    }
    this.stopPlayerSilently();
    this.queue.current = null;
    return null;
  }

  async handleFailure() {
    if (this.destroyed) return;
    this.cleanupResource();
    await this.lock.run(this.guildId, async () => {
      if (this.destroyed) return;
      const failed = this.queue.current;
      this.logger.warn('skipping failed track', {
        guildId: this.guildId,
        track: failed ? failed.title : null,
      });

      // Try one fallback source/search before giving up on this track.
      if (failed && !failed._fallbackTried && failed.title) {
        try {
          const q = [failed.artist || failed.author, failed.title].filter(Boolean).join(' - ').trim() || failed.title;
          const results = await this.engine.search(q, {
            limit: 3,
            requester: { id: failed.requesterId || null, name: failed.requesterName || null },
          });
          const alt = (results || []).find((r) => r && r.url && r.url !== failed.url);
          if (alt) {
            alt._fallbackTried = true;
            this.logger.warn('trying fallback after stream failure', {
              guildId: this.guildId,
              from: failed.url,
              to: alt.url,
              query: q,
            });
            await this.startTrack(alt);
            return;
          }
        } catch (fallbackError) {
          this.logger.warn('fallback after failure failed', {
            guildId: this.guildId,
            error: describeError(fallbackError),
          });
        }
      }

      const next = this.queue.shift();
      if (!next) {
        this.queue.current = null;
        this.scheduleAutoLeave();
        this.refreshPanel();
        return;
      }
      try {
        await this.startTrack(next);
      } catch (error) {
        this.logger.error('could not start the next track after a failure', { error: describeError(error) });
        this.stopPlayerSilently();
        this.queue.current = null;
        this.scheduleAutoLeave();
        this.refreshPanel();
      }
    });
  }

  /**
   * The music bot account for this guild. Without a pool (single-bot setups and
   * the unit tests) there is nothing to pick: the main client does the work.
   */
  ensureBot() {
    if (!this.bots) return null;
    if (this.bot && this.bots.isUsable(this.bot, this.guildId)) return this.bot;
    const assigned = this.bots.acquire(this.guildId);
    if (!assigned) throw this.bots.explainUnavailable(this.guildId);
    this.bot = assigned;
    return assigned;
  }

  async connect(channel) {
    this.voiceChannel = channel || this.voiceChannel;
    const bot = this.ensureBot();
    this.connection = await this.voice.join(channel, { bot });
    if (this.connection) this.connection.subscribe(this.audioPlayer);
    return this.connection;
  }

  shortNowPlaying(track = this.current) {
    if (!track) return '';
    const title = String(track.title || '').trim();
    const artist = String(track.artist || track.author || '').trim();
    let raw = title;
    if (artist && title && !title.toLowerCase().includes(artist.toLowerCase())) raw = artist + ' - ' + title;
    raw = raw.replace(/\s+/g, ' ').trim();
    return raw.length > 80 ? raw.slice(0, 77) + '...' : raw;
  }

  async syncVoiceStatus() {
    const channel = this.voiceChannel;
    const track = this.current;
    const playing = Boolean(track && (this.status === 'playing' || this.status === 'paused'));
    const name = this.shortNowPlaying(track);

    // Bot presence (best-effort).
    try {
      const client = this.panel?.client;
      if (client?.user) {
        if (playing) {
          await client.user.setPresence({
            status: 'online',
            activities: [{ name: name || 'Music', type: 2 }],
          });
        } else {
          await client.user.setPresence({
            status: 'idle',
            activities: [{ name: 'AFK', type: 0 }],
          });
        }
      }
    } catch {
      /* presence update is best-effort */
    }

    // Voice channel status (best-effort).
    if (!channel || typeof channel.setStatus !== 'function') return;
    try {
      if (playing) {
        const status =
          this.status === 'paused'
            ? `${em.e('musicPause')} ${name}`.slice(0, 500)
            : `${em.e('musicStatus')} ${name}`.slice(0, 500);
        await channel.setStatus(status);
      } else {
        await channel.setStatus('');
      }
    } catch (_) {
      // Voice channel status is best-effort (permissions/API support may vary).
    }
  }

  /** Start a specific track right now (assumes lock held or caller owns flow). */
  async startTrack(track, { loadingMode = 'play', seekMs = 0 } = {}) {
    if (this.destroyed) return false;
    this.cancelAutoLeave();
    this.loading = loadingMode;
    // Show loading state immediately (gif) while resolving/streaming.
    this.queue.setCurrent(track);
    this.refreshPanel();

    const startAt = Math.max(0, Math.round(Number(seekMs) || 0));
    this.positionOffsetMs = startAt;

    try {
      const handle = await this.engine.createResource(track, {
        ...(this.fry ? { ffmpegArgs: FRY_FFMPEG_ARGS } : {}),
        quality: this.quality,
        seekMs: startAt,
      });
      this.cleanupResource();
      this.resourceHandle = handle;
      if (typeof handle.setVolume === 'function') {
        handle.setVolume(this.fry ? 100 : this.volume);
      } else if (handle.resource.volume && typeof handle.resource.volume.setVolume === 'function') {
        handle.resource.volume.setVolume(this.fry ? 1 : this.volume / 100);
      }
      this.queue.setCurrent(track);
      this.audioPlayer.play(handle.resource);
      if (this.connection) this.connection.subscribe(this.audioPlayer);
      this.loading = null;
      this.failedTrackKey = null;
      this.failedTrackCount = 0;
      this.logger.info('playing', {
        guildId: this.guildId,
        track: track.title,
        duration: track.duration,
        source: track.source,
      });
      this.refreshPanel();
      this.syncVoiceStatus().catch(() => {});
      return true;
    } catch (error) {
      this.loading = null;
      const failKey = track ? track.url || track.title || 'unknown' : 'unknown';
      this.failedTrackCount = this.failedTrackKey === failKey ? this.failedTrackCount + 1 : 1;
      this.failedTrackKey = failKey;
      this.logger.error('start track failed', {
        guildId: this.guildId,
        track: track ? track.title : null,
        failures: this.failedTrackCount,
        error: describeError(error),
      });

      // Fallback: if the direct/URL stream failed, try searching YouTube by title once.
      if (!track?._fallbackTried && track?.title) {
        try {
          const q = [track.artist || track.author, track.title].filter(Boolean).join(' - ').trim() || track.title;
          const results = await this.engine.search(q, {
            limit: 3,
            requester: { id: track.requesterId || null, name: track.requesterName || null },
          });
          const alt = (results || []).find((r) => r && r.url && r.url !== track.url);
          if (alt) {
            this.logger.warn('trying fallback source for failed track', {
              guildId: this.guildId,
              from: track.url,
              to: alt.url,
              query: q,
            });
            alt._fallbackTried = true;
            return await this.startTrack(alt, { loadingMode });
          }
        } catch (fallbackError) {
          this.logger.warn('fallback search failed', { guildId: this.guildId, error: describeError(fallbackError) });
        }
      }

      throw error instanceof UserError
        ? error
        : new UserError('I could not play that track. Skipping it.', { code: 'PLAY_FAILED' });
    }
  }

  /** Add tracks and start playback if nothing is playing. */
  async enqueue(tracks, { channel, textChannelId, allowDuplicate = false, sourceUrl = null } = {}) {
    return this.lock.run(this.guildId, async () => {
      if (this.destroyed) throw new UserError('This player is closed. Use /play again.', { code: 'PLAYER_DESTROYED' });
      // Checked inside the lock, recorded only after success, so a failed add can be retried.
      if (sourceUrl && Date.now() - (this._lastEnqueueUrls.get(sourceUrl) || 0) < 60000) {
        throw new UserError('This playlist/link was just added recently. Wait a bit before adding it again.', {
          code: 'DUPLICATE_PLAYLIST',
        });
      }
      if (channel) await this.connect(channel);

      const list = Array.isArray(tracks) ? tracks : [tracks];
      const wasIdle = this.status === 'idle' && !this.current;
      const { added, skipped } = this.queue.addMany(list, { allowDuplicate });

      if (textChannelId) this.textChannelId = textChannelId;

      if (added.length > 0 && (wasIdle || this.status === 'idle')) {
        if (!(await this.startNext()))
          throw new UserError('I could not play that. Try another link.', { code: 'PLAY_FAILED' });
      } else {
        this.refreshPanel();
      }
      if (sourceUrl && added.length > 0) this._lastEnqueueUrls.set(sourceUrl, Date.now());

      return { added, skipped };
    });
  }

  async pause() {
    return this.lock.run(this.guildId, async () => {
      if (this.status !== 'playing') throw new UserError('Nothing is playing right now.', { code: 'NOT_PLAYING' });
      const ok = this.audioPlayer.pause();
      if (ok) {
        this.refreshPanel();
        this.syncVoiceStatus().catch(() => {});
      }
      return ok;
    });
  }

  async resume() {
    return this.lock.run(this.guildId, async () => {
      if (this.status !== 'paused') throw new UserError('Playback is not paused.', { code: 'NOT_PAUSED' });
      const ok = this.audioPlayer.unpause();
      if (ok) {
        this.refreshPanel();
        this.syncVoiceStatus().catch(() => {});
      }
      return ok;
    });
  }

  async skip() {
    return this.lock.run(this.guildId, async () => {
      if (!this.current) throw new UserError('Nothing is playing to skip.', { code: 'NOTHING_TO_SKIP' });
      const skipped = this.current;
      if (this.queue.loopMode === 'track') {
        // Skipping must escape a track loop, otherwise /skip does nothing.
        this.queue.setLoop('off');
      }
      this.loading = 'skip';
      this.refreshPanel();
      this.cleanupResource();
      const next = await this.startNext({ loadingMode: 'skip' });
      if (!next) {
        this.loading = null;
        this.stopPlayerSilently();
        this.queue.current = null;
        this.scheduleAutoLeave();
      }
      this.refreshPanel();
      return { skipped, next };
    });
  }

  async previous() {
    return this.lock.run(this.guildId, async () => {
      const track = this.queue.previous();
      if (!track) throw new UserError('There is no previous track.', { code: 'NO_PREVIOUS' });
      this.loading = 'skip';
      this.refreshPanel();
      this.cleanupResource();
      await this.startTrack(track, { loadingMode: 'skip' });
      return track;
    });
  }

  async replay() {
    return this.lock.run(this.guildId, async () => {
      const track = this.current;
      if (!track) throw new UserError('Nothing is playing to replay.', { code: 'NOTHING_TO_REPLAY' });
      this.loading = 'play';
      this.refreshPanel({ immediate: true });
      this.cleanupResource();
      await this.startTrack(track, { loadingMode: 'play' });
      return track;
    });
  }

  async stop({ clear = true } = {}) {
    return this.lock.run(this.guildId, async () => {
      const stopped = this.current;
      this.cleanupResource();
      this.stopPlayerSilently();
      this.queue.current = null;
      if (clear) {
        const cleared = this.queue.upcoming;
        this.queue.clear();
        this._lastEnqueueUrls.clear();
        for (const track of cleared) this.releaseUpload(track);
        if (stopped) this.releaseUpload(stopped);
      }
      this.scheduleAutoLeave();
      this.syncVoiceStatus().catch(() => {});
      if (clear && this.panel && typeof this.panel.cleanupPanelMessage === 'function') {
        await this.panel.cleanupPanelMessage(this).catch(() => {});
      } else {
        this.refreshPanel();
      }
      return stopped;
    });
  }

  async setVolume(value) {
    return this.lock.run(this.guildId, async () => {
      const clamped = Math.max(0, Math.min(this.config.maxVolume, Math.round(value)));
      this.volume = clamped;
      if (this.resourceHandle && typeof this.resourceHandle.setVolume === 'function') {
        this.resourceHandle.setVolume(clamped);
      } else if (this.resourceHandle && this.resourceHandle.resource.volume) {
        this.resourceHandle.resource.volume.setVolume(clamped / 100);
      }
      if (this.settings) this.settings.setVolume(this.guildId, clamped);
      this.refreshPanel();
      return clamped;
    });
  }

  async toggleFry() {
    return this.lock.run(this.guildId, async () => {
      this.fry = !this.fry;
      if (this.fry) {
        this.volumeBeforeFry = this.volume;
        this.volume = this.config.maxVolume;
        if (this.settings) this.settings.setVolume(this.guildId, this.volume);
      } else {
        if (Number.isFinite(this.volumeBeforeFry)) this.volume = this.volumeBeforeFry;
        this.volumeBeforeFry = null;
        if (this.settings) this.settings.setVolume(this.guildId, this.volume);
      }

      const track = this.current;
      if (track && (this.status === 'playing' || this.status === 'paused')) {
        this.loading = 'play';
        this.refreshPanel({ immediate: true });
        this.cleanupResource();
        await this.startTrack(track, { loadingMode: 'play' });
      } else {
        this.refreshPanel();
      }
      return this.fry;
    });
  }

  /**
   * Restart the current track at `ms`. A seek is a short re-resolve of the
   * stream from that point, so the elapsed time keeps counting from the offset.
   */
  async restartAt(ms, { loadingMode = 'play' } = {}) {
    const track = this.current;
    if (!track) throw new UserError('Nothing is playing right now.', { code: 'NOT_PLAYING' });
    const applied = this.clampPosition(ms, track);
    this.loading = loadingMode;
    this.refreshPanel({ immediate: true });
    this.cleanupResource();
    this.stopPlayerSilently();
    await this.startTrack(track, { loadingMode, seekMs: applied });
    return applied;
  }

  clampPosition(ms, track = this.current) {
    const duration = track ? track.durationMs : 0;
    const value = Math.max(0, Math.round(Number(ms) || 0));
    if (duration <= 0) return value;
    // Leave a second of audio so seeking to the end does not end the track instantly.
    return Math.min(value, Math.max(0, duration - 1000));
  }

  async seekTo(ms) {
    return this.lock.run(this.guildId, async () => {
      if (!this.current) throw new UserError('Nothing is playing to seek in.', { code: 'NOTHING_TO_SEEK' });
      return await this.restartAt(ms, { loadingMode: 'seek' });
    });
  }

  async seekBy(deltaMs) {
    return this.lock.run(this.guildId, async () => {
      if (!this.current) throw new UserError('Nothing is playing to seek in.', { code: 'NOTHING_TO_SEEK' });
      return await this.restartAt(this.elapsedMs + (Number(deltaMs) || 0), { loadingMode: 'seek' });
    });
  }

  /** Switch quality and keep the position, so HD is audible right where you are. */
  async setQuality(quality, { restart = true } = {}) {
    return this.lock.run(this.guildId, async () => {
      const next = normalizeQuality(quality);
      if (next === this.quality) return this.quality;
      this.quality = next;
      if (this.settings && typeof this.settings.setQuality === 'function') {
        this.settings.setQuality(this.guildId, next);
      }
      if (restart && this.current && (this.status === 'playing' || this.status === 'paused')) {
        await this.restartAt(this.elapsedMs, { loadingMode: 'play' });
      } else {
        this.refreshPanel();
      }
      return this.quality;
    });
  }

  async toggleHd() {
    const next = toggleHd(this.quality, this.baseQuality);
    await this.setQuality(next);
    return isHd(this.quality);
  }

  /** Drop a cached upload once nothing can still play it. */
  releaseUpload(track) {
    if (!this.uploads || !track || !track.localPath) return false;
    if (this.queue.current === track || this.queue.tracks.includes(track)) return false;
    return this.uploads.release(track);
  }

  /** Age out old uploads; cheap, and throttled so it never runs per command. */
  sweepUploads(force = false) {
    if (!this.uploads || typeof this.uploads.sweep !== 'function') return 0;
    const now = Date.now();
    if (!force && now - this.lastSweep < 10 * 60 * 1000) return 0;
    this.lastSweep = now;
    return this.uploads.sweep(now);
  }

  async setLoop(mode) {
    return this.lock.run(this.guildId, async () => {
      const applied = this.queue.setLoop(mode);
      if (this.settings) this.settings.setLoopMode(this.guildId, applied);
      this.refreshPanel();
      return applied;
    });
  }

  async cycleLoop() {
    return this.lock.run(this.guildId, async () => {
      const applied = this.queue.cycleLoop();
      if (this.settings) this.settings.setLoopMode(this.guildId, applied);
      this.refreshPanel();
      return applied;
    });
  }

  async shuffle() {
    return this.lock.run(this.guildId, async () => {
      if (this.queue.size < 2)
        throw new UserError('The queue needs at least two tracks to shuffle.', { code: 'TOO_FEW' });
      this.queue.shuffle();
      this.refreshPanel();
      return this.queue.size;
    });
  }

  async removeAt(index) {
    return this.lock.run(this.guildId, async () => {
      const removed = this.queue.removeAt(index);
      if (!removed) throw new UserError('That track is not in the queue.', { code: 'NOT_IN_QUEUE' });
      this.releaseUpload(removed);
      this.refreshPanel();
      return removed;
    });
  }

  async move(from, to) {
    return this.lock.run(this.guildId, async () => {
      const result = this.queue.move(from, to);
      if (!result) throw new UserError('That position is not in the queue.', { code: 'BAD_POSITION' });
      this.refreshPanel();
      return result;
    });
  }

  async jumpTo(index) {
    return this.lock.run(this.guildId, async () => {
      const track = this.queue.jumpTo(index);
      if (!track) throw new UserError('That track is not in the queue.', { code: 'NOT_IN_QUEUE' });
      this.loading = 'skip';
      this.refreshPanel();
      this.cleanupResource();
      this.stopPlayerSilently();

      try {
        await this.startTrack(track, { loadingMode: 'skip' });
        return track;
      } catch (error) {
        // Do not strand the guild on a broken track: carry on with the queue.
        const next = this.queue.shift();
        if (next) {
          await this.startTrack(next).catch((nextError) => {
            this.logger.error('could not continue after failed jump', { error: describeError(nextError) });
            this.stopPlayerSilently();
            this.queue.current = null;
            this.scheduleAutoLeave();
          });
        } else {
          this.scheduleAutoLeave();
        }
        this.refreshPanel();
        throw error;
      }
    });
  }

  async clearQueue() {
    return this.lock.run(this.guildId, async () => {
      const cleared = this.queue.upcoming;
      const removed = this.queue.clear();
      for (const track of cleared) this.releaseUpload(track);
      this.refreshPanel();
      return removed;
    });
  }

  /** Stop the player without letting that count as "track finished". */
  stopPlayerSilently() {
    this.suppressIdle = true;
    try {
      this.audioPlayer.stop(true);
    } finally {
      this.suppressIdle = false;
    }
  }

  cleanupResource() {
    if (this.resourceHandle) {
      try {
        this.resourceHandle.stop();
      } catch (error) {
        this.logger.debug('resource cleanup failed', { error: describeError(error) });
      }
      this.resourceHandle = null;
    }
  }

  refreshPanel({ immediate = false } = {}) {
    if (this.destroyed || !this.panel) return;
    this.panel.schedule(this, { immediate });
  }

  isFixedVoice() {
    const fixed = String(this.config.fixedVoiceChannelId || '');
    return Boolean(fixed && this.voiceChannel && String(this.voiceChannel.id) === fixed);
  }

  scheduleAutoLeave() {
    this.syncVoiceStatus().catch(() => {});
    if (this.isFixedVoice()) return; // fixed music room: stay connected
    if (!this.config.autoLeave || this.destroyed) return;
    this.cancelAutoLeave();
    const delayMs = Math.max(0, this.config.autoLeaveDelay) * 1000;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.destroyed) return;
      if (this.status === 'idle' && this.queue.size === 0) {
        this.logger.info('auto leaving empty player', { guildId: this.guildId });
        this.destroy({ leave: true }).catch((error) => {
          this.logger.error('auto leave failed', { guildId: this.guildId, error: describeError(error) });
        });
      }
    }, delayMs);
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  cancelAutoLeave() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async destroy({ leave = true } = {}) {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.uploads) {
      const held = [this.queue.current, ...this.queue.upcoming, ...this.queue.history];
      for (const track of held) if (track && track.localPath) this.uploads.release(track);
    }
    this.cancelAutoLeave();
    if (this.emptyTimer) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
    }
    this.cleanupResource();
    try {
      this.stopPlayerSilently();
    } catch {
      // Player may already be stopped.
    }
    try {
      const channel = this.voiceChannel;
      if (channel && typeof channel.setStatus === 'function') await channel.setStatus('');
    } catch {
      /* channel status cleanup is best-effort */
    }
    if (this.panel && typeof this.panel.cleanupPanelMessage === 'function') {
      await this.panel.cleanupPanelMessage(this).catch(() => {});
    }
    if (leave) this.voice.destroy(this.guildId, this.bot ? this.bot.id : null);
    if (this.bot && this.bots) {
      this.bots.release(this.guildId, this.bot.id);
      this.bot = null;
    }
    if (this.settings && this.textChannelId) {
      this.settings.setPanel(this.guildId, this.textChannelId, this.panelMessageId);
    }
    this.logger.info('player destroyed', { guildId: this.guildId });
  }
}

module.exports = { GuildPlayer };
