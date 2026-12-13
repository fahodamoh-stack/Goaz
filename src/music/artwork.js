'use strict';

const { createCanvas, loadImage } = require('../utils/assets');
const { warn } = require('../utils/errors');

// Song artwork with the gold GLORY wordmark burned in (spec section 10).
// Generated once per track and cached in memory; the panel builder falls
// back to the raw artwork URL when generation is impossible (no artwork,
// fetch failure, undecodable bytes).

const WIDTH = 800;
const HEIGHT = 450;
const cache = new Map();
const MAX_CACHE = 24;

function putCache(key, value) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

async function gloryArtwork(app, record) {
  const url = record && record.artworkUrl;
  if (!url) return null;
  const key = record.uri || url;
  if (cache.has(key)) return cache.get(key);

  let result = null;
  try {
    const buffer = await app.fetchBuffer(url);
    const img = await loadImage(buffer);
    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    // Cover-fit the artwork into 800x450.
    const scale = Math.max(WIDTH / img.width, HEIGHT / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (WIDTH - dw) / 2, (HEIGHT - dh) / 2, dw, dh);
    // Readability gradient along the bottom third.
    const gradient = ctx.createLinearGradient(0, HEIGHT * 0.55, 0, HEIGHT);
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(1, 'rgba(0,0,0,0.85)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, HEIGHT * 0.55, WIDTH, HEIGHT * 0.45);
    // Gold rule + wordmark, using the registered Glory fonts when present.
    ctx.fillStyle = '#f0b232';
    ctx.fillRect(36, HEIGHT - 118, 120, 5);
    const font = app.assets && typeof app.assets.font === 'function'
      ? app.assets.font(58, 'GLORY', '700')
      : '700 58px sans-serif';
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeText('GLORY', 34, HEIGHT - 36);
    ctx.fillStyle = '#f5c451';
    ctx.fillText('GLORY', 34, HEIGHT - 36);
    result = { buffer: canvas.toBuffer('image/png'), name: 'glory-cover.png' };
  } catch (err) {
    warn('music', `could not render GLORY artwork for ${key}`, err);
    result = null;
  }
  putCache(key, result);
  return result;
}

module.exports = { gloryArtwork, _cache: cache };
