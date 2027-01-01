'use strict';

const { handleBadWordEdit } = require('../systems/badwords');

const { Events } = require('discord.js');
const { sendWelcome, applyAutorole } = require('../welcome/welcome');
const { recordJoinDetails } = require('../systems/invites');
const { handleThreadCreate } = require('../systems/forum');
const { handleVoiceState: handleAfkVoice } = require('../systems/afk');
const { handlers: logHandlers } = require('../logs/events');
const { warn } = require('../utils/errors');
const {
  untimeoutIfProtected,
  unbanIfProtected,
  inviteIfKicked,
  restoreRemovedRoles,
  restoreProtectedRolesOnJoin,
  snapshotProtectedRoles,
} = require('../systems/ownerProtection');

// Welcome + autorole on join (old order: the join log handler is registered
// before this one, so the log lands first, then autorole, then the welcomes).
async function onMemberAdd(app, member) {
  // Anti-raid runs first: someone joining during a wave is removed before any
  // welcome card or autorole is spent on them.
  try {
    const raid = app.antiRaid ? await app.antiRaid.onMemberAdd(member) : { raid: false, kicked: false };
    if (raid.kicked) return;
  } catch (err) {
    warn('antiRaid', 'join check failed', err);
  }
  // Autorole is best-effort: a missing role / missing permission must never
  // stop the invite credit or the welcome card.
  try {
    await applyAutorole(app, member);
  } catch (err) {
    warn('welcome', 'autorole step failed', err);
  }
  // Shop roles are paid for, so a member who leaves and comes back gets them
  // again without paying twice (dead roles are dropped from the inventory).
  try {
    const restored = await app.shop.restoreOwned(member);
    if (restored.restored.length)
      console.log(`[shop] restored ${restored.restored.length} bought role(s) for ${member.id} on rejoin`);
  } catch (err) {
    warn('shop', 'owned role restore on join failed', err);
  }
  // Protected owner: restore saved roles if they were kicked/banned/removed before.
  try {
    await restoreProtectedRolesOnJoin(app, member);
  } catch (err) {
    warn('ownerProtection', 'restore on join failed', err);
  }
  // A member who left and rejoins gets their earned level roles back from the
  // stored level (the role ladder is otherwise only synced on level change).
  try {
    await app.levels.reconcileMember(member);
  } catch (err) {
    warn('levels', 'level role restore on join failed', err);
  }
  let inviterId = null;
  try {
    const joined = await recordJoinDetails(app, member);
    inviterId = joined.inviterId || null;
    if (inviterId) await logHandlers.inviteUsed(app, member, inviterId, joined.inviteCode);
  } catch (err) {
    warn('invites', 'invite credit failed', err);
  }
  // Security gate: verification hold + anti-raid join counting. Runs after
  // autorole so a trusted role granted on join already counts as an allowlist
  // hit, and before the welcome card so a gated member is greeted by the gate.
  try {
    await app.security?.onMemberJoin?.(member);
  } catch (err) {
    warn('security', 'join gate failed', err);
  }
  try {
    await sendWelcome(app, member, { inviterId });
  } catch (err) {
    warn('welcome', 'welcome flow failed', err);
  }
}

async function onVoiceState(app, oldState, newState) {
  // Someone kicked THIS bot out of voice: come straight back (its 24/7 room).
  try {
    const selfId = app.client?.user?.id;
    const kickedSelf =
      selfId &&
      oldState?.channelId &&
      !newState?.channelId &&
      String(newState?.id || newState?.user?.id || '') === String(selfId);
    if (kickedSelf) {
      app.voice?.handleSelfKicked?.(oldState.channelId);
    }
  } catch (err) {
    warn('voice', 'self-kick rejoin hook failed', err);
  }
  app.levels.handleVoiceState(oldState, newState);
  await app.tempVoice?.handleVoiceState(oldState, newState);
  // Voice activity ends an AFK session (welcome-back posted where it was set).
  await handleAfkVoice(app, oldState, newState).catch((err) => warn('afk', 'voice hook failed', err));
  // Music bot: empty-channel auto-leave / disconnect handling.
  try {
    const { onMusicVoiceState } = require('../musicbot/bridge');
    await onMusicVoiceState(app, oldState, newState);
  } catch (err) {
    warn('music', 'music voice hook failed', err);
  }
}

async function onThreadCreate(app, thread, newlyCreated) {
  if (newlyCreated === false) return;
  await handleThreadCreate(app, thread);
}

async function onMemberUpdateProtection(app, oldMember, newMember) {
  await restoreRemovedRoles(app, oldMember, newMember);
  await untimeoutIfProtected(app, oldMember, newMember);
}

async function onBanAddProtection(app, ban) {
  await unbanIfProtected(app, ban);
}

// Any member leaving the server gets their name posted in the leave-log room.
async function onMemberRemove(app, member) {
  if (!member) return;
  // Protected owner: snapshot roles and if kicked, DM an invite.
  snapshotProtectedRoles(app, member);
  await inviteIfKicked(app, member).catch((err) => warn('ownerProtection', 'inviteIfKicked hook failed', err));
  try {
    const channelId =
      (app.settings && app.settings.channel && app.settings.channel('leaveLog')) || app.config.channels?.leaveLog;
    if (!channelId) return;
    const channel =
      app.client.channels.cache.get(channelId) || (await app.client.channels.fetch(channelId).catch(() => null));
    if (!channel || typeof channel.send !== 'function') return;
    const name = member.displayName || member.user?.username || member.id;
    const username = member.user?.username || member.id;
    await channel.send({
      content: `🚪 **${name}** (${username}) left the server`,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    warn('leaveLog', 'leave log post failed', err);
  }
}

async function onChannelDelete(app, channel) {
  app.tickets.onChannelDelete(channel);
  if (app.tempVoice?.onChannelDelete) await app.tempVoice.onChannelDelete(channel);
}

// Anti-nuke: one executor, one burst, one punishment. The audit-log stream is
// the only source that names who did it.
async function onAuditLogEntry(app, entry) {
  if (!app.antiNuke) return null;
  return app.antiNuke.handleAuditEntry(entry);
}

// Live snapshots of channels and roles, so a mass delete can be undone with
// what the structure looked like a moment before.
function rememberChannel(app, channel) {
  if (app.antiNuke) app.antiNuke.rememberChannel(channel);
}

function rememberRole(app, role) {
  if (app.antiNuke) app.antiNuke.rememberRole(role);
}

// Colour panel first (it owns its single saved message), then any admin-built
// reaction-role panel. A reaction only ever matches one of them.
async function reactionAdd(app, reaction, user) {
  const color = await app.reactionRoles.onAdd(reaction, user);
  if (color) return color;
  return app.rolePanels ? app.rolePanels.onAdd(reaction, user) : null;
}
async function reactionRemove(app, reaction, user) {
  const color = await app.reactionRoles.onRemove(reaction, user);
  if (color) return color;
  return app.rolePanels ? app.rolePanels.onRemove(reaction, user) : null;
}

// A deleted role must disappear from the reaction panels and the shop: no
// panel may offer a role that no longer exists, and no inventory may claim a
// purchase that cannot be used.
async function onRoleDelete(app, role) {
  try {
    if (app.rolePanels) await app.rolePanels.onRoleGone(role.id);
  } catch (err) {
    warn('rolePanels', 'role delete cleanup failed', err);
  }
  try {
    app.shop.pruneGuild(role.guild || null, role.id);
  } catch (err) {
    warn('shop', 'role delete cleanup failed', err);
  }
}

// A renamed / recoloured role must show its new name on every panel using it.
async function onRoleUpdate(app, _oldRole, newRole) {
  try {
    if (app.rolePanels) await app.rolePanels.onRoleUpdated(newRole.id);
  } catch (err) {
    warn('rolePanels', 'role update refresh failed', err);
  }
}

// event name -> handler(app, ...args). Log events come from logs/events.js;
// every one of them goes through logs/dispatch.js.
const entries = [
  [Events.GuildMemberAdd, logHandlers.guildMemberAdd],
  [Events.GuildMemberAdd, onMemberAdd],
  [Events.VoiceStateUpdate, logHandlers.voiceStateUpdate],
  [Events.VoiceStateUpdate, onVoiceState],
  [Events.ThreadCreate, logHandlers.threadCreate],
  [Events.ThreadCreate, onThreadCreate],
  [Events.ThreadDelete, logHandlers.threadDelete],
  [Events.ThreadUpdate, logHandlers.threadUpdate],
  [Events.ThreadMembersUpdate, logHandlers.threadMembersUpdate],
  [Events.ChannelPinsUpdate, logHandlers.channelPinsUpdate],
  [Events.ChannelDelete, onChannelDelete],
  [Events.MessageReactionAdd, reactionAdd],
  [Events.MessageReactionRemove, logHandlers.messageReactionRemove],
  [Events.MessageReactionRemove, reactionRemove],
  [Events.MessageReactionRemoveEmoji, logHandlers.messageReactionRemoveEmoji],
  [Events.MessageDelete, logHandlers.messageDelete],
  [Events.MessageBulkDelete, logHandlers.messageBulkDelete],
  [
    Events.MessageUpdate,
    async (app, oldMessage, newMessage) => {
      // Run side by side: a slow or failing log must not hold up the filter.
      await Promise.all([
        logHandlers.messageUpdate(app, oldMessage, newMessage),
        handleBadWordEdit(app, oldMessage, newMessage),
      ]);
    },
  ],
  [Events.GuildMemberRemove, logHandlers.guildMemberRemove],
  [Events.GuildMemberRemove, onMemberRemove],
  [Events.GuildMemberUpdate, logHandlers.guildMemberUpdate],
  [Events.GuildMemberUpdate, onMemberUpdateProtection],
  [Events.GuildRoleCreate, logHandlers.roleCreate],
  [Events.GuildRoleDelete, logHandlers.roleDelete],
  [Events.GuildRoleDelete, onRoleDelete],
  [Events.GuildRoleUpdate, logHandlers.roleUpdate],
  [Events.GuildRoleUpdate, onRoleUpdate],
  [Events.ChannelCreate, logHandlers.channelCreate],
  [Events.ChannelDelete, logHandlers.channelDelete],
  [Events.ChannelUpdate, logHandlers.channelUpdate],
  [Events.GuildUpdate, logHandlers.guildUpdate],
  [Events.GuildEmojisUpdate, logHandlers.guildEmojisUpdate],
  [Events.GuildStickersUpdate, logHandlers.guildStickersUpdate],
  [Events.GuildSoundboardSoundCreate, logHandlers.guildSoundboardSoundCreate],
  [Events.GuildSoundboardSoundDelete, logHandlers.guildSoundboardSoundDelete],
  [Events.GuildSoundboardSoundUpdate, logHandlers.guildSoundboardSoundUpdate],
  [Events.GuildBanAdd, logHandlers.guildBanAdd],
  [Events.GuildBanAdd, onBanAddProtection],
  [Events.GuildBanRemove, logHandlers.guildBanRemove],
  [Events.InviteCreate, logHandlers.inviteCreate],
  [Events.InviteDelete, logHandlers.inviteDelete],
  // Protection: audit-log stream (executor + action), and snapshots of the
  // live structure that anti-nuke restores from.
  [Events.GuildAuditLogEntryCreate, onAuditLogEntry],
  [Events.ChannelCreate, rememberChannel],
  [Events.ChannelUpdate, rememberChannel],
  [Events.RoleCreate, rememberRole],
  [Events.RoleUpdate, rememberRole],
  [Events.AutoModerationActionExecution, logHandlers.autoModerationActionExecution],
  [Events.AutoModerationRuleCreate, logHandlers.autoModerationRuleCreate],
  [Events.AutoModerationRuleUpdate, logHandlers.autoModerationRuleUpdate],
  [Events.AutoModerationRuleDelete, logHandlers.autoModerationRuleDelete],
  [Events.GuildScheduledEventCreate, logHandlers.guildScheduledEventCreate],
  [Events.GuildScheduledEventUpdate, logHandlers.guildScheduledEventUpdate],
  [Events.GuildScheduledEventDelete, logHandlers.guildScheduledEventDelete],
  [Events.StageInstanceCreate, logHandlers.stageInstanceCreate],
  [Events.StageInstanceUpdate, logHandlers.stageInstanceUpdate],
  [Events.StageInstanceDelete, logHandlers.stageInstanceDelete],
  [Events.WebhooksUpdate, logHandlers.webhooksUpdate],
];

module.exports = {
  entries,
  onMemberAdd,
  onMemberRemove,
  onVoiceState,
  onThreadCreate,
  onChannelDelete,
  onAuditLogEntry,
};
