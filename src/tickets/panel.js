'use strict';

const {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  AttachmentBuilder,
  ComponentType,
} = require('discord.js');
const { config, resolveAsset } = require('../utils/config');
const { db } = require('../database/store');
const { fetchChannel } = require('../utils/settings');
const { resolveEmoji, emojiName } = require('../utils/emojis');
const logger = require('../utils/logger');

const SELECT_ID = 'ticket:select';

function buildPanelRow(emojiMap = {}) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(SELECT_ID)
    .setPlaceholder('Select a ticket type')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      config.ticketPanel.options.map((option) => ({
        label: option.label,
        value: option.value,
        ...(option.emoji ? { emoji: emojiMap[option.emoji] || option.emoji } : {}),
      })),
    );

  return new ActionRowBuilder().addComponents(menu);
}

function emojiIdOf(option) {
  if (!option.emoji) return '';
  if (typeof option.emoji === 'string') return option.emoji;
  return String(option.emoji.id || '');
}

function panelIsCurrent(message, emojiMap = {}) {
  const row = message.components.find((c) => c.type === ComponentType.ActionRow);
  const menu = row && row.components.find((c) => c.customId === SELECT_ID);
  if (!menu) return false;
  const signature = (options) => options
    .map((o) => {
      const id = emojiIdOf(o);
      const expected = emojiMap[id] || id;
      const nameFromMap = emojiName(expected);
      const nameOnMessage = o.emoji && typeof o.emoji === 'object' ? o.emoji.name : '';
      return `${o.value}:${id}:${nameFromMap || nameOnMessage || ''}`;
    })
    .sort()
    .join(',');
  return signature(menu.options || []) === signature(config.ticketPanel.options);
}

async function resolvedEmojiMap(client) {
  const map = {};
  for (const option of config.ticketPanel.options) {
    if (option.emoji) map[option.emoji] = await resolveEmoji(client, option.emoji);
  }
  return map;
}

async function sendTicketPanel(client, channel, emojiMap = null) {
  const map = emojiMap || await resolvedEmojiMap(client);
  const file = new AttachmentBuilder(resolveAsset(config.ticketPanel.image), { name: 'tic.png' });
  const message = await channel.send({
    files: [file],
    components: [buildPanelRow(map)],
    allowedMentions: { parse: [] },
  });
  db.setPath('messages.ticketPanel', message.id);
  if (channel.id) db.setPath('messages.ticketPanelChannel', channel.id);
  return message;
}

async function ensureTicketPanel(client) {
  const channel = await fetchChannel(client, config.channels.ticketPanel);
  if (!channel || !channel.isTextBased()) {
    logger.warn('Ticket panel channel not found or not text based.');
    return null;
  }

  const emojiMap = await resolvedEmojiMap(client);

  const savedId = db.getPath('messages.ticketPanel');
  let message = null;
  if (savedId) message = await channel.messages.fetch(savedId).catch(() => null);

  if (!message) {
    message = await sendTicketPanel(client, channel, emojiMap);
    logger.ok(`Ticket panel posted (${message.id}).`);
  } else if (!panelIsCurrent(message, emojiMap)) {
    await message.edit({ components: [buildPanelRow(emojiMap)] });
    logger.info('Ticket panel select menu updated.');
  }

  return message;
}

module.exports = { ensureTicketPanel, sendTicketPanel, buildPanelRow, SELECT_ID };
