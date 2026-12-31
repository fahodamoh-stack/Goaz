'use strict';

// TempVoice room stats.
//
// The spec asks for three numbers: rooms opened per day, the busiest hour, and
// per-member hours and rooms. Everything is kept in one store collection
// (`tempVoiceStats`) so it survives restarts:
//
//   {
//     days:     { '2026-12-31': 4, ... }        rooms opened that day
//     hours:    { '0': 1, ..., '23': 0 }        rooms opened in that hour
//     members:  { id: { ms, rooms, name } }     time in rooms + rooms opened
//     sessions: { id: { roomId, since } }       who is in a room right now
//     totals:   { rooms: 12 }
//   }
//
// Sessions are opened when a member joins a temp room and closed when they
// leave, so "hours" means time actually spent in temp rooms.

const COLLECTION = 'tempVoiceStats';
const MAX_DAYS = 120;
const MAX_MEMBERS = 1000;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function read(app) {
  const raw = app.store.collection(COLLECTION).get('data');
  const data = isObject(raw) ? raw : {};
  return {
    days: isObject(data.days) ? data.days : {},
    hours: isObject(data.hours) ? data.hours : {},
    members: isObject(data.members) ? data.members : {},
    sessions: isObject(data.sessions) ? data.sessions : {},
    totals: isObject(data.totals) ? data.totals : { rooms: 0 },
  };
}

function write(app, data) {
  const days = Object.keys(data.days).sort().slice(-MAX_DAYS);
  const trimmedDays = {};
  for (const key of days) trimmedDays[key] = data.days[key];
  const memberEntries = Object.entries(data.members).sort((a, b) => (b[1]?.ms || 0) - (a[1]?.ms || 0));
  const trimmedMembers = {};
  for (const [id, entry] of memberEntries.slice(0, MAX_MEMBERS)) trimmedMembers[id] = entry;
  app.store.collection(COLLECTION).set('data', {
    days: trimmedDays,
    hours: data.hours,
    members: trimmedMembers,
    sessions: data.sessions,
    totals: { rooms: Number(data.totals?.rooms) || 0 },
  });
}

function dateKey(at = Date.now()) {
  const d = new Date(at);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

function memberEntry(data, memberId, name) {
  const id = String(memberId);
  const current = isObject(data.members[id]) ? data.members[id] : { ms: 0, rooms: 0, name: null };
  return { ...current, name: name || current.name || null };
}

// A room was opened: count it for the day, the hour and its owner.
function recordRoomOpen(app, { ownerId = null, name = null, at = Date.now() } = {}) {
  const data = read(app);
  const day = dateKey(at);
  data.days[day] = (Number(data.days[day]) || 0) + 1;
  const hour = String(new Date(at).getHours());
  data.hours[hour] = (Number(data.hours[hour]) || 0) + 1;
  data.totals = { rooms: (Number(data.totals?.rooms) || 0) + 1 };
  if (ownerId) {
    const entry = memberEntry(data, ownerId, name);
    data.members[String(ownerId)] = { ...entry, rooms: (Number(entry.rooms) || 0) + 1 };
  }
  write(app, data);
  return data.totals.rooms;
}

function startSession(app, { memberId, roomId, name = null, at = Date.now() } = {}) {
  if (!memberId || !roomId) return false;
  const data = read(app);
  const id = String(memberId);
  if (isObject(data.sessions[id]) && data.sessions[id].roomId !== String(roomId)) endSession(app, { memberId: id, at });
  const fresh = read(app);
  fresh.sessions[id] = { roomId: String(roomId), since: at };
  if (name) fresh.members[id] = memberEntry(fresh, id, name);
  write(app, fresh);
  return true;
}

function endSession(app, { memberId, at = Date.now() } = {}) {
  if (!memberId) return 0;
  const data = read(app);
  const id = String(memberId);
  const session = isObject(data.sessions[id]) ? data.sessions[id] : null;
  if (!session) return 0;
  const ms = Math.max(0, at - (Number(session.since) || at));
  delete data.sessions[id];
  const entry = memberEntry(data, id);
  data.members[id] = { ...entry, ms: (Number(entry.ms) || 0) + ms };
  write(app, data);
  return ms;
}

// Closes every session open on a room (the room was deleted or expired).
function endSessionsForRoom(app, roomId) {
  if (!roomId) return 0;
  const data = read(app);
  const ids = Object.entries(data.sessions)
    .filter(([, session]) => isObject(session) && String(session.roomId) === String(roomId))
    .map(([id]) => id);
  for (const id of ids) endSession(app, { memberId: id });
  return ids.length;
}

function summary(app, { days = 7, at = Date.now() } = {}) {
  const data = read(app);
  const wanted = Math.max(1, Math.min(Number(days) || 7, MAX_DAYS));
  const perDay = [];
  for (let i = wanted - 1; i >= 0; i -= 1) {
    const key = dateKey(at - i * 86400000);
    perDay.push({ date: key, count: Number(data.days[key]) || 0 });
  }
  let busiestHour = null;
  for (const [hour, count] of Object.entries(data.hours)) {
    const n = Number(count) || 0;
    if (n <= 0) continue;
    if (!busiestHour || n > busiestHour.count) busiestHour = { hour: Number(hour), count: n };
  }
  const members = Object.entries(data.members)
    .map(([id, entry]) => ({
      id,
      name: entry?.name || null,
      ms: Number(entry?.ms) || 0,
      rooms: Number(entry?.rooms) || 0,
    }))
    .filter((m) => m.ms > 0 || m.rooms > 0)
    .sort((a, b) => b.ms - a.ms || b.rooms - a.rooms);
  return {
    totalRooms: Number(data.totals?.rooms) || 0,
    perDay,
    busiestHour,
    members,
    liveSessions: Object.keys(data.sessions).length,
  };
}

function hours(ms) {
  const value = Math.max(0, Number(ms) || 0) / 3600000;
  return Math.round(value * 10) / 10;
}

module.exports = {
  COLLECTION,
  recordRoomOpen,
  startSession,
  endSession,
  endSessionsForRoom,
  summary,
  hours,
  dateKey,
};
