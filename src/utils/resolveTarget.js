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
    let best = null;
    let bestScore = 0;
    for (const member of guild.members.cache.values()) {
      const score = matchName(member, query);
      if (score > bestScore) {
        best = member;
        bestScore = score;
        if (score === 2) break;
      }
    }
    if (!best && typeof guild.members.fetch === 'function') {
      const found = await guild.members.fetch({ query: first, limit: 1 }).catch(() => null);
      best = found && typeof found.first === 'function' ? found.first() : null;
    }
    if (best) return { id: best.id, user: best.user, member: best, consumed: 1, source: 'name' };
  }
  return null;
}

module.exports = { resolveTarget, MENTION_RE, ID_RE };
