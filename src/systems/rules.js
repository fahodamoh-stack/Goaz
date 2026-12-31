'use strict';

const {
  AttachmentBuilder,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { LOG_EMOJI_IDS } = require('../logs/logEmojis');
const { resolveEmojiText } = require('../utils/emoji');

// The rules card is one Components V2 card: the server banner on top, a
// lowercase bold title, one short intro line, then every rule in the quoted
// body — a bold heading, its text under it, and a blank quoted line between
// rules. It is V2 rather than a classic embed because a classic embed always
// draws its image below the text; a container keeps the banner at the top where
// the owner wants it, and it holds all nine rules in one card (a single embed
// field stops at 1024 characters, the rules are longer than that).
const RULES_TITLE = 'rules';
const RULES_INTRO = 'Please follow these rules to keep the server clean and enjoyable for everyone.';
const RULES_IMAGE = 'rules.gif';
const ACCENT = 0x2b2d31;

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

// One of the bot's own application emojis heads each rule: [map, key]. The ids
// are the ones already in the repo - the logging map first, then config.emojis
// for the few rules it has nothing for - so nothing here is invented. An id
// that no longer resolves simply drops out and the rule keeps its plain text.
const RULE_EMOJIS = [
  ['config', 'angryCat'], // 1 no harassment - the cross face
  ['config', 'thumbsDown'], // 2 no advertising - a clear no
  ['log', 'bulkDelete'], // 3 no spam - the bin spam ends in
  ['log', 'timeout'], // 4 no bypassing moderation - the caution mark
  ['log', 'error'], // 5 keep content appropriate
  ['config', 'moderator'], // 6 respect staff
  ['log', 'server'], // 7 no abusing bot features - the bot/settings gear
  ['config', 'comment'], // 8 no drama - the talking bubble
  ['log', 'check'], // 9 common sense - the tick
];

// The emoji id for a rule, or null when that map has no id for it.
function ruleEmojiId(app, [source, key] = []) {
  if (source === 'log') return LOG_EMOJI_IDS[key] || null;
  if (source === 'config') return app?.config?.emojis?.[key] || null;
  return null;
}

// The quoted body, rule by rule: every line carries the "> " bar, so Discord
// draws one continuous accent line down the whole list.
async function rulesBody(app, rules = RULES) {
  const lines = [];
  for (const [index, rule] of rules.entries()) {
    if (index) lines.push('>');
    const id = ruleEmojiId(app, RULE_EMOJIS[index]);
    const emoji = id ? await resolveEmojiText(app?.client, id) : '';
    lines.push(`> ${emoji ? `${emoji} ` : ''}**${index + 1}. ${rule.heading}**`);
    for (const line of String(rule.text).split('\n')) lines.push(`> ${line}`);
  }
  return lines.join('\n');
}

async function rulesDescription(app) {
  return `${RULES_INTRO}\n\n${await rulesBody(app)}`;
}

// The card, ready to send. The banner is attached from the repo assets so the
// panel never depends on an expiring CDN link; if the file is missing the card
// still goes out, just without it.
async function buildRulesPayload(app) {
  const asset = app?.assets?.readImage?.(RULES_IMAGE);
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  if (asset) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${RULES_IMAGE}`)),
    );
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${RULES_TITLE}**`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(RULES_INTRO));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(await rulesBody(app)));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Glory'));

  const payload = {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    // Reposting the rules must never ping anyone.
    allowedMentions: { parse: [] },
  };
  if (asset) payload.files = [new AttachmentBuilder(asset.buffer, { name: RULES_IMAGE })];
  return payload;
}

module.exports = {
  buildRulesPayload,
  RULES,
  RULES_INTRO,
  RULES_TITLE,
  RULES_IMAGE,
  RULE_EMOJIS,
  ruleEmojiId,
  rulesBody,
  rulesDescription,
};
