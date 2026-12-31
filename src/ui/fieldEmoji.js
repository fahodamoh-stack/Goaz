'use strict';

// One emoji per field, everywhere.
//
// Each field has one Unicode emoji as its stable default, and the resolver
// prefers a guild emoji from the owner's own server when one exists whose name
// matches that field. No ids are hardcoded and a single message never mixes
// sets: if the guild has the emoji, every field that uses it shows the guild's
// version, otherwise the Unicode one.

const FIELDS = {
  balance: { unicode: '💰', names: ['balance', 'coins', 'coin', 'wallet', 'money'] },
  streak: { unicode: '🔥', names: ['streak', 'daily', 'fire'] },
  shifts: { unicode: '🧰', names: ['shift', 'shifts', 'work', 'job'] },
  items: { unicode: '🎒', names: ['items', 'inventory', 'bag'] },
  ticket: { unicode: '🎫', names: ['ticket', 'tickets', 'support'] },
  price: { unicode: '🪙', names: ['price', 'coin', 'coins', 'cost'] },
  members: { unicode: '👥', names: ['members', 'member', 'users'] },
  boosts: { unicode: '🚀', names: ['boost', 'boosts', 'nitro'] },
  created: { unicode: '📅', names: ['created', 'date', 'calendar'] },
  owner: { unicode: '👑', names: ['owner', 'crown', 'king'] },
  rank: { unicode: '🏆', names: ['rank', 'top', 'trophy'] },
  level: { unicode: '⭐', names: ['level', 'lvl', 'star'] },
  team: { unicode: '🛡️', names: ['team', 'staff', 'support', 'shield'] },
  status: { unicode: '📌', names: ['status', 'pin'] },
  priority: { unicode: '⚡', names: ['priority', 'boost', 'fast'] },
  time: { unicode: '🕒', names: ['time', 'clock'] },
};

function guildEmoji(guild, names) {
  const cache = guild?.emojis?.cache;
  if (!cache || typeof cache.find !== 'function') return null;
  const wanted = names.map((n) => n.toLowerCase());
  return cache.find((emoji) => wanted.includes(String(emoji.name || '').toLowerCase())) || null;
}

// The emoji for a field, guild emoji first, Unicode fallback.
function emojiFor(guild, field) {
  const spec = FIELDS[field];
  if (!spec) return '';
  const found = guildEmoji(guild, spec.names);
  return found ? found.toString() : spec.unicode;
}

// "emoji label" for an embed field name.
function label(guild, field, text) {
  const emoji = emojiFor(guild, field);
  return emoji ? `${emoji} ${text}` : text;
}

module.exports = { emojiFor, label, FIELDS };
