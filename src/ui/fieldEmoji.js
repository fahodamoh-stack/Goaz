'use strict';

// One emoji per field, everywhere.
//
// The bot's own emoji set is its application emojis, so that set comes first:
// a field with a configured emoji key (config.emojis.<key>) shows the owner's
// custom emoji, confirmed against the application set before it is used. When
// the field has no configured emoji, or the id is not in the set, a guild emoji
// whose name matches the field is used next, then the field's Unicode emoji as
// the last resort. A single message never mixes sets for the same field.

const { applicationEmoji } = require('../utils/emoji');

const FIELDS = {
  balance: { unicode: '💰', names: ['balance', 'coins', 'coin', 'wallet', 'money'], configKey: 'coins' },
  streak: { unicode: '🔥', names: ['streak', 'daily', 'fire'], configKey: 'fireFlames' },
  shifts: { unicode: '🧰', names: ['shift', 'shifts', 'work', 'job'], configKey: 'tvTime' },
  items: { unicode: '🎒', names: ['items', 'inventory', 'bag'], configKey: 'shopRoles' },
  member: { unicode: '👤', names: ['member', 'user', 'person'], configKey: 'member' },
  reward: { unicode: '🎁', names: ['reward', 'gift', 'prize'], configKey: 'coins' },
  bonus: { unicode: '✨', names: ['bonus', 'sparkle', 'multiplier'], configKey: 'sparkleHearts' },
  recipient: { unicode: '📨', names: ['transfer', 'recipient', 'send'], configKey: 'tvTransfer' },
  job: { unicode: '🧑‍💼', names: ['job', 'work'], configKey: 'tvClaim' },
  wait: { unicode: '⏳', names: ['time', 'wait', 'cooldown'], configKey: 'tvTime' },
  channel: { unicode: '💬', names: ['channel', 'chat'], configKey: 'tvChat' },
  reason: { unicode: '📝', names: ['reason', 'comment', 'note'], configKey: 'comment' },
  voice: { unicode: '🔊', names: ['voice', 'sound'], configKey: 'voice' },
  ticket: { unicode: '🎫', names: ['ticket', 'tickets', 'support'], configKey: 'ticketSupport' },
  price: { unicode: '🪙', names: ['price', 'coin', 'coins', 'cost'], configKey: 'coins' },
  members: { unicode: '👥', names: ['members', 'member', 'users'], configKey: 'member' },
  boosts: { unicode: '🚀', names: ['boost', 'boosts', 'nitro'] },
  created: { unicode: '📅', names: ['created', 'date', 'calendar'] },
  owner: { unicode: '👑', names: ['owner', 'crown', 'king'] },
  rank: { unicode: '🏆', names: ['rank', 'top', 'trophy'], configKey: 'marker' },
  level: { unicode: '⭐', names: ['level', 'lvl', 'star'], configKey: 'marker' },
  team: { unicode: '🛡️', names: ['team', 'staff', 'support', 'shield'], configKey: 'moderator' },
  status: { unicode: '📌', names: ['status', 'pin'], configKey: 'statusIcon' },
  priority: { unicode: '⚡', names: ['priority', 'boost', 'fast'] },
  time: { unicode: '🕒', names: ['time', 'clock'], configKey: 'tvTime' },
  // The ticket card's rows: each one carries the bot's own emoji, found by the
  // application emoji's name (a name the set does not hold means no emoji).
  ticketNumber: { unicode: '🎫', names: ['ticket'], appName: 'logTicket' },
  opener: { unicode: '👤', names: ['member', 'user'], configKey: 'member' },
  ticketType: { unicode: '📋', names: ['support'], appName: '269160support' },
  claim: { unicode: '🛡️', names: ['moderator', 'staff'], configKey: 'moderator' },
  openedAt: { unicode: '📅', names: ['calendar'], appName: 'calendar' },
};

// Set once at startup (events/ready.js) so every card reads the same set.
let source = null; // { client, emojis }

function setEmojiSource(client, emojis) {
  source = client ? { client, emojis: emojis || {} } : null;
}

function guildEmoji(guild, names) {
  const cache = guild?.emojis?.cache;
  if (!cache || typeof cache.find !== 'function') return null;
  const wanted = names.map((n) => n.toLowerCase());
  return cache.find((emoji) => wanted.includes(String(emoji.name || '').toLowerCase())) || null;
}

function applicationEmojiFor(field) {
  if (!source) return null;
  const spec = FIELDS[field] || {};
  // A configured emoji key first, then the emoji's own name in the set.
  const ref = spec.configKey ? source.emojis?.[spec.configKey] : null;
  const emoji = ref ? applicationEmoji(source.client, ref) : null;
  const named = emoji || (spec.appName ? applicationEmoji(source.client, spec.appName) : null);
  if (!named) return null;
  return `<${named.animated ? 'a' : ''}:${named.name}:${named.id}>`;
}

// The emoji for a field: application emoji, then guild emoji, then Unicode.
function emojiFor(guild, field) {
  const spec = FIELDS[field];
  if (!spec) return '';
  const custom = applicationEmojiFor(field);
  if (custom) return custom;
  const found = guildEmoji(guild, spec.names);
  return found ? found.toString() : spec.unicode;
}

// "emoji label" for an embed field name.
function label(guild, field, text) {
  const emoji = emojiFor(guild, field);
  return emoji ? `${emoji} ${text}` : text;
}

module.exports = { emojiFor, label, setEmojiSource, FIELDS };
