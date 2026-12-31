'use strict';

// Who is this? A log line has to name a person.
//
// Order: the member we were handed, then the guild member cache, then one
// fetch (a member who joined while the bot was offline is not cached), then the
// user cache, then one user fetch (the member left the guild), and only then
// the mention. There is deliberately no placeholder label: a made-up name hides
// the fact that the lookup failed.

function clean(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function nameOf(memberOrUser) {
  if (!memberOrUser || typeof memberOrUser !== 'object') return null;
  return (
    clean(memberOrUser.displayName) ||
    clean(memberOrUser.nickname) ||
    clean(memberOrUser.globalName) ||
    clean(memberOrUser.user?.globalName) ||
    clean(memberOrUser.user?.username) ||
    clean(memberOrUser.username) ||
    null
  );
}

/**
 * Resolve a display name for a member, a user, or a bare id.
 * @returns {Promise<string | null>} null only when nothing at all resolved.
 */
async function resolveMemberName(app, guild, subject) {
  const object = subject && typeof subject === 'object' ? subject : null;
  const id = typeof subject === 'string' ? subject : object?.id || object?.user?.id || null;

  const given = nameOf(object);
  if (given) return given;
  if (!id) return null;

  const cached = guild?.members?.cache?.get?.(id);
  const fromCache = nameOf(cached);
  if (fromCache) return fromCache;

  if (typeof guild?.members?.fetch === 'function') {
    const fetched = await guild.members.fetch(id).catch(() => null);
    const fromFetch = nameOf(fetched);
    if (fromFetch) return fromFetch;
  }

  const user = app?.client?.users?.cache?.get?.(id);
  const fromUserCache = nameOf(user);
  if (fromUserCache) return fromUserCache;

  if (typeof app?.client?.users?.fetch === 'function') {
    const fetchedUser = await app.client.users.fetch(id).catch(() => null);
    const fromUserFetch = nameOf(fetchedUser);
    if (fromUserFetch) return fromUserFetch;
  }

  return null;
}

/** "name (<@id>)", or just the mention when no name resolved. */
function nameWithMention(name, id) {
  if (name && id) return `${name} (<@${id}>)`;
  if (name) return name;
  return id ? `<@${id}>` : '—';
}

module.exports = { resolveMemberName, nameWithMention, nameOf };
