'use strict';

const fs = require('fs');
const path = require('path');
const { EmbedBuilder } = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const mod = require('../moderation/moderation');
const { sendModerationDm, recordTimeout } = require('../moderation/dmEmbeds');

const { normalizeText, tokenize, matchContent } = require('./badwordsMatch');

const BADWORD_TIMEOUT_1M_MS = 60 * 1000;

// Bad-word data lives in its own file inside the bot folder (badwords.json by
// default), not inside data/milan-db.json, so resets of the main database
// cannot wipe the word list.
function badwordsFile(app) {
  if (app && app.badwordsFile) return app.badwordsFile;
  const root = (app && app.rootDir) || path.join(__dirname, '..', '..');
  return path.join(root, 'badwords.json');
}

function writeBadWordsFile(app, list, seeded = true) {
  const file = badwordsFile(app);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const doc = { seeded: seeded !== false, words: list };
  const allow = listAllowed(app);
  if (allow.length) doc.allow = allow;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function storedWords(parsed) {
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.words) ? parsed.words : [];
  return list.map((w) => String(w || '').trim()).filter(Boolean);
}

function seedWords(base, includeDefaults, defaults) {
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
  (base || []).forEach(push);
  if (includeDefaults) (defaults || []).forEach(push);
  return merged;
}

function saveBadWords(app, list) {
  app._badwords = list;
  try {
    writeBadWordsFile(app, list, true);
  } catch (err) {
    warn('badwords', 'could not save badwords file', err);
  }
  return list;
}

function loadBadWords(app) {
  if (app._badwords) return app._badwords;
  const file = badwordsFile(app);

  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      let seeded = Array.isArray(parsed) ? true : parsed?.seeded !== false;
      let list = seedWords(storedWords(parsed), false);
      if (!seeded) {
        list = seedWords(list, true, app.config.defaultBadwords);
        seeded = true;
        writeBadWordsFile(app, list, true);
      }
      app._badwords = list;
      return list;
    } catch (err) {
      const corrupt = `${file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(file, corrupt);
      } catch (_) {
        /* keep going, legacy/defaults still load */
      }
      warn('badwords', `unreadable badwords file moved to ${path.basename(corrupt)}`, err);
    }
  }

  // One-time migration from the old location inside data/milan-db.json.
  const legacyRaw = app.store?.getPath ? app.store.getPath('badwords', []) : [];
  const legacy = Array.isArray(legacyRaw) ? legacyRaw : [];
  const legacySeeded = Boolean(app.store?.getPath && app.store.getPath('meta.badwordsSeeded'));
  let list = seedWords(legacy, !legacySeeded, app.config.defaultBadwords);
  // One-time seed: explode any dot-joined blob already stored (a whole list pasted
  // as one entry) into individual words, then merge the configured defaults.
  try {
    writeBadWordsFile(app, list, true);
  } catch (err) {
    // Keep working from memory if the file cannot be written; the legacy keys
    // stay in the database so no words are lost.
    warn('badwords', 'could not write badwords file', err);
    app._badwords = list;
    return list;
  }
  if (legacy.length || legacySeeded) {
    try {
      const backup = app.store?.backupNow ? app.store.backupNow('pre-badwords-file-migration') : null;
      app.store?.deletePath?.('badwords');
      app.store?.deletePath?.('meta.badwordsSeeded');
      console.log(
        `[badwords] moved ${list.length} word(s) to ${file}${backup ? ` (backup: ${path.basename(backup)})` : ''}`,
      );
    } catch (err) {
      warn('badwords', 'could not clear old badwords keys from the database', err);
    }
  }
  app._badwords = list;
  return list;
}

function initBadWords(app) {
  return loadBadWords(app);
}

async function escalateBadWordWarn(app, { guild, member, total, channel }) {
  if (total === 2) {
    if (!member || typeof member.timeout !== 'function') return { action: 'warn2', timedOut: false };
    try {
      await member.timeout(BADWORD_TIMEOUT_1M_MS, `Automatic bad word warning #${total}`);
      recordTimeout(app, guild.id, member.id);
      await sendModerationDm(app, {
        guild,
        member,
        kind: 'timeout',
        reason: `Reached ${total} warnings (bad words)`,
        durationMs: BADWORD_TIMEOUT_1M_MS,
      });
      await mod.logModeration(app, {
        guild,
        moderator: app.client.user,
        target: { id: member.id },
        command: 'تايم',
        reason: `Automatic bad word warning #${total} (1 minute)`,
        channel,
      });
      return { action: 'warn2', timedOut: true };
    } catch (err) {
      warn('moderation', `automatic badword timeout failed for ${member.id}`, err);
      return { action: 'warn2', timedOut: false };
    }
  }
  if (total >= 3) {
    // No automatic wipe / no admin-role removal for bad words.
    await mod.logModeration(app, {
      guild,
      moderator: app.client.user,
      target: { id: member.id },
      command: 'warn',
      reason: `Automatic bad word warning #${total}: limit reached (no auto wipe / no role removal)`,
      channel,
    });
    return { action: 'warn3', wipe: { coinsReset: 0, rolesRemoved: 0, skipped: true } };
  }
  return { action: 'warn1' };
}

function listBadWords(app) {
  return loadBadWords(app);
}

function addBadWord(app, word) {
  const clean = String(word || '').trim();
  if (!clean) return { added: false };
  const norm = normalizeText(clean);
  const list = listBadWords(app);
  if (list.some((w) => normalizeText(w) === norm)) return { added: false, duplicate: true };
  list.push(clean);
  dropNormCache(list);
  saveBadWords(app, list);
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
    saveBadWords(app, list);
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
  saveBadWords(app, list);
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
      const parts = tokenize(w);
      if (parts.length && !byNorm.has(n)) {
        byNorm.set(n, w);
        entries.push({ norm: n, parts, word: w });
      }
    }
    Object.defineProperty(list, '__gloryNormEntries', {
      value: entries,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return list.__gloryNormEntries;
}

// The cached normalized entries are only valid for the current list contents.
function dropNormCache(list) {
  if (list && Object.prototype.hasOwnProperty.call(list, '__gloryNormEntries')) {
    delete list.__gloryNormEntries;
  }
}

// The allow list sits next to the words in badwords.json. config.json
// badwordsAllowlist entries are always added on top.
function listAllowed(app) {
  if (!app._badwordsAllow) {
    let stored = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(badwordsFile(app), 'utf8'));
      if (Array.isArray(parsed?.allow)) stored = parsed.allow.map(String);
    } catch (_) {
      /* no file yet, or loadBadWords handles the corrupt file */
    }
    app._badwordsAllow = stored;
  }
  return app._badwordsAllow;
}

function changeAllowed(app, words, add) {
  const badWords = listBadWords(app);
  const list = [...listAllowed(app)];
  const changed = [];
  for (const raw of words || []) {
    const clean = String(raw || '').trim();
    const norm = tokenize(clean).join(' ');
    if (!norm) continue;
    const idx = list.findIndex((w) => tokenize(w).join(' ') === norm);
    if (add && idx === -1) list.push(clean);
    else if (!add && idx !== -1) list.splice(idx, 1);
    else continue;
    changed.push(clean);
  }
  if (changed.length) {
    app._badwordsAllow = list;
    saveBadWords(app, badWords);
  }
  return changed;
}

// Returns the stored word/phrase that matched, or null. See badwordsMatch.js.
function findBadWord(app, content) {
  const list = listBadWords(app);
  if (!list.length || !content) return null;
  const allow = [...listAllowed(app), ...(app.config.badwordsAllowlist || [])]
    .map((w) => tokenize(w))
    .filter((parts) => parts.length);
  const contextual = new Set((app.config.badwordsContextWords || []).map((w) => tokenize(w).join(' ')));
  return matchContent(content, normEntries(list), { allow, contextual });
}

// Message ids already acted on, so a redelivered event or a later edit cannot
// create a second warning. Bounded; kept per app instance.
const HANDLED_LIMIT = 1000;

function claimMessage(app, id) {
  if (!id) return true;
  if (!app._badwordHandled) app._badwordHandled = new Set();
  if (app._badwordHandled.has(id)) return false;
  app._badwordHandled.add(id);
  if (app._badwordHandled.size > HANDLED_LIMIT) {
    app._badwordHandled.delete(app._badwordHandled.values().next().value);
  }
  return true;
}

// Edited messages go through the same filter as new ones.
async function handleBadWordEdit(app, oldMessage, newMessage) {
  if (!newMessage?.author || newMessage.author.bot || newMessage.webhookId || newMessage.system) return false;
  if (oldMessage?.content === newMessage.content) return false; // embed/pin updates
  // Uncached original and no edit timestamp: not a user edit.
  if (oldMessage?.partial && !newMessage.editedTimestamp) return false;
  return handleBadWordMessage(app, newMessage);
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
    const channelId =
      (app.settings && app.settings.channel && app.settings.channel('badwordLogs')) || app.config.channels?.badwordLogs;
    if (!channelId) return;
    const channel =
      app.client.channels.cache.get(channelId) || (await app.client.channels.fetch(channelId).catch(() => null));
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
  if (!claimMessage(app, message.id)) return true; // already handled
  const repliedToId = await repliedAuthorId(message);
  try {
    await message.delete();
  } catch (err) {
    warn('badwords', `could not delete filtered message ${message.id}`, err);
    app._badwordHandled?.delete(message.id); // no warning was issued, allow a retry
    return true;
  }
  const caution = await resolveEmojiText(app.client, app.config.emojis?.caution, message.guild);
  const cautionPrefix = caution ? `${caution} ` : '';

  let warnNote = '';
  if (app.settings.warnsEnabled !== false && message.member) {
    const reason = `Bad word: ${String(hit).slice(0, 100)}`;
    const { total } = mod.addWarning(app, message.guild.id, message.author.id, app.client.user?.id || 'system', reason);
    if (total === 1) {
      await sendModerationDm(app, {
        guild: message.guild,
        user: message.author,
        kind: 'warn',
        reason: `${reason}\n${cautionPrefix}تحذير: الوارن الجاي هتاخد تايم أوت.`,
        total,
      });
      warnNote = ` — ${cautionPrefix}تحذير: الوارن الجاي هتاخد تايم.`;
    } else if (total === 2) {
      await sendModerationDm(app, {
        guild: message.guild,
        user: message.author,
        kind: 'warn',
        reason: `${reason}\n${cautionPrefix}هذا التحذير الثاني: سيتم إعطاؤك تايم أوت دقيقة.`,
        total,
      });
      const esc = await escalateBadWordWarn(app, {
        guild: message.guild,
        member: message.member,
        total,
        channel: message.channel,
      });
      warnNote = esc.timedOut ? ' — (Warn #2) تم إعطاء تايم أوت دقيقة.' : ' — (Warn #2).';
    } else {
      await sendModerationDm(app, { guild: message.guild, user: message.author, kind: 'warn', reason, total });
      await escalateBadWordWarn(app, { guild: message.guild, member: message.member, total, channel: message.channel });
      warnNote = ` — (Warn #${total}) تم تسجيل التحذير، بدون تصفير بيانات أو سحب رولات تلقائياً.`;
    }
    await mod.logModeration(app, {
      guild: message.guild,
      moderator: app.client.user,
      target: { id: message.author.id },
      command: 'وارن (badword)',
      reason,
      channel: message.channel,
      extra: `Total warnings: ${total}`,
    });
  }

  // The warning stays in chat (never auto-deleted) and is sent as an embed.
  const warning = new EmbedBuilder()
    .setColor(0xed4245)
    .setDescription(`${cautionPrefix}<@${message.author.id}> لا تستخدم ألفاظ غير لائقة${warnNote}`.slice(0, 4096));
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
  initBadWords,
  badwordsFile,
  addBadWord,
  addBadWords,
  removeBadWord,
  removeBadWords,
  parseWordList,
  findBadWord,
  handleBadWordMessage,
  handleBadWordEdit,
  listAllowed,
  changeAllowed,
  normalizeText,
};
