'use strict';

function hasRole(member, roleId) {
  return Boolean(member && roleId && member.roles?.cache?.has(roleId));
}

function hasAnyRole(member, ids) {
  return (ids || []).some((id) => hasRole(member, id));
}

function isAdmin(member, app) {
  if (!member) return false;
  if (member.permissions?.has('Administrator') || member.permissions?.has('ManageGuild')) return true;
  return hasRole(member, app.settings.role('admin'));
}

function isOwner(member) {
  return Boolean(member && member.guild && member.guild.ownerId === member.id);
}

function isRoleManager(member, app) {
  if (isAdmin(member, app)) return true;
  const ids = [...(app.config.permissions?.roleManagerRoles || []), ...app.settings.roleManagers];
  return hasAnyRole(member, ids);
}

function isLevelManager(member, app) {
  return isAdmin(member, app) || hasRole(member, app.config.permissions?.coinsManagerRole);
}

function isShopManager(member, app) {
  return isAdmin(member, app) || hasRole(member, app.config.permissions?.shopManagerRole);
}

function isStaffManager(member, app) {
  return isOwner(member) || hasRole(member, app.config.permissions?.staffManagerRole);
}

function isTicketStaff(member, app) {
  return (
    isAdmin(member, app) ||
    hasRole(member, app.settings.role('support')) ||
    hasRole(member, app.settings.role('escalation'))
  );
}

function botMember(guild) {
  return guild?.members?.me || null;
}

// Does the bot hold every permission in this channel?
function botHasPerms(guild, channel, perms) {
  const me = botMember(guild);
  if (!me) return false;
  if (!perms || !perms.length) return true;
  const resolved = typeof me.permissionsIn === 'function' ? me.permissionsIn(channel) : me.permissions;
  return Boolean(resolved && resolved.has(perms));
}

function topPosition(member) {
  return member?.roles?.highest?.position ?? 0;
}

// Hierarchy guard for actions on members. Returns {ok, reason}.
function canModerate(moderator, target, bot) {
  if (!target) return { ok: true };
  if (target.guild && target.guild.ownerId === target.id) return { ok: false, reason: 'You cannot act on the server owner.' };
  if (moderator.id === target.id) return { ok: false, reason: 'You cannot act on yourself.' };
  if (!isOwner(moderator) && topPosition(moderator) <= topPosition(target)) {
    return { ok: false, reason: 'You cannot act on someone with a role equal to or higher than yours.' };
  }
  if (bot && topPosition(bot) <= topPosition(target)) {
    return { ok: false, reason: 'My highest role is not above that member.' };
  }
  return { ok: true };
}

module.exports = {
  hasRole,
  hasAnyRole,
  isAdmin,
  isOwner,
  isRoleManager,
  isLevelManager,
  isShopManager,
  isStaffManager,
  isTicketStaff,
  botMember,
  botHasPerms,
  canModerate,
  topPosition,
};
