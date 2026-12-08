'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { resolveTarget, resolveRole } = require('../utils/resolve');

module.exports = [
  {
    name: 'role',
    aliases: ['rol', 'r'],
    description: 'Add or remove a role from a member',
    usage: 'role @member @role',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageRoles],
    run: async (ctx) => {
      const found = await resolveTarget(ctx.message, ctx.args);
      if (!found.member) return ctx.reply('Member not found!');
      const roleInput = found.remaining.join(' ').trim();
      if (!roleInput) return ctx.reply('Invalid command usage!');
      const role = resolveRole(ctx.guild, roleInput);
      if (!role) return ctx.reply('Invalid command usage!');
      const me = ctx.guild.members.me;
      if (role.position >= me.roles.highest.position || role.managed) return ctx.reply("You don't have permission!");
      const adding = !found.member.roles.cache.has(role.id);
      if (adding) await found.member.roles.add(role.id);
      else await found.member.roles.remove(role.id);
      await ctx.logAdmin(adding ? 'Role Add' : 'Role Remove', {
        target: found.member,
        reason: adding ? 'Role added by administrator' : 'Role removed by administrator',
        extra: [{ name: 'Role', value: `<@&${role.id}> (\`${role.id}\`)` }],
        dedupe: [`${adding ? 'roleadd' : 'roleremove'}:${found.member.id}:${role.id}`],
      });
      return null;
    },
  },
  {
    name: 'nick',
    aliases: ['nickname'],
    description: 'Change a member nickname (empty resets it)',
    usage: 'nick @member [name]',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageNicknames],
    run: async (ctx) => {
      const found = await resolveTarget(ctx.message, ctx.args);
      if (!found.member) return ctx.reply('Member not found!');
      if (!found.remaining.length) return ctx.reply('Invalid command usage!');
      const name = found.remaining.join(' ').trim().slice(0, 32);
      const previous = found.member.nickname || found.member.user.username;
      await found.member.setNickname(name || null);
      await ctx.logAdmin('Nickname Changed', {
        target: found.member,
        reason: 'Nickname changed by administrator',
        extra: [{ name: 'Before', value: previous }, { name: 'After', value: name || '*None*' }],
        dedupe: [`nickname:${found.member.id}`],
      });
      return null;
    },
  },
];
