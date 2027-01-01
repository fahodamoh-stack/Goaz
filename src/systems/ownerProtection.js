'use strict';

const { warn } = require('../utils/errors');
const { superuserIds, SUPERUSER_IDS } = require('../utils/permissions');

// Every superuser is protected the same way: roles are snapshotted and put
// back, timeouts and bans are lifted, and a kick earns a fresh invite.
const PROTECTED_OWNER_ID = SUPERUSER_IDS[0];

function protectedIds(app) {
  return superuserIds(app);
}

function isProtected(app, id) {
  const value = String(id || '');
  return Boolean(value) && protectedIds(app).includes(value);
}

function snapshotKey(guildId, userId) {
  return `protectedOwnerRoles.${String(guildId || 'noguild')}.${String(userId || PROTECTED_OWNER_ID)}`;
}

function snapshotProtectedRoles(app, member) {
  try {
    if (!member || !isProtected(app, member.id) || !member.guild) return [];
    const roles = [...(member.roles?.cache?.values?.() || [])]
      .filter((r) => r && r.id && r.id !== member.guild.id && !r.managed)
      .map((r) => String(r.id));
    app.store.setPath(snapshotKey(member.guild.id, member.id), { roles, savedAt: Date.now() });
    try {
      if (typeof app.store.flush === 'function') app.store.flush();
    } catch {
      /* best effort */
    }
    return roles;
  } catch (err) {
    warn('ownerProtection', 'snapshot roles failed', err);
    return [];
  }
}

function getSavedProtectedRoles(app, guildId, userId = PROTECTED_OWNER_ID) {
  const rec = app.store.getPath(snapshotKey(guildId, userId), null);
  const roles = Array.isArray(rec?.roles) ? rec.roles.map(String).filter(Boolean) : [];
  return [...new Set(roles)];
}

async function untimeoutIfProtected(app, oldMember, newMember) {
  try {
    if (!newMember || !isProtected(app, newMember.id)) return;
    snapshotProtectedRoles(app, newMember);
    const until = newMember.communicationDisabledUntilTimestamp || 0;
    if (until > Date.now()) {
      await newMember.timeout(null, 'Protected owner: timeout removed automatically');
      console.log(`[ownerProtection] removed timeout from protected owner ${newMember.id}`);
    }
  } catch (err) {
    warn('ownerProtection', 'untimeout failed', err);
  }
}

async function restoreRemovedRoles(app, oldMember, newMember) {
  try {
    if (!newMember || !isProtected(app, newMember.id) || !newMember.guild) return;
    const guild = newMember.guild;
    const oldRoles = new Set([...(oldMember?.roles?.cache?.keys?.() || [])].map(String));
    const newRoles = new Set([...(newMember?.roles?.cache?.keys?.() || [])].map(String));
    const removed = [...oldRoles].filter((id) => id && id !== guild.id && !newRoles.has(id));
    if (!removed.length) {
      snapshotProtectedRoles(app, newMember);
      return;
    }

    // Keep snapshot up to date with latest known good set (old roles were the fuller set).
    app.store.setPath(snapshotKey(guild.id, newMember.id), {
      roles: [...oldRoles].filter((id) => id !== guild.id),
      savedAt: Date.now(),
    });
    try {
      if (typeof app.store.flush === 'function') app.store.flush();
    } catch {
      /* best effort */
    }

    const me = guild.members?.me || null;
    for (const roleId of removed) {
      const role = guild.roles?.cache?.get(roleId) || (await guild.roles?.fetch(roleId).catch(() => null));
      if (!role || role.managed) continue;
      if (me && role.position >= (me.roles?.highest?.position ?? 0)) continue;
      if (newMember.roles?.cache?.has(roleId)) continue;
      try {
        await newMember.roles.add(roleId, 'Protected owner: role restored automatically');
        console.log(`[ownerProtection] restored role ${roleId} to protected owner ${newMember.id}`);
      } catch (err) {
        warn('ownerProtection', `restore role ${roleId} failed`, err);
      }
    }
  } catch (err) {
    warn('ownerProtection', 'restoreRemovedRoles failed', err);
  }
}

async function restoreProtectedRolesOnJoin(app, member) {
  try {
    if (!member || !isProtected(app, member.id) || !member.guild) return { restored: 0 };
    const guild = member.guild;
    const wanted = getSavedProtectedRoles(app, guild.id, member.id);
    if (!wanted.length) return { restored: 0 };
    const me = guild.members?.me || (await guild.members?.fetchMe?.().catch(() => null));
    let restored = 0;
    for (const roleId of wanted) {
      if (member.roles?.cache?.has(roleId)) continue;
      const role = guild.roles?.cache?.get(roleId) || (await guild.roles?.fetch(roleId).catch(() => null));
      if (!role || role.managed) continue;
      if (me && role.position >= (me.roles?.highest?.position ?? 0)) continue;
      try {
        await member.roles.add(roleId, 'Protected owner: roles restored on rejoin');
        restored += 1;
      } catch (err) {
        warn('ownerProtection', `rejoin restore role ${roleId} failed`, err);
      }
    }
    snapshotProtectedRoles(app, member);
    return { restored };
  } catch (err) {
    warn('ownerProtection', 'restoreProtectedRolesOnJoin failed', err);
    return { restored: 0, error: err.message };
  }
}

async function unbanIfProtected(app, ban) {
  try {
    const user = ban?.user;
    const guild = ban?.guild;
    if (!user || !guild || !isProtected(app, user.id)) return;
    await guild.members.unban(user.id, 'Protected owner: auto-unban');
    console.log(`[ownerProtection] unbanned protected owner ${user.id}`);
  } catch (err) {
    warn('ownerProtection', 'unban failed', err);
  }
}

async function inviteIfKicked(app, member) {
  try {
    if (!member || !isProtected(app, member.id)) return;
    const guild = member.guild;
    if (!guild) return;

    // Save roles before they are lost on leave/kick.
    snapshotProtectedRoles(app, member);

    // Confirm it was a kick (not voluntary leave) via audit logs.
    let wasKick = false;
    try {
      const logs = await guild.fetchAuditLogs({ type: 20, limit: 5 }); // MEMBER_KICK
      const entry = logs.entries.find(
        (e) => String(e.target?.id) === String(member.id) && Date.now() - (e.createdTimestamp || 0) < 15000,
      );
      if (entry) wasKick = true;
    } catch {
      /* without audit-log access we cannot confirm a kick, so do nothing */
    }

    if (!wasKick) return;

    const channel =
      guild.systemChannel ||
      guild.rulesChannel ||
      guild.channels.cache.find(
        (c) => c.isTextBased?.() && c.permissionsFor?.(guild.members.me)?.has?.('CreateInstantInvite'),
      );
    let inviteUrl = null;
    if (channel) {
      try {
        const invite = await channel.createInvite({
          maxAge: 86400,
          maxUses: 1,
          unique: true,
          reason: 'Protected owner re-invite after kick',
        });
        inviteUrl = invite?.url || null;
      } catch {
        /* fall back to the vanity URL below */
      }
    }
    if (!inviteUrl) {
      // Fallback: try vanity or just send a message without invite
      inviteUrl = guild.vanityURLCode ? `https://discord.gg/${guild.vanityURLCode}` : null;
    }

    const user = member.user || (await app.client.users.fetch(member.id).catch(() => null));
    if (user) {
      const msg = inviteUrl
        ? `You were kicked from **${guild.name}**, but the bot got you an invite back: ${inviteUrl}`
        : `You were kicked from **${guild.name}** (the bot tried to get you an invite back but could not create one).`;
      await user.send(msg).catch(() => {});
      console.log(`[ownerProtection] sent re-invite to protected owner ${member.id}`);
    }
  } catch (err) {
    warn('ownerProtection', 'kick invite failed', err);
  }
}

module.exports = {
  PROTECTED_OWNER_ID,
  protectedIds,
  isProtected,
  untimeoutIfProtected,
  unbanIfProtected,
  inviteIfKicked,
  restoreRemovedRoles,
  restoreProtectedRolesOnJoin,
  snapshotProtectedRoles,
  getSavedProtectedRoles,
};
