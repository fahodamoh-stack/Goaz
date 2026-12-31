'use strict';

const { warn } = require('./errors');

// id -> { name, animated }, plus the same set keyed by name so an emoji can be
// found by its name and its id confirmed before it is written into a component.
const cache = new Map();
const byName = new Map();
const warned = new Set();

function format(id, info) {
  return `<${info.animated ? 'a' : ''}:${info.name}:${id}>`;
}

function remember(emoji) {
  if (emoji && emoji.id && emoji.name) {
    cache.set(String(emoji.id), { name: emoji.name, animated: Boolean(emoji.animated) });
    byName.set(String(emoji.name).toLowerCase(), String(emoji.id));
  }
}

function setOf(client) {
  const set = client?.application?.emojis?.cache;
  return set && typeof set.get === 'function' ? set : null;
}

function byNameInSet(client, name) {
  const set = setOf(client);
  if (!set || typeof set.find !== 'function') return null;
  const wanted = String(name).toLowerCase();
  const found = set.find((emoji) => String(emoji.name || '').toLowerCase() === wanted);
  if (!found) return null;
  remember(found);
  return String(found.id);
}

// An emoji object for a component, or null when the application emoji set does
// not hold it. A component emoji is { name, id, animated }: an id that is not
// in the set renders as an empty box, so it is never written.
function confirmEmoji(client, id) {
  const key = String(id);
  const set = setOf(client);
  const live = set ? set.get(key) : null;
  if (live) remember(live);
  const info = cache.get(key);
  if (!info) return null;
  return { id: key, name: info.name, animated: Boolean(info.animated) };
}

// Accepts an id, a name, "<:name:id>", or { id, name }. The id is always taken
// from (or confirmed against) the application emoji set; anything unknown
// resolves to null so the caller can leave the emoji out.
function applicationEmoji(client, ref) {
  if (!ref) return null;
  const raw = typeof ref === 'object' ? ref.id || ref.name || '' : ref;
  const text = String(raw).trim();
  if (!text) return null;
  const custom = /^<(a?):([^:]+):(\d+)>$/.exec(text);
  if (custom) return confirmEmoji(client, custom[3]);
  if (isRawId(text)) return confirmEmoji(client, text);
  const id = byName.get(text.toLowerCase()) || byNameInSet(client, text);
  return id ? confirmEmoji(client, id) : null;
}

// The emoji's text form for a component, or '' when the set has no such emoji.
function applicationEmojiText(client, ref) {
  const emoji = applicationEmoji(client, ref);
  return emoji ? `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>` : '';
}

// Loads all Application Emojis once at startup and caches them.
async function loadApplicationEmojis(client) {
  try {
    const emojis = await client.application.emojis.fetch();
    for (const emoji of emojis.values()) remember(emoji);
    return cache.size;
  } catch (err) {
    warn('emoji', 'could not fetch application emojis', err);
    return 0;
  }
}

// cache <- application fetch <- guild fetch <- raw id (last resort, usable for API calls only).
async function resolveEmoji(client, id, guild) {
  const key = String(id);
  if (cache.has(key)) return format(key, cache.get(key));
  try {
    const appEmoji = client.application?.emojis?.cache?.get(key) || (await client.application?.emojis?.fetch?.(key));
    if (appEmoji) {
      remember(appEmoji);
      return format(key, cache.get(key));
    }
  } catch (_) {
    /* fall through */
  }
  try {
    const g = guild || client.guilds?.cache?.first?.();
    const guildEmoji = g?.emojis?.cache?.get(key) || (await g?.emojis?.fetch?.(key));
    if (guildEmoji) {
      remember(guildEmoji);
      return format(key, cache.get(key));
    }
  } catch (_) {
    /* fall through */
  }
  return key;
}

// Synchronous id -> "<:name:id>" for builders that cannot await. Returns null
// when the id was never seen (the caller then shows plain text instead of a
// broken <:id> token).
function formatById(id) {
  const key = String(id ?? '');
  const info = cache.get(key);
  if (!info) return null;
  return format(key, info);
}

function isRawId(value) {
  return /^\d{15,25}$/.test(String(value));
}

// Text-safe variant: never prints a raw numeric id to users. Unknown emoji -> '' and a warning.
async function resolveEmojiText(client, id, guild) {
  const resolved = await resolveEmoji(client, id, guild);
  if (isRawId(resolved)) {
    if (!warned.has(resolved)) {
      warned.add(resolved);
      console.warn(`[emoji] emoji ${resolved} is unknown (not an application or guild emoji); omitted from text`);
    }
    return '';
  }
  return resolved;
}

function parseEmojiInput(input) {
  const text = String(input || '').trim();
  const custom = text.match(/^<(a?):(\w+):(\d+)>$/);
  if (custom) return { type: 'custom', animated: custom[1] === 'a', name: custom[2], id: custom[3], value: text };
  if (isRawId(text)) return { type: 'id', id: text, value: text };
  if (text && !/^[\w\s]+$/.test(text) && text.length <= 16) return { type: 'unicode', value: text };
  return null;
}

function _clear() {
  cache.clear();
  byName.clear();
  warned.clear();
}

module.exports = {
  loadApplicationEmojis,
  applicationEmoji,
  applicationEmojiText,
  resolveEmoji,
  resolveEmojiText,
  formatById,
  parseEmojiInput,
  isRawId,
  remember,
  _clear,
  _cache: cache,
};
