'use strict';

const { mainEmbed } = require('../../utils/embed');
const { e } = require('../../utils/emojis');
const { PREFIX } = require('../../config');

module.exports = {
  name: 'help',
  aliases: ['commands', 'اوامر'],
  description: 'The 777 command list',
  category: 'utility',
  async execute(message) {
    const p = PREFIX;
    const embed = mainEmbed()
      .setTitle(`${e('info')} ${p} commands`)
      .setDescription(`Prefix: \`${p}\` (you can write \`${p}hunt\` or \`${p} hunt\`)`)
      .addFields(
        {
          name: `${e('cowoncy')} Economy`,
          value: `\`${p}my\` \`${p}cowoncy\` \`${p}give\` \`${p}daily\` \`${p}top\` \`${p}luck\` \`${p}pray\` \`${p}curse\` \`${p}wheel\` \`${p}shop\` \`${p}buy\` \`${p}vote\` \`${p}checklist\` \`${p}quest\``,
          inline: false,
        },
        {
          name: `${e('battle')} Animals`,
          value: `\`${p}hunt\` \`${p}zoo\` \`${p}zoodex\` \`${p}sell\` \`${p}sacrifice\` \`${p}inv\` \`${p}lootbox open\` \`${p}crate open\` \`${p}team\` \`${p}battle\` \`${p}boss\` \`${p}autohunt\` \`${p}weapon\` \`${p}equip\` \`${p}rename\` \`${p}dismantle\``,
          inline: false,
        },
        {
          name: `${e('coins_pile')} Coin admin (custom role)`,
          value: `\`${p}addcoins @user amount\` \`${p}removecoins @user amount\` \`${p}setcoins @user amount\``,
          inline: false,
        },
        {
          name: `${e('info')} General`,
          value: `\`${p}help\` \`${p}prefix\` \`${p}ping\``,
          inline: false,
        },
      )
      .setFooter({ text: 'Glory • 777' });
    return message.reply({ embeds: [embed] });
  },
};
