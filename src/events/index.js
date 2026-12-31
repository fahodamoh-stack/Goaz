'use strict';

const { Events } = require('discord.js');
const ready = require('./ready');
const messageCreate = require('./messageCreate');
const interactionCreate = require('./interactionCreate');
const { entries } = require('./memberAndGuildEvents');
const { warn } = require('../utils/errors');
const { runWithGuild } = require('../branding/context');

// Which server this event belongs to, from whichever argument carries it.
function guildIdOf(args) {
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    const id =
      arg.guildId ||
      (arg.guild && arg.guild.id) ||
      (arg.member && arg.member.guild && arg.member.guild.id) ||
      (arg.message && arg.message.guildId);
    if (id) return String(id);
  }
  return null;
}

function eventList() {
  return [
    { name: ready.name, once: true, execute: ready.execute },
    { name: messageCreate.name, once: false, execute: messageCreate.execute },
    { name: interactionCreate.name, once: false, execute: interactionCreate.execute },
    ...entries.map(([name, execute]) => ({ name, once: false, execute })),
  ];
}

// Voice-only mode: keep the bot in voice and nothing else (used for worker bots).
function voiceOnlyEventList() {
  return [
    { name: ready.name, once: true, execute: ready.execute },
    {
      name: Events.VoiceStateUpdate,
      once: false,
      execute: async (app, oldState, newState) => {
        try {
          const selfId = app.client?.user?.id;
          const kickedSelf =
            selfId &&
            oldState?.channelId &&
            !newState?.channelId &&
            String(newState?.id || newState?.user?.id || '') === String(selfId);
          if (kickedSelf) app.voice?.handleSelfKicked?.(oldState.channelId);
        } catch (err) {
          warn('voice', 'self-kick rejoin hook failed', err);
        }
      },
    },
  ];
}

// Idempotent: calling it twice on the same client never duplicates listeners.
function registerEvents(client, app) {
  if (client.__gloryEventsRegistered) return 0;
  client.__gloryEventsRegistered = true;
  const list = app.voiceOnly ? voiceOnlyEventList() : eventList();
  let count = 0;
  for (const ev of list) {
    const run = async (...args) => {
      const guildId = guildIdOf(args);
      const work = async () => {
        try {
          await ev.execute(app, ...args);
        } catch (err) {
          warn('events', `handler for ${ev.name} failed`, err);
        }
      };
      // Branding is resolved per server for the whole async call chain.
      return guildId ? runWithGuild(guildId, work) : work();
    };
    if (ev.once) client.once(ev.name, run);
    else client.on(ev.name, run);
    count += 1;
  }
  return count;
}

module.exports = { registerEvents, eventList, voiceOnlyEventList };
