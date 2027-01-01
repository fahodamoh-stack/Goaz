'use strict';

// The Goaz emoji set, uploaded as the bot's own application emojis.
//
// A bot can manage its application emojis with its own token
// (POST /applications/{id}/emojis, discord.js: client.application.emojis.create),
// so this needs no human in the Discord UI.
//
// What it does, in order:
//   1. reads assets/emojis/goaz (the PNGs, in names.txt order),
//   2. lists the application emojis the bot already has,
//   3. creates the ones whose name is missing, and skips the rest,
//   4. writes each id into config.json under the key the cards read
//      (config.emojis.<key>, see src/ui/fieldEmoji.js),
//   5. refreshes the running emoji source, so cards use the new art at once.
//
// Idempotent: a second run creates nothing, and a key that already holds the
// right id is not rewritten. Nothing is deleted, renamed or overwritten.

const fs = require('fs');
const path = require('path');
const { loadApplicationEmojis } = require('../utils/emoji');
const { setEmojiSource } = require('../ui/fieldEmoji');

const FOLDER = path.join('assets', 'emojis', 'goaz');
const MAX_BYTES = 256 * 1024; // Discord's limit for one emoji image
const NAME_OK = /^[a-z0-9_]{2,32}$/;

// name -> the config.emojis key that means the same thing. Every key on the
// right is one src/ui/fieldEmoji.js already reads, so the cards pick the emoji
// up without any code change. An emoji that is not listed lands under its own
// name, ready for whichever surface starts using it.
const KEYS = Object.freeze({
  member: 'member',
  level: 'marker',
  tier: 'statusIcon',
  xp: 'sparkleHearts',
  rank: 'rankTitle',
  coins: 'coins',
  messages: 'messages',
  voice: 'voice',
  streak: 'fireFlames',
  clock: 'tvTime',
  wallet: 'wallet',
  bag: 'shopRoles',
  shop: 'shop',
  gift: 'gift',
  daily: 'daily',
  transfer: 'tvTransfer',
  warn: 'caution',
  timeout: 'timeout',
  ban: 'ban',
  kick: 'kick',
  reason: 'comment',
  shield: 'moderator',
  ticket: 'ticketSupport',
  claim: 'tvClaim',
  log: 'log',
  settings: 'settings',
  music: 'music',
  check: 'check',
  cross: 'cross',
  arrow: 'arrow',
});

/** goaz_wallet -> wallet; an unlisted name keeps its own name as the key. */
function keyFor(name) {
  const bare = String(name).replace(/^goaz_/, '');
  return KEYS[bare] || bare;
}

/** The files to upload, in names.txt order when that list is there. */
function readSet(rootDir) {
  const dir = path.join(rootDir, FOLDER);
  if (!fs.existsSync(dir)) return { dir, files: [], problems: [`no folder at ${FOLDER}`] };
  const all = new Set(fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')));
  const problems = [];
  const order = [];
  const listFile = path.join(dir, 'names.txt');
  if (fs.existsSync(listFile)) {
    for (const line of fs.readFileSync(listFile, 'utf8').split(/\r?\n/)) {
      const name = line.trim();
      if (name) order.push(name);
    }
  }
  const names = order.length ? order : [...all].map((f) => f.replace(/\.png$/i, '')).sort();
  const files = [];
  for (const name of names) {
    const file = path.join(dir, `${name}.png`);
    if (!all.has(`${name}.png`)) {
      problems.push(`${name}: no ${name}.png`);
      continue;
    }
    const bytes = fs.statSync(file).size;
    if (!NAME_OK.test(name)) problems.push(`${name}: name must be 2-32 of a-z 0-9 _`);
    else if (bytes > MAX_BYTES) problems.push(`${name}: ${bytes} bytes is over Discord's 256 KB`);
    else files.push({ name, file, bytes });
  }
  return { dir, files, problems };
}

/**
 * What a run would do, decided without touching Discord or the config.
 * @param {{files: {name: string}[], existing: Map<string, string>, emojis: Record<string, string>}} input
 */
function plan({ files, existing, emojis }) {
  const create = [];
  const skip = [];
  for (const file of files) {
    const id = existing.get(file.name);
    if (id) skip.push({ name: file.name, id });
    else create.push(file);
  }
  // Existing ids first, so a run that creates nothing still repairs the config.
  const ids = new Map(skip.map((s) => [s.name, s.id]));
  const keys = [];
  for (const file of files) {
    const id = ids.get(file.name);
    const key = keyFor(file.name);
    if (id && emojis?.[key] !== id) keys.push({ name: file.name, key, id });
  }
  return { create, skip, keys };
}

/** config.json is rewritten in place, atomically, with the ids merged in. */
function writeConfig(rootDir, updates) {
  const file = path.join(rootDir, 'config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!config.emojis || typeof config.emojis !== 'object') config.emojis = {};
  let changed = 0;
  for (const { key, id } of updates) {
    if (config.emojis[key] !== id) {
      config.emojis[key] = id;
      changed += 1;
    }
  }
  if (!changed) return { changed: 0, config };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return { changed, config };
}

/**
 * Uploads the set and wires the ids into the config.
 * @param {{client: import('discord.js').Client, config: object, rootDir: string, apply?: boolean}} options
 */
async function run({ client, config, rootDir, apply = true }) {
  const set = readSet(rootDir);
  if (!set.files.length) return { ok: false, reason: set.problems[0] || 'the folder holds no PNGs', problems: set.problems };

  const manager = client?.application?.emojis;
  if (!manager) return { ok: false, reason: 'this client cannot manage application emojis', problems: set.problems };

  const fetched = await manager.fetch();
  // Discord keeps the case it was given, so names are compared lowercased.
  const existing = new Map();
  for (const emoji of fetched.values()) existing.set(String(emoji.name).toLowerCase(), String(emoji.id));

  const before = plan({ files: set.files, existing, emojis: config?.emojis || {} });
  const created = [];
  const failed = [];
  const ids = new Map(before.skip.map((s) => [s.name, s.id]));

  if (apply) {
    for (const file of before.create) {
      try {
        const emoji = await manager.create({ attachment: file.file, name: file.name });
        ids.set(file.name, String(emoji.id));
        created.push({ name: file.name, id: String(emoji.id) });
      } catch (err) {
        failed.push({ name: file.name, reason: err?.message || String(err) });
      }
    }
  }

  // A dry run reports the keys it would write, with the id it does not have yet.
  const keys = [];
  for (const file of set.files) {
    const id = ids.get(file.name);
    const key = keyFor(file.name);
    if (!apply) keys.push({ name: file.name, key, id: id || null });
    else if (id && config?.emojis?.[key] !== id) keys.push({ name: file.name, key, id });
  }

  let written = 0;
  if (apply && keys.length) {
    const result = writeConfig(rootDir, keys);
    written = result.changed;
    if (result.config.emojis) {
      config.emojis = result.config.emojis;
    }
  }

  if (apply && written && client) {
    await loadApplicationEmojis(client);
    setEmojiSource(client, config?.emojis || {});
  }

  return {
    ok: true,
    applied: apply,
    folder: set.dir,
    total: set.files.length,
    created,
    skipped: before.skip,
    keys,
    written,
    failed,
    problems: set.problems,
  };
}

module.exports = { run, plan, readSet, keyFor, writeConfig, KEYS, FOLDER, MAX_BYTES };
