'use strict';

const { warn } = require('../utils/errors');

// Simple anti-spam: if a user sends the same message content N times in a row
// in the same channel, delete the repeated messages.
const LIMIT = 5;
const WINDOW_MS = 60_000; // only count repeats within 60s

// key -> { content, count, messageIds: [], lastAt }
const state = new Map();

function key(message) {
  return `${message.guildId || 'dm'}:${message.channelId}:${message.author?.id || '0'}`;
}

function normalize(content) {
  return String(content || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

// The state Map grows with every distinct key; entries older than the window
// can never match again, so drop them occasionally.
function pruneState() {
  const now = Date.now();
  for (const [k, v] of state) {
    if (now - v.lastAt > WINDOW_MS) state.delete(k);
  }
}

async function handleRepeatedMessages(app, message) {
  try {
    if (!message?.guild || !message.author || message.author.bot) return false;
    const content = normalize(message.content);
    if (!content) return false; // ignore empty/attachment-only for this rule
    if (state.size > 500) pruneState();

    const k = key(message);
    const now = Date.now();
    const prev = state.get(k);

    if (!prev || prev.content !== content || now - prev.lastAt > WINDOW_MS) {
      state.set(k, { content, count: 1, messageIds: [message.id], lastAt: now });
      return false;
    }

    prev.count += 1;
    prev.lastAt = now;
    prev.messageIds.push(message.id);
    // keep only recent ids
    if (prev.messageIds.length > 10) prev.messageIds = prev.messageIds.slice(-10);
    state.set(k, prev);

    if (prev.count < LIMIT) return false;

    // Delete the repeated messages (the current one + previous tracked ones).
    const ids = [...prev.messageIds];
    // Reset so we don't keep deleting forever.
    state.set(k, { content, count: 0, messageIds: [], lastAt: now });

    // Delete messages individually (bulkDelete has age/limit constraints and needs perms).
    for (const id of ids) {
      try {
        if (id === message.id) {
          if (message.deletable) await message.delete().catch(() => {});
        } else {
          const msg =
            message.channel?.messages?.cache?.get(id) ||
            (await message.channel?.messages?.fetch?.(id).catch(() => null));
          if (msg?.deletable) await msg.delete().catch(() => {});
        }
      } catch {
        /* timeout is best-effort; the warning message still goes out */
      }
    }

    // Optional gentle notice (auto-deleted by quick reply style not used here; keep silent to avoid more spam).
    console.log(`[antiSpam] deleted ${ids.length} repeated messages from ${message.author.id} in ${message.channelId}`);
    return true;
  } catch (err) {
    warn('antiSpam', 'repeated message check failed', err);
    return false;
  }
}

module.exports = { handleRepeatedMessages };
