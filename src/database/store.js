'use strict';

const fs = require('fs');
const path = require('path');
const backups = require('./backups');

const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_BACKUP_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_BACKUP_KEEP = 10;
const SCHEMA_VERSION = 1;

function defaultData() {
  return {
    settings: {
      prefix: null,
      autoroleId: null,
      logChannels: {},
      welcomeChannels: {},
      welcomeEnabled: true,
      voiceChannel: null,
      roleManagers: [],
      // Never pin XP defaults here: config.json is the source of truth for the
      // level system (only real overrides are ever written to this object).
      levelSystem: {},
      // /customize overrides: texts, emoji swaps and the language, per guild.
      customization: { guilds: {} },
      // Legacy /lvl overrides location; migrated into the roleImages
      // collection on load (see systems/roleImages.js), then cleared.
      roleImages: { roles: {} },
      shop: {},
    },
    tickets: {},
    warnings: {},
    autoEmoji: [],
    // word -> reply pairs managed by /autoresponder (systems/autoresponder).
    autoresponders: [],
    messages: { ticketPanel: null, reactionRoles: null, shopPanel: null },
    levels: {},
    coins: {},
    inventories: {},
    shopItems: [],
    colorsPanel: { messageId: null, channelId: null, roles: [] },
    // Admin-built reaction-role panels, keyed by message id (see
    // reactionRoles/rolePanels.js). Survives restarts; entries are pruned when
    // their role is deleted.
    rolePanels: { panels: {} },
    gamesPanel: { messageId: null, channelId: null, entries: null, seededFrom: null },
    // Dedicated table for role-image settings: roleId ->
    // {roleId, file, path, updatedAt} (user:<id> keys hold special-person
    // images). This is the primary source; assets/ holds only the files.
    roleImages: {},
    tempVoice: {},
    invites: {},
    // Sold plans: licence keys and the one licence each server holds.
    licenseKeys: {},
    licenseGuilds: {},
    // "I want to buy" requests waiting to reach the owner.
    salesLeads: {},
    // Per-server white-label settings (name, theme, language, modules).
    branding: {},
    meta: { schemaVersion: SCHEMA_VERSION },
  };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
// Keys that would mutate a prototype instead of creating an own property when
// used in dot paths or collection keys.
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const isUnsafeKey = (key) => UNSAFE_KEYS.has(String(key));
const hasUnsafePath = (dotPath) => String(dotPath).split('.').some(isUnsafeKey);

// Fill missing keys from defaults without dropping any stored key.
function mergeDefaults(target, defaults) {
  for (const key of Object.keys(defaults)) {
    if (!hasOwn(target, key) || target[key] === undefined) {
      target[key] = JSON.parse(JSON.stringify(defaults[key]));
    } else if (isPlainObject(defaults[key]) && isPlainObject(target[key])) {
      mergeDefaults(target[key], defaults[key]);
    }
  }
  return target;
}

class Collection {
  constructor(store, name) {
    this.store = store;
    this.name = name;
  }
  get data() {
    if (!isPlainObject(this.store.data[this.name])) this.store.data[this.name] = {};
    return this.store.data[this.name];
  }
  get(key) {
    return hasOwn(this.data, key) ? this.data[key] : undefined;
  }
  has(key) {
    return hasOwn(this.data, key);
  }
  set(key, value) {
    if (isUnsafeKey(key)) throw new TypeError(`Refusing unsafe store collection key: ${key}`);
    this.data[key] = value;
    this.store.markDirty();
    return value;
  }
  delete(key) {
    if (isUnsafeKey(key)) return false;
    const existed = this.has(key);
    delete this.data[key];
    if (existed) this.store.markDirty();
    return existed;
  }
  all() {
    return this.data;
  }
  keys() {
    return Object.keys(this.data);
  }
  values() {
    return Object.values(this.data);
  }
  entries() {
    return Object.entries(this.data);
  }
  update(key, fn) {
    const next = fn(this.get(key));
    this.set(key, next);
    return next;
  }
}

class Store {
  constructor(filePath, options = {}) {
    this.filePath = filePath;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.timer = null;
    this.dirty = false;
    this.saveCount = 0;
    this.backupsEnabled = options.backups !== false;
    this.backupKeep = options.backupKeep ?? DEFAULT_BACKUP_KEEP;
    this.backupIntervalMs = options.backupIntervalMs ?? DEFAULT_BACKUP_INTERVAL_MS;
    this.backupDir = options.backupDir || null;
    this.lastBackupAt = 0;
    this.data = defaultData();
    this.load();
  }

  backupNow(label = '') {
    if (!this.backupsEnabled) return null;
    const dest = backups.createFileBackup(this.filePath, { label, keep: this.backupKeep, dir: this.backupDir });
    if (dest) this.lastBackupAt = Date.now();
    return dest;
  }

  maybeBackup() {
    if (!this.backupsEnabled) return null;
    if (Date.now() - this.lastBackupAt < this.backupIntervalMs) return null;
    return this.backupNow();
  }

  load() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    let parsed = null;
    let recovered = false;
    if (fs.existsSync(this.filePath)) {
      try {
        parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (!isPlainObject(parsed)) throw new Error('database root is not an object');
        this.maybeBackup();
      } catch (err) {
        const corrupt = `${this.filePath}.corrupt-${Date.now()}`;
        try {
          fs.renameSync(this.filePath, corrupt);
          console.warn(`[store] unreadable database moved to ${path.basename(corrupt)}: ${err.message}`);
        } catch (renameErr) {
          console.warn(`[store] could not back up unreadable database: ${renameErr.message}`);
        }
        parsed = null;
        // Try the newest valid rotating backup before falling back to empty defaults.
        if (this.backupsEnabled) {
          try {
            const latest = backups.latestValidJsonBackup(this.filePath, { dir: this.backupDir });
            if (latest) {
              parsed = JSON.parse(fs.readFileSync(latest, 'utf8'));
              if (!isPlainObject(parsed)) parsed = null;
              if (parsed) {
                recovered = true;
                console.warn(`[store] recovered database from ${path.basename(latest)}`);
              }
            }
          } catch (recoverErr) {
            console.warn(`[store] backup recovery failed: ${recoverErr.message}`);
            parsed = null;
          }
        }
      }
    }
    this.data = mergeDefaults(parsed || {}, defaultData());
    const needsSchemaStamp = !this.getPath('meta.schemaVersion');
    if (needsSchemaStamp) this.setPath('meta.schemaVersion', SCHEMA_VERSION);
    if (!parsed) this.save();
    else if (recovered) this.save();
    else if (needsSchemaStamp) this.save();
    return this.data;
  }

  getPath(dotPath, fallback) {
    if (!dotPath) return this.data;
    if (hasUnsafePath(dotPath)) return fallback;
    let cur = this.data;
    for (const part of String(dotPath).split('.')) {
      if (cur === null || typeof cur !== 'object' || !hasOwn(cur, part)) return fallback;
      cur = cur[part];
    }
    return cur === undefined ? fallback : cur;
  }

  setPath(dotPath, value) {
    if (hasUnsafePath(dotPath)) throw new TypeError(`Refusing unsafe store path: ${dotPath}`);
    const parts = String(dotPath).split('.');
    let cur = this.data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!hasOwn(cur, parts[i]) || !isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    this.markDirty();
    return value;
  }

  deletePath(dotPath) {
    if (hasUnsafePath(dotPath)) return false;
    const parts = String(dotPath).split('.');
    let cur = this.data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!isPlainObject(cur[parts[i]]) || !hasOwn(cur, parts[i])) return false;
      cur = cur[parts[i]];
    }
    const existed = hasOwn(cur, parts[parts.length - 1]);
    delete cur[parts[parts.length - 1]];
    if (existed) this.markDirty();
    return existed;
  }

  collection(name) {
    if (!(name in this.data)) this.data[name] = {};
    return new Collection(this, name);
  }

  markDirty() {
    this.dirty = true;
    if (this.timer) return; // debounce: one pending write covers every update made in the window
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.save();
      } catch (err) {
        console.error(`[store] save failed: ${err.message}`);
      }
    }, this.debounceMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  // Atomic: write a temp file in the same directory, then rename over the target.
  save(options = {}) {
    // Snapshot the previous good copy on the configured rotation interval
    // (skipped for the very first save of a new file and explicit unsafe saves).
    if (!options.skipBackup) this.maybeBackup();
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    // Compact JSON: the data file is written by the bot, not read by humans.
    // Pretty printing cost ~1.2ms of the ~2ms save on a 138KB file.
    const json = JSON.stringify(this.data);
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, this.filePath);
    this.dirty = false;
    this.saveCount += 1;
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;
    try {
      this.save();
    } catch (err) {
      // The data dir can vanish mid-shutdown (a redeploy swaps it): log it,
      // never reject the shutdown promise with an unhandled rejection.
      console.error(`[store] save failed: ${err.message}`);
    }
  }

  // Reload from disk (used for cross-process dedupe like welcome cooldown).
  // Skips when there are unsaved local changes to avoid losing them.
  reload() {
    if (this.dirty || this.timer) return this.data;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') this.data = mergeDefaults(parsed, defaultData());
    } catch (_) {
      // keep in-memory data
    }
    return this.data;
  }

  close() {
    this.flush();
  }
}

module.exports = { Store, Collection, defaultData, mergeDefaults, DEFAULT_DEBOUNCE_MS };
