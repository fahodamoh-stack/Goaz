'use strict';

const { Events } = require('discord.js');
const { sendWelcome, applyAutorole } = require('../welcome/welcome');
const { recordJoin } = require('../systems/invites');
const { handleThreadCreate } = require('../systems/forum');
const { handleVoiceState: handleAfkVoice } = require('../systems/afk');
const { handlers: logHandlers } = require('../logs/events');
const { warn } = require('../utils/errors');

// Worker bots are audio-only: they never welcome, log, or moderate — the main
// bot owns every chat-facing system (its logs would duplicate otherwise).
for (const key of Object.keys(logHandlers)) {
  const fn = logHandlers[key];
  logHandlers[key] = async (app, ...args) => {
    if (app.isMusicWorker) return;
    return fn(app, ...args);
  };
}

// Welcome + autorole on join (old order: the join log handler is registered
// before this one, so the log lands first, then autorole, then the welcomes).
async function onMemberAdd(app, member) {
  if (app.isMusicWorker) return; // audio nodes never welcome/autorole
  // Autorole is best-effort: a missing role / missing permission must never
  // stop the invite credit or the welcome card.
  try {
    await applyAutorole(app, member);
  } catch (err) {
    warn('welcome', 'autorole step failed', err);
  }
  let inviterId = null;
  try {
    inviterId = await recordJoin(app, member);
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
  // Someone kicked THIS bot out of voice: come back in (workers retake their
  // room/home seat, the main bot retakes its 24/7 room).
  try {
    const selfId = app.client?.user?.id;
    const kickedSelf =
      selfId &&
      oldState?.channelId &&
      !newState?.channelId &&
      String(newState?.id || newState?.user?.id || '') === String(selfId);
    if (kickedSelf) {
      const guildId = (oldState.guild || newState.guild)?.id;
      if (app.isMusicWorker) {
        const node = app.music && typeof app.music.workerNode === 'function' ? app.music.workerNode() : null;
        if (node) node.onSelfKicked(guildId, oldState.channelId);
      } else {
        app.voice?.handleSelfKicked?.(oldState.channelId);
      }
    }
  } catch (err) {
    warn('voice', 'self-kick rejoin hook failed', err);
  }
  // Music workers only do music: no XP voice tracking, no temp rooms.
  if (!app.isMusicWorker) {
    app.levels.handleVoiceState(oldState, newState);
    await app.tempVoice?.handleVoiceState(oldState, newState);
    // Voice activity ends an AFK session (welcome-back posted where it was set).
    await handleAfkVoice(app, oldState, newState).catch((err) => warn('afk', 'voice hook failed', err));
  }
  // Music panels follow members into rooms (TempVoice rooms included).
  await app.music?.onVoiceState(oldState, newState);
}

async function onThreadCreate(app, thread, newlyCreated) {
  if (newlyCreated === false) return;
  await handleThreadCreate(app, thread);
}

// Any member leaving the server gets their name posted in the leave-log room.
async function onMemberRemove(app, member) {
  if (app.isMusicWorker || !member) return;
  try {
    const channelId = (app.settings && app.settings.channel && app.settings.channel('leaveLog')) || app.config.channels?.leaveLog;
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

function onChannelDelete(app, channel) {
  app.tickets.onChannelDelete(channel);
}

const reactionAdd = (app, reaction, user) => app.reactionRoles.onAdd(reaction, user);
const reactionRemove = (app, reaction, user) => app.reactionRoles.onRemove(reaction, user);

// event name -> handler(app, ...args). Log events come from logs/events.js.
const entries = [
  [Events.GuildMemberAdd, logHandlers.guildMemberAdd],
  [Events.GuildMemberAdd, onMemberAdd],
  [Events.VoiceStateUpdate, logHandlers.voiceStateUpdate],
  [Events.VoiceStateUpdate, onVoiceState],
  [Events.ThreadCreate, onThreadCreate],
  [Events.ChannelDelete, onChannelDelete],
  [Events.MessageReactionAdd, reactionAdd],
  [Events.MessageReactionRemove, reactionRemove],
  [Events.MessageDelete, logHandlers.messageDelete],
  [Events.MessageUpdate, logHandlers.messageUpdate],
  [Events.GuildMemberRemove, logHandlers.guildMemberRemove],
  [Events.GuildMemberRemove, onMemberRemove],
  [Events.GuildMemberUpdate, logHandlers.guildMemberUpdate],
  [Events.GuildRoleCreate, logHandlers.roleCreate],
  [Events.GuildRoleDelete, logHandlers.roleDelete],
  [Events.GuildRoleUpdate, logHandlers.roleUpdate],
  [Events.ChannelCreate, logHandlers.channelCreate],
  [Events.ChannelDelete, logHandlers.channelDelete],
  [Events.ChannelUpdate, logHandlers.channelUpdate],
  [Events.GuildUpdate, logHandlers.guildUpdate],
  [Events.GuildBanAdd, logHandlers.guildBanAdd],
  [Events.GuildBanRemove, logHandlers.guildBanRemove],
];

module.exports = { entries, onMemberAdd, onMemberRemove, onVoiceState, onThreadCreate, onChannelDelete };
