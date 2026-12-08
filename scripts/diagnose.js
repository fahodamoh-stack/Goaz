'use strict';

/* Live diagnostic: checks configured IDs and bot permissions. Never prints the token. */

require('dotenv').config({ override: true });

const { Client, GatewayIntentBits, PermissionFlagsBits, Routes } = require('discord.js');
const { config } = require('../src/utils/config');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildEmojisAndStickers,
    GatewayIntentBits.GuildModeration,
  ],
});

const P = PermissionFlagsBits;
const permsToCheck = [
  ['ViewChannel', P.ViewChannel],
  ['SendMessages', P.SendMessages],
  ['EmbedLinks', P.EmbedLinks],
  ['AttachFiles', P.AttachFiles],
  ['AddReactions', P.AddReactions],
  ['UseExternalEmojis', P.UseExternalEmojis],
  ['ManageMessages', P.ManageMessages],
  ['ManageChannels', P.ManageChannels],
  ['ManageRoles', P.ManageRoles],
];

client.once('clientReady', async () => {
  const guild = client.guilds.cache.get(config.guildId) || client.guilds.cache.first();
  console.log(`Guild: ${guild.name} (${guild.id})`);
  console.log(`Bot: ${client.user.tag}`);

  try {
    if (client.application && client.application.emojis) {
      const all = await client.application.emojis.fetch();
      console.log(`Application emojis loaded: ${all.size}`);
    }
  } catch (err) {
    console.log(`Application emojis fetch failed: ${err.message}`);
  }

  const me = guild.members.me;
  const global = [
    ['Administrator', P.Administrator],
    ['BanMembers', P.BanMembers],
    ['KickMembers', P.KickMembers],
    ['ModerateMembers', P.ModerateMembers],
    ['ManageGuild', P.ManageGuild],
    ['ViewAuditLog', P.ViewAuditLog],
  ];
  console.log('\n-- Global permissions --');
  for (const [name, flag] of global) console.log(`${name}: ${me.permissions.has(flag) ? 'OK' : 'MISSING'}`);

  console.log('\n-- Channels --');
  for (const [key, id] of Object.entries(config.channels)) {
    let channel = null;
    try { channel = await guild.channels.fetch(id); } catch { /* missing */ }
    if (!channel) {
      console.log(`${key} (${id}): NOT FOUND / NO ACCESS`);
      continue;
    }
    const p = me.permissionsIn(channel);
    const missing = permsToCheck.filter(([, flag]) => !p.has(flag)).map(([name]) => name);
    console.log(`${key} (${channel.name}, type ${channel.type}, text=${channel.isTextBased()}): ${missing.length ? `missing ${missing.join(', ')}` : 'all OK'}`);
  }

  console.log('\n-- Roles --');
  for (const [key, id] of Object.entries(config.roles)) {
    console.log(`${key} (${id}): ${guild.roles.cache.has(id) ? 'OK' : 'NOT FOUND'}`);
  }
  for (const entry of config.reactionRoles) {
    console.log(`reaction role ${entry.roleId}: ${guild.roles.cache.has(entry.roleId) ? 'OK' : 'NOT FOUND'}`);
  }

  console.log('\n-- Emojis --');
  const emojiIds = [
    ...config.reactionRoles.map((entry) => entry.emojiId),
    ...config.ticketPanel.options.map((option) => option.emoji),
    config.commandSuccessEmoji,
  ];
  const appCache = client.application && client.application.emojis ? client.application.emojis.cache : null;
  for (const emojiId of emojiIds) {
    if (!emojiId) continue;
    let emoji = appCache ? appCache.get(emojiId) : null;
    let source = emoji ? 'application' : '';
    if (!emoji) {
      emoji = client.emojis.cache.get(emojiId);
      if (emoji) source = 'guild';
    }
    if (!emoji && client.application && client.application.emojis) {
      try {
        emoji = await client.application.emojis.fetch(emojiId);
        source = 'application';
      } catch { /* try guild emojis */ }
    }
    if (!emoji) {
      try {
        emoji = await client.emojis.fetch(emojiId);
        source = 'guild';
      } catch { /* unavailable */ }
    }
    console.log(`${emojiId}: ${emoji ? `OK (${emoji.name}) [${source}]` : 'UNAVAILABLE to this bot'}`);
  }

  console.log('\n-- Welcome sticker --');
  try {
    const sticker = await client.rest.get(Routes.sticker(config.stickers.welcome));
    console.log(`${config.stickers.welcome}: OK (${sticker.name})`);
  } catch (err) {
    console.log(`${config.stickers.welcome}: UNAVAILABLE (${err.message.slice(0, 120)})`);
  }

  client.destroy();
  process.exit(0);
});

client.login(process.env.DISCORD_TOKEN).catch((err) => {
  console.error(`Login failed: ${err.message}`);
  process.exit(1);
});
