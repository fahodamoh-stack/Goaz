'use strict';

// TempVoice room log.
//
// Every room action can be written to one admin log channel, with a toggle per
// event (the spec asks for eleven events). Each entry names the member it is
// about, with their avatar, so a moderator can read the log without opening
// Discord's audit log.
//
// Toggles live in the store at settings.tempVoiceLog.events:
//   { create: true, delete: true, ... }
// Missing keys mean "on"; an explicit false turns that event off.

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');

// The eleven logged events, in the order they appear in `.tvlog`.
const LOG_EVENTS = [
  { key: 'create', label: 'Room opened' },
  { key: 'delete', label: 'Room deleted' },
  { key: 'rename', label: 'Rename' },
  { key: 'limit', label: 'Limit changed' },
  { key: 'lock', label: 'Lock / unlock' },
  { key: 'chat', label: 'Chat Mode' },
  { key: 'join', label: 'Member joined' },
  { key: 'leave', label: 'Member left' },
  { key: 'kick', label: 'Kick Member' },
  { key: 'block', label: 'Block Member' },
  { key: 'voice', label: 'Mute / speak' },
];

const EVENT_KEYS = LOG_EVENTS.map((e) => e.key);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function settings(app) {
  const raw = app.store.getPath('settings.tempVoiceLog');
  return isObject(raw) ? raw : {};
}

// Per-event toggles, defaulting to on.
function states(app) {
  const stored = isObject(settings(app).events) ? settings(app).events : {};
  const out = {};
  for (const key of EVENT_KEYS) out[key] = stored[key] !== false;
  return out;
}

function enabled(app, key) {
  if (!EVENT_KEYS.includes(String(key))) return false;
  return states(app)[String(key)];
}

function setEnabled(app, key, on) {
  if (!EVENT_KEYS.includes(String(key))) return null;
  const next = { ...states(app), [String(key)]: Boolean(on) };
  app.store.setPath('settings.tempVoiceLog', { ...settings(app), events: next });
  return next[String(key)];
}

// The admin channel the log is written to: the one the one-click setup made,
// then an explicit setting, then config. With none of those the log is off —
// silently skipping beats dumping room noise into the general log room.
function logChannelId(app) {
  const setup = app.store.getPath('settings.tempVoiceSetup');
  if (isObject(setup) && setup.logChannelId) return String(setup.logChannelId);
  const stored = settings(app).channelId;
  if (stored) return String(stored);
  const cfg = isObject(app.config.tempVoice) ? app.config.tempVoice : {};
  if (cfg.logChannelId) return String(cfg.logChannelId);
  const channels = app.config.channels || {};
  if (channels.tempVoiceLogs) return String(channels.tempVoiceLogs);
  return null;
}

async function resolveLogChannel(app) {
  const id = logChannelId(app);
  if (!id) return null;
  const cached = app.client.channels.cache.get(id);
  if (cached && typeof cached.send === 'function') return cached;
  try {
    const fetched = await app.client.channels.fetch(id);
    if (fetched && typeof fetched.send === 'function') return fetched;
  } catch (err) {
    warn('tempVoiceLog', `log channel ${id} is unavailable`, err);
  }
  return null;
}

function memberName(member) {
  if (!member) return 'TempVoice';
  return member.displayName || member.user?.username || String(member.id || 'TempVoice');
}

function memberAvatar(member) {
  try {
    return (member && member.displayAvatarURL && member.displayAvatarURL({ size: 128 })) || undefined;
  } catch (_) {
    return undefined;
  }
}

/**
 * Writes one room event to the admin log channel.
 * @param {object} app
 * @param {string} key one of LOG_EVENTS
 * @param {{member?: object|null, roomName?: string|null, roomId?: string|null,
 *          actor?: object|null, detail?: string|null}} entry
 * @returns {Promise<boolean>} true when a message was sent
 */
async function logEvent(app, key, entry = {}) {
  const eventKey = String(key);
  if (!EVENT_KEYS.includes(eventKey)) return false;
  if (!enabled(app, eventKey)) return false;
  const channel = await resolveLogChannel(app);
  if (!channel) return false;
  const def = LOG_EVENTS.find((e) => e.key === eventKey);
  const member = entry.member || null;
  const lines = [];
  if (entry.roomName) lines.push(`**Room:** ${entry.roomName}`);
  else if (entry.roomId) lines.push(`**Room:** <#${entry.roomId}>`);
  if (member?.id) lines.push(`**Member:** <@${member.id}>`);
  if (entry.actor?.id && entry.actor.id !== member?.id) lines.push(`**By:** <@${entry.actor.id}>`);
  if (entry.detail) lines.push(`**Details:** ${entry.detail}`);
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setAuthor({
      name: `${memberName(member)} — ${def ? def.label : eventKey}`,
      iconURL: memberAvatar(member),
    })
    .setDescription(lines.join('\n') || def?.label || eventKey)
    .setFooter({ text: 'TempVoice' })
    .setTimestamp(new Date());
  try {
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    warn('tempVoiceLog', `could not write the ${eventKey} event`, err);
    return false;
  }
}

module.exports = {
  LOG_EVENTS,
  EVENT_KEYS,
  states,
  enabled,
  setEnabled,
  logChannelId,
  logEvent,
};
