'use strict';

const { Events } = require('discord.js');
const { sendWelcome, applyAutorole } = require('../welcome/welcome');
const { handleThreadCreate } = require('../systems/forum');
const { handlers: logHandlers } = require('../logs/events');
const { warn } = require('../utils/errors');

// Welcome + autorole on join (the join log is registered separately from logs/events).
async function onMemberAdd(app, member) {
  if (member.user?.bot) return;
  await applyAutorole(app, member);
  try {
    await sendWelcome(app, member);
  } catch (err) {
    warn('welcome', 'welcome flow failed', err);
  }
}

function onVoiceState(app, oldState, newState) {
  app.levels.handleVoiceState(oldState, newState);
}

async function onThreadCreate(app, thread, newlyCreated) {
  if (newlyCreated === false) return;
  await handleThreadCreate(app, thread);
}

function onChannelDelete(app, channel) {
  app.tickets.onChannelDelete(channel);
}

const reactionAdd = (app, reaction, user) => app.reactionRoles.onAdd(reaction, user);
const reactionRemove = (app, reaction, user) => app.reactionRoles.onRemove(reaction, user);

// event name -> handler(app, ...args). Log events come from logs/events.js.
const entries = [
  [Events.GuildMemberAdd, onMemberAdd],
  [Events.VoiceStateUpdate, onVoiceState],
  [Events.ThreadCreate, onThreadCreate],
  [Events.ChannelDelete, onChannelDelete],
  [Events.MessageReactionAdd, reactionAdd],
  [Events.MessageReactionRemove, reactionRemove],
  [Events.MessageDelete, logHandlers.messageDelete],
  [Events.MessageUpdate, logHandlers.messageUpdate],
  [Events.GuildMemberAdd, logHandlers.guildMemberAdd],
  [Events.GuildMemberRemove, logHandlers.guildMemberRemove],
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

module.exports = { entries, onMemberAdd, onVoiceState, onThreadCreate, onChannelDelete };
