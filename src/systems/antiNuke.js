'use strict';

// Anti-nuke: one executor doing a burst of destructive actions gets stopped,
// whatever they already did is undone where Discord allows it, and their roles
// are pulled.
//
// Trigger: the gateway audit-log stream (GuildAuditLogEntryCreate), which is
// the only place that says WHO did it. The bot needs View Audit Log; without
// it no entries arrive and this module stays silent.
//
// Buckets and what happens on a breach:
//   ban            -> the bans made in the window are lifted
//   kick           -> logged only (a kick cannot be undone)
//   channelDelete  -> the channels are recreated from the snapshot taken when
//                     they still existed (name, type, parent, position, topic,
//                     nsfw, slow mode, permission overwrites)
//   roleDelete     -> the roles are recreated from their snapshot
//   webhookCreate  -> the new webhooks are deleted (no more message relaying)
//   permissionChange (role permissions / channel overwrites) -> role
//                     permissions are put back to their previous bitfield;
//                     channel overwrites are only logged
//   memberRoleChange -> logged only
// Every breach: the executor's roles are pulled (managed roles cannot be
// removed, so a bot executor that survives that is kicked), one line goes to
// the console and one embed goes to the protection log room.
//
// Exempt: the server owner, the protected owner id, the bot itself, and
// config `protection.antiNuke.whitelist` / `whitelistRoles` plus whatever the
// owner added with /protection whitelist.

const { AuditLogEvent, ChannelType } = require('discord.js');
const { warn } = require('../utils/errors');
const { sendLog, logEmbed } = require('../logs/logger');
const { isProtectedOwnerId } = require('../utils/permissions');
const { DANGEROUS_OVERWRITE_BITS } = require('./backup');
const protection = require('./protectionSettings');

const REASON = 'Glory anti-nuke: destructive burst stopped';

const BUCKETS = {
  [AuditLogEvent.MemberBanAdd]: 'ban',
  [AuditLogEvent.MemberKick]: 'kick',
  [AuditLogEvent.ChannelDelete]: 'channelDelete',
  [AuditLogEvent.RoleDelete]: 'roleDelete',
  [AuditLogEvent.WebhookCreate]: 'webhookCreate',
  [AuditLogEvent.RoleUpdate]: 'permissionChange',
  [AuditLogEvent.ChannelOverwriteCreate]: 'permissionChange',
  [AuditLogEvent.ChannelOverwriteUpdate]: 'permissionChange',
  [AuditLogEvent.ChannelOverwriteDelete]: 'permissionChange',
  [AuditLogEvent.MemberRoleUpdate]: 'memberRoleChange',
};

const LABELS = {
  ban: 'ban',
  kick: 'kick',
  channelDelete: 'channel delete',
  roleDelete: 'role delete',
  webhookCreate: 'webhook create',
  permissionChange: 'permission change',
  memberRoleChange: 'member role change',
};

const DEFAULTS = {
  windowSeconds: 60,
  punishCooldownSeconds: 600,
  thresholds: {
    ban: 3,
    kick: 3,
    channelDelete: 3,
    roleDelete: 3,
    webhookCreate: 2,
    permissionChange: 5,
    memberRoleChange: 8,
  },
};

const MAX_RECORDS = 200;

function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function bitsOf(value) {
  try {
    if (value === undefined || value === null) return 0n;
    if (typeof value === 'bigint') return value;
    if (typeof value === 'object' && value.bitfield !== undefined) return BigInt(value.bitfield);
    return BigInt(value);
  } catch (_) {
    return 0n;
  }
}

// Guild-level powers are never carried over by a protection restore: a deleted
// channel coming back must not also bring back an Administrator grant that was
// smuggled into its overwrites.
function safeBits(value) {
  return (bitsOf(value) & ~DANGEROUS_OVERWRITE_BITS).toString();
}

function isThread(channel) {
  return (
    channel?.type === ChannelType.AnnouncementThread ||
    channel?.type === ChannelType.PublicThread ||
    channel?.type === ChannelType.PrivateThread ||
    (typeof channel?.isThread === 'function' && channel.isThread())
  );
}

function channelSnapshot(channel) {
  if (!channel || !channel.id || isThread(channel)) return null;
  const overwrites = [];
  const cache = channel.permissionOverwrites?.cache;
  if (cache && typeof cache.values === 'function') {
    for (const o of cache.values()) {
      if (!o || o.id === undefined || o.id === null) continue;
      overwrites.push({
        id: String(o.id),
        type: Number(o.type) === 1 ? 1 : 0,
        allow: safeBits(o.allow),
        deny: safeBits(o.deny),
      });
    }
  }
  return {
    id: String(channel.id),
    name: channel.name || null,
    type: channel.type,
    parentId: channel.parentId ? String(channel.parentId) : null,
    position: Number.isFinite(channel.position) ? channel.position : null,
    topic: channel.topic || null,
    nsfw: Boolean(channel.nsfw),
    rateLimitPerUser: Number(channel.rateLimitPerUser) || 0,
    overwrites,
    savedAt: Date.now(),
  };
}

function roleSnapshot(role) {
  if (!role || !role.id) return null;
  return {
    id: String(role.id),
    name: role.name || null,
    color: Number(role.color) || 0,
    hoist: Boolean(role.hoist),
    mentionable: Boolean(role.mentionable),
    managed: Boolean(role.managed),
    permissions: bitsOf(role.permissions).toString(),
    position: Number.isFinite(role.position) ? role.position : null,
    savedAt: Date.now(),
  };
}

// Recreates a deleted channel from its snapshot. Position is best-effort: a
// channel type that refuses it is recreated without it instead of not at all.
async function restoreChannel(guild, snap) {
  if (!guild || !snap || typeof guild.channels?.create !== 'function') return null;
  const parent = snap.parentId && guild.channels.cache?.has?.(snap.parentId) ? snap.parentId : null;
  const payload = {
    name: snap.name || 'restored-channel',
    type: snap.type,
    reason: `${REASON} (channel restored)`,
  };
  if (snap.topic) payload.topic = snap.topic;
  if (snap.nsfw) payload.nsfw = true;
  if (parent) payload.parent = parent;
  if (snap.rateLimitPerUser) payload.rateLimitPerUser = snap.rateLimitPerUser;
  if (Array.isArray(snap.overwrites) && snap.overwrites.length) {
    payload.permissionOverwrites = snap.overwrites.map((o) => ({
      id: o.id,
      type: o.type,
      allow: BigInt(o.allow),
      deny: BigInt(o.deny),
    }));
  }
  if (Number.isFinite(snap.position)) {
    try {
      return await guild.channels.create({ ...payload, position: snap.position });
    } catch (_) {
      /* some channel types refuse an explicit position */
    }
  }
  return await guild.channels.create(payload);
}

async function restoreRole(guild, snap) {
  if (!guild || !snap || typeof guild.roles?.create !== 'function') return null;
  const created = await guild.roles.create({
    name: snap.name || 'restored-role',
    color: snap.color,
    hoist: snap.hoist,
    mentionable: snap.mentionable,
    permissions: BigInt(snap.permissions || '0'),
    reason: `${REASON} (role restored)`,
  });
  if (created && Number.isFinite(snap.position) && typeof created.setPosition === 'function') {
    await created.setPosition(snap.position).catch(() => {});
  }
  return created;
}

class AntiNuke {
  constructor(app) {
    this.app = app;
    /** @type {Map<string, Array<{at:number, bucket:string, targetId:string|null, meta:object}>>} */
    this.hits = new Map();
    /** @type {Map<string, number>} */
    this.punished = new Map();
    /** @type {Map<string, object>} */
    this.channels = new Map();
    /** @type {Map<string, object>} */
    this.roles = new Map();
  }

  options() {
    const b = protection.block(this.app, 'antiNuke');
    const t = b.thresholds && typeof b.thresholds === 'object' ? b.thresholds : {};
    const a = b.actions && typeof b.actions === 'object' ? b.actions : {};
    return {
      enabled: protection.isEnabled(this.app, 'antinuke'),
      windowMs: positiveInt(b.windowSeconds, DEFAULTS.windowSeconds) * 1000,
      punishCooldownMs: positiveInt(b.punishCooldownSeconds, DEFAULTS.punishCooldownSeconds) * 1000,
      thresholds: {
        ban: positiveInt(t.ban, DEFAULTS.thresholds.ban),
        kick: positiveInt(t.kick, DEFAULTS.thresholds.kick),
        channelDelete: positiveInt(t.channelDelete, DEFAULTS.thresholds.channelDelete),
        roleDelete: positiveInt(t.roleDelete, DEFAULTS.thresholds.roleDelete),
        webhookCreate: positiveInt(t.webhookCreate, DEFAULTS.thresholds.webhookCreate),
        permissionChange: positiveInt(t.permissionChange, DEFAULTS.thresholds.permissionChange),
        memberRoleChange: positiveInt(t.memberRoleChange, DEFAULTS.thresholds.memberRoleChange),
      },
      actions: {
        unban: a.unban !== false,
        restoreChannels: a.restoreChannels !== false,
        restoreRoles: a.restoreRoles !== false,
        deleteWebhooks: a.deleteWebhooks !== false,
        revertPermissions: a.revertPermissions !== false,
        stripRoles: a.stripRoles !== false,
      },
      whitelist: protection.whitelistIds(this.app),
      whitelistRoles: protection.whitelistRoles(this.app),
    };
  }

  guild() {
    const client = this.app && this.app.client;
    if (!client || !client.guilds) return null;
    const id = this.app.settings?.guildId || this.app._guildId;
    return (id && client.guilds.cache.get(id)) || client.guilds.cache.first() || null;
  }

  async member(guild, id) {
    if (!guild || !id) return null;
    const cached = guild.members?.cache?.get?.(id);
    if (cached) return cached;
    try {
      return await guild.members.fetch(id);
    } catch (_) {
      return null;
    }
  }

  isExempt(guild, executorId, member, options = this.options()) {
    const id = String(executorId || '');
    if (!id) return true;
    if (isProtectedOwnerId(id)) return true;
    if (guild && guild.ownerId && String(guild.ownerId) === id) return true;
    if (this.app?.client?.user?.id && String(this.app.client.user.id) === id) return true;
    if (options.whitelist.has(id)) return true;
    if (member && options.whitelistRoles.size) {
      for (const roleId of options.whitelistRoles) {
        if (member.roles?.cache?.has?.(roleId)) return true;
      }
    }
    return false;
  }

  // Snapshots of live structure, refreshed on create/update and at boot, so a
  // delete can be undone with what the channel/role looked like a moment ago.
  rememberChannel(channel) {
    const snap = channelSnapshot(channel);
    if (!snap) return null;
    this.channels.set(snap.id, snap);
    if (this.channels.size > 2000) {
      const oldest = [...this.channels.entries()].sort((a, b) => a[1].savedAt - b[1].savedAt).slice(0, 500);
      for (const [id] of oldest) this.channels.delete(id);
    }
    return snap;
  }

  rememberRole(role) {
    const snap = roleSnapshot(role);
    if (!snap) return null;
    this.roles.set(snap.id, snap);
    if (this.roles.size > 2000) {
      const oldest = [...this.roles.entries()].sort((a, b) => a[1].savedAt - b[1].savedAt).slice(0, 500);
      for (const [id] of oldest) this.roles.delete(id);
    }
    return snap;
  }

  seed(guild) {
    if (!guild) return { channels: 0, roles: 0 };
    let channels = 0;
    let roles = 0;
    for (const channel of guild.channels?.cache?.values?.() || []) {
      if (this.rememberChannel(channel)) channels += 1;
    }
    for (const role of guild.roles?.cache?.values?.() || []) {
      if (this.rememberRole(role)) roles += 1;
    }
    return { channels, roles };
  }

  prune(now = Date.now()) {
    const windowMs = this.options().windowMs;
    for (const [key, list] of this.hits) {
      const kept = list.filter((r) => now - r.at <= windowMs);
      if (kept.length) this.hits.set(key, kept);
      else this.hits.delete(key);
    }
    for (const [key, until] of this.punished) {
      if (until <= now) this.punished.delete(key);
    }
  }

  record(guildId, executorId, bucket, entry, now = Date.now()) {
    const key = `${guildId}:${executorId}`;
    const list = this.hits.get(key) || [];
    const record = {
      at: now,
      bucket,
      targetId: entry.targetId ? String(entry.targetId) : entry.target?.id ? String(entry.target.id) : null,
      meta: {},
    };
    if (bucket === 'permissionChange') {
      if (entry.action === AuditLogEvent.RoleUpdate) {
        const change = (entry.changes || []).find((c) => c && c.key === 'permissions');
        if (change && change.old !== undefined && change.old !== null) record.meta.oldPermissions = String(change.old);
        record.meta.roleId = record.targetId;
      } else {
        record.meta.channelId = record.targetId;
      }
    }
    if (bucket === 'webhookCreate') record.meta.webhookId = record.targetId || entry.target?.id || null;
    list.push(record);
    this.hits.set(key, list.slice(-MAX_RECORDS));
    return record;
  }

  async handleAuditEntry(entry, now = Date.now()) {
    try {
      const options = this.options();
      if (!options.enabled) return { handled: false, reason: 'disabled' };
      const bucket = BUCKETS[entry?.action];
      if (!bucket) return { handled: false, reason: 'not-a-protected-action' };
      const guild = this.guild();
      if (!guild) return { handled: false, reason: 'no-guild' };
      const executorId = entry.executorId ? String(entry.executorId) : '';
      if (!executorId) return { handled: false, reason: 'no-executor' };
      const member = await this.member(guild, executorId);
      if (this.isExempt(guild, executorId, member, options)) return { handled: false, reason: 'exempt' };

      this.record(guild.id, executorId, bucket, entry, now);
      const recent = (this.hits.get(`${guild.id}:${executorId}`) || []).filter((r) => now - r.at <= options.windowMs);
      const count = recent.filter((r) => r.bucket === bucket).length;
      const threshold = options.thresholds[bucket] || 0;
      if (!threshold || count < threshold) return { handled: true, bucket, count, threshold, punished: false };

      const key = `${guild.id}:${executorId}`;
      const cooling = (this.punished.get(key) || 0) > now;
      if (cooling) return { handled: true, bucket, count, threshold, punished: false, cooling: true };

      this.punished.set(key, now + options.punishCooldownMs);
      const summary = await this.punish(guild, executorId, member, recent, options);
      this.hits.delete(key);
      return { handled: true, bucket, count, threshold, punished: true, summary };
    } catch (err) {
      warn('antiNuke', 'audit entry handling failed', err);
      return { handled: false, error: err && err.message ? err.message : String(err) };
    }
  }

  uniqueTargets(records, bucket, pick = (r) => r.targetId) {
    const out = [];
    const seen = new Set();
    for (const rec of records) {
      if (rec.bucket !== bucket) continue;
      const id = pick(rec);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, record: rec });
    }
    return out;
  }

  async punish(guild, executorId, member, records, options) {
    const summary = {
      unbanned: 0,
      channels: 0,
      roles: 0,
      webhooks: 0,
      permissions: 0,
      rolesPulled: 0,
      kicked: 0,
      failed: 0,
      skipped: 0,
    };

    // Bans first: a banned member is the most visible damage.
    for (const { id } of this.uniqueTargets(records, 'ban')) {
      if (!options.actions.unban) {
        summary.skipped += 1;
        continue;
      }
      try {
        await guild.members.unban(id, `${REASON} (ban lifted)`);
        summary.unbanned += 1;
      } catch (_) {
        summary.failed += 1;
      }
    }

    for (const { id } of this.uniqueTargets(records, 'channelDelete')) {
      const snap = this.channels.get(id);
      if (!options.actions.restoreChannels || !snap) {
        summary.skipped += 1;
        continue;
      }
      if (guild.channels?.cache?.has?.(id)) continue; // it came back already
      try {
        await restoreChannel(guild, snap);
        summary.channels += 1;
      } catch (err) {
        summary.failed += 1;
        warn('antiNuke', `could not recreate channel ${id}`, err);
      }
    }

    for (const { id } of this.uniqueTargets(records, 'roleDelete')) {
      const snap = this.roles.get(id);
      if (!options.actions.restoreRoles || !snap) {
        summary.skipped += 1;
        continue;
      }
      if (guild.roles?.cache?.has?.(id)) continue;
      try {
        await restoreRole(guild, snap);
        summary.roles += 1;
      } catch (err) {
        summary.failed += 1;
        warn('antiNuke', `could not recreate role ${id}`, err);
      }
    }

    for (const { id } of this.uniqueTargets(records, 'webhookCreate', (r) => r.meta.webhookId || r.targetId)) {
      if (!options.actions.deleteWebhooks) {
        summary.skipped += 1;
        continue;
      }
      try {
        const hook = await this.app.client.fetchWebhook(id);
        if (hook && typeof hook.delete === 'function') await hook.delete(`${REASON} (webhook removed)`);
        summary.webhooks += 1;
      } catch (_) {
        summary.failed += 1;
      }
    }

    // Role permissions can be put back exactly; channel overwrites cannot be
    // reconstructed from an audit entry, so those are logged only.
    if (options.actions.revertPermissions) {
      const seenRoles = new Set();
      for (const rec of records) {
        if (rec.bucket !== 'permissionChange') continue;
        const roleId = rec.meta.roleId;
        const old = rec.meta.oldPermissions;
        if (!roleId || old === undefined || seenRoles.has(roleId)) continue;
        seenRoles.add(roleId);
        const role = guild.roles?.cache?.get?.(roleId);
        if (!role || typeof role.setPermissions !== 'function') {
          summary.skipped += 1;
          continue;
        }
        try {
          await role.setPermissions(BigInt(old), `${REASON} (role permissions restored)`);
          summary.permissions += 1;
        } catch (err) {
          summary.failed += 1;
          warn('antiNuke', `could not restore permissions of role ${roleId}`, err);
        }
      }
    }

    if (options.actions.stripRoles) summary.rolesPulled = await this.stripRoles(guild, member);

    // A bot executor keeps its power through a managed role, which cannot be
    // removed. Leaving it in the server would leave the nuke running.
    if (member?.user?.bot && summary.rolesPulled === 0 && typeof member.kick === 'function') {
      try {
        await member.kick(`${REASON} (bot removed)`);
        summary.kicked = 1;
      } catch (_) {
        summary.failed += 1;
      }
    }

    await this.log(guild, executorId, records, summary, options);
    return summary;
  }

  async stripRoles(guild, member) {
    if (!member || !member.roles) return 0;
    const me = guild.members?.me || null;
    const botTop = me?.roles?.highest?.position ?? 0;
    const removable = [...(member.roles.cache?.values?.() || [])].filter(
      (role) => role && role.id !== guild.id && !role.managed && Number(role.position) < botTop,
    );
    let removed = 0;
    for (const role of removable) {
      try {
        await member.roles.remove(role.id, REASON);
        removed += 1;
      } catch (err) {
        warn('antiNuke', `could not remove role ${role.id} from ${member.id}`, err);
      }
    }
    return removed;
  }

  async log(guild, executorId, records, summary, options) {
    const counts = new Map();
    for (const rec of records) counts.set(rec.bucket, (counts.get(rec.bucket) || 0) + 1);
    const trigger = [...counts.entries()]
      .map(([bucket, n]) => `${LABELS[bucket] || bucket} x${n} (limit ${options.thresholds[bucket] || 0})`)
      .join(', ');
    const undone = [
      summary.unbanned ? `${summary.unbanned} ban(s) lifted` : '',
      summary.channels ? `${summary.channels} channel(s) recreated` : '',
      summary.roles ? `${summary.roles} role(s) recreated` : '',
      summary.webhooks ? `${summary.webhooks} webhook(s) removed` : '',
      summary.permissions ? `${summary.permissions} role permission set(s) restored` : '',
      summary.rolesPulled ? `${summary.rolesPulled} role(s) pulled` : '',
      summary.kicked ? 'bot kicked' : '',
      summary.failed ? `${summary.failed} step(s) failed` : '',
      summary.skipped ? `${summary.skipped} step(s) skipped` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const line = `[antiNuke] ${executorId} tripped ${trigger} - ${undone || 'nothing to undo'}`;
    console.log(line);
    await sendLog(this.app, 'protectionLogs', {
      embeds: [
        logEmbed(
          'Anti-Nuke Triggered',
          [
            { name: 'Executor', value: `<@${executorId}> (${executorId})`, inline: false },
            { name: 'Trigger', value: trigger || 'unknown', inline: false },
            { name: 'Undone', value: undone || 'nothing to undo', inline: false },
            { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
          ],
          0xed4245,
          guild,
        ),
      ],
    }).catch((err) => warn('antiNuke', 'protection log failed', err));
    return line;
  }
}

module.exports = {
  AntiNuke,
  BUCKETS,
  LABELS,
  DEFAULTS,
  REASON,
  channelSnapshot,
  roleSnapshot,
  restoreChannel,
  restoreRole,
  safeBits,
};
