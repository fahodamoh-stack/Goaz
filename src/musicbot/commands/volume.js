'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed, infoEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('volume')
    .setDescription('Show or change the volume')
    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('Volume percent (0 - maximum)')
        .setMinValue(0)
        .setMaxValue(200)
        .setRequired(false),
    ),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const { config } = services;
    const player = requirePlayer(services.players, interaction.guildId);
    const amount = interaction.options.getInteger('amount');

    if (amount === null || amount === undefined) {
      await respond(interaction, {
        embeds: [infoEmbed(`Volume is **${player.volume}%** (max ${config.maxVolume}%).`)],
      });
      return;
    }

    requireSameVoiceChannel(interaction, player);
    if (amount > config.maxVolume) {
      throw new UserError(`The maximum volume on this bot is ${config.maxVolume}%.`, { code: 'ABOVE_MAX' });
    }
    const applied = await player.setVolume(amount);
    await respond(interaction, { embeds: [successEmbed(`Volume set to **${applied}%**.`)] });
  },
};
