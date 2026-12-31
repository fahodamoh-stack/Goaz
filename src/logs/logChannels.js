'use strict';

const { ChannelType } = require('discord.js');

// Split log rooms: one text channel per log type inside the logs category
// (config.channels.logCategory, default 1585560975258689637). The bot creates
// whichever rooms are missing (at startup and via /logs) and stores each
// room's ID in settings.logChannels.<key>, which is exactly where sendLog
// looks first — so after setup every log lands in its own room.
//
// Rooms are staff-only: @everyone cannot view them, the log-manager role
// (config.permissions.staffManagerRole, 1561045275643215992) and the bot can.

const LOG_CHANNELS = [
  { key: 'memberLogs', name: 'member-log' },
  { key: 'joinLogs', name: 'join-log' },
  { key: 'leaveLog', name: 'leave-log' },
  { key: 'inviteLogs', name: 'invite-log' },
  { key: 'moderationLogs', name: 'moderation-log' },
  { key: 'deletedMessages', name: 'message-delete-log' },
  { key: 'editedMessages', name: 'message-edit-log' },
  { key: 'bulkDeleteLogs', name: 'bulk-delete-log' },
  { key: 'roleLogs', name: 'role-log' },
  { key: 'channelLogs', name: 'channel-log' },
  { key: 'serverLogs', name: 'server-log' },
  { key: 'voiceLogs', name: 'voice-log' },
  { key: 'ticketLogs', name: 'ticket-log' },
  { key: 'protectionLogs', name: 'protection-log' },
  { key: 'securityLogs', name: 'security-log' },
];

function staffRoleId(app) {
  return app.config.permissions?.staffManagerRole || '1561045275643215992';
}

function overwritesFor(app, guild) {
  const overwrites = [{ id: guild.id, deny: ['ViewChannel'] }];
  const staffRole = staffRoleId(app);
  if (guild.roles?.cache?.has?.(staffRole)) {
    overwrites.push({ id: staffRole, allow: ['ViewChannel'] });
  }
  if (app.client.user?.id) {
    overwrites.push({ id: app.client.user.id, allow: ['ViewChannel', 'SendMessages'] });
  }
  return overwrites;
}

async function resolveCategory(app, guild, categoryId) {
  const id = categoryId || app.settings.logChannel('logCategory') || app.config.channels?.logCategory;
  if (!id) throw new Error('No logs category is configured (channels.logCategory).');
  const category = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  if (!category) throw new Error(`Logs category <#${id}> was not found in this server.`);
  if (category.type !== ChannelType.GuildCategory) {
    throw new Error(`<#${id}> is not a category channel.`);
  }
  return category;
}

function findRoom(app, guild, categoryId, def) {
  const inCategory = [...guild.channels.cache.values()].filter(
    (ch) => ch.parentId === categoryId && ch.name === def.name && ch.type === ChannelType.GuildText,
  );
  if (inCategory.length) return inCategory[0];
  const storedId = app.settings.logChannel(def.key);
  const stored = storedId ? guild.channels.cache.get(storedId) : null;
  return stored && stored.parentId === categoryId ? stored : null;
}

// Creates every missing log room in the category and points each log route
// at its room (persisted in settings.logChannels). Safe to re-run: existing
// rooms are kept and reported, never duplicated.
async function ensureLogChannels(app, guild, { categoryId = null } = {}) {
  const category = await resolveCategory(app, guild, categoryId);
  const created = [];
  const existed = [];
  for (const def of LOG_CHANNELS) {
    const found = findRoom(app, guild, category.id, def);
    if (found) {
      if (app.settings.logChannel(def.key) !== found.id) {
        app.store.setPath(`settings.logChannels.${def.key}`, found.id);
      }
      existed.push({ key: def.key, channel: found });
      continue;
    }
    const channel = await guild.channels.create({
      name: def.name,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: overwritesFor(app, guild),
      reason: 'Glory split log rooms (/logs)',
    });
    app.store.setPath(`settings.logChannels.${def.key}`, channel.id);
    created.push({ key: def.key, channel });
  }
  if (created.length) {
    console.log(
      `[logs] created ${created.length} log room(s) in category ${category.id}: ${created.map((c) => c.channel.name).join(', ')}`,
    );
  }
  return { created, existed, category };
}

module.exports = { LOG_CHANNELS, ensureLogChannels, resolveCategory, staffRoleId };
