'use strict';

const { EmbedBuilder } = require('discord.js');
const { config } = require('../utils/config');
const { resolveEmoji } = require('../utils/emojis');
const logger = require('../utils/logger');

async function handleForumPostThanks(thread, client) {
  try {
    if (!thread || String(thread.parentId) !== String(config.channels.forumThanks)) return false;
    // only on creation of a forum post/thread
    const ownerId = thread.ownerId || (thread.guild && thread.ownerId);
    const emoji = await resolveEmoji(client, config.emojis?.forumPostThanks || '1579914535022628955');
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setDescription(`شكراً على البوست يا ملك <@${ownerId}> ${emoji}`);
    // send in the thread
    await thread.send({ content: `<@${ownerId}>`, embeds: [embed], allowedMentions: { parse: ['users'] } }).catch(() => {});
    return true;
  } catch (err) {
    logger.warn(`Forum thanks failed: ${err.message}`);
    return false;
  }
}

module.exports = { handleForumPostThanks };
