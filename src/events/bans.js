'use strict';

const { AuditLogEvent, auditActor, auditFields, logEvent, wasRecentAction, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');

async function auditInfo(guild, type, userId) {
  const actor = await auditActor(guild, [type], userId);
  return actor ? { executor: actor } : null;
}

module.exports = [
  {
    name: 'guildBanAdd',
    execute: async (client, ban) => {
      // The ban command already wrote the full admin log; don't log it twice.
      if (wasRecentAction(`ban:${ban.user.id}`)) return;
      const info = await auditInfo(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
      await logEvent(client, 'Member Banned', [
        { name: 'Member', value: `${ban.user} (\`${ban.user.id}\`)` },
        { name: 'Member ID', value: ban.user.id },
        ...(info ? auditFields(info.executor) : auditFields(null)),
        { name: 'Reason', value: info ? 'See audit log' : 'No reason provided' },
        nowField(),
      ], COLORS.error);
    },
  },
  {
    name: 'guildBanRemove',
    execute: async (client, ban) => {
      if (wasRecentAction(`unban:${ban.user.id}`)) return;
      const info = await auditInfo(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
      await logEvent(client, 'Member Unbanned', [
        { name: 'Member', value: `${ban.user} (\`${ban.user.id}\`)` },
        { name: 'Member ID', value: ban.user.id },
        ...(info ? auditFields(info.executor) : auditFields(null)),
        nowField(),
      ], COLORS.success);
    },
  },
];
