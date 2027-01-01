'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO } = require('../../utils/animals');

module.exports = {
  name: 'team',
  aliases: [],
  description: 'Show or change your team (777team set 1 cat)',
  category: 'animals',
  async execute(message, args) {
    const sub = (args[0] || 'show').toLowerCase();
    if (sub === 'set') {
      const slot = parseInt(args[1], 10);
      const animal = (args[2] || '').toLowerCase();
      if (![1, 2, 3].includes(slot) || !animal)
        return message.reply({ embeds: [errorEmbed('Use: `777team set <1-3> <animal>`')] });
      const info = ANIMAL_INFO[animal];
      if (!info) return message.reply({ embeds: [errorEmbed('That animal name is not right.')] });
      const owned = db.getAnimals(message.author.id).find((r) => r.animal_id === animal && r.count > 0);
      if (!owned) return message.reply({ embeds: [errorEmbed('You do not have that animal.')] });
      const row = db.db.prepare('SELECT * FROM teams WHERE user_id=?').get(message.author.id) || {};
      const s1 = slot === 1 ? animal : row.slot1 || null;
      const s2 = slot === 2 ? animal : row.slot2 || null;
      const s3 = slot === 3 ? animal : row.slot3 || null;
      db.db
        .prepare(
          'INSERT INTO teams(user_id,slot1,slot2,slot3) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET slot1=?,slot2=?,slot3=?',
        )
        .run(message.author.id, s1, s2, s3, s1, s2, s3);
      return message.reply({ embeds: [successEmbed('Team', `Put ${e(animal)} **${animal}** in slot ${slot}.`)] });
    }
    const row = db.db.prepare('SELECT * FROM teams WHERE user_id=?').get(message.author.id);
    const slots = [row?.slot1, row?.slot2, row?.slot3].map(
      (id, i) => `**${i + 1}.** ${id ? `${e(id)} ${id}` : '— empty'}`,
    );
    const embed = mainEmbed()
      .setTitle(`${e('battle')} Your team`)
      .setDescription(slots.join('\n') + '\n\nChange: `777team set <1-3> <animal>`');
    return message.reply({ embeds: [embed] });
  },
};
