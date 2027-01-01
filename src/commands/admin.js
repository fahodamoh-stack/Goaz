'use strict';

const { EmbedBuilder, MessageFlags, SeparatorBuilder } = require('discord.js');
const { quick, adminReply, success, resultEmbed } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { isTicketStaff, canSelfAssignRole, isPrivilegedRole } = require('../utils/permissions');
const { sendWelcome } = require('../welcome/welcome');
const { LOG_KEYS } = require('../utils/settings');
const { fail } = require('./helpers');
const { warn } = require('../utils/errors');
const { resolveRole } = require('./roleCommands');
const { buildRulesPayload } = require('../systems/rules');
const { parseEmojiInput, resolveEmoji, isRawId } = require('../utils/emoji');
const { ensureTestChannels, removeTestChannels, DEFAULT_COUNT, MAX_COUNT } = require('../systems/testChannels');
const { runSetup: runTempVoiceSetup } = require('../systems/tempVoiceSetup');
const { LOG_EVENTS, states: tvLogStates, setEnabled: setTempVoiceLogEvent } = require('../systems/tempVoiceLog');
const { summary: tempVoiceSummary, hours: tempVoiceHours } = require('../systems/tempVoiceStats');
const backup = require('../systems/backup');
const recoveryUi = require('../systems/recoveryUi');

const cat = 'Admin';
const channelFromToken = (guild, token) => {
  const m = token && (token.match(/^<#(\d+)>$/) || token.match(/^(\d{15,20})$/));
  return m ? guild.channels.cache.get(m[1]) || null : null;
};

const reopen = {
  name: 'reopen',
  category: 'Tickets',
  audience: 'staff',
  description: 'Reopen a closed ticket (run inside the ticket channel).',
  usage: 'reopen',
  cooldown: 'setup',
  async run({ app, message }) {
    if (!isTicketStaff(message.member, app)) return quick(message, "You don't have permission!");
    const r = await app.tickets.reopen(message.channel, message.author.id);
    if (!r.ok) return quick(message, r.reason);
    await message.channel.send({
      content: `Ticket reopened by <@${message.author.id}>.`,
      allowedMentions: { users: [message.author.id] },
    });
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

// Sends every role panel into the current channel (color, games, picture),
// optionally the ticket panel too (.panels), and refreshes the TempVoice
// lobby panel in its own room. Each send replaces that panel's previous
// message, so re-running never duplicates panels.
async function sendAllPanels({ app, message }, { includeTickets = false } = {}) {
  // Panels are stacked under each other with a divider message between
  // every pair. Dividers from the previous run are deleted first (stored in
  // the DB), and each panel's own sendPanel replaces its previous message.
  const oldDividers = app.store.getPath('settings.panelDividers', []) || [];
  for (const d of oldDividers) {
    try {
      const ch = app.client.channels.cache.get(d.channelId) || (await app.client.channels.fetch(d.channelId));
      await (await ch.messages.fetch(d.messageId)).delete();
    } catch (_) {
      /* divider already gone */
    }
  }
  const jobs = [];
  if (includeTickets) jobs.push(['Ticket panel', () => app.tickets.sendPanel(message.channel)]);
  jobs.push(
    ['Color panel', () => app.reactionRoles.sendPanel(message.channel)],
    ['Games panel', () => app.gamesPanel.sendPanel(message.channel)],
    ['Picture panel', () => app.picturePanel.sendPanel(message.channel)],
  );
  const failed = [];
  const dividers = [];
  for (let idx = 0; idx < jobs.length; idx += 1) {
    const [label, fn] = jobs[idx];
    try {
      await fn();
    } catch (err) {
      failed.push(label);
      warn('panels', `${label} failed`, err);
    }
    if (idx < jobs.length - 1) {
      try {
        const sent = await message.channel.send({
          flags: MessageFlags.IsComponentsV2,
          components: [new SeparatorBuilder().setDivider(true).setSpacing(2)],
        });
        dividers.push({ channelId: message.channel.id, messageId: sent.id });
      } catch (err) {
        warn('panels', 'divider between panels failed', err);
      }
    }
  }
  app.store.setPath('settings.panelDividers', dividers);
  try {
    await app.tempVoice.ensurePanelChannel();
  } catch (err) {
    failed.push('TempVoice lobby');
    warn('panels', 'TempVoice lobby refresh failed', err);
  }
  if (failed.length) return quick(message, `Sent most panels, but failed: ${failed.join(', ')}.`);
  await success(app, message);
  return quick(message, 'Panels sent/refreshed in this channel.');
}

const clr = {
  name: 'clr',
  aliases: ['color'],
  category: 'Tickets',
  description: 'Send or edit the color roles panel.',
  usage: 'clr [add <role> <emoji> | remove <role> | emoji <role> <emoji> | list]',
  access: 'admin',
  cooldown: 'setup',
  async run(ctx) {
    const { app, message, args } = ctx;
    const panel = app.reactionRoles;
    const action = String(args[0] || '').toLowerCase();
    const reply = (text) => adminReply(message, { embeds: [resultEmbed(message, text, 'color')] });

    if (!action) {
      await sendAllPanels(ctx);
      return;
    }

    if (action === 'list') {
      const entries = panel.entries();
      return reply(
        entries.length
          ? entries.map((e, n) => `${n + 1}. <@&${e.roleId}> -> \`${e.emojiId}\``).join('\n')
          : 'The colour panel is empty. Add a role with `clr add <role> <emoji>`.',
      );
    }

    const rest = args.slice(1);
    if (action === 'remove') {
      const role = resolveRole(message.guild, rest);
      if (!role) return quick(message, 'That role was not found.');
      if (!panel.remove(role.id)) return quick(message, `<@&${role.id}> is not on the colour panel.`);
      const refreshed = await panel.syncPanel();
      if (refreshed === 'none')
        return reply(`Removed <@&${role.id}> from the colour panel. No panel is posted yet; post one with \`.color\`.`);
      return reply(`Removed <@&${role.id}> from the colour panel and updated it.`);
    }

    if (action === 'add' || action === 'emoji') {
      if (rest.length < 2) return quick(message, `Usage: \`clr ${action} <role> <emoji>\``);
      const role = resolveRole(message.guild, rest.slice(0, -1));
      if (!role) return quick(message, 'That role was not found.');
      const parsed = parseEmojiInput(rest[rest.length - 1]);
      if (!parsed) return quick(message, 'That emoji is not valid.');
      const emojiId = parsed.type === 'unicode' ? parsed.value : parsed.id || parsed.value;
      if (parsed.type !== 'unicode') {
        const resolved = await resolveEmoji(app.client, emojiId, message.guild);
        if (isRawId(resolved)) return quick(message, 'Unknown emoji: upload it as an application emoji first.');
      }
      if (action === 'add') {
        if (isPrivilegedRole(role, app))
          return quick(message, 'This role is protected and cannot be used in a self-service panel.');
        if (!panel.add(role.id, emojiId)) return quick(message, `<@&${role.id}> is already on the colour panel.`);
        const refreshed = await panel.syncPanel();
        if (refreshed === 'none')
          return reply(`Added <@&${role.id}> to the colour panel. No panel is posted yet; post one with \`.color\`.`);
        return reply(`Added <@&${role.id}> to the colour panel and updated it.`);
      }
      if (!panel.setEmoji(role.id, emojiId)) return quick(message, `<@&${role.id}> is not on the colour panel.`);
      const refreshed = await panel.syncPanel();
      if (refreshed === 'none')
        return reply(`Updated the emoji for <@&${role.id}>. No panel is posted yet; post one with \`.color\`.`);
      return reply(`Updated the emoji for <@&${role.id}> and the panel.`);
    }

    return quick(message, 'Usage: `clr [add <role> <emoji> | remove <role> | emoji <role> <emoji> | list]`');
  },
};

const panels = {
  name: 'panels',
  aliases: ['allpanels'],
  category: 'Admin',
  description: 'Send all panels (ticket, color, games, picture) in this channel and refresh the TempVoice lobby.',
  usage: 'panels',
  access: 'admin',
  cooldown: 'setup',
  async run(ctx) {
    await sendAllPanels(ctx, { includeTickets: true });
  },
};

const picture = {
  name: 'p',
  aliases: ['picture'],
  category: 'Admin',
  description: 'Send the Picture role panel in this channel.',
  usage: 'p',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    try {
      await app.picturePanel.sendPanel(message.channel);
    } catch (err) {
      return fail(message, err, 'Picture panel');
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
      return reply(
        entries.length
          ? entries.map((e, n) => `${n + 1}. <@&${e.roleId}> — \`${e.emojiId}\``).join('\n')
          : 'The games panel is empty. Add an entry with `games add <role> <emoji>`.',
      );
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
        if (isRawId(resolved))
          return quick(message, 'I do not know that emoji — upload it as an application emoji first.');
      }
      if (action === 'add') {
        if (isPrivilegedRole(role, app))
          return quick(message, 'This role is protected and cannot be used in a self-service panel.');
        if (!panel.add(role.id, emojiId)) return quick(message, `<@&${role.id}> is already in the games panel.`);
        await panel.syncPanel();
        return reply(`Added <@&${role.id}> to the games panel.`);
      }
      if (!panel.setEmoji(role.id, emojiId)) return quick(message, `<@&${role.id}> is not in the games panel.`);
      await panel.syncPanel();
      return reply(`Emoji for <@&${role.id}> updated.`);
    }

    return quick(
      message,
      'Unknown action. Try `games`, `games list`, `games add <role> <emoji>`, `games remove <role>` or `games emoji <role <emoji>`.',
    );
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
    if (!Number.isInteger(amount) || amount < 1 || amount > 100)
      return quick(message, 'The amount must be between 1 and 100.');
    const r = await app.levels.addLevels(message.guild, t.member, amount);
    await adminReply(message, { embeds: [resultEmbed(message, `<@${t.id}> is now level **${r.level}**.`, 'lvl')] });
    await success(app, message);
  },
};

const rst = {
  name: 'rst',
  category: 'Levels',
  description: 'Reset all coins and levels for every member.',
  usage: 'rst',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    // Destructive reset: bare ".rst" only explains the confirmation step.
    // ".rst confirm" performs the reset and takes a data backup first.
    const confirmed = String((args || [])[0] || '').toLowerCase() === 'confirm';
    if (!confirmed) {
      const e = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Confirm reset')
        .setDescription(
          "This wipes every member's coins and level progress, and removes level roles.\nA data backup is saved before the reset.\n\nRun `.rst confirm` (or use `/rst`) to proceed.",
        )
        .setFooter({ text: 'Glory' });
      return adminReply(message, { embeds: [e], allowedMentions: { parse: [] } });
    }
    const r = await app.levels.resetGuild(message.guild);
    const backupNote = r.backup ? ` Backup: ${r.backup}.` : '';
    await adminReply(message, {
      embeds: [
        resultEmbed(
          message,
          `Reset coins and levels for **${r.users}** member(s); removed **${r.rolesRemoved}** level role(s).${backupNote}`,
          'rst',
        ),
      ],
    });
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

const tst = {
  name: 'tst',
  category: 'Voice',
  description: `Create test voice channels tst1..tst${DEFAULT_COUNT} (missing ones only).`,
  usage: `tst [count up to ${MAX_COUNT}]`,
  access: 'admin',
  botPerms: ['ManageChannels'],
  cooldown: 'setup',
  async run({ app, message, args }) {
    let count = DEFAULT_COUNT;
    if (args[0] !== undefined) {
      count = Number(args[0]);
      if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
        return quick(message, `Give a count between 1 and ${MAX_COUNT} (default ${DEFAULT_COUNT}).`);
      }
    }
    let r;
    try {
      r = await ensureTestChannels(app, message.guild, { count });
    } catch (err) {
      return fail(message, err, 'Test channels');
    }
    await adminReply(message, {
      embeds: [
        resultEmbed(
          message,
          `Test voice channels ready: created ${r.created.length}, already existed ${r.existed.length} (tst1..tst${r.count}). Join one and run \`.joinvc\` to try the sound.`,
          'tst',
        ),
      ],
    });
    await success(app, message);
  },
};

const tstdel = {
  name: 'tstdel',
  aliases: ['tstclear'],
  category: 'Voice',
  description: `Delete the test voice channels tst1..tst${DEFAULT_COUNT} (all of them).`,
  usage: 'tstdel',
  access: 'admin',
  botPerms: ['ManageChannels'],
  cooldown: 'setup',
  async run({ app, message }) {
    let r;
    try {
      r = await removeTestChannels(message.guild);
    } catch (err) {
      return fail(message, err, 'Test channels');
    }
    if (!r.deleted.length && !r.failed.length) {
      return quick(message, 'No test voice channels (`tst*`) found — nothing to delete.');
    }
    if (!r.deleted.length) {
      return quick(
        message,
        `Could not delete any of the ${r.failed.length} test channel(s) — check my **Manage Channels** permission.`,
      );
    }
    const note = r.failed.length
      ? ` ${r.failed.length} could not be deleted (check my **Manage Channels** permission).`
      : ' Run `.tst` any time to bring them back.';
    await adminReply(message, {
      embeds: [
        resultEmbed(
          message,
          `Deleted **${r.deleted.length}** test voice channel(s) (${r.deleted.slice(0, 10).join(', ')}${r.deleted.length > 10 ? ', …' : ''}).${note}`,
          'tstdel',
        ),
      ],
    });
    await success(app, message);
  },
};

const tvpanel = {
  name: 'tvpanel',
  category: 'Voice',
  description: 'Post (or refresh) the TempVoice lobby panel in the configured panel channel.',
  usage: 'tvpanel [hide|show]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const mode = String(args[0] || '').toLowerCase();
    if (mode && mode !== 'hide' && mode !== 'show')
      return quick(message, 'Usage: `.tvpanel`, `.tvpanel hide`, or `.tvpanel show`.');
    if (mode) app.store.setPath('settings.tempVoicePanelHidden', mode === 'hide');
    let r;
    try {
      r = await app.tempVoice.ensurePanelChannel();
    } catch (err) {
      return fail(message, err, 'TempVoice panel');
    }
    if (!r) return quick(message, 'Could not post the panel (check the panel channel + my permissions).');
    const visibility = app.tempVoice.panelHidden()
      ? ' The room is currently **hidden** from regular members.'
      : ' The room is currently **visible** to members.';
    await adminReply(message, {
      embeds: [
        resultEmbed(
          message,
          `TempVoice panel ${r.created ? 'posted' : 'refreshed'} in <#${r.channel.id}>.${visibility}`,
          'tvpanel',
        ),
      ],
    });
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
    const p = (args[0] || '').trim();
    // "none" (or no argument) clears the prefix: commands run bare.
    if (!p || /^(none|off|no|0|-)$/i.test(p)) {
      app.store.setPath('settings.prefix', '');
      await adminReply(message, {
        embeds: [resultEmbed(message, 'Prefix cleared - commands need no prefix now', 'setprefix')],
      });
      await success(app, message);
      return;
    }
    if (p.length > 5 || /[\s<@>`]/.test(p))
      return quick(message, 'Give a prefix of 1-5 characters (no spaces, mentions or backticks), or "none".');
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
      return adminReply(message, {
        embeds: [resultEmbed(message, cur ? `Autorole: <@&${cur}>` : 'Autorole is not set.', 'autorole')],
      });
    }
    if (args[0].toLowerCase() === 'off') {
      app.store.setPath('settings.autoroleId', null);
      await adminReply(message, { embeds: [resultEmbed(message, 'Autorole turned **off**.', 'autorole')] });
    } else {
      const role = resolveRole(message.guild, args);
      if (!role || role.id === message.guild.id) return quick(message, 'Role not found.');
      const allowed = canSelfAssignRole(app, message.guild, role);
      if (!allowed.ok) return quick(message, allowed.reason);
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
      const e = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Welcome settings')
        .setDescription(
          `Enabled: **${app.settings.welcomeEnabled}**\nChat: <#${app.settings.welcomeChannel('firstWelcome')}>\nGIF: <#${app.settings.welcomeChannel('gifWelcome')}>`,
        )
        .setFooter({ text: 'Glory' });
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
        } catch (_) {
          /* previous rules message already gone */
        }
      }
      const sent = await message.channel.send(await buildRulesPayload(app));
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
      const e = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Log channels')
        .setDescription(LOG_KEYS.map((k) => `**${k}**: <#${app.settings.logChannel(k)}>`).join('\n'))
        .setFooter({ text: 'Glory' });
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

// One-click TempVoice setup: category, one creation room per room type, the
// lobby panel room and the admin log room. Re-running reuses what exists.
const tvsetup = {
  name: 'tvsetup',
  category: 'Voice',
  description: 'One-click TempVoice setup: category, creation rooms per type, panel and log rooms.',
  usage: 'tvsetup',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    let r;
    try {
      r = await runTempVoiceSetup(app, message.guild, { actorId: message.author.id });
    } catch (err) {
      return fail(message, err, 'TempVoice setup');
    }
    const lines = [
      `**Category:** ${r.category ? `<#${r.category.id}>` : '—'}`,
      `**Create rooms:** ${Object.values(r.creators)
        .map((id) => `<#${id}>`)
        .join(' ')}`,
      `**Panel room:** ${r.panel ? `<#${r.panel.id}>` : '—'}`,
      `**Log room:** ${r.log ? `<#${r.log.id}>` : '—'}`,
      '',
      `Created **${r.created.length}** and reused **${r.reused.length}**.`,
      'If a setup channel is deleted later, the bot posts a warning with a **Restore** button instead of rebuilding everything.',
    ];
    await app.tempVoice.ensurePanelChannel().catch(() => {});
    await adminReply(message, { embeds: [resultEmbed(message, lines.join('\n'), 'tvsetup')] });
    await success(app, message);
  },
};

// Per-event toggles for the TempVoice room log (eleven events).
const tvlog = {
  name: 'tvlog',
  category: 'Voice',
  description: 'List or toggle the TempVoice room log events.',
  usage: 'tvlog [event on|off]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const [rawKey, rawState] = args;
    if (!rawKey) {
      const states = tvLogStates(app);
      const lines = LOG_EVENTS.map((e) => `${states[e.key] ? '**on**' : 'off'} — ${e.key} · ${e.label}`);
      return adminReply(message, {
        embeds: [
          resultEmbed(
            message,
            `**TempVoice log**\n${lines.join('\n')}\n\nSwitch any event with \`.tvlog <event> on|off\`.`,
            'tvlog',
          ),
        ],
      });
    }
    const key = String(rawKey).toLowerCase();
    if (!LOG_EVENTS.some((e) => e.key === key))
      return quick(message, `Unknown event. Use one of: ${LOG_EVENTS.map((e) => e.key).join(', ')}.`);
    const state = String(rawState || '').toLowerCase();
    if (!['on', 'off'].includes(state)) return quick(message, 'Usage: `.tvlog <event> on|off`.');
    const on = setTempVoiceLogEvent(app, key, state === 'on');
    await adminReply(message, {
      embeds: [resultEmbed(message, `The **${key}** log is now **${on ? 'on' : 'off'}**.`, 'tvlog')],
    });
    await success(app, message);
  },
};

// Rooms opened per day, the busiest hour and per-member hours and rooms.
const tvstats = {
  name: 'tvstats',
  category: 'Voice',
  description: 'TempVoice stats: rooms per day, busiest hour, per-member hours and rooms.',
  usage: 'tvstats [days]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const days = Math.max(1, Math.min(Number(args[0]) || 7, 90));
    const data = tempVoiceSummary(app, { days });
    const perDay = data.perDay.map((d) => `${d.date}: **${d.count}**`).join('\n');
    const busiest = data.busiestHour
      ? `${String(data.busiestHour.hour).padStart(2, '0')}:00 (${data.busiestHour.count})`
      : '—';
    const top = data.members
      .slice(0, 8)
      .map((m) => `<@${m.id}> — ${tempVoiceHours(m.ms)}h · ${m.rooms} rooms`)
      .join('\n');
    await adminReply(message, {
      embeds: [
        resultEmbed(
          message,
          [
            `**Total rooms:** ${data.totalRooms} · **Sessions open now:** ${data.liveSessions}`,
            `**Busiest hour:** ${busiest}`,
            '',
            `**Rooms in the last ${days} days:**`,
            perDay,
            '',
            '**Top members by hours:**',
            top || '—',
          ].join('\n'),
          'tvstats',
        ),
      ],
    });
    await success(app, message);
  },
};

const sweep = {
  name: 'sweep',
  aliases: ['cachesweep', 'clearcache'],
  category: 'Admin',
  description: 'Free memory now: clears caches and stale timers, skipping live games, tickets and voice rooms.',
  usage: 'sweep',
  access: 'owner',
  cooldown: 'setup',
  async run({ app, message }) {
    const sweeper = app.cacheSweeper;
    if (!sweeper) return quick(message, 'The cache sweeper is not running on this build.');
    try {
      const report = await sweeper.sweep({ reason: 'manual' });
      const { summaryLine } = require('../systems/cacheSweeper');
      return adminReply(message, { content: `\`${summaryLine(report)}\`` });
    } catch (err) {
      return fail(message, err, 'Cache sweep');
    }
  },
};

// .rc — the text door to the recovery system (/rc is the slash door, /rec the
// short alias). Snapshots run automatically every 30 minutes; this command
// saves one on demand, lists the history, previews a restore and then asks for
// a confirmation button before touching anything.
const RC_SCOPES = {
  all: 'all',
  everything: 'all',
  الكل: 'all',
  roles: 'roles',
  role: 'roles',
  رولات: 'roles',
  channels: 'channels',
  channel: 'channels',
  رومات: 'channels',
  members: 'members',
  member: 'members',
  اعضاء: 'members',
  أعضاء: 'members',
};
const RC_EXACT = new Set(['exact', 'كامل', 'دقيق']);

function rcHelp(app) {
  const p = app.settings.prefix;
  return [
    `**${p}rc** — recovery (snapshots run automatically every ${backup.limits.intervalMinutes} minutes).`,
    `\`${p}rc save\` — snapshot now`,
    `\`${p}rc list\` — the stored snapshots, newest first`,
    `\`${p}rc status\` — when the last snapshot was taken and when the next one runs`,
    `\`${p}rc preview [snapshot] [roles|channels|members] [id]\` — what a restore would change`,
    `\`${p}rc restore [snapshot] [roles|channels|members] [id] [exact]\` — restore after a confirmation`,
    '',
    'Snapshot can be a number (`1` = newest), an age (`2h`, `30m`), `pre` for the state before the last restore, or an id.',
  ].join('\n');
}

const rc = {
  name: 'rc',
  aliases: ['rec'],
  category: cat,
  description: 'Server recovery: snapshot history, preview and restore of roles, channels and members.',
  usage:
    'rc [save | list | status | preview [snapshot] [roles|channels|members] | restore [snapshot] [roles|channels|members] [exact]]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const guild = message.guild;
    const sub = (args[0] || 'status').toLowerCase();
    if (sub === 'save') {
      const snap = backup.takeSnapshot(app, guild, { source: 'manual' });
      const entry = backup.listHistory(app, guild.id)[0];
      const members = Array.isArray(snap.members) ? snap.members.length : 0;
      await adminReply(
        message,
        `Snapshot saved: ${snap.roles.length} role(s), ${snap.channels.length} channel(s), ${members} member record(s)${entry ? ` · \`${entry.id}\`` : ''}.`,
      );
      return success(app, message);
    }
    if (sub === 'list') return adminReply(message, { embeds: [recoveryUi.historyEmbed(app, guild.id)] });
    if (sub === 'status' || sub === 'help')
      return adminReply(message, { embeds: [recoveryUi.statusEmbed(app, guild.id)] });
    if (sub !== 'preview' && sub !== 'restore') return adminReply(message, rcHelp(app));

    let ref = '';
    let scope = 'all';
    let item = null;
    let exact = false;
    for (const token of args.slice(1)) {
      const lower = token.toLowerCase();
      if (RC_EXACT.has(lower)) {
        exact = true;
        continue;
      }
      if (RC_SCOPES[lower]) {
        scope = RC_SCOPES[lower];
        continue;
      }
      if (/^\d{15,20}$/.test(token)) {
        item = token;
        continue;
      }
      if (!ref) ref = token;
    }

    const found = backup.resolveSnapshot(app, guild.id, ref);
    if (!found)
      return adminReply(
        message,
        ref
          ? `No snapshot matches "${ref}". Use \`${app.settings.prefix}rc list\` to see the stored ones.`
          : `No snapshot yet — run \`${app.settings.prefix}rc save\` first.`,
      );
    const plan = backup.previewPlan(app, guild, found.snap, { scope, targetId: item, exact });
    if (item && !plan.targetFound)
      return adminReply(message, `\`${item}\` is not a role, channel or member in that snapshot.`);
    if (sub === 'preview') return adminReply(message, { embeds: [recoveryUi.previewEmbed(plan)] });

    const token = backup.createPending({
      guildId: guild.id,
      entry: found.entry,
      scope: plan.scope,
      exact,
      targetId: item || null,
      actorId: message.author.id,
      via: 'text .rc',
    });
    // No auto-delete: the buttons must stay pressable while the preview is read.
    const sent = await message.channel.send({
      embeds: [recoveryUi.previewEmbed(plan, { title: 'Confirm restore' })],
      components: [recoveryUi.confirmRow('rc-restore', message.author.id, token)],
      allowedMentions: { parse: [] },
    });
    return sent ? success(app, message) : null;
  },
};

module.exports = [
  reopen,
  tct,
  clr,
  panels,
  games,
  picture,
  lvl,
  rst,
  wlc,
  joinvc,
  tst,
  tstdel,
  tvpanel,
  tvsetup,
  tvlog,
  tvstats,
  leavevc,
  setprefix,
  autorole,
  welcome,
  logs,
  rules,
  sweep,
  rc,
];
