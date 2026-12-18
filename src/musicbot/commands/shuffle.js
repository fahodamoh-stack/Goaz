'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder().setName('shuffle').setDescription('Shuffle the queue'),
  cooldownMs: 1200,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const count = await player.shuffle();
    await respond(interaction, { embeds: [successEmbed(`Shuffled **${count}** tracks.`)] });
  },
};
