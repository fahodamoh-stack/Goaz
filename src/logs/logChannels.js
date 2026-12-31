'use strict';

const { ChannelType } = require('discord.js');
const { hasRole } = require('../utils/permissions');

// One room per log type, inside the logs category
// (config.channels.logCategory, default 1585560975258689637).
//
// The bot creates whichever rooms are missing and points every route at its
// room: settings.logging.categories.<key>.channel for the eight dispatcher
// categories, and settings.logChannels.<route> for the legacy senders
// (tickets, protection, security, moderation, bulk delete). Rooms are
// staff-only: @everyone cannot view them, the log-manager role and the bot can.
//
// A room is created only when the bot can post in it: a channel Discord hands
// back that the bot cannot see or write in is removed again and reported as
// failed, never left behind dead.
//
// This is the only place that creates a room. The send-time repair in
// logger.js calls ensureLogChannels; the startup check below calls it too.
//
// The same run retires the old split rooms the bot used before the rebuild
// (member-log, message-delete-log, voice-log ...): a room is deleted only when
// it is one this bot made, it sits inside the logs category, its route has
// moved into a room, and it is not one of the rooms still in use (the ticket,
// protection and security rooms stay). Deleting is opt-in (cleanup: true).
// Re-running is safe: a room that is already gone, or was never ours, is
// skipped and the store entry is dropped.

// The rooms, one per log type the build actually emits. `routes` lists the
// settings.logChannels keys that must point at the room; `category` adds the
// settings.logging.categories.<key>.channel entry the dispatcher reads.
const LOG_ROOMS = [
  { key: 'members', name: 'logs-members', category: true, routes: ['members'] },
  { key: 'messages', name: 'logs-messages', category: true, routes: ['messages'] },
  { key: 'voice', name: 'logs-voice', category: true, routes: ['voice'] },
  { key: 'actions', name: 'logs-actions', category: true, routes: ['actions'] },
  { key: 'channels', name: 'logs-channels', category: true, routes: ['channels'] },
  { key: 'server', name: 'logs-server', category: true, routes: ['server'] },
  { key: 'roles', name: 'logs-roles', category: true, routes: ['roles'] },
  // The mod category and the legacy moderation sender share one room.
  { key: 'mod', name: 'logs-mod', category: true, routes: ['mod', 'moderationLogs'] },
  { key: 'tickets', name: 'logs-tickets', routes: ['ticketLogs'] },
  { key: 'protection', name: 'logs-protection', routes: ['protectionLogs'] },
  { key: 'security', name: 'logs-security', routes: ['securityLogs'] },
  { key: 'bulkDelete', name: 'logs-bulk-delete', routes: ['bulkDeleteLogs'] },
];

// Every route key this setup owns. The general room (config.channels.logs) is
// not here: it is the logger's fallback, not a room this module makes.
const ROUTE_KEYS = [...new Set(LOG_ROOMS.flatMap((room) => room.routes))];

// Old split rooms, by the settings key that still points at them.
//
// ticketLogs, protectionLogs and securityLogs are NOT here on purpose: those
// logs did not move into a category room, the code still sends to them
// (tickets.js, antiNuke.js, antiRaid.js, security/log.js) and their ids are
// still configured, so their rooms must survive this run.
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
];

// Kept for callers that only want the list of rooms (tests, /logs summary).
const LOG_CHANNELS = LOG_ROOMS;

function staffRoleId(app) {
  return app.config.permissions?.staffManagerRole || '1561045275643215992';
}

// A raw 50013 from Discord is not a useful answer to the person running
// /logs, so check the bot's own permission first and say what to do instead.
function assertCanManageChannels(guild) {
  const me = guild?.members?.me;
  if (!me || typeof me.permissions?.has !== 'function') return; // unknown: let Discord answer
  if (me.permissions.has('Administrator') || me.permissions.has('ManageChannels')) return;
  const err = new Error(
    'I need the Manage Channels permission in this server to create the log rooms. ' +
      'Grant it to my role (or Administrator), then run /logs again.',
  );
  err.code = 'MISSING_MANAGE_CHANNELS';
  throw err;
}

// Who may build the log rooms: the server owner, an Administrator, the
// configured log-manager role, or the bot owner's own account. The refusal
// reports every check it ran, so a "no" can be diagnosed from one message
// instead of a guess.
const LOG_ROOM_OWNER_IDS = ['1093503191951347783'];

function logRoomsGate(member, app) {
  const staffRole = staffRoleId(app);
  const guild = member?.guild || null;
  const ownerId = guild?.ownerId ? String(guild.ownerId) : null;
  const id = member?.id ? String(member.id) : null;
  const checks = [
    {
      key: 'server owner',
      ok: Boolean(id && ownerId && id === ownerId),
      found: id ? `you are ${id}, this server's owner is ${ownerId || 'unknown'}` : 'your member record was empty',
    },
    {
      key: 'Administrator',
      ok: Boolean(member?.permissions?.has?.('Administrator')),
      found: 'the permission on your roles',
    },
    {
      key: 'log-manager role',
      ok: hasRole(member, staffRole),
      found: staffRole ? `<@&${staffRole}>` : 'no role configured in config.permissions.staffManagerRole',
    },
    {
      key: 'bot owner account',
      ok: Boolean(id && LOG_ROOM_OWNER_IDS.includes(id)),
      found: LOG_ROOM_OWNER_IDS.join(', '),
    },
  ];
  return { ok: checks.some((c) => c.ok), checks };
}

function logRoomsRefusal(member, gate) {
  const id = member?.id ? String(member.id) : null;
  return [
    "You don't have permission!",
    'Log rooms setup is limited to the server owner, an Administrator, the log-manager role, or the bot owner account.',
    id ? `What I found on ${id}:` : 'I could not read your member record.',
    ...gate.checks.map((c) => `- ${c.key}: ${c.ok ? 'yes' : 'no'} (${c.found})`),
  ].join('\n');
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

// Can the bot post in this channel? Asked of Discord when the channel can
// answer, otherwise trusted from the overwrites this module writes (the bot is
// always granted View Channel and Send Messages there).
function canPost(channel, me) {
  if (!channel) return false;
  if (me && typeof channel.permissionsFor === 'function') {
    try {
      const perms = channel.permissionsFor(me);
      if (perms && typeof perms.has === 'function') {
        return Boolean(perms.has('ViewChannel') && perms.has('SendMessages'));
      }
    } catch (_) {
      /* fall through to the overwrites we wrote */
    }
  }
  return true;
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

// The room this def already has: a text room inside the category that one of
// its routes already points at, otherwise a text room in the category carrying
// the same name.
function findRoom(app, guild, categoryId, def) {
  for (const route of def.routes) {
    const storedId = app.settings.logChannel(route);
    if (!storedId) continue;
    const stored = guild.channels.cache.get(storedId);
    if (stored && stored.parentId === categoryId && stored.type === ChannelType.GuildText) return stored;
  }
  const inCategory = [...guild.channels.cache.values()].filter(
    (ch) => ch.parentId === categoryId && ch.name === def.name && ch.type === ChannelType.GuildText,
  );
  return inCategory.length ? inCategory[0] : null;
}

function rememberRoom(app, def, channelId) {
  for (const route of def.routes) app.store.setPath(`settings.logChannels.${route}`, channelId);
  if (def.category) app.store.setPath(`settings.logging.categories.${def.key}.channel`, channelId);
}

// Find or create one room. Throws when the room cannot be created or cannot be
// posted in (the half-made room is removed first).
async function ensureRoom(app, guild, category, def) {
  const found = findRoom(app, guild, category.id, def);
  if (found) {
    rememberRoom(app, def, found.id);
    return { channel: found, created: false };
  }
  const channel = await guild.channels.create({
    name: def.name,
    type: ChannelType.GuildText,
    parent: category.id,
    permissionOverwrites: overwritesFor(app, guild),
    reason: 'Glory logging rooms (/logs)',
  });
  if (!canPost(channel, guild.members?.me)) {
    await channel.delete('Glory logging: the bot cannot post in the room it just made').catch(() => {});
    const err = new Error(`I made ${def.name} but cannot post in it, so I removed it again.`);
    err.code = 'ROOM_NOT_POSTABLE';
    throw err;
  }
  rememberRoom(app, def, channel.id);
  return { channel, created: true };
}

// Creates every missing room and points every route at its room.
//
// Deleting the old split rooms is opt-in (cleanup: true, /logs cleanup:true):
// creating the rooms must never remove history nobody asked to remove.
async function ensureLogChannels(app, guild, { categoryId = null, cleanup = false } = {}) {
  assertCanManageChannels(guild);
  const category = await resolveCategory(app, guild, categoryId);
  const created = [];
  const existed = [];
  const failed = [];
  const kept = new Set();

  for (const def of LOG_ROOMS) {
    try {
      const room = await ensureRoom(app, guild, category, def);
      kept.add(room.channel.id);
      (room.created ? created : existed).push({ key: def.key, channel: room.channel });
    } catch (err) {
      // One room failing must not stop the rest: the others still get made, and
      // the logger falls back to the general room for this route.
      failed.push({ key: def.key, reason: err.message });
      console.warn(`[logs] ${def.name} could not be set up: ${err.message}`);
    }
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
  return { created, existed, deleted, skipped, failed, category };
}

// Startup check: every route this setup owns must point at a text channel that
// exists. Stale ids are repaired with one pass of the setup itself (the only
// creator), then read back; anything still missing is reported, and the logger
// sends those to the general room instead of dropping the line.
async function verifyLogChannels(app, guild) {
  if (!guild) return { ok: [], repaired: [], missing: [], error: null };
  const ok = [];
  const stale = [];

  for (const key of ROUTE_KEYS) {
    const id = app.settings.logChannel(key);
    if (id) {
      const channel = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
      if (channel && channel.type === ChannelType.GuildText) {
        ok.push({ key, id });
        continue;
      }
    }
    stale.push({ key, id: id || null });
  }
  if (!stale.length) return { ok, repaired: [], missing: [], error: null };

  let error = null;
  try {
    await ensureLogChannels(app, guild);
  } catch (err) {
    error = err.message;
  }

  const repaired = [];
  const missing = [];
  for (const entry of stale) {
    const id = app.settings.logChannel(entry.key);
    const channel = id ? guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null)) : null;
    if (channel && channel.type === ChannelType.GuildText) {
      repaired.push({ key: entry.key, id: channel.id, previous: entry.id });
    } else {
      missing.push({ key: entry.key, id: entry.id });
    }
  }

  console.log(
    `[logs] log rooms checked: ${ok.length} fine, ${repaired.length} repaired, ${missing.length} still missing` +
      (error ? ` (${error})` : ''),
  );
  return { ok, repaired, missing, error };
}

module.exports = {
  LOG_ROOMS,
  LOG_CHANNELS,
  RETIRED_ROOMS,
  ROUTE_KEYS,
  ensureLogChannels,
  ensureRoom,
  verifyLogChannels,
  resolveCategory,
  staffRoleId,
  assertCanManageChannels,
  logRoomsGate,
  logRoomsRefusal,
  canPost,
  LOG_ROOM_OWNER_IDS,
};
