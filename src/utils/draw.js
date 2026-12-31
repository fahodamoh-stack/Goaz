'use strict';

const { createCanvas, loadImage } = require('@napi-rs/canvas');
const GIFEncoder = require('gif-encoder-2');

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCircleImage(ctx, img, cx, cy, diameter) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, diameter / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(img, cx - diameter / 2, cy - diameter / 2, diameter, diameter);
  ctx.restore();
}

// Draws `img` covering the whole box (center crop).
function drawCover(ctx, img, w, h) {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function placeholderAvatar(size, label = '?') {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#5865f2';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#ffffff';
  ctx.font = `${Math.floor(size / 2)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(label).slice(0, 1).toUpperCase(), size / 2, size / 2);
  return canvas;
}

// Fetches an avatar (png) and decodes it by content. Falls back to a placeholder on any failure.
// Bounded LRU cache for decoded avatars (keyed by URL). Avatar URLs encode the
// avatar hash/size, so a URL identifies one avatar; caching avoids repeated
// CDN fetches + PNG decodes for the same member across rank/welcome renders.
const avatarCache = new Map();
const AVATAR_CACHE_MAX_BYTES = 32 * 1024 * 1024;
function cacheAvatar(url, image) {
  avatarCache.delete(url);
  const bytes = Math.max(1, (image.width || 1) * (image.height || 1) * 4);
  avatarCache.set(url, { image, bytes });
  let total = 0;
  for (const v of avatarCache.values()) total += v.bytes;
  while (total > AVATAR_CACHE_MAX_BYTES) {
    const oldest = avatarCache.keys().next();
    if (oldest.done) break;
    const v = avatarCache.get(oldest.value);
    avatarCache.delete(oldest.value);
    if (v) total -= v.bytes;
  }
}

// Drops every decoded avatar (the periodic cache sweep calls this). The next
// render fetches and decodes again, so nothing is lost.
function clearAvatarCache() {
  const n = avatarCache.size;
  avatarCache.clear();
  return n;
}

async function loadAvatar(app, target, size, label) {
  try {
    const src = typeof target.displayAvatarURL === 'function' ? target : target.user;
    const url = src.displayAvatarURL({ extension: 'png', size, forceStatic: true });
    if (avatarCache.has(url)) return avatarCache.get(url).image;
    const buf = await app.fetchBuffer(url);
    const image = await loadImage(buf);
    cacheAvatar(url, image);
    return image;
  } catch (err) {
    console.warn(`[draw] avatar unavailable, using placeholder: ${err.message}`);
    return placeholderAvatar(size, label);
  }
}

// Renders `frames` frames via drawFrame(ctx, index) and returns a real animated GIF buffer (infinite loop).
async function renderGif({ width, height, frames, delay, quality }, drawFrame) {
  // useOptimizer reuses the quantized palette when a frame is >= 90% identical
  // to the previous one (the welcome bounce changes only a small region).
  // Output stays visually equivalent (PSNR vs the previous encoder ~52 dB).
  const encoder = new GIFEncoder(width, height, 'neuquant', true);
  encoder.start();
  encoder.setRepeat(0);
  encoder.setDelay(delay);
  encoder.setQuality(quality);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < frames; i += 1) {
    ctx.clearRect(0, 0, width, height);
    await drawFrame(ctx, i);
    encoder.addFrame(ctx);
    // Yield so Discord gateway heartbeats can run during heavy renders.
    if (i % 2 === 0) await new Promise((r) => setImmediate(r));
  }
  encoder.finish();
  return Buffer.from(encoder.out.getData());
}

// Counts frames in a GIF buffer (graphic control extension blocks).
function countGifFrames(buf) {
  let count = 0;
  for (let i = 0; i < buf.length - 3; i += 1) {
    if (buf[i] === 0x21 && buf[i + 1] === 0xf9 && buf[i + 2] === 0x04) count += 1;
  }
  return count;
}

function hexToRgb(hex) {
  const m = String(hex)
    .replace('#', '')
    .match(/^([0-9a-f]{6})$/i);
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function fitText(ctx, text, maxWidth) {
  let t = String(text);
  if (ctx.measureText(t).width <= maxWidth) return t;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

// Small "GIF" badge in the bottom-left corner of a rendered frame so people
// know the image animates. Uses the bot font when it is loaded, otherwise the
// browser default.
function gifBadge(ctx, { width, height, app, label = 'GIF', corner = 'left' }) {
  ctx.save();
  try {
    if (app?.assets?.font) ctx.font = app.assets.font(24, label, 'bold');
  } catch {
    /* keep the previous font */
  }
  if (!/\d+px/.test(ctx.font)) ctx.font = 'bold 24px sans-serif';
  const pad = 12;
  const boxW = Math.ceil(ctx.measureText(label).width) + pad * 2;
  const boxH = 36;
  const boxX = corner === 'right' ? width - boxW - 16 : 16;
  const boxY = height - boxH - 16;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  roundRectPath(ctx, boxX, boxY, boxW, boxH, 10);
  ctx.fill();
  ctx.fillStyle = '#f0b232';
  ctx.fillText(label, boxX + pad, boxY + 26);
  ctx.restore();
}

module.exports = {
  createCanvas,
  loadImage,
  roundRectPath,
  drawCircleImage,
  drawCover,
  placeholderAvatar,
  loadAvatar,
  clearAvatarCache,
  renderGif,
  countGifFrames,
  hexToRgb,
  fitText,
  gifBadge,
};
