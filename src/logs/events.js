'use strict';

const { sendLog, logEmbed } = require('./logger');
const { logRoleChange } = require('../moderation/moderation');
const { recordJoin, recordLeave } = require('../systems/stats');

// Every logged event goes to exactly one channel key.
const ROUTES = {
  messageDelete: 'deletedMessages',
  messageUpdate: 'editedMessages',
  guildMemberAdd: 'logs',
  guildMemberRemove: 'logs',
  guildMemberUpdate: 'moderationLogs',
  roleCreate: 'serverLogs',
  roleDelete: 'serverLogs',
  roleUpdate: 'serverLogs',
  channelCreate: 'serverLogs',
  channelDelete: 'serverLogs',
  channelUpdate: 'serverLogs',
  guildUpdate: 'serverLogs',
  guildBanAdd: 'moderationLogs',
  guildBanRemove: 'moderationLogs',
};

const unix = () => Math.floor(Date.now() / 1000);
const clip = (s, n = 1000) => (s ? String(s).slice(0, n) : '(empty)');

const handlers = {
  async messageDelete(app, message) {
    if (!message.guild) return null;
    if (app.ignoreDeleted.delete(message.id)) return null; // deleted by the relay itself
    if (message.author?.bot) return null;
    return sendLog(app, ROUTES.messageDelete, {
      embeds: [
        logEmbed('Message Deleted', [
          { name: 'Author', value: message.author ? `<@${message.author.id}> (${message.author.id})` : 'Unknown' },
          { name: 'Channel', value: `<#${message.channelId || message.channel?.id}>` },
          { name: 'Content', value: clip(message.content), inline: false },
          { name: 'Time', value: `<t:${unix()}:F>` },
        ], 0xed4245),
      ],
    });
  },

  async messageUpdate(app, oldMessage, newMessage) {
    if (!newMessage.guild || newMessage.author?.bot) return null;
    if (oldMessage.content === newMessage.content) return null;
    return sendLog(app, ROUTES.messageUpdate, {
      embeds: [
        logEmbed('Message Edited', [
          { name: 'Author', value: newMessage.author ? `<@${newMessage.author.id}> (${newMessage.author.id})` : 'Unknown' },
          { name: 'Channel', value: `<#${newMessage.channelId || newMessage.channel?.id}>` },
          { name: 'Before', value: clip(oldMessage.content), inline: false },
          { name: 'After', value: clip(newMessage.content), inline: false },
          { name: 'Time', value: `<t:${unix()}:F>` },
        ], 0xfee75c),
      ],
    });
  },

  async guildMemberAdd(app, member) {
    if (!member.user?.bot) recordJoin(app, member.guild.id);
    const embed = logEmbed('Member Joined', [
      { name: 'Member', value: `${member.user} (\`${member.id}\`)` },
      { name: 'Member ID', value: member.id },
      { name: 'Joined At', value: `<t:${unix()}:F>` },
      { name: 'Account Created', value: member.user?.createdTimestamp ? `<t:${Math.floor(member.user.createdTimestamp / 1000)}:f>` : 'Unknown' },
      { name: 'Member Count', value: String(member.guild?.memberCount ?? 'Unknown'), inline: true },
      { name: 'Time', value: `<t:${unix()}:F>` },
    ], 0x2ecc71);
    try {
      const url = member.user?.displayAvatarURL?.({ size: 128, forceStatic: false });
      if (url) embed.setThumbnail(url);
    } catch (_) { /* avatar thumbnail is best-effort */ }
    return sendLog(app, ROUTES.guildMemberAdd, { embeds: [embed] });
  },

  async guildMemberRemove(app, member) {
    if (!member.user?.bot) recordLeave(app, member.guild.id);
    return sendLog(app, ROUTES.guildMemberRemove, {
      embeds: [
        logEmbed('Member Left', [
          { name: 'Member', value: `<@${member.id}> (${member.id})` },
          { name: 'Time', value: `<t:${unix()}:F>` },
        ], 0xed4245),
      ],
    });
  },

  // Role changes on a member (de-duplicated against the role commands).
  async guildMemberUpdate(app, oldMember, newMember) {
    if (!oldMember.roles || !newMember.roles) return [];
    const before = new Set(oldMember.roles.cache.keys());
    const after = new Set(newMember.roles.cache.keys());
    const out = [];
    for (const id of after) {
      if (!before.has(id)) out.push(await logRoleChange(app, { guild: newMember.guild, moderator: null, target: newMember, role: newMember.guild.roles.cache.get(id) || { id, name: id }, action: 'add' }));
    }
    for (const id of before) {
      if (!after.has(id)) out.push(await logRoleChange(app, { guild: newMember.guild, moderator: null, target: newMember, role: oldMember.guild.roles.cache.get(id) || { id, name: id }, action: 'remove' }));
    }
    return out;
  },

  async roleCreate(app, role) {
    return sendLog(app, ROUTES.roleCreate, { embeds: [logEmbed('Role Created', [{ name: 'Role', value: `<@&${role.id}> (${role.name})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
  async roleDelete(app, role) {
    return sendLog(app, ROUTES.roleDelete, { embeds: [logEmbed('Role Deleted', [{ name: 'Role', value: `${role.name} (${role.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async roleUpdate(app, oldRole, newRole) {
    const changes = [];
    if (oldRole.name !== newRole.name) changes.push({ name: 'Name', value: `${oldRole.name} → ${newRole.name}`, inline: false });
    if (oldRole.color !== newRole.color) changes.push({ name: 'Color', value: `${oldRole.color} → ${newRole.color}` });
    if (String(oldRole.permissions?.bitfield) !== String(newRole.permissions?.bitfield)) changes.push({ name: 'Permissions', value: 'Changed' });
    if (!changes.length) return null;
    return sendLog(app, ROUTES.roleUpdate, { embeds: [logEmbed('Role Updated', [{ name: 'Role', value: `<@&${newRole.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] });
  },

  async channelCreate(app, channel) {
    if (!channel.guild) return null;
    return sendLog(app, ROUTES.channelCreate, { embeds: [logEmbed('Channel Created', [{ name: 'Channel', value: `<#${channel.id}> (${channel.name})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
  async channelDelete(app, channel) {
    if (!channel.guild) return null;
    return sendLog(app, ROUTES.channelDelete, { embeds: [logEmbed('Channel Deleted', [{ name: 'Channel', value: `${channel.name} (${channel.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async channelUpdate(app, oldCh, newCh) {
    if (!newCh.guild) return null;
    const changes = [];
    if (oldCh.name !== newCh.name) changes.push({ name: 'Name', value: `${oldCh.name} → ${newCh.name}`, inline: false });
    if (oldCh.topic !== newCh.topic) changes.push({ name: 'Topic', value: `${clip(oldCh.topic, 200)} → ${clip(newCh.topic, 200)}`, inline: false });
    if (!changes.length) return null;
    return sendLog(app, ROUTES.channelUpdate, { embeds: [logEmbed('Channel Updated', [{ name: 'Channel', value: `<#${newCh.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] });
  },

  async guildUpdate(app, oldGuild, newGuild) {
    const changes = [];
    if (oldGuild.name !== newGuild.name) changes.push({ name: 'Name', value: `${oldGuild.name} → ${newGuild.name}`, inline: false });
    if (!changes.length) return null;
    return sendLog(app, ROUTES.guildUpdate, { embeds: [logEmbed('Server Updated', [...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] });
  },

  async guildBanAdd(app, ban) {
    return sendLog(app, ROUTES.guildBanAdd, { embeds: [logEmbed('Member Banned', [{ name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` }, { name: 'Reason', value: ban.reason || 'No reason provided', inline: false }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async guildBanRemove(app, ban) {
    return sendLog(app, ROUTES.guildBanRemove, { embeds: [logEmbed('Member Unbanned', [{ name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
};

module.exports = { ROUTES, handlers };
