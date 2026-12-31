'use strict';

const { EmbedBuilder } = require('discord.js');
const { COLORS } = require('../../utils/embedStyle');

// The owner's card shape: a lowercase bold title, one intro line, then a single
// quoted body block of bold sections. No footer, no timestamp, no fields.
// Kept local to the games so this branch lands on its own; `card()` is the one
// call site to swap for the shared renderer once that branch is merged.
const ACRONYM = /^[A-Z0-9]{2,5}$/;
const MAX = 3900;

function lowerTitle(title) {
  return String(title || '')
    .trim()
    .split(/\s+/)
    .map((word) => {
      const bare = word.replace(/[^\p{L}\p{N}]/gu, '');
      if (!bare || !/[A-Za-z]/.test(bare)) return word; // Arabic and emoji keep their shape
      if (ACRONYM.test(bare)) return word; // XP, RPS, XO
      return word.toLowerCase();
    })
    .join(' ');
}

function quote(lines) {
  // A section can carry a whole list: every physical line stays inside the
  // quote, otherwise the rest of the list spills out of the card.
  return lines
    .flatMap((line) => String(line === undefined || line === null ? '' : line).split('\n'))
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n');
}

function sectionLines(sections = []) {
  const lines = [];
  for (const section of sections) {
    if (!section) continue;
    if (section.heading) lines.push(`**${section.heading}**`);
    if (section.label) lines.push(section.text ? `**${section.label}** ${section.text}` : `**${section.label}**`);
    else if (section.text) lines.push(section.text);
  }
  return lines;
}

function card({ title, intro = '', sections = [], body = [], color = COLORS.neutral }) {
  const parts = [`**${lowerTitle(title)}**`];
  if (intro) parts.push(intro);
  const lines = [...sectionLines(sections), ...body.filter((l) => l !== undefined && l !== null)];
  if (lines.length) parts.push(quote(lines));
  const description = parts.join('\n\n').slice(0, MAX);
  return { embeds: [new EmbedBuilder().setColor(color).setDescription(description)], allowedMentions: { parse: [] } };
}

module.exports = { card, lowerTitle, quote };
