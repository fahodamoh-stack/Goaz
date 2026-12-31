'use strict';

const { AuditLogEvent } = require('discord.js');
const { emit, enabled } = require('./dispatch');
const { recordJoin, recordLeave } = require('../systems/stats');
const { rememberInvite, forgetInvite } = require('../systems/invites');
const { scheduleSnapshot } = require('../systems/backup');
const { sendLog, logEmbed } = require('./logger');
const { warn } = require('../utils/errors');

// Every Discord event the bot logs. Each handler reads the change, then calls
// dispatch.emit(eventId, ctx) - the only place that decides whether the line is
// written and where. The legacy route map is kept so old callers (tickets,
// protection, bad words) and the old /logs keys keep resolving.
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

const ADMIN_BIT = 1n << 3n;
const recentReverts = new Map();

const unix = () => Math.floor(Date.now() / 1000);
const clip = (s, n = 900) => (s === undefined || s === null || s === '' ? '(empty)' : String(s).slice(0, n));
const nameOf = (id) => id || '—';

function bitsOf(role) {
  try {
    return BigInt(role?.permissions?.bitfield ?? 0);
  } catch (_) {
    return 0n;
  }
}

async function auditEntry(guild, type, match) {
  if (!guild || typeof guild.fetchAuditLogs !== 'function') return null;
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 6 });
    const entries = [...(logs?.entries?.values?.() || logs?.entries || [])];
    if (typeof match === 'function') return entries.find(match) || null;
    return entries[0] || null;
  } catch (_) {
    return null;
  }
}

async function auditExecutor(guild, type, targetId) {
  const entry = await auditEntry(guild, type, (e) => String(e.target?.id) === String(targetId));
  return entry?.executor || null;
}

// ----- members -------------------------------------------------------------

async function guildMemberAdd(app, member) {
  const guild = member.guild;
  if (!member.user?.bot) recordJoin(app, guild.id);
  return emit(app, member.user?.bot ? 'botAdded' : 'memberJoin', {
    guild,
    member,
    channel: null,
    changes: [
      { name: 'account created', value: `<t:${Math.floor((member.user?.createdTimestamp || Date.now()) / 1000)}:f>` },
      { name: 'member count', value: String(guild?.memberCount ?? '—') },
    ],
  });
}

async function guildMemberRemove(app, member) {
  const guild = member?.guild;
  if (!guild) return null;
  if (!member.user?.bot) recordLeave(app, guild.id);
  if (member.user?.bot) return emit(app, 'botRemoved', { guild, member });
  const prune = await auditEntry(guild, AuditLogEvent.MemberPrune, (e) => String(e.target?.id) === String(member.id));
  if (prune) {
    return emit(app, 'membersPruned', {
      guild,
      member,
      moderator: prune.executor || null,
      changes: [{ name: 'reason', value: clip(prune.reason || 'inactive', 200) }],
    });
  }
  return emit(app, 'memberLeave', { guild, member });
}

async function guildMemberUpdate(app, oldMember, newMember) {
  const guild = newMember.guild || oldMember.guild;
  if (!guild) return null;
  const out = [];
  const id = newMember.id || oldMember.id;
  const member = { id, user: newMember.user || oldMember.user, guild };

  if (oldMember.roles && newMember.roles) {
    const before = new Set(oldMember.roles.cache.keys());
    const after = new Set(newMember.roles.cache.keys());
    for (const roleId of after) {
      if (before.has(roleId)) continue;
      const role = guild.roles.cache.get(roleId);
      out.push(
        await emit(app, 'roleGiven', {
          guild,
          member,
          changes: [{ name: 'role', value: `<@&${roleId}>${role ? ` (${role.name})` : ''}` }],
        }),
      );
    }
    for (const roleId of before) {
      if (after.has(roleId)) continue;
      const role = guild.roles.cache.get(roleId);
      out.push(
        await emit(app, 'roleTaken', {
          guild,
          member,
          changes: [{ name: 'role', value: `<@&${roleId}>${role ? ` (${role.name})` : ''}` }],
        }),
      );
    }
  }

  if (oldMember.nickname !== newMember.nickname) {
    out.push(
      await emit(app, 'nicknameUpdate', {
        guild,
        member,
        changes: [{ name: 'nickname', before: oldMember.nickname || '—', after: newMember.nickname || '—' }],
      }),
    );
  }
  if (oldMember.user?.avatar !== newMember.user?.avatar) {
    out.push(await emit(app, 'serverAvatar', { guild, member, changes: [{ name: 'avatar', value: 'changed' }] }));
  }

  const beforeTimeout = oldMember.communicationDisabledUntilTimestamp || 0;
  const afterTimeout = newMember.communicationDisabledUntilTimestamp || 0;
  if (beforeTimeout !== afterTimeout) {
    if (afterTimeout > Date.now()) {
      out.push(
        await emit(app, 'timeout', {
          guild,
          member,
          changes: [{ name: 'until', value: `<t:${Math.floor(afterTimeout / 1000)}:f>` }],
        }),
      );
    } else {
      out.push(await emit(app, 'timeoutRemoved', { guild, member }));
    }
  }

  if (!oldMember.premiumSinceTimestamp && newMember.premiumSinceTimestamp) {
    out.push(await emit(app, 'serverBoost', { guild, member }));
  }
  if (oldMember.premiumSinceTimestamp && !newMember.premiumSinceTimestamp) {
    out.push(await emit(app, 'serverBoostRemoved', { guild, member }));
  }
  return out;
}

// ----- roles ---------------------------------------------------------------

async function roleCreate(app, role) {
  scheduleSnapshot(app, role.guild);
  return emit(app, 'roleCreate', {
    guild: role.guild,
    changes: [
      { name: 'role', value: `<@&${role.id}> (${role.name})` },
      {
        name: 'color',
        value: `#${Number(role.color || 0)
          .toString(16)
          .padStart(6, '0')}`,
      },
    ],
  });
}

async function roleDelete(app, role) {
  scheduleSnapshot(app, role.guild);
  const executor = await auditExecutor(role.guild, AuditLogEvent.RoleDelete, role.id);
  return emit(app, 'roleDelete', {
    guild: role.guild,
    moderator: executor,
    changes: [{ name: 'role', value: `${role.name} (${role.id})` }],
  });
}

async function roleUpdate(app, oldRole, newRole) {
  const guild = newRole.guild || oldRole.guild;
  scheduleSnapshot(app, guild);
  const out = [];
  const changes = [];
  if (oldRole.name !== newRole.name) changes.push({ name: 'name', before: oldRole.name, after: newRole.name });
  if (oldRole.color !== newRole.color) {
    const hex = (c) =>
      `#${Number(c || 0)
        .toString(16)
        .padStart(6, '0')}`;
    changes.push({ name: 'color', before: hex(oldRole.color), after: hex(newRole.color) });
  }
  if (oldRole.icon !== newRole.icon) changes.push({ name: 'icon', value: 'changed' });

  // Administrator grant/removal keeps its own protection card and revert.
  const oldBits = bitsOf(oldRole);
  const newBits = bitsOf(newRole);
  const gained = (oldBits & ADMIN_BIT) === 0n && (newBits & ADMIN_BIT) !== 0n;
  const lost = (oldBits & ADMIN_BIT) !== 0n && (newBits & ADMIN_BIT) === 0n;
  if (gained || lost) {
    const revert = recentReverts.get(newRole.id);
    const isOurRevert = revert && Date.now() < revert.until && revert.bits === String(newBits);
    if (!isOurRevert) {
      const executor = await auditExecutor(guild, AuditLogEvent.RoleUpdate, newRole.id);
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
      } else if (!lost) {
        action = 'تم تسجيل سحب صلاحية Administrator — تتم المراجعة يدويًا';
      }
      out.push(
        await sendLog(app, 'protectionLogs', {
          embeds: [
            logEmbed(
              'Administrator Protection',
              [
                {
                  name: 'المسؤول عن التغيير',
                  value: executor ? `<@${executor.id}> (${executor.id})` : 'غير معروف من Audit Log',
                },
                { name: 'الرتبة', value: `<@&${newRole.id}> (${newRole.name})` },
                { name: 'نوع المخالفة', value: gained ? 'منح صلاحية Administrator' : 'سحب صلاحية Administrator' },
                { name: 'الإجراء الذي تم اتخاذه', value: action },
                { name: 'التاريخ والوقت', value: `<t:${unix()}:F>` },
              ],
              0xed4245,
              guild,
            ),
          ],
        }),
      );
      return out;
    }
  }

  if (String(oldRole.permissions?.bitfield) !== String(newRole.permissions?.bitfield)) {
    out.push(
      await emit(app, 'rolePermissions', {
        guild,
        changes: [
          { name: 'role', value: `<@&${newRole.id}> (${newRole.name})` },
          { name: 'permissions', before: String(oldBits), after: String(newBits) },
        ],
      }),
    );
  }
  if (changes.length) {
    out.push(
      await emit(app, 'roleUpdate', {
        guild,
        changes: [{ name: 'role', value: `<@&${newRole.id}> (${newRole.name})` }, ...changes],
      }),
    );
  }
  return out;
}

// ----- channels ------------------------------------------------------------

function overwriteSummary(channel) {
  const cache = channel?.permissionOverwrites?.cache;
  if (!cache || typeof cache.values !== 'function') return [];
  return [...cache.values()].map((o) => ({
    id: String(o.id),
    allow: String(o.allow?.bitfield ?? 0),
    deny: String(o.deny?.bitfield ?? 0),
  }));
}

async function channelCreate(app, channel) {
  if (!channel.guild) return null;
  scheduleSnapshot(app, channel.guild);
  return emit(app, 'channelCreate', {
    guild: channel.guild,
    channel,
    changes: [
      { name: 'name', value: channel.name || '—' },
      { name: 'type', value: String(channel.type ?? '') },
    ],
  });
}

async function channelDelete(app, channel) {
  if (!channel.guild) return null;
  if (app.tickets?.get?.(channel.id)) return null;
  scheduleSnapshot(app, channel.guild);
  const executor = await auditExecutor(channel.guild, AuditLogEvent.ChannelDelete, channel.id);
  return emit(app, 'channelDelete', {
    guild: channel.guild,
    moderator: executor,
    changes: [{ name: 'name', value: `${channel.name} (${channel.id})` }],
  });
}

async function channelUpdate(app, oldCh, newCh) {
  const guild = newCh.guild || oldCh.guild;
  if (!guild) return null;
  scheduleSnapshot(app, guild);
  const out = [];
  const changes = [];
  if (oldCh.name !== newCh.name) changes.push({ name: 'name', before: oldCh.name, after: newCh.name });
  if (oldCh.topic !== newCh.topic) {
    changes.push({ name: 'topic', before: clip(oldCh.topic, 300), after: clip(newCh.topic, 300) });
  }
  if (oldCh.nsfw !== newCh.nsfw) changes.push({ name: 'age restricted', before: oldCh.nsfw, after: newCh.nsfw });
  if (oldCh.position !== newCh.position) {
    out.push(
      await emit(app, 'channelsReordered', {
        guild,
        channel: newCh,
        changes: [{ name: 'position', before: String(oldCh.position), after: String(newCh.position) }],
      }),
    );
  }
  const before = overwriteSummary(oldCh);
  const after = overwriteSummary(newCh);
  const beforeById = new Map(before.map((o) => [o.id, o]));
  const afterById = new Map(after.map((o) => [o.id, o]));
  const permChanges = [];
  for (const [id, o] of afterById) {
    const old = beforeById.get(id);
    if (!old) permChanges.push({ name: 'added', value: `<@${id}> allow ${o.allow} deny ${o.deny}` });
    else if (old.allow !== o.allow || old.deny !== o.deny) {
      permChanges.push({ name: 'updated', value: `<@${id}> allow ${old.allow}→${o.allow} deny ${old.deny}→${o.deny}` });
    }
  }
  for (const [id] of beforeById) {
    if (!afterById.has(id)) permChanges.push({ name: 'removed', value: `<@${id}>` });
  }
  if (permChanges.length) {
    out.push(
      await emit(app, 'channelPermissions', {
        guild,
        channel: newCh,
        changes: permChanges,
      }),
    );
  }
  if (changes.length) out.push(await emit(app, 'channelUpdate', { guild, channel: newCh, changes }));
  return out;
}

async function channelPinsUpdate(app, channel) {
  const guild = channel?.guild;
  if (!guild) return null;
  return emit(app, 'messagePinned', { guild, channel });
}

// ----- server --------------------------------------------------------------

async function guildUpdate(app, oldGuild, newGuild) {
  scheduleSnapshot(app, newGuild);
  const out = [];
  const changes = [];
  if (oldGuild.name !== newGuild.name) changes.push({ name: 'name', before: oldGuild.name, after: newGuild.name });
  if (changes.length) out.push(await emit(app, 'serverUpdate', { guild: newGuild, changes }));

  if (oldGuild.icon !== newGuild.icon) {
    const files = [];
    try {
      const oldIconUrl =
        typeof oldGuild.iconURL === 'function'
          ? oldGuild.iconURL({ extension: 'png', size: 1024, forceStatic: false })
          : null;
      if (oldIconUrl && typeof app.fetchBuffer === 'function') {
        const buf = await app.fetchBuffer(oldIconUrl);
        if (buf) {
          const ext = oldIconUrl.includes('.gif') ? 'gif' : oldIconUrl.includes('.webp') ? 'webp' : 'png';
          files.push({ attachment: buf, name: `old-server-icon.${ext}` });
        }
      }
    } catch (_) {
      /* the old icon is best effort */
    }
    out.push(await emit(app, 'serverIcon', { guild: newGuild, changes: [{ name: 'icon', value: 'changed' }], files }));
  }
  if (oldGuild.banner !== newGuild.banner) {
    out.push(await emit(app, 'serverBanner', { guild: newGuild, changes: [{ name: 'banner', value: 'changed' }] }));
  }
  return out;
}

function assetDiff(before, after, nameOfItem) {
  const b = before || new Map();
  const a = after || new Map();
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, item] of a) {
    const old = b.get(id);
    if (!old) added.push({ id, item });
    else if (nameOfItem(old) !== nameOfItem(item)) changed.push({ id, item, old });
  }
  for (const [id, item] of b) if (!a.has(id)) removed.push({ id, item });
  return { added, removed, changed };
}

function guildOf(collection) {
  return [...(collection?.values?.() || [])][0]?.guild || null;
}

async function logAssetDiff(app, guild, ids, d, nameOfItem) {
  const out = [];
  for (const { item } of d.added) {
    out.push(await emit(app, ids.create, { guild, changes: [{ name: ids.label, value: nameOfItem(item) }] }));
  }
  for (const { item } of d.removed) {
    out.push(await emit(app, ids.delete, { guild, changes: [{ name: ids.label, value: nameOfItem(item) }] }));
  }
  for (const { item, old } of d.changed) {
    out.push(
      await emit(app, ids.update, {
        guild,
        changes: [{ name: ids.label, before: nameOfItem(old), after: nameOfItem(item) }],
      }),
    );
  }
  return out;
}

async function guildEmojisUpdate(app, oldEmojis, newEmojis) {
  const guild = guildOf(newEmojis) || guildOf(oldEmojis);
  if (!guild) return null;
  const d = assetDiff(oldEmojis, newEmojis, (x) => x.name);
  return logAssetDiff(
    app,
    guild,
    { create: 'emojiCreate', delete: 'emojiDelete', update: 'emojiUpdate', label: 'emoji' },
    d,
    (x) => x.name,
  );
}

async function guildStickersUpdate(app, oldStickers, newStickers) {
  const guild = guildOf(newStickers) || guildOf(oldStickers);
  if (!guild) return null;
  const d = assetDiff(oldStickers, newStickers, (x) => x.name);
  return logAssetDiff(
    app,
    guild,
    { create: 'stickerCreate', delete: 'stickerDelete', update: 'stickerUpdate', label: 'sticker' },
    d,
    (x) => x.name,
  );
}

async function guildSoundboardSoundCreate(app, sound) {
  return emit(app, 'soundboardAdd', {
    guild: sound.guild,
    changes: [{ name: 'sound', value: sound.name || sound.id }],
  });
}

async function guildSoundboardSoundDelete(app, sound) {
  return emit(app, 'soundboardDelete', {
    guild: sound.guild,
    changes: [{ name: 'sound', value: sound.name || sound.id }],
  });
}

async function guildSoundboardSoundUpdate(app, oldSound, newSound) {
  return emit(app, 'soundboardUpdate', {
    guild: newSound.guild || oldSound.guild,
    changes: [{ name: 'sound', before: oldSound.name, after: newSound.name }],
  });
}

// ----- voice ---------------------------------------------------------------

const VOICE_FLAGS = [
  ['serverMute', 'server mute', (s) => s.serverMute],
  ['serverUnmute', 'server mute', (s) => s.serverMute],
  ['serverDeafen', 'server deafen', (s) => s.serverDeaf],
  ['serverUndeafen', 'server deafen', (s) => s.serverDeaf],
  ['streamStart', 'stream', (s) => s.streaming],
  ['streamStop', 'stream', (s) => s.streaming],
  ['videoStart', 'video', (s) => s.selfVideo],
  ['videoStop', 'video', (s) => s.selfVideo],
];

async function voiceStateUpdate(app, oldState, newState) {
  const guild = newState?.guild || oldState?.guild;
  const member = newState?.member || oldState?.member;
  if (!guild || !member || member.user?.bot) return null;
  const fromId = oldState?.channelId || null;
  const toId = newState?.channelId || null;
  const out = [];

  if (fromId !== toId) {
    if (!fromId && toId) {
      out.push(await emit(app, 'voiceJoin', { guild, member, channel: { id: toId } }));
    } else if (fromId && !toId) {
      const kick = await auditEntry(
        guild,
        AuditLogEvent.MemberDisconnect,
        (e) => String(e.target?.id) === String(member.id),
      );
      out.push(
        await emit(app, kick ? 'voiceDisconnect' : 'voiceLeave', {
          guild,
          member,
          channel: { id: fromId },
          moderator: kick?.executor || null,
        }),
      );
    } else {
      out.push(
        await emit(app, 'voiceMove', {
          guild,
          member,
          channel: { id: toId },
          changes: [{ name: 'from', value: `<#${fromId}>` }],
        }),
      );
    }
  }

  const flags = [];
  for (const [id, label, read] of VOICE_FLAGS) {
    const before = Boolean(read(oldState || {}));
    const after = Boolean(read(newState || {}));
    if (before === after) continue;
    const on = after;
    if (id.endsWith('Start') || id.endsWith('Stop') || id === 'serverMute' || id === 'serverDeafen') {
      if (!on) continue;
      flags.push({ id, label });
    } else if (!on) {
      flags.push({ id, label });
    }
  }
  for (const flag of flags) {
    out.push(await emit(app, flag.id, { guild, member, channel: toId ? { id: toId } : null }));
  }
  return out;
}

async function stageInstanceCreate(app, stage) {
  return emit(app, 'stageStarted', {
    guild: stage.guild,
    channel: stage.channel || (stage.channelId ? { id: stage.channelId } : null),
    changes: [{ name: 'topic', value: clip(stage.topic || '—', 200) }],
  });
}

async function stageInstanceDelete(app, stage) {
  return emit(app, 'stageEnded', {
    guild: stage.guild,
    channel: stage.channel || (stage.channelId ? { id: stage.channelId } : null),
    changes: [{ name: 'topic', value: clip(stage.topic || '—', 200) }],
  });
}

async function stageInstanceUpdate(app, oldStage, newStage) {
  const changes = [];
  if (oldStage.topic !== newStage.topic) changes.push({ name: 'topic', before: oldStage.topic, after: newStage.topic });
  if (!changes.length) return null;
  return emit(app, 'stageUpdated', {
    guild: newStage.guild,
    channel: newStage.channel || (newStage.channelId ? { id: newStage.channelId } : null),
    changes,
  });
}

// ----- messages ------------------------------------------------------------

async function messageDelete(app, message) {
  const guild = message?.guild;
  if (!guild) return null;
  if (app.ignoreDeleted?.delete?.(message.id)) return null;
  if (message.author?.bot) return null;
  const inThread = Boolean(message.channel?.isThread?.());
  const out = [];
  const files = message.attachments ? [...message.attachments.values()].map((a) => a.name || a.url) : [];
  out.push(
    await emit(app, inThread ? 'threadMessageDelete' : 'messageDelete', {
      guild,
      member: message.member || null,
      user: message.author || null,
      channel: message.channel || { id: message.channelId },
      changes: [
        { name: 'content', value: clip(message.content) },
        ...(files.length ? [{ name: 'attachments', value: clip(files.join(', ')) }] : []),
      ],
    }),
  );
  if (files.length) {
    out.push(
      await emit(app, 'attachmentDelete', {
        guild,
        user: message.author || null,
        channel: message.channel || { id: message.channelId },
        changes: [{ name: 'files', value: clip(files.join(', ')) }],
      }),
    );
  }
  if (message.poll) {
    out.push(
      await emit(app, 'pollDeleted', {
        guild,
        user: message.author || null,
        channel: message.channel || { id: message.channelId },
        changes: [{ name: 'question', value: clip(message.poll?.question?.text || '—', 200) }],
      }),
    );
  }
  return out;
}

async function messageBulkDelete(app, messages, channel) {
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
  return emit(app, 'messageBulkDelete', {
    guild,
    channel,
    changes: [
      { name: 'messages', value: String(list.length) },
      { name: 'authors', value: String(authors.size) },
    ],
  });
}

async function messageUpdate(app, oldMessage, newMessage) {
  const guild = newMessage?.guild;
  if (!guild || newMessage.author?.bot) return null;
  if (oldMessage.content === newMessage.content) return null;
  const inThread = Boolean(newMessage.channel?.isThread?.());
  return emit(app, inThread ? 'threadMessageEdit' : 'messageEdit', {
    guild,
    member: newMessage.member || null,
    user: newMessage.author || null,
    channel: newMessage.channel || { id: newMessage.channelId },
    changes: [
      { name: 'before', value: clip(oldMessage.content) },
      { name: 'after', value: clip(newMessage.content) },
    ],
  });
}

async function messageReactionRemove(app, reaction, user) {
  const guild = reaction?.message?.guild;
  if (!guild || user?.bot) return null;
  return emit(app, 'reactionRemoved', {
    guild,
    user,
    channel: reaction.message.channel || { id: reaction.message.channelId },
    changes: [{ name: 'reaction', value: String(reaction.emoji?.name || reaction.emoji || '—') }],
  });
}

async function messageReactionRemoveEmoji(app, reaction) {
  const guild = reaction?.message?.guild;
  if (!guild) return null;
  return emit(app, 'reactionsCleared', {
    guild,
    channel: reaction.message.channel || { id: reaction.message.channelId },
    changes: [{ name: 'reaction', value: String(reaction.emoji?.name || reaction.emoji || '—') }],
  });
}

async function threadCreate(app, thread, newlyCreated) {
  if (newlyCreated === false) return null;
  return emit(app, 'threadCreate', {
    guild: thread.guild,
    channel: thread.parent || null,
    changes: [{ name: 'thread', value: `<#${thread.id}> (${thread.name || '—'})` }],
  });
}

async function threadDelete(app, thread) {
  return emit(app, 'threadDelete', {
    guild: thread.guild,
    channel: thread.parent || null,
    changes: [{ name: 'thread', value: `${thread.name || '—'} (${thread.id})` }],
  });
}

async function threadUpdate(app, oldThread, newThread) {
  const guild = newThread.guild || oldThread.guild;
  if (!guild) return null;
  const out = [];
  const changes = [];
  if (oldThread.name !== newThread.name) changes.push({ name: 'name', before: oldThread.name, after: newThread.name });
  if (changes.length) {
    out.push(
      await emit(app, 'threadUpdate', {
        guild,
        channel: newThread.parent || null,
        changes: [{ name: 'thread', value: `<#${newThread.id}>` }, ...changes],
      }),
    );
  }
  if (!oldThread.archived && newThread.archived) {
    out.push(await emit(app, 'threadClosed', { guild, changes: [{ name: 'thread', value: `<#${newThread.id}>` }] }));
  }
  if (oldThread.archived && !newThread.archived) {
    out.push(await emit(app, 'threadReopened', { guild, changes: [{ name: 'thread', value: `<#${newThread.id}>` }] }));
  }
  if (!oldThread.locked && newThread.locked) {
    out.push(await emit(app, 'threadLocked', { guild, changes: [{ name: 'thread', value: `<#${newThread.id}>` }] }));
  }
  if (oldThread.locked && !newThread.locked) {
    out.push(await emit(app, 'threadUnlocked', { guild, changes: [{ name: 'thread', value: `<#${newThread.id}>` }] }));
  }
  return out;
}

async function threadMembersUpdate(app, oldMembers, newMembers) {
  const guild = newMembers?.guild || oldMembers?.guild;
  if (!guild) return null;
  const before = new Set((oldMembers?.members ? [...oldMembers.members.keys()] : []).map(String));
  const after = new Set((newMembers?.members ? [...newMembers.members.keys()] : []).map(String));
  const thread = newMembers?.thread || oldMembers?.thread || { id: newMembers?.id || oldMembers?.id };
  const out = [];
  for (const id of after) {
    if (before.has(id)) continue;
    out.push(
      await emit(app, 'threadMemberJoin', {
        guild,
        user: { id },
        changes: [{ name: 'thread', value: `<#${thread.id}>` }],
      }),
    );
  }
  for (const id of before) {
    if (after.has(id)) continue;
    out.push(
      await emit(app, 'threadMemberLeave', {
        guild,
        user: { id },
        changes: [{ name: 'thread', value: `<#${thread.id}>` }],
      }),
    );
  }
  return out;
}

async function autoModerationActionExecution(app, execution) {
  const guild = execution?.guild;
  if (!guild) return null;
  return emit(app, 'automodBlocked', {
    guild,
    user: execution.user || { id: execution.userId },
    channel: execution.channel || (execution.channelId ? { id: execution.channelId } : null),
    changes: [
      { name: 'rule', value: clip(execution.ruleTriggerType || execution.ruleId || '—', 120) },
      ...(execution.content ? [{ name: 'content', value: clip(execution.content) }] : []),
    ],
  });
}

async function autoModerationRuleCreate(app, rule) {
  return emit(app, 'automodRuleCreate', {
    guild: rule.guild,
    changes: [
      { name: 'rule', value: clip(rule.name || rule.id, 200) },
      { name: 'trigger', value: String(rule.triggerType ?? '') },
    ],
  });
}

async function autoModerationRuleDelete(app, rule) {
  return emit(app, 'automodRuleDelete', {
    guild: rule.guild,
    changes: [{ name: 'rule', value: clip(rule.name || rule.id, 200) }],
  });
}

async function autoModerationRuleUpdate(app, oldRule, newRule) {
  const guild = newRule.guild || oldRule.guild;
  const changes = [];
  if (oldRule.name !== newRule.name) changes.push({ name: 'name', before: oldRule.name, after: newRule.name });
  if (Boolean(oldRule.enabled) !== Boolean(newRule.enabled)) {
    changes.push({ name: 'enabled', before: oldRule.enabled, after: newRule.enabled });
  }
  if (!changes.length) return null;
  return emit(app, 'automodRuleUpdate', {
    guild,
    changes: [{ name: 'rule', value: clip(newRule.name || newRule.id, 200) }, ...changes],
  });
}

// ----- invites, events, webhooks ------------------------------------------

async function inviteCreate(app, invite) {
  const guild = invite?.guild;
  if (!guild) return null;
  rememberInvite(invite);
  const expires = Number(invite.expiresAt) || (invite.maxAge ? Date.now() + invite.maxAge * 1000 : 0);
  return emit(app, 'inviteCreate', {
    guild,
    user: invite.inviter || null,
    channel: invite.channel || (invite.channelId ? { id: invite.channelId } : null),
    changes: [
      { name: 'code', value: `discord.gg/${invite.code}` },
      { name: 'max uses', value: invite.maxUses ? String(invite.maxUses) : '∞' },
      { name: 'expires', value: expires ? `<t:${Math.floor(expires / 1000)}:f>` : '—' },
    ],
  });
}

async function inviteDelete(app, invite) {
  const guild = invite?.guild;
  if (!guild) return null;
  forgetInvite(invite);
  const entry = await auditEntry(
    guild,
    AuditLogEvent.InviteDelete,
    (e) => String(e.target?.code || e.target?.id || '') === String(invite.code),
  );
  return emit(app, 'inviteDelete', {
    guild,
    user: invite.inviter || null,
    moderator: entry?.executor || null,
    channel: invite.channel || (invite.channelId ? { id: invite.channelId } : null),
    changes: [{ name: 'code', value: `discord.gg/${invite.code}` }],
  });
}

async function inviteUsed(app, member, _inviterId, _code) {
  // Invite credit is tracked by systems/invites; the join itself is logged once
  // by guildMemberAdd, so this only records the credit and writes nothing extra.
  if (!member?.guild) return null;
  return null;
}

async function guildScheduledEventCreate(app, event) {
  return emit(app, 'eventCreated', {
    guild: event.guild,
    channel: event.channel || null,
    changes: [
      { name: 'event', value: clip(event.name || event.id, 200) },
      {
        name: 'starts',
        value: event.scheduledStartTimestamp ? `<t:${Math.floor(event.scheduledStartTimestamp / 1000)}:F>` : '—',
      },
    ],
  });
}

async function guildScheduledEventDelete(app, event) {
  return emit(app, 'eventDeleted', {
    guild: event.guild,
    changes: [{ name: 'event', value: clip(event.name || event.id, 200) }],
  });
}

async function guildScheduledEventUpdate(app, oldEvent, newEvent) {
  const guild = newEvent.guild || oldEvent.guild;
  const changes = [];
  if (oldEvent.name !== newEvent.name) changes.push({ name: 'name', before: oldEvent.name, after: newEvent.name });
  if (oldEvent.scheduledStartTimestamp !== newEvent.scheduledStartTimestamp) {
    changes.push({
      name: 'starts',
      before: String(oldEvent.scheduledStartTimestamp || '—'),
      after: String(newEvent.scheduledStartTimestamp || '—'),
    });
  }
  if (!changes.length) return null;
  return emit(app, 'eventUpdated', {
    guild,
    changes: [{ name: 'event', value: clip(newEvent.name || newEvent.id, 200) }, ...changes],
  });
}

async function webhooksUpdate(app, channel) {
  const guild = channel?.guild;
  if (!guild) return null;
  return emit(app, 'webhookUpdate', { guild, channel });
}

// ----- moderation ----------------------------------------------------------

function guildOfBan(app, ban) {
  return ban?.guild || app?.client?.guilds?.cache?.get?.(app.guildId) || app?.client?.guilds?.cache?.first?.() || null;
}

async function guildBanAdd(app, ban) {
  const guild = guildOfBan(app, ban);
  if (!guild) return null;
  const executor = await auditExecutor(guild, AuditLogEvent.MemberBanAdd, ban.user.id);
  return emit(app, 'ban', {
    guild,
    user: ban.user,
    moderator: executor,
    reason: ban.reason || null,
  });
}

async function guildBanRemove(app, ban) {
  const guild = guildOfBan(app, ban);
  if (!guild) return null;
  const executor = await auditExecutor(guild, AuditLogEvent.MemberBanRemove, ban.user.id);
  return emit(app, 'unban', { guild, user: ban.user, moderator: executor });
}

const handlers = {
  guildMemberAdd,
  guildMemberRemove,
  guildMemberUpdate,
  roleCreate,
  roleDelete,
  roleUpdate,
  channelCreate,
  channelDelete,
  channelUpdate,
  channelPinsUpdate,
  guildUpdate,
  guildEmojisUpdate,
  guildStickersUpdate,
  guildSoundboardSoundCreate,
  guildSoundboardSoundDelete,
  guildSoundboardSoundUpdate,
  voiceStateUpdate,
  stageInstanceCreate,
  stageInstanceDelete,
  stageInstanceUpdate,
  messageDelete,
  messageBulkDelete,
  messageUpdate,
  messageReactionRemove,
  messageReactionRemoveEmoji,
  threadCreate,
  threadDelete,
  threadUpdate,
  threadMembersUpdate,
  autoModerationActionExecution,
  autoModerationRuleCreate,
  autoModerationRuleDelete,
  autoModerationRuleUpdate,
  inviteCreate,
  inviteDelete,
  inviteUsed,
  guildScheduledEventCreate,
  guildScheduledEventDelete,
  guildScheduledEventUpdate,
  webhooksUpdate,
  guildBanAdd,
  guildBanRemove,
};

module.exports = { ROUTES, handlers, nameOf, enabled };
