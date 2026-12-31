'use strict';

// Anti-raid: a wave of joins flips the server into raid mode, and every join
// during it is kicked until the wave stops. One log line when it starts and
// one summary when it ends; individual kicks are not logged one by one.
//
// This is the only automated action that removes people, so it is deliberately
// narrow: it only fires on a burst (default 10 joins in 60s), it expires by
// itself (default 10 minutes), and the owner, the protected owner, bots and
// everyone on the protection whitelist are never touched.

const { warn } = require('../utils/errors');
const { sendLog, logEmbed } = require('../logs/logger');
const { isProtectedOwnerId } = require('../utils/permissions');
const protection = require('./protectionSettings');

const REASON = 'Glory anti-raid: join wave';
const DEFAULTS = { joins: 10, windowSeconds: 60, raidSeconds: 600 };

function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

class AntiRaid {
  constructor(app) {
    this.app = app;
    /** @type {Map<string, number[]>} guildId -> join timestamps inside the window */
    this.joins = new Map();
    /** @type {Map<string, {until:number, kicked:number, joins:number}>} */
    this.raids = new Map();
  }

  options() {
    const b = protection.block(this.app, 'antiRaid');
    return {
      enabled: protection.isEnabled(this.app, 'antiraid'),
      joins: positiveInt(b.joins, DEFAULTS.joins),
      windowMs: positiveInt(b.windowSeconds, DEFAULTS.windowSeconds) * 1000,
      raidMs: positiveInt(b.raidSeconds, DEFAULTS.raidSeconds) * 1000,
      kick: b.kickDuringRaid !== false,
      whitelist: protection.whitelistIds(this.app),
    };
  }

  isExempt(member, options) {
    if (!member || !member.id) return true;
    const id = String(member.id);
    if (isProtectedOwnerId(id)) return true;
    if (member.guild && String(member.guild.ownerId) === id) return true;
    if (member.user?.bot) return true;
    if (options.whitelist.has(id)) return true;
    return false;
  }

  inRaid(guildId, now = Date.now()) {
    const state = this.raids.get(String(guildId));
    if (!state) return null;
    if (state.until > now) return state;
    return null;
  }

  // Called from the member-join handler. Returns {raid, kicked} so the caller
  // can skip the welcome flow for someone who was just removed.
  async onMemberAdd(member, now = Date.now()) {
    try {
      const options = this.options();
      if (!options.enabled) return { raid: false, kicked: false };
      const guild = member?.guild;
      if (!guild) return { raid: false, kicked: false };
      const guildId = String(guild.id);

      const active = this.inRaid(guildId, now);
      if (!active && this.raids.has(guildId)) {
        // The wave is over: report it once, then forget it.
        const finished = this.raids.get(guildId);
        this.raids.delete(guildId);
        await this.reportEnd(guild, finished);
      }
      if (active) {
        if (this.isExempt(member, options)) return { raid: true, kicked: false };
        active.joins += 1;
        if (!options.kick) return { raid: true, kicked: false };
        try {
          await member.kick(`${REASON} (${active.joins} joins in raid mode)`);
          active.kicked += 1;
        } catch (err) {
          warn('antiRaid', `could not kick ${member.id}`, err);
        }
        return { raid: true, kicked: true };
      }

      if (this.isExempt(member, options)) return { raid: false, kicked: false };
      const list = (this.joins.get(guildId) || []).filter((t) => now - t <= options.windowMs);
      list.push(now);
      this.joins.set(guildId, list.slice(-100));
      if (list.length < options.joins) return { raid: false, kicked: false };

      const state = {
        until: now + options.raidMs,
        kicked: 0,
        joins: 0,
        startedAt: now,
        detectedAt: now,
        count: list.length,
      };
      this.raids.set(guildId, state);
      this.joins.delete(guildId);
      await this.reportStart(guild, state, options);
      if (!options.kick) return { raid: true, kicked: false };
      // The join that tipped the count over is part of the wave.
      try {
        await member.kick(`${REASON} (${list.length} joins in ${Math.round(options.windowMs / 1000)}s)`);
        state.kicked += 1;
      } catch (err) {
        warn('antiRaid', `could not kick ${member.id}`, err);
      }
      return { raid: true, kicked: true };
    } catch (err) {
      warn('antiRaid', 'join check failed', err);
      return { raid: false, kicked: false };
    }
  }

  async reportStart(guild, state, options) {
    const line = `[antiRaid] raid mode on in ${guild.id}: ${state.count} joins in ${Math.round(options.windowMs / 1000)}s, kicks for ${Math.round(options.raidMs / 60000)}m`;
    console.log(line);
    await sendLog(this.app, 'protectionLogs', {
      embeds: [
        logEmbed(
          'Anti-Raid: raid mode on',
          [
            { name: 'Joins', value: `${state.count} in ${Math.round(options.windowMs / 1000)}s`, inline: false },
            { name: 'Kicks', value: options.kick ? 'on' : 'off (log only)', inline: false },
            { name: 'Ends', value: `<t:${Math.floor(state.until / 1000)}:R>`, inline: false },
            { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
          ],
          0xfee75c,
          guild,
        ),
      ],
    }).catch((err) => warn('antiRaid', 'protection log failed', err));
  }

  async reportEnd(guild, state) {
    console.log(`[antiRaid] raid mode off in ${guild.id}: ${state.kicked} kicked`);
    await sendLog(this.app, 'protectionLogs', {
      embeds: [
        logEmbed(
          'Anti-Raid: raid mode off',
          [
            { name: 'Kicked', value: String(state.kicked), inline: true },
            { name: 'Duration', value: `${Math.round((Date.now() - state.startedAt) / 60000)}m`, inline: true },
            { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
          ],
          0x57f287,
          guild,
        ),
      ],
    }).catch((err) => warn('antiRaid', 'protection log failed', err));
  }

  // Owner escape hatch used by /protection set antiraid off.
  clear() {
    this.joins.clear();
    this.raids.clear();
  }
}

module.exports = { AntiRaid, REASON, DEFAULTS };
