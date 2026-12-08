'use strict';

const { db } = require('../database/store');
const { cachedEmoji, resolveEmoji } = require('../utils/emojis');
const logger = require('../utils/logger');

const reacted = new Set();
const MAX_REACTED = 5000;

function entries() {
  return db.collection('autoEmoji');
}

function normalizeWord(word) {
  return String(word || '').trim().toLowerCase();
}

function isValidEmoji(client, input) {
  const value = String(input || '').trim();
  if (/^<a?:\w{2,32}:\d{15,25}>$/.test(value)) {
    const id = value.match(/(\d{15,25})>/)[1];
    return Boolean(cachedEmoji(client, id));
  }
  if (/^\d{15,25}$/.test(value)) return Boolean(cachedEmoji(client, value));
  return /\p{Extended_Pictographic}/u.test(value);
}

function add(word, emoji) {
  const key = normalizeWord(word);
  if (!key || !emoji) return false;
  const list = entries();
  let entry = list.find((e) => e.word === key);
  if (!entry) {
    entry = { word: key, emojis: [] };
    list.push(entry);
  }
  const value = String(emoji).trim();
  if (!entry.emojis.includes(value)) entry.emojis.push(value);
  db.scheduleSave();
  return true;
}

function remove(word, emoji) {
  const key = normalizeWord(word);
  const list = entries();
  const index = list.findIndex((e) => e.word === key);
  if (index === -1) return false;
  if (!emoji) {
    list.splice(index, 1);
  } else {
    const emojis = list[index].emojis.filter((e) => e !== String(emoji).trim());
    if (emojis.length) list[index].emojis = emojis;
    else list.splice(index, 1);
  }
  db.scheduleSave();
  return true;
}

function reset() {
  db.collection('autoEmoji').length = 0;
  db.scheduleSave();
}

function list() {
  return entries().map((e) => `${e.word} → ${e.emojis.join(' ')}`).join('\n') || 'No entries configured.';
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function reactToMessage(message) {
  if (!message.guild || message.author.bot || !entries().length) return 0;
  if (reacted.has(message.id)) return 0;
  const content = (message.content || '').toLowerCase();
  if (!content) return 0;

  let reactedCount = 0;
  for (const entry of entries()) {
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(entry.word)}(?![\\p{L}\\p{N}])`, 'iu');
    if (!regex.test(content)) continue;
    for (const stored of entry.emojis) {
      const emoji = /^\d{15,25}$/.test(stored)
        ? await resolveEmoji(message.client, stored)
        : stored;
      const already = message.reactions.cache.some(
        (r) => r.me && ((r.emoji.id && r.emoji.id === stored) || r.emoji.toString() === stored || r.emoji.toString() === emoji),
      );
      if (already) continue;
      try {
        await message.react(emoji);
        reactedCount += 1;
      } catch (err) {
        logger.debug(`Auto emoji react failed (${emoji}): ${err.message}`);
      }
    }
  }

  if (reactedCount > 0) {
    reacted.add(message.id);
    if (reacted.size > MAX_REACTED) {
      const oldest = reacted.values().next().value;
      reacted.delete(oldest);
    }
  }
  return reactedCount;
}

module.exports = { add, remove, reset, list, isValidEmoji, reactToMessage };
