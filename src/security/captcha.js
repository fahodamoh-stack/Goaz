'use strict';

const { warn } = require('../utils/errors');

// Image captcha for the verification gate. Drawn with @napi-rs/canvas, the
// same canvas library the welcome/rank cards already use, so no new dependency.
// Rendering never throws to the caller: when the canvas backend is unavailable
// the caller falls back to a text captcha instead of blocking a join.
const WIDTH = 320;
const HEIGHT = 120;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 look-alikes

/**
 * @param {number} [length]
 * @returns {string}
 */
function randomCode(length = 5) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return out;
}

/**
 * @param {string} code
 * @returns {Buffer | null} PNG bytes, or null when the canvas backend is missing
 */
function renderCaptcha(code) {
  try {
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2b2d31';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    // Noise dots and lines so a bot cannot read the code from a clean image.
    for (let i = 0; i < 60; i += 1) {
      ctx.fillStyle = i % 2 ? '#3a3d44' : '#454951';
      ctx.beginPath();
      ctx.arc(Math.random() * WIDTH, Math.random() * HEIGHT, 1 + Math.random() * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 5; i += 1) {
      ctx.strokeStyle = i % 2 ? '#57f287' : '#ed4245';
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1 + Math.random() * 2;
      ctx.beginPath();
      ctx.moveTo(Math.random() * WIDTH, Math.random() * HEIGHT);
      ctx.lineTo(Math.random() * WIDTH, Math.random() * HEIGHT);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const step = WIDTH / (code.length + 1);
    for (let i = 0; i < code.length; i += 1) {
      const size = 34 + Math.floor(Math.random() * 12);
      ctx.save();
      ctx.translate(step * (i + 1), HEIGHT / 2 + (Math.random() * 12 - 6));
      ctx.rotate((Math.random() * 24 - 12) * (Math.PI / 180));
      ctx.font = `bold ${size}px sans-serif`;
      ctx.fillStyle = i % 3 === 0 ? '#ffffff' : i % 3 === 1 ? '#fee75c' : '#9fd8ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(code[i], 0, 0);
      ctx.restore();
    }
    return canvas.toBuffer('image/png');
  } catch (err) {
    warn('security', 'captcha image render failed', err);
    return null;
  }
}

module.exports = { randomCode, renderCaptcha, ALPHABET };
