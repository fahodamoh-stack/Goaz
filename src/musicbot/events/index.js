'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { describeError } = require('../utils/errors');

/**
 * Wires every event module to the client. Handlers receive a single object
 * ({ interaction } / { oldState, newState } / ...) plus the shared services.
 */
function loadEvents(client, services, dir = __dirname) {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.js') && file !== 'index.js')
    .sort();

  let count = 0;
  for (const file of files) {
    const fullPath = path.resolve(dir, file);
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const event = require(fullPath);
    if (!event || typeof event.name !== 'string' || typeof event.execute !== 'function') {
      services.logger.warn('skipping invalid event module', { file });
      continue;
    }

    const handler = async (...args) => {
      try {
        await event.execute({ ...payloadFrom(args, event.name), services });
      } catch (error) {
        services.logger.error('event handler failed', { event: event.name, error: describeError(error) });
      }
    };

    if (event.once) client.once(event.name, handler);
    else client.on(event.name, handler);
    count += 1;
  }

  services.logger.info('events loaded', { count });
  return count;
}

/** Map Discord.js event arguments onto named keys for readability. */
function payloadFrom(args, eventName) {
  switch (eventName) {
    case 'interactionCreate':
      return { interaction: args[0] };
    case 'voiceStateUpdate':
      return { oldState: args[0], newState: args[1] };
    case 'clientReady':
    case 'ready':
      return { client: args[0] };
    case 'error':
      return { error: args[0] };
    default:
      return { args };
  }
}

module.exports = { loadEvents, payloadFrom };
