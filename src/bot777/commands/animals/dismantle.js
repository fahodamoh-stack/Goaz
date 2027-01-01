'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');

const WEAPONS = ['weapon_sword', 'weapon_bow', 'weapon_staff', 'weapon_shield'];

module.exports = {
  name: 'dismantle',
  aliases: [],
  description: 'Break a weapon down for Essence (777dismantle weapon_sword)',
  category: 'animals',
  async execute(message, args) {
    const id = (args[0] || '').toLowerCase();
    if (!id || !WEAPONS.includes(id))
      return message.reply({
        embeds: [errorEmbed('Use: `777dismantle <weapon_sword|weapon_bow|weapon_staff|weapon_shield>`')],
      });
    const owned = db.db.prepare('SELECT * FROM weapons WHERE user_id=? AND weapon_id=?').get(message.author.id, id);
    if (!owned) return message.reply({ embeds: [errorEmbed('You do not have that weapon.')] });
    const essence = 20 + Math.floor(Math.random() * 20);
    // Weapon removal + Essence grant are one transaction.
    const res = db.dismantleWeapon(message.author.id, id, essence);
    if (!res.ok) return message.reply({ embeds: [errorEmbed('You do not have that weapon.')] });
    return message.reply({
      embeds: [successEmbed('Broken down', `${e(id) || e('essence')} Broke down **${id}** and got **${essence}** ${e('essence')}.`)],
    });
  },
};
