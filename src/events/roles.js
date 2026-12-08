'use strict';

const { AuditLogEvent, auditActor, auditFields, diffFields, logEvent, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');

module.exports = [
  {
    name: 'roleCreate',
    execute: async (client, role) => {
      const actor = await auditActor(role.guild, [AuditLogEvent.RoleCreate], role.id);
      await logEvent(client, 'Role Created', [
        { name: 'Role', value: `<@&${role.id}> (\`${role.id}\`)` },
        { name: 'Role ID', value: role.id },
        { name: 'Color', value: role.hexColor, inline: true },
        ...auditFields(actor),
        nowField(),
      ], COLORS.success);
    },
  },
  {
    name: 'roleDelete',
    execute: async (client, role) => {
      const actor = await auditActor(role.guild, [AuditLogEvent.RoleDelete], role.id);
      await logEvent(client, 'Role Deleted', [
        { name: 'Role', value: `${role.name} (\`${role.id}\`)` },
        { name: 'Role ID', value: role.id },
        ...auditFields(actor),
        nowField(),
      ], COLORS.error);
    },
  },
  {
    name: 'roleUpdate',
    execute: async (client, oldRole, newRole) => {
      const changes = diffFields([
        ['Name', oldRole.name, newRole.name],
        ['Color', oldRole.hexColor, newRole.hexColor],
        ['Permissions', oldRole.permissions.bitfield, newRole.permissions.bitfield],
        ['Hoist', oldRole.hoist, newRole.hoist],
        ['Mentionable', oldRole.mentionable, newRole.mentionable],
      ]);
      if (!changes.length) return;
      const actor = await auditActor(newRole.guild, [AuditLogEvent.RoleUpdate], newRole.id);
      await logEvent(client, 'Role Updated', [
        { name: 'Role', value: `<@&${newRole.id}> (\`${newRole.id}\`)` },
        { name: 'Role ID', value: newRole.id },
        ...auditFields(actor),
        ...changes,
        nowField(),
      ], COLORS.info);
    },
  },
];
