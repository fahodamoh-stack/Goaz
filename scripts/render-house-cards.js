'use strict';

// Renders mock previews of the house card + pill row so the owner can judge the
// look on a phone-width and a desktop-width canvas. This draws from the real
// payloads (src/ui), not from Discord: it is a preview of the card, not a
// screenshot of the client.
const fs = require('fs');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const ui = require('../src/ui');

const OUT = '/downloads';
const BG = '#1e1f22';
const CARD = '#2b2d31';
const BORDER = '#1f2023';
const TEXT = '#dbdee1';
const MUTED = '#b5bac1';
const ACCENT = '#4e5058';
const ACTIVE = '#5865f2';

const FONT = 'Noto Sans';
try {
  GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', FONT);
  GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', `${FONT} Bold`);
} catch (_) {
  /* fall back to the default family */
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPill(ctx, x, y, label, active, icon = '•') {
  ctx.font = `16px "${FONT}"`;
  const w = ctx.measureText(label).width + 52;
  const h = 38;
  ctx.fillStyle = active ? 'rgba(88,101,242,0.18)' : '#2b2d31';
  roundRect(ctx, x, y, w, h, 19);
  ctx.fill();
  ctx.strokeStyle = active ? ACTIVE : '#3f4147';
  ctx.lineWidth = active ? 2 : 1;
  ctx.stroke();
  // the icon: a coloured disc standing in for the bot's own emoji (this box has
  // no colour-emoji font; in Discord the pill carries the real application emoji)
  ctx.beginPath();
  ctx.arc(x + 19, y + h / 2, 7, 0, Math.PI * 2);
  ctx.fillStyle = typeof icon === 'string' && icon.startsWith('#') ? icon : active ? ACTIVE : '#8b8f96';
  ctx.fill();
  ctx.font = `16px "${FONT}"`;
  ctx.fillStyle = active ? '#c9cdfb' : TEXT;
  ctx.fillText(label, x + 38, y + h / 2 + 6);
  return w;
}

function drawCard(ctx, { width, card, pills = [], activePill = 0, pillsOnTop = false, y = 24 }) {
  const pad = 20;
  const inner = width - pad * 2;
  let cy = y + pad;

  ctx.font = `20px "${FONT} Bold"`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(card.title || '', pad + 16, cy + 8);
  cy += 34;

  if (card.description) {
    ctx.font = `15px "${FONT}"`;
    ctx.fillStyle = TEXT;
    ctx.fillText(card.description, pad + 16, cy);
    cy += 26;
  }

  if (pillsOnTop && pills.length) {
    let px0 = pad + 16;
    for (let i = 0; i < pills.length; i++) {
      ctx.font = `16px "${FONT}"`;
      const w = ctx.measureText(pills[i].label || pills[i]).width + 52;
      if (px0 + w > width - pad - 12) {
        px0 = pad + 16;
        cy += 48;
      }
      drawPill(ctx, px0, cy, pills[i].label || pills[i], i === activePill, pills[i].icon || '•');
      px0 += w + 10;
    }
    cy += 38 + 16;
  }
  const body = card.fields && card.fields[0] ? card.fields[0].value : '';
  const lines = body ? body.split('\n') : [];
  if (lines.length) {
    const bodyH = lines.length * 22 + 20;
    // quoted block: left accent bar
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    roundRect(ctx, pad + 8, cy - 6, inner - 16, bodyH, 6);
    ctx.fill();
    ctx.fillStyle = ACCENT;
    roundRect(ctx, pad + 8, cy - 6, 4, bodyH, 2);
    ctx.fill();
    let ly = cy + 12;
    for (const line of lines) {
      const text = line.replace(/^>\s?/, '');
      const bold = /^\*\*(.+)\*\*$/.test(text);
      ctx.font = bold ? `15px "${FONT} Bold"` : `15px "${FONT}"`;
      ctx.fillStyle = bold ? '#ffffff' : MUTED;
      ctx.fillText(text.replace(/\*\*/g, ''), pad + 24, ly);
      ly += 22;
    }
    cy += bodyH + 16;
  }

  let px = pad + 16;
  let py = cy;
  for (let i = 0; pillsOnTop ? false : i < pills.length; i++) {
    ctx.font = `16px "${FONT}"`;
    const w = ctx.measureText(pills[i].label || pills[i]).width + 52;
    if (px + w > width - pad - 12) {
      px = pad + 16;
      py += 48;
    }
    drawPill(ctx, px, py, pills[i].label || pills[i], i === activePill, pills[i].icon || '•');
    px += w + 10;
  }
  if (pills.length) cy = py + 38 + 20;

  const height = cy + pad - y;
  ctx.fillStyle = CARD;
  roundRect(ctx, pad, y, inner, height, 8);
  ctx.fill();
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 1;
  ctx.stroke();

  // redraw content on top of the card background
  const ctx2 = ctx;
  let ty = y + pad;
  ctx2.font = `20px "${FONT} Bold"`;
  ctx2.fillStyle = '#ffffff';
  ctx2.fillText(card.title || '', pad + 16, ty + 8);
  ty += 34;
  if (card.description) {
    ctx2.font = `15px "${FONT}"`;
    ctx2.fillStyle = TEXT;
    ctx2.fillText(card.description, pad + 16, ty);
    ty += 26;
  }
  if (pillsOnTop && pills.length) {
    let px1 = pad + 16;
    for (let i = 0; i < pills.length; i++) {
      ctx2.font = `16px "${FONT}"`;
      const w = ctx2.measureText(pills[i].label || pills[i]).width + 52;
      if (px1 + w > width - pad - 12) {
        px1 = pad + 16;
        ty += 48;
      }
      drawPill(ctx2, px1, ty, pills[i].label || pills[i], i === activePill, pills[i].icon || '•');
      px1 += w + 10;
    }
    ty += 38 + 16;
  }
  if (lines.length) {
    const bodyH = lines.length * 22 + 20;
    ctx2.fillStyle = 'rgba(0,0,0,0.16)';
    roundRect(ctx2, pad + 8, ty - 6, inner - 16, bodyH, 6);
    ctx2.fill();
    ctx2.fillStyle = ACCENT;
    roundRect(ctx2, pad + 8, ty - 6, 4, bodyH, 2);
    ctx2.fill();
    let ly = ty + 12;
    for (const line of lines) {
      const text = line.replace(/^>\s?/, '');
      const bold = /^\*\*(.+)\*\*$/.test(text);
      ctx2.font = bold ? `15px "${FONT} Bold"` : `15px "${FONT}"`;
      ctx2.fillStyle = bold ? '#ffffff' : MUTED;
      ctx2.fillText(text.replace(/\*\*/g, ''), pad + 24, ly);
      ly += 22;
    }
    ty += bodyH + 16;
  }
  let bx = pad + 16;
  let by = ty;
  for (let i = 0; pillsOnTop ? false : i < pills.length; i++) {
    ctx2.font = `16px "${FONT}"`;
    const w = ctx2.measureText(pills[i]).width + 46;
    if (bx + w > width - pad - 12) {
      bx = pad + 16;
      by += 48;
    }
    drawPill(ctx2, bx, by, pills[i].label || pills[i], i === activePill, pills[i].icon || '•');
    bx += w + 10;
  }
  return y + height + 18;
}

const cards = {
  help: {
    card: ui.card
      .single('info', {
        title: 'Commands',
        intro: 'Prefix `.` · `.help <command>` for details',
        sections: [
          { heading: 'General', text: '`.help`, `.a`, `.say`, `.embed`, `.boost`, `.top`, `.i`' },
          { heading: 'Moderation', text: '`.ban`, `.kick`, `.timeout`, `.warn`, `.purge`' },
          { heading: 'Economy', text: '`.daily`, `.work`, `.shop`, `.top`, `.rewards`' },
        ],
      })
      .toJSON(),
    pills: [],
  },
  games: {
    card: ui.card
      .single('info', {
        title: 'Games',
        intro: 'Pick a game. Two-player games open a lobby; solo games start at once.',
        sections: [{ heading: 'Solo', text: 'Trivia, hangman, number guess, word scramble, math' }],
      })
      .toJSON(),
    pills: [
      { label: 'tic tac toe', icon: '#5865f2' },
      { label: 'rps', icon: '#eb459e' },
      { label: 'trivia', icon: '#fee75c' },
      { label: 'hangman', icon: '#57f287' },
      { label: 'guess', icon: '#00b0f4' },
      { label: 'scramble', icon: '#faa61a' },
      { label: 'math', icon: '#9b59b6' },
      { label: 'sequence', icon: '#1abc9c' },
    ],
    active: 0,
    pillsOnTop: true,
  },
  stats: {
    card: ui.card
      .single('info', {
        title: 'Moderation stats',
        intro: 'Last 30 days · 12 moderators · 3 without a reason',
        sections: [
          { heading: 'top moderators', text: '**kayo** 42 actions · **sara** 31 · **omar** 18' },
          { heading: 'no reason given', text: '3 of 91 actions (3%)' },
        ],
      })
      .toJSON(),
    pills: [
      { label: 'all', icon: '#5865f2' },
      { label: 'warns', icon: '#fee75c' },
      { label: 'bans', icon: '#ed4245' },
      { label: 'kicks', icon: '#eb459e' },
      { label: 'timeouts', icon: '#faa61a' },
      { label: 'unbans', icon: '#57f287' },
      { label: 'timeouts removed', icon: '#3ba55d' },
      { label: 'warns removed', icon: '#3ba55d' },
      { label: 'needs a reason 0', icon: '#8b8f96' },
    ],
    active: 0,
    pillsOnTop: true,
  },
};

const widths = { phone: 390, desktop: 900 };
for (const [name, spec] of Object.entries(cards)) {
  for (const [device, width] of Object.entries(widths)) {
    const canvas = createCanvas(width, 620);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, width, 620);
    ctx.font = `13px "${FONT}"`;
    ctx.fillStyle = '#949ba4';
    ctx.fillText(`${device} · ${width}px · mock preview of the card payload`, 24, 18);
    drawCard(ctx, {
      width,
      card: spec.card,
      pills: spec.pills || [],
      activePill: spec.active || 0,
      pillsOnTop: Boolean(spec.pillsOnTop),
      y: 34,
    });
    const file = `${OUT}/house-card-${name}-${device}.png`;
    fs.writeFileSync(file, canvas.encodeSync('png'));
    console.log('wrote', file);
  }
}
