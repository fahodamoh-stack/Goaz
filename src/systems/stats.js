'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveEmojiText } = require('../utils/emoji');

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
  const sparkle = await resolveEmojiText(app.client, app.config.emojis?.sparkleHearts, guild);

  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`${sparkle ? `${sparkle} ` : ''}📊 إحصائيات اليوم`)
    .addFields(
      { name: '📥 دخلوا النهارده', value: String(rec.joins || 0), inline: true },
      { name: '📤 طلعوا النهارده', value: String(rec.leaves || 0), inline: true },
      { name: '💬 رسايل النهارده', value: String(rec.messages || 0), inline: true },
      { name: '👥 أعضاء نشطين', value: String(Object.keys(active).length), inline: true },
      {
        name: '🏆 أنشط الأعضاء',
        value: top.length ? top.map(([userId, count]) => `✦ <@${userId}> — ${count}`).join('\n') : '—',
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

// Checks every 30s; at 23:59 local time the day's statistics go out once.
function startDailyStats(app) {
  const check = async () => {
    try {
      const now = new Date();
      if (now.getHours() !== 23 || now.getMinutes() < 59) return;
      const guild = app.client.guilds.cache.first();
      if (guild) await sendDailyStats(app, guild);
    } catch (err) {
      warn('stats', 'daily stats check failed', err);
    }
  };
  const timer = setInterval(check, 30_000);
  if (typeof timer.unref === 'function') timer.unref();
  app.timers.push(timer);
  return timer;
}

module.exports = { recordJoin, recordLeave, recordMessage, sendDailyStats, startDailyStats, todayKey };
