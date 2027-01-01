'use strict';

const { MessageFlags } = require('discord.js');
const { logEmoji } = require('./logEmojis');
const { resolveMemberName, nameWithMention } = require('./memberName');
const { card, statRow, factRow, detailRow } = require('../ui/cardMessage');
const { personBanner } = require('../ui/personBanner');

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
    member: 'Member',
    user: 'Member',
    channel: 'Channel',
    by: 'By',
    reason: 'Reason',
    noReason: 'No reason given',
    time: 'Time',
    before: 'Before',
    after: 'After',
    from: 'From',
    to: 'To',
    count: 'Count',
    target: 'Target',
    role: 'Role',
    duration: 'Duration',
    details: 'Details',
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
  // The bot's own prose is English; config.logging.language can still force
  // 'ar' for a server that wants the Arabic card.
  const lang = String(app?.config?.logging?.language || 'en').toLowerCase();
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

// A shortcode that never resolved (":time:") is a name, not an emoji, and it
// reads as a defect to the member. Text that came from a person keeps its
// words and loses the shortcode; an emoji this build adds is either a resolved
// <:name:id> or nothing at all.
const SHORTCODE = /:[a-zA-Z0-9_~]{2,32}:/g;

function noShortcodes(text) {
  return String(text)
    .replace(SHORTCODE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Build the card payload for one event: the same card language as the economy
 * cards - the member's picture at real size, a title with the bot's emoji, the
 * member on the line under it, then one row per fact with the label on the
 * left and the value in a pill on the right. Never one run-together sentence.
 * ctx: { guild, member, user, channel, changes, reason, moderator, extra, count, files, thumbnail }
 */
async function buildCard(app, ev, ctx = {}) {
  const L = labelsFor(app);
  const guild = ctx.guild || null;
  const member = ctx.member || null;
  const user = ctx.user || member?.user || null;
  const rows = [];
  const notes = [];
  const mentions = [];

  if (member || user) {
    const id = member?.id || user?.id;
    const name = await resolveMemberName(app, guild, member || user);
    // The mention rides on the line under the title, where Discord renders it;
    // a mention inside a button label would only print its raw id.
    mentions.push(`<@${id}>`);
    rows.push([L.member, name || `<@${id}>`, 'member']);
  }
  if (ctx.channel) {
    const id = ctx.channel.id || ctx.channel;
    const name = ctx.channel.name ? `#${ctx.channel.name}` : `<#${id}>`;
    rows.push([L.channel, name, 'channel']);
    // The channel chip rides on the subject line beside the member: a mention
    // inside a button label would only print its raw id.
    mentions.push(`<#${id}>`);
  }
  if (ctx.target && (!member || ctx.target.id !== member.id)) {
    const id = ctx.target.id || ctx.target;
    const name = await resolveMemberName(app, guild, ctx.target);
    mentions.push(`<@${id}>`);
    rows.push([L.target, name || `<@${id}>`, 'member']);
  }
  if (ctx.moderator) {
    const id = ctx.moderator.id || ctx.moderator;
    const name = await resolveMemberName(app, guild, ctx.moderator);
    mentions.push(`<@${id}>`);
    rows.push([L.by, name || `<@${id}>`, 'team']);
  }
  for (const change of ctx.changes || []) {
    if (!change) continue;
    if (typeof change === 'string') {
      notes.push(noShortcodes(change));
      continue;
    }
    if (change.before !== undefined || change.after !== undefined) {
      rows.push([
        clip(change.name, 120),
        `${clip(change.before ?? '—', 400)} → ${clip(change.after ?? '—', 400)}`,
        null,
      ]);
    } else if (change.value !== undefined) {
      rows.push([clip(change.name, 120), noShortcodes(clip(change.value)), null]);
    }
  }
  if (ctx.count !== undefined && ctx.count !== null) rows.push([L.count, String(ctx.count), 'rank']);
  if (ctx.reason !== undefined) {
    rows.push([L.reason, ctx.reason ? noShortcodes(clip(ctx.reason, 500)) : L.noReason, 'reason']);
  }
  if (ctx.extra) notes.push(`${L.details}: ${noShortcodes(clip(ctx.extra, 500))}`);
  // The time is a Discord timestamp, so it renders in the reader's own clock.
  notes.push(`<t:${Math.floor(Date.now() / 1000)}:F>`);

  const title = titleFor(app, ev);
  const emoji = await logEmoji(app?.client, guild, ev.emoji).catch(() => '');
  const accent = colorFor(ev);
  // The person's picture: banner + avatar as one generated image. A line with
  // no member keeps its text only.
  const art =
    ctx.banner ||
    (ctx.thumbnail
      ? { url: ctx.thumbnail, files: [] }
      : await personBanner(member || user, { accent, name: `log-${Date.now().toString(36)}` }));
  const container = card({
    accent,
    avatar: art ? art.url : null,
    intro: mentions.length ? [...new Set(mentions)].join(' · ') : null,
    parts: [
      // What happened is the first row, not a heading floating over the card.
      statRow('Action', emoji ? `${emoji.trim()} ${title}` : title, { guild, field: 'status' }),
      ...rows.map(([label, value, field]) => factRow(label, value, { guild, field })),
      ...notes.filter(Boolean).map((note) => detailRow(note)),
    ],
  });
  const payload = { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  const files = [...((art && art.files) || []), ...(Array.isArray(ctx.files) ? ctx.files : [])];
  if (files.length) payload.files = files;
  return payload;
}

module.exports = {
  buildCard,
  titleFor,
  lowercaseTitle,
  labelsFor,
  languageOf,
  noShortcodes,
  COLORS,
  LABELS,
};
