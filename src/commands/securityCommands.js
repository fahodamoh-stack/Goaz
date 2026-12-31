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
          title: 'التحقق شغال بس ناقص روم',
          lines: ['ظبط روم التحقق: `.verify channel #روم` — بدون روم مفيش مكان يتحقق فيه العضو.'],
          color: COLORS.warning,
        });
      }
      return say(message, {
        title: next.enabled ? 'التحقق اتشغل' : 'التحقق اتقفل',
        lines: [
          `الحالة: ${next.enabled ? 'شغال' : 'مقفول'}`,
          `الطريقة: ${verification.MODE_LABEL[next.mode]}`,
          next.verifiedRoleId ? `رتبة التحقق: <@&${next.verifiedRoleId}>` : 'مفيش رتبة تحقق متظبطة',
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'mode') {
      const mode = MODE_ARGS[String(args[1] || '').toLowerCase()];
      if (!mode)
        return say(message, {
          title: 'طريقة غلط',
          lines: ['اختار: button أو captcha أو passcode.'],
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
        title: 'طريقة التحقق اتغيرت',
        lines: [`الطريقة: ${verification.MODE_LABEL[mode]}`, 'البانل اتحدث لو الروم متظبط.'],
        color: COLORS.success,
      });
    }

    if (sub === 'passcode') {
      const code = String(args[1] || '').trim();
      if (code.length < 3)
        return say(message, { title: 'كود قصير', lines: ['الكود لازم 3 حروف على الأقل.'], color: COLORS.error });
      verification.setConfig(app, { passcode: code, mode: 'passcode' });
      return say(message, {
        title: 'كود الدخول اتظبط',
        lines: ['الطريقة بقت passcode.', 'الكود بيتبعت للعضو في الخاص مع رسالة التحقق.'],
        color: COLORS.success,
      });
    }

    if (sub === 'role') {
      const role = resolveRole(guild, args.slice(1));
      if (!role)
        return say(message, { title: 'مش لاقي الرتبة', lines: ['منشن الرتبة أو اكتب اسمها.'], color: COLORS.error });
      verification.setConfig(app, { verifiedRoleId: role.id });
      return say(message, {
        title: 'رتبة التحقق اتظبطت',
        lines: [`الرتبة: <@&${role.id}>`, 'بتتمنح للعضو لما يعدي التحقق.'],
        color: COLORS.success,
      });
    }

    if (sub === 'unverified') {
      const role = resolveRole(guild, args.slice(1));
      if (!role)
        return say(message, { title: 'مش لاقي الرتبة', lines: ['منشن الرتبة أو اكتب اسمها.'], color: COLORS.error });
      verification.setConfig(app, { unverifiedRoleId: role.id });
      return say(message, {
        title: 'رتبة الانتظار اتظبطت',
        lines: [`الرتبة: <@&${role.id}>`, 'بتتمنح للعضو لحد ما يتحقق وتتشال بعدها.'],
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
          title: 'مش لاقي الروم',
          lines: ['منشن الروم: `.verify channel #روم`.'],
          color: COLORS.error,
        });
      verification.setConfig(app, { channelId: channel.id });
      return say(message, {
        title: 'روم التحقق اتظبط',
        lines: [`الروم: <#${channel.id}>`, 'استخدم `.verify panel` عشان تبعت البانل.'],
        color: COLORS.success,
      });
    }

    if (sub === 'timeout') {
      const minutes = Number(args[1]);
      if (!Number.isFinite(minutes) || minutes < 1) {
        return say(message, {
          title: 'وقت غلط',
          lines: ['اكتب عدد دقايق: `.verify timeout 10`.'],
          color: COLORS.error,
        });
      }
      const action = ACTION_ARGS[String(args[2] || 'kick').toLowerCase()];
      const next = verification.setConfig(app, {
        timeoutMinutes: Math.floor(minutes),
        ...(action === 'kick' || action === 'leave' ? { timeoutAction: action } : {}),
      });
      return say(message, {
        title: 'مهلة التحقق اتظبطت',
        lines: [
          `المهلة: ${next.timeoutMinutes} دقيقة`,
          `لو ماعداش: ${next.timeoutAction === 'kick' ? 'طرد' : 'ترك بدون تحقق'}`,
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
          return say(message, { title: 'مش لاقي العضو', lines: ['منشن العضو أو اكتب الآيدي.'], color: COLORS.error });
        userId = t.id;
      }
      const target = id || userId;
      const current = new Set(config[list]);
      if (sub === 'allow') current.add(target);
      else current.delete(target);
      verification.setConfig(app, { [list]: [...current] });
      return say(message, {
        title: sub === 'allow' ? 'اتضاف لقائمة التحقق' : 'اتشال من قائمة التحقق',
        lines: [
          role ? `الرتبة: <@&${target}>` : `العضو: <@${target}>`,
          sub === 'allow' ? 'الأعضاء دول بيدخلوا من غير تحقق.' : 'بقوا محتاجين تحقق زي أي حد.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'panel') {
      if (!config.channelId)
        return say(message, { title: 'مفيش روم', lines: ['`.verify channel #روم` الأول.'], color: COLORS.error });
      try {
        const channel = guild.channels.cache.get(config.channelId) || (await guild.channels.fetch(config.channelId));
        await verification.sendPanel(app, channel);
      } catch (err) {
        warn('security', 'could not send the verification panel', err);
        return say(message, {
          title: 'فشل إرسال البانل',
          lines: ['اتأكد من صلاحيات البوت في الروم.'],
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
            name: 'متحقق',
            color: 0x57f287,
            reason: 'Verification setup',
            permissions: [],
          });
          roleId = role.id;
          done.push(`رتبة التحقق: <@&${roleId}> (اتعملت)`.replace('<@&', '<@&'));
        } catch (err) {
          warn('security', 'could not create the verified role', err);
          done.push('تعذر إنشاء رتبة التحقق (صلاحيات أو حد الرتب)');
        }
      } else {
        done.push(`رتبة التحقق: <@&${roleId}>`);
      }
      // 2. verify room.
      let channelId = config.channelId;
      if (!channelId) {
        try {
          const channel = await guild.channels.create({
            name: 'التحقق',
            type: ChannelType.GuildText,
            reason: 'Verification setup',
            permissionOverwrites: [
              { id: guild.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.SendMessages] },
            ],
          });
          channelId = channel.id;
          done.push(`روم التحقق: <#${channelId}> (اتعمل)`);
        } catch (err) {
          warn('security', 'could not create the verify room', err);
          done.push('تعذر إنشاء روم التحقق');
        }
      } else {
        done.push(`روم التحقق: <#${channelId}>`);
      }
      const next = verification.setConfig(app, { verifiedRoleId: roleId || null, channelId: channelId || null });
      if (next.channelId) {
        try {
          const channel = guild.channels.cache.get(next.channelId) || (await guild.channels.fetch(next.channelId));
          await verification.sendPanel(app, channel);
          done.push('البانل اتبعت في روم التحقق');
        } catch (err) {
          warn('security', 'could not send the verification panel', err);
        }
      }
      done.push('التحقق لسه مقفول — شغله بـ `.verify on`');
      return say(message, { title: 'تجهيز التحقق', lines: done, color: COLORS.success });
    }

    // status
    const lines = [
      `الحالة: ${config.enabled ? 'شغال' : 'مقفول'}`,
      `الطريقة: ${verification.MODE_LABEL[config.mode]}`,
      `المهلة: ${config.timeoutMinutes} دقيقة ثم ${config.timeoutAction === 'kick' ? 'طرد' : 'ترك'}`,
      `رتبة التحقق: ${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'غير مظبوطة'}`,
      `روم التحقق: ${config.channelId ? `<#${config.channelId}>` : 'غير مظبوط'}`,
      `مستنيين تحقق: ${verification.pendingCount(app)}`,
      `مسموح بدون تحقق: ${config.allowUsers.length} عضو / ${config.allowRoles.length} رتبة`,
    ];
    return say(message, { title: 'حالة التحقق', lines, color: COLORS.neutral });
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
        title: next.enabled ? 'روم الفخ اتشغل' : 'روم الفخ اتقفل',
        lines: [
          `الحالة: ${next.enabled ? 'شغال' : 'مقفول'}`,
          `الرومات: ${next.channelIds.length ? next.channelIds.map((id) => `<#${id}>`).join(' ') : 'مفيش'}`,
          `العقاب: ${next.action === 'ban' ? 'حظر' : 'طرد'}`,
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'add' || sub === 'remove') {
      const idMatch = String(args[1] || '').match(/^<#(\d+)>$/) || String(args[1] || '').match(/^(\d{15,25})$/);
      const id = idMatch ? idMatch[1] : null;
      if (!id)
        return say(message, {
          title: 'مش لاقي الروم',
          lines: ['منشن الروم: `.honeypot add #روم`.'],
          color: COLORS.error,
        });
      const set = new Set(config.channelIds);
      if (sub === 'add') set.add(id);
      else set.delete(id);
      const next = honeypot.setConfig(app, { channelIds: [...set] });
      return say(message, {
        title: sub === 'add' ? 'الروم اتضاف للفخ' : 'الروم اتشال من الفخ',
        lines: [
          `الروم: <#${id}>`,
          `الرومات دلوقتي: ${next.channelIds.length ? next.channelIds.map((c) => `<#${c}>`).join(' ') : 'مفيش'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = ACTION_ARGS[String(args[1] || '').toLowerCase()];
      if (action !== 'kick' && action !== 'ban') {
        return say(message, { title: 'عقاب غلط', lines: ['اختار kick أو ban.'], color: COLORS.error });
      }
      honeypot.setConfig(app, { action });
      return say(message, {
        title: 'عقاب الفخ اتظبط',
        lines: [`العقاب: ${action === 'ban' ? 'حظر' : 'طرد'}`, 'الرسالة بتتمسح في الحالتين.'],
        color: COLORS.success,
      });
    }

    if (sub === 'purge') {
      const count = Math.max(0, Math.min(100, Number(args[1]) || 0));
      honeypot.setConfig(app, { purgeRecent: count });
      return say(message, {
        title: 'تنظيف إضافي',
        lines: [`هيتمسح ${count} رسالة قديمة لنفس العضو في روم الفخ.`],
        color: COLORS.success,
      });
    }

    return say(message, {
      title: 'حالة روم الفخ',
      lines: [
        `الحالة: ${config.enabled ? 'شغال' : 'مقفول'}`,
        `الرومات: ${config.channelIds.length ? config.channelIds.map((id) => `<#${id}>`).join(' ') : 'مفيش'}`,
        `العقاب: ${config.action === 'ban' ? 'حظر' : 'طرد'}`,
        `تنظيف إضافي: ${config.purgeRecent} رسالة`,
        `تنبيه المالك: ${config.alertOwner ? 'مفعل' : 'مقفول'}`,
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
          title: 'الحماية من الرايد اتقفلت',
          lines: [
            'الحماية مقفولة دلوقتي.',
            released.released
              ? `اتفتح ${released.unlocked} روم ورجعت ${released.restored} دعوة.`
              : 'مكانش في رايد شغال.',
          ],
          color: COLORS.warning,
        });
      }
      const next = antiraid.setConfig(app, { enabled: true });
      return say(message, {
        title: 'الحماية من الرايد اتشغلت',
        lines: [
          `الحد: ${next.joinThreshold} عضو في ${next.windowSeconds} ثانية`,
          `عقاب الداخلين: ${next.punishJoiners}`,
          `قفل الرومات: ${next.lockChannels ? 'مفعل' : 'مقفول'}`,
          `إيقاف الدعوات: ${next.pauseInvites ? 'مفعل' : 'مقفول'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'threshold') {
      const count = Number(args[1]);
      const seconds = Number(args[2]);
      if (!Number.isFinite(count) || count < 2 || !Number.isFinite(seconds) || seconds < 1) {
        return say(message, { title: 'أرقام غلط', lines: ['مثال: `.antiraid threshold 8 60`.'], color: COLORS.error });
      }
      const next = antiraid.setConfig(app, { joinThreshold: Math.floor(count), windowSeconds: Math.floor(seconds) });
      return say(message, {
        title: 'حد الرايد اتظبط',
        lines: [`${next.joinThreshold} عضو في ${next.windowSeconds} ثانية.`],
        color: COLORS.success,
      });
    }

    if (sub === 'punish') {
      const action = ACTION_ARGS[String(args[1] || '').toLowerCase()];
      if (!['kick', 'ban', 'timeout', 'none'].includes(action)) {
        return say(message, {
          title: 'عقاب غلط',
          lines: ['اختار kick أو ban أو timeout أو none.'],
          color: COLORS.error,
        });
      }
      antiraid.setConfig(app, { punishJoiners: action });
      return say(message, {
        title: 'عقاب الرايد اتظبط',
        lines: [`العقاب: ${action}`],
        color: COLORS.success,
      });
    }

    if (sub === 'lock' || sub === 'invites') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'اختار on أو off', lines: ['مثال: `.antiraid lock on`.'], color: COLORS.error });
      const patch = sub === 'lock' ? { lockChannels: on === 'on' } : { pauseInvites: on === 'on' };
      antiraid.setConfig(app, patch);
      return say(message, {
        title: sub === 'lock' ? 'قفل الرومات' : 'إيقاف الدعوات',
        lines: [`الحالة: ${on === 'on' ? 'مفعل' : 'مقفول'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'now') {
      const state = await antiraid.trigger(app, guild, [message.author.id], 'manual trigger by an admin');
      return say(message, {
        title: 'رايد اتنفذ يدويًا',
        lines: [
          `رومات مقفولة: ${state.lockedChannels.length}`,
          `دعوات موقوفة: ${state.savedInvites.length}`,
          `يفتح تلقائي: <t:${Math.floor(state.endsAt / 1000)}:R>`,
        ],
        color: COLORS.warning,
      });
    }

    const state = antiraid.getState(app, guild.id);
    return say(message, {
      title: 'حالة الحماية من الرايد',
      lines: [
        `الحالة: ${config.enabled ? 'شغال' : 'مقفول'}`,
        `الحد: ${config.joinThreshold} عضو في ${config.windowSeconds} ثانية`,
        `عقاب الداخلين: ${config.punishJoiners}`,
        `قفل الرومات: ${config.lockChannels ? 'مفعل' : 'مقفول'}`,
        `إيقاف الدعوات: ${config.pauseInvites ? 'مفعل' : 'مقفول'}`,
        `يفتح تلقائي بعد: ${config.autoUnlockMinutes} دقيقة`,
        state?.active ? `في رايد شغال من ${state.startedAt} — ${state.joiners.length} عضو` : 'مفيش رايد شغال',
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
          title: sub === 'add' ? 'رتبة موثوقة' : 'الرتبة اتشالت',
          lines: [`الرتبة: <@&${role.id}>`, r.changed ? 'تم التغيير.' : 'مكانت متضافة أصلاً.'],
          color: COLORS.success,
        });
      }
      const t = await resolveTarget(app, message, args.slice(1));
      if (!t) return say(message, { title: 'مش لاقي حد', lines: ['منشن عضو أو رتبة.'], color: COLORS.error });
      const r = sub === 'add' ? trust.addUser(app, t.id) : trust.removeUser(app, t.id);
      return say(message, {
        title: sub === 'add' ? 'عضو موثوق' : 'العضو اتشال',
        lines: [`العضو: <@${t.id}>`, r.changed ? 'تم التغيير.' : 'مكانش متضاف أصلاً.'],
        color: COLORS.success,
      });
    }

    if (sub === 'staff') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'اختار on أو off', lines: ['مثال: `.trust staff on`.'], color: COLORS.error });
      trust.setIncludeStaff(app, on === 'on');
      return say(message, {
        title: 'ثقة الإدارة',
        lines: [
          `رتب الإدارة ${on === 'on' ? 'بقت موثوقة' : 'مش موثوقة'}.`,
          'الرتب: admin / support / escalation / levelManager.',
        ],
        color: COLORS.success,
      });
    }

    const summary = trust.summary(app);
    return say(message, {
      title: 'قائمة الموثوقين',
      lines: [
        `أعضاء: ${summary.users.length ? summary.users.map((id) => `<@${id}>`).join(' ') : 'مفيش'}`,
        `رتب: ${summary.roles.length ? summary.roles.map((id) => `<@&${id}>`).join(' ') : 'مفيش'}`,
        `رتب الإدارة موثوقة: ${summary.includeStaff ? 'أيوه' : 'لأ'}`,
        'الموثوقين مستثنيين من التحقق والفخ والرايد وكل الفلاتر.',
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
      title: 'حالة الحماية',
      lines: [
        `التحقق: ${v.enabled ? `شغال (${verification.MODE_LABEL[v.mode]})` : 'مقفول'} • مستنيين ${verification.pendingCount(app)}`,
        `روم الفخ: ${h.enabled ? `شغال (${h.channelIds.length} روم، ${h.action})` : 'مقفول'}`,
        `مكافحة الرايد: ${a.enabled ? `شغال (${a.joinThreshold}/${a.windowSeconds}ث)` : 'مقفول'}${state?.active ? ' • في رايد الآن' : ''}`,
        `فلتر الروابط: ${antilink.cfg(app).enabled ? 'شغال' : 'مقفول'}`,
        `وحش الحماية: ${beast.isActive(app) ? 'شغال' : 'مقفول'}`,
        `AutoMod: ${automod.cfg(app).enabled ? `شغال (${automod.cfg(app).dryRun ? 'معاينة' : 'تنفيذ'})` : 'مقفول'}`,
        `الموثوقين: ${t.users.length} عضو • ${t.roles.length} رتبة${t.includeStaff ? ' • رتب الإدارة' : ''}`,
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
        title: next.enabled ? 'فلتر الروابط اتشغل' : 'فلتر الروابط اتقفل',
        lines: [
          `الحالة: ${next.enabled ? 'شغال' : 'مقفول'}`,
          `دعوات: ${next.blockInvites ? 'محجوبة' : 'مسموحة'} • نصب: ${next.blockScam ? 'محجوب' : 'مسموح'} • محتوى غير لائق: ${next.blockAdult ? 'محجوب' : 'مسموح'}`,
          `الإجراء: ${next.action}`,
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (['invites', 'scam', 'adult'].includes(sub)) {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off') {
        return say(message, {
          title: 'اختار on أو off',
          lines: [`مثال: \`.antilink ${sub} on\`.`],
          color: COLORS.error,
        });
      }
      const key = sub === 'invites' ? 'blockInvites' : sub === 'scam' ? 'blockScam' : 'blockAdult';
      const next = antilink.setConfig(app, { [key]: on === 'on' });
      return say(message, {
        title: `فلتر ${sub} اتظبط`,
        lines: [`الحالة: ${next[key] ? 'مفعل' : 'مقفول'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'gifs' || sub === 'tickets') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off') {
        return say(message, {
          title: 'اختار on أو off',
          lines: [`مثال: \`.antilink ${sub} on\`.`],
          color: COLORS.error,
        });
      }
      const key = sub === 'gifs' ? 'allowGifs' : 'allowTickets';
      const next = antilink.setConfig(app, { [key]: on === 'on' });
      return say(message, {
        title: sub === 'gifs' ? 'قاعدة الجيف' : 'قاعدة التذاكر',
        lines: [
          sub === 'gifs'
            ? `الجيف ${next.allowGifs ? 'مسموح دايمًا' : 'بيتعامل كرابط عادي'}`
            : `روابط التذاكر ${next.allowTickets ? 'مسموحة بالكامل' : 'بتخضع للقواعد'}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'exempt' || sub === 'unexempt') {
      const role = resolveRole(message.guild, args.slice(1));
      if (!role)
        return say(message, {
          title: 'مش لاقي الرتبة',
          lines: ['منشن الرتبة: `.antilink exempt @رتبة`.'],
          color: COLORS.error,
        });
      const set = new Set(config.exemptRoleIds);
      if (sub === 'exempt') set.add(role.id);
      else set.delete(role.id);
      const next = antilink.setConfig(app, { exemptRoleIds: [...set] });
      return say(message, {
        title: sub === 'exempt' ? 'رتبة مسموح لها بالروابط' : 'الرتبة اتشالت',
        lines: [
          `الرتبة: <@&${role.id}>`,
          'مسموح لها بالروابط العادية، لكن الدعوات لسه ممنوعة عليها.',
          `عدد الرتب المسموحة: ${next.exemptRoleIds.length}`,
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = String(args[1] || '').toLowerCase();
      if (!['delete', 'warn', 'timeout'].includes(action)) {
        return say(message, { title: 'إجراء غلط', lines: ['اختار delete أو warn أو timeout.'], color: COLORS.error });
      }
      antilink.setConfig(app, { action });
      return say(message, { title: 'إجراء الروابط اتظبط', lines: [`الإجراء: ${action}`], color: COLORS.success });
    }

    if (sub === 'allow' || sub === 'deny') {
      const domain = String(args[1] || '')
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '');
      if (!domain.includes('.')) {
        return say(message, {
          title: 'دومين غلط',
          lines: ['مثال: `.antilink allow youtube.com`.'],
          color: COLORS.error,
        });
      }
      const key = sub === 'allow' ? 'allowDomains' : 'extraDomains';
      const set = new Set(config[key]);
      if (sub === 'allow') set.add(domain);
      else set.add(domain);
      antilink.setConfig(app, { [key]: [...set] });
      return say(message, {
        title: sub === 'allow' ? 'الدومين اتسمح' : 'الدومين اتحظر',
        lines: [`الدومين: ${domain}`],
        color: COLORS.success,
      });
    }

    if (sub === 'check') {
      const url = String(args[1] || '');
      if (!url)
        return say(message, {
          title: 'اكتب رابط',
          lines: ['مثال: `.antilink check https://discord.gg/abc`.'],
          color: COLORS.error,
        });
      const hits = antilink.scan(url, config);
      return say(message, {
        title: 'فحص رابط',
        lines: hits.length
          ? [
              `النوع: ${antilink.KIND_LABEL[hits[0].kind] || hits[0].kind}`,
              `الدومين: ${hits[0].host}`,
              'النتيجة: هيتمنع',
            ]
          : ['النتيجة: مسموح', 'مفيش قاعدة اتطابقت.'],
        color: hits.length ? COLORS.error : COLORS.success,
      });
    }

    return say(message, {
      title: 'حالة فلتر الروابط',
      lines: [
        `الحالة: ${config.enabled ? 'شغال' : 'مقفول'}`,
        `دعوات: ${config.blockInvites ? 'محجوبة' : 'مسموحة'}`,
        `نصب/تصيّد: ${config.blockScam ? 'محجوب' : 'مسموح'}`,
        `محتوى غير لائق: ${config.blockAdult ? 'محجوب' : 'مسموح'}`,
        `الإجراء: ${config.action}`,
        `الجيف: ${config.allowGifs ? 'مسموح دايمًا' : 'كرابط عادي'} • التذاكر: ${config.allowTickets ? 'مسموحة بالكامل' : 'بتخضع للقواعد'}`,
        `رتب مسموح لها بالروابط: ${config.exemptRoleIds.length} (الدعوات ممنوعة عليها برضه)`,
        `دومينات مسموحة: ${config.allowDomains.length} • مضافة للحظر: ${config.extraDomains.length}`,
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
        title: 'وحش الحماية اتشغل',
        lines: [
          'من دلوقتي أي تصرف خطر بيتعاقب فورًا من غير مهلة.',
          `العقاب: ${config.action}`,
          state.endsAt ? `بيقفل تلقائي: <t:${Math.floor(state.endsAt / 1000)}:R>` : 'بيقفل بأمر `.beast off`',
        ],
        color: COLORS.error,
      });
    }

    if (sub === 'off') {
      const res = await beast.deactivate(app, { reason: `by ${message.author.id}`, by: message.author.id });
      return say(message, {
        title: 'وحش الحماية اتقفل',
        lines: [
          res.wasActive ? 'اتقفل خلاص، رجعنا للحدود العادية.' : 'كان مقفول أصلاً.',
          'الحدود لكل مستخدم رجعت شغالة.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'action') {
      const action = String(args[1] || '').toLowerCase();
      if (!['ban', 'kick', 'timeout'].includes(action)) {
        return say(message, { title: 'عقاب غلط', lines: ['اختار ban أو kick أو timeout.'], color: COLORS.error });
      }
      beast.setConfig(app, { action });
      return say(message, { title: 'عقاب الوحش اتظبط', lines: [`العقاب: ${action}`], color: COLORS.success });
    }

    if (sub === 'duration') {
      const minutes = Math.max(0, Number(args[1]) || 0);
      beast.setConfig(app, { durationMinutes: minutes });
      return say(message, {
        title: 'مدة الوحش اتظبطت',
        lines: [minutes ? `بيقفل تلقائي بعد ${minutes} دقيقة.` : 'بيفضل شغال لحد ما تقفله بـ `.beast off`.'],
        color: COLORS.success,
      });
    }

    if (sub === 'auto') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'اختار on أو off', lines: ['مثال: `.beast auto on`.'], color: COLORS.error });
      beast.setConfig(app, { autoFromRaid: on === 'on' });
      return say(message, {
        title: 'التشغيل التلقائي',
        lines: [`هيشتغل مع الرايد: ${on === 'on' ? 'أيوه' : 'لأ'}`],
        color: COLORS.success,
      });
    }

    const state = beast.getState(app);
    return say(message, {
      title: 'حالة وحش الحماية',
      lines: [
        `الحالة: ${beast.isActive(app) ? 'شغال' : 'مقفول'}`,
        `العقاب: ${config.action}`,
        `تايم أوت: ${config.timeoutMinutes} دقيقة`,
        `بيشتغل مع الرايد: ${config.autoFromRaid ? 'أيوه' : 'لأ'}`,
        `المدة: ${config.durationMinutes ? `${config.durationMinutes} دقيقة` : 'لحد ما يتقفل يدوي'}`,
        state?.active ? `السبب: ${state.reason || '—'}` : 'مفيش تفعيل حالي',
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
        title: next.enabled ? 'automod اتشغل' : 'automod اتقفل',
        lines: [
          `الحالة: ${next.enabled ? 'شغال' : 'مقفول'}`,
          `الوضع: ${next.dryRun ? 'معاينة فقط' : 'تنفيذ حقيقي'}`,
          'التطبيق الفعلي بيتم بأمر `.automod apply`.',
        ],
        color: next.enabled ? COLORS.success : COLORS.warning,
      });
    }

    if (sub === 'dryrun') {
      const on = String(args[1] || '').toLowerCase();
      if (on !== 'on' && on !== 'off')
        return say(message, { title: 'اختار on أو off', lines: ['مثال: `.automod dryrun off`.'], color: COLORS.error });
      automod.setConfig(app, { dryRun: on === 'on' });
      return say(message, {
        title: 'وضع المعاينة',
        lines: [
          on === 'on'
            ? 'المعاينة شغالة: مفيش أي قاعدة هتتبعت لـ Discord.'
            : 'التنفيذ الحقيقي شغال: `.automod apply` هيعدل قواعد Discord.',
        ],
        color: COLORS.success,
      });
    }

    if (sub === 'toggle') {
      const key = String(args[1] || '').toLowerCase();
      if (!automod.RULE_KEYS.includes(key)) {
        return say(message, {
          title: 'قاعدة غلط',
          lines: [`اختار: ${automod.RULE_KEYS.join(', ')}`],
          color: COLORS.error,
        });
      }
      const next = automod.toggle(app, key);
      return say(message, {
        title: 'القاعدة اتغيرت',
        lines: [`${automod.RULE_LABEL[key]}: ${next[key].enabled ? 'مفعلة' : 'مقفولة'}`],
        color: COLORS.success,
      });
    }

    if (sub === 'preview') {
      return say(message, { title: 'automod — معاينة', lines: automod.previewLines(app), color: COLORS.neutral });
    }

    if (sub === 'apply') {
      const result = await automod.apply(app, message.guild);
      return say(message, {
        title: 'automod — تنفيذ',
        lines: [
          `الوضع: ${result.dryRun ? 'معاينة فقط — مفيش تغيير اتبعت' : 'تنفيذ حقيقي'}`,
          `اتعمل: ${result.created.length ? result.created.join(' • ') : 'مفيش'}`,
          `اتحدث: ${result.updated.length ? result.updated.join(' • ') : 'مفيش'}`,
          `فشل: ${result.skipped.length ? result.skipped.join(' • ') : 'مفيش'}`,
          ...(result.reason ? [result.reason] : []),
        ],
        color: result.skipped.length ? COLORS.warning : COLORS.success,
      });
    }

    if (sub === 'clear') {
      const res = await automod.clear(app, message.guild);
      return say(message, {
        title: 'automod — مسح',
        lines: [`اتمسح: ${res.removed.length ? res.removed.join(' • ') : 'مفيش'}`, ...(res.reason ? [res.reason] : [])],
        color: COLORS.warning,
      });
    }

    if (sub === 'panel') {
      await adminReply(message, automod.panelPayload(app));
      return null;
    }

    const status = await automod.status(app, message.guild);
    return say(message, {
      title: 'حالة automod',
      lines: [
        `الحالة: ${config.enabled ? 'شغال' : 'مقفول'} • ${config.dryRun ? 'معاينة' : 'تنفيذ'}`,
        `العقاب: ${config.action === 'timeout' ? `حجب + تايم أوت ${config.timeoutSeconds}ث` : 'حجب الرسالة'}`,
        `قواعد Discord: ${status.available ? (status.rules.length ? status.rules.map((r) => `${r.name}${r.enabled ? '' : ' (مقفولة)'}`).join(' • ') : 'مفيش') : 'مش متاح (صلاحيات)'}`,
        ...automod.previewLines(app).slice(4),
      ],
      color: COLORS.neutral,
    });
  },
};

module.exports = [verify, honey, raid, trustCmd, securityStatus, linkCmd, beastCmd, automodCmd];
module.exports.isAdminMember = isAdminMember;
