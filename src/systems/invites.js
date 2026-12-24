'use strict';

const { warn } = require('../utils/errors');

// Invite tracking: discord.js exposes the inviter on Invite (not on the
// member), so a join is credited by comparing each invite's `uses` against the
// snapshot taken at startup / after the previous join. Counts live in
// data.invites.<userId> and are shown by the .i command.

const caches = new Map(); // guildId -> Map<code, { uses, inviterId }>

function cacheOf(guildId) {
  if (!caches.has(guildId)) caches.set(guildId, new Map());
  return caches.get(guildId);
}

async function fetchInvites(guild) {
  if (!guild || !guild.invites || typeof guild.invites.fetch !== 'function') return null;
  try {
    return await guild.invites.fetch();
  } catch (err) {
    warn('invites', 'could not fetch guild invites', err);
    return null;
  }
}

// Snapshot every invite's current use count (called once on ready).
async function prime(guild) {
  const list = await fetchInvites(guild);
  if (!list) return false;
  const cache = cacheOf(guild.id);
  cache.clear();
  for (const inv of list.values()) {
    cache.set(String(inv.code), { uses: Number(inv.uses) || 0, inviterId: inv.inviter?.id || null });
  }
  return true;
}

// Remembers an invite right away so a join through a freshly created invite
// (not present in the startup snapshot) is still credited to its creator.
function rememberInvite(invite) {
  if (!invite?.guild || !invite.code) return;
  cacheOf(invite.guild.id).set(String(invite.code), {
    uses: Number(invite.uses) || 0,
    inviterId: invite.inviter?.id || null,
  });
}

function forgetInvite(invite) {
  if (!invite?.guild || !invite.code) return;
  cacheOf(invite.guild.id).delete(String(invite.code));
}

// Called right after a member joins: finds the invite whose uses went up,
// credits its inviter in the store and refreshes the snapshot. Returns the
// inviter id and the invite code used, when they can be determined.
async function recordJoinDetails(app, member) {
  const guild = member.guild;
  const list = await fetchInvites(guild);
  if (!list) return { inviterId: null, inviteCode: null };
  const cache = cacheOf(guild.id);
  let inviterId = null;
  let inviteCode = null;
  for (const inv of list.values()) {
    const code = String(inv.code);
    const prev = cache.get(code);
    const uses = Number(inv.uses) || 0;
    const inviter = inv.inviter?.id || prev?.inviterId || null;
    if (prev && uses > prev.uses && inviter && !inviterId) {
      inviterId = inviter;
      inviteCode = code;
    }
    cache.set(code, { uses, inviterId });
  }
  if (inviterId) {
    const key = `invites.${inviterId}`;
    app.store.setPath(key, (Number(app.store.getPath(key)) || 0) + 1);
  }
  return { inviterId, inviteCode };
}

// Called right after a member joins: finds the invite whose uses went up,
// credits its inviter in the store and refreshes the snapshot.
// Returns the inviter's id, or null when it cannot be determined.
async function recordJoin(app, member) {
  return (await recordJoinDetails(app, member)).inviterId;
}

// How many members joined through this user's invites since the bot started
// counting (fallback number when Discord's invite list is unavailable).
function countFor(app, userId) {
  return Number(app.store.getPath(`invites.${userId}`)) || 0;
}

// The REAL lifetime number of joins through this user's invites, straight
// from Discord: the sum of `uses` over every invite they own right now —
// including joins that happened long before the bot ever joined the server.
// Returns null when the invite list cannot be fetched (caller falls back).
async function realCountFor(app, guild, userId) {
  const list = await fetchInvites(guild);
  if (!list) return null;
  let total = 0;
  for (const inv of list.values()) {
    if (String(inv.inviter?.id || '') === String(userId)) total += Number(inv.uses) || 0;
  }
  return total;
}

module.exports = { prime, recordJoin, recordJoinDetails, rememberInvite, forgetInvite, countFor, realCountFor };
