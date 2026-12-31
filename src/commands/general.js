'use strict';

const { EmbedBuilder } = require('discord.js');
const ui = require('../ui');
const { quick, adminReply, success, resultEmbed, scheduleDelete, timings } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { claimBooster } = require('../systems/boost');
const { countFor, realCountFor } = require('../systems/invites');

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
  const prefix = app.settings.prefix;
  const byCat = new Map();
  for (const c of registry.list) {
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(c);
  }
  const sections = [];
  for (const [category, cmds] of byCat) {
    const names = cmds.map((c) => `\`${prefix}${c.name}\``);
    for (const extra of EXTRA_HELP[category] || []) names.push(`\`${extra}\``);
    sections.push({ heading: category, text: names.join(', ') });
  }
  for (const [category, extras] of Object.entries(EXTRA_HELP)) {
    if (!byCat.has(category)) sections.push({ heading: category, text: extras.map((x) => `\`${x}\``).join(', ') });
  }
  const embed = ui.card.single('info', {
    title: 'Commands',
    intro: `Prefix \`${prefix}\` · \`${prefix}help <command>\` for details`,
    sections,
  });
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
        .setDescription(c.description || '')
        .setFooter({ text: 'Glory' });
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
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle(`${member?.displayName || user.username}`)
      .setImage(url);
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
    const files = [...(message.attachments?.values?.() || [])]
      .slice(0, 10)
      .map((a) => ({ attachment: a.url, name: a.name || 'file' }));
    const attached = [...(message.stickers?.values?.() || [])].map((s) => s.id);
    const payload = { allowedMentions: { parse: [] } };
    const stickers = [];
    if (/^\d{15,20}$/.test(text)) stickers.push(text);
    else if (text) payload.content = text;
    for (const id of attached) {
      if (stickers.length >= 3 || stickers.includes(id)) continue;
      stickers.push(id);
    }
    if (stickers.length) payload.stickers = stickers;
    if (files.length) payload.files = files;
    if (!payload.content && !payload.files && !payload.stickers) return quick(message, 'Write something to say.');
    if (message.reference?.messageId)
      payload.reply = { messageReference: message.reference.messageId, failIfNotExists: false };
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

// .bost / .boost: claim the booster role (which also flips XP to x2, see systems/levels).
const boost = {
  name: 'bost',
  aliases: ['boost', 'بوست', 'بوسط'],
  category: 'General',
  description: 'Get the booster role and double XP.',
  usage: 'bost',
  botPerms: ['ManageRoles'],
  cooldown: 'setup',
  async run({ app, message }) {
    const claimed = await claimBooster(app, message.guild, message.member);
    if (!claimed.ok) return quick(message, claimed.reason);
    const { roleId, already } = claimed;
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Booster')
      .setDescription(
        [
          already ? `انت معاك رول البوستر أصلاً <@&${roleId}>` : `اتفضل <@&${roleId}>`,
          'بقيت تلفل أسرع! الـ XP بتاعك بقى ×2',
        ].join('\n'),
      )
      .setFooter({ text: 'Glory' });
    const sent = await message.channel.send({
      content: `<@${message.author.id}>`,
      embeds: [embed],
      allowedMentions: { users: [message.author.id] },
    });
    if (sent) scheduleDelete(sent, timings.admin);
    await success(app, message);
  },
};

// .top: text XP and voice XP leaderboards (reference layout), with the
// requester's own highlighted line when they fall outside the top five.
const top = {
  name: 'top',
  category: 'Levels',
  description: 'Show the text and voice XP leaderboards.',
  usage: 'top',
  async run({ app, message }) {
    // Leaderboards are rank-room only (silently ignored elsewhere, like رانك).
    if (String(message.channelId) !== String(app.settings.channel('rankRoom'))) return;
    const guildId = message.guild.id;
    const all = app.store.getPath(`levels.${guildId}`, {}) || {};
    const entries = Object.entries(all).map(([userId, rec]) => ({
      userId,
      xp: Number(rec.xp) || 0,
      voiceMs: Number(rec.voiceMs) || 0,
      level: app.levels.math.levelFromMessages(Number(rec.messages) || 0),
    }));
    const voiceRate = Number(app.settings.levelSystem.voiceXpPerMinute) || 0;
    const byText = entries.filter((e) => e.xp > 0).sort((a, b) => b.xp - a.xp);
    const byVoice = entries
      .map((e) => ({ ...e, voicePoints: Math.floor(e.voiceMs / 60000) * voiceRate }))
      .filter((e) => e.voicePoints > 0)
      .sort((a, b) => b.voicePoints - a.voicePoints);

    // One field per ranked member (rank in the name, mention/level/xp in the
    // value) so mixed Arabic/Latin lines never scramble in the embed layout.
    const section = (title, list, getPoints) => {
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(title).setFooter({ text: 'Glory' });
      if (!list.length) return embed.setDescription('—');
      const fieldFor = (e, idx) => ({
        name: `#${idx + 1}${e.userId === message.author.id ? ' (You)' : ''}`,
        value: `<@${e.userId}>\nمستوى: ${e.level} · خبرة: ${getPoints(e)}`,
        inline: false,
      });
      list.slice(0, 5).forEach((e, i) => embed.addFields(fieldFor(e, i)));
      const myIdx = list.findIndex((e) => e.userId === message.author.id);
      if (myIdx >= 5) embed.addFields(fieldFor(list[myIdx], myIdx));
      return embed;
    };

    const sent = await message.channel.send({
      embeds: [
        section('أفضل نقاط الكتابة', byText, (e) => e.xp),
        section('أفضل نقاط الصوت', byVoice, (e) => e.voicePoints),
      ],
      allowedMentions: { parse: [] },
    });
    if (sent) scheduleDelete(sent, timings.admin);
    await success(app, message);
  },
};

// .i: how many members joined the server through this member's invites.
// Rank-room only, like رانك and .top (silently ignored elsewhere).
const invites = {
  name: 'i',
  category: 'General',
  description: 'Show how many members joined through your invite.',
  usage: 'i',
  async run({ app, message }) {
    if (String(message.channelId) !== String(app.settings.channel('rankRoom'))) return;
    // The REAL lifetime total from Discord (includes joins from before the
    // bot arrived); the stored since-bot count is only the fallback.
    const real = await realCountFor(app, message.guild, message.author.id).catch(() => null);
    const count = real === null ? countFor(app, message.author.id) : real;
    const text = count
      ? `You invited **${count}** member(s) to Glory.`
      : 'No members have joined through your invite yet.';
    await adminReply(message, { embeds: [resultEmbed(message, text, 'i')] });
    await success(app, message);
  },
};

module.exports = [help, avatar, say, embed, boost, top, invites];
module.exports.helpPages = helpPages;
module.exports.helpPayload = helpPayload;
module.exports.handleHelpInteraction = handleHelpInteraction;
