'use strict';

const { AuditLogEvent } = require('discord.js');
const { sendLog, logEmbed } = require('./logger');
const { logRoleChange } = require('../moderation/moderation');
const { recordJoin, recordLeave } = require('../systems/stats');
const { warn } = require('../utils/errors');
const { scheduleSnapshot } = require('../systems/backup');

// Every logged event goes to exactly one channel key. After /logs setup each
// key points at its own split room inside the logs category.
const ROUTES = {
  messageDelete: 'deletedMessages',
  messageUpdate: 'editedMessages',
  guildMemberAdd: 'memberLogs',
  guildMemberRemove: 'leaveLog',
  guildMemberUpdate: 'moderationLogs',
  roleCreate: 'roleLogs',
  roleDelete: 'roleLogs',
  roleUpdate: 'roleLogs',
  channelCreate: 'channelLogs',
  channelDelete: 'channelLogs',
  channelUpdate: 'channelLogs',
  guildUpdate: 'serverLogs',
  guildBanAdd: 'moderationLogs',
  guildBanRemove: 'moderationLogs',
  voiceStateUpdate: 'voiceLogs',
};

// ----- Administrator permission protection -----
// Granting Administrator to a role without going through the log-manager
// role is treated as a violation: it is logged in the protection room with
// the responsible member (from the audit log when possible) and the grant is
// reverted to the previous permissions. Removals are only logged.
const ADMIN_BIT = 1n << 3n;
const recentReverts = new Map();

function bitsOf(role) {
  try {
    return BigInt(role?.permissions?.bitfield ?? 0);
  } catch (_) {
    return 0n;
  }
}

async function auditExecutor(guild, type, targetId) {
  if (!guild || typeof guild.fetchAuditLogs !== 'function') return null;
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 5 });
    const entry = logs?.entries?.find?.((e) => String(e.target?.id) === String(targetId));
    return entry?.executor || null;
  } catch (_) {
    return null;
  }
}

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
    scheduleSnapshot(app, role.guild);
    return sendLog(app, ROUTES.roleCreate, { embeds: [logEmbed('Role Created', [{ name: 'Role', value: `<@&${role.id}> (${role.name})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
  async roleDelete(app, role) {
    scheduleSnapshot(app, role.guild);
    return sendLog(app, ROUTES.roleDelete, { embeds: [logEmbed('Role Deleted', [{ name: 'Role', value: `${role.name} (${role.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async roleUpdate(app, oldRole, newRole) {
    scheduleSnapshot(app, newRole.guild || oldRole.guild);
    const changes = [];
    if (oldRole.name !== newRole.name) changes.push({ name: 'Name', value: `${oldRole.name} → ${newRole.name}`, inline: false });
    if (oldRole.color !== newRole.color) changes.push({ name: 'Color', value: `${oldRole.color} → ${newRole.color}` });
    if (String(oldRole.permissions?.bitfield) !== String(newRole.permissions?.bitfield)) changes.push({ name: 'Permissions', value: 'Changed' });

    // Administrator bit added/removed -> protection log (and revert grants).
    const oldBits = bitsOf(oldRole);
    const newBits = bitsOf(newRole);
    const gained = (oldBits & ADMIN_BIT) === 0n && (newBits & ADMIN_BIT) !== 0n;
    const lost = (oldBits & ADMIN_BIT) !== 0n && (newBits & ADMIN_BIT) === 0n;
    if (gained || lost) {
      const revert = recentReverts.get(newRole.id);
      const isOurRevert = revert && Date.now() < revert.until && revert.bits === String(newBits);
      if (!isOurRevert) {
        const executor = await auditExecutor(newRole.guild, AuditLogEvent.RoleUpdate, newRole.id);
        let action = 'تم تسجيل المخالفة — تتم المراجعة يدويًا';
        if (gained && typeof newRole.setPermissions === 'function') {
          try {
            await newRole.setPermissions(oldRole.permissions.bitfield, 'Glory protection: unauthorized Administrator grant reverted');
            recentReverts.set(newRole.id, { bits: String(oldBits), until: Date.now() + 15000 });
            action = 'تمت إعادة صلاحيات الرتبة إلى ما كانت عليه قبل التغيير';
          } catch (err) {
            warn('logs', `could not revert Administrator grant on role ${newRole.id}`, err);
            action = 'تم تسجيل المخالفة — تعذر التراجع التلقائي (صلاحيات البوت/ترتيب الرتب)';
          }
        } else if (!gained) {
          action = 'تم تسجيل سحب صلاحية Administrator — تتم المراجعة يدويًا';
        }
        return sendLog(app, 'protectionLogs', {
          embeds: [
            logEmbed('Administrator Protection', [
              { name: 'المسؤول عن التغيير', value: executor ? `<@${executor.id}> (${executor.id})` : 'غير معروف من Audit Log' },
              { name: 'الرتبة', value: `<@&${newRole.id}> (${newRole.name})` },
              { name: 'نوع المخالفة', value: gained ? 'منح صلاحية Administrator' : 'سحب صلاحية Administrator', inline: false },
              { name: 'الإجراء الذي تم اتخاذه', value: action, inline: false },
              ...changes,
              { name: 'التاريخ والوقت', value: `<t:${unix()}:F>` },
            ], 0xed4245, newRole.guild),
          ],
        });
      }
    }

    if (!changes.length) return null;
    return sendLog(app, ROUTES.roleUpdate, { embeds: [logEmbed('Role Updated', [{ name: 'Role', value: `<@&${newRole.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] });
  },

  async channelCreate(app, channel) {
    if (!channel.guild) return null;
    scheduleSnapshot(app, channel.guild);
    return sendLog(app, ROUTES.channelCreate, { embeds: [logEmbed('Channel Created', [{ name: 'Channel', value: `<#${channel.id}> (${channel.name})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
  async channelDelete(app, channel) {
    if (!channel.guild) return null;
    scheduleSnapshot(app, channel.guild);
    return sendLog(app, ROUTES.channelDelete, { embeds: [logEmbed('Channel Deleted', [{ name: 'Channel', value: `${channel.name} (${channel.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async channelUpdate(app, oldCh, newCh) {
    if (!newCh.guild) return null;
    scheduleSnapshot(app, newCh.guild);
    const changes = [];
    if (oldCh.name !== newCh.name) changes.push({ name: 'Name', value: `${oldCh.name} → ${newCh.name}`, inline: false });
    if (oldCh.topic !== newCh.topic) changes.push({ name: 'Topic', value: `${clip(oldCh.topic, 200)} → ${clip(newCh.topic, 200)}`, inline: false });
    if (!changes.length) return null;
    return sendLog(app, ROUTES.channelUpdate, { embeds: [logEmbed('Channel Updated', [{ name: 'Channel', value: `<#${newCh.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] });
  },

  async guildUpdate(app, oldGuild, newGuild) {
    scheduleSnapshot(app, newGuild);
    const changes = [];
    const files = [];
    if (oldGuild.name !== newGuild.name) changes.push({ name: 'Name', value: `${oldGuild.name} → ${newGuild.name}`, inline: false });
    if (oldGuild.icon !== newGuild.icon) {
      changes.push({ name: 'Icon', value: oldGuild.icon ? 'Server icon changed (old icon attached).' : 'Server icon set/changed.', inline: false });
      try {
        const oldIconUrl = typeof oldGuild.iconURL === 'function' ? oldGuild.iconURL({ extension: 'png', size: 1024, forceStatic: false }) : null;
        if (oldIconUrl) {
          const res = await fetch(oldIconUrl);
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            const ext = (oldIconUrl.includes('.gif') ? 'gif' : (oldIconUrl.includes('.webp') ? 'webp' : 'png'));
            files.push({ attachment: buf, name: `old-server-icon.${ext}` });
          }
        }
      } catch (_) { /* old icon is best-effort */ }
    }
    if (!changes.length) return null;
    const payload = { embeds: [logEmbed('Server Updated', [...changes, { name: 'Time', value: `<t:${unix()}:F>` }])] };
    if (files.length) payload.files = files;
    return sendLog(app, ROUTES.guildUpdate, payload);
  },

  // Voice join/leave/move (mute/deafen-only changes are ignored).
  async voiceStateUpdate(app, oldState, newState) {
    const guild = (newState && newState.guild) || (oldState && oldState.guild);
    const member = (newState && newState.member) || (oldState && oldState.member);
    if (!guild || !member || member.user?.bot) return null;
    const fromId = oldState?.channelId || null;
    const toId = newState?.channelId || null;
    if (fromId === toId) return null;
    const nameOf = (id) => (id ? guild.channels.cache.get(id)?.name || id : '—');
    const action = !fromId ? 'Voice Joined' : !toId ? 'Voice Left' : 'Voice Moved';
    return sendLog(app, ROUTES.voiceStateUpdate, {
      embeds: [
        logEmbed(action, [
          { name: 'Member', value: `<@${member.id}> (${member.id})` },
          { name: 'From', value: fromId ? `<#${fromId}> (${nameOf(fromId)})` : '—' },
          { name: 'To', value: toId ? `<#${toId}> (${nameOf(toId)})` : '—' },
          { name: 'Time', value: `<t:${unix()}:F>` },
        ], !toId ? 0xed4245 : 0x57f287),
      ],
    });
  },

  async guildBanAdd(app, ban) {
    return sendLog(app, ROUTES.guildBanAdd, { embeds: [logEmbed('Member Banned', [{ name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` }, { name: 'Reason', value: ban.reason || 'No reason provided', inline: false }, { name: 'Time', value: `<t:${unix()}:F>` }], 0xed4245)] });
  },
  async guildBanRemove(app, ban) {
    return sendLog(app, ROUTES.guildBanRemove, { embeds: [logEmbed('Member Unbanned', [{ name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` }, { name: 'Time', value: `<t:${unix()}:F>` }], 0x57f287)] });
  },
};

module.exports = { ROUTES, handlers };
