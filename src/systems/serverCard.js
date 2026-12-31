'use strict';

const { ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { card, statRow, detailRow, buttonRow } = require('../ui/cardMessage');
const { label } = require('../ui/fieldEmoji');
const { formatStamp } = require('../utils/arabicTime');

const NOT_SET = 'مش متظبط';
const AVATAR_NOTE_AR =
  'ديسكورد بيدي حساب البوت صورة واحدة في كل السيرفرات، فالصورة لكل سيرفر مش ممكنة. الطريق الحقيقي: بوت لكل سيرفر من قائمة التوكنز.';
const { isSuperuserOrOwner } = require('../utils/permissions');
const { setNickname } = require('./botIdentity');
const { warn } = require('../utils/errors');

// The server identity card. It shows who the server is and offers the one
// per-server identity change Discord actually allows: the bot's nickname.
// A bot account has a single global avatar, so a per-server picture is offered
// as an explanation, never faked.
const EPH = MessageFlags.Ephemeral;
const AVATAR_NOTE = AVATAR_NOTE_AR;

function nicknameFor(guild) {
  return String(guild?.name || '')
    .trim()
    .slice(0, 32);
}

function serPayload(app, guild, member) {
  const created = Math.floor(Number(guild.createdTimestamp || 0) / 1000);
  const members = Number(guild.memberCount || guild.members?.cache?.size || 0);
  const boosts = Number(guild.premiumSubscriptionCount || 0);
  const level = Number(guild.premiumTier || 0);
  const ownerId = guild.ownerId;
  const invite = app?.config?.links?.invite || app?.settings?.invite || null;
  const numbers = (n) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US') : NOT_SET);

  // The same card shape as the rest: title block, one row per fact with the
  // value in a pill, the note as the closing line, then the actions.
  const parts = [
    statRow(label(guild, 'members', 'الأعضاء'), numbers(members)),
    statRow(label(guild, 'boosts', 'البوستات'), `${numbers(boosts)} بوست — مستوى ${level || 0}`),
    statRow(label(guild, 'created', 'اتعمل في'), created ? formatStamp(created * 1000) : NOT_SET),
    statRow(label(guild, 'owner', 'المالك'), ownerId ? `<@${ownerId}>` : NOT_SET),
    detailRow(AVATAR_NOTE_AR),
  ];

  const payload = {
    flags: MessageFlags.IsComponentsV2,
    components: [
      card({
        accent: 0x8b7bff,
        title: 'هوية السيرفر',
        subtitle: `**${guild.name || NOT_SET}**${invite ? ` — ${invite}` : ''}`,
        parts,
        actionRow: isSuperuserOrOwner(app, member)
          ? buttonRow([
              new ButtonBuilder()
                .setCustomId(`ser:nick:${member.id}`)
                .setLabel('خد اسم السيرفر')
                .setStyle(ButtonStyle.Primary),
              new ButtonBuilder()
                .setCustomId(`ser:icon:${member.id}`)
                .setLabel('صورة السيرفر؟')
                .setStyle(ButtonStyle.Secondary),
            ])
          : null,
      }),
    ],
    allowedMentions: { parse: [] },
  };
  return payload;
}

async function handleSerInteraction(app, interaction) {
  const parts = String(interaction.customId || '').split(':');
  const action = parts[1];
  const owner = parts[2];
  if (owner && interaction.user && String(interaction.user.id) !== String(owner)) {
    await interaction.reply({ content: 'These buttons belong to someone else.', flags: EPH });
    return true;
  }
  const member = interaction.member || (await interaction.guild?.members?.fetch(interaction.user.id).catch(() => null));
  if (!isSuperuserOrOwner(app, member)) {
    await interaction.reply({ content: "You don't have permission!", flags: EPH });
    return true;
  }
  if (action === 'icon') {
    await interaction.reply({ content: AVATAR_NOTE, flags: EPH, allowedMentions: { parse: [] } });
    return true;
  }
  if (action === 'nick') {
    const guild = interaction.guild;
    const wanted = nicknameFor(guild);
    const result = await setNickname(app, guild, wanted).catch((err) => {
      warn('ser', 'nickname change failed', err);
      return { ok: false, reason: 'Could not change the nickname.' };
    });
    await interaction.reply({
      content: result.ok ? result.message : result.reason,
      flags: EPH,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  return false;
}

module.exports = { serPayload, handleSerInteraction, AVATAR_NOTE, nicknameFor };
