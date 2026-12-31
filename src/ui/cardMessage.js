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

// Discord rejects a message that repeats a custom id, and a card has one pill
// per fact, so every pill gets its own id. A per-process counter is enough:
// uniqueness only has to hold inside one message.
let pillSeq = 0;

// A pill: a disabled button used as the value chip, exactly like the cards.
function pill(value, { emoji } = {}) {
  pillSeq += 1;
  const button = new ButtonBuilder()
    .setCustomId(`card:noop:${pillSeq}`)
    .setLabel(String(value))
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);
  if (emoji) button.setEmoji(emoji);
  return button;
}

// The banner block of a card: big title, small line under it.
function titleBlock(title, subtitle) {
  const parts = [new TextDisplayBuilder().setContent(`## ${title}`)];
  if (subtitle) parts.push(new TextDisplayBuilder().setContent(`-# ${subtitle}`));
  return parts;
}

// One fact row: label text with the value pill on the far side.
function statRow(label, value, options = {}) {
  const section = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${label}**`))
    .setButtonAccessory(pill(value, options));
  return section;
}

// A row that carries its own emoji and a one-line description under the name.
function detailRow(headline, description) {
  const body = description ? `${headline}\n-# ${description}` : headline;
  return new TextDisplayBuilder().setContent(body);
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

// Assemble a card: accent colour, title block, then the parts in order.
function card({ accent = 0x2b2d31, title, subtitle, intro, parts = [], actionRow = null }) {
  const container = new ContainerBuilder().setAccentColor(accent);
  if (title) container.addTextDisplayComponents(...titleBlock(title, subtitle));
  if (intro) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(intro));
  for (const part of parts) {
    if (!part) continue;
    container.addSeparatorComponents(divider());
    if (part instanceof SectionBuilder) container.addSectionComponents(part);
    else container.addTextDisplayComponents(part);
  }
  if (actionRow) container.addActionRowComponents(actionRow);
  return container;
}

function buttonRow(buttons) {
  return new ActionRowBuilder().addComponents(...buttons);
}

module.exports = { pill, titleBlock, statRow, detailRow, divider, card, buttonRow, banner };
