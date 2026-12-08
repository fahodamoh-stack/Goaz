'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { config, isIdSet } = require('../utils/config');
const logger = require('../utils/logger');

function buildCommands() {
  return [
    new SlashCommandBuilder()
      .setName('vc')
      .setDescription('Join a voice channel and stay there (self-muted & self-deafened)')
      .addChannelOption((o) => o
        .setName('channel')
        .setDescription('Voice channel to join')
        .addChannelTypes(2)
        .setRequired(true))
      .toJSON(),

    // Coins management (admin/level manager)
    new SlashCommandBuilder()
      .setName('add')
      .setDescription('Manage member coins')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1))
      .addStringOption((o) => o.setName('action').setDescription('Add or Remove').setRequired(true).addChoices(
        { name: 'Add', value: 'add' },
        { name: 'Remove', value: 'remove' },
      ))
      .toJSON(),

    // Emoji auto-reaction management (moved under /emoji)
    new SlashCommandBuilder()
      .setName('emoji')
      .setDescription('Manage auto emoji reactions')
      .addSubcommand((sub) => sub
        .setName('add')
        .setDescription('Add word and emoji')
        .addStringOption((o) => o.setName('word').setDescription('The word to watch for').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Unicode or custom server emoji').setRequired(true)))
      .addSubcommand((sub) => sub
        .setName('remove')
        .setDescription('Remove a word or one of its emojis')
        .addStringOption((o) => o.setName('word').setDescription('The word').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Optional specific emoji').setRequired(false)))
      .addSubcommand((sub) => sub
        .setName('reset')
        .setDescription('Delete all auto emoji settings'))
      .addSubcommand((sub) => sub
        .setName('list')
        .setDescription('List auto emoji settings'))
      .toJSON(),

    // Shop
    new SlashCommandBuilder()
      .setName('shop')
      .setDescription('Open the shop')
      .addSubcommand((sub) => sub.setName('open').setDescription('Open shop panel'))
      .toJSON(),

    // Level management (level manager role)
    new SlashCommandBuilder()
      .setName('level')
      .setDescription('Manage member levels')
      .addSubcommand((sub) => sub
        .setName('add')
        .setDescription('Add levels to a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('Levels to add').setRequired(true).setMinValue(1).setMaxValue(100)))
      .toJSON(),
  ];
}

async function registerSlashCommands(client, guildId = config.guildId) {
  if (!client.application) return;
  const target = isIdSet(guildId) ? guildId : undefined;
  try {
    await client.application.commands.set(buildCommands(), target);
    logger.ok(`Slash commands registered ${target ? `in guild ${target}` : 'globally'}.`);
  } catch (err) {
    logger.error(`Slash command registration failed: ${err.message}`);
  }
}

module.exports = { buildCommands, registerSlashCommands };
