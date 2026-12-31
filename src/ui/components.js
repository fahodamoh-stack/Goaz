'use strict';

// Shared interactive components: one label style, one ordering, one customId
// scheme, and one place that knows how to disable a row when a menu expires.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const { LIMITS, COPY, clamp, normalizeTitle } = require('./tokens');

// Label convention: short, sentence case, no decorative emoji. A caller may
// still pass an application emoji (an id or { id }) where it carries meaning.
function normalizeLabel(label, max = LIMITS.buttonLabel) {
  // Short, lower-case, no doubled spaces, no trailing punctuation: a pill label.
  const text = normalizeTitle(label, max)
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*[:·—]\s*$/, '');
  return text || 'action';
}

// ----- pill emoji ----------------------------------------------------------

// One resolver, wired once at startup (src/app.js) to the bot's own emoji maps.
// It takes an id and returns "<:name:id>" / "<a:name:id>", or null when the id
// is unknown - the pill then renders as plain text rather than a broken token.
let emojiResolver = () => null;

function configureEmojiResolver(fn) {
  emojiResolver = typeof fn === 'function' ? fn : () => null;
}

const UNICODE_EMOJI_RE = /^[^\w\s:<>]+$/u;

/**
 * Turn a pill's `emoji` into something a ButtonBuilder accepts, or null.
 * Accepts: a unicode emoji ("⚠️"), an application emoji id ("158351..."),
 * a key the resolver knows ("ban"), or { id, name, animated }.
 */
function resolvePillEmoji(input) {
  if (input == null || input === '') return null;
  if (typeof input === 'object') {
    if (input.id && input.name) return { id: String(input.id), name: String(input.name) };
    if (input.id) {
      const text = emojiResolver(String(input.id));
      return text ? { id: String(input.id), name: emojiName(text), animated: text.startsWith('<a:') } : null;
    }
    return null;
  }
  const raw = String(input).trim();
  if (!raw) return null;
  if (/^\d{15,25}$/.test(raw)) {
    const text = emojiResolver(raw);
    return text ? { id: raw, name: emojiName(text), animated: text.startsWith('<a:') } : null;
  }
  if (UNICODE_EMOJI_RE.test(raw)) return raw;
  // A key: let the resolver map it to an id, then to text.
  const text = emojiResolver(raw);
  if (!text) return null;
  const id = /:(\d+)>$/.exec(text);
  return id ? { id: id[1], name: emojiName(text), animated: text.startsWith('<a:') } : null;
}

function emojiName(text) {
  const match = /^<a?:([^:]+):\d+>$/.exec(String(text || ''));
  return match ? match[1] : 'emoji';
}

function button({ id, label, style = ButtonStyle.Secondary, emoji = null, disabled = false, url = null }) {
  const built = new ButtonBuilder().setStyle(style);
  if (url) {
    built.setURL(String(url));
  } else {
    built.setCustomId(String(id));
  }
  built.setLabel(normalizeLabel(label));
  if (emoji) built.setEmoji(emoji);
  if (disabled) built.setDisabled(true);
  return built;
}

function row(...components) {
  const items = components.flat().filter(Boolean).slice(0, LIMITS.buttonsPerRow);
  if (!items.length) return null;
  return new ActionRowBuilder().addComponents(...items);
}

// ----- standard control sets ------------------------------------------------

// A destructive action always asks first, with the same two buttons and the
// same order (confirm left, cancel right).
function confirmRow({ id, ownerId = null, confirmLabel = 'Confirm', cancelLabel = 'Cancel' }) {
  const base = ownerId ? `${id}:${ownerId}` : String(id);
  return row(
    button({ id: `${base}:yes`, label: confirmLabel, style: ButtonStyle.Primary }),
    button({ id: `${base}:no`, label: cancelLabel, style: ButtonStyle.Secondary }),
  );
}

// Pagination: previous, page indicator, next, close. Out-of-range buttons are
// disabled rather than hidden, so the row never reflows between pages.
function paginationRow({ id, ownerId = null, page = 1, pages = 1, close = true }) {
  const base = ownerId ? `${id}:${ownerId}` : String(id);
  const safePages = Math.max(1, Number(pages) || 1);
  const safePage = Math.min(Math.max(1, Number(page) || 1), safePages);
  const parts = [
    button({ id: `${base}:prev`, label: 'Previous', style: ButtonStyle.Secondary, disabled: safePage <= 1 }),
    button({
      id: `${base}:page`,
      label: `Page ${safePage}/${safePages}`,
      style: ButtonStyle.Secondary,
      disabled: true,
    }),
    button({ id: `${base}:next`, label: 'Next', style: ButtonStyle.Secondary, disabled: safePage >= safePages }),
  ];
  if (close) parts.push(button({ id: `${base}:close`, label: 'Close', style: ButtonStyle.Secondary }));
  return row(parts);
}

function closeRow({ id, ownerId = null, label = 'Close' }) {
  const base = ownerId ? `${id}:${ownerId}` : String(id);
  return row(button({ id: `${base}:close`, label, style: ButtonStyle.Secondary }));
}

// A select menu with the shared option shape: label, short description, value.
function selectMenu({ id, placeholder = 'Choose an option', options = [], min = 1, max = 1, disabled = false }) {
  const menu = new StringSelectMenuBuilder().setCustomId(String(id)).setPlaceholder(clamp(placeholder, 150));
  const opts = (options || [])
    .filter((o) => o && o.value !== undefined)
    .slice(0, LIMITS.selectOptions)
    .map((o) => {
      const option = { label: normalizeLabel(o.label ?? String(o.value), LIMITS.selectLabel), value: String(o.value) };
      if (o.description) option.description = clamp(o.description, LIMITS.selectDescription);
      if (o.emoji) option.emoji = o.emoji;
      if (o.default) option.default = true;
      return option;
    });
  if (opts.length) menu.addOptions(opts);
  menu.setMinValues(Math.min(Math.max(0, min), Math.max(1, opts.length)));
  menu.setMaxValues(Math.min(Math.max(1, max), Math.max(1, opts.length)));
  if (disabled) menu.setDisabled(true);
  return new ActionRowBuilder().addComponents(menu);
}

// A filter/tab row, the shape of the owner's reference: one row of pill
// buttons across the top of a card, one of them active, then the content below.
// Discord draws the pills; the active one is the primary button and the rest are
// secondary, which is the closest honest equivalent to the reference's
// highlighted pill (Discord has no custom radius or border on buttons).
// `count` appends a bare number to the label, like "needs a reason 3".
function filterRow({ id, ownerId = null, options = [], active = null, perRow = LIMITS.buttonsPerRow }) {
  const base = ownerId ? `${id}:${ownerId}` : String(id);
  const buttons = (options || [])
    .filter((o) => o && o.value !== undefined)
    .map((o) =>
      button({
        id: `${base}:${o.value}`,
        // The count rides tight on the label: "warns 3".
        label: o.count == null ? String(o.label ?? o.value) : `${o.label ?? o.value} ${o.count}`,
        style: active != null && String(o.value) === String(active) ? ButtonStyle.Primary : ButtonStyle.Secondary,
        emoji: resolvePillEmoji(o.emoji),
      }),
    );
  const rows = [];
  const size = Math.max(1, Math.min(LIMITS.buttonsPerRow, Number(perRow) || LIMITS.buttonsPerRow));
  for (let i = 0; i < buttons.length; i += size) rows.push(row(buttons.slice(i, i + size)));
  return rows.filter(Boolean);
}

// Reads back what a filter click means: { ownerId, value } or null.
function parseFilterId(customId, id) {
  const parts = String(customId || '').split(':');
  if (parts[0] !== String(id)) return null;
  if (parts.length === 2) return { ownerId: null, value: parts[1] };
  if (parts.length === 3) return { ownerId: parts[1], value: parts[2] };
  return null;
}

// ----- lifecycle -----------------------------------------------------------

/** True when this component belongs to someone else (owner id is optional). */
function isForeignOwner(interaction, ownerId) {
  return Boolean(ownerId) && String(interaction?.user?.id) !== String(ownerId);
}

/** The same row with every component disabled, for a timed-out menu. */
function disableRow(actionRow) {
  if (!actionRow) return actionRow;
  const disabled = actionRow.components.map((c) => ButtonBuilder.from(c).setDisabled(true));
  return new ActionRowBuilder().addComponents(disabled);
}

function disableRows(rows) {
  return (rows || []).filter(Boolean).map((r) => disableRow(r));
}

/** The standard "this menu expired" note, plus disabled controls. */
function expiredPayload(rows = []) {
  const disabled = disableRows(rows);
  return disabled.length ? { content: COPY.expired, components: disabled } : { content: COPY.expired };
}

module.exports = {
  normalizeLabel,
  configureEmojiResolver,
  resolvePillEmoji,
  button,
  row,
  confirmRow,
  paginationRow,
  closeRow,
  selectMenu,
  filterRow,
  parseFilterId,
  isForeignOwner,
  disableRow,
  disableRows,
  expiredPayload,
};
