'use strict';

const { EmbedBuilder } = require('discord.js');
const { quoteLines, truncateText, LIMITS } = require('../utils/embedStyle');

// The house card used by every security feature:
//   - a lowercase bold title,
//   - one quoted body (all detail lines inside a single "> " field),
//   - no footer at all.
// The body shape is exactly what embedStyle.isHouseBody() recognises, so the
// global restyle hook in src/utils/embedStyle.js leaves these cards untouched.
const ZERO_WIDTH = '\u200b';

const COLORS = Object.freeze({
  neutral: 0x2b2d31,
  success: 0x57f287,
  error: 0xed4245,
  warning: 0xfee75c,
});

/**
 * @param {string} title
 * @param {number} [limit]
 * @returns {string}
 */
function houseTitle(title, limit = LIMITS.title) {
  const text = truncateText(
    String(title || '')
      .trim()
      .toLowerCase(),
    Math.max(1, limit - 4),
  );
  return text ? `**${text}**` : '';
}

/**
 * Build one house-style card.
 * @param {{
 *   title?: string,
 *   lines?: (string | { name?: string, value?: string } | null | undefined)[],
 *   color?: number,
 * }} spec
 * @returns {EmbedBuilder}
 */
function securityCard({ title = '', lines = [], color = COLORS.neutral } = {}) {
  const embed = new EmbedBuilder().setColor(color);
  const heading = houseTitle(title);
  if (heading) embed.setTitle(heading);
  const body = quoteLines((lines || []).filter(Boolean));
  if (body) embed.addFields({ name: ZERO_WIDTH, value: body });
  return embed;
}

/**
 * Ready-to-send payload for one card.
 * @param {Parameters<typeof securityCard>[0]} spec
 * @returns {{ embeds: EmbedBuilder[] }}
 */
function cardPayload(spec) {
  return { embeds: [securityCard(spec)] };
}

module.exports = { securityCard, cardPayload, houseTitle, COLORS, ZERO_WIDTH };
