'use strict';

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { createCanvas, roundRectPath, drawCircleImage, drawCover, loadImage, placeholderAvatar, loadAvatar, hexToRgb, fitText } = require('../utils/draw');
const { warn } = require('../utils/errors');

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

// The bar PNGs contain a baked fill; sample mid-row pixels to get the fill/track colors.
async function barPalette(app, band) {
  const fallback = { fill: band.fallbackFill, track: app.config.levelSystem.barTrackFallback, source: 'fallback' };
  try {
    const img = await app.assets.loadImage(band.file);
    if (!img) return fallback;
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const y = Math.floor(img.height / 2);
    const sample = (xf) => {
      const d = ctx.getImageData(Math.min(img.width - 1, Math.floor(img.width * xf)), y, 1, 1).data;
      return d[3] > 200 ? [d[0], d[1], d[2]] : null;
    };
    const fill = sample(0.08) || sample(0.12);
    const track = sample(0.96) || sample(0.92);
    if (!fill || !track || dist(fill, track) < 30) return fallback;
    return { fill, track, source: 'asset' };
  } catch (err) {
    warn('rank', `bar palette fallback for ${band.file}`, err);
    return fallback;
  }
}

function layout(width, height) {
  const textX = 300;
  const right = width - 40;
  const avatar = { cx: 150, cy: 195, d: 190 };
  return {
    textX,
    right,
    avatar,
    memberName: { x: avatar.cx, y: avatar.cy + avatar.d / 2 + 52, maxWidth: 280 },
    serverIcon: { cx: width - 72, cy: 72, d: 88 },
    level: { y: 150 },
    bar: { x: textX, y: 178, w: right - textX, h: 14 },
    divider1: 222,
    rows: [268, 315, 362, 409],
    divider2: 436,
    statusRow: 482,
  };
}

async function loadGuildIcon(app, guild) {
  try {
    if (!guild || typeof guild.iconURL !== 'function') return null;
    const url = guild.iconURL({ extension: 'png', size: 128, dynamic: false });
    if (!url) return null;
    return await loadImage(await app.fetchBuffer(url));
  } catch (_) {
    return null;
  }
}

async function renderRankCard(app, member) {
  const { width, height, background } = app.config.rankCard;
  const guildId = member.guild.id;
  const rec = app.levels.user(guildId, member.id);
  const prog = app.levels.math.progress(rec.messages);
  const tier = app.levels.math.statusTier(prog.level);
  const band = app.levels.math.barBand(prog.pct);
  const color = tier.color;
  const L = layout(width, height);
  const palette = await barPalette(app, band);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const fontOf = (size, text) => app.assets.font(size, text);

  // Banner background (the wide artwork) darkened so the text stays readable.
  const bg = await app.assets.loadImage(app.config.assets.levelUpBackground).catch(() => null);
  ctx.save();
  roundRectPath(ctx, 0, 0, width, height, 32);
  ctx.clip();
  if (bg) drawCover(ctx, bg, width, height);
  else {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.fillStyle = 'rgba(10,10,12,0.74)';
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // Member avatar (far left) with colored ring, name underneath it.
  const avatar = await loadAvatar(app, member, 256, member.displayName);
  ctx.beginPath();
  ctx.arc(L.avatar.cx, L.avatar.cy, L.avatar.d / 2 + 8, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  drawCircleImage(ctx, avatar, L.avatar.cx, L.avatar.cy, L.avatar.d);

  const name = member.displayName || member.user?.username || 'Member';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = fontOf(34, name);
  ctx.fillText(fitText(ctx, name, L.memberName.maxWidth), L.memberName.x, L.memberName.y);

  // Server icon (top right corner) with colored ring; placeholder initial when there is none.
  const guildIcon = await loadGuildIcon(app, member.guild);
  const iconImg = guildIcon || placeholderAvatar(128, member.guild?.name || 'Server');
  ctx.beginPath();
  ctx.arc(L.serverIcon.cx, L.serverIcon.cy, L.serverIcon.d / 2 + 5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  drawCircleImage(ctx, iconImg, L.serverIcon.cx, L.serverIcon.cy, L.serverIcon.d);

  // Level / pct
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = fontOf(34, 'Level');
  ctx.fillText(`Level ${prog.level}`, L.textX, L.level.y);
  ctx.textAlign = 'right';
  ctx.fillStyle = color;
  ctx.font = fontOf(34, '%');
  ctx.fillText(`${prog.pct}%`, L.right, L.level.y);

  // Progress bar: track + fill by the real percentage
  const { x, y, w, h } = L.bar;
  roundRectPath(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = rgb(palette.track);
  ctx.fill();
  const fillW = Math.round((w * prog.pct) / 100);
  if (fillW > 0) {
    ctx.save();
    roundRectPath(ctx, x, y, w, h, h / 2);
    ctx.clip();
    roundRectPath(ctx, x, y, Math.max(fillW, h), h, h / 2);
    ctx.fillStyle = rgb(palette.fill);
    ctx.fill();
    ctx.restore();
  }

  const divider = (yy) => {
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(L.textX, yy, L.right - L.textX, 2);
  };
  const row = (yy, label, value, valueColor = '#ffffff') => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#b5bac1';
    ctx.font = fontOf(30, label);
    ctx.fillText(label, L.textX, yy);
    ctx.textAlign = 'right';
    ctx.fillStyle = valueColor;
    ctx.font = fontOf(30, String(value));
    ctx.fillText(String(value), L.right, yy);
  };
  const nf = (n) => Number(n).toLocaleString('en-US');

  divider(L.divider1);
  row(L.rows[0], 'XP', nf(rec.xp));
  row(L.rows[1], 'Messages', `${nf(prog.current)} / ${nf(prog.next)}`);
  row(L.rows[2], 'Voice', nf(app.levels.voiceMinutes(rec)));
  row(L.rows[3], 'Coins', nf(app.coins.balance(guildId, member.id)));
  divider(L.divider2);
  row(L.statusRow, 'Status', tier.name, color);

  return {
    buffer: canvas.toBuffer('image/png'),
    progress: prog,
    tier,
    band,
    palette,
    layout: L,
    colorRgb: hexToRgb(color),
  };
}

// Final Discord message: the member is mentioned, plus a single image (no text fields).
// Safe fallback = embed with the bar image only (still mentioning the member).
async function buildRankMessage(app, member) {
  const mention = { content: `<@${member.id}>`, allowedMentions: { users: [member.id] } };
  try {
    const card = await renderRankCard(app, member);
    return { ...mention, files: [new AttachmentBuilder(card.buffer, { name: 'rank-card.png' })], card };
  } catch (err) {
    warn('rank', 'rank-card render failed, using bar fallback', err);
    const rec = app.levels.user(member.guild.id, member.id);
    const prog = app.levels.math.progress(rec.messages);
    const band = app.levels.math.barBand(prog.pct);
    const data = app.assets.readImage(band.file);
    const embed = new EmbedBuilder().setColor(hexToRgb(app.levels.math.statusTier(prog.level).color).reduce((a, c) => a * 256 + c, 0));
    if (!data) return { ...mention, embeds: [embed], fallback: true };
    embed.setImage(`attachment://${band.file}`);
    return {
      ...mention,
      embeds: [embed],
      files: [new AttachmentBuilder(data.buffer, { name: band.file })],
      fallback: true,
    };
  }
}

module.exports = { renderRankCard, buildRankMessage, barPalette };
