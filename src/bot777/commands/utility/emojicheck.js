'use strict';

const { mainEmbed, errorEmbed } = require('../../utils/embed');
const { e, verifyApplicationEmojis, getEmojiReport } = require('../../utils/emojis');
const { isOwner } = require('../../utils/permissions');

module.exports = {
  name: 'emojicheck',
  aliases: ['emoji-check'],
  description: 'Check the app emojis (bot owner only)',
  category: 'utility',
  async execute(message) {
    if (!isOwner(message.author.id)) {
      return message.reply({ embeds: [errorEmbed('This command is for the owner only.')] });
    }
    await verifyApplicationEmojis(message.client);
    const report = getEmojiReport();
    const ok = report.filter((r) => r.ok && !r.useFallback);
    const bad = report.filter((r) => !r.ok || r.useFallback);
    const lines = report.map((r) => {
      const mark = r.ok && !r.useFallback ? e('success') : e('warning');
      const note = r.note ? ` — ${r.note}` : '';
      return `${mark} \`${r.key}\`${note}`;
    });
    // split to avoid embed limit
    const chunk = lines.slice(0, 40).join('\n');
    const chunk2 = lines.slice(40).join('\n');
    const embed = mainEmbed()
      .setTitle(`${e('info')} Emoji Check`)
      .setDescription(
        `✅ OK: **${ok.length}** | ${e('warning')} Missing/Fallback: **${bad.length}** | Total: **${report.length}**\n\n${chunk}`,
      );
    const embeds = [embed];
    if (chunk2) embeds.push(mainEmbed().setDescription(chunk2));
    return message.reply({ embeds });
  },
};
