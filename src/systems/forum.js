'use strict';

const { EmbedBuilder } = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

// Thanks the owner of every new post in the forum channel.
async function handleThreadCreate(app, thread) {
  if (!thread || thread.parentId !== app.settings.channel('forumThanks')) return false;
  try {
    let ownerId = thread.ownerId;
    if (!ownerId && typeof thread.fetchOwner === 'function') ownerId = (await thread.fetchOwner())?.id;
    if (!ownerId) return false;
    const emoji = await resolveEmojiText(app.client, app.config.emojis.forumPostThanks, thread.guild);
    const embed = new EmbedBuilder()
      .setColor(app.config.forum.color)
      .setDescription(`شكراً على البوست يا ملك <@${ownerId}> ${emoji}`.trim());
    await thread.send({ content: `<@${ownerId}>`, embeds: [embed], allowedMentions: { users: [ownerId] } });
    return true;
  } catch (err) {
    warn('forum', 'could not send forum thanks', err);
    return false;
  }
}

module.exports = { handleThreadCreate };
