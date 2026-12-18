'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { describeError } = require('../utils/errors');

/** Loads every command module from src/commands and indexes it by name. */
class CommandRegistry {
  constructor({ logger }) {
    this.logger = logger;
    this.commands = new Map();
  }

  load(dir) {
    const files = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.js') && !file.startsWith('_'))
      .sort();

    for (const file of files) {
      const fullPath = path.resolve(dir, file);
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const module = require(fullPath);
      const command = module.default || module;

      if (!command || !command.data || typeof command.execute !== 'function') {
        this.logger.warn('skipping invalid command module', { file });
        continue;
      }
      const name = command.data.name;
      if (this.commands.has(name)) {
        this.logger.warn('duplicate command name', { file, name });
        continue;
      }
      this.commands.set(name, command);
    }

    this.logger.info('commands loaded', { count: this.commands.size, names: [...this.commands.keys()] });
    return this.commands;
  }

  get(name) {
    return this.commands.get(name) || null;
  }

  get size() {
    return this.commands.size;
  }

  toJSON() {
    return [...this.commands.values()].map((command) => command.data.toJSON());
  }

  async run(name, context) {
    const command = this.get(name);
    if (!command) return false;
    try {
      await command.execute(context);
      return true;
    } catch (error) {
      this.logger.error('command failed', { name, error: describeError(error) });
      throw error;
    }
  }
}

module.exports = { CommandRegistry };
