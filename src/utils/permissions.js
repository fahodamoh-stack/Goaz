'use strict';

const { PermissionFlagsBits } = require('discord.js');

// The two people who own the bot. They pass every gate, cannot be moderated or
// stripped through the bot, and are the only accounts that can open the
// dashboard. config.json -> "superusers" is the list the rest of the bot reads;
// these defaults only apply when that list is missing or empty.
const SUPERUSER_IDS = Object.freeze(['1093503191951347783', '1551340851047702528']);
const PROTECTED_OWNER_ID = SUPERUSER_IDS[0];

/**
 * @param {unknown} app
 * @returns {string[]}
 */
function superuserIds(app) {
  const configured = app && app.config && Array.isArray(app.config.superusers) ? app.config.superusers : [];
  const list = configured.map((id) => String(id || '').trim()).filter(Boolean);
  return list.length ? [...new Set(list)] : [...SUPERUSER_IDS];
}

/**
 * @param {unknown} app
 * @param {unknown} id
 * @returns {boolean}
 */
function isSuperuserId(app, id) {
  const value = String(id || '');
  return Boolean(value) && superuserIds(app).includes(value);
}

/**
 * Accepts a member or a raw id.
 * @param {unknown} app
 * @param {GuildMember | string | null | undefined} memberOrId
 * @returns {boolean}
 */
function isSuperuser(app, memberOrId) {
  const id = typeof memberOrId === 'string' ? memberOrId : memberOrId?.id || memberOrId?.user?.id;
  return isSuperuserId(app, id);
}

/**
 * @param {unknown} id
 * @returns {boolean}
 */
function isProtectedOwnerId(id) {
  return SUPERUSER_IDS.includes(String(id || ''));
}

/**
 * @typedef {import('discord.js').GuildMember} GuildMember
 * @typedef {import('discord.js').Role} Role
 * @typedef {import('discord.js').Guild} Guild
 * @typedef {import('discord.js').GuildBasedChannel} GuildBasedChannel
 * @typedef {{ ok: boolean, reason?: string }} PermissionCheck
 * @typedef {{
 *   roles?: Record<string, string | null | undefined>,
 *   buyBotId?: string | null,
 *   permissions?: {
 *     roleManagerRoles?: (string | null | undefined)[],
 *     coinsManagerRole?: string | null,
 *     staffManagerRole?: string | null,
 *     shopManagerRole?: string | null,
 *   },
 * }} PermissionConfig
 * @typedef {{
 *   settings: {
 *     role(key: string): string | null | undefined,
 *     roleManagers: (string | null | undefined)[],
 *   },
 *   config: PermissionConfig,
 * }} PermissionApp
 */

/**
 * @param {GuildMember | null | undefined} member
 * @param {string | null | undefined} roleId
 * @returns {boolean}
 */
function hasRole(member, roleId) {
  return Boolean(member && roleId && member.roles?.cache?.has(roleId));
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {readonly (string | null | undefined)[] | null | undefined} ids
 * @returns {boolean}
 */
function hasAnyRole(member, ids) {
  return (ids || []).some((id) => hasRole(member, id));
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isAdmin(member, app) {
  if (!member) return false;
  if (isSuperuserId(app, member.id)) return true;
  if (member.permissions?.has('Administrator') || member.permissions?.has('ManageGuild')) return true;
  return hasRole(member, app.settings.role('admin'));
}

/**
 * @param {GuildMember | null | undefined} member
 * @returns {boolean}
 */
function isOwner(member, app) {
  if (!member) return false;
  if (isSuperuserId(app, member.id)) return true;
  return Boolean(member.guild && member.guild.ownerId === member.id);
}

// The dashboard gate: only the superusers and the guild owner may open it.
/**
 * @param {unknown} app
 * @param {GuildMember | null | undefined} member
 * @returns {boolean}
 */
function isSuperuserOrOwner(app, member) {
  if (!member) return false;
  if (isSuperuser(app, member)) return true;
  return Boolean(member.guild && member.guild.ownerId === member.id);
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isRoleManager(member, app) {
  if (isAdmin(member, app)) return true;
  const ids = [...(app.config.permissions?.roleManagerRoles || []), ...app.settings.roleManagers];
  return hasAnyRole(member, ids);
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isLevelManager(member, app) {
  return isAdmin(member, app) || hasRole(member, app.config.permissions?.coinsManagerRole);
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isShopManager(member, app) {
  return isAdmin(member, app) || hasRole(member, app.config.permissions?.shopManagerRole);
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isStaffManager(member, app) {
  return isOwner(member, app) || hasRole(member, app.config.permissions?.staffManagerRole);
}

/**
 * @param {GuildMember | null | undefined} member
 * @param {PermissionApp} app
 * @returns {boolean}
 */
function isTicketStaff(member, app) {
  return (
    isAdmin(member, app) ||
    hasRole(member, app.settings.role('support')) ||
    hasRole(member, app.settings.role('escalation'))
  );
}

/**
 * @param {Guild | null | undefined} guild
 * @returns {GuildMember | null}
 */
function botMember(guild) {
  return guild?.members?.me || null;
}

/**
 * Does the bot hold every permission in this channel?
 * @param {Guild | null | undefined} guild
 * @param {GuildBasedChannel | null | undefined} channel
 * @param {readonly import('discord.js').PermissionResolvable[] | null | undefined} perms
 * @returns {boolean}
 */
function botHasPerms(guild, channel, perms) {
  const me = botMember(guild);
  if (!me) return false;
  if (!perms || !perms.length) return true;
  const resolved = channel && typeof me.permissionsIn === 'function' ? me.permissionsIn(channel) : me.permissions;
  return Boolean(resolved && resolved.has([...perms]));
}

/**
 * @param {GuildMember | null | undefined} member
 * @returns {number}
 */
function topPosition(member) {
  return member?.roles?.highest?.position ?? 0;
}

// Any role carrying one of these permissions is "privileged": handing it out
// through bot commands or self-service panels would be a privilege escalation.
// Moderation powers count too: a self-assigned ManageMessages role unlocks the
// bot's own ManageMessages-gated commands (bot-styled .embed posts, purge) and
// lets the holder delete other members' messages, and Move/Mute/Deafen give
// control over other members' voice, so those bits are included as well.
const PRIVILEGED_ROLE_BITS =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.ManageNicknames |
  PermissionFlagsBits.ManageEmojisAndStickers |
  PermissionFlagsBits.ManageEvents |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ManageThreads |
  PermissionFlagsBits.CreatePublicThreads |
  PermissionFlagsBits.CreatePrivateThreads |
  PermissionFlagsBits.ViewAuditLog |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers |
  PermissionFlagsBits.MentionEveryone |
  PermissionFlagsBits.ModerateMembers;

/**
 * @param {Role | null | undefined} role
 * @returns {bigint}
 */
function roleBits(role) {
  try {
    const bits = role?.permissions?.bitfield;
    return bits === undefined || bits === null ? 0n : BigInt(bits);
  } catch (_) {
    return 0n;
  }
}

/**
 * Role IDs that grant staff / management powers and must never be handed out
 * by role managers, self-service panels, the shop or autorole.
 * @param {PermissionApp | null | undefined} app
 * @returns {Set<string>}
 */
function protectedRoleIds(app) {
  /** @type {Set<string>} */
  const ids = new Set();
  /** @param {string | null | undefined} v */
  const add = (v) => {
    if (v) ids.add(String(v));
  };
  const cfg = app?.config || {};
  for (const key of ['admin', 'support', 'escalation', 'levelManager']) add(cfg.roles?.[key]);
  add(cfg.buyBotId);
  const perms = cfg.permissions || {};
  for (const key of /** @type {const} */ (['coinsManagerRole', 'staffManagerRole', 'shopManagerRole'])) add(perms[key]);
  for (const id of perms.roleManagerRoles || []) add(id);
  for (const id of app?.settings?.roleManagers || []) add(id);
  return ids;
}

/**
 * @param {Role | null | undefined} role
 * @param {PermissionApp | null | undefined} [app]
 * @returns {boolean}
 */
function isPrivilegedRole(role, app) {
  if (!role) return false;
  if (app && protectedRoleIds(app).has(String(role.id))) return true;
  return (roleBits(role) & PRIVILEGED_ROLE_BITS) !== 0n;
}

// Can `moderator` add/remove `role` through the bot? The guild owner may
// manage any role the bot is above; everybody else may only touch roles that
// are strictly below their own highest role and are not privileged. This is
// independent of the target so self-assignment cannot bypass it either.
/**
 * @param {PermissionApp | null | undefined} app
 * @param {GuildMember | null | undefined} moderator
 * @param {Role | null | undefined} role
 * @param {Guild | null | undefined} [guild]
 * @returns {PermissionCheck}
 */
function canManageRole(app, moderator, role, guild) {
  if (!role) return { ok: false, reason: 'Role not found.' };
  if (!moderator) return { ok: false, reason: 'Member not found.' };
  const g = guild || moderator.guild || null;
  if (g && role.id === g.id) return { ok: false, reason: 'You cannot assign @everyone.' };
  if (role.managed) {
    return {
      ok: false,
      reason: `${role.name || 'That role'} is managed by an integration and cannot be assigned manually.`,
    };
  }
  const bot = g ? botMember(g) : null;
  if (g && (!bot || !bot.permissions?.has?.('ManageRoles'))) {
    return { ok: false, reason: "I don't have the Manage Roles permission." };
  }
  if (g && bot && role.position >= topPosition(bot)) {
    return { ok: false, reason: `${role.name} is higher than or equal to my highest role.` };
  }
  if (isOwner(moderator, app)) return { ok: true };
  if (isPrivilegedRole(role, app)) {
    return { ok: false, reason: `${role.name} is a protected role and cannot be changed through the bot.` };
  }
  if (topPosition(moderator) <= Number(role.position || 0)) {
    return { ok: false, reason: `${role.name} is at or above your highest role.` };
  }
  return { ok: true };
}

// Self-service grant guard (reaction/panel roles, shop purchases, level and
// autorole grants): the bot must be able to assign the role and the role must
// not be @everyone, managed, or privileged. Members may receive roles above
// their own rank through these configured flows — never privileged ones.
/**
 * @param {PermissionApp | null | undefined} app
 * @param {Guild | null | undefined} guild
 * @param {Role | null | undefined} role
 * @returns {PermissionCheck}
 */
function canSelfAssignRole(app, guild, role) {
  if (!role) return { ok: false, reason: 'Role not found.' };
  if (!guild) return { ok: false, reason: 'Guild not found.' };
  if (role.id === guild.id) return { ok: false, reason: 'You cannot assign @everyone.' };
  if (role.managed) return { ok: false, reason: `${role.name || 'That role'} is managed by an integration.` };
  if (isPrivilegedRole(role, app)) {
    return { ok: false, reason: `${role.name || 'That role'} is a protected role and cannot be granted by the bot.` };
  }
  const bot = botMember(guild);
  if (!bot || !bot.permissions?.has?.('ManageRoles')) {
    return { ok: false, reason: "I don't have the Manage Roles permission." };
  }
  if (Number(role.position || 0) >= topPosition(bot)) {
    return { ok: false, reason: `${role.name || 'That role'} is higher than or equal to my highest role.` };
  }
  return { ok: true };
}

// Hierarchy guard for actions on members. Returns {ok, reason}.
/**
 * @param {GuildMember} moderator
 * @param {GuildMember | null | undefined} target
 * @param {GuildMember | null | undefined} [bot]
 * @returns {PermissionCheck}
 */
function canModerate(moderator, target, bot, app) {
  if (!target) return { ok: true };
  if (isSuperuserId(app, target.id || target.user?.id) && !isSuperuserId(app, moderator?.id)) {
    return { ok: false, reason: 'This member is the bot owner and cannot be moderated.' };
  }
  if (target.guild && target.guild.ownerId === target.id)
    return { ok: false, reason: 'You cannot act on the server owner.' };
  if (moderator.id === target.id) return { ok: false, reason: 'You cannot act on yourself.' };
  if (!isOwner(moderator, app) && topPosition(moderator) <= topPosition(target)) {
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
  canManageRole,
  canSelfAssignRole,
  isPrivilegedRole,
  protectedRoleIds,
  roleBits,
  topPosition,
  PRIVILEGED_ROLE_BITS,
  isProtectedOwnerId,
  isSuperuser,
  isSuperuserId,
  isSuperuserOrOwner,
  superuserIds,
  PROTECTED_OWNER_ID,
  SUPERUSER_IDS,
};
