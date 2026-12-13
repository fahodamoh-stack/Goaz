'use strict';

const { ChannelType } = require('discord.js');

// Every voice channel the bot creates lives in this category (VV) and nowhere
// else. Resolution order:
//   1. the configured TempVoice panel category when it is a category (config
//      overrides and tests inject their own here),
//   2. the fixed VV category — the enforcement step, so a deleted or
//      re-typed panel channel can never drop a new room at the guild root,
//   3. the creator channel's category as the last resort.
const VOICE_CATEGORY_ID = '1565806593726087300';

async function fetchCategory(guild, id) {
  if (!id) return null;
  const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  return ch && ch.type === ChannelType.GuildCategory ? ch : null;
}

async function resolveVoiceCategory(app, guild) {
  const cfg = (app && app.config && app.config.channels) || {};
  const panel = await fetchCategory(guild, cfg.tempVoicePanel);
  if (panel) return panel.id;
  const vv = await fetchCategory(guild, VOICE_CATEGORY_ID);
  if (vv) return vv.id;
  if (cfg.tempVoiceCreator) {
    const creator =
      guild.channels.cache.get(cfg.tempVoiceCreator) ||
      (await guild.channels.fetch(cfg.tempVoiceCreator).catch(() => null));
    if (creator && creator.parentId) return creator.parentId;
  }
  return null;
}

module.exports = { resolveVoiceCategory, VOICE_CATEGORY_ID };
