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

  async openConnect(channel) {
    const everyone = channel.guild.roles.everyone || { id: channel.guild.id };
    const ow = channel.permissionOverwrites?.cache?.get(everyone.id);
    if (ow && ow.deny?.has?.('Connect')) {
      try {
        await channel.permissionOverwrites.edit(everyone.id, { Connect: null });
      } catch (err) {
        warn('voice', 'could not remove the Connect deny on @everyone', err);
      }
    }
  }

  // Joins `channelId`. On final failure the setting is cleared. Returns true on success.
  async join(channelId, { persist = false } = {}) {
    if (this.joining) return false;
    this.joining = true;
    try {
      const guild = this.guild;
      const channel = guild && (guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId).catch(() => null)));
      if (!channel || !channel.isVoiceBased?.()) throw new Error(`channel ${channelId} is not a voice channel`);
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
      warn('voice', `could not join voice channel ${channelId}; clearing the voice setting`, err);
      try {
        this.lib.getVoiceConnection(this.guild?.id)?.destroy();
      } catch (_) { /* ignore */ }
      this.app.store.setPath('settings.voiceChannel', null);
      return false;
    } finally {
      this.joining = false;
    }
  }

  attach(connection, channelId) {
    const { VoiceConnectionStatus } = this.lib;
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
    if (this.retryTimer || !this.app.settings.voiceChannel) return;
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      const target = this.app.settings.voiceChannel;
      if (target) await this.join(target);
    }, this.cfg.retryMs);
    if (typeof this.retryTimer.unref === 'function') this.retryTimer.unref();
  }

  async tick() {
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
