'use strict';

const { makeMath } = require('./levelMath');
const { isXpWorthy, dayKey, utcDayKey } = require('./xpRules');
const { ladderFrom, roleForLevel, rolesToDrop } = require('./levelLadder');
const { voiceAward, hasCompany } = require('./voiceXp');
const { warn } = require('../utils/errors');
const { canSelfAssignRole } = require('../utils/permissions');

// Record schema marker. v1 counted messages only; v2 stores XP on the single
// curve. Old records are migrated on read (see user()).
const RECORD_VERSION = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

function newRecord() {
  return {
    messages: 0,
    xp: 0,
    level: 0,
    lastTextXpAt: 0,
    voiceMs: 0,
    voiceCreditedMs: 0,
    lastVoiceXpAt: 0,
    rewardsGiven: [],
    xpDay: '',
    xpDayCount: 0,
    // Set only during the changeover to the Cairo boundary: the instant the
    // next daily allowance unlocks, so nobody gets two in one night and nobody
    // loses a day waiting for the next midnight.
    xpDayUnlockAt: 0,
    levelRoleIds: [],
    curve: RECORD_VERSION,
  };
}

function sessionKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

class Levels {
  constructor(app) {
    this.app = app;
    this.math = makeMath(app.settings.levelSystem);
    // `${guildId}:${userId}` -> { channelId, joinedAt, lastSync, creditedMs, awardedMs }
    this.sessions = new Map();
  }

  get ls() {
    return this.app.settings.levelSystem;
  }

  // ----- records -----------------------------------------------------------

  user(guildId, userId) {
    const path = `levels.${guildId}.${userId}`;
    let rec = this.app.store.getPath(path);
    if (!rec || typeof rec !== 'object') {
      rec = newRecord();
      this.app.store.setPath(path, rec);
      return rec;
    }
    const storedVersion = Number(rec.curve) || 0;
    const base = newRecord();
    for (const k of Object.keys(base)) if (rec[k] === undefined) rec[k] = base[k];
    // One-time migration: the stored level is grandfathered by moving the XP
    // baseline up to that level's requirement, so the curve change never takes
    // a level away from an existing member.
    if (storedVersion !== RECORD_VERSION) {
      const baseline = this.math.xpForLevel(Number(rec.level) || 0);
      if ((Number(rec.xp) || 0) < baseline) rec.xp = baseline;
      rec.curve = RECORD_VERSION;
      this.save(guildId, userId, rec);
    }
    return rec;
  }

  save(guildId, userId, rec) {
    this.app.store.setPath(`levels.${guildId}.${userId}`, rec);
  }

  progressFor(guildId, userId) {
    return this.math.progress(Number(this.user(guildId, userId).xp) || 0);
  }

  forbiddenRoleIds() {
    const ids = new Set([this.app.settings.role('status100DisplayOnly')]);
    for (const t of this.app.config.levelSystem.statusTiers || []) ids.add(t.roleId);
    return ids;
  }

  // ----- role safety -------------------------------------------------------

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

  ladder() {
    return ladderFrom(this.ls.levelRoles);
  }

  roleForLevel(level) {
    return roleForLevel(this.ladder(), level);
  }

  /**
   * Keep exactly the highest earned ladder role on the member.
   *
   * Safety rules:
   *  - a configured role that no longer exists in the guild is skipped, and the
   *    member keeps whatever they already hold (a broken config never demotes);
   *  - lower roles are only removed after the higher one is actually held, so a
   *    failed grant (hierarchy, permissions, protected role) never strips a
   *    member of the roles they already earned;
   *  - roles granted under an older config are remembered per record, so a
   *    role-ID edit still takes the old role back.
   */
  async syncLadderRoles(guild, member, level) {
    const ladder = this.ladder();
    const rec = this.user(guild.id, member.id);
    const previous = new Set((rec.levelRoleIds || []).filter(Boolean).map(String));
    const target = roleForLevel(ladder, level);
    const out = { target: null, granted: false, removed: [], blocked: null };

    if (!target) {
      // Below the first rung: keep the record honest about what is held.
      rec.levelRoleIds = [...previous].filter((id) => member.roles.cache.has(id));
      this.save(guild.id, member.id, rec);
      return out;
    }

    const role = guild?.roles?.cache?.get(String(target.roleId));
    if (!role) {
      out.blocked = 'missing-role';
      warn('levels', `level ${target.level} role ${target.roleId} is not in this guild; ladder sync skipped`);
      return out;
    }

    if (!member.roles.cache.has(target.roleId)) {
      const granted = await this.safeAdd(member, target.roleId, `Level ${level}`);
      out.granted = granted;
      if (!granted && !member.roles.cache.has(target.roleId)) {
        out.blocked = 'grant-failed';
        return out;
      }
    }
    out.target = target.roleId;

    for (const roleId of rolesToDrop(ladder, previous, target.roleId)) {
      if (await this.safeRemove(member, roleId, `Level ${level}`)) out.removed.push(roleId);
    }

    const held = [...new Set([...ladder.map((e) => e.roleId), ...previous])].filter((id) => member.roles.cache.has(id));
    rec.levelRoleIds = held;
    this.save(guild.id, member.id, rec);
    return out;
  }

  // ----- rewards -----------------------------------------------------------

  // Recalculates level from XP, grants one-time coin rewards, syncs the ladder
  // role and the permanent/MAX roles, and announces the level-up once.
  async applyLevelRewards(guild, member, { announce = true } = {}) {
    const ls = this.ls;
    const rec = this.user(guild.id, member.id);
    const prev = Number(rec.level) || 0;
    const level = this.math.levelFromXp(rec.xp);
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
      levels: Math.max(0, level - prev),
      xp: Number(rec.xp) || 0,
      coins: coinsTotal,
      rewards: { levelRole: null, bonus: false, max: false },
      changed: level !== prev,
      progress: this.math.progress(rec.xp),
    };
    if (level < 1) return result;

    const ladder = await this.syncLadderRoles(guild, member, level);
    result.rewards.levelRole = ladder.target;
    result.roleBlocked = ladder.blocked;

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

  // Level up a member who is not at hand (voice XP): best effort, no announcement
  // when the member object is not cached.
  maybeLevelUp(guildId, userId) {
    const guild = this.app.client?.guilds?.cache?.get?.(guildId);
    const member = guild?.members?.cache?.get?.(userId);
    const rec = this.user(guildId, userId);
    const level = this.math.levelFromXp(rec.xp);
    if (level === (Number(rec.level) || 0)) return null;
    if (!guild || !member) {
      rec.level = level;
      this.save(guildId, userId, rec);
      return null;
    }
    return this.applyLevelRewards(guild, member).catch((err) => {
      warn('levels', 'level-up after voice XP failed', err);
      return null;
    });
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

  // ----- text XP -----------------------------------------------------------

  // Text XP: +1 message and +textXpPerMessage XP, at most once per cooldown per
  // user. Hard mode (xpRules) keeps spam out: short / emoji-only / link-only /
  // command messages never count, and a daily cap bounds the grind.
  async handleText(message, now = Date.now()) {
    const ls = this.ls;
    if (!ls.enabled || !message.guild || !message.member || message.author?.bot || message.webhookId) return null;
    const rules = ls.xpRules || {};
    const content = message.content ?? '';
    if (!isXpWorthy(content, { prefix: this.app.settings.prefix, minChars: Number(rules.minChars) || 3 })) return null;
    const rec = this.user(message.guild.id, message.author.id);
    if (now - rec.lastTextXpAt < ls.textCooldownSeconds * 1000) return null;

    // Daily cap: reset the counter when the rollover day changes.
    //
    // The boundary used to sit at UTC midnight and now sits at midnight in the
    // rollover timezone. In the window between the two (22:00-00:00 UTC, or
    // 21:00-00:00 in summer) a record can still carry the old UTC key while the
    // player has already spent an allowance: handing out another one straight
    // away would give two in one night, and holding it until the next midnight
    // would cost a whole day. So that record keeps its count and unlocks 24h
    // after the spend it already made.
    const today = dayKey(now);
    if (rec.xpDay !== today) {
      const lastAt = Number(rec.lastTextXpAt) || 0;
      // A record still carrying the UTC key inside the window between the two
      // boundaries was written under the old rule. If its allowance was spent
      // less than a day ago, holding the count and unlocking 24h after that
      // spend is the only outcome that neither doubles the allowance nor costs
      // a day. Everything else resets normally, so nobody waits on a stale key.
      const legacy = rec.xpDay === utcDayKey(now);
      const spentRecently = lastAt > 0 && now - lastAt < DAY_MS;
      rec.xpDay = today;
      if (legacy && spentRecently) {
        rec.xpDayUnlockAt = lastAt + DAY_MS;
      } else {
        rec.xpDayCount = 0;
        rec.xpDayUnlockAt = 0;
      }
    } else if (rec.xpDayUnlockAt && now >= rec.xpDayUnlockAt) {
      rec.xpDayCount = 0;
      rec.xpDayUnlockAt = 0;
    }
    const cap = Number(rules.dailyMessageCap) || 0;
    if (cap > 0 && rec.xpDayCount >= cap) return null;
    rec.xpDayCount += 1;

    rec.lastTextXpAt = now;
    rec.messages += 1;
    rec.xp += ls.textXpPerMessage * this.xpMultiplier(message.guild, message.member);
    this.save(message.guild.id, message.author.id, rec);
    if (this.math.levelFromXp(rec.xp) !== rec.level) {
      return this.applyLevelRewards(message.guild, message.member);
    }
    return { level: rec.level, prev: rec.level, xp: rec.xp, coins: 0, changed: false };
  }

  // ----- admin XP paths ----------------------------------------------------

  // Adjust XP by a signed amount (negative takes XP away, never below zero).
  async adjustXp(guild, member, amount) {
    const rec = this.user(guild.id, member.id);
    const delta = Math.round(Number(amount) || 0);
    rec.xp = Math.max(0, (Number(rec.xp) || 0) + delta);
    rec.level = this.math.levelFromXp(rec.xp);
    this.save(guild.id, member.id, rec);
    return this.applyLevelRewards(guild, member);
  }

  // Put a member exactly on a level (XP = that level's requirement).
  async setLevel(guild, member, level) {
    const target = Math.max(0, Math.min(this.math.maxLevel, Math.floor(Number(level) || 0)));
    const rec = this.user(guild.id, member.id);
    rec.xp = this.math.xpForLevel(target);
    rec.level = target;
    this.save(guild.id, member.id, rec);
    const result = await this.applyLevelRewards(guild, member);
    if (target === 0) await this.clearMemberRoles(guild, member);
    return result;
  }

  // /level add: raise by N levels from the level the member is on now.
  async addLevels(guild, member, amount) {
    const rec = this.user(guild.id, member.id);
    const current = this.math.levelFromXp(rec.xp);
    return this.setLevel(guild, member, Math.min(this.math.maxLevel, current + Math.max(0, Number(amount) || 0)));
  }

  // Wipe one member's progress and take the level roles back.
  async resetMember(guild, member) {
    const before = this.user(guild.id, member.id);
    const level = Number(before.level) || 0;
    const removed = await this.clearMemberRoles(guild, member);
    if (typeof this.app.store.deletePath === 'function') {
      this.app.store.deletePath(`levels.${guild.id}.${member.id}`);
    } else {
      this.app.store.setPath(`levels.${guild.id}.${member.id}`, newRecord());
    }
    for (const key of [sessionKey(guild.id, member.id)]) this.sessions.delete(key);
    return { level, removed };
  }

  async clearMemberRoles(guild, member) {
    const roleIds = new Set([
      ...this.ladder().map((e) => e.roleId),
      ...((this.user(guild.id, member.id).levelRoleIds || []).map(String) || []),
    ]);
    for (const key of ['levelPermanent', 'max']) {
      const id = this.app.settings.role(key);
      if (id) roleIds.add(String(id));
    }
    const removed = [];
    for (const roleId of roleIds) {
      if (await this.safeRemove(member, roleId, 'Level progress reset')) removed.push(roleId);
    }
    const rec = this.user(guild.id, member.id);
    rec.levelRoleIds = [];
    this.save(guild.id, member.id, rec);
    return removed;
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
    const roleIds = new Set(this.ladder().map((e) => e.roleId));
    for (const key of ['levelPermanent', 'max']) {
      const id = this.app.settings.role(key);
      if (id) roleIds.add(String(id));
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

  // ----- restart / rejoin safety ------------------------------------------

  // Re-apply the ladder for everyone with a level. Runs on startup, so a
  // restart (or a manual role edit) cannot leave the ladder out of sync.
  async reconcileGuild(guild, { announce = false } = {}) {
    const records = this.app.store.getPath(`levels.${guild.id}`, {}) || {};
    const ids = Object.keys(records).filter((id) => Number(records[id]?.level) > 0);
    let checked = 0;
    let granted = 0;
    let removed = 0;
    let failed = 0;
    let skipped = 0;
    for (const id of ids) {
      const member = guild.members?.cache?.get?.(id) || (await guild.members?.fetch?.(id).catch(() => null));
      if (!member || member.user?.bot) {
        skipped += 1;
        continue;
      }
      checked += 1;
      const level = Number(records[id].level) || 0;
      const r = await this.syncLadderRoles(guild, member, level);
      if (r.granted) granted += 1;
      removed += r.removed.length;
      if (r.blocked === 'grant-failed') failed += 1;
      if (announce && r.granted) {
        warn('levels', `restored the level ${level} role for ${id}`);
      }
    }
    return { checked, granted, removed, failed, skipped };
  }

  // A member who leaves and rejoins gets the ladder role and the permanent/MAX
  // roles back from their stored level.
  async reconcileMember(member) {
    const guild = member.guild;
    const rec = this.user(guild.id, member.id);
    const level = Number(rec.level) || 0;
    if (level < 1) return { skipped: true, level };
    const r = await this.syncLadderRoles(guild, member, level);
    if (level >= this.ls.permanentRoleLevel) {
      await this.safeAdd(member, this.app.settings.role('levelPermanent'), `Level ${level} (rejoin)`);
    }
    if (level >= this.ls.maxRoleLevel) {
      await this.safeAdd(member, this.app.settings.role('max'), `Level ${level} (rejoin)`);
    }
    return { ...r, level };
  }

  // ----- leaderboard -------------------------------------------------------

  // XP leaderboard from the stored records, highest first.
  leaderboard(guildId, limit = 10) {
    const raw = this.app.store.getPath(`levels.${guildId}`, {}) || {};
    const max = Math.max(1, Math.min(100, Math.floor(Number(limit) || 10)));
    return Object.entries(raw)
      .map(([userId, rec]) => {
        const xp = Math.max(0, Math.floor(Number(rec?.xp) || 0));
        return { userId, xp, level: this.math.levelFromXp(xp), voiceMinutes: this.voiceMinutes(rec || {}) };
      })
      .filter((entry) => entry.xp > 0)
      .sort((a, b) => b.xp - a.xp || a.userId.localeCompare(b.userId))
      .slice(0, max);
  }

  // ----- voice -------------------------------------------------------------

  /** Non-bot members sharing this voice room, not counting the member itself. */
  companyIn(guildId, channelId, userId) {
    if (!channelId) return 0;
    const self = String(userId);
    const seen = new Set();
    for (const [key, session] of this.sessions) {
      const [g, u] = key.split(':');
      if (String(g) !== String(guildId) || u === self) continue;
      if (String(session.channelId || '') !== String(channelId)) continue;
      seen.add(u);
    }
    const guild = this.app.client?.guilds?.cache?.get?.(guildId);
    for (const member of guild?.members?.cache?.values?.() || []) {
      if (member.user?.bot || String(member.id) === self) continue;
      if (String(member.voice?.channelId || '') === String(channelId)) seen.add(String(member.id));
    }
    for (const state of guild?.voiceStates?.cache?.values?.() || []) {
      if (String(state.channelId || '') !== String(channelId)) continue;
      const id = String(state.id || state.userId || state.member?.id || '');
      if (id && id !== self) seen.add(id);
    }
    return seen.size;
  }

  voiceJoin(guildId, userId, now = Date.now(), channelId = null) {
    const key = sessionKey(guildId, userId);
    const existing = this.sessions.get(key);
    if (existing) {
      if (channelId) existing.channelId = channelId;
      return;
    }
    this.sessions.set(key, {
      channelId,
      joinedAt: now,
      lastSync: now,
      creditedMs: 0,
      awardedMs: 0,
    });
  }

  // Pays voice XP for whole credited minutes. Returns the minutes paid.
  awardVoiceXp(guildId, userId, session, now = Date.now()) {
    const ls = this.ls;
    if (!ls.voiceXpEnabled) return 0;
    const perMinute = Math.max(0, Number(ls.voiceXpPerMinute) || 0);
    if (!perMinute) return 0;
    const minSessionMs = Math.max(0, Number(ls.voiceMinSessionSeconds ?? 60)) * 1000;
    const cooldownMs = Math.max(0, Number(ls.voiceXpCooldownSeconds ?? 60)) * 1000;
    const rec = this.user(guildId, userId);
    if (cooldownMs && rec.lastVoiceXpAt && now - rec.lastVoiceXpAt < cooldownMs) return 0;
    const award = voiceAward(session.creditedMs, session.awardedMs, perMinute, minSessionMs);
    if (award.minutes <= 0) return 0;
    session.awardedMs = award.awardedMs;
    const guild = this.app.client?.guilds?.cache?.get?.(guildId);
    rec.xp = (Number(rec.xp) || 0) + award.xp * this.xpMultiplier(guild, userId);
    rec.voiceCreditedMs = (Number(rec.voiceCreditedMs) || 0) + award.minutes * 60000;
    rec.lastVoiceXpAt = now;
    this.save(guildId, userId, rec);
    this.maybeLevelUp(guildId, userId);
    return award.minutes;
  }

  // Adds the time since the last sync: always to voiceMs, and to credited time
  // only while the member is not alone.
  tickSession(key, now = Date.now()) {
    const session = this.sessions.get(key);
    if (!session) return 0;
    const [guildId, userId] = key.split(':');
    const delta = Math.max(0, now - session.lastSync);
    session.lastSync = now;
    if (delta > 0) {
      const rec = this.user(guildId, userId);
      rec.voiceMs = (Number(rec.voiceMs) || 0) + delta;
      if (hasCompany(this.companyIn(guildId, session.channelId, userId))) session.creditedMs += delta;
      this.save(guildId, userId, rec);
    }
    this.awardVoiceXp(guildId, userId, session, now);
    return delta;
  }

  voiceCommit(guildId, userId, now = Date.now(), keepOpen = false) {
    const key = sessionKey(guildId, userId);
    if (!this.sessions.has(key)) return 0;
    const delta = this.tickSession(key, now);
    if (!keepOpen) this.sessions.delete(key);
    return delta;
  }

  handleVoiceState(oldState, newState, now = Date.now()) {
    const member = newState.member || oldState.member;
    if (!member || member.user?.bot) return;
    const guild = newState.guild || oldState.guild;
    const guildId = guild.id;
    const from = oldState.channelId;
    const to = newState.channelId;
    if (!from && !to) return;
    // Settle everyone's time against the room as it was, so a member left alone
    // by this move does not keep earning for the window after it.
    this.flushVoice(now, true);
    if (!from && to) this.voiceJoin(guildId, member.id, now, to);
    else if (from && !to) this.voiceCommit(guildId, member.id, now);
    else if (from !== to) {
      this.voiceCommit(guildId, member.id, now);
      this.voiceJoin(guildId, member.id, now, to);
    }
  }

  seedVoice(client, now = Date.now()) {
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates?.cache?.values?.() || []) {
        const member = state.member || guild.members?.cache?.get?.(state.id || state.userId);
        if (state.channelId && member && !member.user?.bot) {
          this.voiceJoin(guild.id, member.id || state.id, now, state.channelId);
        }
      }
      for (const member of guild.members?.cache?.values?.() || []) {
        if (member.user?.bot || !member.voice?.channelId) continue;
        this.voiceJoin(guild.id, member.id, now, member.voice.channelId);
      }
    }
  }

  // Save every open session (shutdown / periodic) and keep tracking.
  flushVoice(now = Date.now(), keepOpen = false) {
    for (const key of [...this.sessions.keys()]) {
      const [guildId, userId] = key.split(':');
      if (keepOpen) this.tickSession(key, now);
      else this.voiceCommit(guildId, userId, now);
    }
  }

  voiceMinutes(rec) {
    return Math.floor((Number(rec?.voiceMs) || 0) / 60000);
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
    const prog = this.math.progress(Number(rec.xp) || 0);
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

module.exports = { Levels, newRecord, RECORD_VERSION };
