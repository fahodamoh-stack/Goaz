'use strict';

const { ActivityType, Events } = require('discord.js');
const { describeError } = require('../utils/errors');

module.exports = {
  name: Events.ClientReady,
  once: true,

  async execute({ client, services }) {
    const { logger, config, players, engine } = services;
    logger.info('client ready', { user: client.user.tag, id: client.user.id, guilds: client.guilds.cache.size });

    client.user.setPresence({
      status: 'online',
      activities: [{ name: '/play', type: ActivityType.Listening }],
    });

    const health = await engine.registry.get('youtube').healthCheck();
    if (!health.ok) logger.error('audio source unavailable', { detail: health.detail });
    else logger.info('audio source ready', { detail: health.detail });

    logger.info('startup complete', {
      commands: services.registry.size,
      players: players.size,
      guildId: config.guildId || 'global',
    });

    // A restart leaves no live voice state; drop stale panels instead of editing ghosts.
    try {
      for (const guild of client.guilds.cache.values()) {
        const settings = services.settings.get(guild.id);
        if (settings.panelMessageId) services.settings.setPanel(guild.id, settings.panelChannelId, null);
      }
    } catch (error) {
      logger.debug('panel cleanup on boot failed', { error: describeError(error) });
    }
  },
};
