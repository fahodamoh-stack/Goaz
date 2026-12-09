'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, success } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { resolveEmojiText } = require('../utils/emoji');

// Working entries that are not registry commands (handled in messageCreate / levels).
const EXTRA_HELP = { General: ['.afk'], Levels: ['رانك'] };

function helpDescription(app, registry) {
  const prefix = app.settings.prefix;
  const byCat = new Map();
  for (const c of registry.list) {
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(c);
  }
  const lines = [`Prefix: \`${prefix}\` · Use \`${prefix}help <command>\` for details`, ''];
  for (const [category, cmds] of byCat) {
    const names = cmds.map((c) => `\`${prefix}${c.name}\``);
    for (const extra of EXTRA_HELP[category] || []) names.push(`\`${extra}\``);
    lines.push(`**${category}**`, names.join(', '), '');
  }
  for (const [category, extras] of Object.entries(EXTRA_HELP)) {
    if (!byCat.has(category)) lines.push(`**${category}**`, extras.map((x) => `\`${x}\``).join(', '), '');
  }
  return lines.join('\n').trim();
}

function helpPages(app, registry) {
  return [{ title: 'Commands', description: helpDescription(app, registry) }];
}

async function helpPayload(app, registry) {
  const sparkle = await resolveEmojiText(app.client, app.config.emojis?.sparkleHearts, app.client.guilds.cache.first());
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(sparkle ? `${sparkle} Commands` : 'Commands')
    .setDescription(helpDescription(app, registry));
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// Kept for buttons on older help messages: they now simply refresh the single embed.
async function handleHelpInteraction(app, interaction) {
  const parts = interaction.customId.split(':');
  const requesterId = parts[3];
  if (requesterId && interaction.user.id !== requesterId) {
    await interaction.reply({ content: 'This menu belongs to someone else.', flags: 64 });
    return true;
  }
  await interaction.update(await helpPayload(app, app.registry));
  return true;
}

const help = {
  name: 'help',
  category: 'General',
  description: 'Show the command list, or details for one command: help <command>.',
  usage: 'help [command]',
  async run({ app, message, args, registry }) {
    const query = (args[0] || '').replace(/^\./, '').toLowerCase();
    if (query) {
      const c = registry.get(query);
      if (!c) return quick(message, 'Unknown command!');
      const prefix = app.settings.prefix;
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`${prefix}${c.name}`)
        .setDescription(c.description || '');
      embed.addFields({ name: 'Usage', value: `\`${prefix}${c.usage || c.name}\``, inline: false });
      if (c.category) embed.addFields({ name: 'Category', value: String(c.category), inline: true });
      if (c.aliases?.length) embed.addFields({ name: 'Aliases', value: c.aliases.join(', '), inline: true });
      const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      if (sent) require('../utils/reply').scheduleDelete(sent, require('../utils/reply').timings.admin);
      return success(app, message);
    }
    const sent = await message.channel.send(await helpPayload(app, registry));
    if (sent) require('../utils/reply').scheduleDelete(sent, require('../utils/reply').timings.admin);
    await success(app, message);
  },
};

const avatar = {
  name: 'a',
  category: 'General',
  description: "Show a member's avatar (yours by default).",
  usage: 'a [member]',
  cooldown: 'avatar',
  async run({ app, message, args }) {
    const t = args.length || message.reference ? await resolveTarget(app, message, args) : null;
    const user = t?.user || message.author;
    const member = t?.member || (t ? null : message.member);
    const url = (member || user).displayAvatarURL({ size: 1024 });
    const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(`${member?.displayName || user.username}`).setImage(url);
    const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    if (sent) require('../utils/reply').scheduleDelete(sent, require('../utils/reply').timings.admin);
    await success(app, message);
  },
};

// .say: admin only. The command message is never deleted and gets no success reaction.
const say = {
  name: 'say',
  aliases: ['say!'],
  noPrefix: false,
  category: 'General',
  description: 'Send a message as the bot (attachments and stickers are copied).',
  usage: 'say <text>',
  access: 'admin',
  async run({ message, rest }) {
    const text = rest.trim();
    const files = [...(message.attachments?.values?.() || [])].slice(0, 10).map((a) => ({ attachment: a.url, name: a.name || 'file' }));
    const attached = [...(message.stickers?.values?.() || [])][0];
    const payload = { allowedMentions: { parse: [] } };
    const stickers = [];
    if (/^\d{15,20}$/.test(text)) stickers.push(text);
    else if (text) payload.content = text;
    if (attached) stickers.push(attached.id);
    if (stickers.length) payload.stickers = stickers.slice(0, 3);
    if (files.length) payload.files = files;
    if (!payload.content && !payload.files && !payload.stickers) return quick(message, 'Write something to say.');
    if (message.reference?.messageId) payload.reply = { messageReference: message.reference.messageId, failIfNotExists: false };
    try {
      await message.channel.send(payload);
    } catch (err) {
      await quick(message, `Could not send: ${err.message}`);
    }
  },
};

const embed = {
  name: 'embed',
  category: 'General',
  description: 'Send an embed: title | message.',
  usage: 'embed <title> | <message>',
  userPerm: 'ManageMessages',
  async run({ app, message, rest }) {
    if (!rest.trim()) return quick(message, 'Usage: embed <title> | <message>');
    const idx = rest.indexOf('|');
    const title = idx === -1 ? '' : rest.slice(0, idx).trim();
    const body = (idx === -1 ? rest : rest.slice(idx + 1)).trim();
    if (!title && !body) return quick(message, 'Usage: embed <title> | <message>');
    const e = new EmbedBuilder().setColor(0x2b2d31);
    if (title) e.setTitle(title.slice(0, 256));
    if (body) e.setDescription(body.slice(0, 4096));
    await message.channel.send({ embeds: [e], allowedMentions: { parse: [] } });
    await success(app, message);
  },
};

module.exports = [help, avatar, say, embed];
module.exports.helpPages = helpPages;
module.exports.helpPayload = helpPayload;
module.exports.handleHelpInteraction = handleHelpInteraction;
