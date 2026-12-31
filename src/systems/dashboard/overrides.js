'use strict';

const { warn } = require('../../utils/errors');

// A dashboard change is a dotted-path override on top of config.json. It is
// stored in settings.configOverrides, applied at boot and immediately when it
// changes, so every system that reads app.config picks it up without a restart.
// Deleting the override puts the config.json value back.
const STORE_PATH = 'settings.configOverrides';
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const SEGMENT = /([^[\]]+)|\[(\d+)\]/g;

/**
 * "channels.logs" -> ['channels','logs']; "games.roles[2].roleId" -> ['games','roles',2,'roleId'].
 * @param {string} dotPath
 * @returns {(string|number)[]}
 */
function parsePath(dotPath) {
  const parts = [];
  for (const chunk of String(dotPath || '').split('.')) {
    if (!chunk) continue;
    SEGMENT.lastIndex = 0;
    let match;
    while ((match = SEGMENT.exec(chunk))) {
      const key = match[1] !== undefined ? match[1] : Number(match[2]);
      if (typeof key === 'string' && UNSAFE_KEYS.has(key)) return [];
      parts.push(key);
    }
  }
  return parts;
}

/**
 * @param {unknown} target
 * @param {string} dotPath
 * @returns {unknown}
 */
function getAt(target, dotPath) {
  let node = target;
  for (const part of parsePath(dotPath)) {
    if (node === null || node === undefined) return undefined;
    node = node[part];
  }
  return node;
}

/**
 * @param {object} target
 * @param {string} dotPath
 * @param {unknown} value
 * @returns {boolean}
 */
function setAt(target, dotPath, value) {
  const parts = parsePath(dotPath);
  if (!parts.length) return false;
  let node = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (node[part] === null || typeof node[part] !== 'object') {
      node[part] = typeof parts[i + 1] === 'number' ? [] : {};
    }
    node = node[part];
  }
  node[parts[parts.length - 1]] = value;
  return true;
}

/**
 * @param {object} target
 * @param {string} dotPath
 * @returns {boolean}
 */
function deleteAt(target, dotPath) {
  const parts = parsePath(dotPath);
  if (!parts.length) return false;
  let node = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    node = node?.[parts[i]];
    if (node === null || typeof node !== 'object') return false;
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(node) && typeof last === 'number') node.splice(last, 1);
  else delete node[last];
  return true;
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

class Overrides {
  /**
   * @param {any} app
   * @param {any[]} entries
   */
  constructor(app, entries) {
    this.app = app;
    this.entries = new Map(entries.map((entry) => [entry.key, entry]));
    this.original = clone(app.config) || {};
  }

  entry(key) {
    return this.entries.get(String(key || '')) || null;
  }

  stored() {
    const raw = this.app.store.getPath(STORE_PATH, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  has(key) {
    return Object.prototype.hasOwnProperty.call(this.stored(), key);
  }

  /** Re-apply every stored override. Safe to call more than once. */
  applyStored() {
    const stored = this.stored();
    let applied = 0;
    for (const [key, value] of Object.entries(stored)) {
      const entry = this.entry(key);
      if (!entry) {
        warn('dashboard', `ignoring stored override for unknown setting "${key}"`);
        continue;
      }
      if (entry.validate && !entry.validate(value, this.app)) {
        warn('dashboard', `ignoring invalid stored override for "${key}"`);
        continue;
      }
      try {
        this.writeEntry(entry, clone(value));
        applied += 1;
      } catch (err) {
        warn('dashboard', `could not apply stored override "${key}"`, err);
      }
    }
    return applied;
  }

  writeEntry(entry, value) {
    if (typeof entry.write === 'function') return entry.write(this.app, value);
    if (entry.store) {
      this.app.store.setPath(entry.store, value);
      return true;
    }
    return setAt(this.app.config, entry.path, value);
  }

  /**
   * Save one setting and apply it now. A write may be asynchronous (bot
   * identity changes talk to Discord), so callers await this.
   * @returns {Promise<{ok: boolean, reason?: string, message?: string}>}
   */
  async set(key, value) {
    const entry = this.entry(key);
    if (!entry) return { ok: false, reason: 'Unknown setting.' };
    if (entry.locked) return { ok: false, reason: entry.invalidReason || 'That setting is fixed.' };
    if (entry.validate && !entry.validate(value, this.app)) {
      return { ok: false, reason: entry.invalidReason || 'That value is not allowed.' };
    }
    try {
      if (entry.path) {
        const stored = { ...this.stored(), [key]: clone(value) };
        this.app.store.setPath(STORE_PATH, stored);
      }
      const outcome = await this.writeEntry(entry, clone(value));
      if (outcome && typeof outcome === 'object' && outcome.ok === false) return outcome;
      if (outcome === false) return { ok: false, reason: entry.invalidReason || 'Could not save that setting.' };
      if (typeof this.app.store.flush === 'function') this.app.store.flush();
      return { ok: true, message: outcome && typeof outcome === 'object' ? outcome.message : undefined };
    } catch (err) {
      warn('dashboard', `could not save "${key}"`, err);
      return { ok: false, reason: 'Could not save that setting.' };
    }
  }

  /** Drop one override and put the config.json value back. */
  clear(key) {
    const entry = this.entry(key);
    if (!entry) return { ok: false, reason: 'Unknown setting.' };
    try {
      if (entry.path) {
        const stored = this.stored();
        if (Object.prototype.hasOwnProperty.call(stored, key)) {
          delete stored[key];
          this.app.store.setPath(STORE_PATH, stored);
        }
        const original = getAt(this.original, entry.path);
        if (original === undefined) deleteAt(this.app.config, entry.path);
        else setAt(this.app.config, entry.path, clone(original));
      } else if (entry.store) {
        this.app.store.deletePath(entry.store);
      } else if (typeof entry.clear === 'function') {
        entry.clear(this.app);
      }
      if (typeof this.app.store.flush === 'function') this.app.store.flush();
      return { ok: true };
    } catch (err) {
      warn('dashboard', `could not reset "${key}"`, err);
      return { ok: false, reason: 'Could not reset that setting.' };
    }
  }

  /** Reset every setting in one section. */
  resetSection(sectionId, entries) {
    let count = 0;
    for (const entry of entries) {
      if (entry.section !== sectionId) continue;
      if (this.clear(entry.key).ok) count += 1;
    }
    return count;
  }
}

module.exports = { Overrides, STORE_PATH, getAt, setAt, deleteAt, parsePath };
