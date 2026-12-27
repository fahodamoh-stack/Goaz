'use strict';

const { warn } = require('../utils/errors');

const MAX_REACTIONS = 5;

function list(app) {
  return app.store.getPath('autoEmoji', []) || [];
}

function save(app, entries) {
  app.store.setPath('autoEmoji', entries);
}

// entry: { word, type: 'emoji' | 'sticker', value }
function add(app, word, type, value) {
  const w = String(word).trim().toLowerCase();
  const entries = list(app);
  const existing = entries.find((e) => e.word === w && e.type === type && e.value === value);
  if (existing) return { added: false, entry: existing };
  const entry = { word: w, type, value };
  save(app, [...entries, entry]);
  return { added: true, entry };
}

function remove(app, word, value) {
  const w = String(word).trim().toLowerCase();
  const entries = list(app);
  const kept = entries.filter((e) => !(e.word === w && (!value || e.value === value)));
  save(app, kept);
  return entries.length - kept.length;
}

function reset(app) {
  const n = list(app).length;
  save(app, []);
  return n;
}

// Any message containing a configured word gets the matching emoji reaction / sticker.
async function handleMessage(app, message) {
  const entries = list(app);
  if (!entries.length || !message.content || message.author?.bot) return 0;
  const text = message.content.toLowerCase();
  const hits = entries.filter((e) => text.includes(e.word));
  let done = 0;
  let reacted = 0;
  let stickerSent = false;
  for (const e of hits) {
    try {
      if (e.type === 'emoji' && reacted < MAX_REACTIONS) {
        await message.react(e.value);
        reacted += 1;
        done += 1;
      } else if (e.type === 'sticker' && !stickerSent) {
        await message.channel.send({
          stickers: [e.value],
          reply: { messageReference: message.id, failIfNotExists: false },
          allowedMentions: { parse: [] },
        });
        stickerSent = true;
        done += 1;
      }
    } catch (err) {
      warn('autoEmoji', `could not apply "${e.word}"`, err);
    }
  }
  return done;
}

module.exports = { list, add, remove, reset, handleMessage };
