'use strict';

const { EmbedBuilder } = require('discord.js');
const { quoteLines } = require('../utils/embedStyle');
const { logEmoji } = require('./logEmojis');
const { resolveMemberName, nameWithMention } = require('./memberName');

// The house card for every log line:
//   * a lowercase title on top (Discord renders embed titles bold),
//   * one quoted body holding the member, the channel and what changed,
//   * no footer and no timestamp block - the time is a body line.
//
// Arabic first: the labels come from the catalog and the surface language is
// config.logging.language (default 'ar'). 'en' switches the same card to the
// English labels; nothing else changes.

const COLORS = Object.freeze({
  neutral: 0x2b2d31,
  success: 0x57f287,
  error: 0xed4245,
  warning: 0xfee75c,
});

const LABELS = Object.freeze({
  ar: {
    member: 'العضو',
    user: 'العضو',
    channel: 'الروم',
    by: 'بواسطة',
    reason: 'السبب',
    noReason: 'بدون سبب',
    time: 'الوقت',
    before: 'قبل',
    after: 'بعد',
    from: 'من',
    to: 'إلى',
    count: 'العدد',
    target: 'الهدف',
    role: 'الرتبة',
    duration: 'المدة',
    details: 'التفاصيل',
  },
  en: {
    member: 'member',
    user: 'user',
    channel: 'channel',
    by: 'by',
    reason: 'reason',
    noReason: 'no reason',
    time: 'time',
    before: 'before',
    after: 'after',
    from: 'from',
    to: 'to',
    count: 'count',
    target: 'target',
    role: 'role',
    duration: 'duration',
    details: 'details',
  },
});

function languageOf(app) {
  const lang = String(app?.config?.logging?.language || 'ar').toLowerCase();
  return lang === 'en' ? 'en' : 'ar';
}

function labelsFor(app) {
  return LABELS[languageOf(app)];
}

/** Lowercase latin titles; Arabic has no case, so it is returned unchanged. */
function lowercaseTitle(text) {
  return String(text || '').toLowerCase();
}

function titleFor(app, ev) {
  const lang = languageOf(app);
  const raw = lang === 'en' ? ev.label : ev.labelAr || ev.label;
  return lowercaseTitle(raw);
}

function colorFor(ev) {
  return COLORS[ev.color] ?? COLORS.neutral;
}

function clip(value, max = 900) {
  const text = value === undefined || value === null ? '' : String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * One change line: "**name**\n before → after" style, kept inside the quote.
 * `name` is a catalog label or a free string from the handler.
 */
function changeLines(changes) {
  const lines = [];
  for (const change of changes || []) {
    if (!change) continue;
    if (typeof change === 'string') {
      lines.push(change);
      continue;
    }
    if (change.before !== undefined || change.after !== undefined) {
      lines.push(
        `**${clip(change.name, 120)}** ${clip(change.before ?? '—', 400)} → ${clip(change.after ?? '—', 400)}`,
      );
    } else if (change.value !== undefined) {
      lines.push(`**${clip(change.name, 120)}** ${clip(change.value)}`);
    }
  }
  return lines;
}

/**
 * Build the card payload for one event.
 * ctx: { guild, member, user, channel, changes, reason, moderator, extra, count, files, thumbnail }
 */
async function buildCard(app, ev, ctx = {}) {
  const L = labelsFor(app);
  const guild = ctx.guild || null;
  const member = ctx.member || null;
  const user = ctx.user || member?.user || null;
  const lines = [];

  if (member || user) {
    const id = member?.id || user?.id;
    const name = await resolveMemberName(app, guild, member || user);
    lines.push(`**${L.member}** ${name ? `${name} ` : ''}<@${id}> (\`${id}\`)`);
  }
  if (ctx.channel) {
    const id = ctx.channel.id || ctx.channel;
    lines.push(`**${L.channel}** <#${id}>`);
  }
  if (ctx.target && (!member || ctx.target.id !== member.id)) {
    const id = ctx.target.id || ctx.target;
    const name = await resolveMemberName(app, guild, ctx.target);
    lines.push(`**${L.target}** ${nameWithMention(name, id)}`);
  }
  if (ctx.moderator) {
    const id = ctx.moderator.id || ctx.moderator;
    const name = await resolveMemberName(app, guild, ctx.moderator);
    lines.push(`**${L.by}** ${nameWithMention(name, id)}`);
  }
  for (const line of changeLines(ctx.changes)) lines.push(line);
  if (ctx.reason !== undefined) {
    lines.push(`**${L.reason}** ${ctx.reason ? clip(ctx.reason, 500) : L.noReason}`);
  }
  if (ctx.extra) lines.push(`**${L.details}** ${clip(ctx.extra, 500)}`);
  lines.push(`**${L.time}** <t:${Math.floor(Date.now() / 1000)}:F>`);

  const title = titleFor(app, ev);
  const emoji = await logEmoji(app?.client, guild, ev.emoji).catch(() => '');
  const embed = new EmbedBuilder().setColor(colorFor(ev)).setTitle(emoji ? `${emoji}${title}` : title);
  const quoted = quoteLines(lines);
  if (quoted) embed.addFields({ name: '\u200b', value: quoted });
  try {
    const thumb =
      ctx.thumbnail ||
      (member?.user?.displayAvatarURL
        ? member.user.displayAvatarURL({ size: 128, forceStatic: false })
        : user?.displayAvatarURL
          ? user.displayAvatarURL({ size: 128, forceStatic: false })
          : guild?.iconURL
            ? guild.iconURL({ extension: 'png', size: 128, dynamic: false })
            : null);
    if (thumb) embed.setThumbnail(thumb);
  } catch (_) {
    /* a thumbnail is cosmetic */
  }
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (Array.isArray(ctx.files) && ctx.files.length) payload.files = ctx.files;
  return payload;
}

module.exports = { buildCard, titleFor, lowercaseTitle, labelsFor, languageOf, COLORS, LABELS };
