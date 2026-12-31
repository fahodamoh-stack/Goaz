'use strict';

const ui = require('../ui');

const RULES_TITLE = 'rules';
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

function rulesBlockquote() {
  const lines = [];
  for (const rule of RULES) {
    lines.push(`**${rule.heading}**`, rule.text);
  }
  return lines.map((line) => `> ${line}`).join('\n');
}

function buildRulesPayload() {
  // One card only: title, one intro line, the rules in a single quoted block.
  const embed = ui.card.longform({ title: RULES_TITLE, intro: RULES_INTRO, body: rulesBlockquote() });
  return {
    embeds: [embed],
    // Reposting the rules must never ping anyone.
    allowedMentions: { parse: [] },
  };
}

module.exports = { buildRulesPayload, RULES, RULES_INTRO };
