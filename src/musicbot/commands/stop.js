'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder().setName('stop').setDescription('Stop playback and clear the queue'),
  cooldownMs: 1500,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    await player.stop({ clear: true });
    await respond(interaction, { embeds: [successEmbed('Playback stopped and the queue was cleared.')] });
  },
};
