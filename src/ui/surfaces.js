'use strict';

// Rebuilt message surfaces on the same card engine as the level cards
// (src/cards/*): one frame, one type scale, one accent rule, Arabic first.
// The level/coin files stay owned by the cards agent; this module only reads
// their tokens and primitives.

const { Card } = require('../cards/primitives');
const { themeFor, alpha } = require('../cards/theme');
const { emojiImages } = require('./icons');
const { group, localeOf } = require('../cards/format');
const { avatarFor } = require('../cards/rankCard');

// The card engine takes its accent per card (the level card uses the tier
// colour). Brand surfaces have no tier, so they share one accent.
const BRAND_ACCENT = '#8b7bff';

function designOf(app) {
  return app.config.rankCard?.design || 'ascend';
}

function chrome(card, accent, strength = 0.14) {
  const { t } = card;
  card.paintBase();
  card.glow(card.rtl ? card.w - 70 : 70, 0, 220, accent, strength);
  card.hairlineBorder();
  if (t.design === 'aurora') card.grain(0.6);
}

// ------------------------------------------------------------------ welcome

async function renderWelcomeCard(app, { member, memberCount, inviterName, banner, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const rtl = false;
  const pad = Math.round(width * 0.05);
  const avatarSize = Math.round(width * 0.105);
  const bannerH = Math.round(width * 0.24);
  const titleSize = Math.round(width * 0.05);
  const bodySize = Math.round(width * 0.026);
  const dividerY = pad + avatarSize + 18;
  const titleY = dividerY + 16 + titleSize;
  const bodyY = titleY + 12 + bodySize;
  const metaY = bodyY + Math.round(bodySize * 2.6);
  const bannerY = metaY + 18;
  const height = bannerY + bannerH + pad;
  const card = new Card({ width, height, scale, rtl, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.2);

  const avatar = await avatarFor(app, member, 200);
  card.avatar({
    image: avatar,
    initials: Array.from(String(member.displayName || 'M'))[0],
    sx: pad,
    y: pad,
    size: avatarSize,
    shape: 'circle',
    ring: BRAND_ACCENT,
    ringWidth: 2,
  });

  const textX = pad + avatarSize + 14;
  const nameFit = width - textX - pad - 90;
  card.text(member.displayName || 'Member', textX, pad + Math.round(avatarSize * 0.42), {
    size: Math.round(width * 0.032),
    weight: 'semibold',
    fit: nameFit,
  });
  card.label('New member', textX, pad + Math.round(avatarSize * 0.72), { color: BRAND_ACCENT });
  card.label('GLORY', width - pad, pad + 12, { align: 'end' });

  card.divider(pad, pad + avatarSize + 18, width - pad * 2);

  card.text('Welcome to GLORY', pad, titleY, { size: titleSize, weight: 'bold', align: 'start' });
  card.text('Read the rules first, then start talking to people. If you need help, open a ticket.', pad, bodyY, {
    size: bodySize,
    weight: 'regular',
    color: theme.inkSoft,
    align: 'start',
    lines: 2,
    fit: width - pad * 2,
  });
  card.label(`${group(memberCount)} members`, pad, metaY, { color: theme.inkMuted });
  if (inviterName) card.label(`Invited by ${inviterName}`, width - pad, metaY, { color: theme.inkMuted, align: 'end' });

  let y = bannerY;
  if (banner) {
    card.clip(card.box(pad, y, width - pad * 2, bannerH), 14, () => {
      const s = Math.max((width - pad * 2) / banner.width, bannerH / banner.height);
      card.ctx.drawImage(
        banner,
        pad + ((width - pad * 2) - banner.width * s) / 2,
        y,
        banner.width * s,
        banner.height * s,
      );
    });
  }
  return card.toBuffer();
}

// -------------------------------------------------------------- ticket panel

async function renderTicketPanelCard(app, { types, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = Math.round(width * 0.05);
  const rowH = 54;
  const titleSize = Math.round(width * 0.045);
  const bodySize = Math.round(width * 0.026);
  const titleY = pad + 26 + titleSize;
  const bodyY = titleY + 14 + bodySize;
  const dividerY = bodyY + Math.round(bodySize * 2.6);
  const listY = dividerY + 18;
  const height = listY + types.length * rowH + pad - 6;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.16);

  card.label('SUPPORT', width - pad, pad + 10, { align: 'end', color: BRAND_ACCENT });
  card.text('Open a ticket', pad, titleY, { size: titleSize, weight: 'bold' });
  card.text('Pick a ticket type from the buttons below and describe the problem once. The support team will reach you as soon as they can.', pad, bodyY, {
    size: bodySize,
    weight: 'regular',
    color: theme.inkSoft,
    lines: 2,
    fit: width - pad * 2,
  });
  card.divider(pad, dividerY, width - pad * 2);
  let y = listY;

  const icons = await emojiImages(app, types.map((t) => t.iconKey).filter(Boolean));
  for (const type of types) {
    const iconSize = 26;
    const icon = icons[type.iconKey] || null;
    if (icon) card.icon(icon, pad, y + 2, iconSize);
    const textX = pad + (icon ? iconSize + 12 : 0);
    card.text(type.label, textX, y + 18, { size: Math.round(width * 0.03), weight: 'semibold' });
    card.text(type.description, textX, y + 38, {
      size: Math.round(width * 0.024),
      weight: 'regular',
      color: theme.inkMuted,
      fit: width - textX - pad - 20,
    });
    y += rowH;
  }
  return card.toBuffer();
}

module.exports = { renderWelcomeCard, renderTicketPanelCard, BRAND_ACCENT };

// ---------------------------------------------------------------- shared row

// One label/value line inside a card: label on the reading edge, value on the
// far edge, hairline under. Never a quoted block, never a stack of mentions.
function line(card, y, { label, value, valueColor, strong = false }) {
  const { t } = card;
  card.text(label, card.pad ?? 20, y, { size: 12, weight: 'regular', color: t.inkMuted });
  card.text(String(value), card.w - (card.pad ?? 20), y, {
    size: 13,
    weight: strong ? 'semibold' : 'medium',
    color: valueColor || t.ink,
    align: 'end',
  });
  card.divider(card.pad ?? 20, y + 10, card.w - (card.pad ?? 20) * 2);
  return y + 30;
}

function padOf(width) {
  return Math.round(width * 0.05);
}

// ------------------------------------------------------------- ticket created

async function renderTicketCard(app, { record, requester, typeLabel, teamLabel, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const rows = 5;
  const titleSize = Math.round(width * 0.042);
  const height = pad + 22 + titleSize + 20 + rows * 30 + 26 + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.14);

  card.label('NEW TICKET', width - pad, pad + 10, { align: 'end', color: BRAND_ACCENT });
  const ticketNumber = `\u2066#${String(record.number).padStart(4, '0')}\u2069`;
  card.text(`Ticket ${ticketNumber}`, pad, pad + 22 + titleSize, {
    size: titleSize,
    weight: 'bold',
  });

  let y = pad + 22 + titleSize + 34;
  y = line(card, y, { label: 'Opened by', value: requester });
  y = line(card, y, { label: 'Type', value: typeLabel });
  y = line(card, y, { label: 'State', value: 'open', valueColor: theme.ink });
  y = line(card, y, { label: 'Team', value: teamLabel });
  y = line(card, y, { label: 'Opened at', value: new Date(record.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) });

  card.text('Describe the problem once here, without mentions. Support will reply as soon as they can.', pad, y + 4, {
    size: Math.round(width * 0.024),
    weight: 'regular',
    color: theme.inkMuted,
    fit: width - pad * 2,
  });
  return card.toBuffer();
}

// ----------------------------------------------------------------- shop page

// A locale layer for item names: the store keeps the server's role name, which
// is whatever the owner typed; when the bot speaks Arabic the display name is
// resolved here so a card never mixes scripts.
function itemName(item, locale) {
  const ar = item.nameAr || item.name_ar;
  if (locale === 'ar' && ar) return ar;
  return String(item.name || '');
}

// Price in Arabic reading order: the number sits at the reading edge, the unit
// word follows it, and every surface uses this one format.
function priceLine(card, sx, baseline, value, { size, color, weight = 'medium', unit = 'coins' }) {
  const text = `${group(value)} ${unit}`;
  card.text(text, sx, baseline, { size, weight, color, align: 'start', dir: 'ltr' });
  return card.measure(text, { size, weight });
}

// The shop is a product page: categories across the top, then one row per item.
// Every row carries its own small art slot, the name, the price and its own buy
// button, so nothing hides behind a dropdown and no row is taller than it needs.
async function renderShopPageCard(app, { categories, activeCategory, items, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const locale = localeOf(app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const contentW = width - pad * 2;
  const titleSize = Math.round(width * 0.045);
  const rowH = Math.round(width * 0.145);
  const rowGap = Math.round(width * 0.022);
  const stripY = pad + titleSize + 18;
  const gridY = stripY + 30 + 14;
  const height = gridY + items.length * rowH + (items.length - 1) * rowGap + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.16);

  card.text('ITEMS', pad, pad + titleSize * 0.82, { size: titleSize, weight: 'bold' });

  // Category strip: every category visible, one active, all with the article.
  let sx = pad;
  for (const category of categories) {
    const active = category === activeCategory;
    const size = Math.round(width * 0.026);
    const pillW = card.measure(category, { size, weight: 'semibold' }) + 24;
    card.roundRect(card.box(sx, stripY, pillW, 26), 13, active ? BRAND_ACCENT : theme.panelStrong, active ? null : theme.hairline);
    card.text(category, sx + 12, stripY + 17, {
      size,
      weight: 'semibold',
      color: active ? '#ffffff' : theme.inkSoft,
      align: 'start',
    });
    sx += pillW + 7;
  }

  items.forEach((item, i) => {
    const y = gridY + i * (rowH + rowGap);
    card.roundRect(card.box(pad, y, contentW, rowH), 12, theme.panel, theme.hairline);

    // Small square art slot at the reading edge, not a giant empty box.
    const slot = Math.round(rowH * 0.62);
    const slotX = pad + 12;
    const slotY = y + (rowH - slot) / 2;
    if (item.image) {
      card.clip(card.box(slotX, slotY, slot, slot), 8, () => {
        const s = Math.max(slot / item.image.width, slot / item.image.height);
        card.ctx.drawImage(item.image, slotX, slotY, item.image.width * s, item.image.height * s);
      });
    } else {
      // No artwork in the store row: a quiet accent mark in the slot, never a
      // letter that reads like a broken image.
      card.roundRect(card.box(slotX, slotY, slot, slot), 8, alpha(BRAND_ACCENT, 0.12), alpha(BRAND_ACCENT, 0.22));
      const mark = slot * 0.34;
      card.roundRect(card.box(slotX + (slot - mark) / 2, slotY + (slot - mark) / 2, mark, mark), mark / 2, alpha(BRAND_ACCENT, 0.55));
    }

    const textX = slotX + slot + 12;
    card.text(itemName(item, locale), textX, y + rowH / 2 - 4, {
      size: Math.round(width * 0.029),
      weight: 'semibold',
      align: 'start',
      fit: contentW - (textX - pad) - Math.round(width * 0.24),
    });
    priceLine(card, textX, y + rowH / 2 + 16, item.price, {
      size: Math.round(width * 0.025),
      color: theme.inkMuted,
    });

    // Buy button belongs to its row, on the far edge so it never sits over the name.
    const btnW = Math.round(width * 0.17);
    const btnH = Math.round(rowH * 0.48);
    const btnSx = width - pad - 12 - btnW;
    card.roundRect(card.box(btnSx, y + (rowH - btnH) / 2, btnW, btnH), 9, BRAND_ACCENT);
    card.text('Buy', btnSx + btnW / 2, y + (rowH - btnH) / 2 + btnH / 2 + Math.round(width * 0.009), {
      size: Math.round(width * 0.026),
      weight: 'semibold',
      color: '#ffffff',
      align: 'center',
    });
  });

  return card.toBuffer();
}

// --------------------------------------------------------------- leaderboard

async function renderLeaderboardCard(app, { title, subtitle, rows, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const titleSize = Math.round(width * 0.045);
  const rowH = 46;
  const height = pad + 22 + titleSize + 18 + rows.length * rowH + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.16);

  card.label('LEADERBOARD', width - pad, pad + 10, { align: 'end', color: BRAND_ACCENT });
  card.text(title, pad, pad + 22 + titleSize, { size: titleSize, weight: 'bold' });
  if (subtitle) {
    card.text(subtitle, pad, pad + 22 + titleSize + 20, {
      size: Math.round(width * 0.024),
      weight: 'regular',
      color: theme.inkMuted,
      fit: width - pad * 2,
    });
  }

  let y = pad + 22 + titleSize + 18 + (subtitle ? 16 : 0);
  rows.forEach((row, i) => {
    const top3 = i < 3;
    const numSize = Math.round(width * 0.034);
    card.text(String(i + 1), pad, y + numSize, {
      size: numSize,
      weight: 'bold',
      color: top3 ? BRAND_ACCENT : theme.inkFaint,
      dir: 'ltr',
      align: 'start',
    });
    card.text(row.name, pad + Math.round(width * 0.065), y + numSize - 2, {
      size: Math.round(width * 0.028),
      weight: top3 ? 'semibold' : 'medium',
      align: 'start',
      fit: width - pad * 2 - Math.round(width * 0.26),
    });
    card.text(group(row.value), width - pad, y + numSize - 2, {
      size: Math.round(width * 0.028),
      weight: 'medium',
      color: theme.inkSoft,
      align: 'end',
    });
    if (i < rows.length - 1) card.divider(pad, y + rowH - 12, width - pad * 2);
    y += rowH;
  });
  return card.toBuffer();
}

module.exports = {
  renderWelcomeCard,
  renderTicketPanelCard,
  renderTicketCard,
  renderShopPageCard,
  renderLeaderboardCard,
  renderRulesCard,
  renderHelpCard,
  renderLogCard,
  renderServerCard,
  BRAND_ACCENT,
};

// -------------------------------------------------------------------- rules

// The V2 shape from feat/rules-card: the owner's animated banner at the top,
// the lowercase title, one intro line, then every rule with its own number and
// heading. The rules are his wording, so they stay verbatim and the card keeps
// LTR text inside the same Ascend frame.
const RULES_TITLE = 'rules';
const RULES_INTRO = 'Please follow these rules to keep the server clean and enjoyable for everyone.';

async function renderRulesCard(app, { rules, banner, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const contentW = width - pad * 2;
  const titleSize = Math.round(width * 0.046);
  const bodySize = Math.round(width * 0.0255);
  const headSize = Math.round(width * 0.029);
  const bannerH = banner ? Math.round(width * 0.26) : 0;

  // Measure the rule blocks first so the canvas is exactly as tall as content.
  const card = new Card({ width, height: 10, scale, rtl: false, theme, accent: BRAND_ACCENT });
  let probe = 0;
  const blocks = rules.map((rule, i) => {
    const _head = card.text(`${i + 1}. ${rule.heading}`, pad + 26, 0, {
      size: headSize,
      weight: 'semibold',
      fit: contentW - 26,
      lines: 1,
    });
    const bodyLines = Math.ceil(
      card.measure(rule.text, { size: bodySize, weight: 'regular' }) / (contentW - 26),
    );
    const height = headSize + 6 + Math.min(3, Math.max(1, bodyLines)) * Math.round(bodySize * 1.45) + 16;
    const block = { rule, i, height };
    probe += height;
    return block;
  });

  const height = bannerH + pad + titleSize + 14 + 22 + 18 + probe + pad;
  const final = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  final.paintBase();

  if (banner) {
    final.clip(final.box(0, 0, width, bannerH), 0, () => {
      const s = Math.max(width / banner.width, bannerH / banner.height);
      final.ctx.drawImage(banner, (width - banner.width * s) / 2, 0, banner.width * s, banner.height * s);
    });
  }

  let y = bannerH + pad;
  final.text(RULES_TITLE, pad, y + titleSize * 0.8, { size: titleSize, weight: 'bold' });
  y += titleSize + 14;
  final.text(RULES_INTRO, pad, y + 10, {
    size: bodySize,
    weight: 'regular',
    color: theme.inkMuted,
    fit: contentW,
    lines: 2,
    lineHeight: Math.round(bodySize * 1.4),
  });
  y += 22 + 18;

  for (const block of blocks) {
    // Number badge: his per-rule emoji lives in the app emoji map, which is a
    // live CDN asset, so offline renders show the number in its place.
    final.roundRect(final.box(pad, y, 20, 20), 6, alpha(BRAND_ACCENT, 0.16));
    final.text(String(block.i + 1), pad + 10, y + 14, {
      size: Math.round(width * 0.024),
      weight: 'semibold',
      color: BRAND_ACCENT,
      align: 'center',
      dir: 'ltr',
    });
    final.text(block.rule.heading, pad + 26, y + headSize - 2, {
      size: headSize,
      weight: 'semibold',
      fit: contentW - 26,
      lines: 1,
    });
    const bodyTop = y + headSize + 6;
    final.text(block.rule.text, pad + 26, bodyTop + bodySize, {
      size: bodySize,
      weight: 'regular',
      color: theme.inkMuted,
      fit: contentW - 26,
      lines: 3,
      lineHeight: Math.round(bodySize * 1.45),
    });
    y += block.height;
  }

  return final.toBuffer();
}

// --------------------------------------------------------------------- help

// One row per command: the Latin command name sits alone on its line, the
// Arabic description under it, and the card speaks one language throughout.
function renderHelpCard(app, { groups, prefix, title, subtitle, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const contentW = width - pad * 2;
  const titleSize = Math.round(width * 0.046);
  const nameSize = Math.round(width * 0.029);
  const descSize = Math.round(width * 0.0245);
  const catSize = Math.round(width * 0.023);

  const probe = new Card({ width, height: 10, scale, rtl: false, theme, accent: BRAND_ACCENT });
  let body = 0;
  const plan = groups.map((group) => {
    const rows = group.commands.map((cmd) => {
      const lines = Math.min(
        2,
        Math.max(1, Math.ceil(probe.measure(cmd.description || '', { size: descSize, weight: 'regular' }) / (contentW - 12))),
      );
      const height = nameSize + 4 + lines * Math.round(descSize * 1.45) + 14;
      body += height;
      return { cmd, height };
    });
    body += 28;
    return { group, rows };
  });

  const height = pad + titleSize + 12 + 22 + 18 + body + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.16);

  let y = pad;
  card.text(title, pad, y + titleSize * 0.82, { size: titleSize, weight: 'bold' });
  y += titleSize + 12;
  card.text(subtitle, pad, y + 12, {
    size: descSize,
    weight: 'regular',
    color: theme.inkMuted,
    fit: contentW,
    align: 'start',
  });
  y += 22 + 18;

  for (const { group, rows } of plan) {
    card.text(group.name, pad, y + catSize, {
      size: catSize,
      weight: 'semibold',
      color: theme.inkSoft,
      align: 'start',
    });
    y += 28;
    for (const { cmd, height } of rows) {
      // The name is its own run: Latin, LTR, on the reading edge, alone.
      // LTR isolate: the prefix dot can never drift to the other side of a
      // Latin name inside an RTL card.
      card.text(`\u2066${prefix}${cmd.name}\u2069`, pad, y + nameSize - 3, {
        size: nameSize,
        weight: 'semibold',
        dir: 'ltr',
        align: 'start',
      });
      card.text(cmd.description || '', pad, y + nameSize + descSize, {
        size: descSize,
        weight: 'regular',
        color: theme.inkMuted,
        fit: contentW,
        lines: 2,
        lineHeight: Math.round(descSize * 1.45),
        align: 'start',
      });
      y += height;
      card.divider(pad, y - 12, contentW);
    }
  }

  return card.toBuffer();
}

// ---------------------------------------------------------------- log card

// One event, one card, every fact exactly once: the member is named at the top,
// their id appears once in the rows, and the timestamp appears once in the
// footer. No field repeats another.
async function renderLogCard(app, { label, event, member, rows, footer, avatar, accent = BRAND_ACCENT, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const contentW = width - pad * 2;
  const headSize = Math.round(width * 0.033);
  const rowH = Math.round(width * 0.062);
  const avatarSize = Math.round(width * 0.1);
  const height = pad + 18 + 26 + 16 + avatarSize + 18 + rows.length * rowH + 34 + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent });
  chrome(card, accent, 0.14);

  card.label(label, width - pad, pad + 12, { align: 'end', color: accent });
  const headY = pad + 18 + 26;
  card.text(event, pad, headY, { size: headSize, weight: 'bold' });

  let y = headY + 16;
  if (avatar) {
    card.avatar({
      image: avatar,
      initials: member?.initials,
      sx: pad,
      y,
      size: avatarSize,
      shape: 'circle',
      ring: accent,
      ringWidth: 2,
    });
    card.text(member?.name || '', pad + avatarSize + 14, y + Math.round(avatarSize * 0.45), {
      size: Math.round(width * 0.03),
      weight: 'semibold',
      align: 'start',
      fit: contentW - avatarSize - 14,
    });
    card.text(member?.handle || '', pad + avatarSize + 14, y + Math.round(avatarSize * 0.82), {
      size: Math.round(width * 0.024),
      weight: 'regular',
      color: theme.inkMuted,
      align: 'start',
      fit: contentW - avatarSize - 14,
    });
    y += avatarSize + 18;
  }

  for (const row of rows) {
    card.text(row.label, pad, y + 20, { size: Math.round(width * 0.024), weight: 'regular', color: theme.inkMuted, align: 'start' });
    card.text(row.value, width - pad, y + 20, {
      size: Math.round(width * 0.026),
      weight: 'medium',
      align: 'end',
      dir: 'auto',
      fit: contentW - Math.round(width * 0.3),
    });
    card.divider(pad, y + 28, contentW);
    y += rowH;
  }

  if (footer) {
    card.text(footer, pad, y + 16, {
      size: Math.round(width * 0.022),
      weight: 'regular',
      color: theme.inkFaint,
      align: 'start',
      dir: 'ltr',
    });
  }

  return card.toBuffer();
}

// ---------------------------------------------------------------------- ser

// The server identity card from the ser branch: who this server is, its four
// numbers, and the one identity change Discord actually allows (the nickname).
// A bot account has a single global avatar, so the picture is explained, never
// faked.
async function renderServerCard(app, { guild, icon, stats, actions, note, width = 520 }) {
  const theme = themeFor(designOf(app), app.config);
  const scale = Number(app.config.rankCard?.scale || 3);
  const pad = padOf(width);
  const contentW = width - pad * 2;
  const titleSize = Math.round(width * 0.042);
  const iconSize = Math.round(width * 0.12);
  const statH = Math.round(width * 0.15);
  const btnH = Math.round(width * 0.075);
  const height =
    pad + 18 + titleSize + 16 + iconSize + 20 + statH + 18 + actions.length * (btnH + 8) + 14 + 26 + pad;
  const card = new Card({ width, height, scale, rtl: false, theme, accent: BRAND_ACCENT });
  chrome(card, BRAND_ACCENT, 0.16);

  card.label('SERVER IDENTITY', width - pad, pad + 12, { align: 'end', color: BRAND_ACCENT });
  card.text(guild.name, pad, pad + 18 + titleSize, { size: titleSize, weight: 'bold', fit: contentW });

  let y = pad + 18 + titleSize + 16;
  card.avatar({
    image: icon,
    initials: Array.from(guild.name || '?')[0],
    sx: pad,
    y,
    size: iconSize,
    shape: 'circle',
    ring: BRAND_ACCENT,
    ringWidth: 2,
  });
  card.text(guild.handle, pad + iconSize + 14, y + Math.round(iconSize * 0.45), {
    size: Math.round(width * 0.027),
    weight: 'medium',
    color: theme.inkSoft,
    align: 'start',
    fit: contentW - iconSize - 14,
  });
  card.text(`${group(guild.members)} members · ${group(guild.online)} online`, pad + iconSize + 14, y + Math.round(iconSize * 0.82), {
    size: Math.round(width * 0.023),
    weight: 'regular',
    color: theme.inkMuted,
    align: 'start',
    fit: contentW - iconSize - 14,
  });
  y += iconSize + 20;

  // Four numbers, two per row, each in its own cell.
  const cellW = (contentW - 10) / 2;
  stats.forEach((stat, i) => {
    const cx = pad + (i % 2) * (cellW + 10);
    const cy = y + Math.floor(i / 2) * (statH / 2 + 6);
    card.roundRect(card.box(cx, cy, cellW, statH / 2 - 2), 10, theme.panel, theme.hairline);
    card.text(stat.label, cx + 12, cy + 20, { size: Math.round(width * 0.022), weight: 'regular', color: theme.inkMuted, align: 'start' });
    card.text(stat.value, cx + 12, cy + 20 + Math.round(width * 0.03), {
      size: Math.round(width * 0.028),
      weight: 'semibold',
      align: 'start',
      fit: cellW - 24,
    });
  });
  y += statH + 18;

  actions.forEach((action) => {
    card.roundRect(
      card.box(pad, y, contentW, btnH),
      10,
      action.primary ? BRAND_ACCENT : theme.panelStrong,
      action.primary ? null : theme.hairline,
    );
    card.text(action.label, pad + contentW / 2, y + btnH / 2 + Math.round(width * 0.01), {
      size: Math.round(width * 0.027),
      weight: 'semibold',
      color: action.primary ? '#ffffff' : theme.ink,
      align: 'center',
    });
    y += btnH + 8;
  });

  card.text(note, pad, y + 16, {
    size: Math.round(width * 0.021),
    weight: 'regular',
    color: theme.inkFaint,
    fit: contentW,
    lines: 3,
    lineHeight: Math.round(width * 0.031),
  });

  return card.toBuffer();
}
