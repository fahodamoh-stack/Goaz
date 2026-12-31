'use strict';

// The one card builder every user-facing embed goes through.
//
// The house card, taken from the owner's reference screenshot:
//
//   title                      (lowercase, bold - the embed title)
//   one intro line             (the description)
//   > **section**              (one quoted body block; sections sit tight,
//   > short line under it       no blank quoted line between them)
//
// A section with `label` and no `heading` renders as an inline bold lead
// ("**welcome** @day"); a section with `heading` renders the bold heading on its
// own line with the description under it. No footer unless it carries
// information, no timestamp outside log cards, no decorative emoji.

const { buildEmbed, buildEmbeds, buildPayload, getTheme } = require('../utils/embedStyle');
const { ContainerBuilder, EmbedBuilder, MessageFlags, SeparatorBuilder, TextDisplayBuilder } = require('discord.js');
const {
  COLORS,
  LIMITS,
  SEPARATORS,
  colorFor,
  normalizeTitle,
  normalizeBody,
  titleWith,
  metaLine,
  clamp,
} = require('./tokens');

const VARIANTS = Object.freeze(['info', 'success', 'warning', 'error', 'log', 'moderation', 'ticket', 'profile']);

function variantOf(variant) {
  const key = String(variant || 'info').toLowerCase();
  if (key === 'danger') return 'error';
  if (key === 'list' || key === 'paginated') return 'info';
  if (!VARIANTS.includes(key)) throw new Error(`unknown card variant "${variant}"`);
  return key;
}

// Normalises the caller's spec into embedStyle's shape.
// The design system's own theme: no branding footer on ordinary cards, so a
// footer only appears when it carries information ("Requested by X").
function theme() {
  return { ...getTheme(), footer: '' };
}

// Status cards always carry a title: the same word for the same status
// everywhere, so a failure reads as a failure at a glance.
const DEFAULT_TITLES = Object.freeze({ success: 'Done', warning: 'Warning', error: 'Error' });

function specFor(variant, spec = {}) {
  const input = spec && typeof spec === 'object' ? spec : {};
  const fallbackTitle = DEFAULT_TITLES[variant] || '';
  const title = input.title == null ? fallbackTitle : titleWith(input.title, input.qualifier);
  const intro = input.intro == null ? (input.description == null ? '' : input.description) : input.intro;
  const sections = [];
  if (Array.isArray(input.sections)) sections.push(...input.sections);
  if (Array.isArray(input.fields)) sections.push(...input.fields);
  if (typeof input.body === 'string' && input.body.trim()) sections.push(input.body);
  const footer = input.footer == null ? '' : String(input.footer).trim();
  return {
    title: normalizeTitle(title),
    intro: normalizeBody(intro),
    sections: sections.map((s) => (typeof s === 'string' ? normalizeBody(s) : s)),
    color: input.color == null ? colorFor(variant) : input.color,
    footer,
    thumbnail: input.thumbnail || null,
    image: input.image || null,
    author: input.author || null,
    url: input.url || null,
    // Timestamps belong on audit/log cards only, never on ordinary replies.
    timestamp: input.timestamp === undefined ? variant === 'log' : input.timestamp,
  };
}

/** Every embed needed for this card (long bodies are paged, never truncated). */
function card(variant, spec) {
  const v = variantOf(variant);
  return buildEmbeds(v, specFor(v, spec), theme());
}

/**
 * The same house card as a Components V2 panel, for the cards that carry a
 * filter row: the pills sit across the TOP, then the title, the one intro line
 * and the quoted body underneath - the layout in the owner's reference, which a
 * plain embed cannot do because Discord always draws buttons below an embed.
 *
 * Returns a message payload: { flags, components, allowedMentions }.
 */
function panel({ title, intro = '', sections = [], filterRows = [], accent = null, footer = '' } = {}) {
  const container = new ContainerBuilder().setAccentColor(accent == null ? colorFor('info') : accent);
  for (const row of filterRows) if (row) container.addActionRowComponents(row);
  const head = [];
  if (title) head.push(`### ${normalizeTitle(title)}`);
  if (intro) head.push(normalizeBody(intro));
  if (head.length) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(head.join('\n')));
  const body = [];
  for (const section of sections) {
    if (!section) continue;
    if (section.heading) body.push(`**${normalizeTitle(section.heading)}**`);
    if (section.text) body.push(normalizeBody(section.text));
  }
  if (body.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body.map((l) => `> ${l}`).join('\n')));
  }
  if (footer) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${normalizeBody(footer)}`));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

/** A single-embed card. Throws instead of silently dropping a second page. */
function single(variant, spec) {
  return buildEmbed(variantOf(variant), specFor(variantOf(variant), spec), theme());
}

/** Ready-to-send payload: { embeds: [...] }. */
function payload(variant, spec) {
  return buildPayload(variantOf(variant), specFor(variantOf(variant), spec), theme());
}

const info = (spec) => card('info', spec);
const success = (spec) => card('success', spec);
const warning = (spec) => card('warning', spec);
const error = (spec) => card('error', spec);

/** "Title — qualifier" with the standard separator. */
const titled = (title, qualifier) => titleWith(title, qualifier);

/** "Page 2/5 • 12 tracks". */
const meta = (parts) => metaLine(parts);

/** A list card: one bullet per entry, with an explicit empty state. */
function list({ title, qualifier, items = [], empty = 'Nothing to show.', ...rest } = {}) {
  const lines = (items || []).filter(Boolean).map((item) => String(item));
  const body = lines.length ? lines.join('\n') : empty;
  return card('info', { title, qualifier, intro: rest.intro, body, footer: rest.footer, thumbnail: rest.thumbnail });
}

/** The standard muted note used under a card body (limits, hints, next steps). */
function note(text) {
  return clamp(normalizeBody(text), LIMITS.fieldValue);
}

/**
 * A long-form card: the body lives in the description instead of a quoted
 * field, for content that must stay in one block (the rules card). Discord
 * caps a description at 4096 characters; longer bodies throw.
 */
function longform({ title, intro = '', body = '', color = null, footer = '' } = {}) {
  const head = normalizeBody(intro);
  const rest = normalizeBody(body);
  const description = rest ? (head ? `${head}\n\n${rest}` : rest) : head;
  const embed = new EmbedBuilder()
    .setColor(color == null ? colorFor('info') : color)
    .setDescription(clamp(description, LIMITS.description));
  const cleanTitle = title == null ? '' : normalizeTitle(title);
  if (cleanTitle) embed.setTitle(cleanTitle);
  if (footer) embed.setFooter({ text: clamp(String(footer), LIMITS.footer) });
  return embed;
}

module.exports = {
  VARIANTS,
  COLORS,
  LIMITS,
  SEPARATORS,
  variantOf,
  specFor,
  card,
  single,
  panel,
  payload,
  info,
  success,
  warning,
  error,
  list,
  titled,
  meta,
  note,
  longform,
  theme,
  getTheme,
};
