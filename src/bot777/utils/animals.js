'use strict';

const { e } = require('./emojis');

const RARITIES = [
  { key: 'common',    name: 'شائع',      weight: 60,   color: 0x95a5a6, emojiKey: 'common',    sell: 25,   points: 1 },
  { key: 'uncommon',  name: 'غير شائع',  weight: 25,   color: 0x2ecc71, emojiKey: 'uncommon',  sell: 75,   points: 2 },
  { key: 'rare',      name: 'نادر',      weight: 10,   color: 0x3498db, emojiKey: 'rare',      sell: 250,  points: 5 },
  { key: 'epic',      name: 'ملحمي',     weight: 3.5,  color: 0x9b59b6, emojiKey: 'epic',      sell: 800,  points: 12 },
  { key: 'mythical',  name: 'أسطوري',    weight: 1.2,  color: 0xe67e22, emojiKey: 'mythical',  sell: 2500, points: 30 },
  { key: 'legendary', name: 'خرافي',     weight: 0.3,  color: 0xf1c40f, emojiKey: 'legendary', sell: 10000,points: 100 },
];

const ANIMALS = {
  common:    ['cat', 'dog', 'mouse', 'rabbit', 'chick', 'frog'],
  uncommon:  ['fox', 'panda', 'hamster', 'turtle', 'pig'],
  rare:      ['wolf', 'tiger', 'penguin', 'koala', 'owl'],
  epic:      ['baby_dragon', 'unicorn', 'phoenix_chick', 'octopus'],
  mythical:  ['ice_fox', 'griffin', 'kitsune'],
  legendary: ['golden_dragon', 'cosmic_whale', 'rainbow_unicorn', 'sun_lion'],
};

const ANIMAL_INFO = {};
for (const [rarity, list] of Object.entries(ANIMALS)) {
  for (const id of list) {
    ANIMAL_INFO[id] = { id, rarity, emoji: e(id), name: id.replace(/_/g, ' ') };
  }
}

function rarityInfo(key) {
  return RARITIES.find((r) => r.key === key) || RARITIES[0];
}

function rollRarity(luck = 0) {
  // luck (0-100) slightly shifts weight from common to higher tiers
  const l = Math.max(0, Math.min(100, luck));
  const adjusted = RARITIES.map((r) => {
    let w = r.weight;
    if (r.key === 'common') w = Math.max(10, w - l * 0.45);
    if (r.key === 'uncommon') w = w + l * 0.12;
    if (r.key === 'rare') w = w + l * 0.12;
    if (r.key === 'epic') w = w + l * 0.10;
    if (r.key === 'mythical') w = w + l * 0.07;
    if (r.key === 'legendary') w = w + l * 0.04;
    return { ...r, weight: w };
  });
  const total = adjusted.reduce((s, r) => s + r.weight, 0);
  let roll = Math.random() * total;
  for (const r of adjusted) {
    roll -= r.weight;
    if (roll <= 0) return rarityInfo(r.key);
  }
  return RARITIES[0];
}

function rollAnimal(luck = 0) {
  const rarity = rollRarity(luck);
  const list = ANIMALS[rarity.key];
  const id = list[Math.floor(Math.random() * list.length)];
  return { ...ANIMAL_INFO[id], rarityKey: rarity.key, rarityName: rarity.name, rarityEmoji: e(rarity.emojiKey), sell: rarity.sell, points: rarity.points };
}

function huntAnimals(luck = 0) {
  const count = 1 + Math.floor(Math.random() * 3); // 1-3
  const out = [];
  for (let i = 0; i < count; i++) out.push(rollAnimal(luck));
  return out;
}

function rarityEmoji(rarity) {
  const r = rarityInfo(rarity);
  return e(r.emojiKey);
}

function animalEmoji(id) {
  const a = ANIMAL_INFO[id];
  return a ? a.emoji : '❔';
}

module.exports = { RARITIES, ANIMALS, ANIMAL_INFO, rarityInfo, rollAnimal, huntAnimals, rarityEmoji, animalEmoji };
