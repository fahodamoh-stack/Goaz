'use strict';

const { AuditLogEvent, auditActor, auditFields, diffFields, logEvent, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');

module.exports = {
  name: 'guildUpdate',
  execute: async (client, oldGuild, newGuild) => {
    const changes = diffFields([
      ['Name', oldGuild.name, newGuild.name],
      ['Description', oldGuild.description, newGuild.description],
      ['Icon', oldGuild.icon, newGuild.icon],
      ['Verification Level', oldGuild.verificationLevel, newGuild.verificationLevel],
      ['AFK Timeout', oldGuild.afkTimeout, newGuild.afkTimeout],
      ['Default Notifications', oldGuild.defaultMessageNotifications, newGuild.defaultMessageNotifications],
    ]);
    if (!changes.length) return;
    const actor = await auditActor(newGuild, [AuditLogEvent.GuildUpdate]);
    await logEvent(client, 'Server Settings Updated', [
      ...auditFields(actor),
      ...changes,
      nowField(),
    ], COLORS.info);
  },
};
