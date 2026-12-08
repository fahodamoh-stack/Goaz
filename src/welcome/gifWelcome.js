'use strict';

const GifEncoder = require('gif-encoder-2');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const { config, resolveAsset } = require('../utils/config');
const { welcomeChannel } = require('../utils/settings');
const logger = require('../utils/logger');

let fontsReady = false;
let backgroundPromise = null;

function registerFonts() {
  if (fontsReady) return;
  const english = GlobalFonts.registerFromPath(resolveAsset(config.welcome.fonts.english), 'GloryEnglish');
  const arabic = GlobalFonts.registerFromPath(resolveAsset(config.welcome.fonts.arabic), 'GloryArabic');
  if (!english || !arabic) logger.warn('One of the welcome fonts could not be registered.');
  fontsReady = true;
}

function loadBackground() {
  if (!backgroundPromise) backgroundPromise = loadImage(resolveAsset(config.welcome.background));
  return backgroundPromise;
}

function fontFor(text, size, weight = '') {
  const arabic = /[\u0600-\u06FF]/.test(text);
  return `${weight}${weight ? ' ' : ''}${size}px ${arabic ? 'GloryArabic' : 'GloryEnglish'}`;
}

function fitFont(ctx, text, maxWidth, startSize, fontName, weight = '') {
  let size = startSize;
  do {
    ctx.font = `${weight ? `${weight} ` : ''}${size}px ${fontName}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  } while (size > 18);
  return size;
}

async function fetchAvatar(member) {
  const url = member.user.displayAvatarURL({ extension: 'png', size: 512, forceStatic: true });
  if (url.startsWith('data:')) {
    return loadImage(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Avatar download failed (${response.status})`);
  return loadImage(Buffer.from(await response.arrayBuffer()));
}

/**
 * Renders a real looping GIF: the background and the text stay fixed,
 * only the member avatar bounces vertically.
 */
async function generateWelcomeGif(member) {
  registerFonts();
  const settings = config.welcome;
  const background = await loadBackground();
  const width = background.width;
  const height = background.height;
  const avatar = await fetchAvatar(member);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  const frames = Math.max(2, Number(settings.frames) || 24);
  const amplitude = Number(settings.bounceAmplitude) || 16;
  const size = Number(settings.avatarSize) || 200;
  const cx = Number(settings.avatarCenterX) || Math.round(width * 0.74);
  const cy = Number(settings.avatarCenterY) || Math.round(height * 0.48);
  const radius = size / 2;
  const delay = Number(settings.frameDelayMs) || 70;

  const encoder = new GifEncoder(width, height, 'neuquant', false, frames);
  encoder.setRepeat(0);
  encoder.setDelay(delay);
  encoder.setQuality(10);
  encoder.start();

  const displayName = member.displayName || member.user.username;

  for (let i = 0; i < frames; i += 1) {
    const phase = (i / frames) * Math.PI * 2;
    const offset = Math.round(amplitude * Math.sin(phase));

    // Static background (never moves).
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(background, 0, 0, width, height);

    // Soft static shadow under the avatar makes the bounce readable.
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.ellipse(cx, cy + radius + 12, radius * 0.66, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Main title, drawn with Awkward.ttf.
    const text = settings.text || 'Welcome to Glory';
    const maxTextWidth = Math.max(220, cx - radius - 76);
    const titleSize = fitFont(ctx, text, maxTextWidth, 56, 'GloryEnglish', 'bold');
    ctx.save();
    ctx.font = `bold ${titleSize}px GloryEnglish`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(text, 48, Math.round(height * 0.44));
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 48, Math.round(height * 0.44));
    ctx.restore();

    // Member name: Arabic font automatically when the name contains Arabic letters.
    const nameFont = fontFor(displayName, 27);
    ctx.save();
    ctx.font = nameFont;
    ctx.textBaseline = 'middle';
    ctx.textAlign = /[\u0600-\u06FF]/.test(displayName) ? 'right' : 'left';
    const nameX = /[\u0600-\u06FF]/.test(displayName) ? maxTextWidth + 48 : 50;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(displayName, nameX, Math.round(height * 0.44) + 46);
    ctx.fillStyle = '#f2e8d5';
    ctx.fillText(displayName, nameX, Math.round(height * 0.44) + 46);
    ctx.restore();

    // Small label, uses the Arabic font when required as well.
    const label = settings.subtitle || 'Glory';
    ctx.save();
    ctx.font = fontFor(label, 20);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.fillText(label, 50, Math.round(height * 0.44) - 44);
    ctx.restore();

    // Avatar (the only animated element).
    const y = cy + offset;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, y, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(avatar, cx - radius, y - radius, size, size);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, y, radius + 2, 0, Math.PI * 2);
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    encoder.addFrame(ctx);
  }

  encoder.finish();
  return encoder.out.getData();
}

async function sendGifWelcome(member, gifBuffer = null) {
  const channel = welcomeChannel(member.client || member.guild.client, 'gif');
  if (!channel || !channel.isTextBased()) {
    logger.warn('GIF welcome channel is not available.');
    return false;
  }

  try {
    const buffer = gifBuffer || await generateWelcomeGif(member);
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setTitle('Welcome to Glory')
      .setImage('attachment://welcome.gif')
      .setColor(0x2b2d31);
    await channel.send({
      content: `Welcome <@${member.id}>\ntalk here <#1560996836808855593>\nplz read the rules <#1539365749418762311>`,
      embeds: [embed],
      files: [{ attachment: buffer, name: 'welcome.gif' }],
      allowedMentions: { parse: ['users'] },
    });
    logger.ok(`Welcome GIF sent for ${member.user.tag}.`);
    return true;
  } catch (err) {
    logger.error(`Welcome GIF failed: ${err.stack || err.message}`);
    return false;
  }
}

module.exports = { generateWelcomeGif, sendGifWelcome };
