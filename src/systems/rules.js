'use strict';

const { EmbedBuilder } = require('discord.js');

const RULES_TITLE = 'Rules';
const RULES_INTRO = 'Please follow these rules to keep the server clean and enjoyable for everyone.';

// Owner-provided rules wording.
const RULES = [
  {
    heading: 'No harassment or toxic behavior',
    text: 'Excessive disrespect, targeting members, threats, or starting arguments is not tolerated.',
  },
  {
    heading: 'No advertising',
    text: 'Do not promote servers, services, socials, products, or unrelated projects without permission.',
  },
  {
    heading: 'No spam or flooding',
    text: 'Avoid message spam, excessive mentions, repeated characters, or disruptive behavior.',
  },
  {
    heading: 'No bypassing moderation',
    text: 'Attempting to avoid filters, punishments, restrictions, or alternate account enforcement is prohibited.',
  },
  {
    heading: 'Keep content appropriate',
    text: 'NSFW, graphic, hateful, or otherwise inappropriate content is not allowed anywhere in the server.',
  },
  {
    heading: 'Respect staff decisions',
    text: 'Staff instructions should be followed. If you have concerns, handle them calmly through support.',
  },
  {
    heading: 'Do not abuse bot features',
    text: 'Exploiting commands, bugs, automation, or unintended behavior without testing at the request of staff may result in restrictions.',
  },
  {
    heading: 'Avoid unnecessary drama',
    text: 'Personal conflicts, callouts, and community drama should be kept out of the server.',
  },
  {
    heading: 'Use common sense',
    text: 'Not every situation can be covered by a written rule. Use reasonable judgment when interacting here.',
  },
];

function rulesDescription() {
  const body = RULES.map((rule, i) => `**${i + 1}. ${rule.heading}**\n${rule.text}`).join('\n\n');
  return `${RULES_INTRO}\n\n${body}`;
}

function buildRulesPayload() {
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(RULES_TITLE).setDescription(rulesDescription());
  return {
    embeds: [embed],
    // Reposting the rules must never ping anyone.
    allowedMentions: { parse: [] },
  };
}

module.exports = { buildRulesPayload, RULES, RULES_INTRO };
