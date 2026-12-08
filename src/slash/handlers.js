'use strict';

const { MessageFlags, PermissionFlagsBits, ChannelType } = require('discord.js');
const { isAdmin } = require('../utils/permissions');
const autoEmoji = require('./autoEmoji');
const { addCoins, getCoins, getLevelSettings, requiredMessagesForLevel, levelFromMessages, getUserLevelData, saveUserLevelData, addCoins: _addCoins } = require('../systems/levels');
const { config } = require('../utils/config');
const { openShop } = require('../systems/shop');
const { joinChannel } = require('../voice');
const { db } = require('../database/store');

function canManageLevels(member) {
  if (!member) return false;
  if (isAdmin(member)) return true;
  const roleId = config.roles?.levelManager || '1561045275643215992';
  return member.roles?.cache?.has(roleId);
}

function canManageCoins(member) {
  return canManageLevels(member);
}

async function handleSlash(interaction) {
  if (!interaction.isChatInputCommand()) return false;

  const allowed = ['add', 'emoji', 'vc', 'shop', 'level'].includes(interaction.commandName);
  if (!allowed) return false;

  try {
    if (interaction.commandName === 'emoji') {
      if (!isAdmin(interaction.member)) {
        await interaction.reply({ content: "You don't have permission!", flags: MessageFlags.Ephemeral });
        return true;
      }
      const sub = interaction.options.getSubcommand();
      if (sub === 'add') {
        const word = interaction.options.getString('word');
        const emoji = interaction.options.getString('emoji');
        if (!autoEmoji.isValidEmoji(interaction.client, emoji)) {
          await interaction.reply({ content: 'Invalid emoji! Use a server emoji or a unicode emoji.', flags: MessageFlags.Ephemeral });
          return true;
        }
        autoEmoji.add(word, emoji);
        await interaction.reply({ content: 'Done!', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (sub === 'remove') {
        const word = interaction.options.getString('word');
        const emoji = interaction.options.getString('emoji');
        const removed = autoEmoji.remove(word, emoji);
        await interaction.reply({ content: removed ? 'Done!' : 'Invalid command usage!', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (sub === 'reset') {
        autoEmoji.reset();
        await interaction.reply({ content: 'Done!', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (sub === 'list') {
        await interaction.reply({ content: autoEmoji.list().slice(0, 1900), flags: MessageFlags.Ephemeral });
        return true;
      }
    }

    if (interaction.commandName === 'add') {
      if (!canManageCoins(interaction.member)) {
        await interaction.reply({ content: "You don't have permission!", flags: MessageFlags.Ephemeral });
        return true;
      }
      const user = interaction.options.getUser('user', true);
      const amount = interaction.options.getInteger('amount', true);
      const action = interaction.options.getString('action', true);
      const delta = action === 'remove' ? -Math.abs(amount) : Math.abs(amount);
      const newAmount = addCoins(interaction.guildId, user.id, delta);
      await interaction.reply({ content: `Done. ${user} coins: ${newAmount}`, flags: MessageFlags.Ephemeral });
      return true;
    }

    if (interaction.commandName === 'level') {
      if (!canManageLevels(interaction.member)) {
        await interaction.reply({ content: "You don't have permission!", flags: MessageFlags.Ephemeral });
        return true;
      }
      const sub = interaction.options.getSubcommand();
      if (sub === 'add') {
        const user = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount', true);
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) {
          await interaction.reply({ content: 'Member not found!', flags: MessageFlags.Ephemeral });
          return true;
        }
        const { key, data } = getUserLevelData(interaction.guildId, user.id);
        const oldLevel = Number(data.level || 0);
        const targetLevel = Math.max(0, oldLevel + amount);
        // set messages to required threshold for target level (minimum)
        const req = requiredMessagesForLevel(targetLevel);
        if (Number(data.messages || 0) < req) data.messages = req;
        data.level = targetLevel;
        saveUserLevelData(key, data);

        // Apply roles/rewards by reusing module internals through dynamic require of levels? simpler: call handle by simulating
        try {
          const levels = require('../systems/levels');
          if (levels.applyLevelRewards) {
            await levels.applyLevelRewards(member, oldLevel, targetLevel, data.messages);
          }
        } catch {}
        await interaction.reply({ content: `Done. ${user} level is now ${targetLevel}.`, flags: MessageFlags.Ephemeral });
        return true;
      }
    }

    if (interaction.commandName === 'shop') {
      await openShop(interaction);
      return true;
    }

    if (interaction.commandName === 'vc') {
      if (!isAdmin(interaction.member)) {
        await interaction.reply({ content: "You don't have permission!", flags: MessageFlags.Ephemeral });
        return true;
      }
      const channel = interaction.options.getChannel('channel', true);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const connection = await joinChannel(interaction.client, channel.id);
      if (!connection) {
        await interaction.editReply({ content: 'Command failed: could not join voice channel.' });
      } else {
        await interaction.editReply({ content: `Joined <#${channel.id}>.` });
      }
      return true;
    }

  } catch (err) {
    const message = `Command failed: ${err.message}`;
    if (interaction.deferred || interaction.replied) await interaction.editReply({ content: message }).catch(() => {});
    else await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  return true;
}

module.exports = { handleSlash };
