'use strict';

const { SlashCommandBuilder, MessageFlags, ChannelType } = require('discord.js');
const { hasAccess } = require('../commands');
const { warn } = require('../utils/errors');

// Slash front for the security suite.
//
// There is exactly one implementation of every security action: the text
// command objects in src/commands/securityCommands.js. This module only turns a
// chat-input interaction into the same {app, message, args} context those
// handlers already take, so the dot commands and the slash commands cannot
// drift apart. Nothing here decides what a subcommand does.
const EPH = MessageFlags.Ephemeral;

const ON_OFF = [
  { name: 'on', value: 'on' },
  { name: 'off', value: 'off' },
];

/**
 * One entry per slash command. `subs[].args(option)` builds the exact argv the
 * text handler parses, so `/verify mode captcha` becomes `['mode', 'captcha']`.
 */
const SPEC = [
  {
    name: 'verify',
    description: 'التحقق: إعداد، طريقة، استثناءات، مهلة',
    subs: [
      { name: 'setup', description: 'تجهيز رتبة وروم التحقق وارسال البانل', args: () => ['setup'] },
      { name: 'on', description: 'تشغيل التحقق', args: () => ['on'] },
      { name: 'off', description: 'قفل التحقق', args: () => ['off'] },
      {
        name: 'mode',
        description: 'طريقة التحقق',
        opts: [
          {
            kind: 'string',
            name: 'mode',
            description: 'زر تأكيد أو كابتشا أو كود',
            required: true,
            choices: [
              { name: 'زر تأكيد', value: 'button' },
              { name: 'كابتشا (صورة)', value: 'captcha' },
              { name: 'كود دخول', value: 'passcode' },
            ],
          },
        ],
        args: (o) => ['mode', o.mode],
      },
      {
        name: 'passcode',
        description: 'كود الدخول (بيتبعت في الخاص)',
        opts: [{ kind: 'string', name: 'code', description: 'الكود', required: true }],
        args: (o) => ['passcode', o.code],
      },
      {
        name: 'role',
        description: 'رتبة التحقق',
        opts: [{ kind: 'role', name: 'role', description: 'الرتبة', required: true }],
        args: (o) => ['role', o.role],
      },
      {
        name: 'unverified',
        description: 'رتبة الانتظار لحد ما يتحقق',
        opts: [{ kind: 'role', name: 'role', description: 'الرتبة', required: true }],
        args: (o) => ['unverified', o.role],
      },
      {
        name: 'channel',
        description: 'روم التحقق',
        opts: [
          {
            kind: 'channel',
            name: 'channel',
            description: 'الروم',
            required: true,
            channelTypes: [ChannelType.GuildText],
          },
        ],
        args: (o) => ['channel', o.channel],
      },
      {
        name: 'timeout',
        description: 'مهلة التحقق',
        opts: [
          { kind: 'integer', name: 'minutes', description: 'عدد الدقايق', required: true, min: 1, max: 10080 },
          {
            kind: 'string',
            name: 'action',
            description: 'لو ماعداش',
            choices: [
              { name: 'طرد', value: 'kick' },
              { name: 'ترك بدون تحقق', value: 'leave' },
            ],
          },
        ],
        args: (o) => ['timeout', o.minutes, o.action],
      },
      {
        name: 'allow',
        description: 'استثناء عضو أو رتبة من التحقق',
        opts: [
          { kind: 'user', name: 'user', description: 'العضو' },
          { kind: 'role', name: 'role', description: 'الرتبة' },
        ],
        args: (o) => ['allow', o.user || o.role],
      },
      {
        name: 'deny',
        description: 'شيل الاستثناء',
        opts: [
          { kind: 'user', name: 'user', description: 'العضو' },
          { kind: 'role', name: 'role', description: 'الرتبة' },
        ],
        args: (o) => ['deny', o.user || o.role],
      },
      { name: 'panel', description: 'ارسال بانل التحقق', args: () => ['panel'] },
      { name: 'status', description: 'حالة التحقق', args: () => ['status'] },
    ],
  },
  {
    name: 'honeypot',
    description: 'روم الفخ: أي رسالة من غير موثوق بتتعاقب',
    subs: [
      { name: 'on', description: 'تشغيل الفخ', args: () => ['on'] },
      { name: 'off', description: 'قفل الفخ', args: () => ['off'] },
      {
        name: 'add',
        description: 'ضيف روم للفخ',
        opts: [{ kind: 'channel', name: 'channel', description: 'الروم', required: true }],
        args: (o) => ['add', o.channel],
      },
      {
        name: 'remove',
        description: 'شيل روم من الفخ',
        opts: [{ kind: 'channel', name: 'channel', description: 'الروم', required: true }],
        args: (o) => ['remove', o.channel],
      },
      {
        name: 'action',
        description: 'عقاب اللي بيكتب في الفخ',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'طرد أو حظر',
            required: true,
            choices: [
              { name: 'طرد', value: 'kick' },
              { name: 'حظر', value: 'ban' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'purge',
        description: 'مسح رسايل قديمة لنفس العضو في الفخ',
        opts: [{ kind: 'integer', name: 'count', description: 'عدد الرسايل', required: true, min: 0, max: 100 }],
        args: (o) => ['purge', o.count],
      },
      { name: 'status', description: 'حالة الفخ', args: () => ['status'] },
    ],
  },
  {
    name: 'antiraid',
    description: 'مكافحة الرايد: حد الدخول والعقاب',
    subs: [
      { name: 'on', description: 'تشغيل الحماية', args: () => ['on'] },
      { name: 'off', description: 'قفل الحماية وفتح اللي اتقفل', args: () => ['off'] },
      {
        name: 'threshold',
        description: 'حد الرايد',
        opts: [
          { kind: 'integer', name: 'count', description: 'عدد الداخلين', required: true, min: 2, max: 1000 },
          { kind: 'integer', name: 'seconds', description: 'في كام ثانية', required: true, min: 1, max: 3600 },
        ],
        args: (o) => ['threshold', o.count, o.seconds],
      },
      {
        name: 'punish',
        description: 'عقاب اللي دخلوا في الهجمة',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'العقاب',
            required: true,
            choices: [
              { name: 'طرد', value: 'kick' },
              { name: 'حظر', value: 'ban' },
              { name: 'تايم أوت', value: 'timeout' },
              { name: 'بدون', value: 'none' },
            ],
          },
        ],
        args: (o) => ['punish', o.action],
      },
      {
        name: 'lock',
        description: 'قفل الرومات وقت الرايد',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['lock', o.state],
      },
      {
        name: 'invites',
        description: 'ايقاف الدعوات وقت الرايد',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['invites', o.state],
      },
      { name: 'now', description: 'تنفيذ رايد يدويًا (تجربة)', args: () => ['now'] },
      { name: 'status', description: 'حالة الحماية', args: () => ['status'] },
    ],
  },
  {
    name: 'beast',
    description: 'وحش الحماية: عقاب فوري لأي تصرف خطر',
    subs: [
      { name: 'on', description: 'تشغيل الوحش', args: () => ['on'] },
      { name: 'off', description: 'قفل الوحش', args: () => ['off'] },
      {
        name: 'action',
        description: 'العقاب',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'العقاب',
            required: true,
            choices: [
              { name: 'حظر', value: 'ban' },
              { name: 'طرد', value: 'kick' },
              { name: 'تايم أوت', value: 'timeout' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'duration',
        description: 'مدة التشغيل بالدقايق (0 = لحد ما تقفله)',
        opts: [{ kind: 'integer', name: 'minutes', description: 'الدقايق', required: true, min: 0, max: 10080 }],
        args: (o) => ['duration', o.minutes],
      },
      {
        name: 'auto',
        description: 'يشتغل تلقائي مع الرايد',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['auto', o.state],
      },
      { name: 'status', description: 'حالة الوحش', args: () => ['status'] },
    ],
  },
  {
    name: 'automod',
    description: 'AutoMod بتاع ديسكورد: صفحة تبديلات ومعاينة',
    subs: [
      { name: 'on', description: 'تشغيل AutoMod', args: () => ['on'] },
      { name: 'off', description: 'قفل AutoMod', args: () => ['off'] },
      {
        name: 'dryrun',
        description: 'وضع المعاينة (مفيش تغيير في ديسكورد)',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['dryrun', o.state],
      },
      {
        name: 'toggle',
        description: 'تشغيل/قفل قاعدة',
        opts: [
          {
            kind: 'string',
            name: 'rule',
            description: 'القاعدة',
            required: true,
            choices: [
              { name: 'كلمات ممنوعة', value: 'keyword' },
              { name: 'سبام المنشن', value: 'mentions' },
              { name: 'سبام الروابط', value: 'links' },
              { name: 'الشتيمة', value: 'profanity' },
            ],
          },
        ],
        args: (o) => ['toggle', o.rule],
      },
      { name: 'preview', description: 'معاينة القواعد قبل التنفيذ', args: () => ['preview'] },
      { name: 'apply', description: 'تطبيق القواعد على ديسكورد', args: () => ['apply'] },
      { name: 'clear', description: 'مسح قواعد البوت من AutoMod', args: () => ['clear'] },
      { name: 'panel', description: 'صفحة التبديلات', args: () => ['panel'] },
      { name: 'status', description: 'حالة AutoMod', args: () => ['status'] },
    ],
  },
  {
    name: 'antilink',
    description: 'فلتر الروابط: دعوات، نصب، ومحتوى غير لائق',
    subs: [
      { name: 'on', description: 'تشغيل الفلتر', args: () => ['on'] },
      { name: 'off', description: 'قفل الفلتر', args: () => ['off'] },
      {
        name: 'invites',
        description: 'حجب دعوات السيرفرات',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['invites', o.state],
      },
      {
        name: 'scam',
        description: 'حجب روابط النصب والتصيد',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['scam', o.state],
      },
      {
        name: 'adult',
        description: 'حجب الروابط غير اللائقة',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['adult', o.state],
      },
      {
        name: 'gifs',
        description: 'الجيف مسموح دايمًا',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['gifs', o.state],
      },
      {
        name: 'tickets',
        description: 'الروابط مسموحة بالكامل جوه التذاكر',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['tickets', o.state],
      },
      {
        name: 'exempt',
        description: 'رتبة مسموح لها بالروابط (الدعوات لأ)',
        opts: [{ kind: 'role', name: 'role', description: 'الرتبة', required: true }],
        args: (o) => ['exempt', o.role],
      },
      {
        name: 'unexempt',
        description: 'شيل رتبة من المسموح لها',
        opts: [{ kind: 'role', name: 'role', description: 'الرتبة', required: true }],
        args: (o) => ['unexempt', o.role],
      },
      {
        name: 'action',
        description: 'الاجراء',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'الاجراء',
            required: true,
            choices: [
              { name: 'مسح الرسالة', value: 'delete' },
              { name: 'تحذير', value: 'warn' },
              { name: 'تايم أوت', value: 'timeout' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'allow',
        description: 'دومين مسموح',
        opts: [{ kind: 'string', name: 'domain', description: 'مثال: youtube.com', required: true }],
        args: (o) => ['allow', o.domain],
      },
      {
        name: 'deny',
        description: 'دومين ممنوع',
        opts: [{ kind: 'string', name: 'domain', description: 'مثال: bad.example', required: true }],
        args: (o) => ['deny', o.domain],
      },
      {
        name: 'check',
        description: 'فحص رابط من غير ما يتمسح',
        opts: [{ kind: 'string', name: 'url', description: 'الرابط', required: true }],
        args: (o) => ['check', o.url],
      },
      { name: 'status', description: 'حالة الفلتر', args: () => ['status'] },
    ],
  },
  {
    name: 'trust',
    description: 'الموثوقين: مستثنيين من كل الحماية',
    subs: [
      { name: 'list', description: 'عرض القائمة', args: () => ['list'] },
      {
        name: 'add',
        description: 'ضيف عضو أو رتبة',
        opts: [
          { kind: 'user', name: 'user', description: 'العضو' },
          { kind: 'role', name: 'role', description: 'الرتبة' },
        ],
        args: (o) => ['add', o.user || o.role],
      },
      {
        name: 'remove',
        description: 'شيل عضو أو رتبة',
        opts: [
          { kind: 'user', name: 'user', description: 'العضو' },
          { kind: 'role', name: 'role', description: 'الرتبة' },
        ],
        args: (o) => ['remove', o.user || o.role],
      },
      {
        name: 'staff',
        description: 'رتب الادارة موثوقة',
        opts: [{ kind: 'string', name: 'state', description: 'on أو off', required: true, choices: ON_OFF }],
        args: (o) => ['staff', o.state],
      },
    ],
  },
  {
    name: 'security',
    description: 'حالة كل الحماية في كارت واحد',
    subs: [],
  },
];

const NAMES = SPEC.map((s) => s.name);

function addOption(sub, opt) {
  const apply = (o) => {
    o.setName(opt.name).setDescription(opt.description || opt.name);
    if (opt.required) o.setRequired(true);
    if (opt.min !== undefined) o.setMinValue(opt.min);
    if (opt.max !== undefined) o.setMaxValue(opt.max);
    if (opt.choices) o.addChoices(...opt.choices.map((c) => ({ name: c.name, value: c.value })));
    return o;
  };
  if (opt.kind === 'user') sub.addUserOption(apply);
  else if (opt.kind === 'role') sub.addRoleOption(apply);
  else if (opt.kind === 'channel') {
    sub.addChannelOption((o) => {
      apply(o);
      if (Array.isArray(opt.channelTypes) && opt.channelTypes.length) o.addChannelTypes(...opt.channelTypes);
      return o;
    });
  } else if (opt.kind === 'integer') sub.addIntegerOption(apply);
  else sub.addStringOption(apply);
  return sub;
}

/** Slash definitions for the whole security suite, built from the same SPEC. */
function definitions() {
  return SPEC.map((spec) => {
    const builder = new SlashCommandBuilder().setName(spec.name).setDescription(spec.description);
    for (const sub of spec.subs) {
      builder.addSubcommand((s) => {
        s.setName(sub.name).setDescription(sub.description || sub.name);
        for (const opt of sub.opts || []) addOption(s, opt);
        return s;
      });
    }
    return builder;
  });
}

// ----- interaction -> the argv the text handler already understands -----

function optionValue(interaction, opt) {
  const options = interaction.options;
  if (!options) return undefined;
  if (opt.kind === 'user') {
    const user = options.getUser?.(opt.name);
    return user ? `<@${user.id}>` : undefined;
  }
  if (opt.kind === 'role') {
    const role = options.getRole?.(opt.name);
    return role ? `<@&${role.id}>` : undefined;
  }
  if (opt.kind === 'channel') {
    const channel = options.getChannel?.(opt.name);
    return channel ? `<#${channel.id}>` : undefined;
  }
  if (opt.kind === 'integer') {
    const value = options.getInteger?.(opt.name);
    return value === null || value === undefined ? undefined : String(value);
  }
  const value = options.getString?.(opt.name);
  return value === null || value === undefined ? undefined : String(value);
}

function argvFor(spec, interaction) {
  if (!spec.subs.length) return [];
  let sub = null;
  try {
    sub = interaction.options.getSubcommand(false);
  } catch (_) {
    sub = null;
  }
  if (!sub) return [];
  const entry = spec.subs.find((s) => s.name === sub);
  if (!entry) return [sub];
  const values = {};
  for (const opt of entry.opts || []) values[opt.name] = optionValue(interaction, opt);
  const argv = entry.args(values) || [];
  return argv.filter((v) => v !== undefined && v !== null && v !== '');
}

// A chat-input interaction has no message, but the security handlers were
// written against one. This shim gives them exactly what they read: guild,
// member, author, channel.send (which answers the interaction) and react.
function contextFor(app, interaction, args, command) {
  let answered = false;
  const send = async (payload) => {
    const body = typeof payload === 'string' ? { content: payload } : { ...payload };
    body.allowedMentions = body.allowedMentions || { parse: [] };
    const method = answered ? 'followUp' : 'reply';
    answered = true;
    try {
      if (typeof interaction[method] === 'function') await interaction[method]({ ...body, flags: EPH });
    } catch (err) {
      warn('slash', `could not answer /${interaction.commandName}`, err);
    }
    return { delete: async () => {} };
  };
  const channel = {
    id: interaction.channelId || interaction.channel?.id,
    send,
    isTextBased: () => true,
  };
  const message = {
    id: `slash:${interaction.id || interaction.commandName}`,
    guild: interaction.guild,
    member: interaction.member,
    author: interaction.user,
    channel,
    channelId: channel.id,
    content: `/${interaction.commandName} ${args.join(' ')}`.trim(),
    reference: null,
    reply: send,
    react: async () => true,
  };
  return { app, message, args, rest: args.join(' '), command, registry: app.registry };
}

/**
 * Run the security command that matches this interaction.
 * @returns {Promise<boolean>} true when it was one of ours
 */
async function handle(app, interaction) {
  const spec = SPEC.find((s) => s.name === interaction.commandName);
  if (!spec) return false;
  const command = app.registry?.get?.(spec.name);
  if (!command) return false;

  if (!hasAccess(app, interaction.member, command)) {
    await interaction
      .reply({ content: "You don't have permission!", flags: EPH, allowedMentions: { parse: [] } })
      .catch(() => {});
    return true;
  }
  const args = argvFor(spec, interaction);
  await command.run(contextFor(app, interaction, args, command));
  return true;
}

/** Drop-in for the existing slash handler map: one entry per security command. */
function handlers() {
  const out = {};
  for (const spec of SPEC) {
    out[spec.name] = (app, interaction) => handle(app, interaction);
  }
  return out;
}

module.exports = { SPEC, NAMES, definitions, handlers, handle, argvFor, contextFor };
