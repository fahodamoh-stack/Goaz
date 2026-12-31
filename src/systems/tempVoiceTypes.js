'use strict';

// TempVoice room types.
//
// The spec asks for up to five room types, each with its own creation voice
// room and its own defaults, plus presets for events, squad and private.
// Types come from `config.tempVoice.types` (optional). Anything the config
// leaves out falls back to the built-in list below, and the list is capped at
// MAX_TYPES so the lobby select menu always fits in one message.
//
// A type's defaults drive a new room: name, user limit, lock, chat mode
// (open / locked / none), join-muted and the waiting room. The room owner's
// remembered choices (see TempVoice.ownerMemory) win over the type defaults.

const MAX_TYPES = 5;
const CHAT_MODES = ['open', 'locked', 'none'];
// The room name, in one place: this prefix and the room's number —
// "Glory TempVc #1". The server name is not part of it; a numbered or
// per-member variant keeps the same shape ("Glory TempVc #2 فهد").
const ROOM_NAME_PREFIX = 'Glory TempVc #';
const DEFAULT_ROOM_NAME = '੭୧-𝙜֟𝗹𑄝ִ𝗼𝗿𝘆๋';

function roomNameFor(_guild, { index = 1, member = null } = {}) {
  const number = Number(index) > 0 ? Math.floor(Number(index)) : 1;
  const who = member ? String(member.displayName || member.user?.username || '').trim() : '';
  return `${ROOM_NAME_PREFIX}${number}${who ? ` ${who}` : ''}`.slice(0, 100);
}

// Presets for the three room kinds the spec names: events, squads, private.
const PRESETS = {
  event: { limit: 0, locked: false, chat: 'open', joinMuted: true, waiting: false },
  squad: { limit: 10, locked: false, chat: 'open', joinMuted: false, waiting: false },
  private: { limit: 5, locked: true, chat: 'locked', joinMuted: false, waiting: true },
};

// Five built-in types: عام (public), سكواد (squad), فعالية (event),
// خاص (private), صامت (quiet). The first one is the default type.
const DEFAULT_TYPES = [
  {
    key: 'public',
    label: 'عام',
    emojiKey: 'tvName',
    preset: null,
    defaults: { limit: 0, locked: false, chat: 'open', joinMuted: false, waiting: false },
  },
  { key: 'squad', label: 'سكواد', emojiKey: 'tvTrusted', preset: 'squad', defaults: PRESETS.squad },
  { key: 'event', label: 'فعالية', emojiKey: 'tvTime', preset: 'event', defaults: PRESETS.event },
  { key: 'private', label: 'خاص', emojiKey: 'tvPrivacy', preset: 'private', defaults: PRESETS.private },
  {
    key: 'quiet',
    label: 'صامت',
    emojiKey: 'tvBlock',
    preset: null,
    defaults: { limit: 0, locked: false, chat: 'locked', joinMuted: true, waiting: false },
  },
];

const CHAT_LABELS = { open: 'مفتوح', locked: 'مقفل', none: 'مخفي' };

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function clampLimit(value, fallback = 0) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : fallback;
}

function normalizeChat(mode, fallback = 'open') {
  const m = String(mode || '');
  return CHAT_MODES.includes(m) ? m : fallback;
}

function normalizeDefaults(raw, fallback) {
  const d = isObject(raw) ? raw : {};
  const base = isObject(fallback) ? fallback : {};
  return {
    name: d.name ? String(d.name).slice(0, 100) : base.name || null,
    limit: clampLimit(d.limit, clampLimit(base.limit, 0)),
    locked: d.locked === undefined ? Boolean(base.locked) : Boolean(d.locked),
    chat: normalizeChat(d.chat, normalizeChat(base.chat)),
    joinMuted: d.joinMuted === undefined ? Boolean(base.joinMuted) : Boolean(d.joinMuted),
    waiting: d.waiting === undefined ? Boolean(base.waiting) : Boolean(d.waiting),
    timeMinutes: clampLimit(d.timeMinutes, clampLimit(base.timeMinutes, 0)),
  };
}

function normalizeType(raw, fallback) {
  const r = isObject(raw) ? raw : {};
  const f = isObject(fallback) ? fallback : DEFAULT_TYPES[0];
  return {
    key: String(r.key || f.key),
    label: String(r.label || f.label),
    emojiKey: String(r.emojiKey || f.emojiKey),
    preset: r.preset || f.preset || null,
    creationChannelId: r.creationChannelId ? String(r.creationChannelId) : null,
    defaults: normalizeDefaults(r.defaults, f.defaults),
  };
}

// The active type list: the five built-ins, each overridable from config, then
// any extra configured types until MAX_TYPES is reached.
function types(app) {
  const cfg = isObject(app && app.config && app.config.tempVoice) ? app.config.tempVoice : {};
  const configured = Array.isArray(cfg.types) ? cfg.types.filter(isObject) : [];
  const list = DEFAULT_TYPES.map((fallback) =>
    normalizeType(
      configured.find((t) => String(t.key) === fallback.key),
      fallback,
    ),
  );
  for (const raw of configured) {
    if (list.length >= MAX_TYPES) break;
    if (!raw.key || list.some((t) => t.key === String(raw.key))) continue;
    list.push(normalizeType(raw, { key: String(raw.key), label: String(raw.label || raw.key) }));
  }
  return list.slice(0, MAX_TYPES);
}

function typeByKey(app, key) {
  if (!key) return null;
  return types(app).find((t) => t.key === String(key)) || null;
}

function defaultType(app) {
  return types(app)[0] || null;
}

// Where a type's "join to create" voice room lives: the type's own configured
// channel, then the one the one-click setup created, then — for the default
// type only — the legacy config.channels.tempVoiceCreator.
function creationChannelId(app, type) {
  if (!type) return null;
  if (type.creationChannelId) return type.creationChannelId;
  const setup = (app && app.store && app.store.getPath && app.store.getPath('settings.tempVoiceSetup')) || {};
  const fromSetup = isObject(setup.creators) ? setup.creators[type.key] : null;
  if (fromSetup) return String(fromSetup);
  const first = defaultType(app);
  if (first && first.key === type.key) return (app.config.channels || {}).tempVoiceCreator || null;
  return null;
}

// Which type (if any) a voice channel is the creation room of.
function typeForCreatorChannel(app, channelId) {
  if (!channelId) return null;
  const id = String(channelId);
  const list = types(app);
  const hit = list.find((t) => creationChannelId(app, t) === id);
  if (hit) return hit;
  const legacy = String((app.config.channels || {}).tempVoiceCreator || '');
  if (legacy && legacy === id) return list[0] || null;
  return null;
}

function chatLabel(mode) {
  return CHAT_LABELS[normalizeChat(mode)] || CHAT_LABELS.open;
}

module.exports = {
  MAX_TYPES,
  CHAT_MODES,
  CHAT_LABELS,
  DEFAULT_ROOM_NAME,
  ROOM_NAME_PREFIX,
  roomNameFor,
  DEFAULT_TYPES,
  PRESETS,
  types,
  typeByKey,
  defaultType,
  creationChannelId,
  typeForCreatorChannel,
  normalizeChat,
  normalizeDefaults,
  clampLimit,
  chatLabel,
};
