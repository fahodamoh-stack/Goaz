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
  // Autorole is best-effort: a missing role / missing permission must never
  // stop the invite credit or the welcome card.
  try {
    await applyAutorole(app, member);
  } catch (err) {
    warn('welcome', 'autorole step failed', err);
  }
  // Protected owner: restore saved roles if they were kicked/banned/removed before.
  try {
    await restoreProtectedRolesOnJoin(app, member);
  } catch (err) {
    warn('ownerProtection', 'restore on join failed', err);
  }
  let inviterId = null;
  try {
    const joined = await recordJoinDetails(app, member);
    inviterId = joined.inviterId || null;
    if (inviterId) await logHandlers.inviteUsed(app, member, inviterId, joined.inviteCode);
  } catch (err) {
    warn('invites', 'invite credit failed', err);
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
      content: `🚪 **${name}** (${username}) خرج من السيرفر`,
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

const reactionAdd = (app, reaction, user) => app.reactionRoles.onAdd(reaction, user);
const reactionRemove = (app, reaction, user) => app.reactionRoles.onRemove(reaction, user);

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
  [Events.GuildRoleUpdate, logHandlers.roleUpdate],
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

module.exports = { entries, onMemberAdd, onMemberRemove, onVoiceState, onThreadCreate, onChannelDelete };
