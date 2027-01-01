'use strict';

const { SlashCommandBuilder, MessageFlags, ChannelType } = require('discord.js');
const { hasAccess } = require('../commands');
const { warn } = require('../utils/errors');

// Slash front for the security suite.
//
// There is exactly one implementation of every security action: the text
// command objects in src/commands/securityCommands.js. This module only turns a
// chat-input interaction into the same {app, message, args} context those
// handlers already take, so the dot commands and the slash commands cannot
// drift apart. Nothing here decides what a subcommand does.
const EPH = MessageFlags.Ephemeral;

const ON_OFF = [
  { name: 'on', value: 'on' },
  { name: 'off', value: 'off' },
];

/**
 * One entry per slash command. `subs[].args(option)` builds the exact argv the
 * text handler parses, so `/verify mode captcha` becomes `['mode', 'captcha']`.
 */
const SPEC = [
  {
    name: 'verify',
    description: 'Verification: setup, method, exceptions, deadline',
    subs: [
      { name: 'setup', description: 'Create the verified role and room, then post the panel', args: () => ['setup'] },
      { name: 'on', description: 'Turn verification on', args: () => ['on'] },
      { name: 'off', description: 'Turn verification off', args: () => ['off'] },
      {
        name: 'mode',
        description: 'Verification method',
        opts: [
          {
            kind: 'string',
            name: 'mode',
            description: 'Confirm button, captcha or passcode',
            required: true,
            choices: [
              { name: 'Confirm button', value: 'button' },
              { name: 'Captcha (image)', value: 'captcha' },
              { name: 'Passcode', value: 'passcode' },
            ],
          },
        ],
        args: (o) => ['mode', o.mode],
      },
      {
        name: 'passcode',
        description: 'Passcode (sent by direct message)',
        opts: [{ kind: 'string', name: 'code', description: 'Code', required: true }],
        args: (o) => ['passcode', o.code],
      },
      {
        name: 'role',
        description: 'Verified role',
        opts: [{ kind: 'role', name: 'role', description: 'Role', required: true }],
        args: (o) => ['role', o.role],
      },
      {
        name: 'unverified',
        description: 'Waiting role until the member verifies',
        opts: [{ kind: 'role', name: 'role', description: 'Role', required: true }],
        args: (o) => ['unverified', o.role],
      },
      {
        name: 'channel',
        description: 'Verification room',
        opts: [
          {
            kind: 'channel',
            name: 'channel',
            description: 'Room',
            required: true,
            channelTypes: [ChannelType.GuildText],
          },
        ],
        args: (o) => ['channel', o.channel],
      },
      {
        name: 'timeout',
        description: 'Verification deadline',
        opts: [
          { kind: 'integer', name: 'minutes', description: 'Number of minutes', required: true, min: 1, max: 10080 },
          {
            kind: 'string',
            name: 'action',
            description: 'If the deadline passes',
            choices: [
              { name: 'Kick', value: 'kick' },
              { name: 'Leave unverified', value: 'leave' },
            ],
          },
        ],
        args: (o) => ['timeout', o.minutes, o.action],
      },
      {
        name: 'allow',
        description: 'Exempt a member or role from verification',
        opts: [
          { kind: 'user', name: 'user', description: 'Member' },
          { kind: 'role', name: 'role', description: 'Role' },
        ],
        args: (o) => ['allow', o.user || o.role],
      },
      {
        name: 'deny',
        description: 'Remove the exemption',
        opts: [
          { kind: 'user', name: 'user', description: 'Member' },
          { kind: 'role', name: 'role', description: 'Role' },
        ],
        args: (o) => ['deny', o.user || o.role],
      },
      { name: 'panel', description: 'Post the verification panel', args: () => ['panel'] },
      { name: 'status', description: 'Verification status', args: () => ['status'] },
    ],
  },
  {
    name: 'honeypot',
    description: 'Honeypot room: any message from an untrusted member is punished',
    subs: [
      { name: 'on', description: 'Turn the honeypot on', args: () => ['on'] },
      { name: 'off', description: 'Turn the honeypot off', args: () => ['off'] },
      {
        name: 'add',
        description: 'Add a room to the honeypot',
        opts: [{ kind: 'channel', name: 'channel', description: 'Room', required: true }],
        args: (o) => ['add', o.channel],
      },
      {
        name: 'remove',
        description: 'Remove a room from the honeypot',
        opts: [{ kind: 'channel', name: 'channel', description: 'Room', required: true }],
        args: (o) => ['remove', o.channel],
      },
      {
        name: 'action',
        description: 'Punish whoever writes in the honeypot',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'Kick or ban',
            required: true,
            choices: [
              { name: 'Kick', value: 'kick' },
              { name: 'Ban', value: 'ban' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'purge',
        description: 'Delete older messages from the same member in the honeypot',
        opts: [{ kind: 'integer', name: 'count', description: 'Number of messages', required: true, min: 0, max: 100 }],
        args: (o) => ['purge', o.count],
      },
      { name: 'status', description: 'Honeypot status', args: () => ['status'] },
    ],
  },
  {
    name: 'antiraid',
    description: 'Anti-raid: join threshold and punishment',
    subs: [
      { name: 'on', description: 'Turn protection on', args: () => ['on'] },
      { name: 'off', description: 'Turn protection off and reopen what it closed', args: () => ['off'] },
      {
        name: 'threshold',
        description: 'Raid threshold',
        opts: [
          { kind: 'integer', name: 'count', description: 'Number of joiners', required: true, min: 2, max: 1000 },
          { kind: 'integer', name: 'seconds', description: 'in how many seconds', required: true, min: 1, max: 3600 },
        ],
        args: (o) => ['threshold', o.count, o.seconds],
      },
      {
        name: 'punish',
        description: 'Punish the members who joined during the raid',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'Punishment',
            required: true,
            choices: [
              { name: 'Kick', value: 'kick' },
              { name: 'Ban', value: 'ban' },
              { name: 'Timeout', value: 'timeout' },
              { name: 'None', value: 'none' },
            ],
          },
        ],
        args: (o) => ['punish', o.action],
      },
      {
        name: 'lock',
        description: 'Lock rooms during a raid',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['lock', o.state],
      },
      {
        name: 'invites',
        description: 'Pause invites during a raid',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['invites', o.state],
      },
      { name: 'now', description: 'Trigger a raid by hand (test)', args: () => ['now'] },
      { name: 'status', description: 'Protection status', args: () => ['status'] },
    ],
  },
  {
    name: 'beast',
    description: 'Protection beast: instant punishment for any dangerous action',
    subs: [
      { name: 'on', description: 'Turn the beast on', args: () => ['on'] },
      { name: 'off', description: 'Turn the beast off', args: () => ['off'] },
      {
        name: 'action',
        description: 'Punishment',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'Punishment',
            required: true,
            choices: [
              { name: 'Ban', value: 'ban' },
              { name: 'Kick', value: 'kick' },
              { name: 'Timeout', value: 'timeout' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'duration',
        description: 'Run time in minutes (0 = until you turn it off)',
        opts: [{ kind: 'integer', name: 'minutes', description: 'Minutes', required: true, min: 0, max: 10080 }],
        args: (o) => ['duration', o.minutes],
      },
      {
        name: 'auto',
        description: 'Start automatically with a raid',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['auto', o.state],
      },
      { name: 'status', description: 'Beast status', args: () => ['status'] },
    ],
  },
  {
    name: 'automod',
    description: 'Discord AutoMod: toggle panel and preview',
    subs: [
      { name: 'on', description: 'Turn AutoMod on', args: () => ['on'] },
      { name: 'off', description: 'Turn AutoMod off', args: () => ['off'] },
      {
        name: 'dryrun',
        description: 'Preview mode (nothing changes in Discord)',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['dryrun', o.state],
      },
      {
        name: 'toggle',
        description: 'Turn a rule on or off',
        opts: [
          {
            kind: 'string',
            name: 'rule',
            description: 'Rule',
            required: true,
            choices: [
              { name: 'Banned words', value: 'keyword' },
              { name: 'Mention spam', value: 'mentions' },
              { name: 'Link spam', value: 'links' },
              { name: 'Profanity', value: 'profanity' },
            ],
          },
        ],
        args: (o) => ['toggle', o.rule],
      },
      { name: 'preview', description: 'Preview the rules before applying', args: () => ['preview'] },
      { name: 'apply', description: 'Apply the rules to Discord', args: () => ['apply'] },
      { name: 'clear', description: 'Remove the bot rules from AutoMod', args: () => ['clear'] },
      { name: 'panel', description: 'Toggle panel', args: () => ['panel'] },
      { name: 'status', description: 'AutoMod status', args: () => ['status'] },
    ],
  },
  {
    name: 'antilink',
    description: 'Link filter: invites, scams and adult content',
    subs: [
      { name: 'on', description: 'Turn the filter on', args: () => ['on'] },
      { name: 'off', description: 'Turn the filter off', args: () => ['off'] },
      {
        name: 'invites',
        description: 'Block server invites',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['invites', o.state],
      },
      {
        name: 'scam',
        description: 'Block scam and phishing links',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['scam', o.state],
      },
      {
        name: 'adult',
        description: 'Block adult links',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['adult', o.state],
      },
      {
        name: 'gifs',
        description: 'GIFs are always allowed',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['gifs', o.state],
      },
      {
        name: 'tickets',
        description: 'Links are fully allowed inside tickets',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['tickets', o.state],
      },
      {
        name: 'exempt',
        description: 'Role allowed to post links (invites still blocked)',
        opts: [{ kind: 'role', name: 'role', description: 'Role', required: true }],
        args: (o) => ['exempt', o.role],
      },
      {
        name: 'unexempt',
        description: 'Remove a role from the allowed list',
        opts: [{ kind: 'role', name: 'role', description: 'Role', required: true }],
        args: (o) => ['unexempt', o.role],
      },
      {
        name: 'action',
        description: 'Action',
        opts: [
          {
            kind: 'string',
            name: 'action',
            description: 'Action',
            required: true,
            choices: [
              { name: 'Delete the message', value: 'delete' },
              { name: 'Warn', value: 'warn' },
              { name: 'Timeout', value: 'timeout' },
            ],
          },
        ],
        args: (o) => ['action', o.action],
      },
      {
        name: 'allow',
        description: 'Allowed domain',
        opts: [{ kind: 'string', name: 'domain', description: 'Example: youtube.com', required: true }],
        args: (o) => ['allow', o.domain],
      },
      {
        name: 'deny',
        description: 'Blocked domain',
        opts: [{ kind: 'string', name: 'domain', description: 'Example: bad.example', required: true }],
        args: (o) => ['deny', o.domain],
      },
      {
        name: 'check',
        description: 'Check a link without deleting it',
        opts: [{ kind: 'string', name: 'url', description: 'Link', required: true }],
        args: (o) => ['check', o.url],
      },
      { name: 'status', description: 'Filter status', args: () => ['status'] },
    ],
  },
  {
    name: 'trust',
    description: 'Trusted: exempt from every protection',
    subs: [
      { name: 'list', description: 'Show the list', args: () => ['list'] },
      {
        name: 'add',
        description: 'Add a member or role',
        opts: [
          { kind: 'user', name: 'user', description: 'Member' },
          { kind: 'role', name: 'role', description: 'Role' },
        ],
        args: (o) => ['add', o.user || o.role],
      },
      {
        name: 'remove',
        description: 'Remove a member or role',
        opts: [
          { kind: 'user', name: 'user', description: 'Member' },
          { kind: 'role', name: 'role', description: 'Role' },
        ],
        args: (o) => ['remove', o.user || o.role],
      },
      {
        name: 'staff',
        description: 'Staff roles are trusted',
        opts: [{ kind: 'string', name: 'state', description: 'on or off', required: true, choices: ON_OFF }],
        args: (o) => ['staff', o.state],
      },
    ],
  },
  {
    name: 'security',
    description: 'Every protection in one card',
    subs: [],
  },
];

const NAMES = SPEC.map((s) => s.name);

function addOption(sub, opt) {
  const apply = (o) => {
    o.setName(opt.name).setDescription(opt.description || opt.name);
    if (opt.required) o.setRequired(true);
    if (opt.min !== undefined) o.setMinValue(opt.min);
    if (opt.max !== undefined) o.setMaxValue(opt.max);
    if (opt.choices) o.addChoices(...opt.choices.map((c) => ({ name: c.name, value: c.value })));
    return o;
  };
  if (opt.kind === 'user') sub.addUserOption(apply);
  else if (opt.kind === 'role') sub.addRoleOption(apply);
  else if (opt.kind === 'channel') {
    sub.addChannelOption((o) => {
      apply(o);
      if (Array.isArray(opt.channelTypes) && opt.channelTypes.length) o.addChannelTypes(...opt.channelTypes);
      return o;
    });
  } else if (opt.kind === 'integer') sub.addIntegerOption(apply);
  else sub.addStringOption(apply);
  return sub;
}

/** Slash definitions for the whole security suite, built from the same SPEC. */
function definitions() {
  return SPEC.map((spec) => {
    const builder = new SlashCommandBuilder().setName(spec.name).setDescription(spec.description);
    for (const sub of spec.subs) {
      builder.addSubcommand((s) => {
        s.setName(sub.name).setDescription(sub.description || sub.name);
        for (const opt of sub.opts || []) addOption(s, opt);
        return s;
      });
    }
    return builder;
  });
}

// ----- interaction -> the argv the text handler already understands -----

function optionValue(interaction, opt) {
  const options = interaction.options;
  if (!options) return undefined;
  if (opt.kind === 'user') {
    const user = options.getUser?.(opt.name);
    return user ? `<@${user.id}>` : undefined;
  }
  if (opt.kind === 'role') {
    const role = options.getRole?.(opt.name);
    return role ? `<@&${role.id}>` : undefined;
  }
  if (opt.kind === 'channel') {
    const channel = options.getChannel?.(opt.name);
    return channel ? `<#${channel.id}>` : undefined;
  }
  if (opt.kind === 'integer') {
    const value = options.getInteger?.(opt.name);
    return value === null || value === undefined ? undefined : String(value);
  }
  const value = options.getString?.(opt.name);
  return value === null || value === undefined ? undefined : String(value);
}

function argvFor(spec, interaction) {
  if (!spec.subs.length) return [];
  let sub = null;
  try {
    sub = interaction.options.getSubcommand(false);
  } catch (_) {
    sub = null;
  }
  if (!sub) return [];
  const entry = spec.subs.find((s) => s.name === sub);
  if (!entry) return [sub];
  const values = {};
  for (const opt of entry.opts || []) values[opt.name] = optionValue(interaction, opt);
  const argv = entry.args(values) || [];
  return argv.filter((v) => v !== undefined && v !== null && v !== '');
}

// A chat-input interaction has no message, but the security handlers were
// written against one. This shim gives them exactly what they read: guild,
// member, author, channel.send (which answers the interaction) and react.
function contextFor(app, interaction, args, command) {
  let answered = false;
  const send = async (payload) => {
    const body = typeof payload === 'string' ? { content: payload } : { ...payload };
    body.allowedMentions = body.allowedMentions || { parse: [] };
    const method = answered ? 'followUp' : 'reply';
    answered = true;
    try {
      if (typeof interaction[method] === 'function') await interaction[method]({ ...body, flags: EPH });
    } catch (err) {
      warn('slash', `could not answer /${interaction.commandName}`, err);
    }
    return { delete: async () => {} };
  };
  const channel = {
    id: interaction.channelId || interaction.channel?.id,
    send,
    isTextBased: () => true,
  };
  const message = {
    id: `slash:${interaction.id || interaction.commandName}`,
    guild: interaction.guild,
    member: interaction.member,
    author: interaction.user,
    channel,
    channelId: channel.id,
    content: `/${interaction.commandName} ${args.join(' ')}`.trim(),
    reference: null,
    reply: send,
    react: async () => true,
  };
  return { app, message, args, rest: args.join(' '), command, registry: app.registry };
}

/**
 * Run the security command that matches this interaction.
 * @returns {Promise<boolean>} true when it was one of ours
 */
async function handle(app, interaction) {
  const spec = SPEC.find((s) => s.name === interaction.commandName);
  if (!spec) return false;
  const command = app.registry?.get?.(spec.name);
  if (!command) return false;

  if (!hasAccess(app, interaction.member, command)) {
    await interaction
      .reply({ content: "You don't have permission!", flags: EPH, allowedMentions: { parse: [] } })
      .catch(() => {});
    return true;
  }
  const args = argvFor(spec, interaction);
  await command.run(contextFor(app, interaction, args, command));
  return true;
}

/** Drop-in for the existing slash handler map: one entry per security command. */
function handlers() {
  const out = {};
  for (const spec of SPEC) {
    out[spec.name] = (app, interaction) => handle(app, interaction);
  }
  return out;
}

module.exports = { SPEC, NAMES, definitions, handlers, handle, argvFor, contextFor };
