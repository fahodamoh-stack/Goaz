'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO } = require('../../utils/animals');

module.exports = {
  name: 'rename',
  aliases: [],
  description: 'Name an animal (777rename cat Misho)',
  category: 'animals',
  async execute(message, args) {
    const animal = (args[0] || '').toLowerCase();
    const nick = args.slice(1).join(' ').trim();
    if (!animal || !nick) return message.reply({ embeds: [errorEmbed('Use: `777rename <animal> <name>`')] });
    if (!ANIMAL_INFO[animal]) return message.reply({ embeds: [errorEmbed('That animal is not known.')] });
    const owned = db.getAnimals(message.author.id).find((r) => r.animal_id === animal && r.count > 0);
    if (!owned) return message.reply({ embeds: [errorEmbed('You do not have that animal.')] });
    const clean = nick.slice(0, 24).replace(/[<>@#:`]/g, '');
    // Marker items + pet_names row are written in one transaction.
    const res = db.renameAnimal(message.author.id, animal, clean);
    if (!res.ok) return message.reply({ embeds: [errorEmbed('You do not have that animal.')] });
    return message.reply({ embeds: [successEmbed('Done', `${e(animal)} Named **${animal}** **${clean}**.`)] });
  },
};
