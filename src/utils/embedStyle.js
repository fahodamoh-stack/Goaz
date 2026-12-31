'use strict';

const { EmbedBuilder } = require('discord.js');

// The owner's house style (the "rules" card): a quiet dark embed with the title
// on top, one short intro line, and every detail inside a blockquote list.
// Section headings are bold, each has its description under it, and sections
// are separated by a blank quoted line. The "> " prefix draws the left accent
// bar in Discord, so no image is needed.
const QUOTE_MAX = 1024;
const ZERO_WIDTH = '\u200b';

const LIMITS = Object.freeze({
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  footer: 2048,
  author: 256,
  total: 6000,
  embedsPerMessage: 10,
});

const VARIANTS = Object.freeze([
  'info',
  'success',
  'error',
  'warning',
  'moderation',
  'log',
  'ticket',
  'profile',
  'paginated',
]);

// Canonical neutral + restrained semantic color palette shared across the
// main bot, music system, and 777 economy subsystem. Discord's Embed API always
// renders a left accent bar; #2b2d31 is the closest neutral dark tone.
const COLORS = Object.freeze({
  neutral: 0x2b2d31,
  success: 0x57f287,
  error: 0xed4245,
  warning: 0xfee75c,
});

// Single place for the house identity. config.json -> "embedStyle" overrides
// any of these through configureEmbedStyle(config) at startup.
const DEFAULT_THEME = Object.freeze({
  branding: 'Glory',
  footer: '{branding}',
  colors: Object.freeze({
    info: COLORS.neutral,
    success: COLORS.success,
    error: COLORS.error,
    warning: COLORS.warning,
    moderation: COLORS.error,
    log: COLORS.neutral,
    ticket: COLORS.neutral,
    profile: COLORS.neutral,
    paginated: COLORS.neutral,
  }),
  emojis: Object.freeze({
    info: '',
    success: '',
    error: '',
    warning: '',
    moderation: '',
    log: '',
    ticket: '',
    profile: '',
    paginated: '',
  }),
});

const PAGE_SUFFIX_RESERVE = ' • Page 10/10'.length;

class EmbedLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmbedLimitError';
  }
}

function parseColor(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(0xffffff, Math.trunc(value)));
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return Number.parseInt(s.slice(1), 16);
  }
  return fallback;
}

function normalizeTheme(partial = {}, base = DEFAULT_THEME) {
  const src = partial && typeof partial === 'object' ? partial : {};
  const colors = { ...base.colors };
  if (src.colors && typeof src.colors === 'object') {
    for (const [key, value] of Object.entries(src.colors)) {
      const parsed = parseColor(value);
      if (parsed != null) colors[key] = parsed;
    }
  }
  const emojis = { ...base.emojis };
  if (src.emojis && typeof src.emojis === 'object') {
    for (const [key, value] of Object.entries(src.emojis)) {
      if (typeof value === 'string') emojis[key] = value;
    }
  }
  return {
    branding: typeof src.branding === 'string' ? src.branding : base.branding,
    footer: typeof src.footer === 'string' ? src.footer : base.footer,
    colors,
    emojis,
  };
}

let activeTheme = normalizeTheme({}, DEFAULT_THEME);

/** Load colors, footer, branding and emojis from config.json -> embedStyle. */
function configureEmbedStyle(config) {
  const partial = config && typeof config === 'object' && config.embedStyle ? config.embedStyle : {};
  activeTheme = normalizeTheme(partial, DEFAULT_THEME);
  return getTheme();
}

// A per-server theme, when a guild is in scope (see src/branding/context.js).
// The resolver is installed by createApp(); without it, the global theme stands.
let themeResolver = null;

/** @param {((guildId: string) => any) | null} fn */
function setThemeResolver(fn) {
  themeResolver = typeof fn === 'function' ? fn : null;
}

function getTheme() {
  if (themeResolver) {
    try {
      const { currentGuildId } = require('../branding/context');
      const guildId = currentGuildId();
      if (guildId) {
        const themed = themeResolver(guildId);
        if (themed) return normalizeTheme(themed, activeTheme);
      }
    } catch (_err) {
      // branding is not loaded in this build; the global theme is fine
    }
  }
  return normalizeTheme(activeTheme, DEFAULT_THEME);
}

/** Merge a partial theme over the active one (useful in tests). */
function setTheme(partial) {
  activeTheme = normalizeTheme(partial, activeTheme);
  return getTheme();
}

function resetTheme() {
  activeTheme = normalizeTheme({}, DEFAULT_THEME);
  return getTheme();
}

// Keep the raw serializer so restyling always starts from the real fields even
// after the global serialization hook below is installed.
const rawToJSON = EmbedBuilder.prototype.toJSON;

function quoteLines(items) {
  const body = (items || [])
    .filter(Boolean)
    .map((it) => (typeof it === 'string' ? it : `**${it.name}**\n${it.value}`))
    .join('\n');
  if (!body) return null;
  return `> ${body.split('\n').join('\n> ')}`.slice(0, QUOTE_MAX);
}

// The single quoted body that every house-styled embed carries. Blank quoted
// lines (">") are section gaps, so they count as quoted too.
function isQuoted(value) {
  const lines = String(value || '')
    .split('\n')
    .filter((l) => l.length);
  return lines.length > 0 && lines.every((l) => l === '>' || l.startsWith('> '));
}

function isHouseBody(data) {
  const fields = Array.isArray(data?.fields) ? data.fields : [];
  if (fields.length !== 1) return false;
  const field = fields[0];
  return field && (!field.name || field.name === ZERO_WIDTH) && isQuoted(field.value);
}

// Pure restyle on plain embed JSON: all fields become one quoted field, with
// the same names and values, and every other property is kept untouched.
// (Existing embeds keep this serializer until the owner approves migrating the
// whole bot to buildEmbeds() below.)
// Lowercase titles are the house style (the owner's reference card reads
// "rules", "welcome"). Acronyms and Arabic keep their case.
function normalizeEmbedTitle(title) {
  if (typeof title !== 'string' || !title) return title;
  const { normalizeTitle } = require('../ui/tokens');
  return normalizeTitle(title) || title;
}

function applyHouseStyleToData(data) {
  if (!data) return data;
  if (typeof data.title === 'string') {
    const title = normalizeEmbedTitle(data.title);
    if (title !== data.title) data = { ...data, title };
  }
  const fields = Array.isArray(data.fields) ? data.fields : [];
  if (!fields.length || isHouseBody(data)) return data;
  const items = fields
    .filter(Boolean)
    .map((f) => (f.name && f.name !== ZERO_WIDTH ? { name: f.name, value: f.value } : f.value));
  const quoted = quoteLines(items);
  if (!quoted) return data;
  return { ...data, fields: [{ name: ZERO_WIDTH, value: quoted }] };
}

/**
 * Restyle an already-built embed: its fields become one quoted body with the
 * same names and values. Title, description, color, footer, thumbnail, image,
 * author, timestamp and url are kept, so nothing shown before disappears.
 */
function applyHouseStyle(embed) {
  if (!embed) return embed;
  let data;
  try {
    data = typeof embed.toJSON === 'function' ? rawToJSON.apply(embed) : embed;
  } catch (_) {
    return embed;
  }
  const styled = applyHouseStyleToData(data);
  if (styled === data) return embed;
  try {
    return new EmbedBuilder(styled);
  } catch (_) {
    return embed;
  }
}

// ----- variant card builder (house style, limit-aware) ---------------------

function variantName(variant) {
  const name = String(variant || '').toLowerCase();
  if (!VARIANTS.includes(name)) {
    throw new EmbedLimitError(`unknown embed variant "${variant}" (expected one of: ${VARIANTS.join(', ')})`);
  }
  return name;
}

function resolveFooterText(theme, specFooter) {
  const base = String(theme.footer || '')
    .replace(/\{branding\}/g, String(theme.branding || ''))
    .trim();
  const extra = specFooter == null ? '' : String(specFooter).trim();
  if (extra && base && extra !== base) return `${extra} • ${base}`;
  return extra || base;
}

function variantTitle(variant, spec, theme) {
  if (spec.title == null || spec.title === '') return '';
  const raw = String(spec.title);
  const custom = Object.prototype.hasOwnProperty.call(spec, 'emoji') ? spec.emoji : theme.emojis?.[variant];
  const emoji = custom == null ? '' : String(custom).trim();
  const title = emoji && !raw.startsWith(emoji) ? `${emoji} ${raw}` : raw;
  if (title.length > LIMITS.title) {
    throw new EmbedLimitError(`embed title is ${title.length} chars; Discord allows ${LIMITS.title}`);
  }
  return title;
}

// Normalises sections/fields to [{ heading, lines }]. Accepts strings, field
// objects ({ name, value }) and section objects ({ heading, text }).
function normalizeSections(spec) {
  const sections = [];
  const add = (raw) => {
    if (raw == null) return;
    if (typeof raw === 'string') {
      const lines = raw.split('\n');
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      if (lines.length) sections.push({ heading: '', lines });
      return;
    }
    const heading = raw.heading ?? raw.name ?? '';
    const label = raw.label ?? '';
    const body = raw.text ?? raw.value ?? '';
    const lines = [];
    if (heading !== '' && heading != null) lines.push(`**${String(heading)}**`);
    // A label with no heading is an inline bold lead: "**welcome** @day".
    if (!heading && label) {
      const text = Array.isArray(body) ? body.join('\n') : String(body ?? '');
      const [first, ...rest] = text.split('\n');
      lines.push(first !== '' ? `**${String(label)}** ${first}` : `**${String(label)}**`);
      for (const line of rest) lines.push(line);
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      if (lines.length) sections.push({ heading: '', lines });
      return;
    }
    if (Array.isArray(body)) {
      for (const item of body) {
        if (item == null) continue;
        for (const line of String(item).split('\n')) lines.push(line);
      }
    } else if (body != null) {
      for (const line of String(body).split('\n')) lines.push(line);
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (lines.length) sections.push({ heading: String(heading || ''), lines });
  };
  if (Array.isArray(spec.sections)) spec.sections.forEach(add);
  if (Array.isArray(spec.fields)) spec.fields.forEach(add);
  return sections;
}

function quoteRenderLine(line) {
  const text = String(line ?? '');
  return text.length ? `> ${text}` : '>';
}

// Wraps one long line without dropping any text. Splits after a space when one
// is close enough, otherwise at the hard character limit.
function wrapLine(text, maxText) {
  const s = String(text ?? '');
  if (s.length <= maxText) return [s];
  const out = [];
  let rest = s;
  while (rest.length > maxText) {
    let cut = rest.lastIndexOf(' ', maxText);
    if (cut <= 0) cut = maxText;
    else cut += 1;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length) out.push(rest);
  return out;
}

// Splits the body into quoted pages that each fit one field (<= maxBody chars),
// with a blank quoted line between sections and none at the start/end of a page.
function packBodyPages(sections, maxBody) {
  if (!sections.length) return [''];
  const maxText = maxBody - 2; // room for "> "
  if (maxText < 1) throw new EmbedLimitError('embed header/footer leave no room for the body');
  const pages = [];
  let page = [];
  let pageLen = 0;
  const flush = () => {
    if (page.length) {
      pages.push(page.join('\n'));
      page = [];
      pageLen = 0;
    }
  };
  sections.forEach((section) => {
    for (const rawLine of section.lines) {
      const pieces = wrapLine(rawLine, maxText);
      for (const piece of pieces) {
        const unit = quoteRenderLine(piece);
        const lineCost = (page.length ? 1 : 0) + unit.length;
        if (pageLen + lineCost > maxBody) flush();
        pageLen += (page.length ? 1 : 0) + unit.length;
        page.push(unit);
      }
    }
  });
  flush();
  return pages.length ? pages : [''];
}

function embedCharCount(data) {
  let total = 0;
  if (data.title) total += String(data.title).length;
  if (data.description) total += String(data.description).length;
  for (const field of data.fields || []) {
    total += String(field.name || '').length + String(field.value || '').length;
  }
  if (data.footer?.text) total += String(data.footer.text).length;
  if (data.author?.name) total += String(data.author.name).length;
  return total;
}

// Plain JSON size of the serialized embed, counted the way Discord does.
function serializedEmbedSize(embed) {
  const data = typeof embed === 'string' ? JSON.parse(embed) : embed;
  return embedCharCount(data);
}

/**
 * Build one or more house-style embeds for a variant. Long bodies are split
 * into extra embeds (page indicator in the footer) instead of being truncated.
 * Header fields that exceed Discord's own limits throw EmbedLimitError.
 */
function buildEmbeds(variant, spec = {}, theme = null) {
  const name = variantName(variant);
  const th = theme ? normalizeTheme(theme, DEFAULT_THEME) : getTheme();
  const input = spec && typeof spec === 'object' ? spec : {};
  const title = variantTitle(name, input, th);
  const intro = input.intro ?? input.description ?? '';
  const description = intro == null ? '' : String(intro);
  if (description.length > LIMITS.description) {
    throw new EmbedLimitError(`embed intro is ${description.length} chars; Discord allows ${LIMITS.description}`);
  }
  const baseFooter = resolveFooterText(th, input.footer);
  if (baseFooter.length + PAGE_SUFFIX_RESERVE > LIMITS.footer) {
    throw new EmbedLimitError(`embed footer is ${baseFooter.length} chars; Discord allows ${LIMITS.footer}`);
  }
  let author = null;
  if (input.author) {
    const raw = typeof input.author === 'string' ? { name: input.author } : input.author;
    author = { name: String(raw.name || '') };
    if (raw.iconURL) author.iconURL = String(raw.iconURL);
    if (raw.url) author.url = String(raw.url);
    if (author.name.length > LIMITS.author) {
      throw new EmbedLimitError(`embed author is ${author.name.length} chars; Discord allows ${LIMITS.author}`);
    }
  }
  const sections = normalizeSections(input);
  const worstOverhead =
    title.length +
    description.length +
    baseFooter.length +
    PAGE_SUFFIX_RESERVE +
    ZERO_WIDTH.length +
    (author ? author.name.length : 0);
  if (sections.length && worstOverhead + 6 > LIMITS.total) {
    throw new EmbedLimitError('embed header and footer leave no room for the body');
  }
  if (!sections.length && worstOverhead > LIMITS.total) {
    throw new EmbedLimitError('embed header and footer exceed the Discord 6000-character total');
  }
  const maxBody = Math.min(LIMITS.fieldValue, LIMITS.total - worstOverhead);
  const pages = sections.length ? packBodyPages(sections, maxBody) : [''];
  if (pages.length > LIMITS.embedsPerMessage) {
    throw new EmbedLimitError(
      `content needs ${pages.length} embeds; Discord allows ${LIMITS.embedsPerMessage} embeds per message`,
    );
  }

  const variantColor = th.colors[name] ?? th.colors.info ?? DEFAULT_THEME.colors.info;
  const color = parseColor(input.color, variantColor);
  const showPage = pages.length > 1 || name === 'paginated';
  const stampInput = input.timestamp === undefined ? name === 'log' : input.timestamp;

  const embeds = pages.map((body, index) => {
    const embed = new EmbedBuilder().setColor(color);
    if (title) embed.setTitle(title);
    if (index === 0 && description) embed.setDescription(description);
    if (body) embed.addFields({ name: ZERO_WIDTH, value: body });
    const footerParts = [];
    if (baseFooter) footerParts.push(baseFooter);
    if (showPage) footerParts.push(`Page ${index + 1}/${pages.length}`);
    const footerText = footerParts.join(' • ');
    if (footerText.length > LIMITS.footer) {
      throw new EmbedLimitError(`embed footer is ${footerText.length} chars; Discord allows ${LIMITS.footer}`);
    }
    if (footerText) embed.setFooter({ text: footerText });
    if (stampInput) {
      const date = stampInput === true ? new Date() : new Date(stampInput);
      if (!Number.isNaN(date.getTime())) embed.setTimestamp(date);
    }
    if (input.thumbnail) embed.setThumbnail(String(input.thumbnail));
    if (input.image) embed.setImage(String(input.image));
    if (author) embed.setAuthor(author);
    if (input.url) embed.setURL(String(input.url));

    const data = rawToJSON.call(embed);
    const bodyLen = body ? body.length : 0;
    if (bodyLen > LIMITS.fieldValue) {
      throw new EmbedLimitError(`embed body is ${bodyLen} chars; Discord allows ${LIMITS.fieldValue} per field`);
    }
    const total = embedCharCount(data);
    if (total > LIMITS.total) {
      throw new EmbedLimitError(`embed is ${total} chars; Discord allows ${LIMITS.total} per embed`);
    }
    return embed;
  });
  return embeds;
}

/** Single-embed variant: throws instead of silently dropping extra pages. */
function buildEmbed(variant, spec = {}, theme = null) {
  const embeds = buildEmbeds(variant, spec, theme);
  if (embeds.length !== 1) {
    throw new EmbedLimitError(`content needs ${embeds.length} embeds; use buildEmbeds() to send every page`);
  }
  return embeds[0];
}

/** Ready-to-send payload for a variant card. */
function buildPayload(variant, spec = {}, theme = null) {
  return { embeds: buildEmbeds(variant, spec, theme) };
}

/** Build the owner's card from scratch (single embed; throws if it overflows). */
function houseEmbed({ title, description, items = [], color = null, footer = null, thumbnail = null } = {}) {
  return buildEmbed('info', { title, intro: description, fields: items, color, footer, thumbnail }, getTheme());
}

/**
 * Build the owner's card shape from scratch: a lowercase bold title, one quoted
 * body, and no footer. Sections render as a lowercase bold heading followed by
 * their lines, with one blank quoted line between sections. Long bodies throw
 * EmbedLimitError instead of being truncated.
 */
function cardEmbed({ title = '', body = null, sections = [], color = null, thumbnail = null, image = null } = {}) {
  const th = getTheme();
  const embed = new EmbedBuilder().setColor(parseColor(color, th.colors.info));
  const heading = String(title || '')
    .trim()
    .toLowerCase();
  if (heading) {
    if (heading.length + 4 > LIMITS.title) {
      throw new EmbedLimitError(`card title is ${heading.length} chars; Discord allows ${LIMITS.title} including **`);
    }
    embed.setTitle(`**${heading}**`);
  }

  const lines = [];
  const pushText = (value) => {
    if (value == null) return;
    for (const line of String(value).split('\n')) lines.push(line);
  };
  pushText(body);
  for (const raw of sections || []) {
    if (!raw) continue;
    const section = typeof raw === 'string' ? { lines: [raw] } : raw;
    const block = [];
    if (section.heading) block.push(`**${String(section.heading).trim().toLowerCase()}**`);
    const content = section.lines ?? section.text ?? section.body;
    if (Array.isArray(content)) {
      for (const line of content) for (const piece of String(line).split('\n')) block.push(piece);
    } else if (content != null) {
      for (const piece of String(content).split('\n')) block.push(piece);
    }
    if (!block.length) continue;
    if (lines.length) lines.push('');
    lines.push(...block);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();

  if (lines.length) {
    const quoted = quoteLines([lines.join('\n')]);
    if (quoted && quoted.length > LIMITS.fieldValue) {
      throw new EmbedLimitError(`card body is ${quoted.length} chars; Discord allows ${LIMITS.fieldValue}`);
    }
    if (quoted) embed.addFields({ name: ZERO_WIDTH, value: quoted });
  }
  if (thumbnail) embed.setThumbnail(String(thumbnail));
  if (image) embed.setImage(String(image));
  return embed;
}

/** Ready-to-send payload for one card. */
function cardPayload(spec = {}) {
  return { embeds: [cardEmbed(spec)], allowedMentions: { parse: [] } };
}

/**
 * Make the house style the default for every EmbedBuilder in the process:
 * discord.js serializes embeds through toJSON() right before sending (channel
 * send, replies, interactions, edits, DMs, webhooks), so folding the fields
 * there covers every embed the bot sends — existing and future ones — without
 * touching message text, colors, titles or other embed parts.
 */
function installEmbedStyle() {
  if (installEmbedStyle.installed) return;
  installEmbedStyle.installed = true;
  EmbedBuilder.prototype.toJSON = function houseStyledToJSON(...args) {
    return applyHouseStyleToData(rawToJSON.apply(this, args));
  };
}

/** Truncate text safely without exceeding a Discord character limit. */
function truncateText(text, max) {
  const value = String(text ?? '');
  if (!Number.isFinite(max) || max <= 0) return '';
  if (value.length <= max) return value;
  return max === 1 ? '…' : `${value.slice(0, max - 1)}…`;
}

/** Build a lightweight standard embed using the active neutral theme. */
function createStandardEmbed({
  title = null,
  description = null,
  variant = 'info',
  footer = null,
  timestamp = false,
} = {}) {
  const th = getTheme();
  const key = VARIANTS.includes(variant) ? variant : 'info';
  const color = th.colors[key] ?? COLORS.neutral;
  const embed = new EmbedBuilder().setColor(color);
  if (title !== null && title !== undefined && String(title).trim()) {
    embed.setTitle(truncateText(String(title).trim(), LIMITS.title));
  }
  if (description !== null && description !== undefined && String(description).trim()) {
    embed.setDescription(truncateText(String(description).trim(), LIMITS.description));
  }
  const footerText = footer === false ? '' : resolveFooterText(th, footer);
  if (footerText) embed.setFooter({ text: truncateText(footerText, LIMITS.footer) });
  if (timestamp) embed.setTimestamp(timestamp === true ? new Date() : new Date(timestamp));
  return embed;
}

function infoEmbed(description, title = null, options = {}) {
  return createStandardEmbed({ ...options, title, description, variant: 'info' });
}

function successEmbed(description, title = 'Completed', options = {}) {
  return createStandardEmbed({ ...options, title, description, variant: 'success' });
}

function errorEmbed(description, title = 'Error', options = {}) {
  return createStandardEmbed({ ...options, title, description, variant: 'error' });
}

function warningEmbed(description, title = 'Warning', options = {}) {
  return createStandardEmbed({ ...options, title, description, variant: 'warning' });
}

installEmbedStyle();

module.exports = {
  quoteLines,
  houseEmbed,
  cardEmbed,
  cardPayload,
  applyHouseStyle,
  applyHouseStyleToData,
  installEmbedStyle,
  // theme + variants + limit-aware builder
  COLORS,
  LIMITS,
  VARIANTS,
  DEFAULT_THEME,
  EmbedLimitError,
  configureEmbedStyle,
  setThemeResolver,
  getTheme,
  setTheme,
  resetTheme,
  parseColor,
  truncateText,
  createStandardEmbed,
  infoEmbed,
  successEmbed,
  errorEmbed,
  warningEmbed,
  buildEmbed,
  buildEmbeds,
  buildPayload,
  embedCharCount,
  serializedEmbedSize,
};
