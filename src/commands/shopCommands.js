'use strict';

const { quick, adminReply, success } = require('../utils/reply');
const { cardEmbed } = require('../utils/embedStyle');
const economy = require('../ui/economyCards');
const { isShopManager } = require('../utils/permissions');

// The shop, from chat.
//   .shop                       browse the shop by section
//   .shop category <key>        jump to one section
//   .shop item <item>           one item's card
//   .shop buy <item>            buy it (one purchase at a time per member)
//   .shop inventory             what you own (consumables can be opened)
//   .shop use <item>            open a consumable / re-take a role item
// Admin (shop manager role or Administrator):
//   .shop add <name> <price> [role:<roleId>] [category:<key>] [stock:<n>] [limit:<n>]
//   .shop edit <item> [price:<n>] [stock:<n>] [limit:<n>] [category:<key>] [name:<text>]
//   .shop restock <item> <n> | .shop remove <item> | .shop list

function options(tokens) {
  const flags = {};
  const words = [];
  for (const token of tokens) {
    const match = token.match(/^([a-z_]+)[:=](.+)$/i);
    if (match) flags[match[1].toLowerCase()] = match[2];
    else words.push(token);
  }
  return { flags, words };
}

function resolveRole(guild, raw) {
  if (!raw) return null;
  const mention = String(raw).match(/^<@&(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(String(raw)) ? String(raw) : null;
  if (id) return guild.roles?.cache?.get(id) || null;
  const wanted = String(raw).toLowerCase();
  return [...(guild.roles?.cache?.values?.() || [])].find((role) => role.name.toLowerCase() === wanted) || null;
}

function money(n) {
  return Number(n || 0).toLocaleString('en-US');
}

async function buyAndReport(app, message, itemId) {
  const result = await app.shop.buy(message.guild, message.member, itemId);
  if (!result.ok) {
    await adminReply(message, { embeds: [cardEmbed({ title: 'shop', body: result.reason })] });
    return result;
  }
  const name = app.shop.nameOf(result.item, message.guild);
  const line =
    result.kind === 'role'
      ? 'The role is on your account now.'
      : `It is in your inventory (${result.qty}). Open it with \`.shop use ${result.itemId}\`.`;
  await adminReply(
    message,
    await economy.factCard({
      guild: message.guild,
      field: 'price',
      title: 'Purchase complete',
      subject: message.author?.username || null,
      user: message.member || message.author,
      rows: [
        ['Item', name],
        ['Price', `${money(result.price)} coins`],
        ['Your balance', `${money(result.balance)} coins`],
      ],
      notes: [line],
    }),
  );
  await success(app, message);
  return result;
}

const shop = {
  name: 'shop',
  category: 'Economy',
  description: 'Browse the shop, buy items, open your inventory. Managers can add, edit, restock and remove items.',
  usage: 'shop [browse|category <key>|item <item>|buy <item>|inventory|use <item>|add|edit|restock|remove|list]',
  cooldown: 'default',
  async run({ app, message, args }) {
    const prefix = app.settings.prefix;
    const action = String(args[0] || '').toLowerCase();
    const shopApp = app.shop;

    if (!action || action === 'browse') {
      const payload = shopApp.categoryPayload(message.guild, message.member, shopApp.featuredCategory());
      await message.channel.send({ ...payload, allowedMentions: { parse: [] } });
      return success(app, message);
    }

    if (action === 'category') {
      const key = args[1];
      if (!key) return quick(message, `Usage: \`${prefix}shop category <key>\``);
      const payload = shopApp.categoryPayload(message.guild, message.member, key);
      await message.channel.send({ ...payload, allowedMentions: { parse: [] } });
      return success(app, message);
    }

    if (action === 'item') {
      const item = shopApp.resolve(args.slice(1).join(' '));
      if (!item) return quick(message, 'Item not found.');
      await message.channel.send({ ...shopApp.itemPayload(message.guild, message.member, item.id) });
      return success(app, message);
    }

    if (action === 'buy') {
      const item = shopApp.resolve(args.slice(1).join(' '));
      if (!item) return quick(message, 'Item not found.');
      await buyAndReport(app, message, item.id);
      return;
    }

    if (action === 'inventory' || action === 'inv') {
      await message.channel.send({ ...shopApp.inventoryPayload(message.guild, message.member) });
      return success(app, message);
    }

    if (action === 'use') {
      const item = shopApp.resolve(args.slice(1).join(' '));
      if (!item) return quick(message, 'Item not found.');
      const result = await shopApp.useItem(message.guild, message.member, item.id);
      const name = shopApp.nameOf(result.item, message.guild);
      const rows = result.ok
        ? [
            ['Item', name],
            ['Remaining', `${result.qty}`],
            ...(result.coins ? [['Coins', `${money(result.coins)} coins`]] : []),
          ]
        : [['Result', result.reason]];
      await adminReply(
        message,
        await economy.factCard({
          guild: message.guild,
          field: 'items',
          title: 'Inventory',
          subject: message.author?.username || null,
          user: message.member || message.author,
          rows,
          notes: result.ok && result.kind === 'role' ? ['The role was returned to you.'] : [],
        }),
      );
      if (result.ok) await success(app, message);
      return;
    }

    // ----- admin path -----
    const adminActions = ['add', 'edit', 'restock', 'remove', 'list', 'stock', 'limit', 'price'];
    if (!adminActions.includes(action)) {
      return quick(message, `Unknown action. Use \`${prefix}shop browse|item|buy|inventory|use\`.`);
    }
    if (!isShopManager(message.member, app)) return quick(message, "You don't have permission!");
    const reply = (text) => adminReply(message, { embeds: [cardEmbed({ title: 'shop', body: text })] });
    const { flags, words } = options(args.slice(1));

    if (action === 'list') {
      const items = shopApp.items();
      if (!items.length) return reply('the shop is empty.');
      const lines = items.map(
        (item) =>
          `**${shopApp.nameOf(item, message.guild)}** · ${money(item.price)} coins · ${shopApp.availabilityLine(item)} · \`${item.id}\``,
      );
      return reply(lines.join('\n'));
    }

    if (action === 'add') {
      const price = Math.floor(Number(words[1]));
      const name = words[0];
      if (!name || !Number.isFinite(price) || price < 0) {
        return quick(
          message,
          `Usage: \`${prefix}shop add <name> <price> [role:<roleId>] [category:<key>] [stock:<n>] [limit:<n>]\``,
        );
      }
      const role = resolveRole(message.guild, flags.role);
      const result = shopApp.addItem({
        name,
        kind: role ? 'role' : 'consumable',
        roleId: role?.id || null,
        price,
        category: flags.category || null,
        stock: flags.stock === undefined ? null : Number(flags.stock),
        limit: flags.limit === undefined ? null : Number(flags.limit),
        description: flags.description || null,
      });
      if (!result.ok) return quick(message, result.reason);
      return reply(
        `added **${shopApp.nameOf(result.item, message.guild)}** (${result.item.kind}) for ${money(result.item.price)} coins in \`${result.item.category}\` · id \`${result.item.id}\`.`,
      );
    }

    const item = shopApp.resolve(words[0] || flags.item);
    if (!item) return quick(message, 'Item not found.');

    if (action === 'remove') {
      if (!shopApp.removeItem(item.id)) return quick(message, 'Item not found.');
      return reply(`removed **${shopApp.nameOf(item, message.guild)}** from the shop.`);
    }

    if (action === 'restock') {
      const amount = Math.floor(Number(words[1] ?? flags.amount));
      if (!Number.isFinite(amount) || amount === 0)
        return quick(message, `Usage: \`${prefix}shop restock <item> <n>\``);
      const updated = shopApp.restock(item.id, amount);
      if (!updated) return quick(message, 'Could not restock that item.');
      return reply(`**${shopApp.nameOf(updated, message.guild)}** now has ${updated.stock} in stock.`);
    }

    // edit / stock / limit / price
    const changes = {};
    if (action === 'stock') changes.stock = Number(words[1] ?? flags.stock);
    else if (action === 'limit') changes.limit = Number(words[1] ?? flags.limit);
    else if (action === 'price') changes.price = Number(words[1] ?? flags.price);
    else {
      if (flags.price !== undefined) changes.price = Number(flags.price);
      if (flags.stock !== undefined) changes.stock = Number(flags.stock);
      if (flags.limit !== undefined) changes.limit = Number(flags.limit);
      if (flags.category !== undefined) changes.category = flags.category;
      if (flags.name !== undefined) changes.name = flags.name;
      if (flags.description !== undefined) changes.description = flags.description;
    }
    for (const [key, value] of Object.entries(changes)) {
      if (typeof value === 'number' && (!Number.isFinite(value) || value < 0)) {
        return quick(message, `\`${key}\` must be zero or more.`);
      }
    }
    if (!Object.keys(changes).length) {
      return quick(
        message,
        `Nothing to change. Use \`${prefix}shop edit <item> price:<n> stock:<n> limit:<n> category:<key>\`.`,
      );
    }
    const updated = shopApp.updateItem(item.id, changes);
    if (!updated) return quick(message, 'Could not update that item.');
    return reply(
      `updated **${shopApp.nameOf(updated, message.guild)}** · ${money(updated.price)} coins · ${shopApp.availabilityLine(updated)}.`,
    );
  },
};

module.exports = [shop];
module.exports.buyAndReport = buyAndReport;
module.exports.options = options;
module.exports.resolveRole = resolveRole;
