'use strict';

// Automatic replies. An admin stores a word (or phrase) and the text the bot
// answers with; every normal message is checked against that list and the
// longest matching word wins. The list / added / removed cards live here so the
// prefix command and the slash command send exactly the same card.

const { warn } = require('../utils/errors');
const { buildEmbed } = require('../utils/embedStyle');

const STORE_KEY = 'autoresponders';
const MAX_ENTRIES = 100;
const MAX_TRIGGER = 80;
const MAX_REPLY = 1500;
const LIST_ROWS = 10;
const PREVIEW = 60;
const CARD_TITLE = 'Auto replies';

// Latin text inside an Arabic card keeps its own direction (the bidi isolate
// the other cards use), so a trigger like "discord" cannot flip the line.
const isolate = (text) => (/[A-Za-z]/.test(String(text ?? '')) ? `\u2066${text}\u2069` : String(text ?? ''));
const norm = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function list(app) {
  const rows = app.store.getPath(STORE_KEY, []);
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => row && norm(row.trigger) && String(row.reply ?? '').trim());
}

function save(app, rows) {
  app.store.setPath(STORE_KEY, rows);
}

function find(app, trigger) {
  const wanted = norm(trigger);
  if (!wanted) return null;
  return list(app).find((row) => norm(row.trigger) === wanted) || null;
}

// One entry per word: adding the same word twice is refused, never duplicated.
function add(app, { trigger, reply, by = null } = {}) {
  const word = String(trigger ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const answer = String(reply ?? '').trim();
  if (!word) return { ok: false, reason: 'Write the word the bot replies to.' };
  if (!answer) return { ok: false, reason: 'Write the reply.' };
  if (word.length > MAX_TRIGGER) return { ok: false, reason: `The word is too long, the limit is ${MAX_TRIGGER} characters.` };
  if (answer.length > MAX_REPLY) return { ok: false, reason: `The reply is too long, the limit is ${MAX_REPLY} characters.` };
  const rows = list(app);
  const existing = rows.find((row) => norm(row.trigger) === norm(word));
  if (existing) return { ok: false, reason: 'That word is already saved.', entry: existing };
  if (rows.length >= MAX_ENTRIES) return { ok: false, reason: `You hit the limit, the cap is ${MAX_ENTRIES} replies.` };
  const entry = { trigger: word, reply: answer, by: by ? String(by) : null, at: Date.now() };
  save(app, [...rows, entry]);
  return { ok: true, entry };
}

function remove(app, trigger) {
  const wanted = norm(trigger);
  if (!wanted) return { ok: false, reason: 'Write the word you want to remove.' };
  const rows = list(app);
  const entry = rows.find((row) => norm(row.trigger) === wanted) || null;
  if (!entry) return { ok: false, reason: 'No word with that name.' };
  save(
    app,
    rows.filter((row) => norm(row.trigger) !== wanted),
  );
  return { ok: true, entry };
}

// The reply that answers this text: the longest matching word wins, so a
// specific phrase beats a generic word.
function match(app, content) {
  const text = norm(content);
  if (!text) return null;
  let best = null;
  for (const row of list(app)) {
    const word = norm(row.trigger);
    if (!word || !text.includes(word)) continue;
    if (!best || word.length > norm(best.trigger).length) best = row;
  }
  return best;
}

// Runs on every guild message. Returns the entry that answered, or null.
async function handleMessage(app, message) {
  if (!message || message.author?.bot || message.webhookId || message.system) return null;
  const content = String(message.content || '');
  if (!content.trim()) return null;
  // A prefixed line is aimed at the bot as a command (typos included), so it
  // never gets an automatic reply.
  const prefix = app.settings?.prefix;
  if (prefix && content.trimStart().startsWith(prefix)) return null;
  const entry = match(app, content);
  if (!entry) return null;
  try {
    await message.channel.send({
      content: entry.reply,
      reply: { messageReference: message.id, failIfNotExists: false },
      allowedMentions: { parse: [] },
    });
    return entry;
  } catch (err) {
    warn('autoresponder', 'could not send the automatic reply', err);
    return null;
  }
}

function preview(text) {
  const first = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  const line = first || '—';
  return line.length > PREVIEW ? `${line.slice(0, PREVIEW - 1)}…` : line;
}

function countSection(count) {
  return { heading: 'Count', text: String(count) };
}

// One language per line: the Latin command sits alone on its line and the
// Arabic line under it says what to type there.
function usageCard(intro) {
  return buildEmbed('info', {
    title: CARD_TITLE,
    intro,
    sections: [
      { heading: 'Add', text: [`\u2066.autoresponder add\u2069`, 'The word first, then |, then the reply.'] },
      { heading: 'Remove', text: [`\u2066.autoresponder del\u2069`, 'The word you want to remove.'] },
      { heading: 'List', text: [`\u2066.autoresponder list\u2069`, 'Every saved reply.'] },
    ],
  });
}

function listCard(app) {
  const rows = list(app);
  if (!rows.length) return usageCard('No auto replies yet.');
  const shown = rows.slice(0, LIST_ROWS);
  const hidden = rows.length - shown.length;
  const sections = shown.map((row, index) => ({
    heading: `${index + 1}. ${isolate(row.trigger)}`,
    text: preview(row.reply),
  }));
  sections.push({
    heading: 'Count',
    text: hidden ? `${rows.length} · ${hidden} hidden` : String(rows.length),
  });
  return buildEmbed('info', {
    title: CARD_TITLE,
    intro: 'The bot replies as soon as the word shows up in a message. When more than one word matches, the longest one answers.',
    sections,
  });
}

function addedCard(app, entry) {
  return buildEmbed('info', {
    title: CARD_TITLE,
    sections: [
      { heading: 'Word', text: isolate(entry.trigger) },
      { heading: 'Reply', text: entry.reply },
      countSection(list(app).length),
    ],
  });
}

function removedCard(app, entry) {
  return buildEmbed('info', {
    title: CARD_TITLE,
    intro: 'That reply was removed.',
    sections: [
      { heading: 'Word', text: isolate(entry.trigger) },
      { heading: 'Reply', text: entry.reply },
      countSection(list(app).length),
    ],
  });
}

module.exports = {
  STORE_KEY,
  MAX_ENTRIES,
  MAX_TRIGGER,
  MAX_REPLY,
  list,
  find,
  add,
  remove,
  match,
  handleMessage,
  listCard,
  usageCard,
  addedCard,
  removedCard,
};
