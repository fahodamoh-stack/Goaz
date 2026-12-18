'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { respond } = require('../utils/respond');
const { baseEmbed } = require('../utils/embeds');

const SECTIONS = [
  {
    name: 'Playback',
    value: '`/play` `/pause` `/resume` `/skip` `/previous` `/stop`',
  },
  {
    name: 'Queue',
    value: '`/queue` `/remove` `/clear` `/shuffle` `/jump` `/move` `/loop`',
  },
  {
    name: 'Sound & voice',
    value: '`/volume` `/nowplaying` `/panel` `/leave`',
  },
];

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('List every command'),
  cooldownMs: 0,
  async execute({ interaction, services }) {
    const embed = baseEmbed()
      .setTitle('Music Bot commands')
      .setDescription(
        'Everything works from slash commands, and the panel buttons do the same job without typing.',
      );
    for (const section of SECTIONS) embed.addFields({ name: section.name, value: section.value });
    embed.setFooter({
      text: `Sources: ${services.engine.sources.join(', ')} • Max volume ${services.config.maxVolume}%`,
    });
    await respond(interaction, { embeds: [embed] }, { ephemeral: true });
  },
};
