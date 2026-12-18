'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } = require('discord.js');
const { botMember, isOwner, topPosition } = require('../utils/permissions');
const { logRoleChange } = require('./moderation');
const { scheduleDelete, timings } = require('../utils/reply');
const { describeError, isIgnorableDiscordError, warn } = require('../utils/errors');

const PAGE_SIZE = 25;
const NOT_OWNER_TEXT = 'القائمة دي للي طلبها بس.';

function giveable(role, guild, bot) {
  return role.id !== guild.id && !role.managed && role.position < topPosition(bot);
}

function assignableRoles(guild, bot) {
  return [...guild.roles.cache.values()].filter((r) => giveable(r, guild, bot)).sort((a, b) => b.position - a.position);
}

function removableRoles(member, bot) {
  return [...member.roles.cache.values()].filter((r) => giveable(r, member.guild, bot)).sort((a, b) => b.position - a.position);
}

function rolesFor(kind, guild, member, bot) {
  return kind === 'roleremove' ? removableRoles(member, bot) : assignableRoles(guild, bot);
}

function pageCount(total) {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}

function buildMenu({ kind, targetId, requesterId, roles, page }) {
  const pages = pageCount(roles.length);
  const p = ((page % pages) + pages) % pages;
  const slice = roles.slice(p * PAGE_SIZE, p * PAGE_SIZE + PAGE_SIZE);
  let description = `اختار رول\n<@${targetId}>`;
  if (pages > 1) description += `\nصفحة ${p + 1} من ${pages}`;
  const embed = new EmbedBuilder().setColor(0x2b2d31).setDescription(description);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`roleselect:${kind}:${targetId}:${requesterId}:${p}`)
    .setPlaceholder('اختار رول')
    .addOptions(slice.map((r) => ({ label: String(r.name).slice(0, 100), value: r.id })));
  const buttons = new ActionRowBuilder();
  if (pages > 1) {
    buttons.addComponents(
      new ButtonBuilder().setCustomId(`rolepage:prev:${kind}:${targetId}:${requesterId}:${p}`).setLabel('السابق').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`roleindicator:${kind}:${targetId}:${requesterId}`).setLabel(`${p + 1}/${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId(`rolepage:next:${kind}:${targetId}:${requesterId}:${p}`).setLabel('التالي').setStyle(ButtonStyle.Secondary),
    );
  }
  buttons.addComponents(new ButtonBuilder().setCustomId(`roleclose:${kind}:${targetId}:${requesterId}`).setLabel('إغلاق').setStyle(ButtonStyle.Danger));
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), buttons], allowedMentions: { parse: [] }, pages, page: p };
}

// Add/remove one role on a member, with explicit hierarchy reasons. mode: 'toggle' | 'remove'
async function toggleRole(app, { guild, moderator, target, role, mode = 'toggle' }) {
  const bot = botMember(guild);
  if (!role) return { ok: false, reason: 'Role not found.' };
  if (role.id === guild.id) return { ok: false, reason: 'You cannot assign @everyone.' };
  if (role.managed) return { ok: false, reason: `${role.name} is managed by an integration and cannot be assigned manually.` };
  if (!bot || !bot.permissions.has('ManageRoles')) return { ok: false, reason: "I don't have the Manage Roles permission." };
  if (role.position >= topPosition(bot)) return { ok: false, reason: `${role.name} is higher than or equal to my highest role.` };
  // Hierarchy: nobody may act on a member at or above their own rank. Members
  // picking roles for themselves (self-service panels) are still allowed.
  if (moderator && moderator.id !== target.id && !isOwner(moderator) && topPosition(moderator) <= topPosition(target)) {
    return { ok: false, reason: `You cannot change the roles of ${target.displayName || target.id}: their roles are equal to or higher than yours.` };
  }
  if (bot && topPosition(bot) <= topPosition(target)) {
    return { ok: false, reason: `I can't change ${target.displayName || target.id}'s roles: my highest role is not above them.` };
  }
  const has = target.roles.cache.has(role.id);
  if (mode === 'remove' && !has) return { ok: false, reason: `${target.displayName || target.id} does not have ${role.name}.` };
  const action = mode === 'remove' || has ? 'remove' : 'add';
  try {
    if (action === 'add') await target.roles.add(role.id, `By ${moderator.id}`);
    else await target.roles.remove(role.id, `By ${moderator.id}`);
  } catch (err) {
    warn('roles', `role ${action} failed for ${role.id}`, err);
    return { ok: false, reason: `Discord refused the change: ${describeError(err)}` };
  }
  await logRoleChange(app, { guild, moderator, target, role, action });
  return { ok: true, action, role };
}

// Text command entry: sends the single select menu for `target`.
async function sendMenu(app, message, kind, target) {
  const guild = message.guild;
  const bot = botMember(guild);
  const roles = rolesFor(kind, guild, target, bot);
  if (!roles.length) return { ok: false, reason: kind === 'roleremove' ? 'No removable roles on that member.' : 'No assignable roles.' };
  const payload = buildMenu({ kind, targetId: target.id, requesterId: message.author.id, roles, page: 0 });
  const { pages, page, ...send } = payload;
  const sent = await message.channel.send(send);
  if (sent) scheduleDelete(sent, timings.menuExpire);
  return { ok: true, sent, pages };
}

async function handleInteraction(app, interaction) {
  const parts = interaction.customId.split(':');
  const head = parts[0];
  let kind;
  let targetId;
  let requesterId;
  let page = 0;
  let dir = null;
  if (head === 'roleselect') [, kind, targetId, requesterId, page] = parts;
  else if (head === 'rolepage') [, dir, kind, targetId, requesterId, page] = parts;
  else if (head === 'roleclose') [, kind, targetId, requesterId] = parts;
  else return false;
  page = Number(page) || 0;

  if (interaction.user.id !== requesterId) {
    await interaction.reply({ content: NOT_OWNER_TEXT, flags: 64 });
    return true;
  }
  const guild = interaction.guild;
  const bot = botMember(guild);
  const closeAfter = () => {
    if (interaction.message) scheduleDelete(interaction.message, timings.menuClose);
  };

  try {
    if (head === 'roleclose') {
      await interaction.update({ components: [] });
      closeAfter();
      return true;
    }
    const target = await guild.members.fetch(targetId).catch(() => null);
    if (!target) {
      await interaction.update({ content: 'Member not found.', embeds: [], components: [] });
      closeAfter();
      return true;
    }
    if (head === 'rolepage') {
      const roles = rolesFor(kind, guild, target, bot);
      const pages = pageCount(roles.length);
      const next = dir === 'next' ? (page + 1) % pages : (page - 1 + pages) % pages;
      const { pages: _p, page: _pg, ...payload } = buildMenu({ kind, targetId, requesterId, roles, page: next });
      await interaction.update(payload);
      return true;
    }
    // roleselect
    const role = guild.roles.cache.get(interaction.values[0]);
    const moderator = interaction.member || (await guild.members.fetch(interaction.user.id));
    const result = await toggleRole(app, { guild, moderator, target, role, mode: kind === 'roleremove' ? 'remove' : 'toggle' });
    const text = result.ok
      ? `${result.action === 'add' ? 'تمت إضافة' : 'تمت إزالة'} <@&${role.id}> ${result.action === 'add' ? 'إلى' : 'من'} <@${targetId}>`
      : result.reason;
    await interaction.update({ content: text, embeds: [], components: [], allowedMentions: { parse: [] } });
    closeAfter();
    return true;
  } catch (err) {
    if (!isIgnorableDiscordError(err)) warn('roles', 'role menu interaction failed', err);
    return true;
  }
}

module.exports = {
  assignableRoles,
  removableRoles,
  buildMenu,
  toggleRole,
  sendMenu,
  handleInteraction,
  PAGE_SIZE,
  NOT_OWNER_TEXT,
};
