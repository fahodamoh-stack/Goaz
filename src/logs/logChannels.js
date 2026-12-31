'use strict';

const { ChannelType } = require('discord.js');

// One room per logging category, inside the logs category
// (config.channels.logCategory, default 1585560975258689637).
//
// The bot creates whichever rooms are missing and points each category at its
// room (settings.logging.categories.<key>.channel, mirrored into
// settings.logChannels.<key>). Rooms are staff-only: @everyone cannot view
// them, the log-manager role and the bot can.
//
// The same run retires the old split rooms the bot used before the rebuild
// (member-log, message-delete-log, voice-log ...): a room is deleted only when
// it is one this bot made, it sits inside the logs category, its route has
// moved into a category room, and it is not one of the rooms still in use
// (the ticket room and the protection room stay). Re-running is safe: a room
// that is already gone, or was never ours, is skipped and the store entry is
// dropped.

const LOG_ROOMS = [
  { key: 'members', name: 'logs-members' },
  { key: 'messages', name: 'logs-messages' },
  { key: 'voice', name: 'logs-voice' },
  { key: 'actions', name: 'logs-actions' },
  { key: 'channels', name: 'logs-channels' },
  { key: 'server', name: 'logs-server' },
  { key: 'roles', name: 'logs-roles' },
  { key: 'mod', name: 'logs-mod' },
];

// Old split rooms, by the settings key that still points at them. ticketLogs
// and protectionLogs are NOT here: those logs did not move into a category.
const RETIRED_ROOMS = [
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

// Kept for callers that only want the list of rooms (tests, /logs summary).
const LOG_CHANNELS = LOG_ROOMS;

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

function rememberRoom(app, key, channelId) {
  app.store.setPath(`settings.logging.categories.${key}.channel`, channelId);
  app.store.setPath(`settings.logChannels.${key}`, channelId);
}

// Creates every missing category room, points the category at it, then retires
// the old split rooms that are no longer written to.
async function ensureLogChannels(app, guild, { categoryId = null, cleanup = true } = {}) {
  const category = await resolveCategory(app, guild, categoryId);
  const created = [];
  const existed = [];
  const kept = new Set();

  for (const def of LOG_ROOMS) {
    const found = findRoom(app, guild, category.id, def);
    if (found) {
      rememberRoom(app, def.key, found.id);
      kept.add(found.id);
      existed.push({ key: def.key, channel: found });
      continue;
    }
    const channel = await guild.channels.create({
      name: def.name,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: overwritesFor(app, guild),
      reason: 'Glory logging categories (/logs)',
    });
    rememberRoom(app, def.key, channel.id);
    kept.add(channel.id);
    created.push({ key: def.key, channel });
  }

  const deleted = [];
  const skipped = [];
  if (cleanup) {
    for (const def of RETIRED_ROOMS) {
      const storedId = app.store.getPath(`settings.logChannels.${def.key}`);
      const candidates = [
        ...new Set(
          [
            storedId,
            ...guild.channels.cache.filter((ch) => ch.name === def.name && ch.parentId === category.id).keys(),
          ].filter(Boolean),
        ),
      ];
      for (const id of candidates) {
        const channel = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
        if (!channel) {
          app.store.deletePath(`settings.logChannels.${def.key}`);
          skipped.push({ key: def.key, id, reason: 'already gone' });
          continue;
        }
        if (kept.has(channel.id)) {
          skipped.push({ key: def.key, id, reason: 'already a category room' });
          continue;
        }
        // Only a log room this bot created, inside the logs category, and never
        // the category itself or anything outside it.
        if (channel.parentId !== category.id) {
          skipped.push({ key: def.key, id, reason: 'not inside the logs category' });
          continue;
        }
        if (channel.type !== ChannelType.GuildText) {
          skipped.push({ key: def.key, id, reason: 'not a text channel' });
          continue;
        }
        try {
          await channel.delete('Glory logging: replaced by the category rooms');
          deleted.push({ key: def.key, name: channel.name, id });
          app.store.deletePath(`settings.logChannels.${def.key}`);
        } catch (err) {
          skipped.push({ key: def.key, id, reason: `delete failed: ${err.message}` });
        }
      }
    }
  }

  if (created.length || deleted.length) {
    console.log(
      `[logs] ${created.length} room(s) created (${created.map((c) => c.channel.name).join(', ') || '—'}), ` +
        `${deleted.length} old room(s) removed (${deleted.map((d) => d.name).join(', ') || '—'}) in category ${category.id}`,
    );
  }
  return { created, existed, deleted, skipped, category };
}

module.exports = { LOG_ROOMS, LOG_CHANNELS, RETIRED_ROOMS, ensureLogChannels, resolveCategory, staffRoleId };
