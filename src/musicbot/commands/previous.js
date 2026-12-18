'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder().setName('previous').setDescription('Play the previous song again'),
  cooldownMs: 1000,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const track = await player.previous();
    await respond(interaction, {
      embeds: [successEmbed(`Back to **${truncate(track.title, 70)}**.`)],
    });
  },
};
