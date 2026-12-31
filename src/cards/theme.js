'use strict';

// Design tokens for the level and coin surfaces.
//
// Three directions, one engine: every card (rank, level-up, leaderboard,
// wallet) draws from these tokens, so switching `rankCard.design` in
// config.json changes the whole visual language at once and nothing drifts
// out of step.
//
//   ascend  editorial dark, hairline rules, one accent, huge numerals
//   pass    membership card: colour spine, segmented progress, watermark
//   aurora  gradient glass, soft glow, pills
//
// All three are dark by design: the bot's own emoji set is white line art, so
// a dark surface is the only one where his icons read at 12px.

const { createCanvas } = require('@napi-rs/canvas');

const DESIGNS = ['ascend', 'pass', 'aurora'];

// Font families are resolved from config.assets.fonts so a server can swap the
// card typeface without touching code. The IBM Plex Sans Arabic set is the
// default because it covers Arabic and Latin with one skeleton, which is what
// keeps a mixed card looking like one card.
const CARD_FONT_KEYS = {
  regular: 'cardRegular',
  medium: 'cardMedium',
  semibold: 'cardSemiBold',
  bold: 'cardBold',
};

function fontsFor(config) {
  const registered = config?.assets?.fonts || {};
  const hasCardFonts = Object.keys(CARD_FONT_KEYS).every((weight) => registered[CARD_FONT_KEYS[weight]]);
  if (hasCardFonts) {
    return Object.fromEntries(Object.entries(CARD_FONT_KEYS).map(([weight, key]) => [weight, key]));
  }
  // Older config without the card fonts: fall back to the bot's existing pair
  // rather than rendering in an unregistered family.
  return { regular: 'ZainRounded', medium: 'ZainRounded', semibold: 'Awkward', bold: 'Awkward' };
}

function hexToRgb(hex) {
  const m = String(hex || '')
    .replace('#', '')
    .match(/^([0-9a-f]{6})$/i);
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(rgb) {
  return `#${rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;
}

function alpha(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

function mix(hex, target, amount) {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  return rgbToHex(a.map((c, i) => c + (b[i] - c) * amount));
}

function lighten(hex, amount) {
  return mix(hex, '#ffffff', amount);
}

function darken(hex, amount) {
  return mix(hex, '#000000', amount);
}

// Hue rotation, used for the second gradient stop so an accent never looks
// like one flat colour painted twice.
function shiftHue(hex, degrees) {
  let [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  h = (h + degrees + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][Math.floor(h / 60) % 6];
  return rgbToHex(seg.map((v) => (v + m) * 255));
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Accent text on a dark card: the raw tier colour, lifted when it is too dark
// to read (purple and blue tiers both need it).
function accentText(hex) {
  return luminance(hex) < 0.18 ? lighten(hex, 0.28) : hex;
}

const THEMES = {
  ascend: {
    name: 'Ascend',
    bg: '#0e1014',
    bgAlt: '#12151b',
    ink: '#ffffff',
    inkSoft: 'rgba(255,255,255,0.72)',
    inkMuted: 'rgba(255,255,255,0.52)',
    inkFaint: 'rgba(255,255,255,0.30)',
    hairline: 'rgba(255,255,255,0.09)',
    panel: 'rgba(255,255,255,0.04)',
    panelStrong: 'rgba(255,255,255,0.07)',
    radius: 16,
    barHeight: 6,
    bar: 'solid',
    labels: 'tracked',
  },
  pass: {
    name: 'Pass',
    bg: '#14161d',
    bgAlt: '#0f1116',
    ink: '#ffffff',
    inkSoft: 'rgba(255,255,255,0.74)',
    inkMuted: 'rgba(255,255,255,0.50)',
    inkFaint: 'rgba(255,255,255,0.28)',
    hairline: 'rgba(255,255,255,0.08)',
    panel: 'rgba(255,255,255,0.05)',
    panelStrong: 'rgba(255,255,255,0.09)',
    radius: 14,
    barHeight: 5,
    bar: 'segments',
    labels: 'tracked',
  },
  aurora: {
    name: 'Aurora',
    bg: '#0b0d13',
    bgAlt: '#131726',
    ink: '#ffffff',
    inkSoft: 'rgba(255,255,255,0.78)',
    inkMuted: 'rgba(255,255,255,0.56)',
    inkFaint: 'rgba(255,255,255,0.32)',
    hairline: 'rgba(255,255,255,0.14)',
    panel: 'rgba(255,255,255,0.07)',
    panelStrong: 'rgba(255,255,255,0.12)',
    radius: 20,
    barHeight: 5,
    bar: 'glow',
    labels: 'mixed',
  },
};

function themeFor(design, config) {
  const key = DESIGNS.includes(design) ? design : 'ascend';
  return { ...THEMES[key], design: key, fonts: fontsFor(config) };
}

// A tiny tiled noise texture. Flat gradients look like a colour picker; a
// whisper of grain makes them look printed.
let noiseTile = null;
function noise() {
  if (noiseTile) return noiseTile;
  const size = 64;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const data = ctx.createImageData(size, size);
  let seed = 1337;
  for (let i = 0; i < size * size; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const v = seed % 256;
    data.data[i * 4] = v;
    data.data[i * 4 + 1] = v;
    data.data[i * 4 + 2] = v;
    data.data[i * 4 + 3] = 18;
  }
  ctx.putImageData(data, 0, 0);
  noiseTile = canvas;
  return noiseTile;
}

module.exports = {
  DESIGNS,
  CARD_FONT_KEYS,
  fontsFor,
  THEMES,
  themeFor,
  hexToRgb,
  rgbToHex,
  alpha,
  mix,
  lighten,
  darken,
  shiftHue,
  luminance,
  accentText,
  noise,
};
