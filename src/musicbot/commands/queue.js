'use strict';

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
} = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { infoEmbed } = require('../utils/embeds');
const { formatDuration, truncate } = require('../utils/format');

const PAGE_SIZE = 10;
const MAX_SELECT = 25;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Show the queue')
    .addIntegerOption((option) =>
      option.setName('page').setDescription('Page number').setMinValue(1).setRequired(false),
    ),
  cooldownMs: 1000,

  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    const snapshot = player.snapshot();
    const upcoming = snapshot.queue;
    const page = Math.max(1, interaction.options.getInteger('page') || 1);
    const pages = Math.max(1, Math.ceil(upcoming.length / PAGE_SIZE));
    const currentPage = Math.min(page, pages);
    const start = (currentPage - 1) * PAGE_SIZE;
    const slice = upcoming.slice(start, start + PAGE_SIZE);

    const lines = [];
    if (snapshot.current) {
      lines.push(
        `**Now playing:** ${truncate(snapshot.current.title, 70)} \`${formatDuration(snapshot.current.durationMs)}\``,
      );
    } else {
      lines.push('**Now playing:** nothing');
    }
    lines.push('');

    if (slice.length === 0) {
      lines.push('The queue is empty.');
    } else {
      slice.forEach((track, index) => {
        lines.push(
          `**${start + index + 1}.** ${truncate(track.title, 70)} \`${formatDuration(track.durationMs)}\` • ${truncate(track.artist || 'Unknown', 30)}`,
        );
      });
    }

    const totalMs = snapshot.queue.reduce((sum, t) => sum + (Number.isFinite(t.durationMs) ? t.durationMs : 0), 0);
    const embed = infoEmbed(lines.join('\n'), 'Queue').setFooter({
      text: `Glory • Page ${currentPage}/${pages} • ${upcoming.length} upcoming • ${formatDuration(totalMs)} total`,
    });

    const components = [];

    if (pages > 1) {
      components.push(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`queue:page:${currentPage - 1}`)
            .setLabel('Previous')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(currentPage <= 1),
          new ButtonBuilder()
            .setCustomId(`queue:page:${currentPage + 1}`)
            .setLabel('Next')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(currentPage >= pages),
        ),
      );
    }

    if (upcoming.length > 0) {
      components.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`queue:jump:${interaction.user.id}`)
            .setPlaceholder('Jump to a track')
            .addOptions(
              upcoming.slice(0, MAX_SELECT).map((track, index) => ({
                label: truncate(track.title, 95),
                description: `${formatDuration(track.durationMs)}${track.artist ? ` • ${truncate(track.artist, 40)}` : ''}`,
                value: String(index),
              })),
            ),
        ),
      );
    }

    await respond(interaction, { embeds: [embed], components }, { ephemeral: true });
  },
};
