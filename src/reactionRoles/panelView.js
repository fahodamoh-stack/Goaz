'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { resolveEmoji, resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

// Shared Components V2 view for the role panels (colors + games):
// a gold header, then one row per role — a coloured container (the left accent
// bar), the emoji — role mention line, and a pill button on the right whose
// label is the number of members currently wearing that role. Pressing the pill
// toggles the role. (The owner asked for no hint line under the title.)

// Members currently wearing a role (reads the member cache, real or mocked).
function memberCount(guild, roleId) {
  let n = 0;
  for (const m of guild.members.cache.values()) if (m.roles.cache.has(roleId)) n += 1;
  return n;
}

async function rowContainer(app, guild, entry, prefix) {
  const role = guild.roles.cache.get(entry.roleId);
  const textEmoji = await resolveEmojiText(app.client, entry.emojiId, guild);
  const buttonEmoji = await resolveEmoji(app.client, entry.emojiId, guild);
  const button = new ButtonBuilder()
    .setCustomId(`${prefix}:toggle:${entry.roleId}`)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(String(memberCount(guild, entry.roleId)));
  if (buttonEmoji) button.setEmoji(buttonEmoji);
  const section = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${textEmoji ? `${textEmoji} ` : ''}— <@&${entry.roleId}>`))
    .setButtonAccessory(button);
  const container = new ContainerBuilder().setAccentColor(role?.color || 0x2b2d31);
  container.addSectionComponents(section);
  return container;
}

async function buildPanelPayload(app, guild, { entries, prefix, title }) {
  const header = new ContainerBuilder().setAccentColor(0xf0b232);
  header.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  const rows = [];
  for (const entry of entries) rows.push(await rowContainer(app, guild, entry, prefix));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [header, ...rows],
    // Old colored role mentions restored (owner request): the panel roles
    // are allow-listed so <@&…> renders as the colored mention pills again.
    allowedMentions: { parse: [], roles: entries.map((e) => e.roleId) },
  };
}

// Inline layout: every role on a single line with all the count pills side by
// side right underneath (one Action Row — up to 5 buttons — per group of 5).
async function buildInlinePayload(app, guild, { entries, prefix, title }) {
  const container = new ContainerBuilder().setAccentColor(0xf0b232);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  if (entries.length) {
    const labels = [];
    const buttons = [];
    for (const entry of entries) {
      const textEmoji = await resolveEmojiText(app.client, entry.emojiId, guild);
      labels.push(`${textEmoji ? `${textEmoji} ` : ''}— <@&${entry.roleId}>`);
      const buttonEmoji = await resolveEmoji(app.client, entry.emojiId, guild);
      const button = new ButtonBuilder()
        .setCustomId(`${prefix}:toggle:${entry.roleId}`)
        .setStyle(ButtonStyle.Secondary)
        .setLabel(String(memberCount(guild, entry.roleId)));
      if (buttonEmoji) button.setEmoji(buttonEmoji);
      buttons.push(button);
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(labels.join('   •   ')));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    for (let i = 0; i < buttons.length; i += 5) {
      container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
    }
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    // Colored role mentions like the stacked panel (owner request).
    allowedMentions: { parse: [], roles: entries.map((e) => e.roleId) },
  };
}

// Button press: toggle the role (optionally exclusive — only one at a time),
// re-render the panel so every count pill is fresh, then confirm ephemerally.
async function handleToggle(app, interaction, { entries, prefix, title, exclusive, inline }) {
  const build = inline ? buildInlinePayload : buildPanelPayload;
  const roleId = String(interaction.customId || '').split(':')[2];
  const entry = entries.find((e) => String(e.roleId) === roleId);
  const guild = interaction.guild;
  const denied = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!entry || !guild) return denied('That entry no longer exists.');
  const member = interaction.member || (await guild.members.fetch(interaction.user.id).catch(() => null));
  if (!member) return denied('Member not found.');

  const had = member.roles.cache.has(roleId);
  let ok;
  if (had) {
    ok = await app.reactionRoles.roleOp(member, roleId, 'remove');
  } else {
    ok = await app.reactionRoles.roleOp(member, roleId, 'add');
    if (ok && exclusive) {
      for (const other of entries) {
        if (String(other.roleId) === roleId || !member.roles.cache.has(other.roleId)) continue;
        await app.reactionRoles.roleOp(member, other.roleId, 'remove');
      }
    }
  }

  try {
    const payload = await build(app, guild, { entries, prefix, title });
    delete payload.flags; // the panel message is already V2; updates must not set flags
    await interaction.update(payload);
  } catch (err) {
    warn('panelView', `could not refresh the ${prefix} panel after a toggle`, err);
  }
  const text = !ok
    ? `I couldn't change <@&${roleId}> — my role is probably below it.`
    : had
      ? `Removed <@&${roleId}>.`
      : `Added <@&${roleId}>.`;
  await interaction.followUp({ content: text, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  return true;
}

module.exports = { buildPanelPayload, buildInlinePayload, handleToggle, memberCount };
