'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder().setName('clear').setDescription('Clear the queue (current song keeps playing)'),
  cooldownMs: 1200,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const removed = await player.clearQueue();
    await respond(interaction, { embeds: [successEmbed(`Cleared **${removed}** tracks from the queue.`)] });
  },
};
