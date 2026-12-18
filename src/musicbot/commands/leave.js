'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder().setName('leave').setDescription('Disconnect the bot and clear everything'),
  cooldownMs: 1500,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    await services.players.destroy(interaction.guildId, { leave: true });
    await respond(interaction, { embeds: [successEmbed('Left the voice channel and cleared the queue.')] });
  },
};
