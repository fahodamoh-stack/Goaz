'use strict';

const { AuditLogEvent } = require('discord.js');
const { sendLog, logEmbed } = require('./logger');
const { logEmoji } = require('./logEmojis');
const { logRoleChange } = require('../moderation/moderation');
const { recordJoin, recordLeave } = require('../systems/stats');
const { rememberInvite, forgetInvite } = require('../systems/invites');
const { warn } = require('../utils/errors');
const { scheduleSnapshot } = require('../systems/backup');

// Every logged event goes to exactly one channel key. After /logs setup each
// key points at its own split room inside the logs category.
const ROUTES = {
  messageDelete: 'deletedMessages',
  messageUpdate: 'editedMessages',
  messageBulkDelete: 'bulkDeleteLogs',
  guildMemberAdd: 'joinLogs',
  guildMemberRemove: 'leaveLog',
  guildMemberUpdate: 'moderationLogs',
  inviteCreate: 'inviteLogs',
  inviteDelete: 'inviteLogs',
  inviteUsed: 'inviteLogs',
  roleCreate: 'roleLogs',
  roleDelete: 'roleLogs',
  roleUpdate: 'roleLogs',
  channelCreate: 'channelLogs',
  channelDelete: 'channelLogs',
  channelUpdate: 'channelLogs',
  guildUpdate: 'serverLogs',
  guildEmojisUpdate: 'serverLogs',
  guildStickersUpdate: 'serverLogs',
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

async function auditInviteDeleteExecutor(guild, code) {
  if (!guild || typeof guild.fetchAuditLogs !== 'function') return null;
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.InviteDelete, limit: 5 });
    const entries = [...(logs?.entries?.values?.() || logs?.entries || [])];
    const entry = entries.find((e) => String(e.target?.code || e.target?.id || '') === String(code)) || entries[0];
    return entry?.executor || null;
  } catch (_) {
    return null;
  }
}

const unix = () => Math.floor(Date.now() / 1000);
const clip = (s, n = 1000) => (s ? String(s).slice(0, n) : '(empty)');

// Event title prefixed with the matching emoji from the bot's own set.
async function title(app, guild, key, text) {
  const em = await logEmoji(app?.client, guild, key);
  return `${em}${text}`;
}

// Diff two emoji/sticker collections: what was added, removed or renamed.
function assetDiff(before, after, nameOf) {
  const b = before || new Map();
  const a = after || new Map();
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, item] of a) {
    const old = b.get(id);
    if (!old) added.push(nameOf(item));
    else if (nameOf(old) !== nameOf(item)) changed.push(`${nameOf(old)} → ${nameOf(item)}`);
  }
  for (const [id, item] of b) if (!a.has(id)) removed.push(nameOf(item));
  return { added, removed, changed };
}

async function logAssetDiff(app, guild, emojiKey, label, d, route) {
  const fields = [];
  if (d.added.length) fields.push({ name: 'Added', value: clip(d.added.join(', ')), inline: false });
  if (d.removed.length) fields.push({ name: 'Removed', value: clip(d.removed.join(', ')), inline: false });
  if (d.changed.length) fields.push({ name: 'Renamed', value: clip(d.changed.join(', ')), inline: false });
  if (!fields.length) return null;
  return sendLog(app, route, {
    embeds: [
      logEmbed(
        await title(app, guild, emojiKey, label),
        [...fields, { name: 'Time', value: `<t:${unix()}:F>` }],
        0x2b2d31,
        guild,
      ),
    ],
  });
}

const handlers = {
  async messageDelete(app, message) {
    if (!message.guild) return null;
    if (app.ignoreDeleted.delete(message.id)) return null; // deleted by the relay itself
    if (message.author?.bot) return null;
    const fields = [
      { name: 'Author', value: message.author ? `<@${message.author.id}> (${message.author.id})` : 'Unknown' },
      { name: 'Channel', value: `<#${message.channelId || message.channel?.id}>` },
      { name: 'Content', value: clip(message.content), inline: false },
    ];
    const files = message.attachments ? [...message.attachments.values()].map((a) => a.name || a.url) : [];
    if (files.length)
      fields.push({ name: `Attachments (${files.length})`, value: clip(files.join('\n')), inline: false });
    if (message.embeds?.length) fields.push({ name: 'Embeds', value: String(message.embeds.length), inline: true });
    if (message.stickers?.size)
      fields.push({
        name: 'Stickers',
        value: [...message.stickers.values()].map((s) => s.name).join(', '),
        inline: true,
      });
    fields.push({ name: 'Time', value: `<t:${unix()}:F>` });
    return sendLog(app, ROUTES.messageDelete, {
      embeds: [
        logEmbed(await title(app, message.guild, 'messageDelete', 'Message Deleted'), fields, 0xed4245, message.guild),
      ],
    });
  },

  // Manual bulk deletes (Discord UI, other bots). The bot's own /مسح command
  // already sends a transcript, so it marks the channel and this skips it.
  async messageBulkDelete(app, messages, channel) {
    const guild = channel?.guild;
    if (!guild) return null;
    const list = messages ? [...messages.values()] : [];
    if (!list.length) return null;
    const recent = app.recentBulkDeletes;
    const at = recent && typeof recent.get === 'function' ? recent.get(channel.id) : null;
    if (at && Date.now() - at < 15000) {
      recent.delete(channel.id);
      return null;
    }
    const authors = new Set(list.map((m) => m.author?.id).filter(Boolean));
    return sendLog(app, ROUTES.messageBulkDelete, {
      embeds: [
        logEmbed(
          await title(app, guild, 'bulkDelete', 'Messages Bulk Deleted'),
          [
            { name: 'Channel', value: `<#${channel.id}>` },
            { name: 'Messages', value: String(list.length), inline: true },
            { name: 'Authors', value: String(authors.size), inline: true },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          guild,
        ),
      ],
    });
  },

  async messageUpdate(app, oldMessage, newMessage) {
    if (!newMessage.guild || newMessage.author?.bot) return null;
    if (oldMessage.content === newMessage.content) return null;
    return sendLog(app, ROUTES.messageUpdate, {
      embeds: [
        logEmbed(
          await title(app, newMessage.guild, 'messageUpdate', 'Message Edited'),
          [
            {
              name: 'Author',
              value: newMessage.author ? `<@${newMessage.author.id}> (${newMessage.author.id})` : 'Unknown',
            },
            { name: 'Channel', value: `<#${newMessage.channelId || newMessage.channel?.id}>` },
            { name: 'Before', value: clip(oldMessage.content), inline: false },
            { name: 'After', value: clip(newMessage.content), inline: false },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xfee75c,
          newMessage.guild,
        ),
      ],
    });
  },

  async inviteCreate(app, invite) {
    const guild = invite?.guild;
    if (!guild) return null;
    rememberInvite(invite);
    const creator = invite.inviter || null;
    const channelId = invite.channel?.id || invite.channelId || null;
    const expires = Number(invite.expiresAt) || (invite.maxAge ? Date.now() + invite.maxAge * 1000 : 0);
    return sendLog(app, ROUTES.inviteCreate, {
      embeds: [
        logEmbed(
          await title(app, guild, 'invite', 'Invite Created'),
          [
            { name: 'Creator', value: creator ? `<@${creator.id}> (${creator.id})` : 'Unknown' },
            { name: 'Code', value: `discord.gg/${invite.code}` },
            { name: 'Channel', value: channelId ? `<#${channelId}>` : 'Unknown' },
            { name: 'Max Uses', value: invite.maxUses ? String(invite.maxUses) : 'Unlimited' },
            { name: 'Expires', value: expires ? `<t:${Math.floor(expires / 1000)}:f>` : 'Never' },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0x57f287,
          guild,
        ),
      ],
    });
  },

  async inviteDelete(app, invite) {
    const guild = invite?.guild;
    if (!guild) return null;
    forgetInvite(invite);
    const executor = await auditInviteDeleteExecutor(guild, invite.code);
    const channelId = invite.channel?.id || invite.channelId || null;
    const inviter = invite.inviter || null;
    return sendLog(app, ROUTES.inviteDelete, {
      embeds: [
        logEmbed(
          await title(app, guild, 'invite', 'Invite Deleted'),
          [
            { name: 'Code', value: `discord.gg/${invite.code}` },
            { name: 'Channel', value: channelId ? `<#${channelId}>` : 'Unknown' },
            { name: 'Creator', value: inviter ? `<@${inviter.id}> (${inviter.id})` : 'Unknown' },
            {
              name: 'Deleted By',
              value: executor ? `<@${executor.id}> (${executor.id})` : 'Unknown (audit log unavailable)',
            },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          guild,
        ),
      ],
    });
  },

  async inviteUsed(app, member, inviterId, code) {
    const guild = member?.guild;
    if (!guild) return null;
    return sendLog(app, ROUTES.inviteUsed, {
      embeds: [
        logEmbed(
          await title(app, guild, 'invite', 'Invite Used'),
          [
            { name: 'Member', value: `${member.user || `<@${member.id}>`} (${member.id})` },
            { name: 'Inviter', value: inviterId ? `<@${inviterId}> (${inviterId})` : 'Unknown' },
            { name: 'Code', value: code ? `discord.gg/${code}` : 'Unknown' },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0x57f287,
          guild,
        ),
      ],
    });
  },

  async guildMemberAdd(app, member) {
    if (!member.user?.bot) recordJoin(app, member.guild.id);
    const embed = logEmbed(
      await title(app, member.guild, 'memberJoin', 'Member Joined'),
      [
        { name: 'Member', value: `${member.user} (\`${member.id}\`)` },
        { name: 'Member ID', value: member.id },
        { name: 'Joined At', value: `<t:${unix()}:F>` },
        {
          name: 'Account Created',
          value: member.user?.createdTimestamp ? `<t:${Math.floor(member.user.createdTimestamp / 1000)}:f>` : 'Unknown',
        },
        { name: 'Member Count', value: String(member.guild?.memberCount ?? 'Unknown'), inline: true },
        { name: 'Time', value: `<t:${unix()}:F>` },
      ],
      0x57f287,
    );
    try {
      const url = member.user?.displayAvatarURL?.({ size: 128, forceStatic: false });
      if (url) embed.setThumbnail(url);
    } catch (_) {
      /* avatar thumbnail is best-effort */
    }
    return sendLog(app, ROUTES.guildMemberAdd, { embeds: [embed] });
  },

  async guildMemberRemove(app, member) {
    if (!member.user?.bot) recordLeave(app, member.guild.id);
    return sendLog(app, ROUTES.guildMemberRemove, {
      embeds: [
        logEmbed(
          await title(app, member.guild, 'memberLeave', 'Member Left'),
          [
            { name: 'Member', value: `<@${member.id}> (${member.id})` },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          member.guild,
        ),
      ],
    });
  },

  // Role changes on a member (de-duplicated against the role commands), plus
  // one embed for the profile-level changes (nickname, username, avatar,
  // timeout, boost) so a single event never produces a flood of logs.
  async guildMemberUpdate(app, oldMember, newMember) {
    const guild = newMember.guild || oldMember.guild;
    const out = [];
    if (oldMember.roles && newMember.roles) {
      const before = new Set(oldMember.roles.cache.keys());
      const after = new Set(newMember.roles.cache.keys());
      for (const id of after) {
        if (!before.has(id))
          out.push(
            await logRoleChange(app, {
              guild: newMember.guild,
              moderator: null,
              target: newMember,
              role: newMember.guild.roles.cache.get(id) || { id, name: id },
              action: 'add',
            }),
          );
      }
      for (const id of before) {
        if (!after.has(id))
          out.push(
            await logRoleChange(app, {
              guild: newMember.guild,
              moderator: null,
              target: newMember,
              role: oldMember.guild.roles.cache.get(id) || { id, name: id },
              action: 'remove',
            }),
          );
      }
    }

    const fields = [];
    if (oldMember.nickname !== newMember.nickname) {
      fields.push({
        name: 'Nickname',
        value: `${oldMember.nickname || '—'} → ${newMember.nickname || '—'}`,
        inline: false,
      });
    }
    if (oldMember.user?.username !== newMember.user?.username) {
      fields.push({ name: 'Username', value: `${oldMember.user.username} → ${newMember.user.username}` });
    }
    if (oldMember.user?.avatar !== newMember.user?.avatar) {
      fields.push({ name: 'Avatar', value: 'Changed' });
    }
    const beforeTimeout = oldMember.communicationDisabledUntilTimestamp || 0;
    const afterTimeout = newMember.communicationDisabledUntilTimestamp || 0;
    const timeoutChanged = beforeTimeout !== afterTimeout;
    if (timeoutChanged) {
      fields.push({
        name: 'Timeout',
        value: afterTimeout > Date.now() ? `Until <t:${Math.floor(afterTimeout / 1000)}:f>` : 'Removed',
      });
    }
    if (!oldMember.premiumSinceTimestamp && newMember.premiumSinceTimestamp)
      fields.push({ name: 'Boost', value: 'Started' });
    if (oldMember.premiumSinceTimestamp && !newMember.premiumSinceTimestamp)
      fields.push({ name: 'Boost', value: 'Ended' });

    if (fields.length && guild) {
      out.push(
        await sendLog(app, timeoutChanged ? 'moderationLogs' : 'memberLogs', {
          embeds: [
            logEmbed(
              await title(app, guild, timeoutChanged ? 'timeout' : 'memberUpdate', 'Member Updated'),
              [
                { name: 'Member', value: `<@${newMember.id}> (${newMember.id})` },
                ...fields,
                { name: 'Time', value: `<t:${unix()}:F>` },
              ],
              timeoutChanged ? 0xfee75c : 0x2b2d31,
              guild,
            ),
          ],
        }),
      );
    }
    return out;
  },

  async roleCreate(app, role) {
    scheduleSnapshot(app, role.guild);
    return sendLog(app, ROUTES.roleCreate, {
      embeds: [
        logEmbed(
          await title(app, role.guild, 'server', 'Role Created'),
          [
            { name: 'Role', value: `<@&${role.id}> (${role.name})` },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0x57f287,
          role.guild,
        ),
      ],
    });
  },
  async roleDelete(app, role) {
    scheduleSnapshot(app, role.guild);
    return sendLog(app, ROUTES.roleDelete, {
      embeds: [
        logEmbed(
          await title(app, role.guild, 'server', 'Role Deleted'),
          [
            { name: 'Role', value: `${role.name} (${role.id})` },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          role.guild,
        ),
      ],
    });
  },
  async roleUpdate(app, oldRole, newRole) {
    scheduleSnapshot(app, newRole.guild || oldRole.guild);
    const changes = [];
    if (oldRole.name !== newRole.name)
      changes.push({ name: 'Name', value: `${oldRole.name} → ${newRole.name}`, inline: false });
    if (oldRole.color !== newRole.color) changes.push({ name: 'Color', value: `${oldRole.color} → ${newRole.color}` });
    if (String(oldRole.permissions?.bitfield) !== String(newRole.permissions?.bitfield))
      changes.push({ name: 'Permissions', value: 'Changed' });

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
        // Anti-nuke extension: while beast mode is on, the executor of an
        // unauthorized Administrator grant is punished instead of only being
        // logged. Beast mode is off by default, so this is a no-op normally.
        if (gained && executor && executor.id !== app.client?.user?.id) {
          try {
            await app.security?.onAdminGrant?.(newRole.guild, executor);
          } catch (err) {
            warn('security', 'beast mode admin-grant hook failed', err);
          }
        }
        let action = 'تم تسجيل المخالفة — تتم المراجعة يدويًا';
        if (gained && typeof newRole.setPermissions === 'function') {
          try {
            await newRole.setPermissions(
              oldRole.permissions.bitfield,
              'Glory protection: unauthorized Administrator grant reverted',
            );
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
            logEmbed(
              'Administrator Protection',
              [
                {
                  name: 'المسؤول عن التغيير',
                  value: executor ? `<@${executor.id}> (${executor.id})` : 'غير معروف من Audit Log',
                },
                { name: 'الرتبة', value: `<@&${newRole.id}> (${newRole.name})` },
                {
                  name: 'نوع المخالفة',
                  value: gained ? 'منح صلاحية Administrator' : 'سحب صلاحية Administrator',
                  inline: false,
                },
                { name: 'الإجراء الذي تم اتخاذه', value: action, inline: false },
                ...changes,
                { name: 'التاريخ والوقت', value: `<t:${unix()}:F>` },
              ],
              0xed4245,
              newRole.guild,
            ),
          ],
        });
      }
    }

    if (!changes.length) return null;
    return sendLog(app, ROUTES.roleUpdate, {
      embeds: [
        logEmbed(
          await title(app, newRole.guild, 'server', 'Role Updated'),
          [{ name: 'Role', value: `<@&${newRole.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }],
          0x2b2d31,
          newRole.guild,
        ),
      ],
    });
  },

  async channelCreate(app, channel) {
    if (!channel.guild) return null;
    scheduleSnapshot(app, channel.guild);
    return sendLog(app, ROUTES.channelCreate, {
      embeds: [
        logEmbed(
          await title(app, channel.guild, 'channel', 'Channel Created'),
          [
            { name: 'Channel', value: `<#${channel.id}> (${channel.name})` },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0x57f287,
          channel.guild,
        ),
      ],
    });
  },
  async channelDelete(app, channel) {
    if (!channel.guild) return null;
    // Ticket channels have their own ticket logs; don't duplicate as "channel deleted".
    if (app.tickets?.get?.(channel.id)) return null;
    scheduleSnapshot(app, channel.guild);
    return sendLog(app, ROUTES.channelDelete, {
      embeds: [
        logEmbed(
          await title(app, channel.guild, 'channel', 'Channel Deleted'),
          [
            { name: 'Channel', value: `${channel.name} (${channel.id})` },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          channel.guild,
        ),
      ],
    });
  },
  async channelUpdate(app, oldCh, newCh) {
    if (!newCh.guild) return null;
    scheduleSnapshot(app, newCh.guild);
    const changes = [];
    if (oldCh.name !== newCh.name)
      changes.push({ name: 'Name', value: `${oldCh.name} → ${newCh.name}`, inline: false });
    if (oldCh.topic !== newCh.topic)
      changes.push({ name: 'Topic', value: `${clip(oldCh.topic, 200)} → ${clip(newCh.topic, 200)}`, inline: false });
    if (!changes.length) return null;
    return sendLog(app, ROUTES.channelUpdate, {
      embeds: [
        logEmbed(
          await title(app, newCh.guild, 'channel', 'Channel Updated'),
          [{ name: 'Channel', value: `<#${newCh.id}>` }, ...changes, { name: 'Time', value: `<t:${unix()}:F>` }],
          0x2b2d31,
          newCh.guild,
        ),
      ],
    });
  },

  async guildUpdate(app, oldGuild, newGuild) {
    scheduleSnapshot(app, newGuild);
    const changes = [];
    const files = [];
    if (oldGuild.name !== newGuild.name)
      changes.push({ name: 'Name', value: `${oldGuild.name} → ${newGuild.name}`, inline: false });
    if (oldGuild.icon !== newGuild.icon) {
      changes.push({
        name: 'Icon',
        value: oldGuild.icon ? 'Server icon changed (old icon attached).' : 'Server icon set/changed.',
        inline: false,
      });
      try {
        const oldIconUrl =
          typeof oldGuild.iconURL === 'function'
            ? oldGuild.iconURL({ extension: 'png', size: 1024, forceStatic: false })
            : null;
        if (oldIconUrl) {
          const res = await fetch(oldIconUrl);
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            const ext = oldIconUrl.includes('.gif') ? 'gif' : oldIconUrl.includes('.webp') ? 'webp' : 'png';
            files.push({ attachment: buf, name: `old-server-icon.${ext}` });
          }
        }
      } catch (_) {
        /* old icon is best-effort */
      }
    }
    if (!changes.length) return null;
    const payload = {
      embeds: [
        logEmbed(
          await title(app, newGuild, 'server', 'Server Updated'),
          [...changes, { name: 'Time', value: `<t:${unix()}:F>` }],
          0x2b2d31,
          newGuild,
        ),
      ],
    };
    if (files.length) payload.files = files;
    return sendLog(app, ROUTES.guildUpdate, payload);
  },

  // Emojis and stickers share the same shape: compare the two collections and
  // report only what changed.
  async guildEmojisUpdate(app, oldEmojis, newEmojis) {
    const guild = [...(newEmojis?.values?.() || [])][0]?.guild || [...(oldEmojis?.values?.() || [])][0]?.guild || null;
    const d = assetDiff(oldEmojis, newEmojis, (x) => x.name);
    return logAssetDiff(app, guild, 'server', 'Server Emojis Updated', d, ROUTES.guildEmojisUpdate);
  },

  async guildStickersUpdate(app, oldStickers, newStickers) {
    const guild =
      [...(newStickers?.values?.() || [])][0]?.guild || [...(oldStickers?.values?.() || [])][0]?.guild || null;
    const d = assetDiff(oldStickers, newStickers, (x) => x.name);
    return logAssetDiff(app, guild, 'server', 'Server Stickers Updated', d, ROUTES.guildStickersUpdate);
  },

  // Voice join/leave/move, plus mute/deafen/stream/camera changes in the same
  // channel (one embed, only the flags that actually changed).
  async voiceStateUpdate(app, oldState, newState) {
    const guild = (newState && newState.guild) || (oldState && oldState.guild);
    const member = (newState && newState.member) || (oldState && oldState.member);
    if (!guild || !member || member.user?.bot) return null;
    const fromId = oldState?.channelId || null;
    const toId = newState?.channelId || null;
    if (fromId === toId) {
      const flags = [
        ['Server Mute', oldState?.serverMute, newState?.serverMute],
        ['Server Deafen', oldState?.serverDeaf, newState?.serverDeaf],
        ['Self Mute', oldState?.selfMute, newState?.selfMute],
        ['Self Deafen', oldState?.selfDeaf, newState?.selfDeaf],
        ['Streaming', oldState?.streaming, newState?.streaming],
        ['Camera', oldState?.selfVideo, newState?.selfVideo],
      ].filter(([, before, after]) => Boolean(before) !== Boolean(after));
      if (!flags.length) return null;
      return sendLog(app, ROUTES.voiceStateUpdate, {
        embeds: [
          logEmbed(
            await title(app, guild, 'voice', 'Voice State Updated'),
            [
              { name: 'Member', value: `<@${member.id}> (${member.id})` },
              { name: 'Channel', value: toId ? `<#${toId}>` : '—' },
              ...flags.map(([name, , after]) => ({ name, value: after ? 'On' : 'Off', inline: true })),
              { name: 'Time', value: `<t:${unix()}:F>` },
            ],
            0x2b2d31,
            guild,
          ),
        ],
      });
    }
    const nameOf = (id) => (id ? guild.channels.cache.get(id)?.name || id : '—');
    const action = !fromId ? 'Voice Joined' : !toId ? 'Voice Left' : 'Voice Moved';
    return sendLog(app, ROUTES.voiceStateUpdate, {
      embeds: [
        logEmbed(
          await title(app, guild, 'voice', action),
          [
            { name: 'Member', value: `<@${member.id}> (${member.id})` },
            { name: 'From', value: fromId ? `<#${fromId}> (${nameOf(fromId)})` : '—' },
            { name: 'To', value: toId ? `<#${toId}> (${nameOf(toId)})` : '—' },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          !toId ? 0xed4245 : 0x57f287,
          guild,
        ),
      ],
    });
  },

  async guildBanAdd(app, ban) {
    const executor = await auditExecutor(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
    return sendLog(app, ROUTES.guildBanAdd, {
      embeds: [
        logEmbed(
          await title(app, ban.guild, 'ban', 'Member Banned'),
          [
            { name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` },
            {
              name: 'Moderator',
              value: executor ? `<@${executor.id}> (${executor.id})` : 'Unknown (audit log unavailable)',
              inline: false,
            },
            { name: 'Reason', value: ban.reason || 'No reason provided', inline: false },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0xed4245,
          ban.guild,
        ),
      ],
    });
  },
  async guildBanRemove(app, ban) {
    const executor = await auditExecutor(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
    return sendLog(app, ROUTES.guildBanRemove, {
      embeds: [
        logEmbed(
          await title(app, ban.guild, 'unban', 'Member Unbanned'),
          [
            { name: 'User', value: `<@${ban.user.id}> (${ban.user.id})` },
            {
              name: 'Moderator',
              value: executor ? `<@${executor.id}> (${executor.id})` : 'Unknown (audit log unavailable)',
              inline: false,
            },
            { name: 'Time', value: `<t:${unix()}:F>` },
          ],
          0x57f287,
          ban.guild,
        ),
      ],
    });
  },
};

module.exports = { ROUTES, handlers };
