'use strict';

// The rank card: one model, three directions, two breakpoints.
//
// Every direction draws the same information in the same order (identity,
// tier, level, progress, coins, rank), so switching design changes the look
// and never the reading order. Numbers are aligned to one end edge and text to
// one start edge; nothing is placed by eye.
//
// RTL: the card mirrors. Avatar sits on the right, the level numeral on the
// left, the bar fills right to left, and every run is drawn with the right
// bidi direction. Arabic is not Arabic dropped into an English frame.

const { loadImage } = require('@napi-rs/canvas');
const { Card } = require('./primitives');
const { themeFor, alpha, lighten, darken, shiftHue, accentText } = require('./theme');
const { loadIcons } = require('./icons');
const { coinText, percentText, labelsFor, localeOf, tierName, hasArabic } = require('./format');
const { warn } = require('../utils/errors');

// Avatar fetch cache: rank cards, level-up cards and leaderboards all ask for
// the same faces in bursts.
const avatarCache = new Map();
const AVATAR_CACHE_MAX = 256;

function isDefaultAvatar(url) {
  return !url || /\/embed\/avatars\//.test(String(url));
}

async function avatarFor(app, member, size = 160) {
  const source = typeof member.displayAvatarURL === 'function' ? member : member.user;
  let url = null;
  try {
    url = source?.displayAvatarURL?.({ extension: 'png', size, forceStatic: true }) || null;
  } catch (_) {
    url = null;
  }
  if (isDefaultAvatar(url)) return null;
  if (avatarCache.has(url)) return avatarCache.get(url);
  try {
    const buffer = await app.fetchBuffer(url);
    const image = await loadImage(buffer);
    if (avatarCache.size >= AVATAR_CACHE_MAX) avatarCache.delete(avatarCache.keys().next().value);
    avatarCache.set(url, image);
    return image;
  } catch (err) {
    warn('cards', 'avatar unavailable, drawing placeholder', err);
    avatarCache.set(url, null);
    return null;
  }
}

// Everything a rank-shaped card needs, read once from the live systems.
async function cardModel(app, member, { locale } = {}) {
  const guildId = member.guild?.id || app.guildId;
  const rec = app.levels.user(guildId, member.id);
  const messages = Math.max(0, Number(rec.messages) || 0);
  const prog = app.levels.math.progress(messages);
  const tier = app.levels.math.statusTier(prog.level);
  const lang = locale || localeOf(app.config);
  const labels = labelsFor(lang);
  const levelRole = app.levels.math.levelRoleFor(prog.level);
  const roleName = levelRole ? member.guild?.roles?.cache?.get(levelRole.roleId)?.name || null : null;
  const name = member.displayName || member.user?.username || member.user?.tag || 'Member';
  const coins = app.coins?.balance ? app.coins.balance(guildId, member.id) : 0;
  const rank = typeof app.levels.rankOf === 'function' ? app.levels.rankOf(guildId, member.id) : null;
  const tracked = typeof app.levels.trackedCount === 'function' ? app.levels.trackedCount(guildId) : null;
  return {
    id: member.id,
    guildId,
    name,
    username: member.user?.username || name,
    initials: Array.from(String(name).trim())[0] || '?',
    nameIsRtl: hasArabic(name),
    messages,
    level: prog.level,
    pct: prog.pct,
    xpCurrent: prog.current,
    xpNext: prog.next,
    xpTotal: messages,
    isMax: prog.isMax,
    tier,
    tierLabel: tierName(tier.name, lang),
    coins,
    coinsText: coinText(coins),
    rank,
    tracked,
    roleName,
    voiceMinutes: Math.floor((Number(rec.voiceMs) || 0) / 60000),
    locale: lang,
    labels,
  };
}

// ---------------------------------------------------------------- ascend ---
// Editorial: hairline rules, one accent, an oversized numeral. The most
// "product page" of the three and the calmest at small sizes.

function drawAscend(card, model, icons) {
  const { t } = card;
  const wide = card.w >= 480;
  const pad = wide ? 20 : 16;
  const accent = accentText(model.tier.color);
  const avatarSize = wide ? 62 : 50;
  const nameX = pad + avatarSize + (wide ? 16 : 12);
  const heroW = wide ? 96 : 62;

  card.paintBase();
  card.glow(card.rtl ? card.w - 70 : 70, avatarSize / 2 + pad, wide ? 240 : 180, model.tier.color, 0.16);
  card.hairlineBorder();

  card.avatar({
    image: model.avatar,
    initials: model.initials,
    sx: pad,
    y: pad,
    size: avatarSize,
    shape: 'circle',
    ring: model.tier.color,
    ringWidth: 2,
    label: model.name,
  });

  card.text(model.name, nameX, pad + (wide ? 24 : 20), {
    size: wide ? 19 : 16,
    weight: 'semibold',
    color: t.ink,
    fit: card.w - nameX - pad - heroW,
    lines: 1,
  });

  let cursor = nameX;
  const pillY = pad + (wide ? 34 : 30);
  cursor +=
    card.pill({
      sx: cursor,
      y: pillY,
      text: model.tierLabel,
      size: wide ? 9.5 : 9,
      weight: 'semibold',
      color: accent,
      fill: alpha(model.tier.color, 0.16),
      height: wide ? 19 : 17,
      padX: wide ? 9 : 8,
    }) + 6;

  if (model.rank) {
    const rankText = `#${model.rank}`;
    const chipH = wide ? 19 : 17;
    const rankWidth = card.measure(rankText, { size: wide ? 9.5 : 9, weight: 'semibold' }) + (icons.rank ? 15 : 0) + 12;
    card.roundRect(card.box(cursor, pillY, rankWidth, chipH), chipH / 2, t.panel);
    let rx = cursor + 6;
    if (icons.rank) {
      card.icon(icons.rank, rx, pillY + (chipH - 10) / 2, 10);
      rx += 15;
    }
    card.text(rankText, rx, pillY + chipH / 2 + 3.4, {
      size: wide ? 9.5 : 9,
      weight: 'semibold',
      color: t.inkSoft,
      dir: 'ltr',
    });
  }

  // Level: label above the numeral, both pinned to the end edge.
  card.label(model.labels.level, card.w - pad, pad + (wide ? 14 : 12), {
    align: 'end',
    color: t.inkMuted,
  });
  card.text(String(model.level), card.w - pad, pad + (wide ? 56 : 48), {
    size: wide ? 42 : 34,
    weight: 'bold',
    color: accent,
    align: 'end',
    dir: 'ltr',
  });

  const dividerY = wide ? 98 : 84;
  card.divider(pad, dividerY, card.w - pad * 2);

  // Progress caption: numbers on the start edge, percentage on the end edge.
  const captionY = dividerY + (wide ? 22 : 20);
  const numbers = `${model.xpCurrent.toLocaleString('en-US')} / ${model.xpNext.toLocaleString('en-US')}`;
  const numbersWidth = card.text(numbers, pad, captionY, {
    size: wide ? 11.5 : 11,
    weight: 'medium',
    color: t.inkSoft,
    dir: 'ltr',
  });
  if (icons.xp) card.icon(icons.xp, pad + numbersWidth + 6, captionY - 9, 11);
  card.text(model.isMax ? model.labels.max : `${percentText(model.pct)}`, card.w - pad, captionY, {
    size: wide ? 12 : 11.5,
    weight: 'semibold',
    color: accent,
    align: 'end',
    dir: model.isMax ? 'auto' : 'ltr',
  });

  card.bar({
    sx: pad,
    y: captionY + (wide ? 10 : 9),
    width: card.w - pad * 2,
    height: wide ? 7 : 6,
    pct: model.pct,
    color: model.tier.color,
    knob: !model.isMax,
  });

  // Footer: coins on the start edge, server rank on the end edge.
  const footerY = wide ? 168 : 148;
  let fx = pad;
  if (icons.coins) fx += card.icon(icons.coins, fx, footerY - 11, wide ? 14 : 12) + 6;
  const coinW = card.text(model.coinsText.full, fx, footerY, {
    size: wide ? 12.5 : 12,
    weight: 'semibold',
    color: t.ink,
    dir: 'ltr',
  });
  fx += coinW + 5;
  card.text(model.labels.coins, fx, footerY, { size: wide ? 9.5 : 9.5, weight: 'medium', color: t.inkMuted });

  if (wide) {
    const midX = card.w / 2 - 40;
    if (icons.messages) card.icon(icons.messages, midX, footerY - 11, 12);
    card.text(model.messages.toLocaleString('en-US'), midX + (icons.messages ? 17 : 0), footerY, {
      size: 11,
      weight: 'semibold',
      color: t.inkSoft,
      dir: 'ltr',
    });
    const voiceX = midX + 96;
    if (icons.voice) card.icon(icons.voice, voiceX, footerY - 11, 12);
    card.text(`${model.voiceMinutes.toLocaleString('en-US')}h`, voiceX + (icons.voice ? 17 : 0), footerY, {
      size: 11,
      weight: 'semibold',
      color: t.inkSoft,
      dir: 'ltr',
    });
  }

  if (model.tracked && model.rank) {
    card.text(`${model.labels.of} ${model.tracked.toLocaleString('en-US')}`, card.w - pad, footerY, {
      size: wide ? 9.5 : 9,
      weight: 'medium',
      color: t.inkFaint,
      align: 'end',
    });
  }
}

// ------------------------------------------------------------------ pass ---
// Membership card: colour spine, segmented progress, watermark numeral. Denser
// data than Ascend, still on one grid.

function drawPass(card, model, icons) {
  const { t } = card;
  const wide = card.w >= 480;
  const spine = 6;
  const pad = spine + (wide ? 18 : 16);
  const accent = accentText(model.tier.color);
  const avatarSize = wide ? 58 : 50;

  card.paintBase({ radius: t.radius });

  // Watermark numeral on the end side.
  card.clip({ x: 0, y: 0, w: card.w, h: card.h }, t.radius, () => {
    card.text(String(model.level), card.w - (wide ? 24 : 12), card.h - (wide ? 10 : 8), {
      size: wide ? 150 : 120,
      weight: 'bold',
      color: alpha(model.tier.color, 0.05),
      align: 'end',
      dir: 'ltr',
    });
  });

  const spineBox = card.box(0, 0, spine, card.h);
  const gradient = card.ctx.createLinearGradient(spineBox.x, 0, spineBox.x, card.h);
  gradient.addColorStop(0, lighten(model.tier.color, 0.15));
  gradient.addColorStop(1, darken(model.tier.color, 0.35));
  card.roundRectSide(spineBox, t.radius, card.rtl ? ['tr', 'br'] : ['tl', 'bl'], gradient);
  card.hairlineBorder();

  card.avatar({
    image: model.avatar,
    initials: model.initials,
    sx: pad,
    y: wide ? 18 : 16,
    size: avatarSize,
    shape: 'squircle',
    radius: wide ? 18 : 15,
    label: model.name,
  });

  const nameX = pad + avatarSize + 14;
  card.text(model.name, nameX, (wide ? 18 : 16) + (wide ? 24 : 21), {
    size: wide ? 19 : 15.5,
    weight: 'semibold',
    color: t.ink,
    fit: card.w - nameX - pad - (wide ? 120 : 92),
    lines: 1,
  });

  // Sub line: tier dot, tier name, level.
  const subY = (wide ? 18 : 16) + (wide ? 44 : 39);
  let sx = nameX;
  card.ctx.beginPath();
  const dotX = card.x(sx + 2, 0);
  card.ctx.arc(dotX, subY - 3, 3, 0, Math.PI * 2);
  card.ctx.fillStyle = model.tier.color;
  card.ctx.fill();
  sx += 11;
  sx +=
    card.text(model.tierLabel, sx, subY, {
      size: wide ? 9.5 : 8.5,
      weight: 'semibold',
      color: accent,
    }) + 8;
  card.text('·', sx, subY, { size: wide ? 9.5 : 8.5, weight: 'medium', color: t.inkFaint, dir: 'ltr' });
  sx += 8;
  card.text(`${model.labels.level} ${model.level}`, sx, subY, {
    size: wide ? 9.5 : 8.5,
    weight: 'medium',
    color: t.inkMuted,
  });

  // Level hero on the end edge: the number is the headline, everything else
  // supports it.
  card.label(model.labels.level, card.w - pad, (wide ? 18 : 16) + (wide ? 12 : 11), {
    align: 'end',
    color: t.inkMuted,
  });
  card.text(String(model.level), card.w - pad, (wide ? 18 : 16) + (wide ? 48 : 43), {
    size: wide ? 36 : 30,
    weight: 'bold',
    color: accent,
    align: 'end',
    dir: 'ltr',
  });

  const dividerY = wide ? 84 : 74;
  card.divider(pad, dividerY, card.w - pad - (wide ? 20 : 16));

  const captionY = dividerY + (wide ? 22 : 20);
  card.text(
    `${model.xpCurrent.toLocaleString('en-US')} / ${model.xpNext.toLocaleString('en-US')}`,
    pad,
    captionY,
    { size: wide ? 11 : 10, weight: 'medium', color: t.inkSoft, dir: 'ltr' },
  );
  card.text(model.isMax ? model.labels.max : percentText(model.pct), card.w - pad, captionY, {
    size: wide ? 12 : 11,
    weight: 'bold',
    color: accent,
    align: 'end',
    dir: model.isMax ? 'auto' : 'ltr',
  });

  card.bar({
    sx: pad,
    y: captionY + 10,
    width: card.w - pad - (wide ? 20 : 16),
    height: t.barHeight,
    pct: model.pct,
    color: model.tier.color,
    variant: 'segments',
    segments: wide ? 20 : 14,
  });

  // Footer chips: rank, role, messages.
  const chipY = card.h - (wide ? 46 : 42);
  let chipX = pad;
  if (model.rank) {
    chipX +=
      card.pill({
        sx: chipX,
        y: chipY,
        text: `#${model.rank}`,
        icon: icons.rank,
        size: wide ? 9.5 : 9,
        weight: 'semibold',
        color: t.inkSoft,
        fill: t.panel,
        height: wide ? 20 : 18,
      }) + 6;
  }
  chipX +=
    card.pill({
      sx: chipX,
      y: chipY,
      text: `${model.coinsText.short}`,
      icon: icons.coins,
      size: wide ? 9.5 : 9,
      weight: 'semibold',
      color: t.ink,
      fill: t.panel,
      height: wide ? 20 : 18,
    }) + 6;
  if (model.roleName) {
    chipX +=
      card.pill({
        sx: chipX,
        y: chipY,
        text: model.roleName,
        size: wide ? 9.5 : 9,
        weight: 'medium',
        color: accent,
        fill: alpha(model.tier.color, 0.14),
        height: wide ? 20 : 18,
      }) + 6;
  }
  if (wide) {
    card.pill({
      sx: chipX,
      y: chipY,
      text: `${model.messages.toLocaleString('en-US')} ${model.labels.messages}`,
      icon: icons.messages,
      size: 9.5,
      weight: 'medium',
      color: t.inkMuted,
      fill: t.panel,
      height: 20,
    });
  }
}

// ---------------------------------------------------------------- aurora ---
// Gradient glass: the accent tints the whole surface, chips are translucent,
// the bar carries a glow. Softest of the three, the one that reads most like a
// modern app card on a phone.

function drawAurora(card, model, icons) {
  const { t } = card;
  const wide = card.w >= 480;
  const pad = wide ? 20 : 18;
  const accent = accentText(model.tier.color);
  const second = shiftHue(model.tier.color, -34);
  const avatarSize = wide ? 62 : 54;

  const base = card.ctx.createLinearGradient(0, 0, card.w * 0.4, card.h);
  base.addColorStop(0, '#141a2b');
  base.addColorStop(1, t.bg);
  card.paintBase({ radius: t.radius, fill: base });
  card.glow(card.rtl ? card.w - 40 : 40, -10, wide ? 280 : 220, model.tier.color, 0.30);
  card.glow(card.rtl ? 40 : card.w - 40, card.h + 20, wide ? 260 : 210, second, 0.22);
  card.grain(0.7);
  card.hairlineBorder(t.radius, 'rgba(255,255,255,0.13)');

  card.avatar({
    image: model.avatar,
    initials: model.initials,
    sx: pad,
    y: pad,
    size: avatarSize,
    shape: 'circle',
    ring: 'rgba(255,255,255,0.85)',
    ringWidth: 1.5,
    glow: true,
    label: model.name,
  });

  const nameX = pad + avatarSize + 14;
  card.text(model.name, nameX, pad + (wide ? 24 : 21), {
    size: wide ? 19 : 15.5,
    weight: 'semibold',
    color: t.ink,
    fit: card.w - nameX - pad - (wide ? 110 : 70),
    lines: 1,
  });

  let pillX = nameX;
  pillX +=
    card.pill({
      sx: pillX,
      y: pad + (wide ? 34 : 31),
      text: model.tierLabel,
      size: wide ? 9.5 : 8.5,
      weight: 'semibold',
      color: accent,
      fill: 'rgba(255,255,255,0.10)',
      height: wide ? 19 : 17,
      padX: wide ? 9 : 8,
    }) + 6;
  if (model.rank) {
    card.pill({
      sx: pillX,
      y: pad + (wide ? 34 : 31),
      text: `#${model.rank}`,
      icon: icons.rank,
      size: wide ? 9.5 : 9,
      weight: 'semibold',
      color: t.inkSoft,
      fill: 'rgba(255,255,255,0.06)',
      height: wide ? 19 : 17,
    });
  }

  card.label(model.labels.level, card.w - pad, pad + (wide ? 14 : 12), { align: 'end', color: t.inkMuted });
  card.ctx.save();
  card.ctx.shadowColor = alpha(model.tier.color, 0.45);
  card.ctx.shadowBlur = 16;
  card.text(String(model.level), card.w - pad, pad + (wide ? 56 : 50), {
    size: wide ? 42 : 36,
    weight: 'bold',
    color: '#ffffff',
    align: 'end',
    dir: 'ltr',
  });
  card.ctx.restore();

  const captionY = wide ? 122 : 112;
  let fx = pad;
  if (icons.xp) fx += card.icon(icons.xp, fx, captionY - 9, 11) + 5;
  const numbersWidth = card.text(
    `${model.xpCurrent.toLocaleString('en-US')} / ${model.xpNext.toLocaleString('en-US')}`,
    fx,
    captionY,
    { size: wide ? 11 : 10, weight: 'medium', color: t.inkSoft, dir: 'ltr' },
  );

  // Percentage in its own solid chip, sitting at the end of the caption row.
  const pctText = model.isMax ? model.labels.max : percentText(model.pct);
  const pctWidth = card.measure(pctText, { size: wide ? 10 : 9.5, weight: 'bold' }) + 16;
  const chip = card.box(card.w - pad - pctWidth, captionY - (wide ? 12 : 11), pctWidth, wide ? 19 : 18);
  card.roundRect(chip, chip.h / 2, alpha(model.tier.color, 0.9));
  card.text(pctText, card.w - pad - pctWidth / 2, chip.y + chip.h / 2 + 3.4, {
    size: wide ? 10 : 9.5,
    weight: 'bold',
    color: '#0b0d13',
    align: 'center',
    dir: 'ltr',
  });

  card.bar({
    sx: pad,
    y: captionY + 12,
    width: card.w - pad * 2,
    height: 5,
    pct: model.pct,
    color: model.tier.color,
    glow: true,
  });

  const footerY = card.h - (wide ? 26 : 24);
  const coinChipW = card.measure(model.coinsText.full, { size: wide ? 11.5 : 10.5, weight: 'semibold' }) + (icons.coins ? 34 : 20);
  card.roundRect(card.box(pad, footerY - (wide ? 15 : 14), coinChipW, wide ? 22 : 20), 11, 'rgba(255,255,255,0.08)');
  let ccx = pad + 8;
  if (icons.coins) ccx += card.icon(icons.coins, ccx, footerY - 9, 12) + 5;
  card.text(model.coinsText.full, ccx, footerY + 3.6, {
    size: wide ? 11.5 : 10.5,
    weight: 'semibold',
    color: t.ink,
    dir: 'ltr',
  });

  if (wide) {
    const midX = card.w / 2 + 20;
    card.pill({
      sx: midX,
      y: footerY - 14,
      text: `${model.messages.toLocaleString('en-US')} ${model.labels.messages}`,
      icon: icons.messages,
      size: 9.5,
      weight: 'medium',
      color: t.inkMuted,
      fill: 'rgba(255,255,255,0.06)',
      height: 20,
    });
  }

  if (model.tracked && model.rank) {
    card.text(`${model.labels.rank} ${model.rank} ${model.labels.of} ${model.tracked}`, card.w - pad, footerY + 3.6, {
      size: wide ? 9.5 : 9,
      weight: 'medium',
      color: t.inkFaint,
      align: 'end',
    });
  }
}

// ------------------------------------------------------------------ api ---

const HEIGHTS = {
  ascend: { phone: 168, wide: 190 },
  pass: { phone: 162, wide: 190 },
  aurora: { phone: 186, wide: 190 },
};

const WIDTHS = { phone: 360, wide: 520 };

async function renderRankCard(app, member, options = {}) {
  const design = options.design || app.config.rankCard?.design || 'ascend';
  const variant = options.variant === 'wide' ? 'wide' : 'phone';
  const theme = themeFor(design, app.config);
  const model = await cardModel(app, member, { locale: options.locale });
  const scale = Number(options.scale || app.config.rankCard?.scale || 3);
  const width = WIDTHS[variant];
  const height = HEIGHTS[design][variant];

  const [avatar, icons] = await Promise.all([
    avatarFor(app, member, variant === 'wide' ? 192 : 160),
    loadIcons(app, ['coins', 'xp', 'rank', 'messages', 'voice', 'level']),
  ]);
  model.avatar = avatar;

  const card = new Card({
    width,
    height,
    scale,
    rtl: model.locale === 'ar',
    theme,
    accent: model.tier.color,
  });

  if (design === 'pass') drawPass(card, model, icons);
  else if (design === 'aurora') drawAurora(card, model, icons);
  else drawAscend(card, model, icons);

  return {
    buffer: card.toBuffer(),
    width,
    height,
    scale,
    design,
    variant,
    rtl: model.locale === 'ar',
    model,
    report: { ...card.report, design, variant, rtl: model.locale === 'ar' },
  };
}

module.exports = {
  renderRankCard,
  cardModel,
  avatarFor,
  isDefaultAvatar,
  WIDTHS,
  HEIGHTS,
};
