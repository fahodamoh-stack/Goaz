'use strict';

const { db } = require('../database/store');
const { prefix } = require('../utils/settings');
const { resolveRole } = require('../utils/resolve');

const LOG_KEYS = {
  main: 'logs',
  moderation: 'moderationLogs',
  deleted: 'deletedMessages',
  edited: 'editedMessages',
  server: 'serverLogs',
  tickets: 'ticketLogs',
};

function channelId(input) {
  const value = String(input || '');
  const mention = /^<#(\d{15,25})>$/.exec(value);
  if (mention) return mention[1];
  return /^\d{15,25}$/.test(value) ? value : null;
}

module.exports = [
  {
    name: 'setprefix',
    description: 'Change the bot prefix (admin role only)',
    usage: 'setprefix [prefix]',
    setup: true,
    run: async (ctx) => {
      const value = ctx.args[0];
      if (!value) return ctx.reply(`Current prefix: \`${prefix()}\``);
      if (value.length > 5) return ctx.reply('Invalid command usage!');
      db.setPath('settings.prefix', value);
      await ctx.logAdmin('Set Prefix', { reason: `Prefix changed to \`${value}\`` });
      return null;
    },
  },
  {
    name: 'autorole',
    description: 'Set the role given to new members, or "off"',
    usage: 'autorole [@role|ID|name|off]',
    setup: true,
    run: async (ctx) => {
      if (!ctx.args.length) {
        return ctx.reply(`Current autorole: ${db.getPath('settings.autoroleId') ? `<@&${db.getPath('settings.autoroleId')}>` : 'off'}`);
      }
      if (['off', 'اطفاء', 'none'].includes(ctx.args[0].toLowerCase())) {
        db.setPath('settings.autoroleId', null);
        await ctx.logAdmin('Autorole Updated', { reason: 'Autorole disabled' });
        return null;
      }
      const role = resolveRole(ctx.guild, ctx.args.join(' '));
      if (!role) return ctx.reply('Invalid command usage!');
      db.setPath('settings.autoroleId', role.id);
      await ctx.logAdmin('Autorole Updated', { reason: `Autorole set to ${role.name}` });
      return null;
    },
  },
  {
    name: 'welcome',
    description: 'Configure welcome channels and on/off',
    usage: 'welcome [first|gif|on|off] [#channel]',
    setup: true,
    run: async (ctx) => {
      const [mode, input] = ctx.args;
      if (!mode) {
        const first = db.getPath('settings.welcomeChannels.first') || ctx.client.config.channels.firstWelcome;
        const gif = db.getPath('settings.welcomeChannels.gif') || ctx.client.config.channels.gifWelcome;
        return ctx.reply(`Welcomes: **${db.getPath('settings.welcomeEnabled') === false ? 'off' : 'on'}**\nFirst: <#${first}>\nGIF: <#${gif}>`);
      }
      if (['on', 'off'].includes(mode.toLowerCase())) {
        db.setPath('settings.welcomeEnabled', mode.toLowerCase() === 'on');
        await ctx.logAdmin('Welcome Updated', { reason: `Welcomes ${mode.toLowerCase()}` });
        return null;
      }
      const id = channelId(input || mode);
      if (!id) return ctx.reply('Invalid command usage!');
      if (mode === 'first' || mode === 'gif') {
        db.setPath(`settings.welcomeChannels.${mode}`, id);
      } else {
        db.setPath('settings.welcomeChannels.first', id);
        db.setPath('settings.welcomeChannels.gif', id);
      }
      await ctx.logAdmin('Welcome Updated', { reason: `Welcome channel set to <#${id}>` });
      return null;
    },
  },
  {
    name: 'logs',
    description: 'Configure log channels',
    usage: 'logs [main|moderation|deleted|edited|server|tickets] [#channel]',
    setup: true,
    run: async (ctx) => {
      const [mode, input] = ctx.args;
      if (!mode || mode === 'show') {
        const lines = Object.entries(LOG_KEYS).map(
          ([label, key]) => `${label}: <#${db.getPath(`settings.logChannels.${key}`) || ctx.client.config.channels[key]}>`,
        );
        return ctx.reply(lines.join('\n'));
      }
      const key = LOG_KEYS[mode.toLowerCase()];
      const id = channelId(input || mode);
      if (!key || !id) return ctx.reply('Invalid command usage!');
      db.setPath(`settings.logChannels.${key}`, id);
      await ctx.logAdmin('Log Channel Updated', { reason: `${mode.toLowerCase()} log channel set to <#${id}>` });
      return null;
    },
  },
];
