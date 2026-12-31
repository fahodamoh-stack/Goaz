'use strict';

const MENTION_RE = /^<@!?(\d+)>$/;
const ID_RE = /^\d{15,20}$/;

async function build(app, guild, id, consumed, source) {
  const member = guild.members.cache.get(id) || (await guild.members.fetch(id).catch(() => null));
  const user = member?.user || (await app.client.users.fetch(id).catch(() => null));
  if (!user) return null;
  return { id, user, member: member || null, consumed, source };
}

function matchName(member, query) {
  const names = [member.user?.username, member.displayName, member.nickname, member.user?.globalName]
    .filter(Boolean)
    .map((n) => String(n).toLowerCase());
  return names.includes(query) ? 2 : names.some((n) => n.startsWith(query)) ? 1 : 0;
}

/**
 * Unified target resolution for admin commands.
 * Order: mention -> raw ID -> reply to the member's message -> name.
 * `consumed` = number of args used by the target (0 for reply).
 */
async function resolveTarget(app, message, args) {
  const guild = message.guild;
  const first = args[0];

  const mention = first && first.match(MENTION_RE);
  if (mention) {
    const r = await build(app, guild, mention[1], 1, 'mention');
    if (r) return r;
  }

  if (first && ID_RE.test(first) && !guild.roles.cache.has(first)) {
    const r = await build(app, guild, first, 1, 'id');
    if (r) return r;
  }

  if (message.reference?.messageId) {
    const ref = await message.fetchReference().catch(() => null);
    if (ref?.author) {
      const r = await build(app, guild, ref.author.id, 0, 'reply');
      if (r) return r;
    }
  }

  if (first && !MENTION_RE.test(first) && !first.startsWith('<')) {
    const query = first.toLowerCase();
    // Name matching must never guess between people. The old loop kept the
    // first prefix hit it happened to see in the member cache, so with two
    // members sharing a prefix (ahmed / ahmed2) a moderation command could hit
    // the wrong one. Now: an exact name wins, a prefix is used only when
    // exactly one member matches it, and anything ambiguous is refused so the
    // caller asks for a mention or an ID instead.
    const exact = [];
    const prefix = [];
    for (const member of guild.members.cache.values()) {
      const score = matchName(member, query);
      if (score === 2) exact.push(member);
      else if (score === 1) prefix.push(member);
    }
    const matches = exact.length ? exact : prefix;
    if (matches.length === 1)
      return { id: matches[0].id, user: matches[0].user, member: matches[0], consumed: 1, source: 'name' };
    if (matches.length > 1) return null;
    // Nothing cached matches: let Discord search, which also covers members the
    // cache has not seen yet.
    if (typeof guild.members.fetch === 'function') {
      const found = await guild.members.fetch({ query: first, limit: 1 }).catch(() => null);
      const best = found && typeof found.first === 'function' ? found.first() : null;
      if (best) return { id: best.id, user: best.user, member: best, consumed: 1, source: 'name' };
    }
  }
  return null;
}

module.exports = { resolveTarget, MENTION_RE, ID_RE };
