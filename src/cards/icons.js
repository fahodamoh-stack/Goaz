'use strict';

// Icons for the cards come from the bot's own emoji set. No glyph is ever
// hardcoded in a drawing routine: a card asks for a role ("coins", "rank",
// "xp", "level", "messages", "voice") and this module resolves it through
// config.rankCard.icons -> config.emojis -> CDN image.
//
// Changing the emoji id in config.json changes every card at once. A missing
// or unreachable emoji resolves to null and the layout simply leaves the space
// out, so a card never renders a broken icon.

const { loadImage } = require('@napi-rs/canvas');
const { warn } = require('../utils/errors');

const DEFAULT_ICONS = {
  coins: 'coins',
  xp: 'sparkleHearts',
  rank: 'verified',
  level: 'statusIcon',
  messages: 'comment',
  voice: 'voice',
};

function iconMap(config) {
  return { ...DEFAULT_ICONS, ...(config?.rankCard?.icons || {}) };
}

function emojiId(config, role) {
  const key = iconMap(config)[role];
  if (!key) return null;
  const id = config?.emojis?.[key];
  return id && /^\d{15,25}$/.test(String(id)) ? String(id) : null;
}

function cacheFor(app) {
  if (!app._cardIconCache) app._cardIconCache = new Map();
  return app._cardIconCache;
}

async function loadIcon(app, role) {
  const id = emojiId(app.config, role);
  if (!id) return null;
  const cache = cacheFor(app);
  if (cache.has(id)) return cache.get(id);
  let timer = null;
  try {
    const buffer = await Promise.race([
      app.fetchBuffer(`https://cdn.discordapp.com/emojis/${id}.png?size=96`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('emoji fetch timeout')), 2500);
      }),
    ]);
    const image = await loadImage(buffer);
    cache.set(id, image);
    return image;
  } catch (err) {
    warn('cards', `emoji ${role} (${id}) unavailable`, err);
    cache.set(id, null);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Resolves every role a card needs in parallel. Never throws.
async function loadIcons(app, roles) {
  const wanted = [...new Set(roles)];
  const loaded = await Promise.all(wanted.map((role) => loadIcon(app, role).catch(() => null)));
  const out = {};
  wanted.forEach((role, i) => {
    out[role] = loaded[i];
  });
  return out;
}

// Report used by tests and scripts/diagnose.js: which roles are wired to which
// emoji id, and whether the id exists in config at all.
function auditIcons(config) {
  const map = iconMap(config);
  return Object.entries(map).map(([role, key]) => ({
    role,
    key,
    id: config?.emojis?.[key] || null,
    ok: Boolean(config?.emojis?.[key]),
  }));
}

module.exports = { DEFAULT_ICONS, iconMap, emojiId, loadIcon, loadIcons, auditIcons };
