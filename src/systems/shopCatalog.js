'use strict';

// Pure shop catalogue helpers: one item shape, categories, and the rules a
// purchase is checked against. shop.js does the Discord calls and the wallet.
//
// ITEM SHAPE
//   {
//     id,            stable key (the role ID for legacy role items, a slug for new ones)
//     kind,          'role' (grants a role) or 'consumable' (lands in the inventory)
//     roleId,        the role a role item grants
//     name,          display name (role name is the fallback for role items)
//     category,      section key, 'roles' by default
//     price,         coins
//     stock,         null = unlimited, otherwise how many are left
//     limit,         null = unlimited, otherwise how many one member may buy
//     description,   one short line
//     emoji,         the bot's own emoji markup for the card
//     effect,        { type: 'coins', amount } for a consumable, or null
//     media          { kind: 'url' | 'file', url | name } for the item image
//   }
//
// LEGACY: the old catalogue was [{ roleId, price, media }]. Those rows are
// normalised into the shape above with id = roleId and category = 'roles', so
// existing data keeps working without a second store.

const KINDS = Object.freeze(['role', 'consumable']);
const DEFAULT_CATEGORY = 'roles';
const MAX_NAME = 80;
const MAX_DESCRIPTION = 200;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Lowercase URL-ish slug used for category keys and new item ids. */
function slug(value) {
  return String(value || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function categoryKey(value) {
  return slug(value) || DEFAULT_CATEGORY;
}

function optionalCount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizeMedia(raw) {
  if (!isObject(raw)) return null;
  const kind = String(raw.kind || '');
  if (kind === 'url' && raw.url) return { kind: 'url', url: String(raw.url) };
  if (kind === 'file' && raw.name) return { kind: 'file', name: String(raw.name) };
  return null;
}

function normalizeEffect(raw) {
  if (!isObject(raw)) return null;
  const type = String(raw.type || '').trim();
  if (!type) return null;
  return { type, amount: Math.max(0, Math.floor(Number(raw.amount) || 0)) };
}

/** One catalogue row, legacy or current, in the current shape (null when unusable). */
function normalizeItem(raw, fallbackId = null) {
  if (!isObject(raw)) return null;
  const roleId = raw.roleId ? String(raw.roleId) : null;
  const id = String(raw.id || roleId || fallbackId || '').trim();
  if (!id) return null;
  const requestedKind = String(raw.kind || '').toLowerCase();
  let kind = KINDS.includes(requestedKind) ? requestedKind : roleId ? 'role' : 'consumable';
  if (kind === 'role' && !roleId) kind = 'consumable';
  return {
    id,
    kind,
    roleId,
    name:
      String(raw.name || '')
        .trim()
        .slice(0, MAX_NAME) || null,
    category: categoryKey(raw.category),
    price: Math.max(0, Math.floor(Number(raw.price) || 0)),
    stock: optionalCount(raw.stock),
    limit: optionalCount(raw.limit),
    description: raw.description ? String(raw.description).trim().slice(0, MAX_DESCRIPTION) : null,
    emoji: raw.emoji ? String(raw.emoji) : null,
    effect: normalizeEffect(raw.effect),
    media: normalizeMedia(raw.media),
    createdAt: Number(raw.createdAt) || 0,
  };
}

/** Whole catalogue, deduped by id, first row wins. */
function normalizeCatalog(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const item = normalizeItem(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * Sections for the browse view. `labels` is config.shop.categories
 * ({ key: 'display name' }); unknown keys are titled from their own key.
 */
function groupByCategory(items, labels = {}) {
  const order = Object.keys(isObject(labels) ? labels : {});
  const sections = new Map();
  for (const item of items || []) {
    if (!sections.has(item.category)) sections.set(item.category, []);
    sections.get(item.category).push(item);
  }
  const keys = [...sections.keys()].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== ib) return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
    return a.localeCompare(b);
  });
  return keys.map((key) => ({
    key,
    name: String(labels?.[key] || key).trim() || key,
    items: sections
      .get(key)
      .slice()
      .sort((a, b) => a.price - b.price || a.id.localeCompare(b.id)),
  }));
}

/** Display name: the item's own name, else the role's name, else its id. */
function displayName(item, roleName = null) {
  return item?.name || roleName || item?.id || 'item';
}

/** Why this member may not buy this item right now, or null when they may. */
function purchaseBlocker({ item, balance, owned, purchased, stock }) {
  if (!item) return 'This item is no longer in the shop.';
  if (item.kind === 'role' && owned) return 'You already own this role.';
  const left = stock === undefined ? item.stock : stock;
  if (left !== null && left <= 0) return 'This item is out of stock.';
  if (item.limit !== null && purchased >= item.limit) {
    return `You already bought this item ${purchased} time(s); the limit is ${item.limit}.`;
  }
  if (balance < item.price) {
    const missing = item.price - balance;
    return `You need **${missing.toLocaleString('en-US')}** more coins. Price: **${item.price.toLocaleString(
      'en-US',
    )}** · your balance: **${balance.toLocaleString('en-US')}**.`;
  }
  return null;
}

module.exports = {
  KINDS,
  DEFAULT_CATEGORY,
  MAX_NAME,
  MAX_DESCRIPTION,
  slug,
  categoryKey,
  normalizeItem,
  normalizeCatalog,
  groupByCategory,
  displayName,
  purchaseBlocker,
};
