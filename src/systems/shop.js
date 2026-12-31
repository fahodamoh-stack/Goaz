'use strict';

const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { assertSafeHttpUrl } = require('../utils/safeFetch');
const { canSelfAssignRole } = require('../utils/permissions');

class Shop {
  constructor(app) {
    this.app = app;
    this.pendingBuys = new Set(); // `${guildId}:${memberId}:${roleId}` single-flight guard
  }

  // Default catalogue comes from config.shop.items; it is seeded once and then managed in the DB.
  seedDefaults() {
    const { store, config } = this.app;
    if (store.getPath('meta.shopSeeded') || (store.getPath('shopItems', []) || []).length) {
      store.setPath('meta.shopSeeded', true);
      return;
    }
    const items = Object.entries(config.shop?.items || {}).map(([roleId, price]) => ({ roleId, price }));
    store.setPath('shopItems', items);
    store.setPath('meta.shopSeeded', true);
  }

  // Always cheapest first.
  items() {
    return [...(this.app.store.getPath('shopItems', []) || [])].sort((a, b) => Number(a.price) - Number(b.price));
  }

  save(items) {
    this.app.store.setPath('shopItems', items);
  }

  find(roleId) {
    return this.items().find((i) => i.roleId === roleId);
  }

  add(roleId, price, media = null, name = '') {
    if (this.find(roleId)) return false;
    const item = { roleId, price };
    // The name is a convenience for surfaces without a guild cache (the web
    // dashboard); Discord itself still reads the live role.
    if (name) item.name = String(name).slice(0, 100);
    if (media) item.media = media;
    this.save([...this.items(), item]);
    return true;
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

  // The buy browser opens on the "Princes" item when present, otherwise the cheapest.
  featuredIndex(guild) {
    const idx = this.items().findIndex((it) => {
      const name = guild?.roles?.cache?.get(it.roleId)?.name || '';
      const norm = String(name)
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      return norm.includes('princes');
    });
    return idx >= 0 ? idx : 0;
  }

  remove(roleId) {
    const items = this.items();
    const kept = items.filter((i) => i.roleId !== roleId);
    this.save(kept);
    return kept.length !== items.length;
  }

  setPrice(roleId, price, name = '') {
    const items = this.items();
    const item = items.find((i) => i.roleId === roleId);
    if (!item) return false;
    const named = name ? { name: String(name).slice(0, 100) } : {};
    this.save(items.map((i) => (i.roleId === roleId ? { ...i, price, ...named } : i)));
    return true;
  }

  // /shop change: update price and/or media of an existing item. Returns the item or null.
  update(roleId, changes = {}) {
    const items = this.items();
    const idx = items.findIndex((i) => i.roleId === roleId);
    if (idx < 0) return null;
    if (Number.isFinite(changes.price)) items[idx] = { ...items[idx], price: changes.price };
    if (changes.media) items[idx] = { ...items[idx], media: changes.media };
    this.save(items);
    return items[idx];
  }

  async panelPayload() {
    // Minimal panel: banner gif, the word Shop, and the Shop button below. No item list here.
    const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('Shop');
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };
    const banner = this.app.assets.readImage(this.app.config.assets.shopBanner);
    if (banner) {
      embed.setImage('attachment://shp.gif');
      payload.files = [new AttachmentBuilder(banner.buffer, { name: 'shp.gif' })];
    }
    payload.components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('shop:open').setLabel('Shop').setStyle(ButtonStyle.Primary),
      ),
    ];
    return payload;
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

  selectPayload(guild) {
    const items = this.items().slice(0, 25);
    if (!items.length) return { content: 'The shop is empty.', flags: 64 };
    const menu = new StringSelectMenuBuilder()
      .setCustomId('shop:select')
      .setPlaceholder('Choose a role to buy')
      .addOptions(
        items.map((it) => {
          const name = guild.roles.cache.get(it.roleId)?.name || it.roleId;
          return { label: `${name}`.slice(0, 80), description: `${it.price} coins`, value: it.roleId };
        }),
      );
    return { content: 'Choose a role to buy:', components: [new ActionRowBuilder().addComponents(menu)], flags: 64 };
  }

  // One item per page: its image/gif, role, price and balance, with prev/buy/next controls.
  async pagePayload(guild, member, page = 0) {
    const items = this.items();
    if (!items.length) return { content: 'The shop is empty.' };
    const total = items.length;
    const current = (((Number(page) || 0) % total) + total) % total;
    const item = items[current];
    const balance = member?.id ? this.app.coins.balance(guild.id, member.id) : 0;
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Shop')
      .setDescription(
        [`<@&${item.roleId}>`, `Price: **${item.price}** coins`, `Your balance: **${balance}**`].join('\n'),
      )
      .setFooter({ text: `Glory • Page ${current + 1}/${total}` });
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };

    if (item.media?.kind === 'url' && item.media.url) {
      embed.setImage(item.media.url);
    } else if (item.media?.kind === 'file' && item.media.name) {
      const data = this.app.assets.readImage(item.media.name);
      if (data) {
        const base = path.basename(item.media.name);
        embed.setImage(`attachment://${base}`);
        payload.files = [new AttachmentBuilder(data.buffer, { name: base })];
      }
    } else {
      const banner = this.app.assets.readImage(this.app.config.assets.shopBanner);
      if (banner) {
        embed.setImage('attachment://shp.gif');
        payload.files = [new AttachmentBuilder(banner.buffer, { name: 'shp.gif' })];
      }
    }

    const single = total <= 1;
    payload.components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`shop:page:prev:${current}`)
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(single),
        new ButtonBuilder().setCustomId(`shop:buy:${item.roleId}`).setLabel('Buy').setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`shop:page:next:${current}`)
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(single),
      ),
    ];
    return payload;
  }

  // Deduct first, then grant; refund in full when the grant fails.
  async buy(guild, member, roleId) {
    const key = `${guild?.id}:${member?.id}:${roleId}`;
    // A double-click must never charge twice: the first call owns the key until
    // its role grant (or refund) settles.
    if (this.pendingBuys.has(key)) return { ok: false, reason: 'A purchase for this item is already in progress.' };
    this.pendingBuys.add(key);
    try {
      const item = this.find(roleId);
      if (!item) return { ok: false, reason: 'This item is no longer in the shop.' };
      // Defense in depth: never sell a protected/staff role or one the bot
      // cannot assign, even if it was seeded/added to the shop catalogue.
      const allowed = canSelfAssignRole(this.app, guild, guild?.roles?.cache?.get(String(roleId)));
      if (!allowed.ok) return { ok: false, reason: allowed.reason };
      if (member.roles.cache.has(roleId)) return { ok: false, reason: 'You already own this role.' };
      const balance = this.app.coins.balance(guild.id, member.id);
      if (balance < item.price) {
        return { ok: false, reason: `Not enough coins. Price: ${item.price}, your balance: ${balance}.` };
      }
      if (!this.app.coins.spend(guild.id, member.id, item.price)) return { ok: false, reason: 'Not enough coins.' };
      try {
        await member.roles.add(roleId, 'Shop purchase');
      } catch (err) {
        this.app.coins.add(guild.id, member.id, item.price);
        warn('shop', `grant failed for ${roleId}; refunded ${item.price}`, err);
        return { ok: false, refunded: true, reason: 'I could not give you that role, so your coins were refunded.' };
      }
      const path = `inventories.${guild.id}.${member.id}`;
      const inv = this.app.store.getPath(path, []) || [];
      if (!inv.includes(roleId)) this.app.store.setPath(path, [...inv, roleId]);
      return { ok: true, price: item.price, balance: this.app.coins.balance(guild.id, member.id) };
    } finally {
      this.pendingBuys.delete(key);
    }
  }
}

module.exports = { Shop };
