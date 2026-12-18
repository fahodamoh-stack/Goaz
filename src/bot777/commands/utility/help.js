'use strict';

const { mainEmbed } = require('../../utils/embed');
const { e } = require('../../utils/emojis');
const { PREFIX } = require('../../config');

module.exports = {
  name: 'help',
  aliases: ['commands', 'اوامر'],
  description: 'قائمة أوامر 777',
  category: 'utility',
  async execute(message) {
    const p = PREFIX;
    const embed = mainEmbed()
      .setTitle(`${e('info')} أوامر ${p}`)
      .setDescription(`البريفكس: \`${p}\` (تقدر تكتب \`${p}hunt\` أو \`${p} hunt\`)`)
      .addFields(
        {
          name: `${e('cowoncy')} الاقتصاد`,
          value: `\`${p}my\` \`${p}cowoncy\` \`${p}give\` \`${p}daily\` \`${p}top\` \`${p}luck\` \`${p}pray\` \`${p}curse\` \`${p}wheel\` \`${p}shop\` \`${p}buy\` \`${p}vote\` \`${p}checklist\` \`${p}quest\``,
          inline: false,
        },
        {
          name: `${e('battle')} الحيوانات`,
          value: `\`${p}hunt\` \`${p}zoo\` \`${p}zoodex\` \`${p}sell\` \`${p}sacrifice\` \`${p}inv\` \`${p}lootbox open\` \`${p}crate open\` \`${p}team\` \`${p}battle\` \`${p}boss\` \`${p}autohunt\` \`${p}weapon\` \`${p}equip\` \`${p}rename\` \`${p}dismantle\``,
          inline: false,
        },
        {
          name: `${e('coins_pile')} إدارة الكوينز (للرول المخصص)`,
          value: `\`${p}addcoins @user amount\` \`${p}removecoins @user amount\` \`${p}setcoins @user amount\``,
          inline: false,
        },
        {
          name: `${e('info')} عام`,
          value: `\`${p}help\` \`${p}prefix\` \`${p}ping\``,
          inline: false,
        },
      )
      .setFooter({ text: 'Phase 1 — gambling/party games قريباً' });
    return message.reply({ embeds: [embed] });
  },
};
