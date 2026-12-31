'use strict';

const { joinVoiceChannel, getVoiceConnection, entersState, VoiceConnectionStatus } = require('@discordjs/voice');
const { UserError, describeError } = require('../utils/errors');

const CONNECT_TIMEOUT_MS = 20000;
const MAX_REJOIN_ATTEMPTS = 3;
const REJOIN_BASE_MS = 1000;
const REJOIN_MAX_MS = 30000;

/**
 * Owns voice connections. One connection per guild, reused on every command,
 * with a bounded rejoin when the gateway drops us.
 */
class VoiceManager {
  constructor({ config, logger, lib = null }) {
    this.config = config;
    this.logger = logger;
    this.rejoinAttempts = new Map();
    // Injectable so the handshake paths can be tested without a real socket.
    this.lib = lib || { joinVoiceChannel, getVoiceConnection, entersState, VoiceConnectionStatus };
  }

  get(guildId, group = null) {
    const connection = group ? this.lib.getVoiceConnection(guildId, group) : this.lib.getVoiceConnection(guildId);
    if (!connection || connection.state.status === this.lib.VoiceConnectionStatus.Destroyed) return null;
    return connection;
  }

  async join(channel, { selfDeaf = true, selfMute = false, bot = null } = {}) {
    const guildId = channel.guild.id;
    const group = bot ? bot.id : null;
    const existing = this.get(guildId, group);

    if (existing) {
      const currentChannel = existing.joinConfig.channelId;
      if (currentChannel === channel.id && existing.state.status === this.lib.VoiceConnectionStatus.Ready) {
        return existing;
      }
      if (currentChannel !== channel.id) {
        try {
          existing.destroy();
        } catch (error) {
          this.logger.debug('destroy before rejoin failed', { error: describeError(error) });
        }
      }
    }

    // Another music account joins with its own client, so it needs that
    // client's adapter and its own voice group (two bots, one guild).
    const adapterCreator =
      bot && bot.client ? bot.client.guilds.cache.get(guildId)?.voiceAdapterCreator : channel.guild.voiceAdapterCreator;
    if (!adapterCreator) {
      throw new UserError(`The music bot **${bot.label}** is not in this server.`, { code: 'BOT_NOT_IN_GUILD' });
    }

    let connection;
    try {
      connection = this.lib.joinVoiceChannel({
        channelId: channel.id,
        guildId,
        adapterCreator,
        ...(group ? { group } : {}),
        selfDeaf,
        selfMute,
      });
    } catch (error) {
      this.logger.error('joinVoiceChannel threw', { guildId, error: describeError(error) });
      throw new UserError('I could not join that voice channel.', { code: 'VOICE_JOIN_FAILED' });
    }

    this.attach(connection, channel);

    try {
      await this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Ready, CONNECT_TIMEOUT_MS);
      this.rejoinAttempts.set(guildId, 0);
      this.logger.info('voice ready', { guildId, channelId: channel.id });
      return connection;
    } catch (error) {
      this.logger.error('voice connect timed out', { guildId, error: describeError(error) });
      try {
        connection.destroy();
      } catch {
        // Nothing left to clean up.
      }
      throw new UserError('Voice connection timed out. Check the channel permissions and try again.', {
        code: 'VOICE_TIMEOUT',
      });
    }
  }

  /** 1s, 2s, 4s... capped: a rejoin storm is what fills a host's log. */
  rejoinDelay(attempt) {
    return Math.min(REJOIN_MAX_MS, REJOIN_BASE_MS * 2 ** Math.max(0, attempt - 1));
  }

  attach(connection, channel) {
    const guildId = channel.guild.id;

    // The voice library re-emits socket failures (IP discovery, UDP close) as
    // an 'error' event. With no listener that throws; this listener is the
    // reason a dead UDP socket cannot take the process down.
    connection.on('error', (error) => {
      this.logger.warn('voice connection error', { guildId, error: describeError(error) });
    });

    connection.on(this.lib.VoiceConnectionStatus.Disconnected, async () => {
      try {
        // A move between channels or a short network blip recovers on its own.
        await Promise.race([
          this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Signalling, 5000),
          this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        const attempts = (this.rejoinAttempts.get(guildId) || 0) + 1;
        this.rejoinAttempts.set(guildId, attempts);
        if (attempts > MAX_REJOIN_ATTEMPTS) {
          // Stop, rather than rejoin forever: the next /play starts fresh.
          this.logger.warn('giving up on voice reconnect', { guildId, attempts });
          try {
            connection.destroy();
          } catch {
            // Already destroyed.
          }
          return;
        }
        try {
          const delay = this.rejoinDelay(attempts);
          this.logger.warn('attempting voice rejoin', { guildId, attempts, delayMs: delay });
          await new Promise((resolve) => setTimeout(resolve, delay));
          connection.rejoin();
          await this.lib.entersState(connection, this.lib.VoiceConnectionStatus.Ready, 10000);
          this.logger.info('voice rejoined', { guildId });
        } catch (error) {
          this.logger.error('voice rejoin failed', { guildId, error: describeError(error) });
          try {
            connection.destroy();
          } catch {
            // Already destroyed.
          }
        }
      }
    });
  }

  destroy(guildId, group = null) {
    const connection = this.get(guildId, group);
    this.rejoinAttempts.delete(guildId);
    if (!connection) return false;
    try {
      connection.destroy();
      return true;
    } catch (error) {
      this.logger.debug('voice destroy failed', { guildId, error: describeError(error) });
      return false;
    }
  }
}

module.exports = { VoiceManager };
