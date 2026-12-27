'use strict';

const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed, infoEmbed } = require('../utils/embeds');
const { formatDuration, truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('remove')
    .setDescription('Remove a track from the queue')
    .addIntegerOption((option) =>
      option.setName('position').setDescription('Queue position (see /queue)').setMinValue(1).setRequired(false),
    ),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const position = interaction.options.getInteger('position');

    if (position === null || position === undefined) {
      const upcoming = player.snapshot().queue;
      if (upcoming.length === 0) {
        await respond(interaction, { embeds: [infoEmbed('The queue is empty.')] }, { ephemeral: true });
        return;
      }
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`remove:select:${interaction.user.id}`)
        .setPlaceholder('Choose a track to remove')
        .addOptions(
          upcoming.slice(0, 25).map((track, index) => ({
            label: truncate(track.title, 95),
            description: `${formatDuration(track.durationMs)}${track.artist ? ` • ${truncate(track.artist, 40)}` : ''}`,
            value: String(index),
          })),
        );
      await respond(
        interaction,
        {
          embeds: [infoEmbed('Pick the track you want to remove.')],
          components: [new ActionRowBuilder().addComponents(menu)],
        },
        { ephemeral: true },
      );
      return;
    }

    const removed = await player.removeAt(position - 1);
    await respond(interaction, {
      embeds: [successEmbed(`Removed **${truncate(removed.title, 70)}** from the queue.`)],
    });
  },
};
