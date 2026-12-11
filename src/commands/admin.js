'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, adminReply, success, resultEmbed } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { isTicketStaff } = require('../utils/permissions');
const { sendWelcome } = require('../welcome/welcome');
const { LOG_KEYS } = require('../utils/settings');
const { fail } = require('./helpers');
const { resolveRole } = require('./roleCommands');
const { buildRulesPayload } = require('../systems/rules');
const { parseEmojiInput, resolveEmoji, isRawId } = require('../utils/emoji');

const cat = 'Admin';
const channelFromToken = (guild, token) => {
  const m = token && (token.match(/^<#(\d+)>$/) || token.match(/^(\d{15,20})$/));
  return m ? guild.channels.cache.get(m[1]) || null : null;
};

const reopen = {
  name: 'reopen',
  category: 'Tickets',
  description: 'Reopen a closed ticket (run inside the ticket channel).',
  usage: 'reopen',
  cooldown: 'setup',
  async run({ app, message }) {
    if (!isTicketStaff(message.member, app)) return quick(message, "You don't have permission!");
    const r = await app.tickets.reopen(message.channel, message.author.id);
    if (!r.ok) return quick(message, r.reason);
    await message.channel.send({ content: `Ticket reopened by <@${message.author.id}>.`, allowedMentions: { users: [message.author.id] } });
    await success(app, message);
  },
};

const tct = {
  name: 'tct',
  category: 'Tickets',
  description: 'Send the ticket panel in this channel.',
  usage: 'tct',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    try {
      await app.tickets.sendPanel(message.channel);
    } catch (err) {
      return fail(message, err, 'Ticket panel');
    }
    await success(app, message);
  },
};

const clr = {
  name: 'clr',
  aliases: ['color'],
  category: 'Tickets',
  description: 'Send the color roles panel in this channel.',
  usage: 'clr',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    try {
      await app.reactionRoles.sendPanel(message.channel);
    } catch (err) {
      return fail(message, err, 'Color panel');
    }
    await success(app, message);
  },
};

// .games — publish the games roles panel here, or edit its entries
// (add / remove / change the emoji). Every change re-renders the live panel.
const games = {
  name: 'games',
  aliases: ['العاب', 'ألعاب', 'لعب'],
  category: 'Admin',
  description: 'Publish or edit the games roles panel.',
  usage: 'games [add <role> <emoji> | remove <role> | emoji <role> <emoji> | list]',
  access: 'admin',
  cooldown: 'setup',
  async run(ctx) {
    const { app, message, args } = ctx;
    const panel = app.gamesPanel;
    const action = String(args[0] || '').toLowerCase();
    const reply = (text) => adminReply(message, { embeds: [resultEmbed(message, text, 'games')] });

    if (!action) {
      try {
        await panel.sendPanel(message.channel);
      } catch (err) {
        return fail(message, err, 'Games panel');
      }
      await success(app, message);
      return;
    }

    if (action === 'list') {
      const entries = panel.entries;
      return reply(entries.length
        ? entries.map((e, n) => `${n + 1}. <@&${e.roleId}> — \`${e.emojiId}\``).join('\n')
        : 'The games panel is empty. Add an entry with `games add <role> <emoji>`.');
    }

    const rest = args.slice(1);
    if (action === 'remove') {
      const role = resolveRole(message.guild, rest);
      if (!role) return quick(message, 'I could not find that role.');
      if (!panel.remove(role.id)) return quick(message, `<@&${role.id}> is not in the games panel.`);
      await panel.syncPanel();
      return reply(`Removed <@&${role.id}> from the games panel.`);
    }

    if (action === 'add' || action === 'emoji') {
      if (rest.length < 2) return quick(message, `Usage: \`games ${action} <role> <emoji>\``);
      const role = resolveRole(message.guild, rest.slice(0, -1));
      if (!role) return quick(message, 'I could not find that role.');
      const parsed = parseEmojiInput(rest[rest.length - 1]);
      if (!parsed) return quick(message, 'That is not a valid emoji.');
      const emojiId = parsed.type === 'unicode' ? parsed.value : parsed.id || parsed.value;
      if (parsed.type !== 'unicode') {
        const resolved = await resolveEmoji(app.client, emojiId, message.guild);
        if (isRawId(resolved)) return quick(message, 'I do not know that emoji — upload it as an application emoji first.');
      }
      if (action === 'add') {
        if (!panel.add(role.id, emojiId)) return quick(message, `<@&${role.id}> is already in the games panel.`);
        await panel.syncPanel();
        return reply(`Added <@&${role.id}> to the games panel.`);
      }
      if (!panel.setEmoji(role.id, emojiId)) return quick(message, `<@&${role.id}> is not in the games panel.`);
      await panel.syncPanel();
      return reply(`Emoji for <@&${role.id}> updated.`);
    }

    return quick(message, 'Unknown action. Try `games`, `games list`, `games add <role> <emoji>`, `games remove <role>` or `games emoji <role <emoji>`.');
  },
};

// Text counterpart of /level add (same permission as coins management).
const lvl = {
  name: 'lvl',
  aliases: ['lv2'],
  category: 'Levels',
  description: 'Raise a member level by 1-100 levels.',
  usage: 'lvl <member> <amount 1-100>',
  access: 'levelManager',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const t = await resolveTarget(app, message, args);
    if (!t || !t.member) return quick(message, 'Mention a member (or reply) and give an amount from 1 to 100.');
    const amount = Number(args[t.consumed]);
    if (!Number.isInteger(amount) || amount < 1 || amount > 100) return quick(message, 'The amount must be between 1 and 100.');
    const r = await app.levels.addLevels(message.guild, t.member, amount);
    await adminReply(message, { embeds: [resultEmbed(message, `<@${t.id}> is now level **${r.level}**.`, 'lvl')] });
    await success(app, message);
  },
};

const wlc = {
  name: 'wlc',
  category: 'Welcome',
  description: 'Send a test welcome card to the welcome channel.',
  usage: 'wlc',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    const r = await sendWelcome(app, message.member, { force: true });
    if (!r.card) return quick(message, 'Could not send the welcome (check the welcome channel).');
    await success(app, message);
  },
};

const joinvc = {
  name: 'joinvc',
  aliases: ['join'],
  category: 'Voice',
  description: 'Make the bot join a voice channel and stay (your channel by default).',
  usage: 'joinvc [#voice]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const ch = channelFromToken(message.guild, args[0]);
    const id = ch?.id || message.member.voice?.channelId || app.config.channels.voice247;
    const ok = await app.voice.join(id, { persist: true });
    if (!ok) return quick(message, 'I could not join that voice channel.');
    await success(app, message);
  },
};

const leavevc = {
  name: 'leavevc',
  category: 'Voice',
  description: 'Leave the voice channel and stop staying 24/7.',
  usage: 'leavevc',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    await app.voice.leave();
    await success(app, message);
  },
};

const setprefix = {
  name: 'setprefix',
  category: cat,
  description: 'Change the command prefix (saved in the database).',
  usage: 'setprefix <prefix>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const p = args[0];
    if (!p || p.length > 5 || /[\s<@>`]/.test(p)) return quick(message, 'Give a prefix of 1-5 characters (no spaces, mentions or backticks).');
    app.store.setPath('settings.prefix', p);
    await adminReply(message, { embeds: [resultEmbed(message, `Prefix is now \`${p}\``, 'setprefix')] });
    await success(app, message);
  },
};

const autorole = {
  name: 'autorole',
  category: cat,
  description: 'Set the role given to new members (off to disable).',
  usage: 'autorole <@role|id|off>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    if (!args.length) {
      const cur = app.settings.autoroleId;
      return adminReply(message, { embeds: [resultEmbed(message, cur ? `Autorole: <@&${cur}>` : 'Autorole is not set.', 'autorole')] });
    }
    if (args[0].toLowerCase() === 'off') {
      app.store.setPath('settings.autoroleId', null);
      await adminReply(message, { embeds: [resultEmbed(message, 'Autorole turned **off**.', 'autorole')] });
    } else {
      const role = resolveRole(message.guild, args);
      if (!role || role.id === message.guild.id) return quick(message, 'Role not found.');
      app.store.setPath('settings.autoroleId', role.id);
      await adminReply(message, { embeds: [resultEmbed(message, `New members now get <@&${role.id}>.`, 'autorole')] });
    }
    await success(app, message);
  },
};

const welcome = {
  name: 'welcome',
  category: cat,
  description: 'Welcome settings: on | off | first <#channel> | gif <#channel>.',
  usage: 'welcome <on|off|first #channel|gif #channel>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = (args[0] || '').toLowerCase();
    if (!sub) {
      const e = new EmbedBuilder().setColor(0x2b2d31).setTitle('Welcome settings').setDescription(
        `Enabled: **${app.settings.welcomeEnabled}**\nFirst: <#${app.settings.welcomeChannel('firstWelcome')}>\nGIF: <#${app.settings.welcomeChannel('gifWelcome')}>`,
      );
      return adminReply(message, { embeds: [e] });
    }
    if (sub === 'on' || sub === 'off') app.store.setPath('settings.welcomeEnabled', sub === 'on');
    else if (sub === 'first' || sub === 'gif') {
      const ch = channelFromToken(message.guild, args[1]);
      if (!ch) return quick(message, 'Mention a channel.');
      app.store.setPath(`settings.welcomeChannels.${sub === 'first' ? 'firstWelcome' : 'gifWelcome'}`, ch.id);
    } else return quick(message, 'Usage: welcome <on|off|first #channel|gif #channel>');
    await success(app, message);
  },
};

const rules = {
  name: 'rules',
  aliases: ['قوانين'],
  category: cat,
  description: 'Send the server rules embeds in this channel (replaces the previous rules message).',
  usage: 'rules',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    try {
      const oldId = app.store.getPath('messages.rules');
      const oldChannelId = app.store.getPath('messages.rulesChannel');
      if (oldId && oldChannelId) {
        try {
          const ch = app.client.channels.cache.get(oldChannelId) || (await app.client.channels.fetch(oldChannelId));
          const old = await ch.messages.fetch(oldId);
          await old.delete();
        } catch (_) { /* previous rules message already gone */ }
      }
      const sent = await message.channel.send(buildRulesPayload(app, message.guild));
      app.store.setPath('messages.rules', sent.id);
      app.store.setPath('messages.rulesChannel', message.channel.id);
    } catch (err) {
      return fail(message, err, 'Rules');
    }
    await success(app, message);
  },
};

const logs = {
  name: 'logs',
  category: cat,
  description: `Set log channels. Keys: ${LOG_KEYS.join(', ')}. Use "reset" to go back to the default.`,
  usage: 'logs <key> <#channel|reset>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    if (!args.length) {
      const e = new EmbedBuilder().setColor(0x2b2d31).setTitle('Log channels').setDescription(LOG_KEYS.map((k) => `**${k}**: <#${app.settings.logChannel(k)}>`).join('\n'));
      return adminReply(message, { embeds: [e] });
    }
    const key = LOG_KEYS.find((k) => k.toLowerCase() === args[0].toLowerCase());
    if (!key) return quick(message, `Unknown key. Use: ${LOG_KEYS.join(', ')}`);
    if ((args[1] || '').toLowerCase() === 'reset') app.store.deletePath(`settings.logChannels.${key}`);
    else {
      const ch = channelFromToken(message.guild, args[1]);
      if (!ch) return quick(message, 'Mention a channel.');
      app.store.setPath(`settings.logChannels.${key}`, ch.id);
    }
    await success(app, message);
  },
};

module.exports = [reopen, tct, clr, games, lvl, wlc, joinvc, leavevc, setprefix, autorole, welcome, logs, rules];
