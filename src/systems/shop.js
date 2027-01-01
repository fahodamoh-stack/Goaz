'use strict';

const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  StringSelectMenuBuilder,
} = require('discord.js');
const { card, statRow, detailRow, buttonRow, avatarUrl } = require('../ui/cardMessage');
const { warn } = require('../utils/errors');
const { assertSafeHttpUrl } = require('../utils/safeFetch');
const { canSelfAssignRole } = require('../utils/permissions');
const { heading } = require('../ui/economyCards');
const catalog = require('./shopCatalog');

const SCHEMA_VERSION = 2;
const MAX_SELECT = 25;

/**
 * The shop.
 *
 * One catalogue lives in store `shopItems` (legacy rows are migrated in place),
 * one inventory in `shopInv.<guild>.<user>`, and the legacy role inventory
 * (`inventories.<guild>.<user>`) is kept in sync for the older displays.
 *
 * A purchase is serialised per member and rolled back as a whole: stock, coins
 * and the role grant either all land or none of them do.
 */
class Shop {
  constructor(app) {
    this.app = app;
    this.locks = new Map(); // `${guildId}:${userId}` -> promise chain (one purchase at a time)
    this.pending = new Set(); // `${guildId}:${userId}:${itemId}` -> a purchase is in flight
  }

  get labels() {
    return this.app.config.shop?.categories || {};
  }

  // ----- catalogue ---------------------------------------------------------

  // Default catalogue comes from config.shop.items; it is seeded once and then
  // managed from Discord (no code edits needed).
  seedDefaults() {
    const { store, config } = this.app;
    const stored = store.getPath('shopItems', []);
    const seeded = store.getPath('meta.shopSeeded');
    if (Array.isArray(stored) && stored.length) {
      // Migrate the legacy [{roleId, price}] rows to the current shape once.
      if (store.getPath('meta.shopSchema') !== SCHEMA_VERSION) {
        this.save(catalog.normalizeCatalog(stored));
        store.setPath('meta.shopSchema', SCHEMA_VERSION);
      }
      store.setPath('meta.shopSeeded', true);
      return;
    }
    if (seeded) return;
    const items = Object.entries(config.shop?.items || {}).map(([roleId, price]) => ({ roleId, price }));
    this.save(catalog.normalizeCatalog(items));
    store.setPath('meta.shopSeeded', true);
    store.setPath('meta.shopSchema', SCHEMA_VERSION);
  }

  /** Every item, cheapest first inside its category. */
  items() {
    return catalog.normalizeCatalog(this.app.store.getPath('shopItems', []) || []);
  }

  save(items) {
    this.app.store.setPath('shopItems', items);
    this.app.store.setPath('meta.shopSchema', SCHEMA_VERSION);
  }

  /** Find by item id, or by role id for role items (legacy callers). */
  find(itemIdOrRoleId) {
    const key = String(itemIdOrRoleId || '');
    if (!key) return null;
    const items = this.items();
    return items.find((it) => it.id === key) || items.find((it) => it.roleId && it.roleId === key) || null;
  }

  /** Find by id, role id, mention or display name (admin input). */
  resolve(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const mention = raw.match(/^<@&(\d+)>$/);
    const direct = this.find(mention ? mention[1] : raw);
    if (direct) return direct;
    const wanted = raw.toLowerCase();
    const items = this.items();
    return (
      items.find((it) => (it.name || '').toLowerCase() === wanted) ||
      items.find((it) => (it.name || '').toLowerCase().startsWith(wanted)) ||
      null
    );
  }

  categories() {
    return catalog.groupByCategory(this.items(), this.labels);
  }

  itemsIn(categoryKey) {
    const key = catalog.categoryKey(categoryKey);
    return this.items().filter((it) => it.category === key);
  }

  /** Display name for an item: its own name, else the live role name, else the id. */
  slugify(value) {
    return catalog.slug(value);
  }

  nameOf(item, guild) {
    if (!item) return 'item';
    const roleName = item.roleId ? guild?.roles?.cache?.get(item.roleId)?.name || null : null;
    return catalog.displayName(item, roleName);
  }

  // Prices and balances print through one formatter, so every surface matches.
  money(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString('en-US') : 'Not set';
  }

  nextItemId(name, kind) {
    const base = catalog.slug(name) || `${kind || 'item'}`;
    const existing = new Set(this.items().map((it) => it.id));
    if (!existing.has(base)) return base;
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`;
      if (!existing.has(candidate)) return candidate;
    }
    return `${base}-${Date.now()}`;
  }

  // ----- admin -------------------------------------------------------------

  /**
   * Add an item. A role item needs a role; a consumable does not.
   * @returns {{ok: boolean, item?: object, reason?: string}}
   */
  addItem({
    name,
    kind = 'role',
    roleId = null,
    price = 0,
    category = null,
    stock = null,
    limit = null,
    description = null,
    emoji = null,
    effect = null,
    media = null,
  } = {}) {
    const wanted = catalog.KINDS.includes(String(kind)) ? String(kind) : 'role';
    const label = String(name || '').trim();
    // A role item can fall back to the role's own name; a consumable needs one.
    if (!label && wanted !== 'role') return { ok: false, reason: 'An item needs a name.' };
    if (wanted === 'role' && !roleId) return { ok: false, reason: 'A role item needs a role.' };
    const roleKey = roleId ? String(roleId) : null;
    if (roleKey && this.items().some((it) => it.roleId === roleKey)) {
      return { ok: false, reason: 'That role is already in the shop.' };
    }
    const item = catalog.normalizeItem({
      id: this.nextItemId(label || roleKey, wanted),
      kind: wanted,
      roleId: roleKey,
      name: label || null,
      category: category || catalog.DEFAULT_CATEGORY,
      price,
      stock,
      limit,
      description,
      emoji,
      effect,
      media,
      createdAt: Date.now(),
    });
    if (!item) return { ok: false, reason: 'That item is not valid.' };
    this.save([...this.items(), item]);
    return { ok: true, item };
  }

  /** Legacy helper kept for /shop add: add a role item at a price. */
  add(roleId, price, media = null, extra = {}) {
    if (this.find(roleId)) return false;
    const result = this.addItem({ name: extra.name || null, kind: 'role', roleId, price, media, ...extra });
    return result.ok;
  }

  /** Change any field of an existing item. Returns the updated item or null. */
  updateItem(itemId, changes = {}) {
    const items = this.items();
    const index = items.findIndex((it) => it.id === String(itemId) || it.roleId === String(itemId));
    if (index < 0) return null;
    const current = items[index];
    const next = catalog.normalizeItem({
      ...current,
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.category !== undefined ? { category: changes.category } : {}),
      ...(changes.price !== undefined ? { price: changes.price } : {}),
      ...(changes.stock !== undefined ? { stock: changes.stock } : {}),
      ...(changes.limit !== undefined ? { limit: changes.limit } : {}),
      ...(changes.description !== undefined ? { description: changes.description } : {}),
      ...(changes.emoji !== undefined ? { emoji: changes.emoji } : {}),
      ...(changes.effect !== undefined ? { effect: changes.effect } : {}),
      ...(changes.media !== undefined ? { media: changes.media } : {}),
    });
    if (!next) return null;
    items[index] = next;
    this.save(items);
    return next;
  }

  // Legacy helper kept for /shop change.
  update(itemId, changes = {}) {
    return this.updateItem(itemId, changes);
  }

  setPrice(itemId, price) {
    return Boolean(this.updateItem(itemId, { price }));
  }

  /** Add to the remaining stock (an unlimited item becomes limited). */
  restock(itemId, amount) {
    const item = this.find(itemId);
    if (!item) return null;
    const add = Math.floor(Number(amount));
    if (!Number.isFinite(add) || add === 0) return null;
    const base = item.stock === null ? 0 : item.stock;
    return this.updateItem(item.id, { stock: Math.max(0, base + add) });
  }

  /** Set the remaining stock exactly; null makes the item unlimited again. */
  setStock(itemId, stock) {
    const item = this.find(itemId);
    if (!item) return null;
    if (stock === null) return this.updateItem(item.id, { stock: null });
    const n = Math.floor(Number(stock));
    if (!Number.isFinite(n) || n < 0) return null;
    return this.updateItem(item.id, { stock: n });
  }

  removeItem(itemId) {
    const items = this.items();
    const kept = items.filter((it) => it.id !== String(itemId) && it.roleId !== String(itemId));
    if (kept.length === items.length) return false;
    this.save(kept);
    return true;
  }

  // Legacy helper kept for /shop remove.
  remove(itemId) {
    return this.removeItem(itemId);
  }

  // Item media: static images are downloaded into assets/shop/, gifs are kept as a link only.
  async saveItemMedia(attachment, roleId) {
    const url = attachment?.url;
    if (!url) return null;
    const ct = String(attachment.contentType || '').toLowerCase();
    const name = String(attachment.name || '').toLowerCase();
    if (ct.includes('gif') || name.endsWith('.gif')) return { kind: 'url', url };
    const extMatch = name.match(/\.(png|jpe?g|webp)$/);
    const ext = extMatch ? extMatch[1] : ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg';
    const buffer = await this.app.fetchBuffer(url);
    const fileName = `shop/${roleId}.${ext === 'jpeg' ? 'jpg' : ext}`;
    const dest = this.app.assets.file(fileName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
    if (this.app.assets && typeof this.app.assets.invalidate === 'function') this.app.assets.invalidate(fileName);
    return { kind: 'file', name: fileName };
  }

  async mediaFromUrl(rawUrl, roleId) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl));
    } catch (_) {
      return null;
    }
    if (!/^https?:$/.test(parsed.protocol)) return null;
    // Reject internal/private targets before storing a gif link or downloading.
    try {
      await assertSafeHttpUrl(parsed.href, this.app.fetchOptions || {});
    } catch (err) {
      warn('shop', `blocked image URL for ${roleId}: ${err.message}`);
      return null;
    }
    if (/\.gif$/i.test(parsed.pathname)) return { kind: 'url', url: parsed.href };
    return this.saveItemMedia({ url: parsed.href, name: path.basename(parsed.pathname), contentType: '' }, roleId);
  }

  // ----- inventory ---------------------------------------------------------

  inventoryPath(guildId, userId) {
    return `shopInv.${guildId}.${userId}`;
  }

  /** Raw purchase ledger: { [itemId]: { qty, firstAt, lastAt } }. */
  purchases(guildId, userId) {
    const raw = this.app.store.getPath(this.inventoryPath(guildId, userId), {});
    const out = {};
    for (const [itemId, rec] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      const qty = Math.max(0, Math.floor(Number(rec?.qty) || 0));
      if (!qty) continue;
      out[itemId] = {
        qty,
        firstAt: Number(rec?.firstAt) || 0,
        lastAt: Number(rec?.lastAt) || 0,
        paid: Number(rec?.paid) || 0,
        lastPaid: Number(rec?.lastPaid) || 0,
      };
    }
    return out;
  }

  savePurchases(guildId, userId, ledger) {
    this.app.store.setPath(this.inventoryPath(guildId, userId), ledger);
  }

  /** How many times this member has bought this item. */
  purchaseCount(guildId, userId, itemId) {
    const item = this.find(itemId);
    const ledger = this.purchases(guildId, userId);
    const key = item ? item.id : String(itemId);
    if (ledger[key]) return ledger[key].qty;
    // Legacy role ownership counts as one purchase.
    if (item?.roleId && this.legacyRoles(guildId, userId).includes(item.roleId)) return 1;
    return 0;
  }

  legacyRoles(guildId, userId) {
    const list = this.app.store.getPath(`inventories.${guildId}.${userId}`, []);
    return Array.isArray(list) ? list.filter(Boolean).map(String) : [];
  }

  /**
   * The member's inventory: bought items with quantities, including role items
   * bought before the ledger existed (read from the legacy role list).
   */
  inventory(guildId, userId) {
    const ledger = this.purchases(guildId, userId);
    const entries = [];
    for (const [itemId, rec] of Object.entries(ledger)) {
      const item = this.find(itemId);
      entries.push({ itemId, item, qty: rec.qty, at: rec.lastAt, removed: !item });
    }
    for (const roleId of this.legacyRoles(guildId, userId)) {
      const item = this.find(roleId);
      if (!item) continue;
      if (entries.some((e) => e.itemId === item.id)) continue;
      entries.push({ itemId: item.id, item, qty: 1, at: 0, removed: false, legacy: true });
    }
    return entries.sort((a, b) => (b.at || 0) - (a.at || 0) || a.itemId.localeCompare(b.itemId));
  }

  recordPurchase(guildId, userId, item, now = Date.now()) {
    const ledger = this.purchases(guildId, userId);
    const current = ledger[item.id] || { qty: 0, firstAt: now, lastAt: now };
    ledger[item.id] = {
      qty: current.qty + 1,
      firstAt: current.firstAt || now,
      lastAt: now,
      // What he paid, so a refund gives back the price of that purchase even
      // after the owner changes the catalogue price.
      paid: Number(current.paid ?? item.price) || 0,
      lastPaid: Number(item.price) || 0,
    };
    this.savePurchases(guildId, userId, ledger);
    if (item.roleId) {
      const legacy = this.legacyRoles(guildId, userId);
      if (!legacy.includes(item.roleId)) {
        this.app.store.setPath(`inventories.${guildId}.${userId}`, [...legacy, item.roleId]);
      }
    }
    return ledger[item.id];
  }

  dropPurchase(guildId, userId, item, now = Date.now()) {
    const ledger = this.purchases(guildId, userId);
    const current = ledger[item.id];
    if (!current) return;
    const qty = current.qty - 1;
    if (qty > 0) ledger[item.id] = { ...current, qty, lastAt: now };
    else delete ledger[item.id];
    this.savePurchases(guildId, userId, ledger);
    if (item.roleId) {
      const legacy = this.legacyRoles(guildId, userId).filter((id) => id !== item.roleId);
      this.app.store.setPath(`inventories.${guildId}.${userId}`, legacy);
    }
  }

  /** Does this member own this item? Accepts an item id or a role id. */
  owns(guildId, memberOrId, itemIdOrRoleId) {
    const userId = typeof memberOrId === 'string' ? memberOrId : memberOrId?.id;
    if (!userId) return false;
    const item = this.find(itemIdOrRoleId);
    if (!item) return false;
    if (this.purchases(guildId, userId)[item.id]) return true;
    return Boolean(item.roleId && this.legacyRoles(guildId, userId).includes(String(item.roleId)));
  }

  /** Take a shop role back and pay the member what that purchase cost. */
  async refund(guild, member, itemIdOrRoleId) {
    if (!guild || !member?.id) return { ok: false, reason: 'Member not found.' };
    const item = this.find(itemIdOrRoleId);
    const ledger = item ? this.purchases(guild.id, member.id) : {};
    const rec = item ? ledger[item.id] : null;
    const legacy =
      item && item.roleId ? this.legacyRoles(guild.id, member.id).includes(String(item.roleId)) : false;
    if (!item || (!rec && !legacy)) {
      return { ok: false, reason: 'That member does not own this role from the shop.' };
    }
    const paid = Number(rec?.paid || rec?.lastPaid || 0);
    if (item.roleId) {
      const role = guild.roles?.cache?.get(String(item.roleId));
      if (role && member.roles?.cache?.has?.(item.roleId)) {
        try {
          await member.roles.remove(item.roleId, 'Shop refund');
        } catch (err) {
          warn('shop', `could not remove ${item.roleId} on refund for ${member.id}`, err);
        }
      }
    }
    if (rec) this.dropPurchase(guild.id, member.id, item);
    else {
      const kept = this.legacyRoles(guild.id, member.id).filter((id) => id !== String(item.roleId));
      this.app.store.setPath(`inventories.${guild.id}.${member.id}`, kept);
    }
    if (paid) this.app.coins.add(guild.id, member.id, paid);
    return { ok: true, refunded: paid, balance: this.app.coins.balance(guild.id, member.id), item };
  }

  /**
   * Rejoin / /shop restore: every role he paid for comes back without a second
   * charge. A role that no longer exists is dropped from his record instead of
   * being granted.
   */
  async restoreOwned(member, guildArg) {
    const guild = guildArg || member?.guild || null;
    if (!guild || !member?.id) return { restored: [], pruned: [] };
    const restored = [];
    const pruned = [];
    for (const entry of this.inventory(guild.id, member.id)) {
      const item = entry.item;
      if (!item || item.kind !== 'role' || !item.roleId) continue;
      const role = guild.roles?.cache?.get(String(item.roleId));
      if (!role) {
        pruned.push(item.id);
        continue;
      }
      if (member.roles?.cache?.has?.(item.roleId)) continue;
      const allowed = canSelfAssignRole(this.app, guild, role);
      if (!allowed.ok) continue;
      try {
        await member.roles.add(item.roleId, 'Shop role restore');
        restored.push(item.id);
      } catch (err) {
        warn('shop', `could not restore ${item.roleId} for ${member.id}`, err);
      }
    }
    for (const itemId of pruned) {
      const item = this.find(itemId);
      if (item) this.dropPurchase(guild.id, member.id, item);
    }
    return { restored, pruned };
  }

  /**
   * A deleted role leaves the catalogue, every member's ledger and the legacy
   * role list, so nothing can be bought, refunded or restored for it again.
   */
  pruneGuild(guild, roleId) {
    const id = String(roleId || '');
    if (!id) return 0;
    const items = this.items();
    const doomed = items.filter((it) => String(it.roleId || '') === id);
    if (doomed.length) this.save(items.filter((it) => String(it.roleId || '') !== id));
    const root = this.app.store.getPath('shopInv', {}) || {};
    for (const guildId of Object.keys(root)) {
      if (guild?.id && guildId !== String(guild.id)) continue;
      const users = root[guildId] || {};
      for (const userId of Object.keys(users)) {
        const ledger = this.purchases(guildId, userId);
        let changed = false;
        for (const it of doomed) {
          if (ledger[it.id]) {
            delete ledger[it.id];
            changed = true;
          }
        }
        if (changed) this.savePurchases(guildId, userId, ledger);
        const legacy = this.legacyRoles(guildId, userId).filter((rid) => rid !== id);
        this.app.store.setPath(`inventories.${guildId}.${userId}`, legacy);
      }
    }
    return doomed.length;
  }

  // ----- buying ------------------------------------------------------------

  // One purchase at a time per member: the second click waits for the first,
  // so the wallet can never be charged twice for the same balance.
  withUserLock(key, fn) {
    const previous = this.locks.get(key) || Promise.resolve();
    const run = previous.then(() => fn());
    const tail = run.then(
      () => {},
      () => {},
    );
    this.locks.set(key, tail);
    tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  /**
   * Buy one item. Every mutation is rolled back when a later step fails:
   *  - stock is reserved before the wallet is charged, and put back on failure;
   *  - the wallet is charged before the grant, and refunded on failure;
   *  - a role that was added is taken back if a later write throws.
   */
  async buy(guild, member, itemId) {
    if (!guild || !member) return { ok: false, code: 'no-member', reason: 'Member not found.' };
    const pendingKey = `${guild.id}:${member.id}:${itemId}`;
    if (this.pending.has(pendingKey)) {
      return { ok: false, code: 'in-progress', reason: 'A purchase for this item is already in progress.' };
    }
    this.pending.add(pendingKey);
    try {
      return await this.withUserLock(`${guild.id}:${member.id}`, () => this.doBuy(guild, member, itemId));
    } finally {
      this.pending.delete(pendingKey);
    }
  }

  async doBuy(guild, member, itemId) {
    const item = this.find(itemId);
    if (!item) return { ok: false, code: 'unknown-item', reason: 'This item is no longer in the shop.' };

    if (item.kind === 'role') {
      const role = guild.roles?.cache?.get(String(item.roleId));
      if (!role) return { ok: false, code: 'role-missing', reason: 'The role for this item no longer exists.' };
      // Defense in depth: never sell a protected/staff role or one the bot cannot assign.
      const allowed = canSelfAssignRole(this.app, guild, role);
      if (!allowed.ok) return { ok: false, code: 'role-protected', reason: allowed.reason };
    }

    // A role he already paid for and lost is handed back, never charged twice.
    if (
      item.kind === 'role' &&
      item.roleId &&
      member.roles?.cache &&
      !member.roles.cache.has(item.roleId) &&
      this.owns(guild.id, member.id, item.id)
    ) {
      const lostRole = guild.roles?.cache?.get(String(item.roleId));
      const canGrant = lostRole ? canSelfAssignRole(this.app, guild, lostRole) : { ok: false };
      if (canGrant.ok) {
        try {
          await member.roles.add(item.roleId, 'Shop role restore');
          return {
            ok: true,
            restored: true,
            price: 0,
            item,
            itemId: item.id,
            kind: item.kind,
            balance: this.app.coins.balance(guild.id, member.id),
          };
        } catch (err) {
          warn('shop', `could not restore ${item.roleId} for ${member.id}`, err);
        }
      }
    }

    const balance = this.app.coins.balance(guild.id, member.id);
    const owned = item.kind === 'role' && Boolean(member.roles?.cache?.has(item.roleId));
    const blocker = catalog.purchaseBlocker({
      item,
      balance,
      owned,
      purchased: this.purchaseCount(guild.id, member.id, item.id),
    });
    if (blocker) {
      return {
        ok: false,
        code: balance < item.price ? 'insufficient-funds' : 'blocked',
        reason: blocker,
        price: item.price,
        balance,
        shortfall: Math.max(0, item.price - balance),
      };
    }

    // 1. reserve stock
    if (item.stock !== null) this.setStock(item.id, item.stock - 1);
    // 2. charge the wallet
    if (!this.app.coins.spend(guild.id, member.id, item.price)) {
      if (item.stock !== null) this.setStock(item.id, item.stock);
      return {
        ok: false,
        code: 'insufficient-funds',
        reason: `Not enough coins. Price: ${item.price}, your balance: ${this.app.coins.balance(guild.id, member.id)}.`,
        price: item.price,
        balance: this.app.coins.balance(guild.id, member.id),
      };
    }

    let roleAdded = false;
    try {
      if (item.kind === 'role') {
        await member.roles.add(item.roleId, 'Shop purchase');
        roleAdded = true;
      }
      const ledger = this.recordPurchase(guild.id, member.id, item);
      return {
        ok: true,
        item,
        itemId: item.id,
        kind: item.kind,
        price: item.price,
        balance: this.app.coins.balance(guild.id, member.id),
        qty: ledger.qty,
      };
    } catch (err) {
      // Roll the whole purchase back: role, wallet and stock.
      if (roleAdded) {
        await member.roles.remove(item.roleId, 'Shop purchase rollback').catch(() => {});
      }
      this.app.coins.add(guild.id, member.id, item.price);
      if (item.stock !== null) this.setStock(item.id, item.stock);
      warn('shop', `purchase of ${item.id} failed; refunded ${item.price}`, err);
      return {
        ok: false,
        code: 'grant-failed',
        refunded: true,
        reason: 'I could not complete that purchase, so your coins were refunded.',
        balance: this.app.coins.balance(guild.id, member.id),
      };
    }
  }

  /** Use one consumable from the inventory (or re-grant a lost role item). */
  async useItem(guild, member, itemId) {
    if (!guild || !member) return { ok: false, reason: 'Member not found.' };
    const entry = this.inventory(guild.id, member.id).find((e) => e.itemId === String(itemId));
    if (!entry || !entry.item) return { ok: false, reason: 'That item is not in your inventory.' };
    const item = entry.item;

    if (item.kind === 'role') {
      if (member.roles?.cache?.has(item.roleId)) return { ok: false, reason: 'You already hold that role.' };
      const role = guild.roles?.cache?.get(String(item.roleId));
      if (!role) return { ok: false, reason: 'That role no longer exists.' };
      const allowed = canSelfAssignRole(this.app, guild, role);
      if (!allowed.ok) return { ok: false, reason: allowed.reason };
      try {
        await member.roles.add(item.roleId, 'Shop item re-used');
      } catch (err) {
        warn('shop', `could not re-grant role ${item.roleId}`, err);
        return { ok: false, reason: 'I could not give you that role.' };
      }
      return { ok: true, item, kind: 'role', balance: this.app.coins.balance(guild.id, member.id) };
    }

    this.dropPurchase(guild.id, member.id, item);
    let coins = 0;
    if (item.effect?.type === 'coins' && item.effect.amount > 0) {
      coins = item.effect.amount;
      this.app.coins.add(guild.id, member.id, coins);
    }
    return {
      ok: true,
      item,
      kind: 'consumable',
      coins,
      qty: Math.max(0, entry.qty - 1),
      balance: this.app.coins.balance(guild.id, member.id),
    };
  }

  // ----- cards -------------------------------------------------------------

  availabilityLine(item) {
    const parts = [];
    parts.push(item.stock === null ? 'In stock' : `${item.stock} left`);
    if (item.limit !== null) parts.push(`limit ${item.limit} per member`);
    if (item.kind === 'consumable') parts.push('opens');
    return parts.join(' · ');
  }

  itemLines(item, guild) {
    const lines = [`**${this.nameOf(item, guild)}** · ${this.money(item.price)} coins`];
    const extra = [this.availabilityLine(item)];
    if (item.description) extra.push(item.description);
    lines.push(extra.join(' · '));
    return lines;
  }

  // The shop panel: the card he sent, as Components V2. Title block, one intro
  // line, one row per item with its real name and price, then the way in.
  // No banner image, no select menu, no attachments.
  async panelPayload(guild = null) {
    const items = this.items();
    const cz = this.app.customize;
    const gid = guild?.id;
    const title = cz && gid && cz.isOverridden(gid, 'shop.panelTitle') ? cz.render(gid, 'shop.panelTitle') : 'Shop';
    const buttonLabel = cz && gid && cz.isOverridden(gid, 'shop.button') ? cz.render(gid, 'shop.button') : 'Open the shop';
    const rows = items.length
      ? items.map((item) =>
          statRow(this.nameOf(item, guild), `${this.money(item.price)} coins`, { guild, field: 'price' }),
        )
      : [detailRow('No items are set up yet.')];
    const container = card({
      accent: 0x8b7bff,
      title: heading(guild, 'price', title),
      subtitle: 'Buy roles with coins',
      intro: 'Pick an item; the price is taken once and the role is added right away.',
      parts: rows,
      actionRow: buttonRow([
        new ButtonBuilder().setCustomId('shop:open').setLabel(buttonLabel).setStyle(ButtonStyle.Primary),
      ]),
    });
    return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  }

  // Repost the saved panel: delete old message, send a fresh one, save new IDs.
  async repostPanel(guild) {
    const { store, client } = this.app;
    const oldId = store.getPath('messages.shopPanel');
    const oldCh = store.getPath('messages.shopPanelChannel');
    if (!oldId || !oldCh) {
      console.log('[shop] no saved shop panel; not sending a new one (use /shop open)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(oldCh) || (await client.channels.fetch(oldCh));
      const sent = await channel.send(await this.panelPayload(guild || channel.guild));
      try {
        const old = await channel.messages.fetch(oldId).catch(() => null);
        if (old) await old.delete();
      } catch (_) {
        /* old panel already gone */
      }
      store.setPath('messages.shopPanel', sent.id);
      store.setPath('messages.shopPanelChannel', channel.id);
      console.log('[shop] shop panel reposted');
      return 'reposted';
    } catch (err) {
      warn('shop', `saved shop panel ${oldId} could not be reposted`, err);
      return 'missing';
    }
  }

  // Startup / hourly: update the saved panel in place (one edit call, never a
  // delete + re-send). Never creates one.
  async refreshPanel(guild) {
    const { store, client } = this.app;
    const messageId = store.getPath('messages.shopPanel');
    const channelId = store.getPath('messages.shopPanelChannel');
    if (!messageId || !channelId) {
      console.log('[shop] no saved shop panel; not sending a new one (use /shop open)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(channelId) || (await client.channels.fetch(channelId));
      const message = await channel.messages.fetch(messageId);
      await message.edit(await this.panelPayload(guild || channel.guild));
      console.log('[shop] shop panel updated');
      return 'updated';
    } catch (err) {
      warn('shop', `saved shop panel ${messageId} could not be refreshed (it is not re-sent)`, err);
      return 'missing';
    }
  }

  // The first category that has items (the browse card's landing section).
  featuredCategory() {
    const sections = this.categories();
    return sections.length ? sections[0].key : null;
  }

  // Legacy entry point (/economy shop): the browse card for the first section.
  async pagePayload(guild, member, page = 0) {
    const sections = this.categories();
    if (!sections.length)
      return {
        flags: MessageFlags.IsComponentsV2,
        components: [card({ accent: 0x8b7bff, title: 'Shop', intro: 'The shop is empty.' })],
      };
    const index = (((Number(page) || 0) % sections.length) + sections.length) % sections.length;
    return this.categoryPayload(guild, member, sections[index].key);
  }

  /** One category: its own section of the shop, with a section and an item picker. */
  categoryPayload(guild, member, categoryKey) {
    const sections = this.categories();
    const key = categoryKey || this.featuredCategory();
    const section = sections.find((s) => s.key === key) || sections[0];
    if (!section) {
      return {
        flags: MessageFlags.IsComponentsV2,
        components: [card({ accent: 0x8b7bff, title: 'Shop', intro: 'The shop is empty.' })],
        allowedMentions: { parse: [] },
      };
    }
    const shown = section.items.slice(0, 10);
    const balance = this.app.coins.balance(guild.id, member.id);
    const parts = shown.map((item) =>
      statRow(this.nameOf(item, guild), `${this.money(item.price)} coins`, { guild, field: 'price' }),
    );
    if (!parts.length) parts.push(detailRow('Nothing in this section yet.'));
    if (section.items.length > shown.length) {
      parts.push(detailRow(`and ${section.items.length - shown.length} more in this section.`));
    }
    parts.push(statRow('Your balance', `${this.money(balance)} coins`, { guild, field: 'balance' }));
    const container = card({
      accent: 0x8b7bff,
      avatar: avatarUrl(member),
      title: heading(guild, 'price', section.name),
      subtitle: `${section.items.length} items`,
      parts,
    });
    if (sections.length > 1) {
      container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('shop:cat')
            .setPlaceholder('Choose a section')
            .addOptions(
              sections.slice(0, MAX_SELECT).map((sec) => ({
                label: sec.name.slice(0, 100),
                value: sec.key,
                description: `${sec.items.length} items`.slice(0, 100),
                default: sec.key === section.key,
              })),
            ),
        ),
      );
    }
    if (section.items.length) {
      container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('shop:pick')
            .setPlaceholder('Choose an item')
            .addOptions(
              section.items.slice(0, MAX_SELECT).map((item) => ({
                label: this.nameOf(item, guild).slice(0, 100),
                value: item.id,
                description: `${this.money(item.price)} coins · ${this.availabilityLine(item)}`.slice(0, 100),
                ...(item.emoji ? { emoji: item.emoji } : {}),
              })),
            ),
        ),
      );
    }
    return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  }

  /** One item: the card shape, the buy button and a way back to its section. */
  itemPayload(guild, member, itemId) {
    const item = this.find(itemId);
    if (!item) {
      return {
        flags: MessageFlags.IsComponentsV2,
        components: [card({ accent: 0x8b7bff, title: 'Shop', intro: 'That item is no longer in the shop.' })],
        allowedMentions: { parse: [] },
      };
    }
    const balance = this.app.coins.balance(guild.id, member.id);
    const owned = item.kind === 'role' && Boolean(member.roles?.cache?.has(item.roleId));
    const blocker = catalog.purchaseBlocker({
      item,
      balance,
      owned,
      purchased: this.purchaseCount(guild.id, member.id, item.id),
    });
    const parts = [
      statRow('Price', `${this.money(item.price)} coins`, { guild, field: 'price' }),
      statRow('Available', this.availabilityLine(item), { guild, field: 'items' }),
      statRow('Your balance', `${this.money(balance)} coins`, { guild, field: 'balance' }),
    ];
    if (item.description) parts.push(detailRow(item.description));
    if (blocker) parts.push(detailRow(blocker));
    const container = card({
      accent: 0x8b7bff,
      avatar: avatarUrl(member),
      title: heading(guild, 'price', this.nameOf(item, guild)),
      subtitle: item.kind === 'role' ? 'Role' : 'Consumable',
      parts,
      actionRow: buttonRow([
        new ButtonBuilder()
          .setCustomId(`shop:buy:${item.id}`)
          .setLabel(owned ? 'Owned' : 'Buy')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(Boolean(owned)),
        new ButtonBuilder().setCustomId(`shop:back:${item.category}`).setLabel('Back').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('shop:inv').setLabel('Inventory').setStyle(ButtonStyle.Secondary),
      ]),
    });
    return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  }

  /** The member's inventory: everything they own, with quantities. */
  inventoryPayload(guild, member) {
    const entries = this.inventory(guild.id, member.id);
    const parts = [];
    for (const entry of entries) {
      const name = entry.item ? this.nameOf(entry.item, guild) : `removed item (${entry.itemId})`;
      const value = entry.item?.kind === 'consumable' ? `× ${entry.qty}` : 'owned';
      parts.push(statRow(name, value, { guild, field: 'items' }));
    }
    if (!parts.length) parts.push(detailRow('Your inventory is empty. Buy something from the shop first.'));
    const container = card({
      accent: 0x8b7bff,
      avatar: avatarUrl(member),
      title: heading(guild, 'items', 'Inventory'),
      parts,
    });
    const usable = entries.filter((e) => e.item && e.item.kind === 'consumable');
    if (usable.length) {
      container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('shop:use')
            .setPlaceholder('Open something from your inventory')
            .addOptions(
              usable.slice(0, MAX_SELECT).map((entry) => ({
                label: this.nameOf(entry.item, guild).slice(0, 100),
                value: entry.itemId,
                description: `${entry.qty} in your inventory`.slice(0, 100),
              })),
            ),
        ),
      );
    }
    return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  }
}

module.exports = { Shop, SCHEMA_VERSION };
