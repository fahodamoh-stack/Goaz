'use strict';

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder().setName('panel').setDescription('Post a fresh music panel in this channel'),
  cooldownMs: 3000,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const message = await services.panel.sendPanel(player, interaction.channel);
    await interaction.editReply({
      embeds: [
        message
          ? infoEmbed(`Panel posted in <#${interaction.channelId}>.`)
          : infoEmbed('I could not post the panel. Check my permissions in this channel.'),
      ],
    });
  },
};
