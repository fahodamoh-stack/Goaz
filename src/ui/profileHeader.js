'use strict';

// The member's picture on a Nocturne card: one generated header, never a stack.
//
// The owner's rule is one avatar and no banner: the member's face is the
// identity element, drawn generously as a circle with a thin accent frame, next
// to their name, and the card's rows start under it.
//
//   ┌──────────────────────────────────────────────┐
//   │  ╭────╮  fahd                        LEVEL   │
//   │  │ ◉  │  @fahd                          6    │
//   │  ╰────╯  [Yellow] [#4]               38%    │
//   │  ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁  │
//   └──────────────────────────────────────────────┘
//
// Why an image and not components: Discord cannot draw a circular avatar with a
// frame, and a progress bar made of block glyphs renders as tofu in clients that
// lack the character. Both are painted here once, in the palette, with the
// card's own font, and attached as a single picture.

const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { AttachmentBuilder } = require('discord.js');
const { NOCTURNE, RADIUS } = require('./tokens');
const { hasArabic } = require('../cards/format');
const { warn } = require('../utils/errors');
const { roundRectPath, fitText } = require('../utils/draw');

const WIDTH = 600;
const SCALE = 2;
const HEIGHT = 150;
const PAD = 24;
const AVATAR_D = 96;
const AVATAR_CX = PAD + AVATAR_D / 2;
const AVATAR_CY = 66;
const TEXT_X = PAD + AVATAR_D + 24;
const CHIP_Y = 86;
const TRACK_Y = 124;
const TRACK_H = 6;

const DEFAULT_FONTS = {
  regular: 'cardRegular',
  medium: 'cardMedium',
  semibold: 'cardSemiBold',
  bold: 'cardBold',
};

// ---- colour helpers -------------------------------------------------------

function toRgb(hex) {
  const m = String(hex || '')
    .replace('#', '')
    .match(/^([0-9a-f]{6})$/i);
  if (!m) return [146, 149, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function alpha(hex, a) {
  const [r, g, b] = toRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

function mix(a, b, amount) {
  const x = toRgb(a);
  const y = toRgb(b);
  const out = x.map((c, i) => Math.round(c + (y[i] - c) * amount));
  return `#${out.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// Deterministic star field: the same member always gets the same sky, so a card
// does not shimmer differently between two renders.
function seeded(seedText) {
  let seed = 2166136261;
  for (const ch of String(seedText || 'goaz')) {
    seed ^= ch.codePointAt(0);
    seed = Math.imul(seed, 16777619) >>> 0;
  }
  return () => {
    seed ^= seed << 13;
    seed >>>= 0;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    return seed / 4294967296;
  };
}

// ---- image loading --------------------------------------------------------

// Render/test hook: a preview run points every card at a real photo so the
// picture it inspects is a finished one. Production never sets it.
let renderAssets = { avatarFile: null };

function setRenderAssets(next = {}) {
  renderAssets = { avatarFile: next.avatarFile || null };
}

async function load(url) {
  if (!url) return null;
  try {
    return await loadImage(url);
  } catch (_) {
    return null;
  }
}

function avatarUrlOf(member) {
  const holder = member && typeof member.displayAvatarURL === 'function' ? member : member?.user;
  if (typeof holder?.displayAvatarURL !== 'function') return null;
  try {
    return holder.displayAvatarURL({ size: 256, extension: 'png', forceStatic: true }) || null;
  } catch (_) {
    return null;
  }
}

// ---- the drawing ----------------------------------------------------------

function fontOf(fonts, size, weight = 'medium') {
  const family = fonts[weight] || fonts.medium || DEFAULT_FONTS.medium;
  return `${size}px "${family}", "IBM Plex Sans Arabic", sans-serif`;
}

function tracked(ctx, text, x, y, { fonts, size, weight, color, tracking, align = 'left' }) {
  ctx.font = fontOf(fonts, size, weight);
  ctx.fillStyle = color;
  const chars = Array.from(String(text));
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
  let cursor = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], cursor, y);
    cursor += widths[i] + tracking;
  }
  return total;
}

// The plate's atmosphere: one accent bloom in the upper end corner, a whisper
// of grain, and a few stars. Depth without a photograph.
function plate(ctx, { width, height, accent, rng }) {
  const ground = ctx.createLinearGradient(0, 0, width * 0.5, height);
  ground.addColorStop(0, NOCTURNE.surface);
  ground.addColorStop(0.62, NOCTURNE.background);
  ground.addColorStop(1, NOCTURNE.surfaceInset);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, width, height);

  const bloom = ctx.createRadialGradient(width * 0.86, -30, 0, width * 0.86, -30, height * 2.1);
  bloom.addColorStop(0, alpha(accent, 0.22));
  bloom.addColorStop(1, alpha(accent, 0));
  ctx.fillStyle = bloom;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 46; i += 1) {
    const x = rng() * width;
    const y = rng() * height;
    ctx.beginPath();
    ctx.arc(x, y, 0.4 + rng() * 0.9, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(243,245,250,${0.04 + rng() * 0.14})`;
    ctx.fill();
  }
  for (let i = 0; i < 3; i += 1) {
    const x = width * 0.55 + rng() * width * 0.4;
    const y = 12 + rng() * height * 0.5;
    const s = 2.2 + rng() * 2.6;
    ctx.save();
    ctx.strokeStyle = alpha(accent, 0.34);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x - s, y);
    ctx.lineTo(x + s, y);
    ctx.moveTo(x, y - s);
    ctx.lineTo(x, y + s);
    ctx.stroke();
    ctx.restore();
  }
  const grain = seeded(`grain:${width}x${height}`);
  for (let i = 0; i < 1400; i += 1) {
    ctx.fillStyle = `rgba(255,255,255,${grain() * 0.045})`;
    ctx.fillRect(grain() * width, grain() * height, 1, 1);
  }
}

function drawAvatar(ctx, { image, initials, accent }) {
  const cx = AVATAR_CX;
  const cy = AVATAR_CY;
  const r = AVATAR_D / 2;

  // The card's own ground behind the ring, so the avatar sits in the plate.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 8, 0, Math.PI * 2);
  ctx.fillStyle = NOCTURNE.background;
  ctx.shadowColor = 'rgba(9,11,16,0.6)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  ctx.fill();
  ctx.restore();

  // Thin accent frame: 2pt, not a hoop.
  ctx.beginPath();
  ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = accent;
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  if (image) {
    const side = Math.min(image.width, image.height);
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, cx - r, cy - r, r * 2, r * 2);
  } else {
    // No avatar: a designed placeholder with the member's initial, never
    // Discord's default blob and never a hole.
    const fill = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    fill.addColorStop(0, mix(accent, NOCTURNE.textPrimary, 0.06));
    fill.addColorStop(1, mix(accent, NOCTURNE.void, 0.6));
    ctx.fillStyle = fill;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    const letter = String(initials || '?').trim().charAt(0) || '?';
    ctx.font = fontOf(DEFAULT_FONTS, Math.round(r * 0.8), 'bold');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.direction = hasArabic(letter) ? 'rtl' : 'ltr';
    ctx.fillStyle = NOCTURNE.textPrimary;
    ctx.fillText(letter.toUpperCase(), cx, cy + r * 0.28);
    ctx.textAlign = 'left';
  }
  // Inner shading, so the face sits in the card rather than on top of it.
  const shade = ctx.createLinearGradient(cx, cy, cx, cy + r);
  shade.addColorStop(0, 'rgba(9,11,16,0)');
  shade.addColorStop(1, 'rgba(9,11,16,0.28)');
  ctx.fillStyle = shade;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
}

function chip(ctx, { x, y, label, fonts, color, fill, border }) {
  const size = 11;
  ctx.font = fontOf(fonts, size, 'semibold');
  ctx.direction = hasArabic(label) ? 'rtl' : 'ltr';
  const textWidth = ctx.measureText(String(label)).width;
  const width = textWidth + 22;
  const height = 23;
  roundRectPath(ctx, x, y, width, height, RADIUS.badge);
  ctx.fillStyle = fill;
  ctx.fill();
  if (border) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = border;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(label), x + 11, y + height / 2 + 0.5);
  ctx.textBaseline = 'alphabetic';
  return width;
}

function progressTrack(ctx, { pct, accent }) {
  const x = PAD;
  const width = WIDTH - PAD * 2;
  const value = Math.max(0, Math.min(100, Number(pct) || 0));

  // One pill: the empty track is the same height as the fill and a visible
  // muted surface, so the bar reads as a single line and never as two.
  roundRectPath(ctx, x, TRACK_Y, width, TRACK_H, TRACK_H / 2);
  ctx.fillStyle = '#3E4C68';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(243,245,250,0.16)';
  ctx.stroke();
  // The same top highlight the fill carries, so the empty rail and the filled
  // part read as one pill rather than a thick bar and a thin line.
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(x + 2, TRACK_Y + 1, width - 4, 1);

  const fillW = Math.round((width * value) / 100);
  if (fillW > 2) {
    const fill = ctx.createLinearGradient(x, 0, x + width, 0);
    fill.addColorStop(0, mix(accent, NOCTURNE.void, 0.22));
    fill.addColorStop(1, accent);
    roundRectPath(ctx, x, TRACK_Y, Math.max(TRACK_H, fillW), TRACK_H, TRACK_H / 2);
    ctx.fillStyle = fill;
    ctx.fill();
    // A 1pt highlight along the top of the fill: painted, not printed.
    ctx.save();
    roundRectPath(ctx, x, TRACK_Y, Math.max(TRACK_H, fillW), TRACK_H, TRACK_H / 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, TRACK_Y, fillW, 2);
    ctx.restore();
  }
}

/**
 * The member's header for a card.
 *
 * @param {object} options
 * @param {object} [options.member]      guild member or user (avatar source)
 * @param {string} [options.name]        the display name
 * @param {string} [options.handle]      the mention line under the name ("@fahd")
 * @param {string} [options.accent]      hex accent for the frame, track and bloom
 * @param {object} [options.fonts]       { regular, medium, semibold, bold } family names
 * @param {object} [options.tier]        { label, color } - one chip
 * @param {string[]} [options.chips]     extra chips after the tier
 * @param {string} [options.eyebrow]     label above the hero value
 * @param {string} [options.value]       hero value (already formatted)
 * @param {string} [options.caption]     quiet line under the hero value
 * @param {number} [options.progress]    percent 0..100; draws the painted track
 * @param {string} [options.brand]       small mark in the plate's corner
 * @param {string} [options.avatarFile]  local file for renders/tests
 * @returns {Promise<{url:string, files:AttachmentBuilder[], buffer:Buffer, width:number, height:number}|null>}
 */
async function profileHeader(options = {}) {
  const {
    member = null,
    name = '',
    handle = '',
    accent = NOCTURNE.accentPrimary,
    fonts = DEFAULT_FONTS,
    tier = null,
    chips = [],
    eyebrow = '',
    value = '',
    caption = '',
    progress = null,
    brand = '',
    avatarFile = null,
    attachmentName = 'card-banner',
  } = options;

  const avatar = await load(avatarFile || renderAssets.avatarFile || avatarUrlOf(member));
  const displayName = String(name || '').trim();

  let canvas;
  try {
    canvas = createCanvas(WIDTH * SCALE, HEIGHT * SCALE);
  } catch (err) {
    warn('cards', 'the profile header could not be drawn', err);
    return null;
  }
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';

  const rng = seeded(`${member?.id || displayName || 'goaz'}:${accent}`);

  // Plate, clipped so the bloom stays inside the rounded corners.
  ctx.save();
  roundRectPath(ctx, 0, 0, WIDTH, HEIGHT, RADIUS.card);
  ctx.clip();
  plate(ctx, { width: WIDTH, height: HEIGHT, accent, rng });
  ctx.restore();

  // Brand mark, top end edge: small, tracked, quiet.
  if (brand) {
    tracked(ctx, String(brand).toUpperCase(), WIDTH - PAD, 26, {
      fonts,
      size: 8.5,
      weight: 'semibold',
      color: 'rgba(243,245,250,0.42)',
      tracking: 2.2,
      align: 'right',
    });
  }

  drawAvatar(ctx, { image: avatar, initials: displayName, accent });

  // Hero block on the end edge: label above, value under it, fenced off from
  // the identity block by one hairline so it reads as a stat cell.
  const heroRight = WIDTH - PAD;
  if (value !== '' && value !== null && value !== undefined) {
    ctx.fillStyle = 'rgba(39,48,61,0.9)';
    ctx.fillRect(heroRight - 158, 26, 1, 88);
    if (eyebrow) {
      tracked(ctx, String(eyebrow).toUpperCase(), heroRight, 24, {
        fonts,
        size: 8.5,
        weight: 'semibold',
        color: NOCTURNE.textMuted,
        tracking: 1.8,
        align: 'right',
      });
    }
    ctx.font = fontOf(fonts, 40, 'bold');
    ctx.direction = 'ltr';
    ctx.textAlign = 'right';
    ctx.fillStyle = accent;
    ctx.fillText(fitText(ctx, String(value), 140), heroRight, 66);
    ctx.textAlign = 'left';
    if (caption) {
      ctx.font = fontOf(fonts, 11, 'medium');
      ctx.direction = hasArabic(caption) ? 'rtl' : 'ltr';
      ctx.fillStyle = NOCTURNE.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(String(caption), heroRight, 86);
      ctx.textAlign = 'left';
    }
  }

  // Name, then the handle line under it.
  const nameWidth = WIDTH - TEXT_X - PAD - (value ? 140 : 0);
  ctx.font = fontOf(fonts, 24, 'semibold');
  ctx.direction = hasArabic(displayName) ? 'rtl' : 'ltr';
  ctx.fillStyle = NOCTURNE.textPrimary;
  ctx.textAlign = 'left';
  ctx.fillText(fitText(ctx, displayName || 'Member', nameWidth), TEXT_X, 50);

  if (handle) {
    ctx.font = fontOf(fonts, 12.5, 'medium');
    ctx.direction = hasArabic(handle) ? 'rtl' : 'ltr';
    ctx.fillStyle = NOCTURNE.textMuted;
    ctx.textAlign = 'left';
    ctx.fillText(fitText(ctx, String(handle), nameWidth), TEXT_X, 70);
    ctx.textAlign = 'left';
  }

  let chipX = TEXT_X;
  if (tier && tier.label) {
    chipX +=
      chip(ctx, {
        x: chipX,
        y: CHIP_Y,
        label: tier.label,
        fonts,
        color: tier.color || accent,
        fill: alpha(tier.color || accent, 0.12),
        border: alpha(tier.color || accent, 0.34),
      }) + 8;
  }
  for (const extra of chips) {
    if (!extra) continue;
    const label = typeof extra === 'string' ? extra : extra.label;
    if (!label) continue;
    chipX +=
      chip(ctx, {
        x: chipX,
        y: CHIP_Y,
        label,
        fonts,
        color: NOCTURNE.textSecondary,
        fill: NOCTURNE.surfaceRaised,
        border: NOCTURNE.border,
      }) + 8;
  }

  // The painted track. With no progress the same line is a quiet rule, so the
  // plate keeps its rhythm instead of ending in empty space.
  if (progress !== null && progress !== undefined && Number.isFinite(Number(progress))) {
    progressTrack(ctx, { pct: progress, accent });
  } else {
    ctx.fillStyle = NOCTURNE.borderSubtle;
    ctx.fillRect(PAD, TRACK_Y + TRACK_H / 2, WIDTH - PAD * 2, 1);
  }

  // Plate edge, with a 1pt catch of light along the top so the plate reads as
  // a surface rather than a flat rectangle.
  ctx.save();
  roundRectPath(ctx, 0.5, 0.5, WIDTH - 1, HEIGHT - 1, RADIUS.card);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(243,245,250,0.07)';
  ctx.stroke();
  ctx.clip();
  const sheen = ctx.createLinearGradient(0, 0, 0, 2);
  sheen.addColorStop(0, 'rgba(255,255,255,0.10)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, WIDTH, 2);
  ctx.restore();

  const buffer = canvas.toBuffer('image/png');
  return {
    url: `attachment://${attachmentName}.png`,
    files: [new AttachmentBuilder(buffer, { name: `${attachmentName}.png` })],
    buffer,
    width: WIDTH,
    height: HEIGHT,
  };
}

module.exports = {
  profileHeader,
  setRenderAssets,
  avatarUrlOf,
  WIDTH,
  HEIGHT,
  AVATAR_D,
};
