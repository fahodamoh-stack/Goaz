'use strict';

const { AuditLogEvent, auditActor, auditFields, logEvent, wasRecentAction, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');

module.exports = {
  name: 'guildMemberUpdate',
  execute: async (client, oldMember, newMember) => {
    const memberFields = [
      { name: 'Member', value: `${newMember.user} (\`${newMember.id}\`)` },
      { name: 'Member ID', value: newMember.id },
      nowField(),
    ];

    if (oldMember.nickname !== newMember.nickname && !wasRecentAction(`nickname:${newMember.id}`)) {
      const actor = await auditActor(newMember.guild, [AuditLogEvent.MemberUpdate], newMember.id);
      await logEvent(client, 'Nickname Changed', [
        ...memberFields,
        ...auditFields(actor),
        { name: 'Before', value: oldMember.nickname || '*None*' },
        { name: 'After', value: newMember.nickname || '*None*' },
      ], COLORS.info);
    }

    const oldRoles = new Set(oldMember.roles.cache.keys());
    const newRoles = new Set(newMember.roles.cache.keys());
    const addedRoles = [...newRoles].filter((id) => !oldRoles.has(id) && id !== newMember.guild.id && !wasRecentAction(`roleadd:${newMember.id}:${id}`));
    const removedRoles = [...oldRoles].filter((id) => !newRoles.has(id) && id !== newMember.guild.id && !wasRecentAction(`roleremove:${newMember.id}:${id}`));
    const roleActor = addedRoles.length || removedRoles.length
      ? await auditActor(newMember.guild, [AuditLogEvent.MemberRoleUpdate], newMember.id)
      : null;

    for (const roleId of newRoles) {
      if (oldRoles.has(roleId) || roleId === newMember.guild.id) continue;
      if (wasRecentAction(`roleadd:${newMember.id}:${roleId}`)) continue;
      await logEvent(client, 'Role Added', [
        ...memberFields,
        ...auditFields(roleActor),
        { name: 'Role', value: `<@&${roleId}> (\`${roleId}\`)` },
      ], COLORS.success);
    }
    for (const roleId of oldRoles) {
      if (newRoles.has(roleId) || roleId === newMember.guild.id) continue;
      if (wasRecentAction(`roleremove:${newMember.id}:${roleId}`)) continue;
      await logEvent(client, 'Role Removed', [
        ...memberFields,
        ...auditFields(roleActor),
        { name: 'Role', value: `<@&${roleId}> (\`${roleId}\`)` },
      ], COLORS.warn);
    }

    const oldTimeout = oldMember.communicationDisabledUntilTimestamp;
    const newTimeout = newMember.communicationDisabledUntilTimestamp;
    if (oldTimeout === newTimeout) return;

    const timeoutActor = await auditActor(newMember.guild, [AuditLogEvent.MemberUpdate], newMember.id);
    if (newTimeout && newTimeout > Date.now()) {
      if (wasRecentAction(`timeout:${newMember.id}`)) return;
      await logEvent(client, 'Member Timed Out', [
        ...memberFields,
        ...auditFields(timeoutActor),
        { name: 'Until', value: `<t:${Math.floor(newTimeout / 1000)}:f>` },
      ], COLORS.warn);
    } else if (!wasRecentAction(`untimeout:${newMember.id}`)) {
      await logEvent(client, 'Timeout Removed', [
        ...memberFields,
        ...auditFields(timeoutActor),
      ], COLORS.success);
    }
  },
};
