'use strict';

const { AuditLogEvent, auditActor, auditFields, logEvent, wasRecentAction, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');

module.exports = {
  name: 'guildMemberRemove',
  execute: async (client, member) => {
    const banActor = await auditActor(member.guild, [AuditLogEvent.MemberBanAdd], member.id);
    // Bans are logged by guildBanAdd; avoid logging the same action twice.
    if (banActor || wasRecentAction(`ban:${member.id}`)) return;

    const kickActor = await auditActor(member.guild, [AuditLogEvent.MemberKick], member.id);
    if (kickActor && !wasRecentAction(`kick:${member.id}`)) {
      await logEvent(client, 'Member Kicked', [
        { name: 'Member', value: `${member.user} (\`${member.id}\`)` },
        { name: 'Member ID', value: member.id },
        ...auditFields(kickActor),
        { name: 'Member Count', value: String(member.guild.memberCount), inline: true },
        nowField(),
      ], COLORS.warn);
      return;
    }
    if (wasRecentAction(`kick:${member.id}`)) return;

    await logEvent(client, 'Member Left', [
      { name: 'Member', value: `${member.user} (\`${member.id}\`)` },
      { name: 'Member ID', value: member.id },
      { name: 'Member Count', value: String(member.guild.memberCount), inline: true },
      nowField(),
    ], COLORS.error);
  },
};
