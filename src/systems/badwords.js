'use strict';

const fs = require('fs');
const path = require('path');
const { EmbedBuilder } = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const mod = require('../moderation/moderation');
const { sendModerationDm, recordTimeout } = require('../moderation/dmEmbeds');

const { normalizeText, tokenize, compileEntry, matchContent } = require('./badwordsMatch');

const BADWORD_TIMEOUT_1M_MS = 60 * 1000;
const HANDLED_LIMIT = 1000;
const HANDLED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HANDLED_MAX_ENTRIES = 5000;
const CLAIM_LOCK_STALE_MS = 10 * 1000;

// Bad-word data lives in its own file inside the bot folder (badwords.json by
// default), not inside data/milan-db.json, so resets of the main database
// cannot wipe the word list.
function badwordsFile(app) {
  if (app && app.badwordsFile) return app.badwordsFile;
  const root = (app && app.rootDir) || path.join(__dirname, '..', '..');
  return path.join(root, 'badwords.json');
}

// Older bot versions rewrite badwords.json with only {seeded, words} and drop
// any extra fields, including `allow`. The mirrored sidecar keeps the allow
// list recoverable, and unknown fields in the main file are preserved.
function allowSidecarFile(app) {
  return `${badwordsFile(app)}.allow`;
}

let tmpSequence = 0;
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  tmpSequence += 1;
  const tmp = `${file}.${process.pid}.${tmpSequence}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* temp file already gone */
    }
    throw err;
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function fileStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

function sanitizeAllowed(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const clean = String(item).trim();
    const norm = tokenize(clean).join(' ');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(clean);
  }
  return out;
}

function readSidecarAllow(app) {
  const parsed = readJsonFile(allowSidecarFile(app));
  if (Array.isArray(parsed)) return sanitizeAllowed(parsed);
  return sanitizeAllowed(parsed?.allow);
}

function writeAllowSidecar(app, allow) {
  const file = allowSidecarFile(app);
  const next = sanitizeAllowed(allow);
  const prev = readJsonFile(file);
  const prevAllow = Array.isArray(prev) ? sanitizeAllowed(prev) : sanitizeAllowed(prev?.allow);
  if (JSON.stringify(prevAllow) === JSON.stringify(next) && fs.existsSync(file)) return;
  writeJsonAtomic(file, { allow: next });
}

function writeBadWordsFile(app, list, seeded = true, allowOverride) {
  const file = badwordsFile(app);
  const allow = sanitizeAllowed(allowOverride !== undefined ? allowOverride : listAllowed(app));
  const previous = readJsonFile(file);
  const doc = previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...previous } : {};
  doc.seeded = seeded !== false;
  doc.words = list;
  if (allow.length) doc.allow = allow;
  else delete doc.allow;
  writeJsonAtomic(file, doc);
  app._badwordsStamp = fileStamp(file);
  try {
    writeAllowSidecar(app, allow);
  } catch (err) {
    // The main file already carries `allow`; the sidecar is repaired on load.
    warn('badwords', 'could not write allow-list sidecar', err);
  }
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

// Persist words + allow list. Returns false (and leaves the previous in-memory
// state untouched) when the file cannot be written.
function saveBadWords(app, list, allowOverride) {
  const prevList = app._badwords;
  const prevAllow = app._badwordsAllow;
  try {
    writeBadWordsFile(app, list, true, allowOverride);
  } catch (err) {
    warn('badwords', 'could not save badwords file', err);
    app._badwords = prevList;
    app._badwordsAllow = prevAllow;
    return false;
  }
  app._badwords = list;
  if (allowOverride !== undefined) app._badwordsAllow = sanitizeAllowed(allowOverride);
  dropNormCache(list);
  return true;
}

// Resolve the allow list from the main file, falling back to the sidecar when
// an older version dropped `allow` from the main file. Also repairs a missing
// or stale sidecar so the next legacy rewrite is recoverable.
function loadAllowedState(app, parsedDoc) {
  if (app._badwordsAllow) return app._badwordsAllow;
  const docAllow =
    parsedDoc && typeof parsedDoc === 'object' && !Array.isArray(parsedDoc) && Array.isArray(parsedDoc.allow)
      ? sanitizeAllowed(parsedDoc.allow)
      : null;
  const allow = docAllow !== null ? docAllow : readSidecarAllow(app);
  app._badwordsAllow = allow;
  try {
    writeAllowSidecar(app, allow);
  } catch (err) {
    warn('badwords', 'could not repair allow-list sidecar', err);
  }
  return allow;
}

// Pick up edits made to badwords.json by another process before mutating.
function refreshBadWordsFromDisk(app) {
  const file = badwordsFile(app);
  const stamp = fileStamp(file);
  if (!stamp || stamp === app._badwordsStamp) return;
  const parsed = readJsonFile(file);
  if (!parsed) return;
  const list = seedWords(storedWords(parsed), false);
  app._badwords = list;
  app._badwordsStamp = stamp;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray(parsed.allow)) {
    app._badwordsAllow = sanitizeAllowed(parsed.allow);
  } else {
    app._badwordsAllow = readSidecarAllow(app);
  }
}

function loadBadWords(app) {
  if (app._badwords) return app._badwords;
  const file = badwordsFile(app);

  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      let seeded = Array.isArray(parsed) ? true : parsed?.seeded !== false;
      let list = seedWords(storedWords(parsed), false);
      loadAllowedState(app, Array.isArray(parsed) ? null : parsed);
      if (!seeded) {
        list = seedWords(list, true, app.config.defaultBadwords);
        seeded = true;
        writeBadWordsFile(app, list, true);
      }
      app._badwords = list;
      app._badwordsStamp = fileStamp(file);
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
  // Keep an existing allow list (sidecar or main file) through this write.
  if (!app._badwordsAllow) app._badwordsAllow = readSidecarAllow(app);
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
  app._badwordsStamp = fileStamp(file);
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
        command: 'timeout',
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
  refreshBadWordsFromDisk(app);
  const norm = normalizeText(clean);
  const list = listBadWords(app);
  if (list.some((w) => normalizeText(w) === norm)) return { added: false, duplicate: true };
  const next = [...list, clean];
  if (!saveBadWords(app, next)) return { added: false, failed: true };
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
  refreshBadWordsFromDisk(app);
  const list = [...listBadWords(app)];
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
  if (added.length && !saveBadWords(app, list)) {
    return { added: [], duplicates, failed: true };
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
  refreshBadWordsFromDisk(app);
  const list = listBadWords(app);
  const idx = list.findIndex((w) => normalizeText(w) === norm);
  if (idx === -1) return false;
  const next = [...list];
  next.splice(idx, 1);
  return saveBadWords(app, next);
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
      const entry = compileEntry(w);
      if (entry.parts.length && !byNorm.has(n)) {
        byNorm.set(n, w);
        entries.push(entry);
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

// The allow list sits next to the words in badwords.json (mirrored in
// badwords.json.allow). config.json badwordsAllowlist entries are always added.
function listAllowed(app) {
  if (!app._badwordsAllow) {
    const parsed = readJsonFile(badwordsFile(app));
    loadAllowedState(app, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null);
  }
  return app._badwordsAllow;
}

function changeAllowed(app, words, add) {
  refreshBadWordsFromDisk(app);
  const badWords = listBadWords(app);
  const list = [...listAllowed(app)];
  const changed = [];
  for (const raw of words || []) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const clean = String(raw).trim();
    const norm = tokenize(clean).join(' ');
    if (!norm) continue;
    const idx = list.findIndex((w) => tokenize(w).join(' ') === norm);
    if (add && idx === -1) list.push(clean);
    else if (!add && idx !== -1) list.splice(idx, 1);
    else continue;
    changed.push(clean);
  }
  if (changed.length && !saveBadWords(app, badWords, list)) return [];
  return changed;
}

// Returns the stored word/phrase that matched, or null. See badwordsMatch.js.
function findBadWord(app, content) {
  const list = listBadWords(app);
  if (!list.length || !content) return null;
  const configAllow = Array.isArray(app.config.badwordsAllowlist) ? app.config.badwordsAllowlist : [];
  const allow = [...listAllowed(app), ...configAllow].map((w) => tokenize(w)).filter((parts) => parts.length);
  const configContext = Array.isArray(app.config.badwordsContextWords) ? app.config.badwordsContextWords : [];
  const contextual = new Set(configContext.map((w) => tokenize(w).join(' ')).filter(Boolean));
  return matchContent(content, normEntries(list), { allow, contextual });
}

// Message ids already acted on, so a redelivered event or a later edit cannot
// create a second warning. Claims are persisted in a small JSON file next to
// the main database (atomic write + exclusive lock) so they survive restarts
// and are shared between concurrent processes; the in-memory Set is a bounded
// fast path and failure fallback.
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function handledFile(app) {
  if (app && app.badwordsHandledFile) return app.badwordsHandledFile;
  const store = app && app.store;
  if (store && store.filePath) return path.join(path.dirname(store.filePath), 'badword-handled.json');
  const root = (app && app.rootDir) || path.join(__dirname, '..', '..');
  return path.join(root, 'data', 'badword-handled.json');
}

async function acquireClaimLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, `${process.pid}:${Date.now()}`);
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > CLAIM_LOCK_STALE_MS) {
          try {
            fs.unlinkSync(lockPath);
          } catch {
            /* another process removed it first */
          }
          continue;
        }
      } catch (statErr) {
        if (statErr.code === 'ENOENT') continue;
      }
      await delay(5 + Math.floor(Math.random() * 10));
    }
  }
  return false;
}

function releaseClaimLock(lockPath) {
  try {
    fs.unlinkSync(lockPath);
  } catch {
    /* already released */
  }
}

function readHandledEntries(file) {
  const parsed = readJsonFile(file);
  const raw =
    parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
  const entries = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    const ts = Number(value);
    if (typeof key === 'string' && key && Number.isFinite(ts)) entries[key] = ts;
  }
  return entries;
}

function pruneHandledEntries(entries, now) {
  for (const [key, ts] of Object.entries(entries)) {
    if (now - ts > HANDLED_TTL_MS) delete entries[key];
  }
  const keys = Object.keys(entries);
  if (keys.length <= HANDLED_MAX_ENTRIES) return;
  keys.sort((a, b) => entries[a] - entries[b]);
  for (const key of keys.slice(0, keys.length - HANDLED_MAX_ENTRIES)) delete entries[key];
}

function rememberHandled(app, id) {
  if (!app._badwordHandled) app._badwordHandled = new Set();
  app._badwordHandled.add(id);
  while (app._badwordHandled.size > HANDLED_LIMIT) {
    app._badwordHandled.delete(app._badwordHandled.values().next().value);
  }
}

async function claimMessage(app, id) {
  if (!id) return true;
  const key = String(id);
  if (!app._badwordHandled) app._badwordHandled = new Set();
  if (app._badwordHandled.has(key)) return false;
  const file = handledFile(app);
  const lockPath = `${file}.lock`;
  let locked = false;
  try {
    locked = await acquireClaimLock(lockPath);
    if (locked) {
      const now = Date.now();
      const entries = readHandledEntries(file);
      const seen = Object.prototype.hasOwnProperty.call(entries, key) && now - entries[key] <= HANDLED_TTL_MS;
      if (seen) {
        pruneHandledEntries(entries, now);
        rememberHandled(app, key);
        return false;
      }
      entries[key] = now;
      pruneHandledEntries(entries, now);
      writeJsonAtomic(file, { version: 1, entries });
    } else {
      warn('badwords', 'claim lock timeout; falling back to in-memory dedupe for this message');
    }
  } catch (err) {
    // Never drop a bad message just because the dedupe file is unwritable.
    warn('badwords', 'could not persist badword claim; using in-memory dedupe', err);
  } finally {
    if (locked) releaseClaimLock(lockPath);
  }
  rememberHandled(app, key);
  return true;
}

// Release a claim when the delete failed, so a later retry can act on the
// message again. Removes both the persistent entry and the in-memory marker.
async function releaseClaim(app, id) {
  if (!id) return;
  const key = String(id);
  app._badwordHandled?.delete(key);
  const file = handledFile(app);
  const lockPath = `${file}.lock`;
  let locked = false;
  try {
    locked = await acquireClaimLock(lockPath);
    if (!locked) return;
    const entries = readHandledEntries(file);
    if (!Object.prototype.hasOwnProperty.call(entries, key)) return;
    delete entries[key];
    writeJsonAtomic(file, { version: 1, entries });
  } catch (err) {
    warn('badwords', 'could not release badword claim', err);
  } finally {
    if (locked) releaseClaimLock(lockPath);
  }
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
      .setTitle('Bad Word Deleted')
      .setFooter({ text: 'Glory' })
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
  const exemptRaw = Array.isArray(app.config.badwordsExemptChannels) ? app.config.badwordsExemptChannels : [];
  const exempt = exemptRaw.map(String);
  if (exempt.includes(String(message.channelId || message.channel?.id))) return false;
  // Per-user exemptions (config.json badwordsExemptUsers): the filter never
  // touches their messages — no delete, no warn, no log.
  const exemptUsersRaw = Array.isArray(app.config.badwordsExemptUsers) ? app.config.badwordsExemptUsers : [];
  const exemptUsers = exemptUsersRaw.map(String);
  if (exemptUsers.includes(String(message.author?.id))) return false;
  const hit = findBadWord(app, message.content);
  if (!hit) return false;
  if (!(await claimMessage(app, message.id))) return true; // already handled
  const repliedToId = await repliedAuthorId(message);
  try {
    await message.delete();
  } catch (err) {
    warn('badwords', `could not delete filtered message ${message.id}`, err);
    await releaseClaim(app, message.id); // no warning was issued, allow a retry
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
        reason: `${reason}\n${cautionPrefix}Warning: the next warn is a timeout.`,
        total,
      });
      warnNote = ` — ${cautionPrefix}Warning: the next warn is a timeout.`;
    } else if (total === 2) {
      await sendModerationDm(app, {
        guild: message.guild,
        user: message.author,
        kind: 'warn',
        reason: `${reason}\n${cautionPrefix}Second warning: you are getting a one minute timeout.`,
        total,
      });
      const esc = await escalateBadWordWarn(app, {
        guild: message.guild,
        member: message.member,
        total,
        channel: message.channel,
      });
      warnNote = esc.timedOut ? ' — (Warn #2) A one minute timeout was applied.' : ' — (Warn #2).';
    } else {
      await sendModerationDm(app, { guild: message.guild, user: message.author, kind: 'warn', reason, total });
      await escalateBadWordWarn(app, { guild: message.guild, member: message.member, total, channel: message.channel });
      warnNote = ` — (Warn #${total}) Recorded, with no automatic data reset and no roles taken.`;
    }
    await mod.logModeration(app, {
      guild: message.guild,
      moderator: app.client.user,
      target: { id: message.author.id },
      command: 'warn (badword)',
      reason,
      channel: message.channel,
      extra: `Total warnings: ${total}`,
    });
  }

  // The warning stays in chat (never auto-deleted) and is sent as an embed.
  const warning = new EmbedBuilder()
    .setColor(0xed4245)
    .setDescription(`${cautionPrefix}<@${message.author.id}> Do not use inappropriate language${warnNote}`.slice(0, 4096));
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
  claimMessage,
  releaseClaim,
  handledFile,
};
