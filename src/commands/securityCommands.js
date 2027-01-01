'use strict';

const { PermissionFlagsBits, ChannelType } = require('discord.js');
const { adminReply, success } = require('../utils/reply');
const { securityCard, COLORS } = require('../security/cards');
const verification = require('../security/verification');
const honeypot = require('../security/honeypot');
const antiraid = require('../security/antiraid');
const trust = require('../security/trust');
const antilink = require('../security/antilink');
const beast = require('../security/beast');
const automod = require('../security/automod');
const { resolveTarget } = require('../utils/resolveTarget');
const { resolveRole } = require('./roleCommands');
const { warn } = require('../utils/errors');

const cat = 'Security';

const MODE_ARGS = {
  زر: 'button',
  button: 'button',
  كابتشا: 'captcha',
  captcha: 'captcha',
  كود: 'passcode',
  passcode: 'passcode',
};
const ACTION_ARGS = {
  طرد: 'kick',
  kick: 'kick',
  حظر: 'ban',
  ban: 'ban',
  تايم: 'timeout',
  timeout: 'timeout',
  بدون: 'none',
  none: 'none',
  ترك: 'leave',
  leave: 'leave',
};

async function say(message, spec) {
  return adminReply(message, { embeds: [securityCard(spec)] });
}

function isAdminMember(app, member) {
  const { isAdmin } = require('../utils/permissions');
  return isAdmin(member, app);
}

// ---------------------------------------------------------------------------
// .verify — the verification gate
// ---------------------------------------------------------------------------
const verify = {
  name: 'verify',
  aliases: ['تحقق'],
  category: cat,
  description: 'Verification gate: setup, modes, allowlist, timeout and the panel.',
  usage: 'verify <setup|on|off|mode|passcode|role|timeout|action|allow|deny|panel|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = verification.cfg(app);
    const guild = message.guild;

    if (sub === 'on' || sub === 'off') {
      const next = verification.setConfig(app, { enabled: sub === 'on' });
      if (next.enabled && !next.channelId) {
        return say(message, {
          title: 'Verification is on but has no room',
          lines: ['Set the verification room: `.verify channel #room` — without a room there is nowhere to verify.'],
          color: COLORS.warning,
        });
      }
      return say(message, {
        title: next.enabled ? 'Verification on' : 'Verification off',
        lines: [
          `State: ${next.enabled ? 'on' : 'off'}`,
          `Method: ${verification.MODE_LABEL[next.mode]}`,
          next.verifiedRoleId ? `Verified role: <@&${next.verifiedRoleId}>` : 'No verified role set',
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'mode') {
      const mode = MODE_ARGS[String(args[1] || '').toLowerCase()];
      if (!mode)
        return say(message, {
          title: 'Wrong method',
          lines: ['Choose: button, captcha or passcode.'],
          color: COLORS.error,
        });
      const next = verification.setConfig(app, { mode });
      if (next.enabled && next.channelId) {
        try {
          const channel = guild.channels.cache.get(next.channelId) || (await guild.channels.fetch(next.channelId));
          await verification.sendPanel(app, channel);
        } catch (err) {
          warn('security', 'could not refresh the verification panel', err);
        }
      }
      return say(message, {
        title: 'Verification method changed',
        lines: [`Method: ${verification.MODE_LABEL[mode]}`, 'The panel was updated if the room is set.'],
        color: COLORS.success,
      });
    }

    if (sub === 'passcode') {
      const code = String(args[1] || '').trim();
      if (code.length < 3)
        return say(message, { title: 'Code too short', lines: ['The code needs at least 3 characters.'], color: COLORS.error });
      verification.setConfig(app, { passcode: code, mode: 'passcode' });
      return say(message, {
        title: 'Passcode set',
        lines: ['The method is now passcode.', 'The code goes to the member by direct message with the verification notice.'],
        color: COLORS.success,
      });
    }

    if (sub === 'role') {
      const role = resolveRole(guild, args.slice(1));
      if (!role)
        return say(message, { title: 'Role not found', lines: ['Mention the role or write its name.'], color: COLORS.error });
      verification.setConfig(app, { verifiedRoleId: role.id });
      return say(message, {
        title: 'Verified role set',
        lines: [`Role: <@&${role.id}>`, 'Granted once the member passes verification.'],
        color: COLORS.success,
      });
    }

    if (sub === 'unverified') {
      const role = resolveRole(guild, args.slice(1));
      if (!role)
        return say(message, { title: 'Role not found', lines: ['Mention the role or write its name.'], color: COLORS.error });
      verification.setConfig(app, { unverifiedRoleId: role.id });
      return say(message, {
        title: 'Waiting role set',
        lines: [`Role: <@&${role.id}>`, 'Held until the member verifies, then removed.'],
        color: COLORS.success,
      });
    }

    if (sub === 'channel') {
      const idMatch = String(args[1] || '').match(/^<#(\d+)>$/) || String(args[1] || '').match(/^(\d{15,25})$/);
      const channel = idMatch
        ? guild.channels.cache.get(idMatch[1]) || (await guild.channels.fetch(idMatch[1]).catch(() => null))
        : null;
      if (!channel)
        return say(message, {
          title: 'Room not found',
          lines: ['Mention the room: `.verify channel #room`.'],
          color: COLORS.error,
        });
      verification.setConfig(app, { channelId: channel.id });
      return say(message, {
        title: 'Verification room set',
        lines: [`Room: <#${channel.id}>`, 'Use `.verify panel` to post the panel.'],
        color: COLORS.success,
      });
    }

    if (sub === 'timeout') {
      const minutes = Number(args[1]);
      if (!Number.isFinite(minutes) || minutes < 1) {
        return say(message, {
          title: 'Wrong time',
          lines: ['Write a number of minutes: `.verify timeout 10`.'],
          color: COLORS.error,
        });
      }
      const action = ACTION_ARGS[String(args[2] || 'kick').toLowerCase()];
      const next = verification.setConfig(app, {
        timeoutMinutes: Math.floor(minutes),
        ...(action === 'kick' || action === 'leave' ? { timeoutAction: action } : {}),
      });
      return say(message, {
        title: 'Verification deadline set',
        lines: [
          `Deadline: ${next.timeoutMinutes} minutes`,
          `If missed: ${next.timeoutAction === 'kick' ? 'kick' : 'leave unverified'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'allow' || sub === 'deny') {
      const role = args[1] && /^<@&\d+>$/.test(args[1]) ? resolveRole(guild, [args[1]]) : null;
      const list = role ? 'allowRoles' : 'allowUsers';
      const id = role ? role.id : null;
      let userId = null;
      if (!role) {
        const t = await resolveTarget(app, message, args.slice(1));
        if (!t)
          return say(message, { title: 'Member not found', lines: ['Mention the member or write the id.'], color: COLORS.error });
        userId = t.id;
      }
      const target = id || userId;
      const current = new Set(config[list]);
      if (sub === 'allow') current.add(target);
      else current.delete(target);
      verification.setConfig(app, { [list]: [...current] });
      return say(message, {
        title: sub === 'allow' ? 'Added to the verification allow list' : 'Removed from the allow list',
        lines: [
          role ? `Role: <@&${target}>` : `Member: <@${target}>`,
          sub === 'allow' ? 'These members join without verifying.' : 'They now verify like everyone else.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'panel') {
      if (!config.channelId)
        return say(message, { title: 'No room', lines: ['Set `.verify channel #room` first.'], color: COLORS.error });
      try {
        const channel = guild.channels.cache.get(config.channelId) || (await guild.channels.fetch(config.channelId));
        await verification.sendPanel(app, channel);
      } catch (err) {
        warn('security', 'could not send the verification panel', err);
        return say(message, {
          title: 'Could not post the panel',
          lines: ['Check the bot permissions in that room.'],
          color: COLORS.error,
        });
      }
      await success(app, message);
      return null;
    }

    if (sub === 'setup') {
      const done = [];
      // 1. verified role: create it when nothing is configured yet.
      let roleId = config.verifiedRoleId;
      if (!roleId) {
        try {
          const role = await guild.roles.create({
            name: 'Verified',
            color: 0x57f287,
            reason: 'Verification setup',
            permissions: [],
          });
          roleId = role.id;
          done.push(`Verified role: <@&${roleId}> (created)`.replace('<@&', '<@&'));
        } catch (err) {
          warn('security', 'could not create the verified role', err);
          done.push('Could not create the verified role (permissions or role limit)');
        }
      } else {
        done.push(`Verified role: <@&${roleId}>`);
      }
      // 2. verify room.
      let channelId = config.channelId;
      if (!channelId) {
        try {
          const channel = await guild.channels.create({
            name: 'Verification',
            type: ChannelType.GuildText,
            reason: 'Verification setup',
            permissionOverwrites: [
              { id: guild.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.SendMessages] },
            ],
          });
          channelId = channel.id;
          done.push(`Verification room: <#${channelId}> (created)`);
        } catch (err) {
          warn('security', 'could not create the verify room', err);
          done.push('Could not create the verification room');
        }
      } else {
        done.push(`Verification room: <#${channelId}>`);
      }
      const next = verification.setConfig(app, { verifiedRoleId: roleId || null, channelId: channelId || null });
      if (next.channelId) {
        try {
          const channel = guild.channels.cache.get(next.channelId) || (await guild.channels.fetch(next.channelId));
          await verification.sendPanel(app, channel);
          done.push('The panel was posted in the verification room');
        } catch (err) {
          warn('security', 'could not send the verification panel', err);
        }
      }
      done.push('Verification is still off: turn it on with `.verify on`');
      return say(message, { title: 'Verification setup', lines: done, color: COLORS.success });
    }

    // status
    const lines = [
      `State: ${config.enabled ? 'on' : 'off'}`,
      `Method: ${verification.MODE_LABEL[config.mode]}`,
      `Deadline: ${config.timeoutMinutes} minutes, then ${config.timeoutAction === 'kick' ? 'kick' : 'leave'}`,
      `Verified role: ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'not set'}`,
      `Verification room: ${config.channelId ? `<#${config.channelId}>` : 'not set'}`,
      `Waiting to verify: ${verification.pendingCount(app)}`,
      `Allowed without verifying: ${config.allowUsers.length} members / ${config.allowRoles.length} roles`,
    ];
    return say(message, { title: 'Verification status', lines, color: COLORS.neutral });
  },
};

// ---------------------------------------------------------------------------
// .honeypot — the trap room
// ---------------------------------------------------------------------------
const honey = {
  name: 'honeypot',
  aliases: ['فخ'],
  category: cat,
  description: 'Trap channel: any non-trusted message is deleted and the poster is punished.',
  usage: 'honeypot <on|off|add|remove|action|purge|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = honeypot.cfg(app);

    if (sub === 'on' || sub === 'off') {
      const next = honeypot.setConfig(app, { enabled: sub === 'on' });
      return say(message, {
        title: next.enabled ? 'Honeypot on' : 'Honeypot off',
        lines: [
          `State: ${next.enabled ? 'on' : 'off'}`,
          `Rooms: ${next.channelIds.length ? next.channelIds.map((id) => `<#${id}>`).join(' ') : 'none'}`,
          `Punishment: ${next.action === 'ban' ? 'ban' : 'kick'}`,
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'add' || sub === 'remove') {
      const idMatch = String(args[1] || '').match(/^<#(\d+)>$/) || String(args[1] || '').match(/^(\d{15,25})$/);
      const id = idMatch ? idMatch[1] : null;
      if (!id)
        return say(message, {
          title: 'Room not found',
          lines: ['Mention the room: `.honeypot add #room`.'],
          color: COLORS.error,
        });
      const set = new Set(config.channelIds);
      if (sub === 'add') set.add(id);
      else set.delete(id);
      const next = honeypot.setConfig(app, { channelIds: [...set] });
      return say(message, {
        title: sub === 'add' ? 'Room added to the honeypot' : 'Room removed from the honeypot',
        lines: [
          `Room: <#${id}>`,
          `Rooms now: ${next.channelIds.length ? next.channelIds.map((c) => `<#${c}>`).join(' ') : 'none'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = ACTION_ARGS[String(args[1] || '').toLowerCase()];
      if (action !== 'kick' && action !== 'ban') {
        return say(message, { title: 'Wrong punishment', lines: ['Choose kick or ban.'], color: COLORS.error });
      }
      honeypot.setConfig(app, { action });
      return say(message, {
        title: 'Honeypot punishment set',
        lines: [`Punishment: ${action === 'ban' ? 'ban' : 'kick'}`, 'The message is deleted either way.'],
        color: COLORS.success,
      });
    }

    if (sub === 'purge') {
      const count = Math.max(0, Math.min(100, Number(args[1]) || 0));
      honeypot.setConfig(app, { purgeRecent: count });
      return say(message, {
        title: 'Extra cleanup',
        lines: [`${count} older messages from the same member will be deleted in the honeypot room.`],
        color: COLORS.success,
      });
    }

    return say(message, {
      title: 'Honeypot status',
      lines: [
        `State: ${config.enabled ? 'on' : 'off'}`,
        `Rooms: ${config.channelIds.length ? config.channelIds.map((id) => `<#${id}>`).join(' ') : 'none'}`,
        `Punishment: ${config.action === 'ban' ? 'ban' : 'kick'}`,
        `Extra cleanup: ${config.purgeRecent} messages`,
        `Owner alert: ${config.alertOwner ? 'on' : 'off'}`,
      ],
      color: COLORS.neutral,
    });
  },
};

// ---------------------------------------------------------------------------
// .antiraid — join surge
// ---------------------------------------------------------------------------
const raid = {
  name: 'antiraid',
  aliases: ['رايد'],
  category: cat,
  description: 'Join-surge detection: pause invites, lock channels, punish the burst, alert the owner.',
  usage: 'antiraid <on|off|threshold|punish|lock|invites|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = antiraid.cfg(app);
    const guild = message.guild;

    if (sub === 'on' || sub === 'off') {
      if (sub === 'off') {
        const released = await antiraid.release(app, guild, `by ${message.author.id}`);
        antiraid.setConfig(app, { enabled: false });
        return say(message, {
          title: 'Raid protection off',
          lines: [
            'Protection is off right now.',
            released.released
              ? `Unlocked ${released.unlocked} rooms and restored ${released.restored} invites.`
              : 'No raid was running.',
          ],
          color: COLORS.warning,
        });
      }
      const next = antiraid.setConfig(app, { enabled: true });
      return say(message, {
        title: 'Raid protection on',
        lines: [
          `Threshold: ${next.joinThreshold} members in ${next.windowSeconds} seconds`,
          `Joiner punishment: ${next.punishJoiners}`,
          `Lock rooms: ${next.lockChannels ? 'on' : 'off'}`,
          `Pause invites: ${next.pauseInvites ? 'on' : 'off'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'threshold') {
      const count = Number(args[1]);
      const seconds = Number(args[2]);
      if (!Number.isFinite(count) || count < 2 || !Number.isFinite(seconds) || seconds < 1) {
        return say(message, { title: 'Wrong numbers', lines: ['Example: `.antiraid threshold 8 60`.'], color: COLORS.error });
      }
      const next = antiraid.setConfig(app, { joinThreshold: Math.floor(count), windowSeconds: Math.floor(seconds) });
      return say(message, {
        title: 'Raid threshold set',
        lines: [`${next.joinThreshold} members in ${next.windowSeconds} seconds.`],
        color: COLORS.success,
      });
    }

    if (sub === 'punish') {
      const action = ACTION_ARGS[String(args[1] || '').toLowerCase()];
      if (!['kick', 'ban', 'timeout', 'none'].includes(action)) {
        return say(message, {
          title: 'Wrong punishment',
          lines: ['Choose kick, ban, timeout or none.'],
          color: COLORS.error,
        });
      }
      antiraid.setConfig(app, { punishJoiners: action });
      return say(message, {
        title: 'Raid punishment set',
        lines: [`Punishment: ${action}`],
        color: COLORS.success,
      });
    }

    if (sub === 'lock' || sub === 'invites') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'Choose on or off', lines: ['Example: `.antiraid lock on`.'], color: COLORS.error });
      const patch = sub === 'lock' ? { lockChannels: on === 'on' } : { pauseInvites: on === 'on' };
      antiraid.setConfig(app, patch);
      return say(message, {
        title: sub === 'lock' ? 'Lock rooms' : 'Pause invites',
        lines: [`State: ${on === 'on' ? 'on' : 'off'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'now') {
      const state = await antiraid.trigger(app, guild, [message.author.id], 'manual trigger by an admin');
      return say(message, {
        title: 'Raid triggered manually',
        lines: [
          `Rooms locked: ${state.lockedChannels.length}`,
          `Invites paused: ${state.savedInvites.length}`,
          `Auto-unlock: <t:${Math.floor(state.endsAt / 1000)}:R>`,
        ],
        color: COLORS.warning,
      });
    }

    const state = antiraid.getState(app, guild.id);
    return say(message, {
      title: 'Raid protection status',
      lines: [
        `State: ${config.enabled ? 'on' : 'off'}`,
        `Threshold: ${config.joinThreshold} members in ${config.windowSeconds} seconds`,
        `Joiner punishment: ${config.punishJoiners}`,
        `Lock rooms: ${config.lockChannels ? 'on' : 'off'}`,
        `Pause invites: ${config.pauseInvites ? 'on' : 'off'}`,
        `Auto-unlock after: ${config.autoUnlockMinutes} minutes`,
        state?.active ? `Raid running since ${state.startedAt}: ${state.joiners.length} members` : 'No raid running',
      ],
      color: state?.active ? COLORS.error : COLORS.neutral,
    });
  },
};

// ---------------------------------------------------------------------------
// .trust — the shared whitelist
// ---------------------------------------------------------------------------
const trustCmd = {
  name: 'trust',
  aliases: ['ثقة'],
  category: cat,
  description: 'Trusted people and roles: exempt from every security feature.',
  usage: 'trust <list|add|remove|staff>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'list').toLowerCase();

    if (sub === 'add' || sub === 'remove') {
      const role = args[1] && /^<@&\d+>$/.test(args[1]) ? resolveRole(guildOf(message), [args[1]]) : null;
      if (role) {
        const r = sub === 'add' ? trust.addRole(app, role.id) : trust.removeRole(app, role.id);
        return say(message, {
          title: sub === 'add' ? 'Role trusted' : 'Role removed',
          lines: [`Role: <@&${role.id}>`, r.changed ? 'Changed.' : 'It was not on the list.'],
          color: COLORS.success,
        });
      }
      const t = await resolveTarget(app, message, args.slice(1));
      if (!t) return say(message, { title: 'Nothing found', lines: ['Mention a member or a role.'], color: COLORS.error });
      const r = sub === 'add' ? trust.addUser(app, t.id) : trust.removeUser(app, t.id);
      return say(message, {
        title: sub === 'add' ? 'Member trusted' : 'Member removed',
        lines: [`Member: <@${t.id}>`, r.changed ? 'Changed.' : 'They were not on the list.'],
        color: COLORS.success,
      });
    }

    if (sub === 'staff') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'Choose on or off', lines: ['Example: `.trust staff on`.'], color: COLORS.error });
      trust.setIncludeStaff(app, on === 'on');
      return say(message, {
        title: 'Staff trust',
        lines: [
          `Staff roles are now ${on === 'on' ? 'trusted' : 'not trusted'}.`,
          'Roles: admin / support / escalation / levelManager.',
        ],
        color: COLORS.success,
      });
    }

    const summary = trust.summary(app);
    return say(message, {
      title: 'Trusted list',
      lines: [
        `Members: ${summary.users.length ? summary.users.map((id) => `<@${id}>`).join(' ') : 'none'}`,
        `Roles: ${summary.roles.length ? summary.roles.map((id) => `<@&${id}>`).join(' ') : 'none'}`,
        `Staff roles trusted: ${summary.includeStaff ? 'yes' : 'no'}`,
        'Trusted members skip verification, the honeypot, raid protection and every filter.',
      ],
      color: COLORS.neutral,
    });
  },
};

function guildOf(message) {
  return message.guild;
}

// ---------------------------------------------------------------------------
// .security — one status card for the whole suite
// ---------------------------------------------------------------------------
const securityStatus = {
  name: 'security',
  aliases: ['امان', 'أمان'],
  category: cat,
  description: 'One card with the state of every security feature.',
  usage: 'security',
  access: 'admin',
  cooldown: 'default',
  async run({ app, message }) {
    const v = verification.cfg(app);
    const h = honeypot.cfg(app);
    const a = antiraid.cfg(app);
    const t = trust.summary(app);
    const state = antiraid.getState(app, message.guild.id);
    return say(message, {
      title: 'Protection status',
      lines: [
        `Verification: ${v.enabled ? `on (${verification.MODE_LABEL[v.mode]})` : 'off'} • waiting ${verification.pendingCount(app)}`,
        `Honeypot: ${h.enabled ? `on (${h.channelIds.length} rooms, ${h.action})` : 'off'}`,
        `Anti-raid: ${a.enabled ? `on (${a.joinThreshold}/${a.windowSeconds}s)` : 'off'}${state?.active ? ' • raid running now' : ''}`,
        `Link filter: ${antilink.cfg(app).enabled ? 'on' : 'off'}`,
        `Protection beast: ${beast.isActive(app) ? 'on' : 'off'}`,
        `AutoMod: ${automod.cfg(app).enabled ? `on (${automod.cfg(app).dryRun ? 'preview' : 'enforcing'})` : 'off'}`,
        `Trusted: ${t.users.length} members • ${t.roles.length} roles${t.includeStaff ? ' • staff roles' : ''}`,
      ],
      color: state?.active ? COLORS.error : COLORS.neutral,
    });
  },
};

// ---------------------------------------------------------------------------
// .antilink — invite / scam / adult links
// ---------------------------------------------------------------------------
const linkCmd = {
  name: 'antilink',
  aliases: ['لينك', 'روابط'],
  category: cat,
  description: 'Block invite links, scam/phishing hosts and adult links.',
  usage: 'antilink <on|off|invites|scam|adult|gifs|tickets|exempt|unexempt|action|allow|deny|check|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = antilink.cfg(app);

    if (sub === 'on' || sub === 'off') {
      const next = antilink.setConfig(app, { enabled: sub === 'on' });
      return say(message, {
        title: next.enabled ? 'Link filter on' : 'Link filter off',
        lines: [
          `State: ${next.enabled ? 'on' : 'off'}`,
          `Invites: ${next.blockInvites ? 'blocked' : 'allowed'} • Scams: ${next.blockScam ? 'blocked' : 'allowed'} • Adult content: ${next.blockAdult ? 'blocked' : 'allowed'}`,
          `Action: ${next.action}`,
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (['invites', 'scam', 'adult'].includes(sub)) {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off') {
        return say(message, {
          title: 'Choose on or off',
          lines: [`Example: \`.antilink ${sub} on\`.`],
          color: COLORS.error,
        });
      }
      const key = sub === 'invites' ? 'blockInvites' : sub === 'scam' ? 'blockScam' : 'blockAdult';
      const next = antilink.setConfig(app, { [key]: on === 'on' });
      return say(message, {
        title: `${sub} filter set`,
        lines: [`State: ${next[key] ? 'on' : 'off'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'gifs' || sub === 'tickets') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off') {
        return say(message, {
          title: 'Choose on or off',
          lines: [`Example: \`.antilink ${sub} on\`.`],
          color: COLORS.error,
        });
      }
      const key = sub === 'gifs' ? 'allowGifs' : 'allowTickets';
      const next = antilink.setConfig(app, { [key]: on === 'on' });
      return say(message, {
        title: sub === 'gifs' ? 'GIF rule' : 'Ticket rule',
        lines: [
          sub === 'gifs'
            ? `GIFs are ${next.allowGifs ? 'always allowed' : 'treated as a normal link'}`
            : `Ticket links are ${next.allowTickets ? 'fully allowed' : 'subject to the rules'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'exempt' || sub === 'unexempt') {
      const role = resolveRole(message.guild, args.slice(1));
      if (!role)
        return say(message, {
          title: 'Role not found',
          lines: ['Mention the role: `.antilink exempt @role`.'],
          color: COLORS.error,
        });
      const set = new Set(config.exemptRoleIds);
      if (sub === 'exempt') set.add(role.id);
      else set.delete(role.id);
      const next = antilink.setConfig(app, { exemptRoleIds: [...set] });
      return say(message, {
        title: sub === 'exempt' ? 'Role allowed to post links' : 'Role removed',
        lines: [
          `Role: <@&${role.id}>`,
          'Normal links are allowed, but invites stay blocked for it.',
          `Allowed roles: ${next.exemptRoleIds.length}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = String(args[1] || '').toLowerCase();
      if (!['delete', 'warn', 'timeout'].includes(action)) {
        return say(message, { title: 'Wrong action', lines: ['Choose delete, warn or timeout.'], color: COLORS.error });
      }
      antilink.setConfig(app, { action });
      return say(message, { title: 'Link action set', lines: [`Action: ${action}`], color: COLORS.success });
    }

    if (sub === 'allow' || sub === 'deny') {
      const domain = String(args[1] || '')
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '');
      if (!domain.includes('.')) {
        return say(message, {
          title: 'Wrong domain',
          lines: ['Example: `.antilink allow youtube.com`.'],
          color: COLORS.error,
        });
      }
      const key = sub === 'allow' ? 'allowDomains' : 'extraDomains';
      const set = new Set(config[key]);
      if (sub === 'allow') set.add(domain);
      else set.add(domain);
      antilink.setConfig(app, { [key]: [...set] });
      return say(message, {
        title: sub === 'allow' ? 'Domain allowed' : 'Domain blocked',
        lines: [`Domain: ${domain}`],
        color: COLORS.success,
      });
    }

    if (sub === 'check') {
      const url = String(args[1] || '');
      if (!url)
        return say(message, {
          title: 'Write a link',
          lines: ['Example: `.antilink check https://discord.gg/abc`.'],
          color: COLORS.error,
        });
      const hits = antilink.scan(url, config);
      return say(message, {
        title: 'Link check',
        lines: hits.length
          ? [
              `Kind: ${antilink.KIND_LABEL[hits[0].kind] || hits[0].kind}`,
              `Domain: ${hits[0].host}`,
              'Result: it will be blocked',
            ]
          : ['Result: allowed', 'No rule matched.'],
        color: hits.length ? COLORS.error : COLORS.success,
      });
    }

    return say(message, {
      title: 'Link filter status',
      lines: [
        `State: ${config.enabled ? 'on' : 'off'}`,
        `Invites: ${config.blockInvites ? 'blocked' : 'allowed'}`,
        `Scams/phishing: ${config.blockScam ? 'blocked' : 'allowed'}`,
        `Adult content: ${config.blockAdult ? 'blocked' : 'allowed'}`,
        `Action: ${config.action}`,
        `GIFs: ${config.allowGifs ? 'always allowed' : 'as a normal link'} • Tickets: ${config.allowTickets ? 'fully allowed' : 'subject to the rules'}`,
        `Roles allowed links: ${config.exemptRoleIds.length} (invites still blocked)`,
        `Allowed domains: ${config.allowDomains.length} • Added to the block list: ${config.extraDomains.length}`,
      ],
      color: COLORS.neutral,
    });
  },
};

// ---------------------------------------------------------------------------
// .beast — punish on sight
// ---------------------------------------------------------------------------
const beastCmd = {
  name: 'beast',
  aliases: ['وحش'],
  category: cat,
  description: 'Beast mode: while on, every risky action is punished on sight.',
  usage: 'beast <on|off|action|duration|auto|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = beast.cfg(app);

    if (sub === 'on') {
      const state = await beast.activate(app, {
        reason: `by ${message.author.id}`,
        by: message.author.id,
        guild: message.guild,
      });
      return say(message, {
        title: 'Protection beast on',
        lines: [
          'From now on any dangerous action is punished immediately, with no grace period.',
          `Punishment: ${config.action}`,
          state.endsAt ? `Auto-off: <t:${Math.floor(state.endsAt / 1000)}:R>` : 'Turns off with `.beast off`',
        ],
        color: COLORS.error,
      });
    }

    if (sub === 'off') {
      const res = await beast.deactivate(app, { reason: `by ${message.author.id}`, by: message.author.id });
      return say(message, {
        title: 'Protection beast off',
        lines: [
          res.wasActive ? 'Turned off, back to the normal limits.' : 'It was already off.',
          'Per-member limits are active again.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = String(args[1] || '').toLowerCase();
      if (!['ban', 'kick', 'timeout'].includes(action)) {
        return say(message, { title: 'Wrong punishment', lines: ['Choose ban, kick or timeout.'], color: COLORS.error });
      }
      beast.setConfig(app, { action });
      return say(message, { title: 'Beast punishment set', lines: [`Punishment: ${action}`], color: COLORS.success });
    }

    if (sub === 'duration') {
      const minutes = Math.max(0, Number(args[1]) || 0);
      beast.setConfig(app, { durationMinutes: minutes });
      return say(message, {
        title: 'Beast duration set',
        lines: [minutes ? `Turns off after ${minutes} minutes.` : 'Stays on until you turn it off with `.beast off`.'],
        color: COLORS.success,
      });
    }

    if (sub === 'auto') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'Choose on or off', lines: ['Example: `.beast auto on`.'], color: COLORS.error });
      beast.setConfig(app, { autoFromRaid: on === 'on' });
      return say(message, {
        title: 'Auto-start',
        lines: [`Starts with a raid: ${on === 'on' ? 'yes' : 'no'}`],
        color: COLORS.success,
      });
    }

    const state = beast.getState(app);
    return say(message, {
      title: 'Protection beast status',
      lines: [
        `State: ${beast.isActive(app) ? 'on' : 'off'}`,
        `Punishment: ${config.action}`,
        `Timeout: ${config.timeoutMinutes} minutes`,
        `Starts with a raid: ${config.autoFromRaid ? 'yes' : 'no'}`,
        `Duration: ${config.durationMinutes ? `${config.durationMinutes} minutes` : 'until turned off by hand'}`,
        state?.active ? `Reason: ${state.reason || '—'}` : 'Not active right now',
      ],
      color: beast.isActive(app) ? COLORS.error : COLORS.neutral,
    });
  },
};

// ---------------------------------------------------------------------------
// .automod — Discord native AutoMod, one page of toggles
// ---------------------------------------------------------------------------
const automodCmd = {
  name: 'automod',
  aliases: ['اوتو', 'أوتو'],
  category: cat,
  description: 'Discord native AutoMod: one page of toggles, preview and apply.',
  usage: 'automod <on|off|dryrun|toggle|preview|apply|clear|panel|status>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'status').toLowerCase();
    const config = automod.cfg(app);

    if (sub === 'on' || sub === 'off') {
      const next = automod.setConfig(app, { enabled: sub === 'on' });
      return say(message, {
        title: next.enabled ? 'automod on' : 'automod off',
        lines: [
          `State: ${next.enabled ? 'on' : 'off'}`,
          `Mode: ${next.dryRun ? 'preview only' : 'live'}`,
          'Rules are applied for real with `.automod apply`.',
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'dryrun') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'Choose on or off', lines: ['Example: `.automod dryrun off`.'], color: COLORS.error });
      automod.setConfig(app, { dryRun: on === 'on' });
      return say(message, {
        title: 'Preview mode',
        lines: [
          on === 'on'
            ? 'Preview is on: no rule is sent to Discord.'
            : 'Live mode: `.automod apply` will change the Discord rules.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'toggle') {
      const key = String(args[1] || '').toLowerCase();
      if (!automod.RULE_KEYS.includes(key)) {
        return say(message, {
          title: 'Wrong rule',
          lines: [`Choose: ${automod.RULE_KEYS.join(', ')}`],
          color: COLORS.error,
        });
      }
      const next = automod.toggle(app, key);
      return say(message, {
        title: 'Rule changed',
        lines: [`${automod.RULE_LABEL[key]}: ${next[key].enabled ? 'on' : 'off'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'preview') {
      return say(message, { title: 'automod — preview', lines: automod.previewLines(app), color: COLORS.neutral });
    }

    if (sub === 'apply') {
      const result = await automod.apply(app, message.guild);
      return say(message, {
        title: 'automod — apply',
        lines: [
          `Mode: ${result.dryRun ? 'preview only, nothing was sent' : 'live'}`,
          `Created: ${result.created.length ? result.created.join(' • ') : 'none'}`,
          `Updated: ${result.updated.length ? result.updated.join(' • ') : 'none'}`,
          `Failed: ${result.skipped.length ? result.skipped.join(' • ') : 'none'}`,
          ...(result.reason ? [result.reason] : []),
        ],
        color: result.skipped.length ? COLORS.warning : COLORS.success,
      });
    }

    if (sub === 'clear') {
      const res = await automod.clear(app, message.guild);
      return say(message, {
        title: 'automod — clear',
        lines: [`Removed: ${res.removed.length ? res.removed.join(' • ') : 'none'}`, ...(res.reason ? [res.reason] : [])],
        color: COLORS.warning,
      });
    }

    if (sub === 'panel') {
      await adminReply(message, automod.panelPayload(app));
      return null;
    }

    const status = await automod.status(app, message.guild);
    return say(message, {
      title: 'automod status',
      lines: [
        `State: ${config.enabled ? 'on' : 'off'} • ${config.dryRun ? 'preview' : 'live'}`,
        `Punishment: ${config.action === 'timeout' ? `block + ${config.timeoutSeconds}s timeout` : 'block the message'}`,
        `Discord rules: ${status.available ? (status.rules.length ? status.rules.map((r) => `${r.name}${r.enabled ? '' : ' (off)'}`).join(' • ') : 'none') : 'not available (permissions)'}`,
        ...automod.previewLines(app).slice(4),
      ],
      color: COLORS.neutral,
    });
  },
};

module.exports = [verify, honey, raid, trustCmd, securityStatus, linkCmd, beastCmd, automodCmd];
module.exports.isAdminMember = isAdminMember;
