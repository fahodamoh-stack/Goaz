'use strict';

// Persisted switches for the logging system.
//
//   settings.logging.categories.<category>.channel   room id (null = route's room)
//   settings.logging.categories.<category>.enabled   category on/off
//   settings.logging.events.<eventId>                one event on/off
//
// Nothing is written until the owner changes something, so an existing
// database keeps working untouched: an unset category channel falls back to
// the legacy log room that category already used, and an unset event toggle
// falls back to the catalog default.

const catalog = require('./catalog');

const CATEGORY_BASE = (key) => `settings.logging.categories.${key}`;
const EVENT_BASE = (id) => `settings.logging.events.${id}`;

function get(app, path) {
  return app?.store?.getPath ? app.store.getPath(path) : undefined;
}

function set(app, path, value) {
  if (value === undefined) app.store.deletePath(path);
  else app.store.setPath(path, value);
}

/** Room a category writes to: owner's choice, else the legacy room for that category. */
function categoryChannel(app, key) {
  const cat = catalog.category(key);
  if (!cat) return null;
  const stored = get(app, `${CATEGORY_BASE(cat.key)}.channel`);
  if (stored) return stored;
  return app.settings?.logChannel ? app.settings.logChannel(cat.route) : null;
}

function categoryEnabled(app, key) {
  const cat = catalog.category(key);
  if (!cat) return false;
  const stored = get(app, `${CATEGORY_BASE(cat.key)}.enabled`);
  return typeof stored === 'boolean' ? stored : true;
}

function eventEnabled(app, id) {
  const ev = catalog.event(id);
  if (!ev) return false;
  const stored = get(app, EVENT_BASE(ev.id));
  if (typeof stored === 'boolean') return stored;
  return ev.default !== false;
}

/** True only when the event is on, its category is on and a room is set. */
function shouldLog(app, id) {
  const ev = catalog.event(id);
  if (!ev) return false;
  if (!categoryEnabled(app, ev.category)) return false;
  if (!eventEnabled(app, ev.id)) return false;
  return Boolean(categoryChannel(app, ev.category));
}

function setCategoryChannel(app, key, channelId) {
  const cat = catalog.category(key);
  if (!cat) return false;
  if (channelId === null) set(app, `${CATEGORY_BASE(cat.key)}.channel`, undefined);
  else set(app, `${CATEGORY_BASE(cat.key)}.channel`, String(channelId));
  return true;
}

function setCategoryEnabled(app, key, on) {
  const cat = catalog.category(key);
  if (!cat) return false;
  set(app, `${CATEGORY_BASE(cat.key)}.enabled`, Boolean(on));
  return true;
}

function setEventEnabled(app, id, on) {
  const ev = catalog.event(id);
  if (!ev) return false;
  set(app, EVENT_BASE(ev.id), Boolean(on));
  return true;
}

/** Back to the catalog default (removes the override, keeps the database clean). */
function resetEvent(app, id) {
  const ev = catalog.event(id);
  if (!ev) return false;
  set(app, EVENT_BASE(ev.id), undefined);
  return true;
}

/** Every category with its room, on/off state and per-event state, for commands and tests. */
function summary(app) {
  return catalog.CATEGORIES.map((cat) => ({
    key: cat.key,
    label: cat.label,
    labelAr: cat.labelAr,
    channel: categoryChannel(app, cat.key),
    enabled: categoryEnabled(app, cat.key),
    events: cat.events.map((ev) => ({
      id: ev.id,
      label: ev.label,
      labelAr: ev.labelAr,
      enabled: eventEnabled(app, ev.id),
      overridden: typeof get(app, EVENT_BASE(ev.id)) === 'boolean',
    })),
  }));
}

/** Count of events that would log right now (used by /logs and the tests). */
function activeCount(app) {
  return catalog.EVENT_IDS.filter((id) => shouldLog(app, id)).length;
}

module.exports = {
  categoryChannel,
  categoryEnabled,
  eventEnabled,
  shouldLog,
  setCategoryChannel,
  setCategoryEnabled,
  setEventEnabled,
  resetEvent,
  summary,
  activeCount,
};
