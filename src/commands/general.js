'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, adminReply, success, resultEmbed, scheduleDelete, timings } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { isAdmin } = require('../utils/permissions');
const { claimBooster } = require('../systems/boost');
const { countFor, realCountFor } = require('../systems/invites');

// Working entries that are not registry commands (handled in messageCreate / levels).
const PUBLIC_EXTRA = { General: ['.afk'], Levels: ['رانك'] };

// What members can use, in plain words. Staff systems are in .help instead.
const MEMBER_SYSTEMS = [
  { heading: 'Levels', text: 'Chat and voice earn XP. Your card lives in the rank room; leaderboards are `.top`.' },
  { heading: 'Coins and shop', text: 'Chatting and levelling earn coins. Shop roles are in the shop panel.' },
  { heading: 'Tickets', text: 'Open a ticket from the ticket panel when you need staff help; staff answer inside it.' },
  {
    heading: 'Music',
    text: '`.play <song or link>` starts a track and the panel buttons control it. Full list: `.m`.',
  },
  { heading: 'Temp voice', text: 'Join the creator room to get your own voice room with its own panel.' },
  { heading: 'Partner', text: 'Drop your invite in the partner room to join the daily partner list.' },
  {
    heading: 'Invites and boost',
    text: '`.i` shows joins through your invite. `.bost` claims the booster role and double XP.',
  },
  { heading: 'AFK', text: 'Type `afk <reason>`; the bot answers people who mention you until you are back.' },
];

// What staff manage, for .help. Member commands are not repeated here.
const STAFF_SYSTEMS = [
  {
    heading: 'Dashboard',
    text: '`.dash` opens every setting in one panel: welcome, logs, protection, economy, levels, shop, music, tickets, autoroles. Superusers only.',
  },
  {
    heading: 'Logs',
    text: 'Each category has its own room and its own switch in `.dash` → Logs. `.logs <key> <#room>` still works.',
  },
  {
    heading: 'Protection',
    text: 'Superusers pass every gate and cannot be moderated or stripped. Bad words, warns and the exempt lists live in `.dash` → Protection.',
  },
  {
    heading: 'Panels',
    text: '`.panels` re-sends every role and ticket panel; `.wlc` and `.rules` post the welcome and rules cards.',
  },
];

/** A command is staff-facing unless it is plainly for members. */
function commandAudience(cmd) {
  if (cmd.audience) return cmd.audience;
  if (cmd.access) return 'admin';
  if (cmd.userPerm) return 'admin';
  return 'public';
}

function isStaffCommand(cmd) {
  return commandAudience(cmd) !== 'public';
}

// Category -> command names, in registry order, for one side of the guide.
function commandGroups(app, registry, staff) {
  const prefix = app.settings.prefix;
  const byCat = new Map();
  for (const cmd of registry.list) {
    if (isStaffCommand(cmd) !== staff) continue;
    if (!byCat.has(cmd.category)) byCat.set(cmd.category, []);
    byCat.get(cmd.category).push(`\`${prefix}${cmd.name}\``);
  }
  if (!staff) {
    for (const [category, extras] of Object.entries(PUBLIC_EXTRA)) {
      if (!byCat.has(category)) byCat.set(category, []);
      for (const extra of extras) byCat.get(category).push(`\`${extra}\``);
    }
  }
  return byCat;
}

function guideEmbed(app, registry, staff) {
  const prefix = app.settings.prefix;
  const systems = staff ? STAFF_SYSTEMS : MEMBER_SYSTEMS;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(staff ? 'Staff guide' : 'Server guide')
    .setDescription(
      staff
        ? `Staff commands and setup. Members: \`${prefix}info\` · Music: \`${prefix}m\` · Details: \`${prefix}help <command>\``
        : `Everything members can use here. Prefix: \`${prefix}\` · Details: \`${prefix}info <command>\``,
    )
    .setFooter({ text: 'Glory' });
  for (const section of systems) embed.addFields({ name: section.heading, value: section.text, inline: false });
  for (const [category, names] of commandGroups(app, registry, staff)) {
    embed.addFields({ name: `${category} commands`, value: names.join(', '), inline: false });
  }
  return embed;
}

function detailEmbed(app, cmd) {
  const prefix = app.settings.prefix;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`${prefix}${cmd.name}`)
    .setDescription(cmd.description || '')
    .setFooter({ text: 'Glory' });
  embed.addFields({ name: 'Usage', value: `\`${prefix}${cmd.usage || cmd.name}\``, inline: false });
  if (cmd.category) embed.addFields({ name: 'Category', value: String(cmd.category), inline: true });
  if (cmd.aliases?.length) embed.addFields({ name: 'Aliases', value: cmd.aliases.join(', '), inline: true });
  return embed;
}

async function sendGuide(message, embed) {
  const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  if (sent) scheduleDelete(sent, timings.admin);
  return sent;
}

// Kept for the buttons on help messages sent before the split.
function helpPages(app, registry) {
  return [{ title: 'Staff guide', description: guideEmbed(app, registry, true).data.description }];
}

async function helpPayload(app, registry) {
  return { embeds: [guideEmbed(app, registry, true)], allowedMentions: { parse: [] } };
}

async function handleHelpInteraction(app, interaction) {
  const parts = interaction.customId.split(':');
  const requesterId = parts[3];
  if (requesterId && interaction.user.id !== requesterId) {
    await interaction.reply({ content: 'This menu belongs to someone else.', flags: 64 });
    return true;
  }
  if (!isAdmin(interaction.member, app)) {
    await interaction.reply({ content: 'Staff only. Use `.info` for the member guide.', flags: 64 });
    return true;
  }
  await interaction.update(await helpPayload(app, app.registry));
  return true;
}

const help = {
  name: 'help',
  category: 'Admin',
  description: 'Staff guide: admin systems and staff commands. Staff only.',
  usage: 'help [command]',
  access: 'admin',
  async run({ app, message, args, registry }) {
    const query = (args[0] || '').replace(/^\./, '').toLowerCase();
    if (!query) {
      await sendGuide(message, guideEmbed(app, registry, true));
      return success(app, message);
    }
    const cmd = registry.get(query);
    if (!cmd) return quick(message, 'Unknown command!');
    if (!isStaffCommand(cmd)) {
      return quick(message, `That one is in the member guide: \`${app.settings.prefix}info ${cmd.name}\``);
    }
    await sendGuide(message, detailEmbed(app, cmd));
    await success(app, message);
  },
};

const info = {
  name: 'info',
  category: 'General',
  description: 'Explain the server systems and every command members can use.',
  usage: 'info [command]',
  async run({ app, message, args, registry }) {
    const query = (args[0] || '').replace(/^\./, '').toLowerCase();
    if (query) {
      const cmd = registry.get(query);
      if (!cmd) return quick(message, 'Unknown command!');
      if (isStaffCommand(cmd)) return quick(message, 'That one is a staff command; it is in `.help` (staff only).');
      await sendGuide(message, detailEmbed(app, cmd));
      return success(app, message);
    }
    await sendGuide(message, guideEmbed(app, registry, false));
    await success(app, message);
  },
};

const musicHelp = {
  name: 'm',
  aliases: ['music', 'موسيقى'],
  category: 'Music',
  description: 'Music help: text play, slash commands and the panel.',
  usage: 'm',
  async run({ app, message }) {
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Music')
      .setDescription('Join a voice room first, then start a track. The panel buttons control playback.')
      .addFields(
        {
          name: 'Text',
          value: '`.play <song or link>` — search and queue the first result, or queue a link/playlist.',
          inline: false,
        },
        {
          name: 'Playback',
          value: '`/play` `/pause` `/resume` `/skip` `/previous` `/stop` `/artist`',
          inline: false,
        },
        {
          name: 'Queue',
          value: '`/queue` `/remove` `/clear` `/shuffle` `/jump` `/move` `/loop` `/repeat`',
          inline: false,
        },
        {
          name: 'Playlists',
          value: '`/playlist create` `/list` `/view` `/add` `/remove` `/clear` `/rename` `/delete` `/play` `/share`',
          inline: false,
        },
        { name: 'Controls', value: '`/volume` `/nowplaying` `/panel` `/leave` `/help`', inline: false },
      )
      .setFooter({ text: 'Glory' });
    await sendGuide(message, embed);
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

module.exports = [help, info, musicHelp, avatar, say, embed, boost, top, invites];
module.exports.helpPages = helpPages;
module.exports.helpPayload = helpPayload;
module.exports.handleHelpInteraction = handleHelpInteraction;
module.exports.isStaffCommand = isStaffCommand;
module.exports.commandAudience = commandAudience;
