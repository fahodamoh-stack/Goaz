'use strict';

const ready = require('./ready');
const messageCreate = require('./messageCreate');
const interactionCreate = require('./interactionCreate');
const { entries } = require('./memberAndGuildEvents');
const { warn } = require('../utils/errors');

function eventList() {
  return [
    { name: ready.name, once: true, execute: ready.execute },
    { name: messageCreate.name, once: false, execute: messageCreate.execute },
    { name: interactionCreate.name, once: false, execute: interactionCreate.execute },
    ...entries.map(([name, execute]) => ({ name, once: false, execute })),
  ];
}

// Idempotent: calling it twice on the same client never duplicates listeners.
function registerEvents(client, app) {
  if (client.__gloryEventsRegistered) return 0;
  client.__gloryEventsRegistered = true;
  let count = 0;
  for (const ev of eventList()) {
    const run = async (...args) => {
      try {
        await ev.execute(app, ...args);
      } catch (err) {
        warn('events', `handler for ${ev.name} failed`, err);
      }
    };
    if (ev.once) client.once(ev.name, run);
    else client.on(ev.name, run);
    count += 1;
  }
  return count;
}

module.exports = { registerEvents, eventList };
