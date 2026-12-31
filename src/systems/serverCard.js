'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { infoEmbed } = require('../utils/embedStyle');
const { isSuperuserOrOwner } = require('../utils/permissions');
const { setNickname } = require('./botIdentity');
const { warn } = require('../utils/errors');

// The server identity card. It shows who the server is and offers the one
// per-server identity change Discord actually allows: the bot's nickname.
// A bot account has a single global avatar, so a per-server picture is offered
// as an explanation, never faked.
const EPH = MessageFlags.Ephemeral;
const AVATAR_NOTE =
  'Discord gives a bot account one avatar across every server it is in, so a per-server picture is not possible.\n' +
  'The real route is one bot account per server: the multi-bot token list (the same one used for music workers) ' +
  'lets a customer get their own instance with its own name and picture.';

function nicknameFor(guild) {
  return String(guild?.name || '')
    .trim()
    .slice(0, 32);
}

function serPayload(app, guild, member) {
  const icon =
    typeof guild.iconURL === 'function' ? guild.iconURL({ size: 256, extension: 'png', forceStatic: true }) : null;
  const created = Math.floor(Number(guild.createdTimestamp || 0) / 1000);
  const members = Number(guild.memberCount || guild.members?.cache?.size || 0);
  const boosts = Number(guild.premiumSubscriptionCount || 0);
  const level = Number(guild.premiumTier || 0);
  const ownerId = guild.ownerId;
  const embed = infoEmbed(icon ? guild.name : `${guild.name}\n(no server icon set, showing the placeholder)`, 'Server')
    .setThumbnail(icon || 'https://cdn.discordapp.com/embed/avatars/0.png')
    .addFields(
      { name: 'Members', value: members.toLocaleString(), inline: true },
      { name: 'Boosts', value: `${boosts} · level ${level}`, inline: true },
      { name: 'Created', value: created ? `<t:${created}:D>` : 'unknown', inline: true },
      { name: 'Owner', value: ownerId ? `<@${ownerId}>` : 'unknown', inline: true },
    );
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (isSuperuserOrOwner(app, member)) {
    payload.components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`ser:nick:${member.id}`)
          .setLabel('Take the server name')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`ser:icon:${member.id}`)
          .setLabel('Use the server picture?')
          .setStyle(ButtonStyle.Secondary),
      ),
    ];
  }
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
