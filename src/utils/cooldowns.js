'use strict';

const { config } = require('./config');
const logger = require('./logger');

class Cooldowns {
  constructor() {
    this.map = new Map();
  }

  key(userId, command) {
    return `${userId}:${command}`;
  }

  remaining(userId, command) {
    const until = this.map.get(this.key(userId, command));
    if (!until || until <= Date.now()) return 0;
    return Math.ceil((until - Date.now()) / 1000);
  }

  trigger(userId, command, seconds) {
    this.map.set(this.key(userId, command), Date.now() + seconds * 1000);
  }

  clear(userId, command) {
    this.map.delete(this.key(userId, command));
  }

  check(userId, command, seconds) {
    const left = this.remaining(userId, command);
    if (left > 0) return left;
    this.trigger(userId, command, seconds || config.cooldowns.default || 3);
    return 0;
  }
}

const cooldowns = new Cooldowns();

setInterval(() => {
  const now = Date.now();
  for (const [key, until] of cooldowns.map) {
    if (until <= now) cooldowns.map.delete(key);
  }
}, 60_000).unref();

logger.debug('Cooldown manager ready');

module.exports = { cooldowns, Cooldowns };
