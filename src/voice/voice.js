'use strict';

const defaultLib = require('@discordjs/voice');
const { warn } = require('../utils/errors');

// 24/7 voice presence: join with selfMute+selfDeaf, watchdog every 30s, retry 5s after Destroyed.
class VoiceManager {
  constructor(app, lib = defaultLib) {
    this.app = app;
    this.lib = lib;
    this.watchdog = null;
    this.retryTimer = null;
    this.joining = false;
    // True while the music system owns the bot's voice slot (see setMusicHold).
    this.musicHold = false;
    this.cfg = app.config.voice;
  }

  get guild() {
    return this.app.client.guilds.cache.get(this.app.guildId) || this.app.client.guilds.cache.first();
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
      warn('voice', `#${channel.name || channel.id} denies Connect for @everyone — open it manually in Server Settings if the bot should sit there`);
    }
  }

  // Joins `channelId`. An explicit join (persist) or a channel that is really
  // gone clears the saved setting; transient failures keep it so the watchdog
  // can retry. Returns true on success.
  async join(channelId, { persist = false } = {}) {
    if (this.joining) return false;
    this.joining = true;
    let permanent = false;
    try {
      const guild = this.guild;
      const channel = guild && (guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId).catch(() => null)));
      if (!channel || !channel.isVoiceBased?.()) {
        permanent = true;
        throw new Error(`channel ${channelId} is not a voice channel`);
      }
      await this.openConnect(channel);
      const existing = this.lib.getVoiceConnection(guild.id);
      if (existing && existing.joinConfig?.channelId === channelId && existing.state.status === this.lib.VoiceConnectionStatus.Ready) {
        if (persist) this.app.store.setPath('settings.voiceChannel', channelId);
        return true;
      }
      if (existing) {
        try {
          existing.destroy();
        } catch (_) { /* already destroyed */ }
      }
      const connection = this.lib.joinVoiceChannel({
        channelId,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfMute: true,
        selfDeaf: true,
      });
      await this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Ready, this.cfg.joinTimeoutMs);
      this.attach(connection, channelId);
      if (persist) this.app.store.setPath('settings.voiceChannel', channelId);
      return true;
    } catch (err) {
      warn('voice', `could not join voice channel ${channelId}`, err);
      try {
        this.lib.getVoiceConnection(this.guild?.id)?.destroy();
      } catch (_) { /* ignore */ }
      // Keep the saved channel on transient failures (the watchdog retries);
      // clear it only for an explicit join that failed or a channel that is gone.
      if (persist || permanent) this.app.store.setPath('settings.voiceChannel', null);
      return false;
    } finally {
      this.joining = false;
    }
  }

  attach(connection, channelId) {
    const { VoiceConnectionStatus } = this.lib;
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
        } catch (__) { /* already destroyed */ }
      }
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => this.scheduleRetry());
  }

  scheduleRetry() {
    if (this.retryTimer || !this.app.settings.voiceChannel || this.musicHold) return;
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      const target = this.app.settings.voiceChannel;
      if (target) await this.join(target);
    }, this.cfg.retryMs);
    if (typeof this.retryTimer.unref === 'function') this.retryTimer.unref();
  }

  // The bot itself was kicked out of its 24/7 room: come straight back
  // (the watchdog would also get there within 30s — this is just faster).
  handleSelfKicked(channelId) {
    if (this.musicHold) return; // music owns the voice slot
    const target = this.app.settings.voiceChannel;
    if (!target) return;
    if (channelId && String(channelId) !== String(target)) return;
    this.scheduleRetry();
  }

  async tick() {
    if (this.musicHold) return true; // music owns the voice slot right now
    const target = this.app.settings.voiceChannel;
    if (!target) return false;
    const guild = this.guild;
    if (!guild) return false;
    const conn = this.lib.getVoiceConnection(guild.id);
    const { Destroyed, Disconnected } = this.lib.VoiceConnectionStatus;
    if (!conn || conn.state.status === Destroyed || conn.state.status === Disconnected) {
      return this.join(target);
    }
    return true;
  }

  startWatchdog() {
    if (this.watchdog) return false; // never stack timers on repeated startup
    this.watchdog = setInterval(() => {
      this.tick().catch((err) => warn('voice', 'watchdog tick failed', err));
    }, this.cfg.watchdogMs);
    if (typeof this.watchdog.unref === 'function') this.watchdog.unref();
    return true;
  }

  // Music playback owns the bot's single voice slot in the guild, so the
  // watchdog and the destroy-retry stand down while it is connected (the
  // music manager releases the hold and ticks us when it disconnects).
  setMusicHold(on) {
    this.musicHold = Boolean(on);
  }

  async leave() {
    this.app.store.setPath('settings.voiceChannel', null);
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
    this.musicHold = false;
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.watchdog = null;
    this.retryTimer = null;
    const guild = this.guild;
    try {
      const conn = guild && this.lib.getVoiceConnection(guild.id);
      if (conn) conn.removeAllListeners?.();
      if (conn) conn.destroy();
    } catch (_) { /* ignore */ }
  }
}

module.exports = { VoiceManager };
