'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick } = require('../utils/reply');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

// Normalization shared by stored words and message text so spelling variants
// (hamza forms, teh marbuta, tatweel, diacritics, case) still match.
function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/ـ/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function listBadWords(app) {
  let list = app.store.getPath('badwords', []);
  if (!Array.isArray(list)) list = [];
  // One-time seed: explode any dot-joined blob already stored (a whole list pasted
  // as one entry) into individual words, then merge the configured defaults.
  if (!app.store.getPath('meta.badwordsSeeded')) {
    const merged = [];
    const seen = new Set();
    const push = (raw) => {
      for (const piece of parseWordList(raw)) {
        const norm = normalizeText(piece);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        merged.push(piece);
      }
    };
    list.forEach(push);
    (app.config.defaultBadwords || []).forEach(push);
    app.store.setPath('badwords', merged);
    app.store.setPath('meta.badwordsSeeded', true);
    return merged;
  }
  return list;
}

function addBadWord(app, word) {
  const clean = String(word || '').trim();
  if (!clean) return { added: false };
  const norm = normalizeText(clean);
  const list = listBadWords(app);
  if (list.some((w) => normalizeText(w) === norm)) return { added: false, duplicate: true };
  list.push(clean);
  app.store.setPath('badwords', list);
  return { added: true, word: clean };
}

// "word1, word2،word3" or a dot-joined list "word1.word2.word3" -> individual words
// (commas, Arabic commas, semicolons, pipes, dots and newlines all separate entries).
function parseWordList(input) {
  return String(input || '')
    .split(/[,،;|\n.]+/)
    .map((s) => s.trim().replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
}

function addBadWords(app, words) {
  const list = listBadWords(app);
  const added = [];
  const duplicates = [];
  for (const raw of words || []) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const norm = normalizeText(clean);
    if (list.some((w) => normalizeText(w) === norm)) {
      duplicates.push(clean);
    } else {
      list.push(clean);
      added.push(clean);
    }
  }
  if (added.length) app.store.setPath('badwords', list);
  return { added, duplicates };
}

function removeBadWords(app, words) {
  let removed = 0;
  for (const word of words || []) {
    if (removeBadWord(app, word)) removed += 1;
  }
  return removed;
}

function removeBadWord(app, word) {
  const norm = normalizeText(String(word || '').trim());
  if (!norm) return false;
  const list = listBadWords(app);
  const idx = list.findIndex((w) => normalizeText(w) === norm);
  if (idx === -1) return false;
  list.splice(idx, 1);
  app.store.setPath('badwords', list);
  return true;
}

// Returns the stored word that matched, or null. Matching is by containment:
// a hit anywhere in the message counts — standalone, inside a sentence, or
// glued inside a bigger word (e.g. "يا ابن الtest" still hits "test").
function findBadWord(app, content) {
  const list = listBadWords(app);
  if (!list.length || !content) return null;
  const text = normalizeText(content);
  for (const word of list) {
    const norm = normalizeText(word);
    if (norm && text.includes(norm)) return word;
  }
  return null;
}

async function repliedAuthorId(message) {
  try {
    const refId = message.reference?.messageId;
    if (!refId || !message.channel?.messages?.fetch) return null;
    const replied = await message.channel.messages.fetch(refId).catch(() => null);
    return replied?.author?.id || null;
  } catch (_) {
    return null;
  }
}

// Sends the deletion log (bad word, deleted text, author, channel, reply target, time)
// to the configured badwordLogs channel.
async function logBadWord(app, message, hit, repliedToId) {
  try {
    const channelId = (app.settings && app.settings.channel && app.settings.channel('badwordLogs')) || app.config.channels?.badwordLogs;
    if (!channelId) return;
    const channel = app.client.channels.cache.get(channelId) || (await app.client.channels.fetch(channelId).catch(() => null));
    if (!channel || typeof channel.send !== 'function') return;
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle('🚫 Bad Word Deleted')
      .addFields(
        { name: 'Bad Word', value: String(hit).slice(0, 256), inline: true },
        { name: 'Member', value: `<@${message.author.id}> (${message.author.id})`, inline: true },
        { name: 'Channel', value: `<#${message.channelId || message.channel.id}>`, inline: true },
        { name: 'Replied To', value: repliedToId ? `<@${repliedToId}>` : '—', inline: true },
        { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true },
        { name: 'Deleted Message', value: String(message.content || '(no text)').slice(0, 1024), inline: false },
      );
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    warn('badwords', 'could not send bad word log', err);
  }
}

// Deletes the message and posts a short-lived warning. Applies to everyone —
// moderators and even the server owner included — except exempt channels.
// Returns true when the message was filtered.
async function handleBadWordMessage(app, message) {
  if (!message.guild || !message.content) return false;
  // Master switch: /off badwords pauses the whole filter (words stay stored).
  if (app.settings && app.settings.badwordsEnabled === false) return false;
  const exempt = (app.config.badwordsExemptChannels || []).map(String);
  if (exempt.includes(String(message.channelId || message.channel?.id))) return false;
  const hit = findBadWord(app, message.content);
  if (!hit) return false;
  const repliedToId = await repliedAuthorId(message);
  try {
    await message.delete();
  } catch (err) {
    warn('badwords', `could not delete filtered message ${message.id}`, err);
    return true;
  }
  const caution = await resolveEmojiText(app.client, app.config.emojis?.caution, message.guild);
  await quick(message, {
    content: `${caution || '⚠️'} <@${message.author.id}> لا تستخدم ألفاظ غير لائقة`,
    allowedMentions: { users: [message.author.id] },
  });
  await logBadWord(app, message, hit, repliedToId);
  return true;
}

module.exports = {
  listBadWords,
  addBadWord,
  addBadWords,
  removeBadWord,
  removeBadWords,
  parseWordList,
  findBadWord,
  handleBadWordMessage,
  normalizeText,
};
