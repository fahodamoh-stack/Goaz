'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');

// Daily activity counters stored per guild per day:
// dailyStats.<guildId>.<YYYY-MM-DD> = { joins, leaves, messages, active: { userId: count } }
function todayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function bump(app, guildId, field, userId) {
  const path = `dailyStats.${guildId}.${todayKey()}`;
  const rec = app.store.getPath(path) || { joins: 0, leaves: 0, messages: 0, active: {} };
  rec[field] = (Number(rec[field]) || 0) + 1;
  if (userId) {
    if (!rec.active || typeof rec.active !== 'object') rec.active = {};
    rec.active[userId] = (Number(rec.active[userId]) || 0) + 1;
  }
  app.store.setPath(path, rec);
  return rec;
}

function recordJoin(app, guildId) {
  return bump(app, guildId, 'joins');
}

function recordLeave(app, guildId) {
  return bump(app, guildId, 'leaves');
}

function recordMessage(app, guildId, userId) {
  return bump(app, guildId, 'messages', userId);
}

// Sends today's statistics embed to the stats channel (once per day per guild).
async function sendDailyStats(app, guild, dateStr = todayKey()) {
  const sentKey = `dailyStatsSent.${guild.id}.${dateStr}`;
  if (app.store.getPath(sentKey)) return false;
  const channelId = app.config.channels?.dailyStats || '1560996917754859633';
  const channel =
    app.client.channels.cache.get(channelId) || (await app.client.channels.fetch(channelId).catch(() => null));
  if (!channel || typeof channel.send !== 'function') return false;

  const rec = app.store.getPath(`dailyStats.${guild.id}.${dateStr}`) || {
    joins: 0,
    leaves: 0,
    messages: 0,
    active: {},
  };
  const active = rec.active && typeof rec.active === 'object' ? rec.active : {};
  const top = Object.entries(active)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 5);
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Today stats')
    .addFields(
      { name: 'Joined today', value: String(rec.joins || 0), inline: true },
      { name: 'Left today', value: String(rec.leaves || 0), inline: true },
      { name: 'Messages today', value: String(rec.messages || 0), inline: true },
      { name: 'Active members', value: String(Object.keys(active).length), inline: true },
      {
        name: 'Most active members',
        value: top.length ? top.map(([userId, count]) => `<@${userId}> — ${count}`).join('\n') : '—',
        inline: false,
      },
    )
    .setFooter({ text: `Glory • ${dateStr}` });
  try {
    const icon = guild.iconURL?.({ extension: 'png', size: 128, dynamic: false });
    if (icon) embed.setThumbnail(icon);
  } catch (_) {
    /* thumbnail is best-effort */
  }

  try {
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    warn('stats', 'could not send daily statistics', err);
    return false;
  }
  app.store.setPath(sentKey, Date.now());
  console.log(`[stats] daily statistics sent for ${dateStr}`);
  return true;
}

// A day's statistics go out at 23:59 local time, but that window is only two
// 30-second ticks wide: a restart (or a busy event loop) at 23:59 used to lose
// that day's message for good, because the next day's report only covers the
// new day. The check therefore also catches up on YESTERDAY's report during the
// first hours of the next day — and only when yesterday actually has a record,
// so an offline day never posts an all-zero card. The per-day sent marker keeps
// it to exactly one message per day.
const CATCH_UP_HOURS = 2;

// 'YYYY-MM-DD' for a day shifted by `days` (local calendar, like todayKey).
function dayKeyOffset(date, days) {
  const shifted = new Date(date.getTime());
  shifted.setDate(shifted.getDate() + days);
  return todayKey(shifted);
}

async function runDailyStatsCheck(app, now = new Date()) {
  const guild = app.client.guilds.cache.first();
  if (!guild) return false;
  const hours = now.getHours();
  if (hours === 23 && now.getMinutes() >= 59) return sendDailyStats(app, guild, todayKey(now));
  if (hours < CATCH_UP_HOURS) {
    const yesterday = dayKeyOffset(now, -1);
    if (!app.store.getPath(`dailyStats.${guild.id}.${yesterday}`)) return false;
    return sendDailyStats(app, guild, yesterday);
  }
  return false;
}

// Checks every 30s; at 23:59 local time the day's statistics go out once.
function startDailyStats(app) {
  const check = async () => {
    try {
      await runDailyStatsCheck(app, new Date());
    } catch (err) {
      warn('stats', 'daily stats check failed', err);
    }
  };
  const timer = setInterval(check, 30_000);
  if (typeof timer.unref === 'function') timer.unref();
  app.timers.push(timer);
  return timer;
}

module.exports = {
  recordJoin,
  recordLeave,
  recordMessage,
  sendDailyStats,
  startDailyStats,
  runDailyStatsCheck,
  dayKeyOffset,
  todayKey,
};
