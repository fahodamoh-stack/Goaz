'use strict';

// The person's picture on a card, as one image.
//
// Discord cannot stack two components, so the look the owner sent - a wide
// banner with the member's avatar as a circle over its lower-left corner - is
// drawn here: one 600 px strip, the member's own profile banner when they have
// one, a strip in the card's accent colour when they do not, and the avatar on
// top of it. The result is attached to the message and shown as the card's
// picture, so a card is still one image and one message.
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { AttachmentBuilder } = require('discord.js');
const { warn } = require('../utils/errors');

const WIDTH = 600;
const BANNER_H = 180;
const AVATAR_D = 104;
const AVATAR_CX = 78;
const RING = 4;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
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
    return holder.displayAvatarURL({ size: 256, extension: 'png', forceStatic: true });
  } catch (_) {
    return null;
  }
}

function bannerUrlOf(member) {
  const holder = member && typeof member.bannerURL === 'function' ? member : member?.user;
  if (typeof holder?.bannerURL !== 'function') return null;
  try {
    return holder.bannerURL({ size: 600, extension: 'png' });
  } catch (_) {
    return null;
  }
}

/**
 * The card's picture: banner + avatar in one PNG.
 * @returns {Promise<{url: string, files: AttachmentBuilder[], buffer: Buffer} | null>}
 *   null when there is no avatar to draw (a card without a person keeps its text).
 */
async function personBanner(member, options = {}) {
  const {
    accent = 0x8b7bff,
    name = 'card-banner',
    avatarFile = null,
    bannerFile = null,
    progress = null, // { pct: 0..100 } - drawn into the picture, never as text glyphs
  } = options;
  const avatar = await load(avatarFile || avatarUrlOf(member));
  if (!avatar) return null;
  const banner = await load(bannerFile || bannerUrlOf(member));

  const BAR_ROW = progress ? 46 : 0;
  const height = BANNER_H + Math.round((AVATAR_D * 2) / 3) + 12 + BAR_ROW;
  let canvas;
  try {
    canvas = createCanvas(WIDTH, height);
  } catch (err) {
    warn('cards', 'the picture could not be drawn', err);
    return null;
  }
  const ctx = canvas.getContext('2d');

  // The banner strip. A member with no profile banner gets the card's own
  // accent colour, never a hole and never a stand-in person.
  ctx.save();
  roundRect(ctx, 0, 0, WIDTH, BANNER_H, 12);
  ctx.clip();
  if (banner) {
    const scale = Math.max(WIDTH / banner.width, BANNER_H / banner.height);
    const w = banner.width * scale;
    const h = banner.height * scale;
    ctx.drawImage(banner, (WIDTH - w) / 2, (BANNER_H - h) / 2, w, h);
  } else {
    // No banner of their own: a strip in the card's accent, lifted towards the
    // light so it still reads as a banner on a dark card instead of vanishing.
    const base = Number(accent) || 0x8b7bff;
    const lighten = (shift) => {
      const r = Math.min(255, ((base >> 16) & 0xff) + shift);
      const g = Math.min(255, ((base >> 8) & 0xff) + shift);
      const b = Math.min(255, (base & 0xff) + shift);
      return `rgb(${r},${g},${b})`;
    };
    const gradient = ctx.createLinearGradient(0, 0, WIDTH, BANNER_H);
    gradient.addColorStop(0, lighten(70));
    gradient.addColorStop(0.55, lighten(24));
    gradient.addColorStop(1, '#2b2d31');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, BANNER_H);
  }
  ctx.restore();

  // The avatar, a circle over the banner's bottom edge, with the card's own
  // background as the ring around it.
  const cy = BANNER_H - Math.round(AVATAR_D / 6);
  ctx.save();
  ctx.beginPath();
  ctx.arc(AVATAR_CX, cy, AVATAR_D / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  const side = Math.min(avatar.width, avatar.height);
  ctx.drawImage(
    avatar,
    (avatar.width - side) / 2,
    (avatar.height - side) / 2,
    side,
    side,
    AVATAR_CX - AVATAR_D / 2,
    cy - AVATAR_D / 2,
    AVATAR_D,
    AVATAR_D,
  );
  ctx.restore();
  ctx.beginPath();
  ctx.arc(AVATAR_CX, cy, AVATAR_D / 2 + RING / 2, 0, Math.PI * 2);
  ctx.lineWidth = RING;
  ctx.strokeStyle = '#2b2d31';
  ctx.stroke();

  // The progress bar, painted. A text bar made of block glyphs can come out as
  // tofu in a client that lacks the character, so it is drawn, not typed.
  if (progress) {
    const pct = Math.max(0, Math.min(100, Number(progress.pct) || 0));
    const x = 24;
    const w = WIDTH - x * 2;
    const y = height - 34;
    ctx.fillStyle = '#3f4147';
    roundRect(ctx, x, y, w, 10, 5);
    ctx.fill();
    const hex = `#${Number(accent).toString(16).padStart(6, '0')}`;
    ctx.fillStyle = hex;
    roundRect(ctx, x, y, Math.max(10, Math.round((w * pct) / 100)), 10, 5);
    ctx.fill();
  }

  const buffer = canvas.toBuffer('image/png');
  return {
    url: `attachment://${name}.png`,
    files: [new AttachmentBuilder(buffer, { name: `${name}.png` })],
    buffer,
    width: WIDTH,
    height,
  };
}

module.exports = { personBanner, WIDTH, BANNER_H, AVATAR_D };
