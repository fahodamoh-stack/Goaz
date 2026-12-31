'use strict';

const defaultLib = require('@discordjs/voice');
const { warn } = require('../utils/errors');

/**
 * 24/7 voice presence: join with selfMute+selfDeaf, watchdog every 30s, and a
 * bounded, backing-off retry when the connection dies.
 *
 * Two hard rules, both learned from a production log flood:
 *   - every connection gets an `error` listener the moment it exists, because
 *     the voice library re-emits socket failures (IP discovery, UDP close) as
 *     an 'error' event, and an unhandled 'error' event throws;
 *   - retries back off and stop, because a host that drops UDP would otherwise
 *     be rejoined every few seconds forever, filling the log with the same line.
 */
class VoiceManager {
  constructor(app, lib = defaultLib, warnFn = warn) {
    this.app = app;
    this.lib = lib;
    this.warn = warnFn;
    this.watchdog = null;
    this.retryTimer = null;
    this.joining = false;
    this.cfg = app.config.voice;
    this.failures = 0;
    this.nextAttemptAt = 0;
    this.givenUpUntil = 0;
    this.lastErrorLogAt = 0;
    this.errorLogCount = 0;
  }

  get guild() {
    return this.app.client.guilds.cache.get(this.app.guildId) || this.app.client.guilds.cache.first();
  }

  get maxRetries() {
    return Number(this.cfg.maxRetries) || 6;
  }

  get maxRetryMs() {
    return Number(this.cfg.maxRetryMs) || 5 * 60 * 1000;
  }

  get giveUpMs() {
    return Number(this.cfg.giveUpMs) || 10 * 60 * 1000;
  }

  /** Exponential backoff, capped, so a dead host is not hammered. */
  retryDelay(attempt = this.failures) {
    // The configured retryMs is the first delay; each further failure doubles
    // it, up to maxRetryMs. Defaults: 5s, 10s, 20s ... capped at 5 minutes.
    const base = Math.max(1, Number(this.cfg.retryMs) || 5000);
    return Math.min(this.maxRetryMs, base * 2 ** Math.max(0, attempt - 1));
  }

  // First run only: seed settings.voiceChannel from config (so leavevc survives restarts).
  seedDefault() {
    const { store, config } = this.app;
    if (!store.getPath('meta.voiceSeeded')) {
      if (!store.getPath('settings.voiceChannel')) store.setPath('settings.voiceChannel', config.channels.voice247);
      store.setPath('meta.voiceSeeded', true);
    }
  }

  // Never edits the @everyone overwrite: changing a server-wide permission on
  // startup is not the bot's business. If the channel denies Connect we only
  // log a clear hint so an admin can open it manually.
  async openConnect(channel) {
    const everyone = channel.guild.roles.everyone || { id: channel.guild.id };
    const ow = channel.permissionOverwrites?.cache?.get(everyone.id);
    if (ow && ow.deny?.has?.('Connect')) {
      this.warn(
        'voice',
        `#${channel.name || channel.id} denies Connect for @everyone — open it manually in Server Settings if the bot should sit there`,
      );
    }
  }

  /**
   * One error line per connection attempt, never per event: a failing socket
   * can emit dozens of them and the host reads this log.
   */
  logConnectionError(channelId, error) {
    this.errorLogCount += 1;
    const now = Date.now();
    const message = error && error.message ? error.message : String(error);
    if (this.errorLogCount === 1) {
      this.lastErrorLogAt = now;
      this.warn('voice', `voice connection error in ${channelId}: ${message}`);
      return;
    }
    // Everything inside the window is counted, not printed: one line per
    // minute per connection, however many events the socket emits.
    if (now - this.lastErrorLogAt < 60000) return;
    this.warn('voice', `voice connection error in ${channelId}: ${message} (repeated ${this.errorLogCount}x)`);
    this.lastErrorLogAt = now;
    this.errorLogCount = 0;
  }

  // Joins `channelId`. An explicit join (persist) or a channel that is really
  // gone clears the saved setting; transient failures keep it so the watchdog
  // can retry. Returns true on success.
  async join(channelId, { persist = false, force = false, automatic = false } = {}) {
    if (this.joining) return false;
    const now = Date.now();
    // Only the bot's own retries back off. A person asking to join (a command,
    // a startup join, a self-kick) always gets an attempt and an answer.
    if (automatic && !force && now < this.nextAttemptAt) return false;
    if (automatic && !force && now < this.givenUpUntil) return false;

    this.joining = true;
    let permanent = false;
    try {
      const guild = this.guild;
      const channel =
        guild && (guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId).catch(() => null)));
      if (!channel || !channel.isVoiceBased?.()) {
        permanent = true;
        throw new Error(`channel ${channelId} is not a voice channel`);
      }
      await this.openConnect(channel);
      const existing = this.lib.getVoiceConnection(guild.id);
      if (
        existing &&
        existing.joinConfig?.channelId === channelId &&
        existing.state.status === this.lib.VoiceConnectionStatus.Ready
      ) {
        if (persist) this.app.store.setPath('settings.voiceChannel', channelId);
        this.resetBackoff();
        return true;
      }
      if (existing) {
        try {
          existing.destroy();
        } catch (_) {
          /* already destroyed */
        }
      }
      const connection = this.lib.joinVoiceChannel({
        channelId,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfMute: true,
        selfDeaf: true,
      });
      // Attach before waiting for Ready: the handshake is exactly when the UDP
      // socket can close, and an 'error' event with no listener throws.
      this.attach(connection, channelId);
      await this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Ready, this.cfg.joinTimeoutMs);
      this.resetBackoff();
      if (persist) this.app.store.setPath('settings.voiceChannel', channelId);
      return true;
    } catch (err) {
      this.noteFailure(channelId, err);
      try {
        this.lib.getVoiceConnection(this.guild?.id)?.destroy();
      } catch (_) {
        /* ignore */
      }
      // Keep the saved channel on transient failures (the watchdog retries);
      // clear it only for an explicit join that failed or a channel that is gone.
      if (persist || permanent) this.app.store.setPath('settings.voiceChannel', null);
      return false;
    } finally {
      this.joining = false;
    }
  }

  /** Count the failure, log it once, and decide whether another try is worth it. */
  noteFailure(channelId, error) {
    this.failures += 1;
    this.nextAttemptAt = Date.now() + this.retryDelay();
    if (this.failures >= this.maxRetries) {
      this.givenUpUntil = Date.now() + this.giveUpMs;
      this.warn(
        'voice',
        `giving up on the voice channel for ${Math.round(this.giveUpMs / 60000)} min after ${this.failures} failed attempts`,
      );
      this.failures = 0;
      this.nextAttemptAt = 0;
      return;
    }
    const message = error && error.message ? error.message : String(error);
    this.warn(
      'voice',
      `could not join voice channel ${channelId} (attempt ${this.failures}/${this.maxRetries}): ${message}`,
    );
  }

  resetBackoff() {
    this.failures = 0;
    this.nextAttemptAt = 0;
    this.givenUpUntil = 0;
    this.errorLogCount = 0;
  }

  attach(connection, channelId) {
    const { VoiceConnectionStatus } = this.lib;
    // The listener that stops an unhandled 'error' event from taking the
    // process down. Never removed until the connection is.
    connection.on('error', (error) => this.logConnectionError(channelId, error));
    connection.on(VoiceConnectionStatus.StateChange, (oldState, newState) => {
      console.log(`[voice] ${channelId}: ${oldState.status} -> ${newState.status}`);
    });
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          this.lib.entersState(connection, VoiceConnectionStatus.Signalling, this.cfg.retryMs),
          this.lib.entersState(connection, VoiceConnectionStatus.Connecting, this.cfg.retryMs),
        ]);
      } catch (_) {
        try {
          connection.destroy();
        } catch (__) {
          /* already destroyed */
        }
      }
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => this.scheduleRetry());
  }

  scheduleRetry() {
    if (this.retryTimer || !this.app.settings.voiceChannel) return;
    const delay = this.retryDelay();
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      const target = this.app.settings.voiceChannel;
      if (target) await this.join(target, { automatic: true });
    }, delay);
    if (typeof this.retryTimer.unref === 'function') this.retryTimer.unref();
  }

  // The bot itself was kicked out of its 24/7 room: come straight back
  // (the watchdog would also get there within 30s — this is just faster).
  handleSelfKicked(channelId) {
    const target = this.app.settings.voiceChannel;
    if (!target) return;
    if (channelId && String(channelId) !== String(target)) return;
    // A kick is an explicit signal, so it bypasses the failure backoff.
    this.resetBackoff();
    this.scheduleRetry();
  }

  async tick() {
    const target = this.app.settings.voiceChannel;
    if (!target) return false;
    const guild = this.guild;
    if (!guild) return false;
    if (Date.now() < this.givenUpUntil) return false;
    const conn = this.lib.getVoiceConnection(guild.id);
    const { Destroyed, Disconnected } = this.lib.VoiceConnectionStatus;
    if (!conn || conn.state.status === Destroyed || conn.state.status === Disconnected) {
      return this.join(target, { automatic: true });
    }
    return true;
  }

  startWatchdog() {
    if (this.watchdog) return false; // never stack timers on repeated startup
    this.watchdog = setInterval(() => {
      this.tick().catch((err) => this.warn('voice', 'watchdog tick failed', err));
    }, this.cfg.watchdogMs);
    if (typeof this.watchdog.unref === 'function') this.watchdog.unref();
    return true;
  }

  async leave() {
    this.app.store.setPath('settings.voiceChannel', null);
    this.resetBackoff();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const guild = this.guild;
    const conn = guild && this.lib.getVoiceConnection(guild.id);
    if (!conn) return false;
    conn.destroy();
    return true;
  }

  stop() {
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.watchdog = null;
    this.retryTimer = null;
    const guild = this.guild;
    try {
      const conn = guild && this.lib.getVoiceConnection(guild.id);
      if (conn) conn.removeAllListeners?.();
      if (conn) conn.destroy();
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = { VoiceManager };
