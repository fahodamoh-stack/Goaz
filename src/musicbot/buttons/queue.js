'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { infoEmbed } = require('../utils/embeds');
const { buildQueueView } = require('../utils/queueView');
const { truncate, formatDuration } = require('../utils/format');

const MAX_SELECT = 25;

function isPageRow(row) {
  const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
  return (
    Array.isArray(data.components) &&
    data.components.some((component) =>
      String(component.custom_id || component.customId || '').startsWith('queue:page:'),
    )
  );
}

function isJumpRow(row) {
  const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
  return (
    Array.isArray(data.components) &&
    data.components.some((component) =>
      String(component.custom_id || component.customId || '').startsWith('queue:jump:'),
    )
  );
}

/** The jump menu belongs to whoever ran /queue, so keep that id across pages. */
function ownerFromRows(rows, fallback) {
  for (const row of rows || []) {
    const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
    for (const component of (data && data.components) || []) {
      const id = String(component.custom_id || component.customId || '');
      if (id.startsWith('queue:jump:')) return id.split(':')[2] || fallback;
    }
  }
  return fallback;
}

function pageRow(view) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`queue:page:${view.page - 1}`)
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(view.page <= 1),
    new ButtonBuilder()
      .setCustomId(`queue:page:${view.page + 1}`)
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(view.page >= view.pages),
  );
}

/** The jump menu follows the page, so a number on screen always jumps to that number. */
function jumpRow(view, ownerId) {
  const options = view.slice.slice(0, MAX_SELECT).map((track, index) => ({
    label: truncate(track.title, 95) || `Track ${view.start + index + 1}`,
    description: `${formatDuration(track.durationMs)}${track.artist ? ` • ${truncate(track.artist, 40)}` : ''}`,
    value: String(view.start + index),
  }));
  if (!options.length) return null;
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`queue:jump:${ownerId}`)
      .setPlaceholder(`Jump to a track (page ${view.page}/${view.pages})`)
      .addOptions(options),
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
    const view = buildQueueView(snapshot, { page });
    const embed = infoEmbed(view.description, 'Queue').setFooter({ text: view.footer });

    const existing = (interaction.message && interaction.message.components) || [];
    const owner = ownerFromRows(existing, interaction.user.id);
    const components = [];
    if (view.pages > 1) components.push(pageRow(view));
    const menu = jumpRow(view, owner);
    if (menu) components.push(menu);
    // Keep anything else that was on the message (nothing today, but harmless).
    for (const row of existing) {
      if (!isPageRow(row) && !isJumpRow(row)) components.push(row);
    }

    await interaction.update({ embeds: [embed], components });
  },
};

module.exports.pageRow = pageRow;
module.exports.jumpRow = jumpRow;
