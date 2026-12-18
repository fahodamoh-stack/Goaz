'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('move')
    .setDescription('Move a track to another position in the queue')
    .addIntegerOption((option) =>
      option.setName('from').setDescription('Current position').setMinValue(1).setRequired(true),
    )
    .addIntegerOption((option) =>
      option.setName('to').setDescription('New position (1 = next up)').setMinValue(1).setRequired(true),
    ),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const from = interaction.options.getInteger('from', true);
    const to = interaction.options.getInteger('to', true);
    const { track, position } = await player.move(from - 1, to - 1);
    await respond(interaction, {
      embeds: [successEmbed(`Moved **${truncate(track.title, 60)}** to position **${position + 1}**.`)],
    });
  },
};
