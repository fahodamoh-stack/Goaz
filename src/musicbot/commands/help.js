'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { respond } = require('../utils/respond');
const { baseEmbed } = require('../utils/embeds');
const { MUSIC_HELP } = require('../helpText');

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('List every music command'),
  cooldownMs: 0,
  async execute({ interaction, services }) {
    const embed = baseEmbed()
      .setTitle('Music Commands')
      .setDescription('Every music command, plus what the panel buttons do. Use `/panel` to get the card.');
    for (const section of MUSIC_HELP) embed.addFields({ name: section.name, value: section.value });
    embed.setFooter({
      text: `Glory • Sources: ${services.engine.sources.join(', ')} • Volume cap ${services.config.maxVolume}% • Quality ${services.config.audioQuality}`,
    });
    await respond(interaction, { embeds: [embed] }, { ephemeral: true });
  },
};
