'use strict';

// The card look, built out of Components V2 instead of a generated image.
//
// Every surface he asked for follows the same rhythm, taken from the cards he
// sent: a title block (big title, one small subtitle under it), then a row per
// fact with the label on one side and the value in a pill, then a closing line.
// Nothing here draws anything; a "banner" is a title block, not an image.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  SectionBuilder,
} = require('discord.js');
const { emojiFor } = require('./fieldEmoji');

// The member's picture, at real size.
//
// A section thumbnail is 85x85 and reads as an icon beside a line. A media
// gallery shows one image at its own shape, capped at 600x350, so the same
// avatar fills the card instead of sitting in the corner. The URL asks the CDN
// for 512 px, so the big copy has pixels to spare on a phone.
const AVATAR_SIZE = 512;

function avatarUrl(user, size = AVATAR_SIZE) {
  const holder = user && typeof user.displayAvatarURL === 'function' ? user : user?.user;
  const fn = holder?.displayAvatarURL;
  if (typeof fn !== 'function') return null;
  try {
    const url = fn.call(holder, { size, extension: 'png', forceStatic: false });
    return typeof url === 'string' && url ? url : null;
  } catch (_) {
    return null;
  }
}

// The member's picture as a card block, or null when there is no avatar.
function avatarBlock(url) {
  if (!url) return null;
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(String(url)));
}

// A row label with the bot's own emoji in front of it, resolved by id against
// the fetched application emoji set (fieldEmoji owns that lookup).
function labelled(guild, field, text) {
  const emoji = field ? emojiFor(guild, field) : '';
  // The label starts at the left edge with its emoji, in every script: an
  // Arabic label would otherwise lay out from the right and put the emoji on
  // the far side of the row.
  return emoji ? `\u200E${emoji} **${text}**` : `\u200E**${text}**`;
}

// A role may only be mentioned when it is a real role of this guild that the
// member does not already have by default. At level 1, or when the configured
// id is @everyone or the guild's own default role, the tier is plain text: the
// card never pings a whole tier and never pings the base role.
function roleMention(guild, roleId) {
  if (!roleId || !guild) return null;
  const id = String(roleId);
  if (String(guild.id) === id) return null;
  const everyone = guild.roles?.everyone || null;
  if (everyone && String(everyone.id) === id) return null;
  const role = guild.roles?.cache?.get ? guild.roles.cache.get(id) : null;
  if (!role) return null;
  if (String(role.id) === String(guild.id) || role.name === '@everyone') return null;
  return `<@&${id}>`;
}

// Every pill is a disabled button, and two components in one message can never
// share a custom id (50035 COMPONENT_CUSTOM_ID_DUPLICATED). Each id is unique
// per card instance and carries the caller's seed - the member id and the
// message id - when there is one.
let pillSeq = 0;

function uniqueCustomId(seed) {
  pillSeq = (pillSeq + 1) % 1000000;
  const head = seed ? `card:${String(seed).replace(/[^\w:.-]/g, '').slice(0, 40)}` : 'card:noop';
  return `${head}:${pillSeq.toString(36)}`.slice(0, 100);
}

// A pill: a disabled button used as the value chip, exactly like the cards.
function pill(value, { emoji, id, seed } = {}) {
  const button = new ButtonBuilder()
    .setCustomId(id || uniqueCustomId(seed))
    .setLabel(String(value))
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);
  if (emoji) button.setEmoji(emoji);
  return button;
}

// The banner block of a card: big title, small line under it.
function titleBlock(title, subtitle) {
  // Left-to-right base so the title always starts with its emoji at the left
  // edge, whatever script the words are in.
  const parts = [new TextDisplayBuilder().setContent(`## \u200E${title}`)];
  if (subtitle) parts.push(new TextDisplayBuilder().setContent(`-# ${subtitle}`));
  return parts;
}

// One fact row: label text with the value pill on the far side. Passing a
// field (with the guild) puts the bot's emoji in front of the label, so the
// text carries the same emoji set as the title.
function statRow(label, value, options = {}) {
  const { guild, field, ...pillOptions } = options;
  const text = field ? labelled(guild, field, label) : `**${label}**`;
  const section = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
    .setButtonAccessory(pill(value, pillOptions));
  return section;
}

// A row whose value has to stay a live mention: a mention inside a button
// label only prints its raw id, so the value rides in the row's text instead.
function mentionRow(label, value, options = {}) {
  const { guild, field } = options;
  const emoji = field ? emojiFor(guild, field) : '';
  const head = `${emoji ? `${emoji} ` : ''}**${label}**`;
  // The label leads from the left, the way the pill rows read, so a mention
  // never lands on the far side of an Arabic line.
  return new TextDisplayBuilder().setContent(`\u200E${head} ${value}`.trim());
}

// A row that carries its own emoji and a one-line description under the name.
function detailRow(headline, description) {
  // Left-to-right base direction: the headline sits at the left edge like every
  // other row label, and the value follows it. Without this an Arabic line lays
  // out from the right and the same rows read mirrored against the pill rows.
  const body = description ? `\u200E${headline}\n-# ${description}` : `\u200E${headline}`;
  return new TextDisplayBuilder().setContent(body);
}

// A fact row: the value in a pill when it fits one, otherwise the same label
// with the value on its own line under it. A Discord button label is capped at
// 80 characters, so a long reason can never ride in a pill.
const PILL_MAX = 60;

function factRow(label, value, options = {}) {
  const text = String(value ?? '');
  if (text.length > PILL_MAX) {
    const { guild, field } = options;
    const emoji = field ? emojiFor(guild, field) : '';
    return detailRow(`${emoji ? `${emoji} ` : ''}**${label}**`, text);
  }
  return statRow(label, text, options);
}

function divider() {
  return new SeparatorBuilder().setDivider(true).setSpacing(1);
}

// The banner of a card: the picture the owner sent, referenced by the name it
// was uploaded under (`attachment://glory-banner.jpg`). Nothing is drawn and
// nothing is fetched from a link.
function banner(name) {
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${name}`));
}

// Assemble a card: the member's picture, accent colour, title block, then the
// parts in order. `avatar` is the avatar URL (see avatarUrl).
function card({
  accent = 0x2b2d31,
  avatar = null,
  title,
  subtitle,
  intro,
  parts = [],
  actionRow = null,
  // A dense stat list reads as one block: the picture, then the rows with no
  // rule between them. Dividers are for groups, not for every line.
  separators = true,
}) {
  const container = new ContainerBuilder().setAccentColor(accent);
  const picture = avatarBlock(avatar);
  if (picture) container.addMediaGalleryComponents(picture);
  if (title) container.addTextDisplayComponents(...titleBlock(title, subtitle));
  if (intro) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(intro));
  for (const part of parts) {
    if (!part) continue;
    if (separators) container.addSeparatorComponents(divider());
    if (part instanceof SectionBuilder) container.addSectionComponents(part);
    else container.addTextDisplayComponents(part);
  }
  if (actionRow) container.addActionRowComponents(actionRow);
  return container;
}

function buttonRow(buttons) {
  return new ActionRowBuilder().addComponents(...buttons);
}

module.exports = {
  pill,
  titleBlock,
  statRow,
  factRow,
  mentionRow,
  detailRow,
  roleMention,
  divider,
  card,
  buttonRow,
  banner,
  labelled,
  avatarUrl,
  avatarBlock,
  AVATAR_SIZE,
};
