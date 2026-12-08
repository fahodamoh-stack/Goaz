'use strict';

const { config } = require('../utils/config');
const { welcomeChannel } = require('../utils/settings');
const logger = require('../utils/logger');

async function sendFirstWelcome(member, gifBuffer = null) {
  const channel = welcomeChannel(member.client || member.guild.client, 'first');
  if (!channel || !channel.isTextBased()) {
    logger.warn('First welcome channel is not available.');
    return;
  }

  // 1) Mention the member + 2) send the sticker.
  try {
    await channel.send({
      content: `<@${member.id}>`,
      stickers: [config.stickers.welcome],
      allowedMentions: { parse: ['users'] },
    });
  } catch (err) {
    logger.warn(`Welcome sticker failed: ${err.message}`);
  }

  // 3) Send the welcome text.
  try {
    const emoji = await require('../utils/emojis').resolveEmoji(member.client || member.guild.client, '1579914568870924338');
    await channel.send({
      content: `Welcome to Glory <@${member.id}> ${emoji}`,
      allowedMentions: { parse: ['users'] },
    });
  } catch (err) {
    logger.error(`First welcome text failed: ${err.message}`);
  }

  // 4) Send the same GIF as the GIF welcome channel.
  if (gifBuffer) {
    try {
      const { EmbedBuilder } = require('discord.js');
      const embed = new EmbedBuilder()
        .setTitle('Welcome to Glory')
        .setImage('attachment://welcome.gif')
        .setColor(0x2b2d31);
      await channel.send({
        embeds: [embed],
        files: [{ attachment: gifBuffer, name: 'welcome.gif' }],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      logger.error(`First welcome GIF failed: ${err.message}`);
    }
  }
}

module.exports = { sendFirstWelcome };
