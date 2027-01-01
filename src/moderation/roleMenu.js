'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } = require('discord.js');
const {
  botMember,
  isOwner,
  isRoleManager,
  canManageRole,
  topPosition,
  isPrivilegedRole,
} = require('../utils/permissions');
const { logRoleChange } = require('./moderation');
const { scheduleDelete, timings } = require('../utils/reply');
const { describeError, isIgnorableDiscordError, warn } = require('../utils/errors');

const PAGE_SIZE = 25;
const NOT_OWNER_TEXT = 'This menu is only for the member who opened it.';

function giveable(role, guild, bot) {
  return role.id !== guild.id && !role.managed && role.position < topPosition(bot);
}

// Requester-aware visibility check. When no requester is supplied (older
// callers), privileged roles are still hidden by permission bit.
function roleAllowed(requester, app, guild, role) {
  const g = guild || requester?.guild || null;
  if (!requester) return !isPrivilegedRole(role, app);
  if (app) return canManageRole(app, requester, role, g).ok;
  if (!role || role.managed || !g || role.id === g.id) return false;
  if (Number(role.position || 0) >= topPosition(botMember(g))) return false;
  if (isOwner(requester, app)) return true;
  if (isPrivilegedRole(role, null)) return false;
  return topPosition(requester) > Number(role.position || 0);
}

function assignableRoles(guild, bot, requester = null, app = null) {
  return [...guild.roles.cache.values()]
    .filter((r) => giveable(r, guild, bot) && roleAllowed(requester, app, guild, r))
    .sort((a, b) => b.position - a.position);
}

function removableRoles(member, bot, requester = null, app = null) {
  return [...member.roles.cache.values()]
    .filter((r) => giveable(r, member.guild, bot) && roleAllowed(requester, app, member.guild, r))
    .sort((a, b) => b.position - a.position);
}

function rolesFor(kind, guild, member, bot, requester = null, app = null) {
  if (kind === 'roleremove') return removableRoles(member, bot, requester, app);
  if (kind === 'rolepick') return assignableRoles(guild, bot, requester, app);
  return [];
}

function pageCount(total) {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}

function buildMenu({ kind, targetId, requesterId, roles, page, guild = null, requester = null, app = null }) {
  // Defense in depth: even if a caller hands over an unfiltered list, only
  // roles the requester may currently manage (and that still exist in the
  // authoritative guild cache) can appear as options.
  let list = Array.isArray(roles) ? roles.filter((r) => r && r.id) : [];
  if (guild && requester) {
    list = list.filter((r) => guild.roles?.cache?.has?.(r.id) && roleAllowed(requester, app, guild, r));
  } else {
    list = list.filter((r) => roleAllowed(requester, app, guild, r));
  }
  const pages = pageCount(list.length);
  const p = ((page % pages) + pages) % pages;
  const slice = list.slice(p * PAGE_SIZE, p * PAGE_SIZE + PAGE_SIZE);
  let description = `Pick a role\n<@${targetId}>`;
  if (pages > 1) description += `\nPage ${p + 1} of ${pages}`;
  const embed = new EmbedBuilder().setColor(0x2b2d31).setDescription(description);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`roleselect:${kind}:${targetId}:${requesterId}:${p}`)
    .setPlaceholder('Pick a role')
    .addOptions(slice.map((r) => ({ label: String(r.name).slice(0, 100), value: r.id })));
  const buttons = new ActionRowBuilder();
  if (pages > 1) {
    buttons.addComponents(
      new ButtonBuilder()
        .setCustomId(`rolepage:prev:${kind}:${targetId}:${requesterId}:${p}`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`roleindicator:${kind}:${targetId}:${requesterId}`)
        .setLabel(`${p + 1}/${pages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`rolepage:next:${kind}:${targetId}:${requesterId}:${p}`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary),
    );
  }
  buttons.addComponents(
    new ButtonBuilder()
      .setCustomId(`roleclose:${kind}:${targetId}:${requesterId}`)
      .setLabel('Close')
      .setStyle(ButtonStyle.Danger),
  );
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu), buttons],
    allowedMentions: { parse: [] },
    pages,
    page: p,
  };
}

// Add/remove one role on a member, with explicit hierarchy reasons.
// mode: 'toggle' | 'remove'. Authorization is enforced here so every caller
// (text command, select menu, future callers) gets the same protection:
//  - the bot must be able to manage roles above the role and above the target,
//  - non-owners may only touch roles strictly below their own highest role,
//  - privileged/staff roles (Administrator, ManageRoles, configured staff
//    roles, ...) are never granted or removed by non-owners,
//  - non-owners may only act on members below their own rank (self allowed).
async function toggleRole(app, { guild, moderator, target, role, mode = 'toggle' }) {
  const bot = botMember(guild);
  if (!role) return { ok: false, reason: 'Role not found.' };
  if (!target) return { ok: false, reason: 'Member not found.' };
  if (mode !== 'toggle' && mode !== 'remove') return { ok: false, reason: 'Unknown role action.' };

  const allowed = canManageRole(app, moderator, role, guild);
  if (!allowed.ok) return allowed;

  const isSelf = moderator.id === target.id;
  const owner = isOwner(moderator, app);
  if (!isSelf && target.guild && target.guild.ownerId === target.id) {
    return { ok: false, reason: "You cannot change the server owner's roles." };
  }
  // Hierarchy: nobody may act on a member at or above their own rank.
  if (!isSelf && !owner && topPosition(moderator) <= topPosition(target)) {
    return {
      ok: false,
      reason: `You cannot change the roles of ${target.displayName || target.id}: their roles are equal to or higher than yours.`,
    };
  }
  if (bot && topPosition(bot) <= topPosition(target)) {
    return {
      ok: false,
      reason: `I can't change ${target.displayName || target.id}'s roles: my highest role is not above them.`,
    };
  }
  const has = target.roles.cache.has(role.id);
  if (mode === 'remove' && !has)
    return { ok: false, reason: `${target.displayName || target.id} does not have ${role.name}.` };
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
  const roles = rolesFor(kind, guild, target, bot, message.member, app);
  if (!roles.length)
    return { ok: false, reason: kind === 'roleremove' ? 'No removable roles on that member.' : 'No assignable roles.' };
  const payload = buildMenu({
    kind,
    targetId: target.id,
    requesterId: message.author.id,
    roles,
    page: 0,
    guild,
    requester: message.member,
    app,
  });
  const { pages, page, ...send } = payload;
  const sent = await message.channel.send(send);
  if (sent) scheduleDelete(sent, timings.menuExpire);
  return { ok: true, sent, pages };
}

async function handleInteraction(app, interaction) {
  const parts = String(interaction.customId || '').split(':');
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
  if (kind !== 'rolepick' && kind !== 'roleremove') return false;
  page = Number(page) || 0;

  if (interaction.user.id !== requesterId) {
    await interaction.reply({ content: NOT_OWNER_TEXT, flags: 64 });
    return true;
  }
  const guild = interaction.guild;
  if (!guild) return false;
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
    // Re-check the requester's current permissions on every click: a menu
    // opened earlier must stop working the moment the manager role is removed.
    let requester = interaction.member || null;
    if (!requester || requester.id !== requesterId || requester.guild?.id !== guild.id || !requester.roles?.cache) {
      requester = await guild.members.fetch(requesterId).catch(() => null);
    }
    if (!requester || !isRoleManager(requester, app)) {
      await interaction.reply({ content: "You don't have permission!", flags: 64 });
      return true;
    }
    const target = await guild.members.fetch(targetId).catch(() => null);
    if (!target) {
      await interaction.update({ content: 'Member not found.', embeds: [], components: [] });
      closeAfter();
      return true;
    }
    if (head === 'rolepage') {
      const roles = rolesFor(kind, guild, target, bot, requester, app);
      if (!roles.length) {
        await interaction.update({
          content: kind === 'roleremove' ? 'No removable roles on that member.' : 'No assignable roles.',
          embeds: [],
          components: [],
        });
        closeAfter();
        return true;
      }
      const pages = pageCount(roles.length);
      const next = dir === 'next' ? (page + 1) % pages : (page - 1 + pages) % pages;
      const {
        pages: _p,
        page: _pg,
        ...payload
      } = buildMenu({ kind, targetId, requesterId, roles, page: next, guild, requester, app });
      await interaction.update(payload);
      return true;
    }
    // roleselect: resolve the role from authoritative guild state.
    const role = guild.roles.cache.get(String(interaction.values?.[0] || '')) || null;
    const result = await toggleRole(app, {
      guild,
      moderator: requester,
      target,
      role,
      mode: kind === 'roleremove' ? 'remove' : 'toggle',
    });
    const text = result.ok
      ? `${result.action === 'add' ? 'Added' : 'Removed'} <@&${role.id}> ${result.action === 'add' ? 'to' : 'from'} <@${targetId}>`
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
