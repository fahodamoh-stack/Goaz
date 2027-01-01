'use strict';

const { COLORS } = require('./cards');
const { securityEvent, alertOwner } = require('./log');
const { isTrusted } = require('./trust');
const { warn } = require('../utils/errors');
const { LOG_KEYS } = require('../utils/settings');

// Anti-raid.
//
// Watches joins in a short window. When the count crosses the threshold the bot
// treats it as a raid and acts per config: pause invites (delete the cached
// ones and put them back afterwards, which is the closest Discord allows to a
// pause), lock the channels, punish the accounts that arrived in the burst, and
// announce it in the log room while DMing the owner. Everything is released
// automatically after autoUnlockMinutes, and `.antiraid off` releases it now.
const CFG_KEY = 'security.antiraid.config';
const STATE_KEY = 'security.antiraid.state';

const DEFAULTS = Object.freeze({
  enabled: false,
  joinThreshold: 8,
  windowSeconds: 60,
  punishJoiners: 'kick', // 'kick' | 'ban' | 'timeout' | 'none'
  timeoutMinutes: 10,
  pauseInvites: true,
  lockChannels: true,
  lockChannelIds: [], // empty = every text room except the log rooms
  autoUnlockMinutes: 10,
  alertOwner: true,
  skipStaff: true,
  punishWindowSeconds: 300, // punish everyone who joined this far back
});

// guildId -> [{ id, at }]
const joins = new Map();
let sweepTimer = null;

function cfg(app) {
  const fromConfig = app.config?.security?.antiraid;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  if (!['kick', 'ban', 'timeout', 'none'].includes(merged.punishJoiners)) merged.punishJoiners = 'kick';
  merged.joinThreshold = Math.max(2, Number(merged.joinThreshold) || DEFAULTS.joinThreshold);
  merged.windowSeconds = Math.max(1, Number(merged.windowSeconds) || DEFAULTS.windowSeconds);
  merged.timeoutMinutes = Math.max(1, Number(merged.timeoutMinutes) || DEFAULTS.timeoutMinutes);
  merged.autoUnlockMinutes = Math.max(1, Number(merged.autoUnlockMinutes) || DEFAULTS.autoUnlockMinutes);
  merged.punishWindowSeconds = Math.max(1, Number(merged.punishWindowSeconds) || DEFAULTS.punishWindowSeconds);
  merged.lockChannelIds = (Array.isArray(merged.lockChannelIds) ? merged.lockChannelIds : []).map(String);
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  app.store.setPath(CFG_KEY, { ...current, ...patch });
  return cfg(app);
}

function getState(app, guildId) {
  const raw = app.store?.getPath?.(STATE_KEY, null);
  const map = raw && typeof raw === 'object' ? raw : {};
  return map[String(guildId)] || null;
}

function setState(app, guildId, state) {
  const raw = app.store?.getPath?.(STATE_KEY, null);
  const map = raw && typeof raw === 'object' ? { ...raw } : {};
  if (state) map[String(guildId)] = state;
  else delete map[String(guildId)];
  app.store.setPath(STATE_KEY, map);
  return state;
}

function isActive(app, guildId) {
  const state = getState(app, guildId);
  return Boolean(state && state.active);
}

// ----- join window -----

function recentJoins(guildId, now, windowMs) {
  const list = (joins.get(guildId) || []).filter((j) => now - j.at <= windowMs);
  joins.set(guildId, list);
  return list;
}

/**
 * Record a join and decide whether it is part of a surge.
 * @returns {Promise<{raid: boolean, active: boolean, joiners: string[]}>}
 */
async function onJoin(app, member) {
  const config = cfg(app);
  if (!config.enabled || !member?.guild) return { raid: false, active: false, joiners: [] };
  if (member.user?.bot) return { raid: false, active: false, joiners: [] };
  const guildId = member.guild.id;
  const now = Date.now();
  const windowMs = config.windowSeconds * 1000;
  const list = recentJoins(guildId, now, windowMs);
  list.push({ id: String(member.id), at: now });
  joins.set(guildId, list);

  const state = getState(app, guildId);
  if (state?.active) {
    // Raid still running: this join is part of it.
    state.joiners = [...new Set([...(state.joiners || []), String(member.id)])];
    setState(app, guildId, state);
    await punishJoiners(app, member.guild, [member.id], config);
    return { raid: true, active: true, joiners: state.joiners };
  }

  if (list.length < config.joinThreshold) return { raid: false, active: false, joiners: [] };

  const joiners = list.map((j) => j.id);
  await trigger(app, member.guild, joiners, `${list.length} joins in ${config.windowSeconds}s`, config);
  return { raid: true, active: true, joiners };
}

async function trigger(app, guild, joiners, reason, config = cfg(app)) {
  const now = Date.now();
  const state = {
    active: true,
    startedAt: now,
    endsAt: now + config.autoUnlockMinutes * 60 * 1000,
    reason,
    joiners: [...new Set(joiners.map(String))],
    lockedChannels: [],
    savedInvites: [],
    punished: [],
  };
  setState(app, guild.id, state);

  if (config.pauseInvites) state.savedInvites = await pauseInvites(app, guild);
  if (config.lockChannels) state.lockedChannels = await lockChannels(app, guild, config);
  state.punished = await punishJoiners(app, guild, state.joiners, config);
  setState(app, guild.id, state);

  await securityEvent(app, {
    title: 'anti-raid triggered',
    lines: [
      { name: 'Reason', value: reason },
      { name: 'Joiners', value: String(state.joiners.length) },
      {
        name: 'Action',
        value: [
          config.pauseInvites ? 'Invites paused' : 'Invites unchanged',
          config.lockChannels ? `Locked ${state.lockedChannels.length} rooms` : 'Rooms unchanged',
          config.punishJoiners === 'none' ? 'No punishment' : `Joiner punishment: ${config.punishJoiners}`,
        ].join(' • '),
      },
      { name: 'Auto-unlock', value: `<t:${Math.floor(state.endsAt / 1000)}:R>` },
    ],
    color: COLORS.error,
  });

  if (config.alertOwner) {
    await alertOwner(app, guild, {
      title: 'anti-raid',
      lines: [
        'A join attack is hitting the server.',
        `Reason: ${reason}`,
        `Locked ${state.lockedChannels.length} rooms and paused ${state.savedInvites.length} invites.`,
        `Auto-unlocks after ${config.autoUnlockMinutes} minutes, or use \`.antiraid off\` to open it now.`,
      ],
    });
  }
  return state;
}

// ----- invites -----

async function pauseInvites(app, guild) {
  const saved = [];
  try {
    if (!guild?.invites || typeof guild.invites.fetch !== 'function') return saved;
    const list = await guild.invites.fetch();
    for (const invite of list.values()) {
      if (!invite?.code) continue;
      saved.push({
        code: String(invite.code),
        channelId: String(invite.channelId || invite.channel?.id || ''),
        maxAge: Number(invite.maxAge) || 0,
        maxUses: Number(invite.maxUses) || 0,
        temporary: Boolean(invite.temporary),
      });
      try {
        if (typeof invite.delete === 'function') await invite.delete('Anti-raid: invites paused');
      } catch (err) {
        warn('security', `could not delete invite ${invite.code}`, err);
      }
    }
  } catch (err) {
    warn('security', 'could not pause invites', err);
  }
  return saved;
}

async function restoreInvites(app, guild, saved = []) {
  let restored = 0;
  for (const entry of saved) {
    try {
      const channel =
        guild.channels?.cache?.get?.(entry.channelId) ||
        (await guild.channels?.fetch?.(entry.channelId).catch(() => null));
      if (!channel || typeof channel.createInvite !== 'function') continue;
      await channel.createInvite({
        maxAge: entry.maxAge || 0,
        maxUses: entry.maxUses || 0,
        temporary: entry.temporary || false,
        unique: false,
        reason: 'Anti-raid: invites restored',
      });
      restored += 1;
    } catch (err) {
      warn('security', `could not restore invite for channel ${entry.channelId}`, err);
    }
  }
  return restored;
}

// ----- channels -----

function lockTargets(guild, config) {
  const ids = config.lockChannelIds.length ? config.lockChannelIds : null;
  const out = [];
  for (const channel of guild.channels?.cache?.values?.() || []) {
    if (!channel || typeof channel.permissionOverwrites?.edit !== 'function') continue;
    if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) continue;
    if (typeof channel.isThread === 'function' && channel.isThread()) continue;
    if (ids) {
      if (!ids.includes(String(channel.id))) continue;
    } else if (channel.type === 4) {
      continue; // categories hold no messages
    }
    out.push(channel);
  }
  return out;
}

async function lockChannels(app, guild, config = cfg(app)) {
  const locked = [];
  // Log rooms stay open: the raid report has to land somewhere.
  const logIds = new Set(
    LOG_KEYS.map((key) => {
      try {
        return String(app.settings?.logChannel?.(key) || '');
      } catch (_) {
        return '';
      }
    }).filter(Boolean),
  );
  for (const channel of lockTargets(guild, config)) {
    if (!config.lockChannelIds.length && logIds.has(String(channel.id))) continue;
    try {
      await channel.permissionOverwrites.edit(
        guild.id,
        { SendMessages: false },
        { reason: 'Anti-raid: channels locked' },
      );
      locked.push(String(channel.id));
    } catch (err) {
      warn('security', `could not lock channel ${channel.id}`, err);
    }
  }
  return locked;
}

async function unlockChannels(app, guild, channelIds = []) {
  let unlocked = 0;
  for (const id of channelIds) {
    try {
      const channel = guild.channels?.cache?.get?.(id) || (await guild.channels?.fetch?.(id).catch(() => null));
      if (!channel || typeof channel.permissionOverwrites?.edit !== 'function') continue;
      await channel.permissionOverwrites.edit(
        guild.id,
        { SendMessages: null },
        { reason: 'Anti-raid: channels unlocked' },
      );
      unlocked += 1;
    } catch (err) {
      warn('security', `could not unlock channel ${id}`, err);
    }
  }
  return unlocked;
}

// ----- punishment -----

async function punishJoiners(app, guild, ids, config = cfg(app)) {
  const done = [];
  if (config.punishJoiners === 'none') return done;
  for (const id of ids) {
    const member = await guild.members?.fetch?.(id).catch(() => null);
    if (!member) continue;
    if (member.user?.bot) continue;
    if (isTrusted(app, member)) continue;
    if (String(guild.ownerId) === String(id)) continue;
    if (config.skipStaff) {
      const staff = new Set(
        ['admin', 'support', 'escalation'].map((key) => String(app.config?.roles?.[key] || '')).filter(Boolean),
      );
      const hasStaff = [...(member.roles?.cache?.keys?.() || [])].some((rid) => staff.has(String(rid)));
      if (hasStaff) continue;
    }
    try {
      if (config.punishJoiners === 'ban') {
        await guild.members.ban(id, { reason: 'Anti-raid: join burst' });
      } else if (config.punishJoiners === 'timeout') {
        await member.timeout(config.timeoutMinutes * 60 * 1000, 'Anti-raid: join burst');
      } else {
        await member.kick('Anti-raid: join burst');
      }
      done.push(String(id));
    } catch (err) {
      warn('security', `could not punish raid account ${id}`, err);
    }
  }
  return done;
}

// ----- release -----

async function release(app, guild, reason = 'manual release') {
  const state = getState(app, guild.id);
  if (!state?.active) return { released: false };
  const unlocked = await unlockChannels(app, guild, state.lockedChannels || []);
  const restored = await restoreInvites(app, guild, state.savedInvites || []);
  setState(app, guild.id, null);
  joins.delete(guild.id);
  await securityEvent(app, {
    title: 'anti-raid released',
    lines: [
      { name: 'Reason', value: reason },
      { name: 'Rooms unlocked', value: String(unlocked) },
      { name: 'Invites restored', value: String(restored) },
    ],
    color: COLORS.success,
  });
  return { released: true, unlocked, restored };
}

async function sweep(app, now = Date.now()) {
  const raw = app.store?.getPath?.(STATE_KEY, null);
  const map = raw && typeof raw === 'object' ? raw : {};
  let released = 0;
  for (const [guildId, state] of Object.entries(map)) {
    if (!state?.active) continue;
    if (Number(state.endsAt || 0) > now) continue;
    const guild = app.client.guilds?.cache?.get?.(guildId);
    if (!guild) {
      setState(app, guildId, null);
      continue;
    }
    await release(app, guild, 'auto release after the raid window');
    released += 1;
  }
  return released;
}

function start(app, { intervalMs = 30_000 } = {}) {
  if (sweepTimer) return sweepTimer;
  sweepTimer = setInterval(() => {
    sweep(app).catch((err) => warn('security', 'anti-raid sweep failed', err));
  }, intervalMs);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  app.timers?.push?.(sweepTimer);
  return sweepTimer;
}

function stop() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

function _resetState() {
  joins.clear();
}

module.exports = {
  CFG_KEY,
  STATE_KEY,
  DEFAULTS,
  cfg,
  setConfig,
  getState,
  setState,
  isActive,
  onJoin,
  trigger,
  release,
  pauseInvites,
  restoreInvites,
  lockChannels,
  unlockChannels,
  punishJoiners,
  sweep,
  start,
  stop,
  _resetState,
};
