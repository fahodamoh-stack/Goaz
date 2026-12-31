'use strict';

const { makeMath } = require('./levelMath');
const { isXpWorthy, dayKey } = require('./xpRules');
const { warn } = require('../utils/errors');
const { canSelfAssignRole } = require('../utils/permissions');

function newRecord() {
  return { messages: 0, xp: 0, level: 0, lastTextXpAt: 0, voiceMs: 0, rewardsGiven: [], xpDay: '', xpDayCount: 0 };
}

class Levels {
  constructor(app) {
    this.app = app;
    this.math = makeMath(app.config.levelSystem);
    this.sessions = new Map(); // `${guildId}:${userId}` -> joinedAt (ms)
  }

  get ls() {
    return this.app.settings.levelSystem;
  }

  user(guildId, userId) {
    const path = `levels.${guildId}.${userId}`;
    let rec = this.app.store.getPath(path);
    if (!rec || typeof rec !== 'object') {
      rec = newRecord();
      this.app.store.setPath(path, rec);
    } else {
      const base = newRecord();
      for (const k of Object.keys(base)) if (rec[k] === undefined) rec[k] = base[k];
    }
    return rec;
  }

  save(guildId, userId, rec) {
    this.app.store.setPath(`levels.${guildId}.${userId}`, rec);
  }

  forbiddenRoleIds() {
    const ids = new Set([this.app.settings.role('status100DisplayOnly')]);
    for (const t of this.app.config.levelSystem.statusTiers) ids.add(t.roleId);
    return ids;
  }

  async safeAdd(member, roleId, why) {
    if (!roleId || this.forbiddenRoleIds().has(roleId)) return false;
    if (member.roles.cache.has(roleId)) return false;
    // Never auto-grant a protected/staff role from level configuration.
    const allowed = canSelfAssignRole(this.app, member.guild, member.guild?.roles?.cache?.get(String(roleId)));
    if (!allowed.ok) {
      warn('levels', `refusing to grant role ${roleId} to ${member.id}: ${allowed.reason}`);
      return false;
    }
    try {
      await member.roles.add(roleId, why);
      return true;
    } catch (err) {
      warn('levels', `could not grant role ${roleId} to ${member.id}`, err);
      return false;
    }
  }

  async safeRemove(member, roleId, why) {
    if (!roleId || !member.roles.cache.has(roleId)) return false;
    try {
      await member.roles.remove(roleId, why);
      return true;
    } catch (err) {
      warn('levels', `could not remove role ${roleId} from ${member.id}`, err);
      return false;
    }
  }

  // Recalculates level from messages, grants one-time coin rewards, syncs roles and announces.
  async applyLevelRewards(guild, member, { announce = true } = {}) {
    const ls = this.ls;
    const rec = this.user(guild.id, member.id);
    const prev = rec.level;
    const level = this.math.levelFromMessages(rec.messages);
    rec.level = level;

    let coinsTotal = 0;
    for (let l = 1; l <= level; l += 1) {
      const key = `level:${l}`;
      if (rec.rewardsGiven.includes(key)) continue;
      rec.rewardsGiven.push(key);
      coinsTotal += this.math.rewardCoins(l);
    }
    if (coinsTotal > 0) this.app.coins.add(guild.id, member.id, coinsTotal);
    this.save(guild.id, member.id, rec);

    const result = {
      level,
      prev,
      coins: coinsTotal,
      rewards: { levelRole: null, bonus: false, max: false },
      changed: level !== prev,
    };
    if (level < 1) return result;

    // Highest achieved level role; all lower level roles are removed.
    const best = this.math.levelRoleFor(level);
    if (best) {
      const granted = await this.safeAdd(member, best.roleId, `Level ${level}`);
      if (granted) result.rewards.levelRole = best.roleId;
      // Only drop lower level roles once the member actually holds the new
      // highest one; a failed grant (hierarchy/permissions/protected role)
      // must not demote them by stripping roles they already earned.
      if (granted || member.roles.cache.has(best.roleId)) {
        for (const roleId of Object.values(ls.levelRoles)) {
          if (roleId !== best.roleId) await this.safeRemove(member, roleId, `Level ${level}`);
        }
      }
    }
    if (level >= ls.permanentRoleLevel) {
      const added = await this.safeAdd(
        member,
        this.app.settings.role('levelPermanent'),
        `Level ${ls.permanentRoleLevel}+`,
      );
      result.rewards.bonus = added && prev < ls.permanentRoleLevel;
      result.crossedPermanent = prev < ls.permanentRoleLevel;
    }
    if (level >= ls.maxRoleLevel) {
      result.rewards.max = await this.safeAdd(member, this.app.settings.role('max'), 'MAX level');
    }

    if (announce && level > prev && this.app.levelUp) {
      try {
        await this.app.levelUp.announce({ guild, member, level, prev, result });
      } catch (err) {
        warn('levels', 'level-up announcement failed', err);
      }
    }
    return result;
  }

  // Forum posters carry the booster role and earn double XP (text and voice).
  xpMultiplier(guild, memberOrId) {
    try {
      const roleId = this.app.config.forum?.boosterRoleId || this.app.config.roles?.boosterReward;
      if (!roleId || !guild) return 1;
      const member = memberOrId?.roles ? memberOrId : guild.members?.cache?.get?.(memberOrId);
      return member?.roles?.cache?.has?.(roleId) ? 2 : 1;
    } catch (_) {
      return 1;
    }
  }

  // Text XP: +1 message and +textXpPerMessage XP, at most once per cooldown per user.
  // Hard mode (xpRules): spam (short / emoji-only / link-only / command messages)
  // never counts, and no more than `dailyMessageCap` messages count per UTC day,
  // so nobody can farm the curve by grinding one-liners.
  async handleText(message, now = Date.now()) {
    const ls = this.ls;
    if (!ls.enabled || !message.guild || !message.member || message.author?.bot || message.webhookId) return null;
    const rules = ls.xpRules || {};
    const content = message.content ?? '';
    if (!isXpWorthy(content, { prefix: this.app.settings.prefix, minChars: Number(rules.minChars) || 3 })) return null;
    const rec = this.user(message.guild.id, message.author.id);
    if (now - rec.lastTextXpAt < ls.textCooldownSeconds * 1000) return null;

    // Daily cap: reset the counter whenever the UTC day rolls over.
    const today = dayKey(now);
    if (rec.xpDay !== today) {
      rec.xpDay = today;
      rec.xpDayCount = 0;
    }
    const cap = Number(rules.dailyMessageCap) || 0;
    if (cap > 0 && rec.xpDayCount >= cap) return null;
    rec.xpDayCount += 1;

    rec.lastTextXpAt = now;
    rec.messages += 1;
    rec.xp += ls.textXpPerMessage * this.xpMultiplier(message.guild, message.member);
    this.save(message.guild.id, message.author.id, rec);
    if (this.math.levelFromMessages(rec.messages) !== rec.level) {
      return this.applyLevelRewards(message.guild, message.member);
    }
    return { level: rec.level, prev: rec.level, coins: 0, changed: false };
  }

  // /level add: set messages to the target level requirement, then apply rewards.
  async addLevels(guild, member, amount) {
    const rec = this.user(guild.id, member.id);
    const current = this.math.levelFromMessages(rec.messages);
    const target = Math.min(this.math.maxLevel, current + amount);
    rec.messages = Math.max(rec.messages, this.math.requiredMessages(target));
    this.save(guild.id, member.id, rec);
    return this.applyLevelRewards(guild, member);
  }

  // /rst: wipe every member's coins + level progress in this guild, and take
  // the level roles back. Records are deleted (not zeroed) so lifetime reads
  // start clean; open voice sessions are dropped too.
  async resetGuild(guild) {
    const guildId = guild.id;
    // Safety copy of the database file before irreversible deletion.
    const backupFile = typeof this.app.store.backupNow === 'function' ? this.app.store.backupNow('pre-rst') : null;
    const before = this.app.store.getPath(`levels.${guildId}`) || {};
    const coinsBefore = this.app.store.getPath(`coins.${guildId}`) || {};
    const userIds = new Set([...Object.keys(before), ...Object.keys(coinsBefore)]);
    if (typeof this.app.store.deletePath === 'function') {
      this.app.store.deletePath(`levels.${guildId}`);
      this.app.store.deletePath(`coins.${guildId}`);
    } else {
      this.app.store.setPath(`levels.${guildId}`, {});
      this.app.store.setPath(`coins.${guildId}`, {});
    }
    for (const key of [...this.sessions.keys()]) {
      if (String(key).startsWith(`${guildId}:`)) this.sessions.delete(key);
    }
    try {
      await guild.members.fetch();
    } catch (_) {
      /* cached roster is enough */
    }
    const roleIds = new Set(Object.values(this.ls.levelRoles || {}).filter(Boolean));
    for (const key of ['levelPermanent', 'max']) {
      const id = this.app.settings.role(key);
      if (id) roleIds.add(id);
    }
    let rolesRemoved = 0;
    for (const member of guild.members.cache.values()) {
      if (!member || member.user?.bot) continue;
      for (const roleId of roleIds) {
        if (await this.safeRemove(member, roleId, 'Levels reset')) rolesRemoved += 1;
      }
    }
    return { users: userIds.size, rolesRemoved, backup: backupFile ? require('path').basename(backupFile) : null };
  }

  // ----- voice -----
  voiceJoin(guildId, userId, now = Date.now()) {
    const key = `${guildId}:${userId}`;
    if (!this.sessions.has(key)) this.sessions.set(key, now);
  }

  voiceCommit(guildId, userId, now = Date.now(), keepOpen = false) {
    const key = `${guildId}:${userId}`;
    const start = this.sessions.get(key);
    if (start === undefined) return 0;
    if (keepOpen) this.sessions.set(key, now);
    else this.sessions.delete(key);
    const ms = Math.max(0, now - start);
    if (!ms) return 0;
    const rec = this.user(guildId, userId);
    const before = rec.voiceMs;
    rec.voiceMs += ms;
    if (this.ls.voiceXpEnabled) {
      const minutes = Math.floor(rec.voiceMs / 60000) - Math.floor(before / 60000);
      const guildObj = this.app.client.guilds.cache.get(guildId);
      rec.xp += minutes * (this.ls.voiceXpPerMinute || 0) * this.xpMultiplier(guildObj, userId);
    }
    this.save(guildId, userId, rec);
    return ms;
  }

  handleVoiceState(oldState, newState, now = Date.now()) {
    const member = newState.member || oldState.member;
    if (!member || member.user?.bot) return;
    const guildId = (newState.guild || oldState.guild).id;
    const from = oldState.channelId;
    const to = newState.channelId;
    if (!from && to) this.voiceJoin(guildId, member.id, now);
    else if (from && !to) this.voiceCommit(guildId, member.id, now);
    else if (from && to && from !== to) {
      this.voiceCommit(guildId, member.id, now);
      this.voiceJoin(guildId, member.id, now);
    }
  }

  seedVoice(client, now = Date.now()) {
    for (const guild of client.guilds.cache.values()) {
      for (const vs of guild.voiceStates?.cache?.values?.() || []) {
        if (vs.channelId && vs.member && !vs.member.user?.bot) this.voiceJoin(guild.id, vs.id || vs.member.id, now);
      }
    }
  }

  // Save every open session (shutdown / periodic) and keep tracking.
  flushVoice(now = Date.now(), keepOpen = false) {
    for (const key of [...this.sessions.keys()]) {
      const [guildId, userId] = key.split(':');
      this.voiceCommit(guildId, userId, now, keepOpen);
    }
  }

  voiceMinutes(rec) {
    return Math.floor((rec.voiceMs || 0) / 60000);
  }

  // ----- ranking -----
  // One sorted snapshot per guild, reused by the rank card, the leaderboard
  // and /rank. Rebuilt when the record count changes or after 20 seconds, so a
  // member who just levelled sees their new position without a full re-sort on
  // every card render.
  rankSnapshot(guildId) {
    const data = this.app.store.getPath(`levels.${guildId}`) || {};
    const ids = Object.keys(data);
    if (!this._rankCache) this._rankCache = new Map();
    const hit = this._rankCache.get(guildId);
    const now = Date.now();
    if (hit && hit.size === ids.length && now - hit.at < 20000) return hit;
    const rows = ids
      .map((userId) => {
        const messages = Math.max(0, Number(data[userId]?.messages) || 0);
        return { userId, messages, level: this.math.levelFromMessages(messages) };
      })
      .filter((row) => row.messages > 0)
      .sort((a, b) => b.messages - a.messages || (a.userId < b.userId ? -1 : 1));
    const positions = new Map(rows.map((row, index) => [row.userId, index + 1]));
    const snapshot = { at: now, size: ids.length, rows, positions };
    this._rankCache.set(guildId, snapshot);
    return snapshot;
  }

  rankOf(guildId, userId) {
    return this.rankSnapshot(guildId).positions.get(String(userId)) || null;
  }

  trackedCount(guildId) {
    return this.rankSnapshot(guildId).rows.length;
  }

  topByMessages(guildId, limit = 10, offset = 0) {
    const rows = this.rankSnapshot(guildId).rows;
    return rows.slice(offset, offset + Math.max(0, limit));
  }

  // Read-only XP and milestone rewards summary (used by /coins rewards).
  rewardsSummary(guildId, userId) {
    const rec = this.user(guildId, userId);
    const prog = this.math.progress(Number(rec.messages) || 0);
    const guildObj = this.app.client?.guilds?.cache?.get?.(guildId);
    const nextLevel = prog.isMax ? this.math.maxLevel : prog.level + 1;
    const nextRewardCoins = prog.isMax ? 0 : this.math.rewardCoins(nextLevel);
    return {
      level: prog.level,
      isMax: prog.isMax,
      xp: Number(rec.xp) || 0,
      messages: Number(rec.messages) || 0,
      voiceMinutes: this.voiceMinutes(rec),
      nextLevel,
      nextRewardCoins,
      pct: prog.pct,
      rewardsClaimed: Array.isArray(rec.rewardsGiven) ? rec.rewardsGiven.length : 0,
      multiplier: this.xpMultiplier(guildObj, userId),
    };
  }
}

module.exports = { Levels, newRecord };
