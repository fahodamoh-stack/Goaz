'use strict';

const { EmbedBuilder } = require('discord.js');
const { config } = require('../utils/config');
const { fetchChannel } = require('../utils/settings');
const logger = require('../utils/logger');

const RELAY_ROOM = config.channels.relay; // 1560996806345629706

function isRelayRoom(channelId) {
  return String(channelId) === String(RELAY_ROOM);
}

function isGifAttachment(att) {
  const name = (att.name || att.url || '').toLowerCase();
  const ct = (att.contentType || '').toLowerCase();
  return ct.includes('gif') || name.endsWith('.gif');
}

function isImageAttachment(att) {
  const ct = (att.contentType || '').toLowerCase();
  return ct.startsWith('image/');
}

async function handleRelayMessage(message, client) {
  if (!isRelayRoom(message.channelId)) return false;
  if (!message.guild) return true;
  if (message.author?.bot || message.webhookId) return true; // prevent loops

  // Do not execute normal commands here, but relay still works.
  try {
    const content = message.content || '';
    // Collect attachments
    const attachments = [...(message.attachments?.values?.() || [])];
    const files = [];
    const embeds = [];

    // Preserve text/content in embed
    const base = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setDescription(content || '\u200b');

    // handle embeds/links in original message content naturally by keeping content in description;
    // also include original embeds' urls/images if present
    const firstUrl = (content.match(/https?:\/\/\S+/i) || [null])[0];

    // If there are gif attachments, send gif as embed image (re-upload to preserve)
    let imageSet = false;
    for (const att of attachments) {
      try {
        const res = await fetch(att.url);
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        const name = att.name || (isGifAttachment(att) ? 'file.gif' : 'file');
        if (!imageSet && (isGifAttachment(att) || isImageAttachment(att))) {
          files.push({ attachment: buf, name });
          base.setImage(`attachment://${name}`);
          imageSet = true;
        } else {
          files.push({ attachment: buf, name });
        }
      } catch (err) {
        logger.debug(`Relay attachment fetch failed: ${err.message}`);
      }
    }

    // include link after embed content if present (spec: if link after embed content show it after)
    const payload = { embeds: [base], allowedMentions: { parse: [] } };
    if (firstUrl && !content.includes('\n' + firstUrl)) {
      // keep link visible after embed as well
      payload.content = firstUrl;
    } else if (firstUrl && content.trim() === firstUrl) {
      payload.content = firstUrl;
    }
    if (files.length) payload.files = files;

    // If message had stickers, try to preserve by sending sticker ids (best effort)
    if (message.stickers && message.stickers.size) {
      payload.stickers = [...message.stickers.keys()].slice(0, 3);
    }

    // If nothing to send, ignore
    const hasAnything = (content && content.trim()) || files.length || (payload.stickers && payload.stickers.length);
    if (!hasAnything) {
      // still delete original to enforce "any message"
    } else {
      await message.channel.send(payload);
    }

    await message.delete().catch(() => {});
  } catch (err) {
    logger.warn(`Relay failed: ${err.message}`);
    // try to still delete to enforce room rule
    await message.delete().catch(() => {});
  }
  return true;
}

module.exports = { handleRelayMessage, isRelayRoom };
