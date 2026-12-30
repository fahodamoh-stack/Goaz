'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { infoEmbed } = require('../utils/embeds');
const { formatDuration, truncate } = require('../utils/format');

const PAGE_SIZE = 10;

function isPageRow(row) {
  const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
  return (
    Array.isArray(data.components) &&
    data.components.some((component) =>
      String(component.custom_id || component.customId || '').startsWith('queue:page:'),
    )
  );
}

function pageRow(currentPage, pages) {
  return new ActionRowBuilder().addComponents(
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
  );
}

/** Pagination buttons on the /queue message. */
module.exports = {
  prefix: 'queue',

  async handle({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    const [, action, rawPage] = interaction.customId.split(':');
    if (action !== 'page') return;

    const page = Math.max(1, Number.parseInt(rawPage, 10) || 1);
    const snapshot = player.snapshot();
    const upcoming = snapshot.queue;
    const pages = Math.max(1, Math.ceil(upcoming.length / PAGE_SIZE));
    const currentPage = Math.min(page, pages);
    const start = (currentPage - 1) * PAGE_SIZE;
    const slice = upcoming.slice(start, start + PAGE_SIZE);

    const lines = [];
    if (snapshot.current) {
      lines.push(`**Now playing:** ${truncate(snapshot.current.title, 70)}`);
      lines.push('');
    }
    if (slice.length === 0) lines.push('The queue is empty.');
    slice.forEach((track, index) => {
      lines.push(
        `**${start + index + 1}.** ${truncate(track.title, 70)} \`${formatDuration(track.durationMs)}\` • ${truncate(track.artist || 'Unknown', 30)}`,
      );
    });

    const embed = infoEmbed(lines.join('\n'), 'Queue').setFooter({
      text: `Glory • Page ${currentPage}/${pages} • ${upcoming.length} upcoming`,
    });

    const existing = (interaction.message && interaction.message.components) || [];
    const components = [];
    if (pages > 1) components.push(pageRow(currentPage, pages));
    for (const row of existing) {
      if (!isPageRow(row)) components.push(row);
    }

    await interaction.update({ embeds: [embed], components });
  },
};
