'use strict';

// Anti-spam for text messages. Three rules, all per member and across the
// whole server (not per channel), because per-channel counting was trivially
// bypassed by spreading the same message over several rooms:
//
// 1. repeated content: the same message, or a near copy of it (one character
//    changed, a different emoji, digits swapped), N times inside the window.
//    Near copies are matched on a similarity score, so editing a letter no
//    longer resets the counter.
// 2. burst: too many messages in a very short window, whatever they say.
// 3. mention spam: a message that pings a pile of members at once.
//
// Everything the rules catch is deleted, and the member's recent copies are
// deleted with it so the room is left clean.

const { warn } = require('../utils/errors');
const protection = require('./protectionSettings');

const DEFAULTS = {
  limit: 5,
  windowSeconds: 60,
  similarity: 0.85,
  burst: 10,
  burstWindowSeconds: 10,
  mentionLimit: 6,
  maxKeys: 5000,
  maxEvents: 24,
};

function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function ratio(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return fallback;
  return n;
}

// The skeleton is what a spammer would have to change to look different:
// case, diacritics, tatweel, punctuation, emoji and digits are all dropped.
function normalize(content) {
  return String(content || '')
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0670\u0640]/g, '') // Arabic diacritics + tatweel
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '') // zero-width / bidi marks
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}]/gu, ' ')
    .replace(/[\p{P}\p{S}\p{N}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(text) {
  const s = text.replace(/\s+/g, ' ');
  if (s.length < 2) return s ? [s] : [];
  const out = [];
  for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2));
  return out;
}

// Dice coefficient over character bigrams: 1 = identical, 0 = nothing shared.
// Cheap, order-sensitive enough for near copies, and independent of length.
function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const x = bigrams(a);
  const y = bigrams(b);
  if (!x.length || !y.length) return 0;
  const counts = new Map();
  for (const g of x) counts.set(g, (counts.get(g) || 0) + 1);
  let shared = 0;
  for (const g of y) {
    const n = counts.get(g) || 0;
    if (n > 0) {
      shared += 1;
      counts.set(g, n - 1);
    }
  }
  return (2 * shared) / (x.length + y.length);
}

// guildId:userId -> { events: [{id, channelId, skel, at}], noticedAt }
// The map hangs off the app container, not the module, so two bot instances in
// one process (or two test worlds) never share a member's counters.
const fallbackState = new Map();

function stateFor(app) {
  if (!app) return fallbackState;
  if (!(app.antiSpamState instanceof Map)) app.antiSpamState = new Map();
  return app.antiSpamState;
}

function options(app) {
  const b = protection.block(app, 'antiSpam');
  return {
    enabled: protection.isEnabled(app, 'antispam'),
    limit: positiveInt(b.limit, DEFAULTS.limit),
    windowMs: positiveInt(b.windowSeconds, DEFAULTS.windowSeconds) * 1000,
    similarity: ratio(b.similarity, DEFAULTS.similarity),
    burst: positiveInt(b.burst, DEFAULTS.burst),
    burstWindowMs: positiveInt(b.burstWindowSeconds, DEFAULTS.burstWindowSeconds) * 1000,
    mentionLimit: positiveInt(b.mentionLimit, DEFAULTS.mentionLimit),
    whitelist: protection.whitelistIds(app),
  };
}

function keyOf(message) {
  return `${message.guildId || message.guild?.id || 'dm'}:${message.author?.id || '0'}`;
}

function pruneState(state, now = Date.now(), windowMs = DEFAULTS.windowSeconds * 1000) {
  for (const [k, v] of state) {
    if (!v.events.length || now - v.events[v.events.length - 1].at > windowMs) state.delete(k);
  }
}

// A moderator posting similar notices is not spam; neither is the owner.
function isExempt(message, opts) {
  const member = message.member;
  if (!member) return false;
  const id = String(member.id);
  if (opts.whitelist.has(id)) return true;
  if (member.guild && String(member.guild.ownerId) === id) return true;
  try {
    if (member.permissions?.has?.('ManageMessages') || member.permissions?.has?.('Administrator')) return true;
  } catch (_) {
    /* permissions unavailable */
  }
  return false;
}

async function deleteMessage(message, id, channelId) {
  try {
    if (id === message.id) {
      if (message.deletable !== false) await message.delete();
      return true;
    }
    const channel =
      message.channel && message.channel.id === channelId
        ? message.channel
        : message.client?.channels?.cache?.get?.(channelId) || message.guild?.channels?.cache?.get?.(channelId) || null;
    if (!channel) return false;
    const target = channel.messages?.cache?.get?.(id) || (await channel.messages?.fetch?.(id).catch?.(() => null));
    if (target && target.deletable !== false) {
      await target.delete();
      return true;
    }
  } catch (_) {
    /* best effort: a message that is already gone is fine */
  }
  return false;
}

async function handleRepeatedMessages(app, message) {
  try {
    if (!message?.guild || !message.author || message.author.bot) return false;
    const opts = options(app);
    if (!opts.enabled) return false;
    if (isExempt(message, opts)) return false;

    const now = Date.now();
    const state = stateFor(app);
    if (state.size > opts.maxKeys) pruneState(state, now, Math.max(opts.windowMs, opts.burstWindowMs));
    const key = keyOf(message);
    const entry = state.get(key) || { events: [], noticedAt: 0 };
    const events = entry.events.filter((e) => now - e.at <= Math.max(opts.windowMs, opts.burstWindowMs));

    // 1. mention spam: piling mentions into one message.
    const mentioned = (message.mentions?.members?.size || 0) + (message.mentions?.roles?.size || 0);
    if (opts.mentionLimit && mentioned >= opts.mentionLimit) {
      await deleteMessage(message, message.id, message.channelId);
      state.set(key, { events: [], noticedAt: now });
      console.log(`[antiSpam] deleted mention spam from ${message.author.id} (${mentioned} mentions)`);
      return true;
    }

    // 2. burst: too many messages, whatever they contain.
    const burstWindow = events.filter((e) => now - e.at <= opts.burstWindowMs);
    if (opts.burst && burstWindow.length + 1 > opts.burst) {
      await deleteMessage(message, message.id, message.channelId);
      // Keep the oldest messages of the burst window so the member can speak
      // again after the window passes without the counter staying hot.
      const keep = burstWindow.slice(0, opts.burst);
      state.set(key, { events: keep, noticedAt: now });
      console.log(`[antiSpam] deleted burst message from ${message.author.id} (${burstWindow.length + 1} messages)`);
      return true;
    }

    // 3. repeated / near-repeated content, across every channel.
    const skel = normalize(message.content);
    if (!skel) {
      // Attachments and stickers carry no text to compare; still count them
      // for the burst rule above.
      events.push({ id: message.id, channelId: message.channelId, skel: '', at: now });
      state.set(key, { events: events.slice(-opts.maxEvents), noticedAt: entry.noticedAt });
      return false;
    }
    // Very short messages ("ok", "yes") repeat naturally in a busy server;
    // the burst rule still covers anyone hammering them.
    const similar =
      skel.length < 3
        ? []
        : events.filter(
            (e) => e.skel && (e.skel === skel || (e.skel.length >= 4 && similarity(e.skel, skel) >= opts.similarity)),
          );
    // Two messages taking turns (A, B, A, B, A) never repeat one copy enough
    // times on their own, so a window holding `limit` messages but only two
    // different texts counts as spam too.
    const distinct = new Set(events.map((e) => e.skel).filter(Boolean));
    distinct.add(skel);
    const alternating =
      events.length + 1 >= opts.limit &&
      distinct.size <= 2 &&
      skel.length >= 3 &&
      [...distinct].every((s) => s.length >= 3);
    if (similar.length + 1 >= opts.limit || alternating) {
      const victims = alternating
        ? [...events, { id: message.id, channelId: message.channelId, skel, at: now }]
        : [...similar, { id: message.id, channelId: message.channelId, skel, at: now }];
      for (const victim of victims) await deleteMessage(message, victim.id, victim.channelId);
      state.set(key, { events: [], noticedAt: now });
      console.log(
        `[antiSpam] deleted ${victims.length} repeated messages from ${message.author.id} (${victims.length} in ${Math.round(opts.windowMs / 1000)}s)`,
      );
      return true;
    }

    events.push({ id: message.id, channelId: message.channelId, skel, at: now });
    state.set(key, { events: events.slice(-opts.maxEvents), noticedAt: entry.noticedAt });
    return false;
  } catch (err) {
    warn('antiSpam', 'repeated message check failed', err);
    return false;
  }
}

module.exports = {
  handleRepeatedMessages,
  // The old name stays exported: messageCreate and any older call site keep working.
  handleSpam: handleRepeatedMessages,
  normalize,
  similarity,
  options,
  DEFAULTS,
  _state: stateFor,
  _reset: (app) => stateFor(app).clear(),
};
