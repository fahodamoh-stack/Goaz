'use strict';

const { quick } = require('../utils/reply');
const { warn } = require('../utils/errors');

// Daily partner queue (room channels.dailyPartner): one opening post per day,
// the first server invite link posted that day becomes partner #1, every link
// gets a queue-position reply, and the queue itself is posted (and edited in
// place) in the same room. The same link never enters twice on the same day.
const LINK_RE = /(?:discord(?:app)?\.com\/invite|discord\.gg)\/([A-Za-z0-9-]+)/i;
const OPENING_TEXT =
  '🎉 A new day opens! The first server link today is the partner of the day 🤝 Send your server link and wait your turn in the queue.';

// The queue rolls over at midnight in the server's own timezone, not UTC: the
// owner is in Cairo, and a UTC rollover would reset the queue at 2 or 3 in the
// morning his time.
const ROLLOVER_TIMEZONE = 'Africa/Cairo';
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: ROLLOVER_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function dayKey(date = new Date()) {
  const at = date instanceof Date ? date : new Date(date);
  const text = DAY_FORMAT.format(at);
  // en-CA already prints YYYY-MM-DD; guard the shape in case a build falls back.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return at.toISOString().slice(0, 10);
}

function roomIdOf(app) {
  return (
    (app.settings && app.settings.channel && app.settings.channel('dailyPartner')) ||
    app.config.channels?.dailyPartner ||
    null
  );
}

function dayRecord(app, key) {
  return (
    app.store.getPath(`dailyPartner.${key}`) || {
      entries: [],
      openingMessageId: null,
      queueMessageId: null,
      openedAt: null,
    }
  );
}

function saveDay(app, key, rec) {
  app.store.setPath(`dailyPartner.${key}`, rec);
}

async function resolveChannel(app) {
  const id = roomIdOf(app);
  if (!id) return null;
  return app.client.channels.cache.get(id) || (await app.client.channels.fetch(id).catch(() => null));
}

function queueText(rec) {
  const lines = ['📋 **Today partner queue**', ''];
  rec.entries.forEach((entry, i) => lines.push(`**${i + 1}.** <@${entry.userId}> — ${entry.link}`));
  return lines.join('\n');
}

// Posts the daily opening exactly once (startup + first activity of the day).
async function ensureOpen(app, guild, channel = null) {
  try {
    const ch = channel || (await resolveChannel(app));
    if (!ch || typeof ch.send !== 'function') return false;
    const key = dayKey();
    const rec = dayRecord(app, key);
    if (rec.openingMessageId) return true;
    const sent = await ch.send({ content: OPENING_TEXT, allowedMentions: { parse: [] } });
    rec.openingMessageId = sent.id;
    rec.openedAt = Date.now();
    saveDay(app, key, rec);
    return true;
  } catch (err) {
    warn('dailyPartner', 'daily opening post failed', err);
    return false;
  }
}

async function refreshQueue(app, channel, key, rec) {
  const text = queueText(rec);
  if (rec.queueMessageId && channel.messages && typeof channel.messages.fetch === 'function') {
    try {
      const msg = await channel.messages.fetch(rec.queueMessageId);
      await msg.edit({ content: text, allowedMentions: { parse: [] } });
      return;
    } catch (_) {
      /* queue message gone — repost below */
    }
  }
  const sent = await channel.send({ content: text, allowedMentions: { parse: [] } });
  rec.queueMessageId = sent.id;
  saveDay(app, key, rec);
}

async function handleMessage(app, message) {
  try {
    if (!message.guild || !message.author || message.author.bot) return false;
    const roomId = roomIdOf(app);
    if (!roomId) return false;
    if (String(message.channelId || message.channel?.id) !== String(roomId)) return false;

    await ensureOpen(app, message.guild, message.channel);

    const match = LINK_RE.exec(message.content || '');
    if (!match) return false;
    const code = match[1].toLowerCase();
    const key = dayKey();
    const rec = dayRecord(app, key);

    const existingIdx = rec.entries.findIndex((e) => e.code === code);
    if (existingIdx >= 0) {
      await quick(message, `That link is already in today queue (number ${existingIdx + 1}).`);
      return true;
    }

    rec.entries.push({
      userId: message.author.id,
      code,
      link: `https://discord.gg/${match[1]}`,
      at: Date.now(),
    });
    saveDay(app, key, rec);
    await refreshQueue(app, message.channel, key, rec);
    await quick(message, `Done ✅ you are number **${rec.entries.length}** in today partner queue.`);
    return true;
  } catch (err) {
    warn('dailyPartner', 'daily partner message handling failed', err);
    return false;
  }
}

module.exports = { handleMessage, ensureOpen, dayKey, ROLLOVER_TIMEZONE, OPENING_TEXT, LINK_RE };
