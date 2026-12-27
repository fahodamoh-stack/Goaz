'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');

function isRelayChannel(app, channelId) {
  const id = app.settings.channel('relay');
  return Boolean(id) && id === channelId;
}

// Re-sends a member message as the bot (same room) and deletes the original.
// Bots and webhooks are ignored so the relay can never loop on its own output.
async function handleRelay(app, message) {
  if (!message.guild || !isRelayChannel(app, message.channelId || message.channel?.id))
    return { inRelay: false, relayed: false };
  if (message.author?.bot || message.webhookId || message.system) return { inRelay: true, relayed: false };

  let content = message.content || '';
  const embeds = [];
  for (const e of [...(message.embeds || [])]) {
    if (embeds.length >= 10) break;
    if (e.url && content.includes(e.url)) continue; // link preview of a URL that stays in the text
    embeds.push(EmbedBuilder.from(e));
  }

  const files = [];
  const failedLinks = [];
  for (const a of [...(message.attachments?.values?.() || [])].slice(0, 10)) {
    try {
      const attachment = await app.fetchBuffer(a.url);
      files.push({ attachment, name: a.name || 'file' });
    } catch (err) {
      warn('relay', `attachment ${a.name} could not be re-uploaded; linking instead`, err);
      failedLinks.push(a.url);
    }
  }
  if (failedLinks.length) content = [content, ...failedLinks].filter(Boolean).join('\n');

  const stickers = [...(message.stickers?.values?.() || [])].map((s) => s.id).slice(0, 3);
  if (!content && !embeds.length && !files.length && !stickers.length) return { inRelay: true, relayed: false };

  const payload = { allowedMentions: { parse: [] } };
  if (content) payload.content = content;
  if (embeds.length) payload.embeds = embeds;
  if (files.length) payload.files = files;
  if (stickers.length) payload.stickers = stickers;

  try {
    await message.channel.send(payload);
  } catch (err) {
    warn('relay', 'could not re-send message; original kept', err);
    return { inRelay: true, relayed: false };
  }
  app.ignoreDeleted.add(message.id);
  try {
    await message.delete();
  } catch (err) {
    app.ignoreDeleted.delete(message.id);
    warn('relay', 'could not delete original message', err);
  }
  return { inRelay: true, relayed: true };
}

module.exports = { handleRelay, isRelayChannel };
