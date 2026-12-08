'use strict';

const { config } = require('../utils/config');
const { db } = require('../database/store');
const { fetchChannel } = require('../utils/settings');
const { resolveEmoji } = require('../utils/emojis');
const logger = require('../utils/logger');

function panelContent(emojiMap = {}) {
  return config.reactionRoles.map((entry) => {
    const emoji = emojiMap[entry.emojiId] || entry.emojiId;
    return `❖│<@&${entry.roleId}>˚₊⊹ ${emoji}`;
  }).join('\n');
}

async function resolvedPanelContent(client) {
  const map = {};
  for (const entry of config.reactionRoles) {
    if (entry.emojiId) map[entry.emojiId] = await resolveEmoji(client, entry.emojiId);
  }
  return panelContent(map);
}

const panelMentions = { parse: [], roles: config.reactionRoles.map((entry) => entry.roleId) };

async function addPanelReactions(client, message) {
  for (const entry of config.reactionRoles) {
    if (message.reactions.cache.some((r) => r.emoji.id === entry.emojiId)) continue;
    try {
      await message.react(await resolveEmoji(client, entry.emojiId));
    } catch (err) {
      logger.warn(`Reaction role emoji ${entry.emojiId} is unavailable (${err.message}). Check the bot's Application Emojis / Guild Emojis, then restart.`);
    }
  }
}

async function sendRolePanel(client, channel) {
  const message = await channel.send({
    content: await resolvedPanelContent(client),
    allowedMentions: panelMentions,
  });
  db.setPath('messages.reactionRoles', message.id);
  if (channel.id) db.setPath('messages.reactionRolesChannel', channel.id);
  await addPanelReactions(client, message);
  return message;
}

async function ensureRolePanel(client) {
  const channel = await fetchChannel(client, config.channels.reactionRoles);
  if (!channel || !channel.isTextBased()) {
    logger.warn('Reaction roles channel is not available.');
    return null;
  }

  const content = await resolvedPanelContent(client);
  const savedId = db.getPath('messages.reactionRoles');
  let message = null;
  if (savedId) message = await channel.messages.fetch(savedId).catch(() => null);

  if (!message) {
    message = await sendRolePanel(client, channel);
    logger.ok(`Reaction role panel posted (${message.id}).`);
  } else {
    if (message.content !== content) {
      await message.edit({ content, allowedMentions: panelMentions });
      logger.info('Reaction role panel text corrected.');
    }
    await addPanelReactions(client, message);
  }

  return message;
}

async function getMember(guild, userId) {
  return guild.members.cache.get(userId) || (await guild.members.fetch(userId).catch(() => null));
}

/** Enforces a single role from the group; works for both reaction add and remove. */
async function handleReaction(reaction, user, removed = false) {
  if (user.bot) return false;

  const message = reaction.message;
  if (!message || !message.guild) return false;
  const panelChannelId = db.getPath('messages.reactionRolesChannel') || config.channels.reactionRoles;
  if (message.channelId !== panelChannelId) return false;
  if (message.id !== db.getPath('messages.reactionRoles')) return false;

  const emojiId = reaction.emoji && reaction.emoji.id;
  const entry = config.reactionRoles.find((r) => r.emojiId === emojiId);
  if (!entry) return false;

  const member = await getMember(message.guild, user.id);
  if (!member) return false;

  try {
    if (removed) {
      if (member.roles.cache.has(entry.roleId)) await member.roles.remove(entry.roleId);
      return true;
    }

    for (const other of config.reactionRoles) {
      if (other.roleId !== entry.roleId && member.roles.cache.has(other.roleId)) {
        await member.roles.remove(other.roleId);
      }
    }
    if (!member.roles.cache.has(entry.roleId)) await member.roles.add(entry.roleId);

    // Keep the visible reactions in sync with the single-role rule.
    for (const other of config.reactionRoles) {
      if (other.emojiId === entry.emojiId) continue;
      const messageReaction = message.reactions.cache.get(other.emojiId)
        || message.reactions.cache.find((r) => r.emoji.id === other.emojiId);
      if (messageReaction) await messageReaction.users.remove(user.id).catch(() => {});
    }
    return true;
  } catch (err) {
    logger.warn(`Reaction role update failed for ${user.id}: ${err.message}`);
    return false;
  }
}

module.exports = { ensureRolePanel, sendRolePanel, handleReaction, panelContent };
