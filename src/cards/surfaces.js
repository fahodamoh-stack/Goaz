'use strict';

// The other three level/coin surfaces: level-up, leaderboard, wallet.
//
// They share the rank card's engine and tokens, so a direction chosen in
// config.json is the same language everywhere: same radius, same type scale,
// same accent rules, same alignment. The reading order is fixed per surface
// and does not move between phone and desktop.

const { Card } = require('./primitives');
const { themeFor, alpha, lighten: _lighten } = require('./theme');
const { loadIcons } = require('./icons');
const { coinText, percentText, labelsFor, localeOf, tierName: _tierName } = require('./format');
const { avatarFor } = require('./rankCard');

function chrome(card, accent, strength = 0.16) {
  const { t } = card;
  card.paintBase();
  card.glow(card.rtl ? card.w - 60 : 60, 0, 200, accent, strength);
  card.hairlineBorder();
  if (t.design === 'aurora') card.grain(0.6);
}

// ------------------------------------------------------------- level up ---

async function renderLevelUpCard(app, { guild, member, level, prev, result }) {
  const design = app.config.rankCard?.design || 'ascend';
  const theme = themeFor(design, app.config);
  const locale = localeOf(app.config);
  const labels = labelsFor(locale);
  const math = app.levels.math;
  const tier = math.statusTier(level);
  const rec = app.levels.user(guild.id, member.id);
  const prog = math.progress(Number(rec.messages) || 0);
  const scale = Number(app.config.rankCard?.scale || 3);
  const width = 360;
  const height = 176;
  const rtl = locale === 'ar';
  const accent = tier.color;

  const [avatar, icons] = await Promise.all([avatarFor(app, member, 160), loadIcons(app, ['coins', 'xp', 'level'])]);
  const card = new Card({ width, height, scale, rtl, theme, accent });
  const pad = 18;
  chrome(card, accent, 0.22);

  card.avatar({
    image: avatar,
    initials: Array.from(String(member.displayName || 'M'))[0],
    sx: pad,
    y: pad,
    size: 44,
    shape: 'circle',
    ring: accent,
    ringWidth: 1.5,
    label: member.displayName,
  });

  const nameX = pad + 44 + 12;
  card.text(member.displayName || 'Member', nameX, pad + 18, {
    size: 14,
    weight: 'semibold',
    fit: width - nameX - pad - 54,
  });
  card.label(labels.levelUp, nameX, pad + 34, { color: accent });

  // The new level, big, on the end edge.
  card.label(labels.level, width - pad, pad + 8, { align: 'end' });
  card.text(String(level), width - pad, pad + 46, {
    size: 34,
    weight: 'bold',
    color: accent,
    align: 'end',
    dir: 'ltr',
  });

  card.divider(pad, 84, width - pad * 2);

  // Rewards as chips on one row.
  let cx = pad;
  const chipY = 96;
  if (result?.coins > 0) {
    card.pill({
        sx: cx,
        y: chipY,
        text: `+${result.coins.toLocaleString('en-US')}`,
        icon: icons.coins,
        size: 9.5,
        weight: 'semibold',
        color: '#0b0d13',
        fill: alpha(accent, 0.92),
        height: 20,
      }) + 6;
  }
  if (result?.rewards?.levelRole) {
    const role = guild.roles?.cache?.get(result.rewards.levelRole);
    card.pill({
        sx: cx,
        y: chipY,
        text: role ? role.name : labels.rewards,
        size: 9.5,
        weight: 'medium',
        color: card.t.inkSoft,
        fill: card.t.panel,
        height: 20,
      });
  }

  const captionY = 140;
  card.text(`${prog.current.toLocaleString('en-US')} / ${prog.next.toLocaleString('en-US')}`, pad, captionY, {
    size: 10.5,
    weight: 'medium',
    color: card.t.inkSoft,
    dir: 'ltr',
  });
  card.text(prog.isMax ? labels.max : percentText(prog.pct), width - pad, captionY, {
    size: 10.5,
    weight: 'semibold',
    color: accent,
    align: 'end',
    dir: prog.isMax ? 'auto' : 'ltr',
  });
  card.bar({
    sx: pad,
    y: captionY + 8,
    width: width - pad * 2,
    height: 5,
    pct: prog.pct,
    color: accent,
    knob: true,
  });

  return { buffer: card.toBuffer(), width, height, design, model: { level, prev, tier } };
}

// ----------------------------------------------------------- leaderboard ---

// One page of rows, sized for a phone: 10 rows, a fixed value column, numbers
// aligned on the end edge so digits line up down the list.
async function renderLeaderboardCard(app, { guild: _guild, entries, page = 1, pages = 1, kind = 'xp' }) {
  const design = app.config.rankCard?.design || 'ascend';
  const theme = themeFor(design, app.config);
  const locale = localeOf(app.config);
  const labels = labelsFor(locale);
  const rtl = locale === 'ar';
  const scale = Number(app.config.rankCard?.scale || 3);
  const width = 360;
  const rowH = 33;
  const headerH = 62;
  const height = headerH + Math.max(entries.length, 1) * rowH + 34;
  const accent = app.config.levelSystem?.statusTiers?.[0]?.color || '#ffc817';

  const card = new Card({ width, height, scale, rtl, theme, accent });
  const pad = 16;
  chrome(card, accent, 0.14);

  card.text(labels.leaderboard, pad, 30, { size: 14, weight: 'semibold', color: card.t.ink });
  const subtitle = `${kind === 'coins' ? labels.byCoins : labels.byXp} · ${labels.page} ${page}/${pages}`;
  card.text(subtitle, pad, 47, { size: 9.5, weight: 'medium', color: card.t.inkMuted });
  card.divider(pad, headerH - 10, width - pad * 2);

  if (!entries.length) {
    card.text(labels.noData, pad, headerH + 20, { size: 11, weight: 'medium', color: card.t.inkMuted });
    return { buffer: card.toBuffer(), width, height, page, pages };
  }

  const avatars = await Promise.all(entries.map((entry) => avatarFor(app, entry.member || { id: entry.userId, user: entry.user }, 96)));
  const icons = await loadIcons(app, ['coins', 'xp']);

  entries.forEach((entry, index) => {
    const y = headerH + index * rowH;
    const position = (page - 1) * 10 + index + 1;
    if (index === 0) {
      card.roundRect(card.box(pad - 6, y - 4, width - (pad - 6) * 2, rowH - 4), 10, 'rgba(255,255,255,0.04)');
    }
    card.text(`#${position}`, pad, y + 15, {
      size: 10,
      weight: 'semibold',
      color: position <= 3 ? accent : card.t.inkMuted,
      dir: 'ltr',
    });
    card.avatar({
      image: avatars[index],
      initials: Array.from(String(entry.name || '?'))[0],
      sx: pad + 30,
      y: y + 1,
      size: 22,
      shape: 'circle',
      label: entry.name,
    });
    card.text(entry.name || entry.userId, pad + 60, y + 16, {
      size: 11,
      weight: 'medium',
      color: card.t.ink,
      fit: width - pad * 2 - 60 - 86,
    });
    const value = kind === 'coins' ? coinText(entry.value).full : entry.value.toLocaleString('en-US');
    card.text(value, width - pad, y + 16, {
      size: 11,
      weight: 'semibold',
      color: card.t.inkSoft,
      align: 'end',
      dir: 'ltr',
    });
  });

  const footerY = height - 14;
  if (icons.xp) card.icon(icons.xp, pad, footerY - 9, 10);
  card.text(kind === 'coins' ? labels.coins : labels.xp, pad + 14, footerY, {
    size: 9,
    weight: 'medium',
    color: card.t.inkFaint,
  });

  return { buffer: card.toBuffer(), width, height, page, pages };
}

// ---------------------------------------------------------------- wallet ---

async function renderWalletCard(app, { guild: _guild, member, profile, xp }) {
  const design = app.config.rankCard?.design || 'ascend';
  const theme = themeFor(design, app.config);
  const locale = localeOf(app.config);
  const labels = labelsFor(locale);
  const rtl = locale === 'ar';
  const scale = Number(app.config.rankCard?.scale || 3);
  const width = 360;
  const height = 168;
  const tier = app.levels.math.statusTier(xp?.level || 0);
  const accent = tier.color;
  const pad = 18;

  const [avatar, icons] = await Promise.all([avatarFor(app, member, 160), loadIcons(app, ['coins', 'xp', 'rank'])]);
  const card = new Card({ width, height, scale, rtl, theme, accent });
  chrome(card, accent, 0.18);

  card.avatar({
    image: avatar,
    initials: Array.from(String(member.displayName || 'M'))[0],
    sx: pad,
    y: pad,
    size: 40,
    shape: 'circle',
    ring: accent,
    ringWidth: 1.5,
    label: member.displayName,
  });
  card.text(member.displayName || 'Member', pad + 52, pad + 17, {
    size: 13,
    weight: 'semibold',
    fit: width - pad * 2 - 52,
  });
  card.label(labels.balance, pad + 52, pad + 33, { color: card.t.inkMuted });

  // Balance hero.
  let bx = pad;
  if (icons.coins) bx += card.icon(icons.coins, bx, 72, 18) + 7;
  card.text(coinText(profile.balance).full, bx, 90, {
    size: 26,
    weight: 'bold',
    color: card.t.ink,
    dir: 'ltr',
  });

  // Three tiles on one row.
  const tiles = [
    { label: labels.streak, value: String(profile.dailyStreak) },
    { label: labels.shifts, value: String(profile.workCount) },
    { label: labels.items, value: String(profile.itemsCount) },
  ];
  const tileW = (width - pad * 2 - 12) / 3;
  tiles.forEach((tile, i) => {
    const box = card.box(pad + i * (tileW + 6), 106, tileW, 46);
    card.roundRect(box, 10, card.t.panel);
    card.text(tile.value, pad + i * (tileW + 6) + 10, 126, {
      size: 14,
      weight: 'bold',
      color: card.t.ink,
      dir: 'ltr',
    });
    card.text(tile.label, pad + i * (tileW + 6) + 10, 142, {
      size: 8,
      weight: 'medium',
      color: card.t.inkMuted,
    });
  });

  return { buffer: card.toBuffer(), width, height, design };
}

module.exports = { renderLevelUpCard, renderLeaderboardCard, renderWalletCard };
