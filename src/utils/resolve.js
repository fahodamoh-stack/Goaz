'use strict';

const logger = require('./logger');

const ID_RE = /^<@!?(\d{15,25})>$/;
const RAW_ID_RE = /^\d{15,25}$/;

async function fetchMember(guild, id) {
  if (!guild || !id) return null;
  try {
    return await guild.members.fetch(id);
  } catch {
    return null;
  }
}

async function fetchUser(client, id) {
  if (!client || !id) return null;
  const cached = client.users.cache.get(id);
  if (cached) return cached;
  try {
    return await client.users.fetch(id);
  } catch {
    return null;
  }
}

async function referencedAuthor(message) {
  if (!message.reference || !message.reference.messageId) return null;
  try {
    const messageId = message.reference.messageId;
    let replied = null;
    // The command may be sent inside a thread; try that channel first.
    if (message.channel && message.channel.messages && message.channel.messages.fetch) {
      replied = await message.channel.messages.fetch(messageId).catch(() => null);
    }
    if (!replied && message.reference.channelId && message.guild) {
      const channel = await message.guild.channels.fetch(message.reference.channelId).catch(() => null);
      if (channel && channel.messages && channel.messages.fetch) {
        replied = await channel.messages.fetch(messageId).catch(() => null);
      }
    }
    if (!replied || replied.author.bot) return null;
    return {
      user: replied.author,
      member: replied.member || (await fetchMember(message.guild, replied.author.id)),
    };
  } catch (err) {
    logger.debug(`Could not fetch reply target: ${err.message}`);
    return null;
  }
}

function searchMemberByName(guild, text) {
  if (!guild || !text) return null;
  const needle = text.replace(/^@/, '').toLowerCase();
  if (!needle) return null;
  const members = [...guild.members.cache.values()];
  return (
    members.find((m) => m.user.username.toLowerCase() === needle) ||
    members.find((m) => m.displayName.toLowerCase() === needle) ||
    members.find((m) => m.user.tag.toLowerCase() === needle) ||
    members.find((m) => m.user.username.toLowerCase().includes(needle)) ||
    null
  );
}

/**
 * Resolves a command target from: mention, raw ID, username, or a replied-to message.
 * Returns { user, member, target, remaining } where remaining is the unparsed arguments.
 */
async function resolveTarget(message, args) {
  const rest = [...args];

  const mention = rest[0] && ID_RE.exec(rest[0]);
  if (mention) {
    rest.shift();
    const id = mention[1];
    const member = await fetchMember(message.guild, id);
    const user = (member && member.user) || (await fetchUser(message.client, id));
    return { user, member, target: member || user, remaining: rest };
  }

  if (rest[0] && RAW_ID_RE.test(rest[0])) {
    const id = rest.shift();
    const member = await fetchMember(message.guild, id);
    const user = (member && member.user) || (await fetchUser(message.client, id));
    return { user, member, target: member || user, remaining: rest };
  }

  const replied = await referencedAuthor(message);
  if (replied) {
    return { user: replied.user, member: replied.member, target: replied.member || replied.user, remaining: rest };
  }

  const byName = searchMemberByName(message.guild, rest[0]);
  if (byName) {
    rest.shift();
    return { user: byName.user, member: byName, target: byName, remaining: rest };
  }

  return { user: null, member: null, target: null, remaining: rest };
}

function resolveRole(guild, input) {
  if (!guild || !input) return null;
  const mention = /^<@&(\d{15,25})>$/.exec(input);
  if (mention) return guild.roles.cache.get(mention[1]) || null;
  if (RAW_ID_RE.test(input)) return guild.roles.cache.get(input) || null;
  const needle = input.toLowerCase();
  return (
    guild.roles.cache.find((r) => r.name.toLowerCase() === needle) ||
    guild.roles.cache.find((r) => r.name.toLowerCase().includes(needle)) ||
    null
  );
}

const UNIT_MS = {
  s: 1000, sec: 1000, second: 1000, seconds: 1000, ث: 1000, ثانية: 1000, ثواني: 1000, ثانية: 1000,
  m: 60_000, min: 60_000, minute: 60_000, minutes: 60_000, د: 60_000, دقيقة: 60_000, دقائق: 60_000, دقيقه: 60_000,
  h: 3_600_000, hour: 3_600_000, hours: 3_600_000, س: 3_600_000, ساعة: 3_600_000, ساعات: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000, يوم: 86_400_000, ايام: 86_400_000, أيام: 86_400_000,
};

/** Parses a duration from the beginning of args, e.g. ["30", "دقيقة"] or ["45m"]. */
function parseDuration(args, defaultMs = 600_000) {
  const rest = [...args];
  if (!rest.length) return { ms: defaultMs, remaining: rest };

  const match = /^(\d{1,6})\s*([a-z\u0600-\u06ff]*)$/i.exec(rest[0]);
  if (!match) return { ms: defaultMs, remaining: rest };

  let unit = (match[2] || '').toLowerCase();
  if (!unit && rest[1]) {
    const next = rest[1].toLowerCase();
    if (UNIT_MS[next]) {
      unit = next;
      rest.shift();
    }
  }

  const multiplier = UNIT_MS[unit] || 60_000;
  const ms = Math.min(Math.max(Number(match[1]) * multiplier, 1000), 28 * 86_400_000);
  rest.shift();
  return { ms, remaining: rest };
}

function formatDuration(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minute(s)`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours} hour(s)`;
  return `${Math.round(ms / 86_400_000)} day(s)`;
}

module.exports = {
  fetchMember, fetchUser, resolveTarget, resolveRole, parseDuration, formatDuration, referencedAuthor,
};
