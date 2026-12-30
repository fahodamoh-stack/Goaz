'use strict';
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const { e, btn } = require('../../utils/emojis');
const { COLOR_MAIN } = require('../../config');
const db = require('../../database/db');

const TYPES = {
  cowoncy: { label: 'الكوينز', emoji: () => e('cowoncy'), field: 'cowoncy' },
  zoo: { label: 'الزو', emoji: () => e('cat'), field: 'zoo' },
  luck: { label: 'الحظ', emoji: () => e('pray'), field: 'luck' },
  level: { label: 'اللفل', emoji: () => e('level'), field: 'level' },
};

function parseType(args) {
  const a = (args[0] || 'cowoncy').toLowerCase();
  if (['cowoncy', 'cash', 'money', 'coins', 'كوينز'].includes(a)) return 'cowoncy';
  if (['zoo', 'animals', 'حيوانات', 'زو'].includes(a)) return 'zoo';
  if (['luck', 'حظ'].includes(a)) return 'luck';
  if (['level', 'lvl', 'لفل'].includes(a)) return 'level';
  return 'cowoncy';
}

async function buildPage(client, type, page) {
  const size = 10;
  const offset = page * size;
  const rows = db.top(type, size, offset);
  const meta = TYPES[type];
  const lines = [];
  for (let i = 0; i < rows.length; i++) {
    const rank = offset + i + 1;
    const row = rows[i];
    let name = row.id;
    try {
      const u = await client.users.fetch(row.id);
      name = u.username;
    } catch {
      /* fall back to raw user id */
    }
    lines.push(`**#${rank}** — ${name} — **${Number(row.value || 0).toLocaleString()}** ${meta.emoji()}`);
  }
  const embed = new EmbedBuilder()
    .setColor(COLOR_MAIN)
    .setTitle(`${e('checklist')} توب ${meta.label}`)
    .setDescription(lines.length ? lines.join('\n') : 'مفيش بيانات لسه.')
    .setFooter({ text: `Glory • صفحة ${page + 1}` })
    .setTimestamp();
  return embed;
}

module.exports = {
  name: 'top',
  aliases: ['leaderboard', 'lb'],
  description: 'قائمة المتصدرين (cowoncy/zoo/level/luck)',
  category: 'economy',
  async execute(message, args, client) {
    const type = parseType(args);
    let page = 0;
    const embed = await buildPage(client, type, page);
    const row = () =>
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('top_prev')
          .setLabel('السابق')
          .setEmoji(btn('page_prev'))
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 0),
        new ButtonBuilder()
          .setCustomId('top_next')
          .setLabel('التالي')
          .setEmoji(btn('page_next'))
          .setStyle(ButtonStyle.Secondary),
      );
    const msg = await message.reply({ embeds: [embed], components: [row()] });
    const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60000 });
    collector.on('collect', async (i) => {
      if (i.user.id !== message.author.id)
        return i.reply({ content: `${e('warning')} الزرار ده مش ليك.`, ephemeral: true });
      if (i.customId === 'top_prev') page = Math.max(0, page - 1);
      if (i.customId === 'top_next') page += 1;
      const em = await buildPage(client, type, page);
      await i.update({ embeds: [em], components: [row()] });
    });
    collector.on('end', async () => {
      try {
        await msg.edit({ components: [] });
      } catch {
        /* collector ended; message may be gone */
      }
    });
  },
};
