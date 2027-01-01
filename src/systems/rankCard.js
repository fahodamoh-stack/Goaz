'use strict';

const {
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const {
  createCanvas,
  roundRectPath,
  drawCircleImage,
  drawCover,
  loadImage,
  loadAvatar,
  hexToRgb,
  fitText,
} = require('../utils/draw');
const { warn } = require('../utils/errors');
const roleImages = require('./roleImages');

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

// A number inside an Arabic line is wrapped in an isolate, so bidi cannot move
// it to the wrong side of the words around it.
const iso = (value) => `\u2066${value}\u2069`;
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

function layout(width) {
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

// Static PNG rank card (reference layout): our banner artwork at the top with the member
// avatar inside it, then Name/Level/Tier rows with pills, a thin progress line,
// its caption, and "Rewards you earned" (lifetime level coins + current level role).
async function renderRankCard(app, member) {
  const { width, height, background } = app.config.rankCard;
  const frames = Number(app.config.rankCard.gifFrames) || 14;
  const guildId = member.guild.id;
  const rec = app.levels.user(guildId, member.id);
  const prog = app.levels.math.progress(rec.xp);
  const tier = app.levels.math.statusTier(prog.level);
  const band = app.levels.math.barBand(prog.pct);
  const color = tier.color;
  const L = layout(width);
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
    // The footer is numbers only. A Latin digit run inside an Arabic sentence
    // gets reordered by bidi, so the words live in the rows and the line keeps
    // the counts and the percent.
    const caption = `${nf(prog.current)} / ${nf(prog.next)} XP · ${prog.pct}%`;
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

// Final rank message: Components V2 container — stat sections with disabled
// pill buttons on the right, mentioning only the member. (The banner image
// on top was removed at the owner's request: it rendered as an empty black
// box because its background asset is not in the repo.) Safe fallback =
// classic embed with the bar image.

async function buildRankMessage(app, member) {
  const mention = { content: `<@${member.id}>`, allowedMentions: { users: [member.id] } };
  try {
    const rec = app.levels.user(member.guild.id, member.id);
    const prog = app.levels.math.progress(rec.xp);
    const tier = app.levels.math.statusTier(prog.level);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const username = member.user?.username || member.displayName || member.id;
    // The footer is numbers only. A Latin digit run inside an Arabic sentence
    // gets reordered by bidi, so the words live in the rows and the line keeps
    // the counts and the percent.
    const caption = `${nf(prog.current)} / ${nf(prog.next)} XP · ${prog.pct}%`;
    // The same card as the level-up card: the member's banner with their
    // avatar as a circle over it, then one row per fact with the Arabic label
    // on the left and the value in a pill, the thin progress line, and the XP
    // caption as a quiet line. The tier is a real role mention.
    const { card, statRow, mentionRow, divider, roleMention } = require('../ui/cardMessage');
    const { label } = require('../ui/fieldEmoji');
    const { personBanner } = require('../ui/personBanner');
    const guild = member.guild;
    const { arabicDuration } = require('../utils/arabicDuration');
    const messages = Number(rec.messages) || 0;
    const voiceMs = Number(rec.voiceMs) || 0;
    const voiceMinutes = Math.floor(voiceMs / 60000);
    const coins = Number(app.coins?.balance?.(member.guild.id, member.id)) || 0;
    const cells = 14;
    const filled = Math.max(0, Math.min(cells, Math.round((Number(prog.pct) / 100) * cells)));
    const bar = '█'.repeat(filled) + '░'.repeat(cells - filled);
    const accent = hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0);
    let bannerFile = null;
    const hasOwnBanner = typeof member.bannerURL === 'function' && Boolean(member.bannerURL());
    if (!hasOwnBanner) {
      try {
        const name = app.config?.assets?.levelUpBanner || 'levelup.gif';
        bannerFile = app.assets?.readImage?.(name)?.buffer || null;
      } catch (_) {
        bannerFile = null;
      }
    }
    const art = await personBanner(member, { accent, name: 'rank-banner', bannerFile });
    const files = art ? [...art.files] : [];

    const container = card({
      accent,
      avatar: art ? art.url : null,
      parts: [
        statRow('الاسم', username, { guild, field: 'member' }),
        statRow('المستوى', `${prog.level}`, { guild, field: 'level' }),
        // Level 1 is the role everyone starts with, so it is plain text here
        // too: the card never pings the base role.
        prog.level > 1 && tier.min > 1 && roleMention(guild, tier.roleId)
          ? mentionRow('الرتبة', roleMention(guild, tier.roleId), { guild, field: 'rank' })
          : statRow('الرتبة', tier.name || 'مش متظبط', { guild, field: 'rank' }),
        statRow('الخبرة', `${iso(nf(prog.current))} / ${iso(nf(prog.next))}`, { guild, field: 'level' }),
        statRow('الكوينز', nf(coins), { guild, field: 'balance' }),
        statRow('الرسايل', nf(messages), { guild, field: 'members' }),
        statRow('الفويس', voiceMinutes ? `${iso(nf(voiceMinutes))} دقيقة` : voiceMs ? arabicDuration(voiceMs) : '0 دقيقة', {
          guild,
          field: 'voice',
        }),
      ],
    });
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(
      new (require('discord.js').TextDisplayBuilder)().setContent(bar),
    );
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(
      new (require('discord.js').TextDisplayBuilder)().setContent(`-# ${caption}`),
    );
    return {
      flags: require('discord.js').MessageFlags.IsComponentsV2,
      components: [container],
      files,
      allowedMentions: { users: [member.id], roles: [], parse: [] },
    };

  } catch (err) {
    warn('rank', 'rank-card render failed, using bar fallback', err);
    const rec = app.levels.user(member.guild.id, member.id);
    // Text fallback: no bar image, no attachment. The same numbers, in fields.
    const prog = app.levels.math.progress(rec.xp);
    const tier = app.levels.math.statusTier(prog.level);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const embed = new EmbedBuilder()
      .setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0))
      .setTitle('رانك')
      .addFields(
        { name: 'العضو', value: `<@${member.id}>`, inline: false },
        { name: 'المستوى', value: String(prog.level), inline: true },
        { name: 'الرتبة', value: tier.name || 'مش متظبط', inline: true },
        { name: 'الخبرة', value: `${nf(prog.current)} / ${nf(prog.next)} · ${prog.pct}%`, inline: false },
      );
    return { ...mention, embeds: [embed], fallback: true };
  }
}

module.exports = { renderRankCard, buildRankMessage, barPalette };
