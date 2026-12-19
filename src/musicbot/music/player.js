'use strict';

const { createAudioPlayer, AudioPlayerStatus, NoSubscriberBehavior } = require('@discordjs/voice');
const { Queue } = require('./queue');
const { UserError, describeError } = require('../utils/errors');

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
    this.connection = null;
    this.resourceHandle = null;
    this.textChannelId = settings.panelChannelId || null;
    this.panelMessageId = settings.panelMessageId || null;
    this.destroyed = false;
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
    return resource && Number.isFinite(resource.playbackDuration) ? resource.playbackDuration : 0;
  }

  snapshot() {
    return {
      guildId: this.guildId,
      status: this.status,
      current: this.current,
      elapsedMs: this.elapsedMs,
      volume: this.volume,
      loopMode: this.queue.loopMode,
      queue: this.queue.upcoming,
      queueSize: this.queue.size,
      connectedChannelId: this.connection ? this.connection.joinConfig.channelId : null,
      destroyed: this.destroyed,
      loading: this.loading || null,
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
        this.logger.info('looping track', { guildId: this.guildId, track: track.title });
        await this.startTrack(track);
        return;
      }

      if (loopMode === 'queue' && this.queue.current) {
        this.queue.requeueCurrent();
      }

      const next = this.queue.shift();
      if (!next) {
        this.logger.info('queue finished', { guildId: this.guildId });
        this.scheduleAutoLeave();
        this.refreshPanel();
        return;
      }
      await this.startTrack(next);
    });
  }

  async handleFailure() {
    if (this.destroyed) return;
    this.cleanupResource();
    await this.lock.run(this.guildId, async () => {
      if (this.destroyed) return;
      this.logger.warn('skipping failed track', {
        guildId: this.guildId,
        track: this.queue.current ? this.queue.current.title : null,
      });
      const next = this.queue.shift();
      if (!next) {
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

  async connect(channel) {
    this.connection = await this.voice.join(channel);
    if (this.connection) this.connection.subscribe(this.audioPlayer);
    return this.connection;
  }

  /** Start a specific track right now (assumes lock held or caller owns flow). */
  async startTrack(track, { loadingMode = 'play' } = {}) {
    if (this.destroyed) return false;
    this.cancelAutoLeave();
    this.loading = loadingMode;
    // Show loading state immediately (gif) while resolving/streaming.
    this.queue.setCurrent(track);
    this.refreshPanel();

    try {
      const handle = await this.engine.createResource(track);
      this.cleanupResource();
      this.resourceHandle = handle;
      if (handle.resource.volume && typeof handle.resource.volume.setVolume === 'function') {
        handle.resource.volume.setVolume(this.volume / 100);
      }
      this.queue.setCurrent(track);
      this.audioPlayer.play(handle.resource);
      if (this.connection) this.connection.subscribe(this.audioPlayer);
      this.loading = null;
      this.logger.info('playing', {
        guildId: this.guildId,
        track: track.title,
        duration: track.duration,
        source: track.source,
      });
      this.refreshPanel();
      return true;
    } catch (error) {
      this.loading = null;
      this.logger.error('start track failed', {
        guildId: this.guildId,
        track: track ? track.title : null,
        error: describeError(error),
      });
      throw error instanceof UserError
        ? error
        : new UserError('I could not play that track. Skipping it.', { code: 'PLAY_FAILED' });
    }
  }

  /** Add tracks and start playback if nothing is playing. */
  async enqueue(tracks, { channel, textChannelId, allowDuplicate = false } = {}) {
    return this.lock.run(this.guildId, async () => {
      if (this.destroyed) throw new UserError('This player is closed. Use /play again.', { code: 'PLAYER_DESTROYED' });
      if (channel) await this.connect(channel);

      const list = Array.isArray(tracks) ? tracks : [tracks];
      const wasIdle = this.status === 'idle' && !this.current;
      const { added, skipped } = this.queue.addMany(list, { allowDuplicate });

      if (textChannelId) this.textChannelId = textChannelId;

      if (added.length > 0 && (wasIdle || this.status === 'idle')) {
        const next = this.queue.shift();
        if (next) await this.startTrack(next);
      } else {
        this.refreshPanel();
      }

      return { added, skipped };
    });
  }

  async pause() {
    return this.lock.run(this.guildId, async () => {
      if (this.status !== 'playing') throw new UserError('Nothing is playing right now.', { code: 'NOT_PLAYING' });
      const ok = this.audioPlayer.pause();
      if (ok) this.refreshPanel();
      return ok;
    });
  }

  async resume() {
    return this.lock.run(this.guildId, async () => {
      if (this.status !== 'paused') throw new UserError('Playback is not paused.', { code: 'NOT_PAUSED' });
      const ok = this.audioPlayer.unpause();
      if (ok) this.refreshPanel();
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
      const next = this.queue.shift();
      if (next) {
        await this.startTrack(next, { loadingMode: 'skip' });
      } else {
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

  async stop({ clear = true } = {}) {
    return this.lock.run(this.guildId, async () => {
      const stopped = this.current;
      this.cleanupResource();
      this.stopPlayerSilently();
      this.queue.current = null;
      if (clear) this.queue.clear();
      this.scheduleAutoLeave();
      this.refreshPanel();
      return stopped;
    });
  }

  async setVolume(value) {
    return this.lock.run(this.guildId, async () => {
      const clamped = Math.max(0, Math.min(this.config.maxVolume, Math.round(value)));
      this.volume = clamped;
      if (this.resourceHandle && this.resourceHandle.resource.volume) {
        this.resourceHandle.resource.volume.setVolume(clamped / 100);
      }
      if (this.settings) this.settings.setVolume(this.guildId, clamped);
      this.refreshPanel();
      return clamped;
    });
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
      if (this.queue.size < 2) throw new UserError('The queue needs at least two tracks to shuffle.', { code: 'TOO_FEW' });
      this.queue.shuffle();
      this.refreshPanel();
      return this.queue.size;
    });
  }

  async removeAt(index) {
    return this.lock.run(this.guildId, async () => {
      const removed = this.queue.removeAt(index);
      if (!removed) throw new UserError('That track is not in the queue.', { code: 'NOT_IN_QUEUE' });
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
      const removed = this.queue.clear();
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

  scheduleAutoLeave() {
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
    if (this.panel) this.panel.flush(this).catch(() => {});
    if (leave) this.voice.destroy(this.guildId);
    if (this.settings && this.textChannelId) {
      this.settings.setPanel(this.guildId, this.textChannelId, this.panelMessageId);
    }
    this.logger.info('player destroyed', { guildId: this.guildId });
  }
}

module.exports = { GuildPlayer };
