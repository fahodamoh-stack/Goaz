'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { config } = require('./config');

function hasRole(member, roleId) {
  if (!member || !roleId || roleId === '0') return false;
  return Boolean(member.roles && member.roles.cache.has(roleId));
}

function isAdmin(member) {
  if (!member) return false;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  return hasRole(member, config.roles.admin);
}

function isStaff(member) {
  if (!member) return false;
  if (isAdmin(member)) return true;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.ManageChannels)) return true;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
  return hasRole(member, config.roles.support) || hasRole(member, config.roles.buyBot);
}

function canDeleteTicket(member) {
  return isAdmin(member);
}

function botHas(guild, channel, permission) {
  const me = guild && guild.members.me;
  if (!me) return false;
  if (me.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return channel ? me.permissionsIn(channel).has(permission) : me.permissions.has(permission);
}

function missingBotPermissions(guild, channel, permissions) {
  const me = guild && guild.members.me;
  if (!me) return permissions.slice();
  if (me.permissions.has(PermissionFlagsBits.Administrator)) return [];
  const perms = channel ? me.permissionsIn(channel) : me.permissions;
  return permissions.filter((p) => !perms.has(p));
}

module.exports = { hasRole, isAdmin, isStaff, canDeleteTicket, botHas, missingBotPermissions };
