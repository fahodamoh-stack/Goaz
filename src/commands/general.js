'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, adminReply, success, resultEmbed, scheduleDelete, timings } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { isAdmin } = require('../utils/permissions');
const { claimBooster } = require('../systems/boost');
const { countFor, realCountFor } = require('../systems/invites');

// Working entries that are not registry commands (handled in messageCreate / levels).
const PUBLIC_EXTRA = { General: ['.afk'], Levels: ['رانك'] };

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

// The guide posts as message text, not an embed: one command per line with its
// Arabic description under it, grouped by category, one language throughout.
const AR_DESCRIPTIONS = {
  info: 'Explains the server systems and every command members can use.',
  a: 'Shows a member picture; without a name it shows yours.',
  bost: 'Takes the booster role and doubles your XP.',
  i: 'Shows how many members joined from your link.',
  m: 'Music helper: play by text, slash commands, and the panel.',
  top: 'Shows the XP leaderboard for chat and voice.',
};

const AR_CATEGORIES = {
  General: 'General',
  Music: 'Music',
  Levels: 'Levels',
  Admin: 'Admin',
  Moderation: 'Moderation',
  Tickets: 'Tickets',
  Roles: 'Roles',
  Channels: 'Channels',
  Shop: 'Shop',
  Economy: 'Economy',
};

const AR_SYSTEMS = [
  { heading: 'Levels', text: 'Chat and voice earn XP. Your card is in the rank room, and `.top` shows the leaderboard.' },
  { heading: 'Coins and shop', text: 'Talking and levelling pay coins. Shop roles are in the shop panel.' },
  { heading: 'Tickets', text: 'Open a ticket from the ticket panel when you need staff help; they answer inside it.' },
  { heading: 'Music', text: '`.play` starts a track and the panel buttons control it. The whole list is under `.m`.' },
  { heading: 'Temp voice', text: 'Join the create room and you get your own voice room with its own panel.' },
  { heading: 'Partner', text: 'Drop your link in the partner room to enter the daily partner list.' },
  { heading: 'Invites and boost', text: '`.i` shows joins from your link. `.bost` takes the booster role and doubles XP.' },
  { heading: 'Away', text: 'Write `afk <reason>` and the bot answers anyone who mentions you until you are back.' },
];

// Arabic line for a command, or null when his wording is still needed.
function arabicLine(cmd, prefix) {
  const text = AR_DESCRIPTIONS[cmd.name];
  // No Arabic copy for this command yet: list the name alone rather than
  // putting an English sentence inside an Arabic guide.
  if (!text) return `\`${prefix}${cmd.name}\``;
  return `\`${prefix}${cmd.name}\`\n${text}`;
}

function guideText(app, registry, staff) {
  const prefix = app.settings.prefix;
  // Same title block as the cards: big title, small line under it. Help stays
  // a scannable list, so the rest is plain lines, one command each.
  const lines = [staff ? '## Admin commands' : '## Commands', `-# Prefix \`${prefix}\` · every command and what it does`, ''];
  if (!staff) {
    for (const section of AR_SYSTEMS) lines.push(`**${section.heading}**\n${section.text}`, '');
  }
  for (const [category, _names] of commandGroups(app, registry, staff)) {
    const rows = [];
    for (const cmd of registry.list) {
      if (isStaffCommand(cmd) !== staff || cmd.category !== category) continue;
      const line = arabicLine(cmd, prefix);
      if (line) rows.push(line);
    }
    if (!rows.length) continue;
    lines.push(`**${AR_CATEGORIES[category] || category} commands**`, ...rows, '');
  }
  return lines.join('\n').trim();
}

function detailText(app, cmd) {
  const prefix = app.settings.prefix;
  const description = AR_DESCRIPTIONS[cmd.name] || cmd.description || '';
  const lines = [`## \`${prefix}${cmd.name}\``, description];
  if (cmd.usage) lines.push(`**Usage:** \`${prefix}${cmd.usage}\``);
  if (cmd.aliases?.length) lines.push(`**Also called:** ${cmd.aliases.join(' · ')}`);
  return lines.join('\n');
}



async function sendGuide(message, content) {
  // A string goes out as message text; an embed builder goes out as an embed,
  // so the music guide can share the same delete timer.
  const payload = typeof content === 'string' ? { content } : { embeds: [content] };
  payload.allowedMentions = { parse: [] };
  const sent = await message.channel.send(payload);
  if (sent) scheduleDelete(sent, timings.admin);
  return sent;
}

// Kept for the buttons on help messages sent before the split.
function helpPages(app, registry) {
  return [{ title: 'Admin commands', description: guideText(app, registry, true) }];
}

async function helpPayload(app, registry) {
  return { content: guideText(app, registry, true), allowedMentions: { parse: [] } };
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
      await sendGuide(message, guideText(app, registry, true));
      return success(app, message);
    }
    const cmd = registry.get(query);
    if (!cmd) return quick(message, 'Unknown command!');
    if (!isStaffCommand(cmd)) {
      return quick(message, `That one is in the member guide: \`${app.settings.prefix}info ${cmd.name}\``);
    }
    await sendGuide(message, detailText(app, cmd));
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
      await sendGuide(message, detailText(app, cmd));
      return success(app, message);
    }
    await sendGuide(message, guideText(app, registry, false));
    await success(app, message);
  },
};

const musicHelp = {
  name: 'm',
  aliases: ['music', 'اغاني', 'موسيقى'],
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
          already ? `You already hold the booster role <@&${roleId}>` : `Here you go <@&${roleId}>`,
          'You level faster now: your XP is ×2.',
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
      // The level shown is the XP level: a legacy record can hold thousands of
      // counted messages and almost no XP, and the board must not disagree with
      // the rank card.
      level: app.levels.math.levelFromXp(Number(rec.xp) || 0),
    }));
    const voiceRate = Number(app.settings.levelSystem.voiceXpPerMinute) || 0;
    const byText = entries.filter((e) => e.xp > 0).sort((a, b) => b.xp - a.xp);
    const byVoice = entries
      .map((e) => ({ ...e, voicePoints: Math.floor(e.voiceMs / 60000) * voiceRate }))
      .filter((e) => e.voicePoints > 0)
      .sort((a, b) => b.voicePoints - a.voicePoints);

    // One field per ranked member (rank in the name, mention/level/xp in the
    // value) so mixed Arabic/Latin lines never scramble in the embed layout.
    const _section = (title, list, getPoints) => {
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(title).setFooter({ text: 'Glory' });
      if (!list.length) return embed.setDescription('—');
      const fieldFor = (e, idx) => ({
        name: `#${idx + 1}${e.userId === message.author.id ? ' (You)' : ''}`,
        value: `<@${e.userId}>\nlevel: ${e.level} · XP: ${getPoints(e)}`,
        inline: false,
      });
      list.slice(0, 5).forEach((e, i) => embed.addFields(fieldFor(e, i)));
      const myIdx = list.findIndex((e) => e.userId === message.author.id);
      if (myIdx >= 5) embed.addFields(fieldFor(list[myIdx], myIdx));
      return embed;
    };

    // Text boards, one embed per board. Every row has the same shape:
    // rank, name, level, points, so nothing can reorder and nothing repeats.
    const thousands = (n) => Number(n || 0).toLocaleString('en-US');
    const { rankedRows } = require('../utils/ranking');
    // Departed members are skipped and the numbering stays continuous, so a
    // board never prints a placeholder name or a gap.
    const board = (title, list, getPoints) => {
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(title);
      const rows = rankedRows(list, {
        nameOf: (e) => {
          const member = message.guild.members?.cache?.get(e.userId);
          return member?.displayName || member?.user?.username || null;
        },
        limit: 10,
      });
      if (!rows.length) return embed.setDescription('—');
      for (const row of rows) {
        embed.addFields({
          name: `#${row.rank}`,
          value: `**${row.name}** · level ${row.entry.level} · XP ${thousands(getPoints(row.entry))}`,
          inline: false,
        });
      }
      return embed;
    };

    const sent = await message.channel.send({
      embeds: [
        board('Top chat XP', byText, (e) => e.xp),
        board('Top voice XP', byVoice, (e) => e.voicePoints),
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
