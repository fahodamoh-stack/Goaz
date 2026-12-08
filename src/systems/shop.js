'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  AttachmentBuilder, StringSelectMenuBuilder, MessageFlags
} = require('discord.js');
const path = require('node:path');
const { config, root } = require('../utils/config');
const { db } = require('../database/store');
const { resolveEmoji } = require('../utils/emojis');
const { getCoins, addCoins } = require('./levels');

function getShopItems() {
  const saved = db.getPath('shopItems');
  if (Array.isArray(saved) && saved.length) return saved;
  return (config.shop?.items || []).map(x => ({ roleId: String(x.roleId), price: Number(x.price) }));
}
function saveShopItems(items) { db.setPath('shopItems', items); }

function canManageShop(member) {
  if (!member) return false;
  const roleId = config.shop?.managerRoleId || config.roles?.levelManager || '1561045275643215992';
  return member.permissions?.has?.('Administrator') || member.roles?.cache?.has(roleId) || member.roles?.cache?.has(config.roles?.admin);
}

async function openShop(interaction) {
  const items = getShopItems();
  const emoji = await resolveEmoji(interaction.client, config.emojis?.shopRoles || '1579914554044059729');
  const lines = items.map((it, i) => `${i+1}. <@&${it.roleId}> — **${it.price}**`).join('\n') || 'No items.';
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Shop')
    .setDescription(`${emoji} **Roles**\n${lines}`);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:open').setLabel('Shop').setStyle(ButtonStyle.Primary)
  );

  const gifPath = path.join(root, config.shop?.gif || 'assets/shp.gif');
  await interaction.reply({
    files: [new AttachmentBuilder(gifPath, { name: 'shp.gif' })],
    embeds: [embed],
    components: [row],
  });
}

async function handleShopInteraction(interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('shop:')) return false;

  if (interaction.isButton() && id === 'shop:open') {
    const items = getShopItems();
    const menu = new StringSelectMenuBuilder()
      .setCustomId('shop:select')
      .setPlaceholder('Select a role to buy')
      .addOptions(items.slice(0,25).map((it, idx) => ({
        label: `Role ${idx+1}`,
        description: `${it.price} coins`,
        value: String(it.roleId),
      })));
    const row = new ActionRowBuilder().addComponents(menu);
    await interaction.reply({ content: 'Choose an item:', components: [row], flags: MessageFlags.Ephemeral });
    return true;
  }

  if (interaction.isStringSelectMenu() && id === 'shop:select') {
    const roleId = interaction.values?.[0];
    const items = getShopItems();
    const item = items.find(x => String(x.roleId) === String(roleId));
    if (!item) {
      await interaction.reply({ content: 'Item not found.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const member = interaction.member;
    if (member.roles.cache.has(roleId)) {
      await interaction.reply({ content: 'You already have this role.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const balance = getCoins(interaction.guildId, interaction.user.id).amount;
    if (balance < item.price) {
      await interaction.reply({ content: `Not enough coins. You have ${balance}, need ${item.price}.`, flags: MessageFlags.Ephemeral });
      return true;
    }
    // deduct then grant
    addCoins(interaction.guildId, interaction.user.id, -item.price);
    try {
      await member.roles.add(roleId);
    } catch (err) {
      // refund on failure
      addCoins(interaction.guildId, interaction.user.id, item.price);
      await interaction.reply({ content: `Failed to give role: ${err.message}`, flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.reply({ content: `Purchased <@&${roleId}> for ${item.price} coins.`, flags: MessageFlags.Ephemeral });
    return true;
  }

  return false;
}

module.exports = { openShop, handleShopInteraction, getShopItems, saveShopItems, canManageShop };
