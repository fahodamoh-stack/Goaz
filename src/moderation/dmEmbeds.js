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

async function sendDm(app, userId, embed, { components = null } = {}) {
  try {
    const user = app.client.users.cache.get(userId) || (await app.client.users.fetch(userId).catch(() => null));
    if (!user || typeof user.createDM !== 'function') return false;
    const dm = await user.createDM().catch(() => null);
    if (!dm || typeof dm.send !== 'function') return false;
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };
    if (Array.isArray(components) && components.length) payload.components = components;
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
  warn: { key: 'caution', title: 'إنذار', verb: 'اتاخد إنذار' },
  timeout: { key: 'tvWaiting', title: 'تايم أوت', verb: 'اتاخد تايم أوت' },
  kick: { key: 'tvKick', title: 'طرد', verb: 'اتطرد' },
  ban: { key: 'tvBlock', title: 'حظر', verb: 'اتحظر' },
  softban: { key: 'tvBlock', title: 'سوفت بان', verb: 'اتعمله سوفت بان' },
  unwarn: { key: 'check', title: 'شيل إنذار', verb: 'اتشال منه إنذار' },
  warnall: { key: 'tvDelete', title: 'مسح الإنذارات', verb: 'إنذاراته اتشالت' },
  untimeout: { key: 'tvTrusted', title: 'شيل التايم أوت', verb: 'التايم أوت بتاعه اتشال' },
  unban: { key: 'tvUnblock', title: 'فك الحظر', verb: 'الحظر اتفك عنه' },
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
  const why = reason && String(reason).trim() ? String(reason).trim() : 'مفيش سبب مكتوب';
  const lines = [`${action.verb} <@${userId}> في **${server}**`, `**السبب:** ${why}`];
  if (kind === 'warn' || kind === 'unwarn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    lines.push(`**عدد الإنذارات:** ${count}`);
  }
  if (kind === 'timeout') {
    if (durationMs) lines.push(`**المدة:** ${formatOpenFor(durationMs)}`);
    lines.push(`**مرات التايم أوت:** ${timeoutCount(app, guild.id, userId)}`);
  }
  if ((kind === 'ban' || kind === 'softban') && durationMs) lines.push(`**المدة:** ${formatOpenFor(durationMs)}`);
  return styledEmbed(guild, actionTitle(app, action.key, action.title)).setDescription(lines.join('\n'));
}

async function sendModerationDm(app, { guild, member, user, kind, reason, total, durationMs }) {
  const userId = (member && member.id) || (user && user.id) || null;
  if (!userId || !guild) return false;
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
  return type === 'support' ? 'مساعده' : type === 'partner' ? 'شراكة' : 'شراء بوت';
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
      .setDescription([`تذكرتك في **${server}** اتفتحت.`, 'فريق الدعم هيرد جوه روم التذكرة.'].join('\n'))
      .addFields(
        { name: 'السيرفر', value: server },
        { name: 'النوع', value: type },
        { name: 'الروم', value: `<#${record.channelId}>` },
        { name: 'اتفتحت', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
      )
      .setFooter({ text: 'You will be notified here when the ticket is closed' });
  } else {
    const closedAt = record.closedAt || Date.now();
    embed = styledEmbed(guild, `Ticket #${num} Closed`)
      .setDescription(`تذكرتك في **${server}** اتقفلت.`)
      .addFields(
        { name: 'السيرفر', value: server },
        { name: 'النوع', value: type },
        { name: 'اتفتحت', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
        { name: 'اتقفلت', value: `<t:${Math.floor(closedAt / 1000)}:F>` },
        { name: 'قفلها', value: closedBy ? `<@${closedBy}>` : 'النظام' },
        { name: 'مفتوحة من', value: formatOpenFor(closedAt - record.createdAt) },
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
