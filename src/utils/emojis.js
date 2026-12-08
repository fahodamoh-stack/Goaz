'use strict';

const logger = require('./logger');

// Application emojis are not part of client.emojis (that cache is guild emojis
// only). Fetch them once at startup so reactions and select menus can resolve
// their real names, not just their raw IDs.
async function loadApplicationEmojis(client) {
  if (!client || !client.application || !client.application.emojis) return 0;
  try {
    const emojis = await client.application.emojis.fetch();
    return emojis.size;
  } catch (err) {
    logger.debug(`Application emojis could not be fetched: ${err.message}`);
    return 0;
  }
}

function cachedEmoji(client, id) {
  if (!id || !client) return null;
  const application = client.application && client.application.emojis
    && client.application.emojis.cache
    ? client.application.emojis.cache.get(id)
    : null;
  if (application) return application;
  return client.emojis && client.emojis.cache ? client.emojis.cache.get(id) || null : null;
}

// Returns a discord.js-friendly identifier: `<:name:id>` / `<a:name:id>` when
// available, or the raw ID as a safe fallback for mocks/older setups.
async function resolveEmoji(client, id) {
  const cached = cachedEmoji(client, id);
  if (cached) return cached.toString();

  if (client && client.application && client.application.emojis && client.application.emojis.fetch) {
    try {
      const emoji = await client.application.emojis.fetch(id);
      if (emoji) return emoji.toString();
    } catch {
      // Try guild emojis next.
    }
  }
  if (client && client.emojis && client.emojis.fetch) {
    try {
      const emoji = await client.emojis.fetch(id);
      if (emoji) return emoji.toString();
    } catch {
      // Fall back to the raw ID below.
    }
  }
  return String(id);
}

function emojiName(identifier) {
  const match = /^<a?:([^:]+):\d+>$/.exec(String(identifier || ''));
  return match ? match[1] : '';
}

module.exports = { loadApplicationEmojis, cachedEmoji, resolveEmoji, emojiName };
