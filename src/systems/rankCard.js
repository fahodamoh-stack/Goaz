'use strict';

const {
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { createCanvas, roundRectPath, drawCircleImage, drawCover, loadImage, placeholderAvatar, loadAvatar, renderGif, hexToRgb, fitText } = require('../utils/draw');
const { warn } = require('../utils/errors');
const roleImages = require('./roleImages');

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

// The bar PNGs contain a baked fill; sample mid-row pixels to get the fill/track colors.
// The palette depends only on the decoded image, so cache it per image object.
const barPaletteCache = new WeakMap();
async function barPalette(app, band) {
  const fallback = { fill: band.fallbackFill, track: app.config.levelSystem.barTrackFallback, source: 'fallback' };
  try {
    const img = await app.assets.loadImage(band.file);
    if (!img) return fallback;
    if (barPaletteCache.has(img)) return barPaletteCache.get(img);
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
    const result = { fill, track, source: 'asset' };
    barPaletteCache.set(img, result);
    return result;
  } catch (err) {
    warn('rank', `bar palette fallback for ${band.file}`, err);
    return fallback;
  }
}

function layout(width, height) {
  const left = 40;
  const right = width - 40;
  return {
    left,
    right,
    banner: { x: 24, y: 24, w: width - 48, h: 200, r: 24 },
    avatar: { cx: 150, cy: 150, d: 150 },
    serverIcon: { cx: width - 84, cy: 84, d: 76 },
    rows: { name: 292, level: 352, tier: 408 },
    progress: { x: left, y: 446, w: 340, h: 8 },
    smallTextY: 486,
    rewardsY: { heading: 532, coins: 566, role: 596 },
  };
}

// Loads a custom emoji as a canvas image (static frame) from the CDN; null on any failure.
// Per-app cache (emoji ids are stable) plus timer cleanup.
const emojiImageCache = new WeakMap();
async function loadEmojiImage(app, id) {
  if (!id) return null;
  let map = emojiImageCache.get(app);
  if (!map) {
    map = new Map();
    emojiImageCache.set(app, map);
  }
  if (map.has(id)) return map.get(id);
  let timer = null;
  try {
    const buf = await Promise.race([
      app.fetchBuffer(`https://cdn.discordapp.com/emojis/${id}.png?size=96`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('emoji fetch timeout')), 2500);
      }),
    ]);
    const img = await loadImage(buf);
    map.set(id, img);
    return img;
  } catch (_) {
    map.set(id, null);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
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

// Static PNG rank card (reference layout): our banner artwork at the top with the member
// avatar inside it, then Name/Level/Tier rows with pills, a thin progress line,
// its caption, and "Rewards you earned" (lifetime level coins + current level role).
async function renderRankCard(app, member) {
  const { width, height, background } = app.config.rankCard;
  const frames = Number(app.config.rankCard.gifFrames) || 14;
  const delay = Number(app.config.rankCard.gifDelayMs) || 90;
  const guildId = member.guild.id;
  const rec = app.levels.user(guildId, member.id);
  const prog = app.levels.math.progress(rec.messages);
  const tier = app.levels.math.statusTier(prog.level);
  const band = app.levels.math.barBand(prog.pct);
  const color = tier.color;
  const L = layout(width, height);
  const palette = await barPalette(app, band);
  const fontOf = (size, text) => app.assets.font(size, text);
  const nf = (n) => Number(n).toLocaleString('en-US');

  const bg = await app.assets.loadImage(app.config.assets.levelUpBackground).catch(() => null);
  const avatar = await loadAvatar(app, member, 256, member.displayName);
  const sparkleImg = await loadEmojiImage(app, app.config.emojis?.sparkleHearts);
  // Special image: the member's highest mapped role (or the special-person
  // image) shown inside the banner. Null when the role has no picture.
  const rolePick = await roleImages.loadRoleImage(app, member).catch(() => null);
  const roleImg = rolePick?.image || null;
  const name = member.displayName || member.user?.username || 'Member';
  const username = member.user?.username || name;

  const earnedCoins = (rec.rewardsGiven || []).reduce((sum, key) => {
    const m = /^level:(\d+)$/.exec(String(key));
    return m ? sum + app.levels.math.rewardCoins(Number(m[1])) : sum;
  }, 0);
  const levelRoleId = app.levels.math.levelRoleFor(prog.level)?.roleId || null;
  const levelRole = levelRoleId ? member.guild.roles?.cache?.get(levelRoleId) : null;
  const roleText = levelRole ? `@${levelRole.name}` : '—';
  const roleColor = levelRole && levelRole.color ? `#${levelRole.color.toString(16).padStart(6, '0')}` : color;

  function drawFrame(ctx, i) {
    const wave = Math.sin((i / frames) * Math.PI * 2);
    const bounce = Math.round(wave * 10);
    const pan = Math.round(wave * 12);

    // Card base, then the wide banner artwork (our image) in its own rounded frame.
    roundRectPath(ctx, 0, 0, width, height, 32);
    ctx.fillStyle = background;
    ctx.fill();

    const B = L.banner;
    ctx.save();
    roundRectPath(ctx, B.x, B.y, B.w, B.h, B.r);
    ctx.clip();
    ctx.translate(B.x + pan, B.y);
    if (bg) drawCover(ctx, bg, B.w, B.h);
    else {
      ctx.fillStyle = '#1e1f22';
      ctx.fillRect(-pan, 0, B.w, B.h);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.fillRect(-pan, 0, B.w, B.h);
    ctx.restore();

    // White name tag in the banner's top-left corner (member name, Glory font).
    ctx.font = fontOf(20, name);
    const tagText = fitText(ctx, name, 360);
    const gifW = ctx.measureText(tagText).width + 22;
    roundRectPath(ctx, B.x + 14, B.y + 14, gifW, 30, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#1e1f22';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(tagText, B.x + 14 + gifW / 2, B.y + 36);
    ctx.textAlign = 'left';

    // Member avatar inside the banner (left), bouncing with the wave, colored ring.
    const avCy = L.avatar.cy + bounce;
    ctx.beginPath();
    ctx.arc(L.avatar.cx, avCy, L.avatar.d / 2 + 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    drawCircleImage(ctx, avatar, L.avatar.cx, avCy, L.avatar.d);

    // Highest-role image (or the special-person image) inside the banner.
    if (roleImg) {
      const rx = width - 330;
      const ry = 104;
      const rw = 184;
      const rh = 104;
      ctx.save();
      roundRectPath(ctx, rx, ry, rw, rh, 14);
      ctx.clip();
      drawCover(ctx, roleImg, rw, rh);
      ctx.restore();
      roundRectPath(ctx, rx, ry, rw, rh, 14);
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    // Label left, value in a dark pill on the right.
    const pill = (text, cy, valueColor = '#ffffff') => {
      ctx.font = fontOf(28, text);
      const tw = ctx.measureText(text).width;
      const pw = tw + 40;
      const px = L.right - pw;
      roundRectPath(ctx, px, cy - 23, pw, 46, 12);
      ctx.fillStyle = 'rgba(49,51,56,0.95)';
      ctx.fill();
      ctx.fillStyle = valueColor;
      ctx.textAlign = 'center';
      ctx.fillText(text, px + pw / 2, cy + 10);
      ctx.textAlign = 'left';
    };
    const pillRow = (yy, label, value, valueColor) => {
      ctx.fillStyle = '#ffffff';
      ctx.font = fontOf(30, label);
      ctx.fillText(label, L.left, yy);
      pill(fitText(ctx, String(value), 300), yy - 10, valueColor);
    };

    pillRow(L.rows.name, 'Name', username);
    pillRow(L.rows.level, 'Level', String(prog.level));
    pillRow(L.rows.tier, 'Tier', tier.name, color);

    // Thin progress line (left) with the percentage pill on the right.
    const { x, y, w, h } = L.progress;
    roundRectPath(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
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
    pill(`${prog.pct}%`, y + h / 2, color);

    // Small progress caption under the line.
    ctx.fillStyle = '#b5bac1';
    ctx.font = fontOf(22, 'to level');
    const caption = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} XP · ${prog.pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} XP to level ${prog.level + 1} · ${prog.pct}%`;
    ctx.fillText(caption, L.left, L.smallTextY);

    // Rewards you earned: lifetime level coins + current level role in its own color.
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(L.left, L.rewardsY.heading - 30, L.right - L.left, 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = fontOf(28, 'Rewards you earned');
    let rewardsX = L.left;
    if (sparkleImg) {
      ctx.drawImage(sparkleImg, L.left, L.rewardsY.heading - 34, 34, 34);
      rewardsX = L.left + 46;
    }
    ctx.fillText('Rewards you earned', rewardsX, L.rewardsY.heading);

    ctx.beginPath();
    ctx.arc(L.left + 11, L.rewardsY.coins - 9, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#f7c948';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#b8860b';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = fontOf(26, 'coins');
    ctx.fillText(`${nf(earnedCoins)} coins`, L.left + 34, L.rewardsY.coins);

    ctx.fillStyle = roleColor;
    ctx.font = fontOf(26, roleText);
    ctx.fillText(fitText(ctx, roleText, 500), L.left, L.rewardsY.role);
  }

  // Static single frame (no GIF in rank cards any more): frame 0 = neutral pose.
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawFrame(ctx, 0);
  const buffer = canvas.toBuffer('image/png');
  return {
    buffer,
    progress: prog,
    tier,
    band,
    palette,
    layout: L,
    colorRgb: hexToRgb(color),
    earnedCoins,
    roleImage: rolePick ? { file: rolePick.file, roleId: rolePick.roleId, special: rolePick.special } : null,
  };
}

// Static banner PNG for the Components V2 rank message: our artwork with the
// member avatar inside it (the owner dropped the animated GIF from rank cards).
async function renderBannerImage(app, member) {
  const width = Number(app.config.rankCard.width) || 1000;
  const height = 280;
  const guildId = member.guild.id;
  const rec = app.levels.user(guildId, member.id);
  const prog = app.levels.math.progress(rec.messages);
  const tier = app.levels.math.statusTier(prog.level);
  const color = tier.color;
  const bg = await app.assets.loadImage(app.config.assets.levelUpBackground).catch(() => null);
  const avatar = await loadAvatar(app, member, 256, member.displayName);
  const fontOf = (size, text, weight = '') => app.assets.font(size, text, weight);
  const A = { cx: 150, cy: 150, d: 150 };

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  if (bg) drawCover(ctx, bg, width, height);
  else {
    ctx.fillStyle = '#1e1f22';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // White name tag in the banner's top-left corner (member name, Glory font).
  ctx.font = fontOf(20, member.displayName || member.user?.username || 'Member');
  const tagText = fitText(ctx, member.displayName || member.user?.username || 'Member', 360);
  const gifW = ctx.measureText(tagText).width + 22;
  roundRectPath(ctx, 14, 14, gifW, 30, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.fillStyle = '#1e1f22';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(tagText, 14 + gifW / 2, 36);
  ctx.textAlign = 'left';

  const avCy = A.cy;
  ctx.beginPath();
  ctx.arc(A.cx, avCy, A.d / 2 + 7, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  drawCircleImage(ctx, avatar, A.cx, avCy, A.d);

  const buffer = canvas.toBuffer('image/png');
  return { buffer, progress: prog, tier };
}

// Final rank message: Components V2 container — stat sections with disabled
// pill buttons on the right, mentioning only the member. (The banner image
// on top was removed at the owner's request: it rendered as an empty black
// box because its background asset is not in the repo.) Safe fallback =
// classic embed with the bar image.

async function buildRankMessage(app, member) {
  const mention = { content: `<@${member.id}>`, allowedMentions: { users: [member.id] } };
  try {
    const rec = app.levels.user(member.guild.id, member.id);
    const prog = app.levels.math.progress(rec.messages);
    const tier = app.levels.math.statusTier(prog.level);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const username = member.user?.username || member.displayName || member.id;
    const pillButton = (customId, label, emojiId) => {
      const b = new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(true);
      if (emojiId) b.setEmoji({ id: emojiId });
      return b;
    };
    const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
    const row = (text, accessory) => new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
      .setButtonAccessory(accessory);
    const caption = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} XP · ${prog.pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} XP to level ${prog.level + 1} · ${prog.pct}%`;
    const container = new ContainerBuilder()
      .setAccentColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0));

    // Highest-role image at the top (special-person image wins). Skipped
    // silently when the picked file is missing or not a valid image.
    const files = [];
    const pick = roleImages.pickRoleImage(app, member);
    if (pick) {
      const data = app.assets.readImage(pick.file);
      if (data) {
        const ext = (pick.file.split('.').pop() || 'png').toLowerCase();
        const fileName = `role-image.${ext === 'jpeg' ? 'jpg' : ext}`;
        files.push(new AttachmentBuilder(data.buffer, { name: fileName }));
        container
          .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`)));
      }
    }

    // Stat sections; a divider precedes each (except a leading one when
    // there is no role image above).
    const sections = [
      row(`**Name**\n<@${member.id}>`, pillButton('rank:noop:name', username, app.config.emojis?.member)),
      // Plain normal number in the level pill (owner asked: just the number).
      row('**Level**', pillButton('rank:noop:level', `${prog.level}`)),
      row('**Tier**', pillButton('rank:noop:tier', `○ ${tier.name}`)),
      row(caption, pillButton('rank:noop:pct', `☆ ${prog.pct}%`)),
    ];
    sections.forEach((section, idx) => {
      if (idx > 0 || files.length) container.addSeparatorComponents(sep());
      container.addSectionComponents(section);
    });
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files,
      allowedMentions: { users: [member.id] },
      card: { progress: prog, tier },
    };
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
