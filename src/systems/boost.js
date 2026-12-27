'use strict';

const { isPrivilegedRole } = require('../utils/permissions');

// Shared booster claim used by the .bost text command and the /bost slash command.
// Returns { ok:true, already, roleId } or { ok:false, reason } with a user-facing explanation.
async function claimBooster(app, guild, member) {
  const roleId = app.config.forum?.boosterRoleId || app.config.roles?.boosterReward;
  if (!roleId) return { ok: false, reason: 'Booster role is not configured.' };
  // Real boosters only: Discord sets premiumSince on members who currently
  // boost the server (the official boost role is the fallback for servers
  // where premiumSince is not exposed on the cached member).
  const officialRole = guild.roles?.premiumSubscriberRole;
  const boosting =
    Boolean(member?.premiumSince) || Boolean(officialRole && member?.roles?.cache?.has?.(officialRole.id));
  if (!boosting) {
    return {
      ok: false,
      reason:
        'Only server boosters can claim this role — boost the server first (Server Settings → Server Boost), then run the command again.',
    };
  }
  const roleObj = guild.roles.cache.get(roleId);
  if (!roleObj) return { ok: false, reason: 'Booster role was not found in this server.' };
  if (roleObj.managed) {
    return {
      ok: false,
      reason: `I can't give you that role: **${roleObj.name}** is managed by Discord (the official Server Booster role), and bots cannot assign it. Create a regular custom role for boosters and set its ID as forum.boosterRoleId in config.json.`,
    };
  }
  if (isPrivilegedRole(roleObj, app)) {
    return { ok: false, reason: `I can't give you that role: **${roleObj.name}** is a protected staff role.` };
  }
  const me = guild.members.me;
  if (!me?.permissions?.has?.('ManageRoles')) {
    return {
      ok: false,
      reason:
        "I can't give you that role: I'm missing the **Manage Roles** permission. Give my role Manage Roles in Server Settings.",
    };
  }
  if (me.roles.highest.position <= roleObj.position) {
    return {
      ok: false,
      reason: `I can't give you that role: **${roleObj.name}** is above my highest role. Drag my role above it in Server Settings → Roles.`,
    };
  }
  const already = member.roles.cache.has(roleId);
  if (!already) {
    try {
      await member.roles.add(roleId, 'Boost command');
    } catch (err) {
      return { ok: false, reason: `Command failed: ${err.message}` };
    }
  }
  return { ok: true, already, roleId };
}

module.exports = { claimBooster };
