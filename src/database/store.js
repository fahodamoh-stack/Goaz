'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { root } = require('../utils/config');
const logger = require('../utils/logger');

const DATA_DIR = path.join(root, 'data');
const DB_FILE = path.join(DATA_DIR, 'milan-db.json');

const DEFAULTS = {
  settings: {
    prefix: null,
    autoroleId: null,
    logChannels: {},
    welcomeChannels: {},
    welcomeEnabled: null,
    voiceChannel: null,
    levelSystem: {
      enabled: true,
      textXpPerMessage: 3,
      textCooldownSeconds: 2,
      voiceXpEnabled: false,
    },
    shop: {},
  },
  tickets: {},
  warnings: {},
  autoEmoji: [],
  messages: { ticketPanel: null, reactionRoles: null, shopPanel: null },
  meta: {},
  levels: {},
  coins: {},
  inventories: {},
  shopItems: [],
  colorsPanel: { messageId: null, channelId: null, roles: [] },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

class Store {
  constructor(file = DB_FILE) {
    this.file = file;
    this.data = clone(DEFAULTS);
    this._timer = null;
    this._writing = null;
  }

  async init() {
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      for (const key of Object.keys(DEFAULTS)) {
        if (parsed[key] === undefined) continue;
        if (typeof parsed[key] === 'object' && parsed[key] !== null && !Array.isArray(parsed[key])) {
          this.data[key] = { ...clone(DEFAULTS[key]), ...parsed[key] };
        } else {
          this.data[key] = parsed[key];
        }
      }
      logger.ok(`Database loaded: ${path.relative(root, this.file)}`);
    } catch (err) {
      if (err.code !== 'ENOENT') logger.error('Failed to read database, starting with defaults:', err.message);
      else logger.info('No database found, creating a new one.');
      await this.save();
    }
  }

  collection(name) {
    if (!this.data[name]) this.data[name] = Array.isArray(DEFAULTS[name]) ? [] : {};
    return this.data[name];
  }

  getPath(dotPath, fallback) {
    const parts = String(dotPath).split('.');
    let current = this.data;
    for (const part of parts) {
      if (current === undefined || current === null) return fallback;
      current = current[part];
    }
    return current === undefined ? fallback : current;
  }

  setPath(dotPath, value) {
    const parts = String(dotPath).split('.');
    let current = this.data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!current[parts[i]] || typeof current[parts[i]] !== 'object') current[parts[i]] = {};
      current = current[parts[i]];
    }
    current[parts[parts.length - 1]] = value;
    this.scheduleSave();
    return value;
  }

  scheduleSave() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this.save().catch((err) => logger.error('Database save failed:', err.message));
    }, 250);
  }

  async save() {
    if (this._writing) await this._writing.catch(() => {});
    const tmp = `${this.file}.tmp`;
    this._writing = (async () => {
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      await fsp.rename(tmp, this.file);
    })();
    try {
      await this._writing;
    } finally {
      this._writing = null;
    }
  }

  async flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    await this.save();
  }
}

const db = new Store();

module.exports = { db, Store, DEFAULTS, DB_FILE };
