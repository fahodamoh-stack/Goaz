'use strict';

// Card icons for the rebuilt surfaces. The bot's own emoji set is the only
// icon source: an id from config.emojis, fetched from the CDN once and cached.
// A missing emoji returns null and the layout drops the slot.
const { loadImage } = require('@napi-rs/canvas');

function cache(app) {
  if (!app._uiIconCache) app._uiIconCache = new Map();
  return app._uiIconCache;
}

async function emojiImage(app, key, size = 96) {
  const id = app.config.emojis?.[key];
  if (!id || !/^\d{15,25}$/.test(String(id))) return null;
  const c = cache(app);
  const k = `${id}:${size}`;
  if (c.has(k)) return c.get(k);
  let img;
  try {
    const buffer = await app.fetchBuffer(`https://cdn.discordapp.com/emojis/${id}.png?size=${size}`);
    img = await loadImage(buffer);
  } catch (_) {
    img = null;
  }
  c.set(k, img);
  return img;
}

async function emojiImages(app, keys, size = 96) {
  const out = {};
  for (const key of keys) out[key] = await emojiImage(app, key, size);
  return out;
}

module.exports = { emojiImage, emojiImages };
