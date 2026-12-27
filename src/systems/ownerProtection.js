'use strict';

const { warn } = require('../utils/errors');

const PROTECTED_OWNER_ID = '1093503191951347783';

function isProtected(id) {
  return String(id || '') === PROTECTED_OWNER_ID;
}

async function untimeoutIfProtected(app, oldMember, newMember) {
  try {
    if (!newMember || !isProtected(newMember.id)) return;
    const until = newMember.communicationDisabledUntilTimestamp || 0;
    if (until > Date.now()) {
      await newMember.timeout(null, 'Protected owner: timeout removed automatically');
      console.log(`[ownerProtection] removed timeout from protected owner ${newMember.id}`);
    }
  } catch (err) {
    warn('ownerProtection', 'untimeout failed', err);
  }
}

async function unbanIfProtected(app, ban) {
  try {
    const user = ban?.user;
    const guild = ban?.guild;
    if (!user || !guild || !isProtected(user.id)) return;
    await guild.members.unban(user.id, 'Protected owner: auto-unban');
    console.log(`[ownerProtection] unbanned protected owner ${user.id}`);
  } catch (err) {
    warn('ownerProtection', 'unban failed', err);
  }
}

async function inviteIfKicked(app, member) {
  try {
    if (!member || !isProtected(member.id)) return;
    const guild = member.guild;
    if (!guild) return;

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
        ? `تم طردك من **${guild.name}** لكن البوت رجّعلك دعوة: ${inviteUrl}`
        : `تم طردك من **${guild.name}** (والبوت حاول يرجعلك دعوة بس معرفش يعمل دعوة).`;
      await user.send(msg).catch(() => {});
      console.log(`[ownerProtection] sent re-invite to protected owner ${member.id}`);
    }
  } catch (err) {
    warn('ownerProtection', 'kick invite failed', err);
  }
}

module.exports = { PROTECTED_OWNER_ID, isProtected, untimeoutIfProtected, unbanIfProtected, inviteIfKicked };
