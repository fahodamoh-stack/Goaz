'use strict';

// Per-guild music settings, stored in the `musicSettings` DB collection
// (key = guildId). Every field has a safe default so a fresh guild works
// with zero configuration; the Music Settings panel rewrites them live.

const COLLECTION = 'musicSettings';

const DEFAULT_SETTINGS = {
  djRoleId: null, // role allowed to control playback besides the room owner/admins
  textChannelId: null, // preferred text channel for panels (null = per-room/chat fallback)
  defaultVolume: 80, // 0-100, applied to new players
  voteSkip: false, // true = regular members vote before a skip
  autoDisconnect: true, // leave after idleSeconds with nobody listening
  mode247: false, // stay in the voice channel even when idle/empty
  idleSeconds: 60, // wait this long with an empty room before leaving
  language: 'en', // 'en' | 'ar'
};

function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const vol = Number(s.defaultVolume);
  s.defaultVolume = Number.isFinite(vol) ? Math.min(100, Math.max(0, Math.round(vol))) : DEFAULT_SETTINGS.defaultVolume;
  const idle = Number(s.idleSeconds);
  s.idleSeconds = Number.isFinite(idle) ? Math.min(3600, Math.max(0, Math.round(idle))) : DEFAULT_SETTINGS.idleSeconds;
  s.language = s.language === 'ar' ? 'ar' : 'en';
  s.voteSkip = Boolean(s.voteSkip);
  s.autoDisconnect = s.autoDisconnect !== false;
  s.mode247 = Boolean(s.mode247);
  s.djRoleId = s.djRoleId || null;
  s.textChannelId = s.textChannelId || null;
  return s;
}

function getSettings(app, guildId) {
  return normalizeSettings(app.store.collection(COLLECTION).get(String(guildId)));
}

function saveSettings(app, guildId, patch) {
  const next = normalizeSettings({ ...getSettings(app, guildId), ...(patch || {}) });
  app.store.collection(COLLECTION).set(String(guildId), next);
  return next;
}

module.exports = { COLLECTION, DEFAULT_SETTINGS, normalizeSettings, getSettings, saveSettings };
