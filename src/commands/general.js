'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { quick, success } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');

const HELP_PAGE_SIZE = 10;

function helpPages(app, registry) {
  const prefix = app.settings.prefix;
  const byCat = new Map();
  for (const c of registry.list) {
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(c);
  }
  const pages = [];
  for (const [category, cmds] of byCat) {
    for (let i = 0; i < cmds.length; i += HELP_PAGE_SIZE) {
      pages.push({
        title: `${category} commands`,
        fields: cmds.slice(i, i + HELP_PAGE_SIZE).map((c) => ({
          name: `${prefix}${c.name}`.slice(0, 256),
          value: `${c.description}\n\`${prefix}${c.usage || c.name}\`${c.aliases?.length ? `\nAliases: ${c.aliases.join(', ')}` : ''}`.slice(0, 1024),
        })),
      });
    }
  }
  return pages;
}

function helpPayload(app, registry, page, requesterId) {
  const pages = helpPages(app, registry);
  const p = ((page % pages.length) + pages.length) % pages.length;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(pages[p].title)
    .addFields(pages[p].fields.slice(0, 25))
    .setFooter({ text: `Page ${p + 1}/${pages.length}` });
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (pages.length > 1) {
    payload.components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`help:prev:${p}:${requesterId}`).setLabel('Previous').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`help:next:${p}:${requesterId}`).setLabel('Next').setStyle(ButtonStyle.Secondary),
      ),
    ];
  }
  return payload;
}

async function handleHelpInteraction(app, interaction) {
  const [, dir, page, requesterId] = interaction.customId.split(':');
  if (interaction.user.id !== requesterId) {
    await interaction.reply({ content: 'This menu belongs to someone else.', flags: 64 });
    return true;
  }
  const next = Number(page) + (dir === 'next' ? 1 : -1);
  await interaction.update(helpPayload(app, app.registry, next, requesterId));
  return true;
}

const help = {
  name: 'help',
  category: 'General',
  description: 'Show the command list.',
  usage: 'help',
  async run({ app, message, registry }) {
    const sent = await message.channel.send(helpPayload(app, registry, 0, message.author.id));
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
