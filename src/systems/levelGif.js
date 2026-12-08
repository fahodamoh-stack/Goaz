'use strict';

const path = require('node:path');
const { AttachmentBuilder } = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { root } = require('../utils/config');

async function fetchAvatar(member) {
  const url = member.user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Avatar fetch failed ${res.status}`);
  return loadImage(Buffer.from(await res.arrayBuffer()));
}

async function generateLevelGif(member, level) {
  // Use provided asset as base frame; add bouncing avatar + level text overlay.
  const bg = await loadImage(path.join(root, 'assets', 'lv1.gif'));
  const avatar = await fetchAvatar(member);
  const width = bg.width;
  const height = bg.height;
  const frames = 16;
  const encoder = new (require('gif-encoder-2'))(width, height, 'neuquant', false, frames);
  encoder.setRepeat(0);
  encoder.setDelay(80);
  encoder.setQuality(10);
  encoder.start();

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const name = member.displayName || member.user.username;

  for (let i = 0; i < frames; i++) {
    const t = (i / frames) * Math.PI * 2;
    const bounce = Math.round(Math.sin(t) * 10);
    ctx.clearRect(0,0,width,height);
    ctx.drawImage(bg, 0, 0, width, height);

    // avatar circle (bouncing)
    const size = Math.min(width, height) * 0.34;
    const cx = width * 0.5;
    const cy = height * 0.52 + bounce;
    const r = size / 2;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2); ctx.closePath(); ctx.clip();
    ctx.drawImage(avatar, cx-r, cy-r, size, size);
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r+3, 0, Math.PI*2); ctx.lineWidth = 5; ctx.strokeStyle = '#ffffff'; ctx.stroke(); ctx.restore();

    // Text
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 6;
    ctx.font = 'bold 42px sans-serif';
    ctx.strokeText('LEVEL UP', width/2, 58);
    ctx.fillText('LEVEL UP', width/2, 58);
    ctx.font = 'bold 28px sans-serif';
    ctx.strokeText(`Level ${level}`, width/2, 96);
    ctx.fillText(`Level ${level}`, width/2, 96);
    ctx.font = 'bold 22px sans-serif';
    const shown = name.length > 22 ? name.slice(0, 21) + '…' : name;
    ctx.strokeText(shown, width/2, height - 28);
    ctx.fillText(shown, width/2, height - 28);
    ctx.restore();

    encoder.addFrame(ctx);
  }
  encoder.finish();
  return Buffer.from(encoder.out.getData());
}

module.exports = { generateLevelGif };
