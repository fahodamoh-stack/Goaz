'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ChannelType, OverwriteType, PermissionFlagsBits } = require('discord.js');
const { warn } = require('../utils/errors');

// Roles & channels backup ("حفظ الرولات والرومات") with /rc recovery.
//
// One engine, two doors: the automatic snapshots, `.rc` and `/rc` all go
// through the functions here, and `/rec` stays as the short legacy alias that
// calls the same code (save = snapshot now, restore = latest good snapshot).
//
// Storage:
// - `backups.<guildId>.current` / `.previous` in the JSON store: the last
//   known-good structure (the default restore target).
// - `backups.<guildId>.history`: a rolling index (newest first) of snapshot
//   metadata, bounded by `limits` (the newest N, plus one per hour for a day).
// - `data/snapshots/<guildId>/<takenAt>-<source>-<id>.json`: the snapshot
//   bodies, one file each, written temp-then-rename. Keeping the bodies out of
//   the JSON store means a snapshot never makes the store rewrite megabytes on
//   every unrelated save.
//
// Snapshots are taken automatically every 30 minutes (configurable), and
// (debounced) whenever roles or channels change. A snapshot whose role or
// channel count fell off a cliff (a nuke) is recorded in the history but never
// becomes the default restore target, so the good state stays one command away.
//
// A snapshot also carries the member side of the server: each member's roles
// and their coins / level record, so a wipe can be undone member by member.
// The bulk restore only ever adds roles back; it never touches coins or levels
// (one member's data can be restored on purpose, see `restoreMembers`).
//
// A restore:
// - recreates what was deleted, edits back what changed,
// - matches a missing item by name before creating a duplicate,
// - never deletes roles that were added after the snapshot unless `exact` is
//   asked for, and never deletes channels at all (a channel carries messages a
//   snapshot cannot bring back),
// - never touches @everyone, admin roles or managed (integration/bot) roles,
// - writes a pre-restore snapshot first, so the restore itself can be undone,
// - retries on rate limits instead of dying half way, and paces its writes.

const ADMIN_BIT = 1n << 3n;
const DEBOUNCE_MS = 5000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const DEFAULT_INTERVAL_MINUTES = 30;

// Tunables. Tests set paceMs to 0 so a restore does not sleep for real.
const limits = {
  intervalMinutes: DEFAULT_INTERVAL_MINUTES,
  keepRecent: 24, // newest snapshots kept unconditionally (12h at 30 min)
  keepHourlyHours: 24, // plus one per hour for the last day
  maxSnapshots: 48,
  paceMs: 120,
  retryAttempts: 3,
  maxRetryDelayMs: 30000,
};

const timers = new Map(); // guildId -> debounced change snapshot timer
const autoTimers = new Map(); // guildId -> periodic snapshot interval
const inflight = new Set(); // guildIds with a background snapshot running
const pending = new Map(); // confirm token -> planned restore

// Guild-level management bits must never be granted/denied through a channel
// overwrite (Discord ignores most of them there, but a tampered snapshot must
// not smuggle privileged permissions back into permission overwrites either).
const DANGEROUS_OVERWRITE_BITS = [
  'Administrator',
  'ManageGuild',
  'ManageRoles',
  'KickMembers',
  'BanMembers',
  'ManageChannels',
  'ManageWebhooks',
  'ManageNicknames',
  'ManageEmojisAndStickers',
  'ManageEvents',
  'ModerateMembers',
  'ViewAuditLog',
  'ViewGuildInsights',
  'CreateGuildExpressions',
  'CreateEvents',
].reduce((mask, key) => mask | (PermissionFlagsBits[key] ?? 0n), 0n);

// Which channel types accept which editable field. Anything else is skipped so
// a restore never sends an invalid payload to the API.
const TOPIC_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildStageVoice, 15]);
const NSFW_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildAnnouncement, 15]);
const SLOWMODE_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildAnnouncement, 15]);

function toOverwriteBits(value) {
  try {
    if (value === undefined || value === null) return 0n;
    if (typeof value === 'bigint') return value;
    if (typeof value === 'object' && value.bitfield !== undefined) return BigInt(value.bitfield);
    return BigInt(value);
  } catch (_) {
    return 0n;
  }
}

function stripDangerousBits(bits) {
  return toOverwriteBits(bits) & ~DANGEROUS_OVERWRITE_BITS;
}

function overwriteTypeOf(o) {
  if (o?.type === OverwriteType.Member || o?.type === 'member' || o?.type === 1) return OverwriteType.Member;
  return OverwriteType.Role;
}

function captureOverwrites(channel) {
  const cache = channel?.permissionOverwrites?.cache;
  if (!cache || typeof cache.values !== 'function') return [];
  const out = [];
  for (const o of cache.values()) {
    if (!o || o.id === undefined || o.id === null) continue;
    out.push({
      id: String(o.id),
      type: overwriteTypeOf(o),
      allow: toOverwriteBits(o.allow).toString(),
      deny: toOverwriteBits(o.deny).toString(),
    });
  }
  return out;
}

// Normalizes the channel's live overwrites into the same shape as resolved
// snapshot overwrites so we can skip no-op permission updates.
function liveOverwrites(channel) {
  const cache = channel?.permissionOverwrites?.cache;
  if (!cache || typeof cache.values !== 'function') return [];
  const out = [];
  for (const o of cache.values()) {
    if (!o || o.id === undefined || o.id === null) continue;
    out.push({
      id: String(o.id),
      type: overwriteTypeOf(o),
      allow: toOverwriteBits(o.allow),
      deny: toOverwriteBits(o.deny),
    });
  }
  return out;
}

// Resolves a snapshot's overwrites against the current guild:
// - @everyone is always valid,
// - roles must still exist (recreated roles are mapped through roleIdMap),
// - members are restored only when currently cached,
// - unknown/deleted targets are skipped,
// - dangerous guild-level bits are stripped from allow and deny.
// Returns null for legacy snapshots that have no overwrite data (skipped).
function resolveOverwrites(snapCh, guild, roleIdMap, current = []) {
  if (!Array.isArray(snapCh.overwrites)) return null;
  const out = [];
  const seen = new Set();
  const membersCache = guild.members?.cache;
  const rolesCache = guild.roles?.cache;
  for (const raw of snapCh.overwrites) {
    if (!raw || raw.id === undefined || raw.id === null) continue;
    const type = overwriteTypeOf(raw);
    let targetId = String(raw.id);
    if (type === OverwriteType.Member) {
      // Only members we can see right now; unknown member IDs are skipped.
      if (!membersCache || typeof membersCache.has !== 'function' || !membersCache.has(targetId)) continue;
    } else if (targetId !== String(guild.id)) {
      const mapped = rolesCache?.has?.(targetId) ? targetId : roleIdMap?.get?.(targetId);
      if (!mapped || !rolesCache?.has?.(mapped)) continue;
      targetId = String(mapped);
    }
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    out.push({
      id: targetId,
      type,
      allow: stripDangerousBits(raw.allow),
      deny: stripDangerousBits(raw.deny),
    });
  }
  // Existing member overwrites for members not currently cached are preserved
  // as-is: a sync must never silently wipe access rules for members we cannot
  // resolve from the snapshot.
  if (membersCache) {
    for (const cur of current) {
      if (cur.type !== OverwriteType.Member || seen.has(cur.id)) continue;
      if (typeof membersCache.has === 'function' && membersCache.has(cur.id)) continue;
      seen.add(cur.id);
      out.push({
        id: cur.id,
        type: OverwriteType.Member,
        allow: stripDangerousBits(cur.allow),
        deny: stripDangerousBits(cur.deny),
      });
    }
  }
  return out;
}

function sameOverwrites(a, b) {
  if (a.length !== b.length) return false;
  const key = (o) => `${o.id}:${o.type}:${o.allow.toString()}:${o.deny.toString()}`;
  const as = a.map(key).sort();
  const bs = b.map(key).sort();
  return as.every((v, i) => v === bs[i]);
}

// Applies resolved overwrites to a channel. Uses permissionOverwrites.set when
// available, otherwise falls back to per-overwrite edit/delete calls.
async function applyOverwrites(channel, desired, current) {
  if (!desired) return false;
  const manager = channel?.permissionOverwrites;
  if (!manager) return false;
  if (sameOverwrites(current, desired)) return false;
  if (typeof manager.set === 'function') {
    await manager.set(
      desired.map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })),
      'Glory /rc restore',
    );
    return true;
  }
  if (typeof manager.edit === 'function' || typeof manager.delete === 'function') {
    let changed = false;
    const currentById = new Map(current.map((o) => [o.id, o]));
    for (const o of desired) {
      const cur = currentById.get(o.id);
      if (cur && cur.type === o.type && cur.allow === o.allow && cur.deny === o.deny) continue;
      if (typeof manager.edit === 'function') {
        await manager.edit(o.id, { allow: o.allow, deny: o.deny, type: o.type }, 'Glory /rc restore');
        changed = true;
      }
    }
    if (typeof manager.delete === 'function') {
      const wanted = new Set(desired.map((o) => o.id));
      for (const cur of current) {
        if (wanted.has(cur.id)) continue;
        await manager.delete(cur.id, 'Glory /rc restore');
        changed = true;
      }
    }
    return changed;
  }
  return false;
}

function bitsOf(role) {
  try {
    return BigInt(role?.permissions?.bitfield ?? 0);
  } catch (_) {
    return 0n;
  }
}

function hasAdminBit(bits) {
  try {
    return (BigInt(bits) & ADMIN_BIT) !== 0n;
  } catch (_) {
    return false;
  }
}

function isAdminRole(app, guild, roleLike, snapshotRole) {
  if (!roleLike && !snapshotRole) return false;
  const id = roleLike?.id || snapshotRole?.id;
  if (id === guild.id) return true; // @everyone
  if (id && id === app.config.roles?.admin) return true;
  if (hasAdminBit(bitsOf(roleLike)) || hasAdminBit(snapshotRole?.permissions ?? 0)) return true;
  return false;
}

function isThread(channel) {
  return (
    channel.type === ChannelType.AnnouncementThread ||
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.PrivateThread ||
    (typeof channel.isThread === 'function' && channel.isThread())
  );
}

const byPositionAsc = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0);
const nameKey = (name) =>
  String(name || '')
    .trim()
    .toLowerCase();

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

// One member's snapshot row: the roles they held (null when we could not see
// the member at all) plus the economy data that lives in the JSON store.
function memberEntry(id, roleIds, guildId, coinsMap, levelsMap) {
  const level = levelsMap?.[id];
  const coins = Number(coinsMap?.[id]);
  return {
    id: String(id),
    roles: Array.isArray(roleIds) ? roleIds.filter((rid) => String(rid) !== String(guildId)) : null,
    coins: Number.isFinite(coins) && coins > 0 ? Math.floor(coins) : 0,
    level: level && Number.isFinite(Number(level.level)) ? Number(level.level) : null,
    xp: level && Number.isFinite(Number(level.xp)) ? Number(level.xp) : null,
    messages: level && Number.isFinite(Number(level.messages)) ? Number(level.messages) : null,
  };
}

// Every cached member (bots skipped) plus anyone who still holds coins or a
// level record but is not in the guild right now, so a wipe of member data is
// covered for people who left and came back too.
function captureMembers(guild, app) {
  const guildId = guild.id;
  const coinsMap = app?.store?.getPath?.(`coins.${guildId}`, {}) || {};
  const levelsMap = app?.store?.getPath?.(`levels.${guildId}`, {}) || {};
  const list = [];
  const seen = new Set();
  const cached = Number(guild.members?.cache?.size) || 0;
  for (const member of guild.members?.cache?.values?.() || []) {
    if (!member?.id || member.user?.bot) continue;
    seen.add(String(member.id));
    const roleIds = [...(member.roles?.cache?.keys?.() || [])];
    list.push(memberEntry(member.id, roleIds, guildId, coinsMap, levelsMap));
  }
  for (const id of new Set([...Object.keys(coinsMap || {}), ...Object.keys(levelsMap || {})])) {
    if (seen.has(String(id))) continue;
    list.push(memberEntry(id, null, guildId, coinsMap, levelsMap));
  }
  return { list, cached, total: Number(guild.memberCount) || cached };
}

// Captures the current guild structure into a plain, JSON-safe object.
function capture(guild, app = null) {
  const roles = [...(guild.roles?.cache?.values?.() || [])].map((r) => ({
    id: r.id,
    name: r.name,
    color: Number(r.color) || 0,
    hoist: Boolean(r.hoist),
    mentionable: Boolean(r.mentionable),
    managed: Boolean(r.managed),
    permissions: bitsOf(r).toString(),
    position: Number(r.position) || 0,
  }));
  const channels = [...(guild.channels?.cache?.values?.() || [])]
    .filter((ch) => ch && !isThread(ch))
    .map((ch) => ({
      id: ch.id,
      name: ch.name,
      type: ch.type,
      parentId: ch.parentId || null,
      position: Number.isFinite(ch.position) ? ch.position : null,
      topic: ch.topic || null,
      nsfw: Boolean(ch.nsfw),
      slowmode: Number(ch.rateLimitPerUser) || 0,
      overwrites: captureOverwrites(ch),
    }));
  const members = captureMembers(guild, app);
  return {
    takenAt: Date.now(),
    guildId: guild.id,
    roles,
    channels,
    members: members.list,
    memberCount: members.total,
    membersCached: members.cached,
  };
}

// ---------------------------------------------------------------------------
// Snapshot storage (index in the JSON store, bodies in data/snapshots/<guild>/)
// ---------------------------------------------------------------------------

function newId() {
  return crypto.randomBytes(5).toString('hex');
}

function snapshotDir(app, guildId) {
  const base = app?.store?.filePath ? path.dirname(app.store.filePath) : path.join(app?.rootDir || '.', 'data');
  return path.join(base, 'snapshots', String(guildId));
}

function snapshotFileName(snap) {
  return `${snap.takenAt}-${snap.source || 'auto'}-${snap.id}.json`;
}

function writeSnapshotFileSync(app, guildId, snap) {
  const dir = snapshotDir(app, guildId);
  fs.mkdirSync(dir, { recursive: true });
  const name = snapshotFileName(snap);
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap), 'utf8');
  fs.renameSync(tmp, file);
  return name;
}

async function writeSnapshotFileAsync(app, guildId, snap) {
  const dir = snapshotDir(app, guildId);
  await fs.promises.mkdir(dir, { recursive: true });
  const name = snapshotFileName(snap);
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(snap), 'utf8');
  await fs.promises.rename(tmp, file);
  return name;
}

function getBackup(app, guildId) {
  return app.store.getPath(`backups.${guildId}`) || null;
}

function getSnapshot(app, guildId) {
  return getBackup(app, guildId)?.current || null;
}

// History entries, newest first. Falls back to the stored `current` for a
// database written before the history existed.
function listHistory(app, guildId) {
  const b = getBackup(app, guildId) || {};
  const list = Array.isArray(b.history) ? b.history.filter((e) => e && typeof e.id === 'string') : [];
  const out = list.map((e) => ({ ...e }));
  if (!out.length && b.current) {
    out.push({
      id: String(b.current.id || 'current'),
      takenAt: Number(b.current.takenAt) || 0,
      source: 'stored',
      roles: b.current.roles?.length || 0,
      channels: b.current.channels?.length || 0,
      anomaly: false,
      file: null,
    });
  }
  return out;
}

function loadEntrySnapshot(app, guildId, entry) {
  if (!entry) return null;
  if (entry.file) {
    try {
      const snap = JSON.parse(fs.readFileSync(path.join(snapshotDir(app, guildId), entry.file), 'utf8'));
      if (snap && Array.isArray(snap.roles) && Array.isArray(snap.channels)) return snap;
    } catch (err) {
      warn('backup', `could not read snapshot ${entry.file}`, err);
    }
    return null;
  }
  const current = getSnapshot(app, guildId);
  if (current && (!entry.id || entry.id === current.id || entry.id === 'current')) return current;
  return current;
}

function entryForSnapshot(app, guildId, snap) {
  const list = listHistory(app, guildId);
  return (
    list.find((e) => e.id === snap?.id) || {
      id: String(snap?.id || 'current'),
      takenAt: Number(snap?.takenAt) || 0,
      source: snap?.source || 'stored',
      roles: snap?.roles?.length || 0,
      channels: snap?.channels?.length || 0,
      anomaly: false,
      file: null,
    }
  );
}

// Keeps the newest N snapshots plus one representative per hour for a day, and
// deletes the files of everything dropped. The history can never grow forever.
function pruneHistory(app, guildId) {
  const b = getBackup(app, guildId) || {};
  const history = Array.isArray(b.history) ? b.history : [];
  if (!history.length) return { kept: 0, removed: 0 };
  const keep = new Set();
  for (const e of history.slice(0, limits.keepRecent)) keep.add(e.id);
  const hourCutoff = Date.now() - limits.keepHourlyHours * 60 * 60 * 1000;
  const hours = new Set();
  for (const e of history) {
    if ((Number(e.takenAt) || 0) < hourCutoff) break; // newest first
    const hour = Math.floor((Number(e.takenAt) || 0) / (60 * 60 * 1000));
    if (hours.has(hour)) continue;
    hours.add(hour);
    keep.add(e.id);
  }
  const kept = [];
  const dropped = [];
  for (const e of history) {
    if (keep.has(e.id) && kept.length < limits.maxSnapshots) kept.push(e);
    else dropped.push(e);
  }
  if (dropped.length) {
    const dir = snapshotDir(app, guildId);
    for (const e of dropped) {
      if (!e.file) continue;
      try {
        fs.unlinkSync(path.join(dir, e.file));
      } catch (_) {
        /* already gone */
      }
    }
    app.store.setPath(`backups.${guildId}.history`, kept);
  }
  return { kept: kept.length, removed: dropped.length };
}

// A drop this sharp is a nuke, not a tidy-up: record it, but keep the last
// good structure as the default restore target.
function isAnomaly(previous, snap) {
  if (!previous) return false;
  const dropped = (before, after) => before > 0 && before - after >= Math.max(3, Math.ceil(before * 0.2));
  return (
    dropped(previous.roles?.length || 0, snap.roles.length) ||
    dropped(previous.channels?.length || 0, snap.channels.length)
  );
}

function notifyAnomaly(app, guild, previous, snap) {
  try {
    const { sendLog, logEmbed } = require('../logs/logger');
    const embed = logEmbed(
      'Structure drop detected',
      [
        { name: 'Roles', value: `${previous.roles?.length || 0} → ${snap.roles.length}` },
        { name: 'Channels', value: `${previous.channels?.length || 0} → ${snap.channels.length}` },
        { name: 'Snapshot', value: `\`${snap.id}\` recorded in the history, not used as the restore target.` },
        { name: 'Next step', value: '`/rc list` then `/rc restore` picks the last good snapshot.' },
      ],
      0xed4245,
      guild,
    );
    Promise.resolve(sendLog(app, 'protectionLogs', { embeds: [embed] })).catch(() => {});
  } catch (err) {
    warn('backup', 'anomaly log failed', err);
  }
}

// The copy kept in the JSON store: roles and channels only. The member list
// lives in the snapshot file, so an unrelated save never rewrites it.
function lightSnapshot(snap) {
  if (!snap) return snap;
  const copy = { ...snap };
  copy.membersRecorded = Array.isArray(snap.members) ? snap.members.length : snap.membersRecorded || 0;
  delete copy.members;
  return copy;
}

function buildSnapshot(app, guild, source) {
  const snap = capture(guild, app);
  snap.source = source || 'auto';
  snap.id = newId();
  return snap;
}

// Commits a captured snapshot: history entry + (optionally) the current target.
function finalize(app, guildId, snap, file, { source, updateCurrent }) {
  const current = getSnapshot(app, guildId);
  const anomaly = updateCurrent ? isAnomaly(current, snap) : false;
  const previous = getBackup(app, guildId) || {};
  const next = { ...previous };
  if (file) {
    const entry = {
      id: snap.id,
      takenAt: snap.takenAt,
      source: source || snap.source,
      roles: snap.roles.length,
      channels: snap.channels.length,
      members: Array.isArray(snap.members) ? snap.members.length : 0,
      anomaly,
      file,
    };
    const history = Array.isArray(previous.history) ? previous.history.filter((e) => e && e.id !== snap.id) : [];
    next.history = [entry, ...history];
  }
  if (updateCurrent && !anomaly) {
    next.current = lightSnapshot(snap);
    next.previous = current || previous.current || null;
    next.updatedAt = snap.takenAt;
  }
  app.store.setPath(`backups.${guildId}`, next);
  if (next.history) pruneHistory(app, guildId);
  return { snap, anomaly };
}

function saveSnapshotSync(app, guild, { source = 'manual', updateCurrent = true, snap = null } = {}) {
  if (!guild?.id) return null;
  const body = snap || buildSnapshot(app, guild, source);
  let file = null;
  try {
    file = writeSnapshotFileSync(app, guild.id, body);
  } catch (err) {
    warn('backup', 'snapshot file write failed', err);
  }
  return finalize(app, guild.id, body, file, { source: body.source || source, updateCurrent });
}

async function saveSnapshotAsync(app, guild, { source = 'auto', updateCurrent = true } = {}) {
  if (!guild?.id) return null;
  const body = buildSnapshot(app, guild, source);
  let file = null;
  try {
    file = await writeSnapshotFileAsync(app, guild.id, body);
  } catch (err) {
    warn('backup', 'snapshot file write failed', err);
  }
  return finalize(app, guild.id, body, file, { source: body.source || source, updateCurrent });
}

// Stores a fresh snapshot, keeping the previous one alongside.
function takeSnapshot(app, guild, options = {}) {
  const result = saveSnapshotSync(app, guild, { source: options.source || 'manual', ...options });
  return result ? result.snap : null;
}

// ---------------------------------------------------------------------------
// Automatic snapshots
// ---------------------------------------------------------------------------

// Debounced auto-snapshot after structure changes (role/channel events).
function scheduleSnapshot(app, guild, delayMs = DEBOUNCE_MS) {
  if (!guild?.id) return;
  const key = guild.id;
  const pendingTimer = timers.get(key);
  if (pendingTimer) clearTimeout(pendingTimer);
  const timer = setTimeout(() => {
    timers.delete(key);
    try {
      saveSnapshotSync(app, guild, { source: 'change' });
    } catch (err) {
      warn('backup', 'auto-snapshot failed', err);
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  timers.set(key, timer);
}

// One periodic pass: capture synchronously (cache reads only), write the file
// in the background, never throw into the caller and never overlap itself.
async function autoSnapshot(app, guild) {
  if (!guild?.id) return null;
  if (inflight.has(guild.id)) return null;
  inflight.add(guild.id);
  try {
    const before = getSnapshot(app, guild.id);
    const result = await saveSnapshotAsync(app, guild, { source: 'auto' });
    if (result?.anomaly && before) notifyAnomaly(app, guild, before, result.snap);
    return result;
  } catch (err) {
    warn('backup', 'periodic snapshot failed', err);
    return null;
  } finally {
    inflight.delete(guild.id);
  }
}

function intervalMinutesFor(value) {
  const raw = Number(value || process.env.GLORY_SNAPSHOT_INTERVAL_MINUTES || limits.intervalMinutes);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_INTERVAL_MINUTES;
  return Math.min(1440, Math.max(1, Math.round(raw)));
}

// Starts (or restarts) the periodic snapshot loop for one guild.
function startAutoSnapshots(app, guild, options = {}) {
  if (!guild?.id) return null;
  stopAutoSnapshots(guild.id);
  const minutes = intervalMinutesFor(options.intervalMinutes);
  limits.intervalMinutes = minutes;
  try {
    app.store.setPath(`backups.${guild.id}.intervalMinutes`, minutes);
  } catch (err) {
    warn('backup', 'could not store the snapshot interval', err);
  }
  const timer = setInterval(
    () => {
      void autoSnapshot(app, guild);
    },
    minutes * 60 * 1000,
  );
  if (typeof timer.unref === 'function') timer.unref();
  autoTimers.set(guild.id, timer);
  if (Array.isArray(app.timers)) app.timers.push(timer);
  return timer;
}

function stopAutoSnapshots(guildId) {
  const timer = autoTimers.get(String(guildId));
  if (timer) clearInterval(timer);
  autoTimers.delete(String(guildId));
}

// ---------------------------------------------------------------------------
// Snapshot selection
// ---------------------------------------------------------------------------

const UNIT_MS = {
  m: 60000,
  min: 60000,
  mins: 60000,
  minute: 60000,
  minutes: 60000,
  دقيقة: 60000,
  دقايق: 60000,
  h: 3600000,
  hr: 3600000,
  hrs: 3600000,
  hour: 3600000,
  hours: 3600000,
  ساعة: 3600000,
  ساعات: 3600000,
  d: 86400000,
  day: 86400000,
  days: 86400000,
  يوم: 86400000,
  ايام: 86400000,
  أيام: 86400000,
};

function parseSnapshotRef(ref) {
  const text = String(ref || '').trim();
  if (!text) return { kind: 'latest' };
  const lower = text.toLowerCase();
  if (lower === 'latest' || text === 'آخر' || text === 'اخر') return { kind: 'latest' };
  if (['pre', 'before', 'undo', 'قبل'].includes(lower)) return { kind: 'pre' };
  if (/^\d+$/.test(text)) return { kind: 'index', index: Number(text) };
  const dur = lower.match(/^(\d+)\s*([a-z\u0600-\u06FF]+)$/u);
  if (dur && UNIT_MS[dur[2]]) return { kind: 'ago', ms: Number(dur[1]) * UNIT_MS[dur[2]] };
  const at = Date.parse(text);
  if (!Number.isNaN(at)) return { kind: 'at', at };
  return { kind: 'id', id: lower };
}

// The default restore target: the last known-good structure.
function latestTarget(app, guildId) {
  const current = getSnapshot(app, guildId);
  if (current) {
    const entry = entryForSnapshot(app, guildId, current);
    const full = entry?.file ? loadEntrySnapshot(app, guildId, entry) : null;
    return { entry, snap: full || current };
  }
  const entries = listHistory(app, guildId);
  const good = entries.find((e) => !e.anomaly) || entries[0];
  if (!good) return null;
  const snap = loadEntrySnapshot(app, guildId, good);
  return snap ? { entry: good, snap } : null;
}

// Resolves "2h", "3", "pre", a snapshot id, a date, or nothing (latest).
function resolveSnapshot(app, guildId, ref) {
  const parsed = parseSnapshotRef(ref);
  const entries = listHistory(app, guildId);
  if (parsed.kind === 'latest') {
    const target = latestTarget(app, guildId);
    if (target) return target;
    const first = entries[0];
    if (!first) return null;
    const snap = loadEntrySnapshot(app, guildId, first);
    return snap ? { entry: first, snap } : null;
  }
  if (parsed.kind === 'pre') {
    const entry = entries.find((e) => e.source === 'pre-restore');
    if (!entry) return null;
    const snap = loadEntrySnapshot(app, guildId, entry);
    return snap ? { entry, snap } : null;
  }
  if (parsed.kind === 'index') {
    const entry = entries[parsed.index - 1];
    if (!entry) return null;
    const snap = loadEntrySnapshot(app, guildId, entry);
    return snap ? { entry, snap } : null;
  }
  if (parsed.kind === 'id') {
    const entry = entries.find(
      (e) =>
        e.id.toLowerCase() === parsed.id ||
        String(e.file || '')
          .toLowerCase()
          .includes(parsed.id),
    );
    if (!entry) return null;
    const snap = loadEntrySnapshot(app, guildId, entry);
    return snap ? { entry, snap } : null;
  }
  const wanted = parsed.kind === 'ago' ? Date.now() - parsed.ms : parsed.at;
  const atOrBefore = entries.find((e) => (Number(e.takenAt) || 0) <= wanted);
  const entry = atOrBefore || entries[entries.length - 1];
  if (!entry) return null;
  const snap = loadEntrySnapshot(app, guildId, entry);
  return snap ? { entry, snap } : null;
}

// ---------------------------------------------------------------------------
// Diff / preview
// ---------------------------------------------------------------------------

function roleChanges(existing, snapRole) {
  const changes = [];
  if (existing.name !== snapRole.name) changes.push('name');
  if ((Number(existing.color) || 0) !== Number(snapRole.color || 0)) changes.push('color');
  if (Boolean(existing.hoist) !== Boolean(snapRole.hoist)) changes.push('hoist');
  if (Boolean(existing.mentionable) !== Boolean(snapRole.mentionable)) changes.push('mentionable');
  if (bitsOf(existing).toString() !== String(snapRole.permissions)) changes.push('permissions');
  return changes;
}

function channelPayload(snapCh) {
  const type = Number(snapCh.type);
  const payload = { name: snapCh.name };
  if (TOPIC_TYPES.has(type) && snapCh.topic !== undefined) payload.topic = snapCh.topic || '';
  if (NSFW_TYPES.has(type) && snapCh.nsfw !== undefined) payload.nsfw = Boolean(snapCh.nsfw);
  if (SLOWMODE_TYPES.has(type) && snapCh.slowmode !== undefined)
    payload.rateLimitPerUser = Number(snapCh.slowmode) || 0;
  return payload;
}

function channelChanges(snapCh, existing, guild, roleIdMap) {
  const changes = [];
  if (existing.name !== snapCh.name) changes.push('name');
  const payload = channelPayload(snapCh);
  if (payload.topic !== undefined && (existing.topic || '') !== payload.topic) changes.push('topic');
  if (payload.nsfw !== undefined && Boolean(existing.nsfw) !== payload.nsfw) changes.push('nsfw');
  if (payload.rateLimitPerUser !== undefined && (Number(existing.rateLimitPerUser) || 0) !== payload.rateLimitPerUser)
    changes.push('slowmode');
  if ((existing.parentId || null) !== (snapCh.parentId || null)) changes.push('parent');
  const current = liveOverwrites(existing);
  const desired = resolveOverwrites(snapCh, guild, roleIdMap, current);
  if (desired && !sameOverwrites(current, desired)) changes.push('permissions');
  return changes;
}

function findRoleByName(guild, name) {
  const key = nameKey(name);
  if (!key) return null;
  for (const role of guild.roles?.cache?.values?.() || []) {
    if (nameKey(role.name) === key) return role;
  }
  return null;
}

function findChannelByName(guild, snapCh) {
  const key = nameKey(snapCh.name);
  if (!key) return null;
  for (const ch of guild.channels?.cache?.values?.() || []) {
    if (!ch || isThread(ch)) continue;
    if (Number(ch.type) !== Number(snapCh.type)) continue;
    if ((ch.parentId || null) !== (snapCh.parentId || null)) continue;
    if (nameKey(ch.name) === key) return ch;
  }
  return null;
}

// A role a restore must never grant or take away from a member: @everyone,
// managed (bot/integration) roles and anything holding Administrator.
function isProtectedMemberRole(app, guild, role) {
  if (!role) return true;
  if (role.id === guild.id) return true;
  if (role.managed) return true;
  return isAdminRole(app, guild, role, null);
}

// Member side of the preview: who lost roles, who gained roles the snapshot
// does not have, and whose coins/level differ from the snapshot.
function memberPlan(app, guild, snap, { targetId = null } = {}) {
  const entries = Array.isArray(snap.members) ? snap.members : [];
  const snapshotRoleIds = new Set((snap.roles || []).map((r) => String(r.id)));
  const plan = {
    recorded: entries.length,
    checked: 0,
    missing: 0,
    updated: [],
    unchanged: 0,
    rolesAdded: 0,
    rolesRemoved: 0,
    coinsDiffer: 0,
    levelsDiffer: 0,
    item: null,
  };
  for (const entry of entries) {
    if (targetId && String(entry.id) !== targetId) continue;
    plan.checked += 1;
    const member = guild.members?.cache?.get?.(String(entry.id)) || null;
    const add = [];
    const remove = [];
    if (member && Array.isArray(entry.roles)) {
      const want = new Set();
      for (const rid of entry.roles) {
        const role = guild.roles?.cache?.get?.(String(rid));
        const exists = role || snapshotRoleIds.has(String(rid));
        if (!exists) continue;
        if (role && isProtectedMemberRole(app, guild, role)) continue;
        want.add(String(rid));
      }
      const have = new Set([...(member.roles?.cache?.keys?.() || [])].map(String));
      for (const rid of want) if (!have.has(rid)) add.push(rid);
      for (const rid of have) {
        if (want.has(rid)) continue;
        if (isProtectedMemberRole(app, guild, guild.roles?.cache?.get?.(rid))) continue;
        remove.push(rid);
      }
    }
    const coinsNow = Number(app?.coins?.balance?.(guild.id, String(entry.id)) ?? 0);
    const coinsDiffer = Number.isFinite(entry.coins) && entry.coins !== coinsNow;
    const levelNow = app?.store?.getPath?.(`levels.${guild.id}.${entry.id}`, null);
    const levelsDiffer = entry.level !== null && Number(levelNow?.level ?? 0) !== Number(entry.level);
    if (!member) plan.missing += 1;
    if (add.length || remove.length) {
      plan.updated.push({ id: String(entry.id), add, remove });
      plan.rolesAdded += add.length;
      plan.rolesRemoved += remove.length;
    } else if (member) plan.unchanged += 1;
    if (coinsDiffer) plan.coinsDiffer += 1;
    if (levelsDiffer) plan.levelsDiffer += 1;
    if (targetId) {
      plan.item = {
        id: String(entry.id),
        present: Boolean(member),
        add,
        remove,
        coins: { from: coinsNow, to: Number(entry.coins) || 0 },
        level: { from: Number(levelNow?.level ?? 0), to: entry.level },
        xp: { from: Number(levelNow?.xp ?? 0), to: entry.xp },
      };
    }
  }
  return plan;
}

// What a restore would do, without doing it.
function previewPlan(app, guild, snap, options = {}) {
  const scope = ['roles', 'channels', 'members'].includes(options.scope) ? options.scope : 'all';
  const targetId = options.targetId ? String(options.targetId) : null;
  let rolesSnap = Array.isArray(snap.roles) ? snap.roles : [];
  let channelsSnap = Array.isArray(snap.channels) ? snap.channels : [];
  let targetFound = true;
  const memberTarget = targetId && (snap.members || []).some((m) => String(m.id) === targetId);
  if (targetId) {
    const role = rolesSnap.find((r) => String(r.id) === targetId);
    const channel = channelsSnap.find((c) => String(c.id) === targetId);
    targetFound = Boolean(role || channel || memberTarget);
    rolesSnap = role ? [role] : [];
    channelsSnap = channel ? [channel] : [];
  }
  const plan = {
    snap,
    scope,
    targetId,
    targetFound,
    exact: Boolean(options.exact),
    roles: null,
    channels: null,
    members: null,
  };
  if (scope !== 'channels' && scope !== 'members' && rolesSnap.length) {
    const roles = { create: [], update: [], extra: [], adminSkipped: 0, unchanged: 0 };
    const snapshotIds = new Set(rolesSnap.map((r) => String(r.id)));
    const matched = new Set();
    for (const snapRole of [...rolesSnap].sort(byPositionAsc)) {
      const byId = guild.roles?.cache?.get?.(snapRole.id) || null;
      const existing = byId || findRoleByName(guild, snapRole.name);
      if (isAdminRole(app, guild, existing, snapRole) || existing?.managed) {
        roles.adminSkipped += 1;
        continue;
      }
      if (!existing) {
        roles.create.push({ id: snapRole.id, name: snapRole.name });
        continue;
      }
      matched.add(existing.id);
      const changes = roleChanges(existing, snapRole);
      if (changes.length) roles.update.push({ id: existing.id, name: snapRole.name, changes });
      else roles.unchanged += 1;
    }
    for (const role of guild.roles?.cache?.values?.() || []) {
      if (!role || role.id === guild.id || role.managed) continue;
      if (snapshotIds.has(String(role.id)) || matched.has(role.id)) continue;
      if (isAdminRole(app, guild, role, null)) continue;
      roles.extra.push({ id: role.id, name: role.name });
    }
    plan.roles = roles;
  }
  if (scope !== 'roles' && scope !== 'members' && channelsSnap.length) {
    const channels = { create: [], update: [], extra: [], unchanged: 0 };
    const snapshotIds = new Set(channelsSnap.map((c) => String(c.id)));
    const roleIdMap = new Map();
    for (const snapCh of [...channelsSnap].sort(byPositionAsc)) {
      const existing = guild.channels?.cache?.get?.(snapCh.id) || findChannelByName(guild, snapCh);
      if (!existing) {
        channels.create.push({ id: snapCh.id, name: snapCh.name, type: snapCh.type });
        continue;
      }
      if (existing.id !== snapCh.id) roleIdMap.set(`channel:${snapCh.id}`, existing.id);
      const changes = channelChanges(snapCh, existing, guild, roleIdMap);
      if (changes.length) channels.update.push({ id: existing.id, name: snapCh.name, changes });
      else channels.unchanged += 1;
    }
    for (const ch of guild.channels?.cache?.values?.() || []) {
      if (!ch || isThread(ch)) continue;
      if (snapshotIds.has(String(ch.id))) continue;
      channels.extra.push({ id: ch.id, name: ch.name });
    }
    plan.channels = channels;
  }
  if (scope !== 'roles' && scope !== 'channels') {
    plan.members = memberPlan(app, guild, snap, { targetId });
    if (targetId && !plan.members.item) plan.members = null;
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryable(err) {
  const code = err?.code;
  const status = err?.status ?? err?.httpStatus;
  if (code === 429 || status === 429) return true;
  if ([500, 502, 503, 504].includes(Number(status))) return true;
  return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN'].includes(String(code));
}

function retryDelayMs(err, attempt) {
  const seconds = Number(err?.rawError?.retry_after);
  const msField = Number(err?.retryAfter);
  let ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : msField;
  if (!Number.isFinite(ms) || ms <= 0) ms = 400 * attempt;
  return Math.min(ms, limits.maxRetryDelayMs);
}

// Rate limits and transient API errors must not abort a restore half way: wait
// out the limit and try again, a bounded number of times.
async function withRetry(fn, label = 'request') {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= limits.retryAttempts || !isRetryable(err)) throw err;
      const wait = retryDelayMs(err, attempt);
      warn('backup', `${label} hit a rate limit, retrying in ${wait}ms`, err);
      await sleep(wait);
    }
  }
}

async function pace() {
  if (limits.paceMs > 0) await sleep(limits.paceMs);
}

async function applyRolePositions(guild, entries) {
  if (!entries.length) return false;
  try {
    if (typeof guild.roles?.setPositions === 'function') {
      await withRetry(
        () => guild.roles.setPositions(entries.map((e) => ({ role: e.role, position: e.position }))),
        'role positions',
      );
      return true;
    }
    let moved = false;
    for (const entry of entries) {
      if (typeof entry.role.setPosition !== 'function') continue;
      await withRetry(() => entry.role.setPosition(entry.position), 'role position');
      await pace();
      moved = true;
    }
    return moved;
  } catch (err) {
    warn('backup', 'could not restore role positions', err);
    return false;
  }
}

async function applyChannelPositions(guild, entries) {
  if (!entries.length) return false;
  try {
    if (typeof guild.channels?.setPositions === 'function') {
      await withRetry(
        () => guild.channels.setPositions(entries.map((e) => ({ channel: e.channel, position: e.position }))),
        'channel positions',
      );
      return true;
    }
    let moved = false;
    for (const entry of entries) {
      if (typeof entry.channel.setPosition !== 'function') continue;
      await withRetry(() => entry.channel.setPosition(entry.position), 'channel position');
      await pace();
      moved = true;
    }
    return moved;
  } catch (err) {
    warn('backup', 'could not restore channel positions', err);
    return false;
  }
}

function emptyRoleCounts() {
  return { recreated: 0, updated: 0, deleted: 0, kept: 0, skippedAdmin: 0, failed: 0, positions: 0 };
}

function emptyChannelCounts() {
  return { recreated: 0, updated: 0, kept: 0, failed: 0, overwrites: 0, positions: 0 };
}

async function restoreRoles(app, guild, snap, roleIdMap = new Map(), options = {}) {
  const counts = emptyRoleCounts();
  const exact = Boolean(options.exact);
  const snapshotIds = new Set(snap.roles.map((r) => String(r.id)));
  const matchedIds = new Set();
  const positions = [];

  for (const snapRole of [...snap.roles].sort(byPositionAsc)) {
    const byId = guild.roles.cache.get(snapRole.id) || null;
    const existing = byId || findRoleByName(guild, snapRole.name);
    if (isAdminRole(app, guild, existing, snapRole) || existing?.managed) {
      counts.skippedAdmin += 1;
      continue;
    }
    try {
      if (existing) {
        matchedIds.add(existing.id);
        if (existing.id !== snapRole.id) roleIdMap.set(String(snapRole.id), existing.id);
        const changes = roleChanges(existing, snapRole);
        if (changes.length && typeof existing.edit === 'function') {
          const payload = {};
          if (changes.includes('name')) payload.name = snapRole.name;
          if (changes.includes('color')) payload.color = snapRole.color;
          if (changes.includes('hoist')) payload.hoist = snapRole.hoist;
          if (changes.includes('mentionable')) payload.mentionable = snapRole.mentionable;
          if (changes.includes('permissions')) payload.permissions = BigInt(snapRole.permissions);
          await withRetry(() => existing.edit(payload, 'Glory /rc restore'), `role ${snapRole.id} edit`);
          counts.updated += 1;
          await pace();
        }
        if (Number.isFinite(snapRole.position) && typeof existing.setPosition === 'function') {
          positions.push({ role: existing, position: snapRole.position });
        } else if (Number.isFinite(snapRole.position)) {
          positions.push({ role: existing, position: snapRole.position });
        }
      } else if (typeof guild.roles.create === 'function') {
        const created = await withRetry(
          () =>
            guild.roles.create({
              name: snapRole.name,
              color: snapRole.color,
              hoist: snapRole.hoist,
              mentionable: snapRole.mentionable,
              permissions: BigInt(snapRole.permissions),
              reason: 'Glory /rc restore',
            }),
          `role ${snapRole.id} create`,
        );
        if (created?.id) {
          roleIdMap.set(String(snapRole.id), created.id);
          matchedIds.add(created.id);
          if (Number.isFinite(snapRole.position)) positions.push({ role: created, position: snapRole.position });
        }
        counts.recreated += 1;
        await pace();
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not restore role ${snapRole.id}`, err);
    }
  }

  // Extra roles: only an explicit exact restore removes them, and never an
  // admin, managed or @everyone role.
  for (const role of [...guild.roles.cache.values()]) {
    if (!role || role.managed || role.id === guild.id) continue;
    if (snapshotIds.has(String(role.id)) || matchedIds.has(role.id)) continue;
    if (isAdminRole(app, guild, role, null)) {
      counts.skippedAdmin += 1;
      continue;
    }
    if (!exact) {
      counts.kept += 1;
      continue;
    }
    try {
      if (typeof role.delete === 'function') {
        await withRetry(() => role.delete('Glory /rc restore (exact)'), `role ${role.id} delete`);
        counts.deleted += 1;
        await pace();
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not delete extra role ${role.id}`, err);
    }
  }

  const movable = positions.filter((p) => p.role && !isAdminRole(app, guild, p.role, null) && !p.role.managed);
  if (await applyRolePositions(guild, movable)) counts.positions = movable.length;
  return counts;
}

async function restoreChannels(app, guild, snap, roleIdMap = new Map()) {
  const counts = emptyChannelCounts();
  const idMap = new Map(); // snapshot channel id -> current channel id
  const positions = [];
  // Categories first so children can be re-parented under recreated ones.
  const ordered = [...snap.channels].sort((a, b) => {
    const ac = a.type === ChannelType.GuildCategory ? 0 : 1;
    const bc = b.type === ChannelType.GuildCategory ? 0 : 1;
    return ac - bc || byPositionAsc(a, b);
  });

  for (const snapCh of ordered) {
    // A recreated parent may not be in the cache yet — the idMap entry is
    // proof it exists. A snapshot parent that is neither recreated nor
    // cached is dropped instead of pointing the channel nowhere valid.
    const mappedParent = snapCh.parentId ? idMap.get(String(snapCh.parentId)) || null : null;
    const parent = !snapCh.parentId
      ? null
      : mappedParent || (guild.channels.cache.has(snapCh.parentId) ? snapCh.parentId : null);
    try {
      const existing = guild.channels.cache.get(snapCh.id) || findChannelByName(guild, snapCh);
      if (existing) {
        idMap.set(String(snapCh.id), existing.id);
        let changed = false;
        const changes = channelChanges(snapCh, existing, guild, roleIdMap);
        if (changes.length && typeof existing.edit === 'function') {
          const payload = channelPayload(snapCh);
          delete payload.rateLimitPerUser;
          if (!changes.some((c) => ['name', 'topic', 'nsfw'].includes(c))) {
            delete payload.name;
            delete payload.topic;
            delete payload.nsfw;
          }
          if (Object.keys(payload).length) {
            await withRetry(() => existing.edit(payload, 'Glory /rc restore'), `channel ${snapCh.id} edit`);
            changed = true;
            await pace();
          }
          if (changes.includes('slowmode') && typeof existing.setRateLimitPerUser === 'function') {
            await withRetry(
              () => existing.setRateLimitPerUser(Number(snapCh.slowmode) || 0, 'Glory /rc restore'),
              `channel ${snapCh.id} slowmode`,
            );
            changed = true;
            await pace();
          }
        }
        if (typeof existing.setParent === 'function' && (existing.parentId || null) !== parent) {
          await withRetry(
            () => existing.setParent(parent, { lockPermissions: false, reason: 'Glory /rc restore' }),
            `channel ${snapCh.id} parent`,
          );
          changed = true;
          await pace();
        }
        const currentOverwrites = liveOverwrites(existing);
        const desired = resolveOverwrites(snapCh, guild, roleIdMap, currentOverwrites);
        if (desired && !sameOverwrites(currentOverwrites, desired)) {
          await withRetry(
            () => applyOverwrites(existing, desired, currentOverwrites),
            `channel ${snapCh.id} permissions`,
          );
          changed = true;
          counts.overwrites += 1;
          await pace();
        }
        if (changed) counts.updated += 1;
        if (Number.isFinite(snapCh.position)) positions.push({ channel: existing, position: snapCh.position });
      } else if (typeof guild.channels.create === 'function') {
        const payload = channelPayload(snapCh);
        const created = await withRetry(
          () =>
            guild.channels.create({
              ...payload,
              type: snapCh.type,
              ...(parent ? { parent } : {}),
              reason: 'Glory /rc restore',
            }),
          `channel ${snapCh.id} create`,
        );
        idMap.set(String(snapCh.id), created.id);
        const currentOverwrites = liveOverwrites(created);
        const desired = resolveOverwrites(snapCh, guild, roleIdMap, currentOverwrites);
        if (desired && !sameOverwrites(currentOverwrites, desired)) {
          await withRetry(
            () => applyOverwrites(created, desired, currentOverwrites),
            `channel ${snapCh.id} permissions`,
          );
          counts.overwrites += 1;
          await pace();
        }
        counts.recreated += 1;
        if (Number.isFinite(snapCh.position)) positions.push({ channel: created, position: snapCh.position });
        await pace();
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not restore channel ${snapCh.id} (${snapCh.name})`, err);
    }
  }

  // Channels are never deleted, however exact the restore is: a channel holds
  // messages a snapshot cannot bring back. Anything added later is reported.
  const snapshotIds = new Set(snap.channels.map((c) => String(c.id)));
  for (const ch of guild.channels.cache.values()) {
    if (!ch || isThread(ch)) continue;
    if (snapshotIds.has(String(ch.id))) continue;
    if ([...idMap.values()].includes(ch.id)) continue;
    counts.kept += 1;
  }

  if (await applyChannelPositions(guild, positions)) counts.positions = positions.length;
  return counts;
}

// Keeps a copy of the live structure right before a restore mutates it, so the
// restore itself can be undone (`.rc restore pre`).
function savePreRestore(app, guild) {
  if (!guild?.id) return null;
  const snap = buildSnapshot(app, guild, 'pre-restore');
  try {
    app.store.setPath(`backups.${guild.id}.beforeRestore`, lightSnapshot(snap));
  } catch (err) {
    warn('backup', 'could not store the pre-restore snapshot', err);
  }
  return saveSnapshotSync(app, guild, { source: 'pre-restore', updateCurrent: false, snap })?.snap || snap;
}

function getPreRestore(app, guildId) {
  return getBackup(app, guildId)?.beforeRestore || null;
}

// The live role behind a snapshot role id: the direct id, the id a recreated
// role got in this run, or — when roles were restored in an earlier run — the
// live role carrying the snapshot role's name. This is what lets "restore the
// roles, then give the members their roles back" work as two commands.
function roleForSnapshotId(snap, guild, roleIdMap, rid) {
  const mapped = roleIdMap?.get?.(String(rid));
  if (mapped) {
    const role = guild.roles?.cache?.get?.(mapped);
    if (role) return role;
  }
  const direct = guild.roles?.cache?.get?.(String(rid));
  if (direct) return direct;
  const snapRole = (snap.roles || []).find((r) => String(r.id) === String(rid));
  if (!snapRole) return null;
  const byName = findRoleByName(guild, snapRole.name);
  if (byName && !byName.managed) {
    roleIdMap?.set?.(String(rid), byName.id);
    return byName;
  }
  return null;
}

// Member restore. Two shapes on purpose:
// - bulk (scope "members" or a full restore): only ADDS the roles a member is
//   missing. It never removes a role and never touches coins or levels, so a
//   restore can never wipe anybody's economy or strip a member.
// - one member (item:<userId>): the operator picked that member in the preview,
//   so their roles are put back exactly (add and remove), and their coins and
//   level record are restored from the snapshot.
async function restoreMembers(app, guild, snap, roleIdMap = new Map(), options = {}) {
  const counts = {
    checked: 0,
    updated: 0,
    unchanged: 0,
    missing: 0,
    failed: 0,
    rolesAdded: 0,
    rolesRemoved: 0,
    dataRestored: 0,
    skippedAdmin: 0,
  };
  const entries = Array.isArray(snap.members) ? snap.members : [];
  if (!entries.length) return counts;
  const targetId = options.targetId ? String(options.targetId) : null;
  const single = Boolean(targetId);
  const exact = Boolean(options.exact) || single;

  for (const entry of entries) {
    if (targetId && String(entry.id) !== targetId) continue;
    counts.checked += 1;
    let member = guild.members?.cache?.get?.(String(entry.id)) || null;
    if (!member && typeof guild.members?.fetch === 'function') {
      member = await guild.members.fetch(String(entry.id)).catch(() => null);
    }
    if (!member) {
      counts.missing += 1;
      continue;
    }
    try {
      let changed = false;
      if (Array.isArray(entry.roles)) {
        const want = new Set();
        for (const rid of entry.roles) {
          const role = roleForSnapshotId(snap, guild, roleIdMap, rid);
          if (!role) continue;
          if (isProtectedMemberRole(app, guild, role)) {
            counts.skippedAdmin += 1;
            continue;
          }
          want.add(role.id);
        }
        const have = new Set([...(member.roles?.cache?.keys?.() || [])].map(String));
        const toAdd = [...want].filter((rid) => !have.has(rid));
        const toRemove = exact
          ? [...have].filter(
              (rid) => !want.has(rid) && !isProtectedMemberRole(app, guild, guild.roles?.cache?.get?.(rid)),
            )
          : [];
        if (toAdd.length) {
          await withRetry(() => member.roles.add(toAdd, 'Glory /rc restore'), `member ${entry.id} roles add`);
          counts.rolesAdded += toAdd.length;
          changed = true;
          await pace();
        }
        if (toRemove.length) {
          await withRetry(() => member.roles.remove(toRemove, 'Glory /rc restore'), `member ${entry.id} roles remove`);
          counts.rolesRemoved += toRemove.length;
          changed = true;
          await pace();
        }
      }
      // Coins and level data: only for the single member the operator picked.
      if (single) {
        const coinsNow = Number(app?.coins?.balance?.(guild.id, String(entry.id)) ?? 0);
        if (Number.isFinite(entry.coins) && entry.coins !== coinsNow) {
          app.coins.set(guild.id, String(entry.id), entry.coins);
          counts.dataRestored += 1;
          changed = true;
        }
        if (entry.level !== null && entry.level !== undefined) {
          const path = `levels.${guild.id}.${entry.id}`;
          const rec = app.store.getPath(path, null);
          const next = rec && typeof rec === 'object' ? { ...rec } : {};
          if (Number.isFinite(entry.level)) next.level = entry.level;
          if (Number.isFinite(entry.xp)) next.xp = entry.xp;
          if (Number.isFinite(entry.messages)) next.messages = entry.messages;
          app.store.setPath(path, next);
          counts.dataRestored += 1;
          changed = true;
        }
      }
      if (changed) counts.updated += 1;
      else counts.unchanged += 1;
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not restore member ${entry.id}`, err);
    }
  }
  return counts;
}

// Restores roles and/or channels from a snapshot.
// options: {scope: 'all'|'roles'|'channels'|'members', exact: boolean, targetId: string|null}
async function restore(app, guild, snap = getSnapshot(app, guild?.id), options = {}) {
  if (!snap) return null;
  const scope = ['roles', 'channels', 'members'].includes(options.scope) ? options.scope : 'all';
  const exact = Boolean(options.exact);
  const targetId = options.targetId ? String(options.targetId) : null;
  let rolesSnap = Array.isArray(snap.roles) ? snap.roles : [];
  let channelsSnap = Array.isArray(snap.channels) ? snap.channels : [];
  let memberTarget = null;
  if (targetId) {
    const role = rolesSnap.find((r) => String(r.id) === targetId);
    const channel = channelsSnap.find((c) => String(c.id) === targetId);
    memberTarget = (snap.members || []).some((m) => String(m.id) === targetId) ? targetId : null;
    if (!role && !channel && !memberTarget) return { error: 'not_in_snapshot', targetId };
    rolesSnap = role ? [role] : [];
    channelsSnap = channel ? [channel] : [];
  }
  const roleIdMap = new Map(); // snapshot role id -> recreated role id
  const result = {
    roles: null,
    channels: null,
    members: null,
    takenAt: snap.takenAt,
    scope,
    exact,
    targetId,
    snapshotId: snap.id || null,
  };
  if (scope !== 'channels' && scope !== 'members' && rolesSnap.length)
    result.roles = await restoreRoles(app, guild, { ...snap, roles: rolesSnap }, roleIdMap, { exact });
  if (scope !== 'roles' && scope !== 'members' && channelsSnap.length)
    result.channels = await restoreChannels(app, guild, { ...snap, channels: channelsSnap }, roleIdMap);
  if (scope !== 'roles' && scope !== 'channels')
    result.members = await restoreMembers(app, guild, snap, roleIdMap, { exact, targetId: memberTarget });
  return result;
}

// ---------------------------------------------------------------------------
// Confirmation hand-off (preview -> button -> restore)
// ---------------------------------------------------------------------------

function prunePending() {
  const now = Date.now();
  for (const [token, entry] of pending) {
    if (now - entry.createdAt > PENDING_TTL_MS) pending.delete(token);
  }
}

function createPending(entry) {
  prunePending();
  const token = crypto.randomBytes(6).toString('hex');
  pending.set(token, { ...entry, createdAt: Date.now() });
  return token;
}

function peekPending(token) {
  if (!token) return null;
  const entry = pending.get(token);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > PENDING_TTL_MS) {
    pending.delete(token);
    return null;
  }
  return entry;
}

function consumePending(token) {
  const entry = peekPending(token);
  if (entry) pending.delete(token);
  return entry;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function status(app, guildId) {
  const b = getBackup(app, guildId) || {};
  const entries = listHistory(app, guildId);
  const minutes = intervalMinutesFor(b.intervalMinutes);
  return {
    entries: entries.length,
    currentTakenAt: b.current?.takenAt || null,
    currentRoles: b.current?.roles?.length || 0,
    currentChannels: b.current?.channels?.length || 0,
    currentMembers: b.current?.membersRecorded || b.current?.members?.length || 0,
    memberCount: b.current?.memberCount || 0,
    membersCached: b.current?.membersCached || 0,
    lastAutoAt: b.lastAutoAt || null,
    updatedAt: b.updatedAt || null,
    intervalMinutes: minutes,
    newest: entries[0] || null,
    oldest: entries[entries.length - 1] || null,
    dir: snapshotDir(app, guildId),
  };
}

module.exports = {
  capture,
  captureOverwrites,
  resolveOverwrites,
  DANGEROUS_OVERWRITE_BITS,
  limits,
  takeSnapshot,
  saveSnapshotSync,
  saveSnapshotAsync,
  autoSnapshot,
  scheduleSnapshot,
  startAutoSnapshots,
  stopAutoSnapshots,
  getBackup,
  getSnapshot,
  listHistory,
  loadEntrySnapshot,
  resolveSnapshot,
  parseSnapshotRef,
  latestTarget,
  previewPlan,
  isAnomaly,
  savePreRestore,
  getPreRestore,
  restore,
  restoreRoles,
  restoreChannels,
  restoreMembers,
  memberPlan,
  captureMembers,
  isProtectedMemberRole,
  isAdminRole,
  withRetry,
  status,
  createPending,
  peekPending,
  consumePending,
  snapshotDir,
  _timers: timers,
  _autoTimers: autoTimers,
  _pending: pending,
};
