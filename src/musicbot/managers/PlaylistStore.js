'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { UserError } = require('../utils/errors');

const STORE_KEY = 'musicPlaylists';
const DEFAULT_MAX_PLAYLISTS = 25;
const DEFAULT_MAX_TRACKS = 500;
const NAME_MAX_LENGTH = 50;

/** Tiny JSON file store used only when the music bot runs standalone. */
class JsonFileStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  getPath(dotPath, fallback) {
    let cur = this.data;
    for (const part of String(dotPath).split('.')) {
      if (cur === null || typeof cur !== 'object' || !(part in cur)) return fallback;
      cur = cur[part];
    }
    return cur === undefined ? fallback : cur;
  }

  setPath(dotPath, value) {
    const parts = String(dotPath).split('.');
    let cur = this.data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    this._flush();
    return value;
  }

  _flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

function cleanName(name) {
  return String(name || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSafeKey(key) {
  return Boolean(key) && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateName(name) {
  const cleaned = cleanName(name);
  if (!cleaned) throw new UserError('Playlist name cannot be empty.', { code: 'INVALID_NAME' });
  if (cleaned.length > NAME_MAX_LENGTH) {
    throw new UserError(`Playlist name must be at most ${NAME_MAX_LENGTH} characters.`, { code: 'INVALID_NAME' });
  }
  const hasControlChar = [...cleaned].some((ch) => {
    const code = ch.codePointAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (hasControlChar) {
    throw new UserError('Playlist name contains invalid characters.', { code: 'INVALID_NAME' });
  }
  return cleaned;
}

function serializeTrack(track) {
  if (!track || !track.url) return null;
  const source = track.source || 'youtube';
  const id = String(track.id || track.url);
  const rawDuration = Number(track.duration);
  return {
    id,
    title: String(track.title || 'Unknown title').slice(0, 200),
    artist: track.artist ? String(track.artist).slice(0, 200) : null,
    duration: Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0,
    thumbnail: track.thumbnail || null,
    url: String(track.url),
    source,
    isLive: Boolean(track.isLive),
  };
}

function trackKey(track) {
  return `${track.source || 'youtube'}:${track.id || track.url}`;
}

function sameName(a, b) {
  return cleanName(a).toLowerCase() === cleanName(b).toLowerCase();
}

/**
 * Persistent per-guild saved playlists.
 *
 * The main bot passes its shared JSON Store (getPath/setPath); the standalone
 * music bot falls back to a small atomic JSON file store. Data is always
 * scoped by guildId and every mutating operation checks ownership.
 */
class PlaylistStore {
  constructor({ store = null, config = {}, logger = null } = {}) {
    this.logger = logger;
    this.store = store || new JsonFileStore(path.join(config.databaseDir || process.cwd(), 'playlists.json'));
    this.maxPlaylists = Number.isFinite(Number(config.maxPlaylists))
      ? Math.max(1, Math.min(100, Number(config.maxPlaylists)))
      : DEFAULT_MAX_PLAYLISTS;
    this.maxTracks = Number.isFinite(Number(config.maxPlaylistTracks))
      ? Math.max(1, Math.min(5000, Number(config.maxPlaylistTracks)))
      : DEFAULT_MAX_TRACKS;
  }

  _all() {
    const data = this.store.getPath(STORE_KEY, {});
    return data && typeof data === 'object' ? data : {};
  }

  _save(all) {
    this.store.setPath(STORE_KEY, all);
  }

  _guild(all, guildId) {
    if (!isSafeKey(String(guildId || ''))) {
      throw new UserError('Invalid server for playlists.', { code: 'INVALID_GUILD' });
    }
    const key = String(guildId);
    if (!isPlainObject(all[key])) all[key] = {};
    return all[key];
  }

  _readGuild(all, guildId) {
    const key = String(guildId || '');
    if (!isSafeKey(key) || !isPlainObject(all[key])) return {};
    return all[key];
  }

  _assertOwner(ownerId) {
    if (!isSafeKey(String(ownerId || ''))) {
      throw new UserError('Invalid playlist owner.', { code: 'INVALID_OWNER' });
    }
  }

  _newId(guildMap) {
    for (let i = 0; i < 5; i += 1) {
      const id = randomUUID().replace(/-/g, '').slice(0, 10);
      if (!guildMap[id]) return id;
    }
    return randomUUID().replace(/-/g, '');
  }

  _owned(guildMap, ownerId, nameOrId) {
    const key = cleanName(nameOrId);
    if (!key) return null;
    if (Object.prototype.hasOwnProperty.call(guildMap, key) && guildMap[key] && guildMap[key].ownerId === ownerId) {
      return guildMap[key];
    }
    return (
      Object.values(guildMap).find((p) => p && p.ownerId === ownerId && (sameName(p.name, key) || p.id === key)) || null
    );
  }

  _accessible(guildMap, userId, nameOrId) {
    const key = cleanName(nameOrId);
    if (!key) throw new UserError('Provide a playlist name or ID.', { code: 'MISSING_PLAYLIST' });
    const owned = this._owned(guildMap, userId, key);
    if (owned) return owned;
    const all = Object.values(guildMap).filter((p) => p && typeof p === 'object');
    const exact = all.find((p) => p.id === key);
    if (exact) {
      if (!exact.shared) throw new UserError('You do not have access to that playlist.', { code: 'NOT_OWNER' });
      return exact;
    }
    const matches = all.filter((p) => sameName(p.name, key));
    const shared = matches.filter((p) => p.shared);
    if (shared.length === 1) return shared[0];
    if (shared.length > 1) {
      throw new UserError('More than one shared playlist has that name. Use its ID.', { code: 'AMBIGUOUS_PLAYLIST' });
    }
    if (matches.length > 0) throw new UserError('You do not have access to that playlist.', { code: 'NOT_OWNER' });
    throw new UserError('Playlist not found.', { code: 'PLAYLIST_NOT_FOUND' });
  }

  _requireOwner(guildMap, ownerId, nameOrId) {
    const playlist = this._owned(guildMap, ownerId, nameOrId);
    if (playlist) return playlist;
    const key = cleanName(nameOrId);
    const exists = Object.values(guildMap).some((p) => p && (p.id === key || sameName(p.name, key)));
    if (exists) throw new UserError('You do not own that playlist.', { code: 'NOT_OWNER' });
    throw new UserError('Playlist not found.', { code: 'PLAYLIST_NOT_FOUND' });
  }

  /** Resolve a playlist the user owns (never a shared one). */
  requireOwned(guildId, ownerId, nameOrId) {
    this._assertOwner(ownerId);
    const guildMap = this._readGuild(this._all(), guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    if (!Array.isArray(playlist.tracks)) playlist.tracks = [];
    return playlist;
  }

  create(guildId, ownerId, name) {
    this._assertOwner(ownerId);
    const clean = validateName(name);
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const owned = Object.values(guildMap).filter((p) => p.ownerId === ownerId);
    if (owned.length >= this.maxPlaylists) {
      throw new UserError(`You can only keep ${this.maxPlaylists} saved playlists.`, { code: 'PLAYLIST_LIMIT' });
    }
    if (owned.some((p) => sameName(p.name, clean))) {
      throw new UserError('You already have a playlist with that name.', { code: 'DUPLICATE_NAME' });
    }
    const now = Date.now();
    const id = this._newId(guildMap);
    const playlist = { id, ownerId, name: clean, shared: false, createdAt: now, updatedAt: now, tracks: [] };
    guildMap[id] = playlist;
    this._save(all);
    if (this.logger) this.logger.info('playlist created', { guildId, ownerId, id });
    return playlist;
  }

  list(guildId, userId) {
    const guildMap = this._readGuild(this._all(), guildId);
    const owned = [];
    const shared = [];
    for (const playlist of Object.values(guildMap)) {
      if (!playlist || typeof playlist !== 'object') continue;
      if (playlist.ownerId === userId) owned.push(playlist);
      else if (playlist.shared) shared.push(playlist);
    }
    owned.sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || String(a.name || '').localeCompare(String(b.name || '')),
    );
    shared.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    return { owned, shared };
  }

  view(guildId, userId, nameOrId) {
    const guildMap = this._readGuild(this._all(), guildId);
    const playlist = this._accessible(guildMap, userId, nameOrId);
    if (!Array.isArray(playlist.tracks)) playlist.tracks = [];
    return playlist;
  }

  addTracks(guildId, ownerId, nameOrId, tracks) {
    const list = (Array.isArray(tracks) ? tracks : [tracks]).map(serializeTrack).filter(Boolean);
    if (!list.length) throw new UserError('No playable track was found.', { code: 'EMPTY_TRACKS' });
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    if (!Array.isArray(playlist.tracks)) playlist.tracks = [];
    const keys = new Set(playlist.tracks.map(trackKey));
    const added = [];
    const skipped = [];
    for (const track of list) {
      const key = trackKey(track);
      if (keys.has(key)) {
        skipped.push({ track, reason: 'duplicate' });
        continue;
      }
      if (playlist.tracks.length >= this.maxTracks) {
        skipped.push({ track, reason: 'full' });
        continue;
      }
      keys.add(key);
      playlist.tracks.push(track);
      added.push(track);
    }
    if (added.length > 0) {
      playlist.updatedAt = Date.now();
      this._save(all);
    }
    return { playlist, added, skipped };
  }

  removeTrack(guildId, ownerId, nameOrId, indexOrId) {
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    if (!Array.isArray(playlist.tracks)) playlist.tracks = [];
    const index = typeof indexOrId === 'number' ? indexOrId - 1 : playlist.tracks.findIndex((t) => t.id === indexOrId);
    if (!Number.isInteger(index) || index < 0 || index >= playlist.tracks.length) {
      throw new UserError('Track number is out of range.', { code: 'INVALID_INDEX' });
    }
    const [removed] = playlist.tracks.splice(index, 1);
    playlist.updatedAt = Date.now();
    this._save(all);
    return { playlist, track: removed };
  }

  clearTracks(guildId, ownerId, nameOrId) {
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    const removed = Array.isArray(playlist.tracks) ? playlist.tracks.length : 0;
    playlist.tracks = [];
    playlist.updatedAt = Date.now();
    this._save(all);
    return { playlist, removed };
  }

  rename(guildId, ownerId, nameOrId, newName) {
    const clean = validateName(newName);
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    const clash = Object.values(guildMap).some(
      (p) => p.ownerId === ownerId && p.id !== playlist.id && sameName(p.name, clean),
    );
    if (clash) throw new UserError('You already have a playlist with that name.', { code: 'DUPLICATE_NAME' });
    playlist.name = clean;
    playlist.updatedAt = Date.now();
    this._save(all);
    return playlist;
  }

  setShared(guildId, ownerId, nameOrId, shared) {
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    playlist.shared = Boolean(shared);
    playlist.updatedAt = Date.now();
    this._save(all);
    return playlist;
  }

  delete(guildId, ownerId, nameOrId) {
    const all = this._all();
    const guildMap = this._guild(all, guildId);
    const playlist = this._requireOwner(guildMap, ownerId, nameOrId);
    delete guildMap[playlist.id];
    this._save(all);
    if (this.logger) this.logger.info('playlist deleted', { guildId, ownerId, id: playlist.id });
    return playlist;
  }
}

module.exports = { PlaylistStore, JsonFileStore, serializeTrack, trackKey, validateName };
