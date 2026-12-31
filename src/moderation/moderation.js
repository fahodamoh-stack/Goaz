'use strict';

const { sendLog, logEmbed } = require('../logs/logger');
const { emit } = require('../logs/dispatch');
const journal = require('../logs/journal');
const { warn } = require('../utils/errors');

function unix(date = new Date()) {
  return Math.floor(date.getTime() / 1000);
}

// Command name -> the mod-category event it belongs to. Everything that lands
// here is recorded in the journal and written as one mod card, so a command and
// the audit log never produce two different-looking lines for one action.
const MOD_EVENTS = {
  ban: 'ban',
  unban: 'unban',
  kick: 'kick',
  timeout: 'timeout',
  'time out': 'timeout',
  تايم: 'timeout',
  mute: 'timeout',
  untimeout: 'timeoutRemoved',
  'time out removed': 'timeoutRemoved',
  unmute: 'timeoutRemoved',
  warn: 'warn',
  وارن: 'warn',
  unwarn: 'warnRemoved',
  انوارن: 'warnRemoved',
  'warn removed': 'warnRemoved',
  'وارن كلو': 'warnRemoved',
};

function modEventFor(command) {
  return (
    MOD_EVENTS[
      String(command || '')
        .trim()
        .toLowerCase()
    ] || null
  );
}

// Moderation log: moderator, target, command, reason, channel, time.
async function logModeration(app, { guild, moderator, target, command, reason, channel, extra }) {
  const event = modEventFor(command);
  if (event) {
    // Recorded here, not in the dispatcher: the action counts in the stats even
    // when the mod category is switched off or has no room yet.
    journal.record(app, {
      category: 'mod',
      event,
      guildId: guild?.id,
      actorId: moderator?.id,
      targetId: target?.id,
      channelId: channel?.id || channel || null,
      reason: reason || null,
      summary: extra ? String(extra) : String(command),
    });
    return emit(app, event, {
      guild,
      user: target || null,
      moderator: moderator || null,
      channel: channel ? { id: channel.id || channel } : null,
      reason: reason || null,
      extra,
      journaled: true,
    });
  }
  const fields = [
    { name: 'Moderator', value: `<@${moderator.id}> (${moderator.id})` },
    { name: 'Target', value: target ? `<@${target.id}> (${target.id})` : 'N/A' },
    { name: 'Command', value: String(command) },
    { name: 'Reason', value: reason || 'No reason provided', inline: false },
    { name: 'Channel', value: channel ? `<#${channel.id || channel}>` : 'N/A' },
    { name: 'Time', value: `<t:${unix()}:F>` },
  ];
  if (extra) fields.push({ name: 'Details', value: extra, inline: false });
  return sendLog(app, 'moderationLogs', { embeds: [logEmbed('Moderation Action', fields, 0xed4245, guild)] });
}

// Role add/remove logs are de-duplicated (command + guildMemberUpdate both observe the same change).
const recentRoleLogs = new Map();
const ROLE_DEDUPE_MS = 5000;

async function logRoleChange(app, { guild, moderator, target, role, action }) {
  const key = `${guild.id}:${target.id}:${role.id}:${action}`;
  const now = Date.now();
  const last = recentRoleLogs.get(key);
  if (last && now - last < ROLE_DEDUPE_MS) return null;
  recentRoleLogs.set(key, now);
  if (recentRoleLogs.size > 500) {
    for (const [k, t] of recentRoleLogs) if (now - t > ROLE_DEDUPE_MS) recentRoleLogs.delete(k);
  }
  const fields = [
    { name: 'Action', value: action === 'add' ? 'Role Add' : 'Role Remove' },
    { name: 'Member', value: `<@${target.id}> (${target.id})` },
    { name: 'Role', value: `<@&${role.id}> (${role.name || role.id})` },
    { name: 'By', value: moderator ? `<@${moderator.id}>` : 'Unknown' },
    { name: 'Time', value: `<t:${unix()}:F>` },
  ];
  return sendLog(app, 'moderationLogs', {
    embeds: [
      logEmbed(action === 'add' ? 'Role Add' : 'Role Remove', fields, action === 'add' ? 0x57f287 : 0xfee75c, guild),
    ],
  });
}

function _resetRoleDedupe() {
  recentRoleLogs.clear();
}

// ----- warnings -----
function warningsOf(app, guildId, userId) {
  return app.store.getPath(`warnings.${guildId}.${userId}`, []);
}

function addWarning(app, guildId, userId, moderatorId, reason) {
  const list = [...warningsOf(app, guildId, userId)];
  const entry = { id: Date.now().toString(36), moderatorId, reason: reason || 'No reason provided', at: Date.now() };
  list.push(entry);
  app.store.setPath(`warnings.${guildId}.${userId}`, list);
  return { entry, total: list.length };
}

function removeWarning(app, guildId, userId, index) {
  const list = [...warningsOf(app, guildId, userId)];
  if (!list.length) return null;
  const i = index ? index - 1 : list.length - 1;
  if (i < 0 || i >= list.length) return null;
  const [removed] = list.splice(i, 1);
  app.store.setPath(`warnings.${guildId}.${userId}`, list);
  return removed;
}

function clearWarnings(app, guildId, userId) {
  const count = warningsOf(app, guildId, userId).length;
  app.store.setPath(`warnings.${guildId}.${userId}`, []);
  return count;
}

// ----- temporary bans (softban with duration) -----
const banTimers = new Map();

function scheduleUnban(app, guildId, userId, untilMs) {
  const key = `${guildId}:${userId}`;
  if (banTimers.has(key)) clearTimeout(banTimers.get(key));
  const delay = Math.min(Math.max(untilMs - Date.now(), 0), 2 ** 31 - 1);
  const timer = setTimeout(async () => {
    banTimers.delete(key);
    // The record is only dropped once the ban is actually over: a reschedule
    // (clock skew / long delays) must keep meta.tempBans intact for restarts.
    let finished = false;
    try {
      const guild = app.client.guilds.cache.get(guildId);
      if (!guild) {
        finished = true;
        return;
      }
      if (untilMs > Date.now() + 1000) {
        scheduleUnban(app, guildId, userId, untilMs);
        return;
      }
      await guild.members.unban(userId, 'Temporary ban expired');
      finished = true;
    } catch (err) {
      warn('moderation', `temporary unban failed for ${userId}`, err);
      finished = true;
    } finally {
      if (finished) {
        const list = (app.store.getPath('meta.tempBans', []) || []).filter(
          (b) => !(b.guildId === guildId && b.userId === userId),
        );
        app.store.setPath('meta.tempBans', list);
      }
    }
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
  banTimers.set(key, timer);
}

function trackTempBan(app, guildId, userId, untilMs) {
  const list = (app.store.getPath('meta.tempBans', []) || []).filter(
    (b) => !(b.guildId === guildId && b.userId === userId),
  );
  list.push({ guildId, userId, until: untilMs });
  app.store.setPath('meta.tempBans', list);
  scheduleUnban(app, guildId, userId, untilMs);
}

function restoreTempBans(app) {
  for (const b of app.store.getPath('meta.tempBans', []) || []) scheduleUnban(app, b.guildId, b.userId, b.until);
}

function _clearBanTimers() {
  for (const t of banTimers.values()) clearTimeout(t);
  banTimers.clear();
}

module.exports = {
  logModeration,
  logRoleChange,
  addWarning,
  removeWarning,
  clearWarnings,
  warningsOf,
  trackTempBan,
  restoreTempBans,
  _resetRoleDedupe,
  _clearBanTimers,
};
