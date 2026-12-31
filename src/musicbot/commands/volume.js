'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed, infoEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');

// The hard ceiling the slash option allows; the server's own cap (config
// maxVolume) is applied at run time and may be lower.
const HARD_MAX = 200;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('volume')
    .setDescription('Show or change the volume')
    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('Volume percent (0 - server cap)')
        .setMinValue(0)
        .setMaxValue(HARD_MAX)
        .setRequired(false),
    ),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const { config } = services;
    const player = requirePlayer(services.players, interaction.guildId);
    const amount = interaction.options.getInteger('amount');

    if (amount === null || amount === undefined) {
      await respond(interaction, {
        embeds: [infoEmbed(`Volume is **${player.volume}%** (cap ${config.maxVolume}%).`)],
      });
      return;
    }

    requireSameVoiceChannel(interaction, player);
    if (amount > config.maxVolume) {
      throw new UserError(`The volume cap on this bot is ${config.maxVolume}%.`, { code: 'ABOVE_MAX' });
    }
    const applied = await player.setVolume(amount);
    await respond(interaction, { embeds: [successEmbed(`Volume set to **${applied}%**.`)] });
  },
};
