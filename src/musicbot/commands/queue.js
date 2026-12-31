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
const { buildQueueView } = require('../utils/queueView');
const { truncate, formatDuration } = require('../utils/format');

const MAX_SELECT = 25;

/** The jump menu for one page of the queue. Values are absolute queue positions. */
function jumpMenu(view, userId) {
  const options = view.slice.slice(0, MAX_SELECT).map((track, index) => ({
    label: truncate(track.title, 95) || `Track ${view.start + index + 1}`,
    description: `${formatDuration(track.durationMs)}${track.artist ? ` • ${truncate(track.artist, 40)}` : ''}`,
    value: String(view.start + index),
  }));
  if (!options.length) return null;
  return new StringSelectMenuBuilder()
    .setCustomId(`queue:jump:${userId}`)
    .setPlaceholder(`Jump to a track (page ${view.page}/${view.pages})`)
    .addOptions(options);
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

module.exports = {
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Show the queue')
    .addIntegerOption((option) =>
      option.setName('page').setDescription('Page number').setMinValue(1).setRequired(false),
    ),
  cooldownMs: 1000,
  jumpMenu,
  pageRow,

  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    const snapshot = player.snapshot();
    const view = buildQueueView(snapshot, { page: interaction.options.getInteger('page') || 1 });

    const embed = infoEmbed(view.description, 'Queue').setFooter({ text: view.footer });
    const components = [];
    if (view.pages > 1) components.push(pageRow(view));
    const menu = jumpMenu(view, interaction.user.id);
    if (menu) components.push(new ActionRowBuilder().addComponents(menu));

    await respond(interaction, { embeds: [embed], components }, { ephemeral: true });
  },
};

module.exports.jumpMenu = jumpMenu;
module.exports.pageRow = pageRow;
