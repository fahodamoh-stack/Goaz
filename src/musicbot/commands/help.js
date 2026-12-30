'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { respond } = require('../utils/respond');
const { baseEmbed } = require('../utils/embeds');

const SECTIONS = [
  {
    name: 'Playback',
    value: '`/play` `/pause` `/resume` `/skip` `/previous` `/stop` `/artist`',
  },
  {
    name: 'Queue',
    value: '`/queue` `/remove` `/clear` `/shuffle` `/jump` `/move` `/loop` `/repeat`',
  },
  {
    name: 'Playlists',
    value: '`/playlist create` `/list` `/view` `/add` `/remove` `/clear` `/rename` `/delete` `/play` `/share`',
  },
  {
    name: 'Controls & Info',
    value: '`/volume` `/nowplaying` `/panel` `/leave` `/help`',
  },
];

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('List every music command'),
  cooldownMs: 0,
  async execute({ interaction, services }) {
    const embed = baseEmbed()
      .setTitle('Music Commands')
      .setDescription('Use slash commands below or control playback directly from `/panel`.');
    for (const section of SECTIONS) embed.addFields({ name: section.name, value: section.value });
    embed.setFooter({
      text: `Glory • Sources: ${services.engine.sources.join(', ')} • Max volume ${services.config.maxVolume}%`,
    });
    await respond(interaction, { embeds: [embed] }, { ephemeral: true });
  },
};
