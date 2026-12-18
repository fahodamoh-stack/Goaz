'use strict';

const {
  joinVoiceChannel,
  getVoiceConnection,
  entersState,
  VoiceConnectionStatus,
} = require('@discordjs/voice');
const { UserError, describeError } = require('../utils/errors');

const CONNECT_TIMEOUT_MS = 20000;
const MAX_REJOIN_ATTEMPTS = 3;

/**
 * Owns voice connections. One connection per guild, reused on every command,
 * with a bounded rejoin when the gateway drops us.
 */
class VoiceManager {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.rejoinAttempts = new Map();
  }

  get(guildId) {
    const connection = getVoiceConnection(guildId);
    if (!connection || connection.state.status === VoiceConnectionStatus.Destroyed) return null;
    return connection;
  }

  async join(channel, { selfDeaf = true, selfMute = false } = {}) {
    const guildId = channel.guild.id;
    const existing = this.get(guildId);

    if (existing) {
      const currentChannel = existing.joinConfig.channelId;
      if (currentChannel === channel.id && existing.state.status === VoiceConnectionStatus.Ready) {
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

    let connection;
    try {
      connection = joinVoiceChannel({
        channelId: channel.id,
        guildId,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf,
        selfMute,
      });
    } catch (error) {
      this.logger.error('joinVoiceChannel threw', { guildId, error: describeError(error) });
      throw new UserError('I could not join that voice channel.', { code: 'VOICE_JOIN_FAILED' });
    }

    this.attach(connection, channel);

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, CONNECT_TIMEOUT_MS);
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

  attach(connection, channel) {
    const guildId = channel.guild.id;

    connection.on('error', (error) => {
      this.logger.error('voice connection error', { guildId, error: describeError(error) });
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // A move between channels or a short network blip recovers on its own.
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        const attempts = (this.rejoinAttempts.get(guildId) || 0) + 1;
        this.rejoinAttempts.set(guildId, attempts);
        if (attempts > MAX_REJOIN_ATTEMPTS) {
          this.logger.warn('giving up on voice reconnect', { guildId, attempts });
          try {
            connection.destroy();
          } catch {
            // Already destroyed.
          }
          return;
        }
        try {
          this.logger.warn('attempting voice rejoin', { guildId, attempts });
          connection.rejoin();
          await entersState(connection, VoiceConnectionStatus.Ready, 10000);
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

  destroy(guildId) {
    const connection = this.get(guildId);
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
