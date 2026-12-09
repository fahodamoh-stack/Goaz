'use strict';

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { drawCover, drawCircleImage, loadAvatar, renderGif } = require('../utils/draw');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

// Animated welcome GIF: wlc.png background, 512px avatar drawn at avatarSize bouncing vertically.
async function renderWelcomeGif(app, member, overrides = {}) {
  const cfg = { ...app.config.welcome, ...overrides };
  const bg = await app.assets.loadImage(app.config.assets.welcomeBackground);
  const avatar = await loadAvatar(app, member, cfg.avatarFetchSize, member.displayName);
  const { width, height } = cfg;
  return renderGif({ width, height, frames: cfg.frames, delay: cfg.delayMs, quality: cfg.quality }, (ctx, i) => {
    if (bg) drawCover(ctx, bg, width, height);
    else {
      const g = ctx.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, '#1e1f22');
      g.addColorStop(1, '#5865f2');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }
    const dy = Math.sin((i / cfg.frames) * Math.PI * 2) * cfg.bounceAmplitude;
    ctx.beginPath();
    ctx.arc(cfg.centerX, cfg.centerY + dy, cfg.avatarSize / 2 + 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    drawCircleImage(ctx, avatar, cfg.centerX, cfg.centerY + dy, cfg.avatarSize);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 8;
    ctx.font = `44px "Awkward", sans-serif`;
    ctx.fillText(cfg.text, cfg.centerX, height - 62);
    ctx.font = `28px "ZainRounded", "Awkward", sans-serif`;
    ctx.fillText(cfg.subtitle, cfg.centerX, height - 22);
    ctx.shadowBlur = 0;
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

// Sends both welcome flows: firstWelcome (mention+sticker, text, embed with gif) and gifWelcome (gif only).
async function sendWelcome(app, member, { force = false, gifOverrides } = {}) {
  if (!force && !app.settings.welcomeEnabled) return { skipped: true };
  const guild = member.guild;
  const first = await fetchChannel(app, app.settings.welcomeChannel('firstWelcome'));
  const second = await fetchChannel(app, app.settings.welcomeChannel('gifWelcome'));
  let gifBuffer = null;
  try {
    gifBuffer = await renderWelcomeGif(app, member, gifOverrides);
  } catch (err) {
    warn('welcome', 'gif generation failed; sending text only', err);
  }
  const result = { first: false, gif: false, gifBuffer };
  const mention = `<@${member.id}>`;
  const allowed = { users: [member.id] };

  if (first) {
    try {
      await first.send({ content: mention, stickers: [app.config.sticker.welcome], allowedMentions: allowed });
    } catch (err) {
      warn('welcome', 'welcome sticker message failed; continuing', err);
      try {
        await first.send({ content: mention, allowedMentions: allowed });
      } catch (err2) {
        warn('welcome', 'welcome mention failed', err2);
      }
    }
    try {
      const emoji = await resolveEmojiText(app.client, app.config.emojis.welcome, guild);
      await first.send({ content: `Welcome to Glory ${mention} ${emoji}`.trim(), allowedMentions: allowed });
      const payload = { allowedMentions: allowed };
      const embed = new EmbedBuilder().setColor(0x2b2d31);
      if (gifBuffer) {
        embed.setImage('attachment://welcome.gif');
        payload.files = [new AttachmentBuilder(gifBuffer, { name: 'welcome.gif' })];
      } else {
        embed.setDescription(`Welcome to Glory ${mention}`);
      }
      payload.embeds = [embed];
      await first.send(payload);
      result.first = true;
    } catch (err) {
      warn('welcome', 'firstWelcome messages failed', err);
    }
  }
  if (second && gifBuffer) {
    try {
      await second.send({ files: [new AttachmentBuilder(gifBuffer, { name: 'welcome.gif' })], allowedMentions: { parse: [] } });
      result.gif = true;
    } catch (err) {
      warn('welcome', 'gifWelcome message failed', err);
    }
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
