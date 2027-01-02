'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { warningsOf } = require('./moderation');

const COLOR = 0x2b2d31;

function guildIconUrl(guild) {
  try {
    return (
      (guild &&
        typeof guild.iconURL === 'function' &&
        guild.iconURL({ extension: 'png', size: 128, dynamic: false })) ||
      null
    );
  } catch (_) {
    return null;
  }
}

function styledEmbed(guild, title) {
  const embed = new EmbedBuilder().setColor(COLOR).setTitle(title).setFooter({ text: 'Glory' });
  const icon = guildIconUrl(guild);
  if (icon) embed.setThumbnail(icon);
  return embed;
}

async function sendDm(app, userId, embed, { components = null, files = null, flags = null } = {}) {
  try {
    const user = app.client.users.cache.get(userId) || (await app.client.users.fetch(userId).catch(() => null));
    if (!user || typeof user.createDM !== 'function') return false;
    const dm = await user.createDM().catch(() => null);
    if (!dm || typeof dm.send !== 'function') return false;
    // A card carries its own container and picture; an embed carries the facts.
    const payload = embed
      ? { embeds: [embed], allowedMentions: { parse: [] } }
      : { allowedMentions: { parse: [] } };
    if (flags) payload.flags = flags;
    if (Array.isArray(components) && components.length) payload.components = components;
    if (Array.isArray(files) && files.length) payload.files = files;
    await dm.send(payload);
    return true;
  } catch (err) {
    warn('dm', `could not DM ${userId}`, err);
    return false;
  }
}

// ----- timeout counter (persisted) -----
function timeoutCount(app, guildId, userId) {
  return Number(app.store.getPath(`timeoutCounts.${guildId}.${userId}`, 0)) || 0;
}

function recordTimeout(app, guildId, userId) {
  const next = timeoutCount(app, guildId, userId) + 1;
  app.store.setPath(`timeoutCounts.${guildId}.${userId}`, next);
  return next;
}

// ----- moderation DMs (one shape for every action) -----
// The reference he sent: a title that names the action with the bot's own
// emoji, then the action with the member mention, then one labelled line per
// fact - السبب, المدة, عدد الإنذارات - each on its own line. No dash-chained
// sentence and never "no reason" stuck at the end of another line.
const { applicationEmoji } = require('../utils/emoji');

const MOD_ACTIONS = {
  warn: { key: 'caution', title: 'Warning', verb: 'was warned' },
  timeout: { key: 'tvWaiting', title: 'Timeout', verb: 'was timed out' },
  kick: { key: 'tvKick', title: 'Kick', verb: 'was kicked' },
  ban: { key: 'tvBlock', title: 'Ban', verb: 'was banned' },
  softban: { key: 'tvBlock', title: 'Softban', verb: 'was softbanned' },
  unwarn: { key: 'check', title: 'Warning removed', verb: 'had a warning removed' },
  warnall: { key: 'tvDelete', title: 'Warnings cleared', verb: 'had their warnings cleared' },
  untimeout: { key: 'tvTrusted', title: 'Timeout removed', verb: 'had their timeout removed' },
  unban: { key: 'tvUnblock', title: 'Ban lifted', verb: 'had their ban lifted' },
};

function actionTitle(app, key, titleAr) {
  const emoji = applicationEmoji(app?.client, app?.config?.emojis?.[key]);
  if (!emoji) return titleAr;
  return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}> ${titleAr}`;
}

// The card itself, exported so the renderer and the tests build the same thing.
function moderationEmbed(app, { guild, userId, kind, reason, total, durationMs }) {
  const action = MOD_ACTIONS[kind];
  if (!action) return null;
  const server = guild?.name || 'Glory';
  const why = reason && String(reason).trim() ? String(reason).trim() : 'No reason given';
  const lines = [`<@${userId}> ${action.verb} in **${server}**`, `**Reason:** ${why}`];
  if (kind === 'warn' || kind === 'unwarn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    lines.push(`**Warnings:** ${count}`);
  }
  if (kind === 'timeout') {
    if (durationMs) lines.push(`**Duration:** ${formatOpenFor(durationMs)}`);
    lines.push(`**Timeouts:** ${timeoutCount(app, guild.id, userId)}`);
  }
  if ((kind === 'ban' || kind === 'softban') && durationMs) lines.push(`**Duration:** ${formatOpenFor(durationMs)}`);
  return styledEmbed(guild, actionTitle(app, action.key, action.title)).setDescription(lines.join('\n'));
}

async function sendModerationDm(app, { guild, member, user, kind, reason, total, durationMs }) {
  const userId = (member && member.id) || (user && user.id) || null;
  if (!userId || !guild) return false;
  // A warning is a record, so the member gets the same plate the staff card
  // uses: who they are, the reason in the moderator's own words, how many
  // warnings they hold and what happens at the next one.
  if (kind === 'warn') {
    const { warnDmCard } = require('../ui/moderationCards');
    const subject = user || member || { id: userId };
    const card = await warnDmCard({
      guild,
      user: subject,
      name: subject.displayName || subject.globalName || subject.username || String(userId),
      reason,
      total: total !== undefined ? total : warningsOf(app, guild.id, userId).length,
    });
    return sendDm(app, userId, null, { components: card.components, files: card.files, flags: card.flags });
  }
  const embed = moderationEmbed(app, { guild, userId, kind, reason, total, durationMs });
  if (!embed) return false;
  return sendDm(app, userId, embed);
}

// ----- ticket DMs -----
// One duration formatter across the bot: Arabic units with their own plurals,
// never "2 hour(s)" inside an Arabic message.
const { arabicDuration } = require('../utils/arabicDuration');

function formatOpenFor(ms) {
  return arabicDuration(ms);
}

function typeLabel(app, type) {
  return type === 'support' ? 'Support' : type === 'partner' ? 'Partner' : 'Buy Bot';
}

async function sendTicketDm(app, record, kind, { closedBy = null, components = null } = {}) {
  const guild = app.client.guilds.cache.get(record.guildId) || app.client.guilds.cache.first();
  if (!guild) return false;
  const server = guild.name || 'Glory';
  const num = record.number ? String(record.number).padStart(4, '0') : record.channelId;
  const type = typeLabel(app, record.type);
  let embed;

  if (kind === 'opened') {
    embed = styledEmbed(guild, `Ticket #${num} Opened`)
      .setDescription([`Your ticket in **${server}** is open.`, 'The support team will answer inside the ticket room.'].join('\n'))
      .addFields(
        { name: 'Server', value: server },
        { name: 'Type', value: type },
        { name: 'Room', value: `<#${record.channelId}>` },
        { name: 'Opened', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
      )
      .setFooter({ text: 'You will be notified here when the ticket is closed' });
  } else {
    const closedAt = record.closedAt || Date.now();
    embed = styledEmbed(guild, `Ticket #${num} Closed`)
      .setDescription(`Your ticket in **${server}** is closed.`)
      .addFields(
        { name: 'Server', value: server },
        { name: 'Type', value: type },
        { name: 'Opened', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
        { name: 'Closed', value: `<t:${Math.floor(closedAt / 1000)}:F>` },
        { name: 'Closed by', value: closedBy ? `<@${closedBy}>` : 'The bot' },
        { name: 'Open for', value: formatOpenFor(closedAt - record.createdAt) },
      )
      .setFooter({ text: 'Thanks for reaching out' });
  }
  return sendDm(app, record.userId, embed, { components: kind === 'opened' ? null : components });
}

module.exports = {
  sendDm,
  sendModerationDm,
  moderationEmbed,
  MOD_ACTIONS,
  sendTicketDm,
  recordTimeout,
  timeoutCount,
  guildIconUrl,
  formatOpenFor,
};
