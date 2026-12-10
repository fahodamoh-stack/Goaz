'use strict';

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { loadAvatar, renderGif } = require('../utils/draw');
const { warn } = require('../utils/errors');

// Old welcome GIF, restored as-is: the background and text stay fixed, only the
// member avatar bounces vertically (with a soft static shadow under it).
async function renderWelcomeGif(app, member, overrides = {}) {
  const cfg = { ...app.config.welcome, ...overrides };
  const bg = await app.assets.loadImage(app.config.assets.welcomeBackground) || await app.assets.loadImage('wlc.png');
  if (!bg) throw new Error('welcome background unavailable');
  const avatar = await loadAvatar(app, member, cfg.avatarFetchSize || 512, member.displayName);
  const width = bg.width;
  const height = bg.height;
  const fontOf = (size, text, weight = '') => app.assets.font(size, text, weight);

  const frames = Math.max(2, Number(cfg.frames) || 24);
  const amplitude = Number(cfg.bounceAmplitude) || 16;
  const size = Number(cfg.avatarSize) || 200;
  const cx = Number(cfg.centerX) || Math.round(width * 0.74);
  const cy = Number(cfg.centerY) || Math.round(height * 0.48);
  const radius = size / 2;
  const delay = Number(cfg.delayMs ?? cfg.frameDelayMs) || 70;
  const displayName = member.displayName || member.user.username;

  const fitTitleSize = (ctx, text, maxWidth, startSize) => {
    let fitted = startSize;
    do {
      ctx.font = fontOf(fitted, text, 'bold');
      if (ctx.measureText(text).width <= maxWidth) break;
      fitted -= 2;
    } while (fitted > 18);
    return fitted;
  };

  return renderGif({ width, height, frames, delay, quality: cfg.quality || 10 }, (ctx, i) => {
    const phase = (i / frames) * Math.PI * 2;
    const offset = Math.round(amplitude * Math.sin(phase));

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bg, 0, 0, width, height);

    // Soft static shadow under the avatar makes the bounce readable.
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.ellipse(cx, cy + radius + 12, radius * 0.66, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const titleY = Math.round(height * 0.44);

    // Main title (fitted to the space left of the avatar).
    const text = cfg.text || 'Welcome to Glory';
    const maxTextWidth = Math.max(220, cx - radius - 76);
    const titleSize = fitTitleSize(ctx, text, maxTextWidth, 56);
    ctx.save();
    ctx.font = fontOf(titleSize, text, 'bold');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(text, 48, titleY);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 48, titleY);
    ctx.restore();

    // Member name: Arabic font automatically when the name contains Arabic letters.
    const isArabicName = /[\u0600-\u06FF]/.test(displayName);
    ctx.save();
    ctx.font = fontOf(27, displayName);
    ctx.textBaseline = 'middle';
    ctx.textAlign = isArabicName ? 'right' : 'left';
    const nameX = isArabicName ? maxTextWidth + 48 : 50;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(displayName, nameX, titleY + 46);
    ctx.fillStyle = '#f2e8d5';
    ctx.fillText(displayName, nameX, titleY + 46);
    ctx.restore();

    // Small label above the title.
    const label = cfg.subtitle || 'Glory';
    ctx.save();
    ctx.font = fontOf(20, label);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.fillText(label, 50, titleY - 44);
    ctx.restore();

    // Avatar (the only animated element) with a white ring.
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
  });
}

async function fetchChannel(app, id) {
  if (!id) return null;
  try {
    return app.client.channels.cache.get(id) || (await app.client.channels.fetch(id));
  } catch (err) {
    warn('welcome', `channel ${id} unavailable`, err);
    return null;
  }
}

// The Glory logo banner posted right under every welcome (asset saved locally so
// it never depends on an expiring Discord CDN link).
async function sendWelcomeAfter(app, channel, seen) {
  if (!channel || seen.has(channel.id)) return false;
  const name = app.config.assets?.welcomeAfter;
  const data = name ? app.assets.readImage(name) : null;
  if (!data) return false;
  try {
    await channel.send({
      files: [new AttachmentBuilder(data.buffer, { name: `welcome-after.${data.type}` })],
      allowedMentions: { parse: [] },
    });
    seen.add(channel.id);
    return true;
  } catch (err) {
    warn('welcome', 'welcome-after banner failed', err);
    return false;
  }
}

// Old flows, restored:
// firstWelcome: mention+sticker, welcome text, then the GIF embed (title "Welcome to Glory").
// gifWelcome: embed with the GIF plus "talk here / plz read the rules" links.
async function sendWelcome(app, member, { force = false, gifOverrides } = {}) {
  if (!force && !app.settings.welcomeEnabled) return { skipped: true };
  // Anti rejoin-spam: the same member is welcomed at most once per cooldown window
  // (default 1 minute; config welcome.cooldownSeconds). The .wlc test command forces.
  if (!force) {
    const cooldownMs = (Number(app.config.welcome?.cooldownSeconds) || 60) * 1000;
    const key = `welcomeCooldowns.${member.guild.id}.${member.id}`;
    const last = Number(app.store.getPath(key, 0)) || 0;
    if (last && Date.now() - last < cooldownMs) return { skipped: true, cooldown: true };
    app.store.setPath(key, Date.now());
  }
  const first = await fetchChannel(app, app.settings.welcomeChannel('firstWelcome'));
  const second = await fetchChannel(app, app.settings.welcomeChannel('gifWelcome'));
  let gifBuffer = null;
  try {
    gifBuffer = await renderWelcomeGif(app, member, gifOverrides);
  } catch (err) {
    warn('welcome', 'gif generation failed; sending text only', err);
  }
  const result = { first: false, gif: false, gifBuffer, banner: false };
  const mention = `<@${member.id}>`;
  const allowed = { users: [member.id] };
  const bannerSeen = new Set();

  if (first) {
    try {
      await first.send({ content: mention, stickers: [app.config.sticker.welcome], allowedMentions: allowed });
    } catch (err) {
      warn('welcome', 'welcome sticker message failed; continuing', err);
    }
    try {
      await first.send({ content: `Welcome to Glory ${mention}`, allowedMentions: allowed });
      // No emoji and no GIF in this room any more (the owner asked for it) — the
      // text counts as a delivered welcome for the .wlc check.
      result.first = true;
    } catch (err) {
      warn('welcome', 'first welcome text failed', err);
    }
    // Glory logo banner posted right under this welcome.
    result.banner = await sendWelcomeAfter(app, first, bannerSeen) || result.banner;
  }

  if (second) {
    try {
      const buffer = gifBuffer || (await renderWelcomeGif(app, member, gifOverrides));
      const embed = new EmbedBuilder()
        .setTitle('Welcome to Glory')
        .setImage('attachment://welcome.gif')
        .setColor(0x2b2d31);
      const talkId = app.settings.welcomeChannel('firstWelcome') || '1560996836808855593';
      await second.send({
        content: `Welcome ${mention}\ntalk here <#${talkId}>\nplz read the rules <#1539365749418762311>`,
        embeds: [embed],
        files: [new AttachmentBuilder(buffer, { name: 'welcome.gif' })],
        allowedMentions: allowed,
      });
      result.gif = true;
    } catch (err) {
      warn('welcome', 'gif welcome message failed', err);
    }
    // Glory logo banner posted right under this welcome too.
    result.banner = await sendWelcomeAfter(app, second, bannerSeen) || result.banner;
  }
  return result;
}

async function applyAutorole(app, member) {
  const roleId = app.settings.autoroleId;
  if (!roleId) return false;
  try {
    await member.roles.add(roleId, 'Autorole');
    return true;
  } catch (err) {
    warn('welcome', `autorole ${roleId} could not be granted to ${member.id}`, err);
    return false;
  }
}

module.exports = { renderWelcomeGif, sendWelcome, applyAutorole };
