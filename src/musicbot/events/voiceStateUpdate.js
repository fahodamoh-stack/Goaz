'use strict';

const { Events } = require('discord.js');
const { describeError } = require('../utils/errors');

/** Leaves when the bot's channel stays empty, and cleans up after a kick. */
module.exports = {
  name: Events.VoiceStateUpdate,

  async execute({ oldState, newState, services }) {
    const { logger, config, players } = services;
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    const botId = newState.client.user.id;
    const player = players.get(guild.id);
    if (!player) return;

    const botChannelId = player.connection ? player.connection.joinConfig.channelId : null;
    if (!botChannelId) return;

    const isBotState = newState.id === botId || oldState.id === botId;

    if (isBotState) {
      if (newState.channelId === null) {
        logger.warn('bot was disconnected from voice', { guildId: guild.id });
        const fixedId = String(config.fixedVoiceChannelId || '');
        if (fixedId) {
          // fixed room: try to reconnect instead of destroying player
          try {
            const ch = await guild.client.channels.fetch(fixedId).catch(() => null);
            if (ch && ch.isVoiceBased && ch.isVoiceBased()) {
              await player.connect(ch);
              logger.info('reconnected fixed voice channel', { guildId: guild.id, channelId: fixedId });
              return;
            }
          } catch (err) {
            logger.warn('fixed voice reconnect failed', { guildId: guild.id, error: describeError(err) });
          }
        }
        await players.destroy(guild.id, { leave: false });
        return;
      }
      if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
        // if moved away from fixed channel, try to move back
        const fixedId = String(config.fixedVoiceChannelId || '');
        if (fixedId && newState.channelId !== fixedId) {
          try {
            const ch = await guild.client.channels.fetch(fixedId).catch(() => null);
            if (ch && ch.isVoiceBased && ch.isVoiceBased()) await player.connect(ch);
          } catch {
            /* reconnect/connect failure is retried on the next voice state update */
          }
        }
        player.refreshPanel();
      }
      return;
    }

    if (newState.channelId !== botChannelId && oldState.channelId !== botChannelId) return;
    if (config.emptyChannelTimeout <= 0) return;

    const channel = guild.channels.cache.get(botChannelId);
    if (!channel) return;

    const humans = channel.members.filter((member) => !member.user.bot).size;

    if (humans === 0) {
      const fixedId = String(config.fixedVoiceChannelId || '');
      if (fixedId && botChannelId === fixedId) return; // fixed music room: stay connected
      player.cancelAutoLeave();
      if (player.emptyTimer) return;
      player.emptyTimer = setTimeout(async () => {
        player.emptyTimer = null;
        if (player.destroyed) return;
        const live = guild.channels.cache.get(botChannelId);
        const stillEmpty = live ? live.members.filter((member) => !member.user.bot).size === 0 : true;
        if (!stillEmpty) return;
        logger.info('channel empty, leaving', { guildId: guild.id, afterSeconds: config.emptyChannelTimeout });
        try {
          await players.destroy(guild.id, { leave: true });
        } catch (error) {
          logger.error('empty channel leave failed', { guildId: guild.id, error: describeError(error) });
        }
      }, config.emptyChannelTimeout * 1000);
      if (typeof player.emptyTimer.unref === 'function') player.emptyTimer.unref();
    } else if (player.emptyTimer) {
      clearTimeout(player.emptyTimer);
      player.emptyTimer = null;
    }
  },
};
