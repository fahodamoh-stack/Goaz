'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed, infoEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder().setName('skip').setDescription('Skip to the next song'),
  cooldownMs: 1000,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const { skipped, next } = await player.skip();
    const description = next
      ? `Skipped **${truncate(skipped.title, 60)}**.\nNow playing **${truncate(next.title, 60)}**.`
      : `Skipped **${truncate(skipped.title, 60)}**. The queue is empty now.`;
    await respond(interaction, { embeds: [next ? successEmbed(description) : infoEmbed(description)] });
  },
};
