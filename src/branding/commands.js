'use strict';

// /brand - a customer customises their own bot from Discord: name, colours,
// footer, language, emoji, module switches, welcome and rules artwork, the
// nickname pattern, presets, and a reset for each section. Everything is saved
// per server and applied to the next message; nothing needs a restart.

const { MessageFlags } = require('discord.js');
const { isAdmin } = require('../utils/permissions');
const { infoEmbed, successEmbed, errorEmbed } = require('../utils/embedStyle');
const { warn } = require('../utils/errors');
const { parseColour, colourHex, SECTIONS } = require('./branding');
const modules = require('./modules');
const i18n = require('../i18n');

const EPH = MessageFlags.Ephemeral;

/**
 * @param {any} interaction
 * @param {any} payload
 * @returns {Promise<any>}
 */
function reply(interaction, payload) {
  return interaction.reply({ allowedMentions: { parse: [] }, flags: EPH, ...payload });
}

/**
 * @param {any} branding
 * @param {string} guildId
 * @returns {string}
 */
function showBody(branding, guildId) {
  const effective = branding.effective(guildId);
  const t = (key, vars) => branding.t(guildId, key, vars);
  const states = branding.moduleStates(guildId, { guild: interaction.guild });
  const on = states.filter((s) => s.on).map((s) => s.module.label);
  const locked = states
    .filter((s) => !s.allowed)
    .map((s) => `${s.module.label} (${s.requiredPlan ? s.requiredPlan.label : 'paid'})`);
  const lines = [
    `${t('brand.showName')}: **${branding.brandName(guildId)}**`,
    `${t('brand.showColour')}: \`${colourHex(effective.theme.colors.info)}\``,
    `${t('brand.showFooter')}: \`${effective.theme.footer}\``,
    `${t('brand.showLanguage')}: **${i18n.language(effective.language).label}**`,
    `${t('brand.showPreset')}: **${effective.preset}**`,
    '',
    `${t('brand.showModules')}: ${on.length ? on.join(', ') : '—'}`,
    `${t('brand.showLocked')}: ${locked.length ? locked.join(', ') : t('brand.showNothingLocked')}`,
  ];
  return lines.join('\n');
}

/**
 * @param {any} app
 * @param {any} interaction
 * @returns {Promise<any>}
 */
async function handleBrandCommand(app, interaction) {
  const branding = app && app.branding;
  const guildId = interaction.guildId || (interaction.guild && interaction.guild.id) || null;
  if (!branding) return reply(interaction, { content: 'Branding is not available in this build.' });
  if (!guildId) return reply(interaction, { content: i18n.t('common.serverOnly') });

  const sub = interaction.options.getSubcommand(true);
  const actorId = (interaction.user && interaction.user.id) || '';
  const t = (key, vars) => branding.t(guildId, key, vars);

  if (sub === 'show') {
    return reply(interaction, { embeds: [infoEmbed(showBody(branding, guildId), t('brand.title'))] });
  }

  if (sub === 'presets') {
    const lines = branding
      .presets()
      .map((preset) => `**${preset.id}** - ${preset.label}: ${preset.summary} (${preset.language})`);
    return reply(interaction, {
      embeds: [infoEmbed([t('brand.presetsBody'), '', ...lines].join('\n'), t('brand.presetsTitle'))],
    });
  }

  if (!isAdmin(interaction.member, app)) return reply(interaction, { content: t('common.noPermission') });

  if (sub === 'preset') {
    const result = branding.applyPreset(guildId, interaction.options.getString('name', true), { actorId });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [
          errorEmbed(
            t('brand.unknownPreset', {
              list: branding
                .presets()
                .map((p) => p.id)
                .join(', '),
            }),
          ),
        ],
      });
    }
    return reply(interaction, { embeds: [successEmbed(t('brand.presetApplied', { preset: result.preset.label }))] });
  }

  if (sub === 'name') {
    branding.set(guildId, { name: interaction.options.getString('text', true) }, { actorId });
    return reply(interaction, { embeds: [successEmbed(t('brand.saved'))] });
  }

  if (sub === 'footer') {
    branding.set(guildId, { theme: { footer: interaction.options.getString('text', true) } }, { actorId });
    return reply(interaction, { embeds: [successEmbed(t('brand.saved'))] });
  }

  if (sub === 'colour') {
    const colour = parseColour(interaction.options.getString('hex', true));
    if (colour === null) return reply(interaction, { embeds: [errorEmbed(t('brand.badColour'))] });
    branding.set(guildId, { theme: { colors: { info: colour } } }, { actorId });
    return reply(interaction, { embeds: [successEmbed(t('brand.saved'))] });
  }

  if (sub === 'language') {
    const language = interaction.options.getString('language', true);
    branding.set(guildId, { language }, { actorId });
    return reply(interaction, {
      embeds: [successEmbed(t('brand.languageSet', { language: i18n.language(language).label }))],
    });
  }

  if (sub === 'module') {
    const key = interaction.options.getString('module', true);
    const on = interaction.options.getString('state', true) === 'on';
    const result = branding.setModule(guildId, key, on, { actorId });
    if (!result.ok) {
      if (result.reason === 'plan') {
        const state = branding.moduleState(guildId, key, { guild: interaction.guild });
        return reply(interaction, {
          embeds: [
            errorEmbed(
              t('brand.planLocked', {
                module: state.module ? state.module.label : key,
                plan: state.requiredPlan ? state.requiredPlan.label : 'Pro',
                current: state.currentPlan ? state.currentPlan.label : 'Free',
              }),
            ),
          ],
        });
      }
      return reply(interaction, {
        embeds: [
          errorEmbed(
            t('brand.unknownModule', {
              list: modules
                .moduleList()
                .map((m) => m.key)
                .join(', '),
            }),
          ),
        ],
      });
    }
    return reply(interaction, {
      embeds: [successEmbed(t(on ? 'brand.moduleOn' : 'brand.moduleOff', { module: result.module.label }))],
    });
  }

  if (sub === 'reset') {
    const section = interaction.options.getString('section', true);
    const result = branding.reset(guildId, section, { actorId });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [errorEmbed(t('brand.unknownSection', { list: ['all', ...SECTIONS].join(', ') }))],
      });
    }
    return reply(interaction, {
      embeds: [successEmbed(section === 'all' ? t('brand.resetAll') : t('brand.reset', { section }))],
    });
  }

  if (sub === 'artwork') {
    const kind = interaction.options.getString('kind', true);
    const attachment = interaction.options.getAttachment('image', true);
    let buffer;
    try {
      const response = await app.fetchBuffer(attachment.url, { maxBytes: 8 * 1024 * 1024 });
      buffer = Buffer.isBuffer(response) ? response : response && response.buffer;
    } catch (err) {
      warn('branding', 'artwork download failed', err);
      return reply(interaction, { embeds: [errorEmbed('That image could not be downloaded.')] });
    }
    const extension = (
      String(attachment.name || '')
        .split('.')
        .pop() || 'png'
    ).toLowerCase();
    const saved = branding.saveArtwork(guildId, kind, buffer, extension);
    if (!saved.ok) return reply(interaction, { embeds: [errorEmbed(`Could not save that image (${saved.reason}).`)] });
    return reply(interaction, { embeds: [successEmbed(t('brand.artworkSaved', { kind }))] });
  }

  if (sub === 'nickname') {
    const pattern = interaction.options.getString('pattern') || '';
    branding.set(guildId, { nicknamePattern: pattern }, { actorId });
    if (!pattern) return reply(interaction, { embeds: [successEmbed(t('brand.nicknameCleared'))] });
    const nickname = branding.nicknameFor(guildId, { serverName: interaction.guild ? interaction.guild.name : '' });
    try {
      if (interaction.guild && interaction.guild.members && interaction.guild.members.me) {
        await interaction.guild.members.me.setNickname(nickname);
      }
    } catch (err) {
      warn('branding', 'could not set the nickname', err);
    }
    return reply(interaction, { embeds: [successEmbed(t('brand.nicknameSet', { nickname }))] });
  }

  return reply(interaction, { content: 'Unknown subcommand.' });
}

module.exports = { handleBrandCommand, showBody };
