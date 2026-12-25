'use strict';

const { EmbedBuilder } = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const mod = require('../moderation/moderation');
const { sendModerationDm, recordTimeout, guildIconUrl } = require('../moderation/dmEmbeds');

const BADWORD_TIMEOUT_1M_MS = 60 * 1000;

function managementRoleIds(app) {
  const ids = new Set();
  const roles = app.config.roles || {};
  for (const k of ['admin', 'support', 'escalation', 'levelManager', 'staffManagerRole', 'shopManagerRole', 'coinsManagerRole']) {
    if (roles[k]) ids.add(String(roles[k]));
  }
  const perms = app.config.permissions || {};
  for (const arr of [perms.roleManagerRoles]) {
    if (Array.isArray(arr)) for (const id of arr) if (id) ids.add(String(id));
  }
  for (const k of ['coinsManagerRole', 'staffManagerRole', 'shopManagerRole']) {
    if (perms[k]) ids.add(String(perms[k]));
  }
  for (const id of (app.settings.roleManagers || [])) if (id) ids.add(String(id));
  return [...ids].filter(Boolean);
}

async function wipeMemberPunishment(app, { guild, member, total }) {
  // Safety: bad-word auto punishment must NOT wipe data or remove admin/management roles.
  return { coinsReset: 0, rolesRemoved: 0, skipped: true };
}

async function escalateBadWordWarn(app, { guild, member, total, channel }) {
  if (total === 2) {
    if (!member || typeof member.timeout !== 'function') return { action: 'warn2', timedOut: false };
    try {
      await member.timeout(BADWORD_TIMEOUT_1M_MS, `Automatic bad word warning #${total}`);
      recordTimeout(app, guild.id, member.id);
      await sendModerationDm(app, { guild, member, kind: 'timeout', reason: `Reached ${total} warnings (bad words)`, durationMs: BADWORD_TIMEOUT_1M_MS });
      await mod.logModeration(app, { guild, moderator: app.client.user, target: { id: member.id }, command: 'تايم', reason: `Automatic bad word warning #${total} (1 minute)`, channel });
      return { action: 'warn2', timedOut: true };
    } catch (err) {
      warn('moderation', `automatic badword timeout failed for ${member.id}`, err);
      return { action: 'warn2', timedOut: false };
    }
  }
  if (total >= 3) {
    // No automatic wipe / no admin-role removal for bad words.
    await mod.logModeration(app, { guild, moderator: app.client.user, target: { id: member.id }, command: 'warn', reason: `Automatic bad word warning #${total}: limit reached (no auto wipe / no role removal)`, channel });
    return { action: 'warn3', wipe: { coinsReset: 0, rolesRemoved: 0, skipped: true } };
  }
  return { action: 'warn1' };
}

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
  dropNormCache(list);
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
  if (added.length) {
    dropNormCache(list);
    app.store.setPath('badwords', list);
  }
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
  dropNormCache(list);
  app.store.setPath('badwords', list);
  return true;
}

// Lazily normalize the stored list once per array (arrays are mutated in
// place by add/remove, so key the cache on the array object).
function normEntries(list) {
  if (!Array.isArray(list)) return [];
  if (!list.__gloryNormEntries) {
    const byNorm = new Map();
    const entries = [];
    for (const w of list) {
      const n = normalizeText(w);
      if (n && !byNorm.has(n)) {
        byNorm.set(n, w);
        entries.push({ norm: n, word: w });
      }
    }
    Object.defineProperty(list, '__gloryNormEntries', { value: entries, enumerable: false, configurable: true, writable: true });
  }
  return list.__gloryNormEntries;
}

// The cached normalized entries are only valid for the current list contents.
function dropNormCache(list) {
  if (list && Object.prototype.hasOwnProperty.call(list, '__gloryNormEntries')) {
    delete list.__gloryNormEntries;
  }
}

// Returns the stored word that matched, or null. Matching is by containment:
// a hit anywhere in the message counts — standalone, inside a sentence, or
// glued inside a bigger word (e.g. "يا ابن الtest" still hits "test").
function findBadWord(app, content) {
  const list = listBadWords(app);
  if (!list.length || !content) return null;
  const text = normalizeText(content);
  for (const entry of normEntries(list)) {
    if (text.includes(entry.norm)) return entry.word;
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
// When warns are enabled, bad words also count as warns (same escalation).
// Returns true when the message was filtered.
async function handleBadWordMessage(app, message) {
  if (!message.guild || !message.content) return false;
  // Master switch: /off badwords pauses the whole filter (words stay stored).
  if (app.settings && app.settings.badwordsEnabled === false) return false;
  const exempt = (app.config.badwordsExemptChannels || []).map(String);
  if (exempt.includes(String(message.channelId || message.channel?.id))) return false;
  // Per-user exemptions (config.json badwordsExemptUsers): the filter never
  // touches their messages — no delete, no warn, no log.
  const exemptUsers = (app.config.badwordsExemptUsers || []).map(String);
  if (exemptUsers.includes(String(message.author?.id))) return false;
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

  let warnNote = '';
  if (app.settings.warnsEnabled !== false && message.member) {
    const reason = `Bad word: ${String(hit).slice(0, 100)}`;
    const { total } = mod.addWarning(app, message.guild.id, message.author.id, app.client.user?.id || 'system', reason);
    if (total === 1) {
      await sendModerationDm(app, { guild: message.guild, user: message.author, kind: 'warn', reason: `${reason}\n⚠️ تحذير: الوارن الجاي هتاخد تايم أوت.`, total });
      warnNote = ' — ⚠️ تحذير: الوارن الجاي هتاخد تايم.';
    } else if (total === 2) {
      await sendModerationDm(app, { guild: message.guild, user: message.author, kind: 'warn', reason: `${reason}\n⚠️ هذا التحذير الثاني: سيتم إعطاؤك تايم أوت دقيقة.`, total });
      const esc = await escalateBadWordWarn(app, { guild: message.guild, member: message.member, total, channel: message.channel });
      warnNote = esc.timedOut ? ' — (Warn #2) تم إعطاء تايم أوت دقيقة.' : ' — (Warn #2).';
    } else {
      await sendModerationDm(app, { guild: message.guild, user: message.author, kind: 'warn', reason, total });
      const esc = await escalateBadWordWarn(app, { guild: message.guild, member: message.member, total, channel: message.channel });
      const rolesRemoved = esc.wipe?.rolesRemoved || 0;
      warnNote = ` — (Warn #${total}) تم تصفير الكوينز/اللفلات/البيانات وسحب رولات الإدارة (${rolesRemoved} رول).`;
    }
    await mod.logModeration(app, { guild: message.guild, moderator: app.client.user, target: { id: message.author.id }, command: 'وارن (badword)', reason, channel: message.channel, extra: `Total warnings: ${total}` });
  }

  // The warning stays in chat (never auto-deleted) and is sent as an embed.
  const warning = new EmbedBuilder()
    .setColor(0xed4245)
    .setDescription(`${caution || '⚠️'} <@${message.author.id}> لا تستخدم ألفاظ غير لائقة${warnNote}`.slice(0, 4096));
  try {
    await message.channel.send({ embeds: [warning], allowedMentions: { users: [message.author.id] } });
  } catch (err) {
    warn('badwords', 'could not send bad word warning', err);
  }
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
