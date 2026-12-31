'use strict';

// /customize - one surface for everything the bot says and shows, and
// /commands - one list of everything that exists (prefix and slash).
//
// Customisation lives in the bot's database per server, so a change takes
// effect on the next message the bot sends, survives restarts, and can be
// undone with /customize reset.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const { isAdmin } = require('../utils/permissions');
const { AREAS, TOKENS, areaLabel, key, keysOf, tokensIn } = require('../systems/customize');
const { infoEmbed, successEmbed, warningEmbed } = require('../utils/embedStyle');

const EPH = MessageFlags.Ephemeral;
const DENIED = "You don't have permission!";
const VALUE_MAX = 1000;

const AREA_CHOICES = [
  ...AREAS.map((a) => ({ name: `${a.en} · ${a.ar}`, value: a.key })),
  { name: 'emoji · الإيموجي', value: 'emoji' },
];

function areaChoices() {
  return AREA_CHOICES;
}

function keyChoices(area) {
  if (!area) return keysOf().map((k) => ({ name: k.id, value: k.id }));
  if (area === 'emoji') return [];
  return keysOf(area).map((k) => ({ name: k.id, value: k.id }));
}

// ---- slash definitions ----------------------------------------------------

function customizeDefinition() {
  return new SlashCommandBuilder()
    .setName('customize')
    .setDescription('Change texts, panels and emoji · غيّر النصوص و الپانلات و الإيموجي')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) =>
      s
        .setName('view')
        .setDescription('Show the texts of an area · اعرض نصوص قسم')
        .addStringOption((o) =>
          o
            .setName('area')
            .setDescription('Area · القسم')
            .addChoices(...areaChoices()),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('set')
        .setDescription('Change one text · غيّر نص')
        .addStringOption((o) =>
          o
            .setName('area')
            .setDescription('Area · القسم')
            .setRequired(true)
            .addChoices(...areaChoices().filter((c) => c.value !== 'emoji')),
        )
        .addStringOption((o) =>
          o.setName('key').setDescription('Which text · أنهي نص').setRequired(true).setAutocomplete(true),
        )
        .addStringOption((o) =>
          o
            .setName('value')
            .setDescription('New text; {user} and {server} are filled in · النص الجديد')

            .setRequired(true)
            .setMaxLength(VALUE_MAX),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('emoji')
        .setDescription('Use a server emoji · استخدم إيموجي السيرفر')
        .addStringOption((o) =>
          o.setName('key').setDescription('Which emoji key · أنهي إيموجي').setRequired(true).setAutocomplete(true),
        )
        .addStringOption((o) =>
          o.setName('emoji').setDescription('Server or unicode emoji · إيموجي').setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('reset')
        .setDescription('Back to the default · رجّع الأصل')
        .addStringOption((o) =>
          o
            .setName('area')
            .setDescription('Area (empty = everything) · القسم')
            .addChoices(...areaChoices()),
        )
        .addStringOption((o) => o.setName('key').setDescription('One text · نص واحد').setAutocomplete(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('language')
        .setDescription('Default text language · لغة النصوص')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('auto, English or Arabic · اللغة')
            .setRequired(true)
            .addChoices(
              { name: 'auto (as shipped)', value: 'auto' },
              { name: 'English', value: 'en' },
              { name: 'العربية', value: 'ar' },
            ),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('preview')
        .setDescription('Preview an area · معاينة قسم')
        .addStringOption((o) =>
          o
            .setName('area')
            .setDescription('Area · القسم')
            .setRequired(true)
            .addChoices(...areaChoices().filter((c) => c.value !== 'emoji')),
        ),
    )
    .addSubcommand((s) => s.setName('tokens').setDescription('List tokens like {user} · اعرض الرموز'));
}

function commandsDefinition() {
  return new SlashCommandBuilder().setName('commands').setDescription('Every command: slash and prefix · كل الأوامر');
}

// ---- helpers --------------------------------------------------------------

function langOf(app, guildId) {
  return app.customize.language(guildId) === 'ar' ? 'ar' : 'en';
}

function t(lang, en, ar) {
  return lang === 'ar' ? ar : en;
}

const clip = (value, max = 120) => {
  const s = String(value ?? '').replace(/\n/g, ' ↵ ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

function sampleVars(app, guild, lang) {
  const server = guild?.name || (lang === 'ar' ? 'السيرفر' : 'the server');
  return {
    user: '@member',
    user_name: lang === 'ar' ? 'عضو' : 'member',
    server,
    channel: '#ticket-0001',
    rules: '#rules',
    chat: '#chat',
    level: 12,
    role: '@VIP',
    price: 5000,
    balance: 12000,
    count: 1,
    reason: lang === 'ar' ? 'سبب' : 'reason',
    duration: '10m',
    seconds: 5,
    emoji: '',
    page: 1,
    total: 1,
  };
}

function viewEmbed(app, guildId, guild, area, lang) {
  const keys = area && area !== 'emoji' ? keysOf(area) : area === 'emoji' ? [] : keysOf();
  const language = app.customize.language(guildId);
  const overrides = app.customize.overrides(guildId).length;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(
      area
        ? `${t(lang, 'Customisation', 'التخصيص')} · ${area === 'emoji' ? t(lang, 'emoji', 'إيموجي') : areaLabel(area, lang)}`
        : t(lang, 'Customisation', 'التخصيص'),
    )
    .setFooter({ text: 'Glory' });

  if (!area) {
    const lines = [];
    for (const a of AREAS) {
      const count = keysOf(a.key).length;
      const changed = keysOf(a.key).filter((k) => app.customize.isOverridden(guildId, k.id)).length;
      lines.push(
        `**${areaLabel(a.key, lang)}** — ${count} ${t(lang, 'texts', 'نص')}, ${changed} ${t(lang, 'changed', 'متغير')}`,
      );
    }
    const emojiChanged = app.customize.emojiKeys().filter((k) => app.customize.storedEmoji(guildId, k)).length;
    lines.push(
      `**${t(lang, 'emoji', 'إيموجي')}** — ${app.customize.emojiKeys().length} ${t(lang, 'keys', 'مفتاح')}, ${emojiChanged} ${t(lang, 'changed', 'متغير')}`,
    );
    embed.setDescription(
      [
        ...lines,
        '',
        `**${t(lang, 'language', 'اللغة')}:** \`${language}\``,
        `**${t(lang, 'changed texts', 'نصوص متغيرة')}:** ${overrides}`,
        '',
        t(
          lang,
          'Use `/customize view <area>` for the exact texts, `/customize set` to change one.',
          'استخدم `/customize view <area>` تشوف النصوص، و `/customize set` تغير واحد.',
        ),
      ].join('\n'),
    );
    return embed;
  }

  if (area === 'emoji') {
    const lines = app.customize.emojiKeys().map((k) => {
      const stored = app.customize.storedEmoji(guildId, k);
      const configured = app.config.emojis?.[k];
      const shown = stored || (configured ? `<${t(lang, 'bot emoji', 'إيموجي البوت')} ${configured}>` : '—');
      return `\`${k}\` → ${stored ? shown : `— (${t(lang, 'bot default', 'الافتراضي')})`}`;
    });
    embed.setDescription(
      `${t(lang, 'Server emoji per key. Set one with `/customize emoji`.', 'إيموجي السيرفر لكل مفتاح. غيّره بـ `/customize emoji`.')}\n\n${lines.join('\n')}`.slice(
        0,
        4000,
      ),
    );
    return embed;
  }

  const vars = sampleVars(app, guild, lang);
  const lines = keys.map((k) => {
    const flag = app.customize.isOverridden(guildId, k.id) ? ' •' : '';
    return `**${k.id}**${flag}\n\`${clip(app.customize.render(guildId, k.id, vars), 160)}\``;
  });
  embed.setDescription(lines.join('\n').slice(0, 4000));
  return embed;
}

function tokensEmbed(lang) {
  const lines = Object.entries(TOKENS).map(([name, desc]) => `\`{${name}}\` — ${desc}`);
  return infoEmbed(
    `${lines.join('\n')}\n\n${t(
      lang,
      'A text only accepts the tokens listed for it; `/customize view <area>` shows which.',
      'كل نص بيقبل رموز معينة بس، و `/customize view <area>` بيوضحها.',
    )}`,
    t(lang, 'Tokens', 'الرموز'),
  );
}

// ---- handlers -------------------------------------------------------------

async function handleCustomize(app, interaction) {
  const guildId = interaction.guildId || interaction.guild?.id;
  const lang = langOf(app, guildId);
  if (!isAdmin(interaction.member, app)) {
    return interaction.reply({ content: t(lang, DENIED, 'مش معاك صلاحية!'), flags: EPH });
  }
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'view') {
    const area = interaction.options.getString('area');
    return interaction.reply({
      embeds: [viewEmbed(app, guildId, interaction.guild, area, lang)],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  }

  if (sub === 'tokens') {
    return interaction.reply({ embeds: [tokensEmbed(lang)], flags: EPH, allowedMentions: { parse: [] } });
  }

  if (sub === 'set') {
    const area = interaction.options.getString('area', true);
    const id = interaction.options.getString('key', true);
    const def = key(id);
    if (!def) {
      return interaction.reply({
        content: t(lang, `Unknown text \`${id}\`.`, `النص \`${id}\` مش موجود.`),
        flags: EPH,
      });
    }
    if (def.area !== area) {
      return interaction.reply({
        content: t(
          lang,
          `\`${id}\` belongs to \`${def.area}\`, not \`${area}\`.`,
          `\`${id}\` تابع لـ \`${def.area}\` مش \`${area}\`.`,
        ),
        flags: EPH,
      });
    }
    const value = interaction.options.getString('value', true);
    const res = app.customize.set(guildId, id, value);
    if (!res.ok) {
      return interaction.reply({
        embeds: [warningEmbed(t(lang, res.error, res.error), t(lang, 'Not saved', 'متحفظش'))],
        flags: EPH,
      });
    }
    const vars = sampleVars(app, interaction.guild, lang);
    return interaction.reply({
      embeds: [
        successEmbed(
          [
            `\`${id}\` ${t(lang, 'is now:', 'بقى:')}`,
            `> ${clip(app.customize.render(guildId, id, vars), 600)}`,
            '',
            t(lang, 'It applies from the next message.', 'هيتطبق من أول رسالة جاية.'),
          ].join('\n'),
          t(lang, 'Saved', 'اتحفظ'),
        ),
      ],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  }

  if (sub === 'emoji') {
    const emojiKey = interaction.options.getString('key', true);
    const raw = interaction.options.getString('emoji', true);
    const res = await app.customize.setEmoji(guildId, emojiKey, raw, interaction.guild);
    if (!res.ok) {
      return interaction.reply({
        embeds: [warningEmbed(t(lang, res.error, res.error), t(lang, 'Not saved', 'متحفظش'))],
        flags: EPH,
      });
    }
    app.customize.applyTheme();
    return interaction.reply({
      embeds: [
        successEmbed(
          t(lang, `\`${emojiKey}\` now uses ${res.value}.`, `\`${emojiKey}\` بقى يستخدم ${res.value}.`),
          t(lang, 'Saved', 'اتحفظ'),
        ),
      ],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  }

  if (sub === 'language') {
    const mode = interaction.options.getString('mode', true);
    const res = app.customize.setLanguage(guildId, mode);
    if (!res.ok) {
      return interaction.reply({ content: res.error, flags: EPH });
    }
    const next = langOf(app, guildId);
    return interaction.reply({
      embeds: [
        successEmbed(
          t(
            next,
            `Language is now \`${mode}\`. ${mode === 'auto' ? 'Each text keeps the wording the bot ships with.' : 'Every text without its own override uses the chosen language.'}`,
            `اللغة بقت \`${mode}\`. ${mode === 'auto' ? 'كل نص بيفضل زي ما هو.' : 'أي نص مش متغير بيستخدم اللغة المختارة.'}`,
          ),
          t(next, 'Saved', 'اتحفظ'),
        ),
      ],
      flags: EPH,
    });
  }

  if (sub === 'reset') {
    const area = interaction.options.getString('area');
    const id = interaction.options.getString('key');
    if (!area && !id) {
      // Everything: needs a second, explicit click.
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`confirm:customize-reset:yes:${interaction.user.id}`)
          .setLabel(t(lang, 'Reset everything', 'رجّع كله'))
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`confirm:customize-reset:no:${interaction.user.id}`)
          .setLabel(t(lang, 'Cancel', 'إلغاء'))
          .setStyle(ButtonStyle.Secondary),
      );
      return interaction.reply({
        embeds: [
          warningEmbed(
            t(
              lang,
              'This removes every custom text, emoji swap and language choice on this server and goes back to the defaults.',
              'ده هيمسح كل النصوص و الإيموجي و اللغة المخصصة في السيرفر ويرجع للأصل.',
            ),
            t(lang, 'Reset everything?', 'أرجّع كله؟'),
          ),
        ],
        components: [row],
        flags: EPH,
      });
    }
    if (id) {
      const res = app.customize.reset(guildId, { id });
      if (!res.ok) return interaction.reply({ content: res.error, flags: EPH });
      return interaction.reply({
        embeds: [
          successEmbed(
            res.removed
              ? t(lang, `\`${id}\` is back to the default.`, `\`${id}\` رجع للأصل.`)
              : t(lang, `\`${id}\` was already the default.`, `\`${id}\` أصلاً على الأصل.`),
            t(lang, 'Reset', 'اترجّع'),
          ),
        ],
        flags: EPH,
      });
    }
    if (area === 'emoji') {
      const res = app.customize.resetEmoji(guildId);
      app.customize.applyTheme();
      return interaction.reply({
        embeds: [
          successEmbed(
            t(lang, `${res.removed} emoji override(s) removed.`, `${res.removed} إيموجي رجع للأصل.`),
            t(lang, 'Reset', 'اترجّع'),
          ),
        ],
        flags: EPH,
      });
    }
    const res = app.customize.reset(guildId, { area });
    return interaction.reply({
      embeds: [
        successEmbed(
          t(
            lang,
            `${res.removed} text(s) in \`${area}\` back to the default.`,
            `${res.removed} نص في \`${area}\` رجع للأصل.`,
          ),
          t(lang, 'Reset', 'اترجّع'),
        ),
      ],
      flags: EPH,
    });
  }

  if (sub === 'preview') {
    const area = interaction.options.getString('area', true);
    return preview(app, interaction, guildId, area, lang);
  }

  return interaction.reply({ content: t(lang, 'Unknown option.', 'خيار غير معروف.'), flags: EPH });
}

async function preview(app, interaction, guildId, area, lang) {
  if (area === 'shop') {
    const payload = await app.shop.panelPayload(interaction.guild);
    return interaction.reply({ ...payload, flags: EPH });
  }
  if (area === 'tickets') {
    const payload = await app.tickets.panelPayload();
    return interaction.reply({ ...payload, flags: EPH });
  }
  const vars = sampleVars(app, interaction.guild, lang);
  const lines = keysOf(area).map((k) => app.customize.render(guildId, k.id, vars));
  if (area === 'music') {
    lines.unshift(`# ${app.customize.render(guildId, 'music.panelTitle', vars)}`);
    lines.push(`-# ${app.customize.render(guildId, 'music.panelFooter', vars)}`);
  }
  return interaction.reply({
    embeds: [
      infoEmbed(
        lines.join('\n').slice(0, 4000),
        t(lang, `Preview · ${areaLabel(area, lang)}`, `معاينة · ${areaLabel(area, lang)}`),
      ),
    ],
    flags: EPH,
    allowedMentions: { parse: [] },
  });
}

// Called from the reset confirmation button (confirm:customize-reset:...).
async function resetAll(app, interaction) {
  const guildId = interaction.guildId || interaction.guild?.id;
  const lang = langOf(app, guildId);
  if (!isAdmin(interaction.member, app)) {
    return interaction.update({ content: DENIED, embeds: [], components: [] });
  }
  const texts = app.customize.reset(guildId, {});
  const emojis = app.customize.resetEmoji(guildId);
  app.customize.setLanguage(guildId, 'auto');
  app.customize.applyTheme();
  return interaction.update({
    content: t(
      lang,
      `Reset: ${texts.removed} text(s), ${emojis.removed} emoji override(s), language back to auto.`,
      `اترجّع: ${texts.removed} نص، ${emojis.removed} إيموجي، و اللغة رجعت auto.`,
    ),
    embeds: [],
    components: [],
    allowedMentions: { parse: [] },
  });
}

// ---- /commands ------------------------------------------------------------

function commandListEmbed(app, lang) {
  const prefix = app.settings.prefix;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(t(lang, 'Commands', 'الأوامر'))
    .setFooter({ text: 'Glory' });

  const byCategory = new Map();
  for (const cmd of app.registry.list) {
    if (!byCategory.has(cmd.category)) byCategory.set(cmd.category, []);
    byCategory.get(cmd.category).push(`\`${prefix}${cmd.name}\``);
  }
  const sections = [];
  for (const [category, names] of byCategory) {
    sections.push(`**${category}**\n${names.join(', ')}`);
  }
  const slash = ['customize', 'commands', ...Object.keys(app.slashHandlers || {})]
    .filter((n, i, arr) => arr.indexOf(n) === i)
    .map((n) => `\`/${n}\``);
  const music = app.music?.registry?.toJSON?.() || [];
  const musicNames = music.map((d) => `\`/${d.name}\``);

  embed.addFields(
    { name: t(lang, 'Prefix commands', 'أوامر البريفكس'), value: sections.join('\n').slice(0, 1024) || '—' },
    { name: t(lang, 'Slash commands', 'أوامر السلاش'), value: slash.join(', ').slice(0, 1024) || '—' },
    { name: t(lang, 'Music', 'الموسيقى'), value: musicNames.join(', ').slice(0, 1024) || '—' },
  );
  if (sections.length > 1) {
    // A long prefix list can overflow one field; spill the rest into a second.
    const rest = sections.slice(Math.ceil(sections.length / 2));
    if (rest.length && embed.data.fields?.[0]?.value?.length >= 1000) {
      embed.addFields({ name: '\u200b', value: rest.join('\n').slice(0, 1024) });
    }
  }
  return embed;
}

async function handleCommands(app, interaction) {
  const guildId = interaction.guildId || interaction.guild?.id;
  const lang = langOf(app, guildId);
  return interaction.reply({
    embeds: [commandListEmbed(app, lang)],
    flags: EPH,
    allowedMentions: { parse: [] },
  });
}

// ---- autocomplete ---------------------------------------------------------

async function autocomplete(app, interaction) {
  const focused = interaction.options.getFocused(true);
  const sub = interaction.options.getSubcommand(false);
  const typed = String(focused.value || '').toLowerCase();
  let choices = [];

  if (focused.name === 'area') {
    choices = areaChoices().filter((c) => c.value !== 'emoji' || sub === 'view' || sub === 'reset');
  } else if (focused.name === 'key') {
    if (sub === 'emoji') {
      choices = app.customize.emojiKeys().map((k) => ({ name: k, value: k }));
    } else {
      const area = interaction.options.getString('area');
      choices = keyChoices(area);
    }
  }

  const filtered = choices.filter(
    (c) => !typed || c.value.toLowerCase().includes(typed) || c.name.toLowerCase().includes(typed),
  );
  await interaction.respond(filtered.slice(0, 25)).catch(() => {});
  return true;
}

module.exports = {
  customizeDefinition,
  commandsDefinition,
  handleCustomize,
  handleCommands,
  autocomplete,
  resetAll,
  viewEmbed,
  commandListEmbed,
  tokensIn,
};
