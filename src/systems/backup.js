'use strict';

const { ChannelType } = require('discord.js');
const { warn } = require('../utils/errors');

// Roles & channels backup ("حفظ الرولات والرومات") with /rec recovery.
//
// The bot keeps a snapshot of the guild structure in the database
// (backups.<guildId> = { current, previous, updatedAt }):
// - taken automatically (debounced) whenever roles/channels change,
// - taken on /rec save, and once at startup when nothing is stored yet.
// /rec restore puts the structure back to the latest snapshot:
// - missing roles/channels are recreated, changed ones are edited back,
// - roles that exist now but are not in the snapshot are deleted,
// - ADMIN roles are never touched (no edit, no recreate, no delete): a role
//   counts as admin when it holds the Administrator permission (now or in
//   the snapshot), is the @everyone role, or is config.roles.admin.
// - Managed (integration/bot) roles are also never touched, and extra
//   CHANNELS are never deleted (only recreated/edited), so a restore can
//   never nuke rooms created after the snapshot (tickets, log rooms...).

const ADMIN_BIT = 1n << 3n;
const DEBOUNCE_MS = 5000;
const timers = new Map();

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

// Captures the current guild structure into a plain, JSON-safe object.
function capture(guild) {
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
    }));
  return { takenAt: Date.now(), guildId: guild.id, roles, channels };
}

// Stores a fresh snapshot, keeping the previous one alongside.
function takeSnapshot(app, guild) {
  if (!guild?.id) return null;
  const snap = capture(guild);
  const existing = app.store.getPath(`backups.${guild.id}`) || {};
  app.store.setPath(`backups.${guild.id}`, {
    current: snap,
    previous: existing.current || null,
    updatedAt: snap.takenAt,
  });
  return snap;
}

function getBackup(app, guildId) {
  return app.store.getPath(`backups.${guildId}`) || null;
}

function getSnapshot(app, guildId) {
  return getBackup(app, guildId)?.current || null;
}

// Keeps a copy of the live structure right before /rec restore mutates it, so
// an operator can compare/undo manually. One snapshot per guild (latest).
function savePreRestore(app, guild) {
  if (!guild?.id) return null;
  const snap = capture(guild);
  app.store.setPath(`backups.${guild.id}.beforeRestore`, snap);
  return snap;
}

function getPreRestore(app, guildId) {
  return getBackup(app, guildId)?.beforeRestore || null;
}

// Debounced auto-snapshot after structure changes (role/channel events).
function scheduleSnapshot(app, guild, delayMs = DEBOUNCE_MS) {
  if (!guild?.id) return;
  const key = guild.id;
  const pending = timers.get(key);
  if (pending) clearTimeout(pending);
  const timer = setTimeout(() => {
    timers.delete(key);
    try {
      takeSnapshot(app, guild);
    } catch (err) {
      warn('backup', 'auto-snapshot failed', err);
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  timers.set(key, timer);
}

const byPositionAsc = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0);

async function restoreRoles(app, guild, snap) {
  const counts = { recreated: 0, updated: 0, deleted: 0, skippedAdmin: 0, failed: 0 };
  const snapshotIds = new Set(snap.roles.map((r) => r.id));

  for (const snapRole of [...snap.roles].sort(byPositionAsc)) {
    const existing = guild.roles.cache.get(snapRole.id) || null;
    if (isAdminRole(app, guild, existing, snapRole)) {
      counts.skippedAdmin += 1;
      continue;
    }
    try {
      if (existing && !existing.managed) {
        const differs =
          existing.name !== snapRole.name ||
          (Number(existing.color) || 0) !== snapRole.color ||
          Boolean(existing.hoist) !== snapRole.hoist ||
          Boolean(existing.mentionable) !== snapRole.mentionable ||
          bitsOf(existing).toString() !== String(snapRole.permissions);
        if (differs && typeof existing.edit === 'function') {
          await existing.edit(
            {
              name: snapRole.name,
              color: snapRole.color,
              hoist: snapRole.hoist,
              mentionable: snapRole.mentionable,
              permissions: BigInt(snapRole.permissions),
            },
            'Glory /rec restore',
          );
          counts.updated += 1;
        }
      } else if (!existing && typeof guild.roles.create === 'function') {
        await guild.roles.create({
          name: snapRole.name,
          color: snapRole.color,
          hoist: snapRole.hoist,
          mentionable: snapRole.mentionable,
          permissions: BigInt(snapRole.permissions),
          reason: 'Glory /rec restore',
        });
        counts.recreated += 1;
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not restore role ${snapRole.id}`, err);
    }
  }

  for (const role of [...guild.roles.cache.values()]) {
    if (!role || snapshotIds.has(role.id) || role.managed || role.id === guild.id) continue;
    if (isAdminRole(app, guild, role, null)) {
      counts.skippedAdmin += 1;
      continue;
    }
    try {
      if (typeof role.delete === 'function') {
        await role.delete('Glory /rec restore');
        counts.deleted += 1;
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not delete extra role ${role.id}`, err);
    }
  }
  return counts;
}

async function restoreChannels(app, guild, snap) {
  const counts = { recreated: 0, updated: 0, skipped: 0, failed: 0 };
  const idMap = new Map(); // snapshot channel id -> current channel id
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
    const mappedParent = snapCh.parentId ? idMap.get(snapCh.parentId) || null : null;
    const parent = !snapCh.parentId
      ? null
      : mappedParent || (guild.channels.cache.has(snapCh.parentId) ? snapCh.parentId : null);
    try {
      const existing = guild.channels.cache.get(snapCh.id) || null;
      if (existing) {
        idMap.set(snapCh.id, existing.id);
        let changed = false;
        if (typeof existing.edit === 'function' && (existing.name !== snapCh.name || (existing.topic || null) !== (snapCh.topic || null))) {
          await existing.edit({ name: snapCh.name, topic: snapCh.topic || undefined }, 'Glory /rec restore');
          changed = true;
        }
        if (typeof existing.setParent === 'function' && (existing.parentId || null) !== parent) {
          await existing.setParent(parent, { lockPermissions: false, reason: 'Glory /rec restore' });
          changed = true;
        }
        if (changed) counts.updated += 1;
      } else if (typeof guild.channels.create === 'function') {
        const created = await guild.channels.create({
          name: snapCh.name,
          type: snapCh.type,
          topic: snapCh.topic || undefined,
          nsfw: snapCh.nsfw || undefined,
          ...(parent ? { parent } : {}),
          reason: 'Glory /rec restore',
        });
        idMap.set(snapCh.id, created.id);
        counts.recreated += 1;
      } else {
        counts.skipped += 1;
      }
    } catch (err) {
      counts.failed += 1;
      warn('backup', `could not restore channel ${snapCh.id} (${snapCh.name})`, err);
    }
  }
  return counts;
}

// Restores roles + channels from the latest snapshot. Admin/managed roles
// are never touched; extra channels are never deleted.
async function restore(app, guild, snap = getSnapshot(app, guild?.id)) {
  if (!snap) return null;
  const roles = await restoreRoles(app, guild, snap);
  const channels = await restoreChannels(app, guild, snap);
  return { roles, channels, takenAt: snap.takenAt };
}

module.exports = {
  capture,
  takeSnapshot,
  scheduleSnapshot,
  getBackup,
  getSnapshot,
  savePreRestore,
  getPreRestore,
  restore,
  restoreRoles,
  restoreChannels,
  isAdminRole,
  _timers: timers,
};
