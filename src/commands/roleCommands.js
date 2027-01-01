'use strict';

const { quick, adminReply, success, resultEmbed } = require('../utils/reply');
const { needTarget, guardHierarchy, fail, finish } = require('./helpers');
const { toggleRole, sendMenu } = require('../moderation/roleMenu');

const cat = 'Roles';

function resolveRole(guild, tokens) {
  if (!tokens.length) return null;
  const first = tokens[0];
  const m = first.match(/^<@&(\d+)>$/) || first.match(/^(\d{15,20})$/);
  if (m) return guild.roles.cache.get(m[1]) || null;
  const name = tokens.join(' ').toLowerCase();
  const roles = [...guild.roles.cache.values()];
  return (
    roles.find((r) => r.name.toLowerCase() === name) || roles.find((r) => r.name.toLowerCase().includes(name)) || null
  );
}

function roleCommand({ name, aliases, kind, description, usage }) {
  return {
    name,
    aliases,
    category: cat,
    description,
    usage,
    access: 'roleManager',
    cooldown: 'moderation',
    async run(ctx) {
      const { app, message, args } = ctx;
      const t = await needTarget(ctx, { requireMember: true });
      if (!t) return;
      // Nobody may open this menu for a member at or above their own rank
      // (self-service — targeting yourself — stays allowed).
      if (t.id !== message.author.id && !(await guardHierarchy(ctx, t))) return;
      const rest = args.slice(t.consumed);
      if (rest.length) {
        const role = resolveRole(message.guild, rest);
        if (!role) return quick(message, 'Role not found.');
        const result = await toggleRole(app, {
          guild: message.guild,
          moderator: message.member,
          target: t.member,
          role,
          mode: kind === 'roleremove' ? 'remove' : 'toggle',
        });
        if (!result.ok) return quick(message, result.reason);
        await adminReply(message, {
          embeds: [
            resultEmbed(
              message,
              `${result.action === 'add' ? 'Added' : 'Removed'} <@&${role.id}> ${result.action === 'add' ? 'to' : 'from'} <@${t.id}>`,
              name,
            ),
          ],
        });
        return success(app, message);
      }
      const menu = await sendMenu(app, message, kind, t.member);
      if (!menu.ok) return quick(message, menu.reason);
      await success(app, message);
    },
  };
}

const role = roleCommand({
  name: 'رول',
  aliases: ['rol', 'r', 'role'],
  kind: 'rolepick',
  description: 'Toggle a role on a member, or open a single role picker.',
  usage: 'رول <member> [role]',
});

const removeRole = roleCommand({
  name: 'شيل',
  aliases: ['remove-role', 'roleremove'],
  kind: 'roleremove',
  description: 'Remove a role from a member (role picker when no role is given).',
  usage: 'شيل <member> [role]',
});

// .rr — reaction-role panels, same manager access as the other role commands.
// Subcommands: (none) send a panel here, add <role> <emoji>, remove <role>,
// list, delete [messageId], refresh, single (one role at a time).
const rr = {
  name: 'rr',
  aliases: ['reactionroles', 'reaction-role'],
  category: cat,
  description: 'Reaction-role panels: react to get a role, un-react to lose it.',
  usage: 'rr [add <role> <emoji> | remove <role> | list | delete [messageId] | refresh | single]',
  access: 'roleManager',
  cooldown: 'setup',
  async run(ctx) {
    const { app, message, args } = ctx;
    const panels = app.rolePanels;
    if (!panels) return quick(message, 'Reaction-role panels are not available.');
    const action = String(args[0] || '').toLowerCase();
    const reply = (text) => adminReply(message, { embeds: [resultEmbed(message, text, 'roles')] });

    if (!action || action === 'single' || action === 'multi') {
      const res = await panels.create({
        channel: message.channel,
        mode: action === 'single' ? 'single' : 'multi',
      });
      if (!res.ok) return quick(message, res.reason);
      return reply(`The role panel was sent here. Add roles with \`rr add <role> <emoji>\`.`);
    }

    if (action === 'list') {
      const list = panels.panels();
      if (!list.length) return reply('No role panels yet. Make one with `rr`.');
      return reply(
        list
          .map((p, n) => {
            const entries = p.entries.length ? p.entries.map((e) => `${e.emojiId} <@&${e.roleId}>`).join(', ') : 'empty';
            const where = p.missing ? ' — the message was deleted' : '';
            return `**${n + 1}.** ${p.title} • <#${p.channelId}> • \`${p.messageId}\` • ${p.mode}${where}\n${entries}`;
          })
          .join('\n\n'),
      );
    }

    if (action === 'refresh') {
      const res = await panels.refreshAll();
      return reply(`Updated ${res.updated}/${res.total} panels.`);
    }

    if (action === 'delete') {
      const res = await panels.removePanel(args[1]);
      return quick(message, res.ok ? 'The panel and its message were deleted.' : res.reason);
    }

    const rest = args.slice(1);
    if (action === 'add') {
      if (rest.length < 2) return quick(message, 'Usage: `rr add <role> <emoji>`');
      const role = resolveRole(message.guild, rest.slice(0, -1));
      if (!role) return quick(message, 'Role not found.');
      const res = await panels.addEntry(undefined, role.id, rest[rest.length - 1]);
      if (!res.ok) return quick(message, res.reason);
      return reply(`Added ${rest[rest.length - 1]} → <@&${role.id}> and updated the panel.`);
    }

    if (action === 'remove') {
      const role = resolveRole(message.guild, rest);
      if (!role) return quick(message, 'Role not found.');
      const res = await panels.removeEntry(undefined, role.id);
      return quick(message, res.ok ? `Removed <@&${role.id}> from the panel.` : res.reason);
    }

    return quick(
      message,
      'Usage: `rr [add <role> <emoji> | remove <role> | list | delete [messageId] | refresh | single]`',
    );
  },
};

const nick = {
  name: 'nick',
  aliases: ['nickname', 'نك'],
  category: cat,
  description: 'Change a nickname (empty resets it, max 32 characters).',
  usage: 'nick <member> [new nickname]',
  userPerm: 'ManageNicknames',
  botPerms: ['ManageNicknames'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const nickname = args.slice(t.consumed).join(' ').trim();
    if (nickname.length > 32) return quick(message, 'Nicknames are limited to 32 characters.');
    try {
      await t.member.setNickname(nickname || null, `By ${message.author.id}`);
    } catch (err) {
      return fail(message, err, 'Nickname change');
    }
    await finish(ctx, {
      text: nickname ? `Nickname of <@${t.id}> set to **${nickname}**` : `Nickname of <@${t.id}> reset`,
      target: t,
      command: 'nick',
      reason: nickname || 'reset',
    });
  },
};

module.exports = [role, removeRole, nick, rr];
module.exports.resolveRole = resolveRole;
