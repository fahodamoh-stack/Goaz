'use strict';

// Renders the Components V2 cards the bot posts, for review.
//
//   node scripts/render-ui-cards.js [--out /tmp/economy] [--emojis DIR] [--avatar FILE]
//
// Nothing here re-draws a card: the payloads come from the real builders with
// the real config and the real emoji resolution, then this script paints the
// components the way Discord lays them out. The numbers are Discord's own,
// measured off the client rather than guessed:
//
//   * a container's column is 566 px wide (desktop, dark theme),
//   * a media gallery holding one image shows it at its own shape, capped at
//     600x350, so the member's avatar fills a 350 px square,
//   * a section thumbnail (what these cards used to use) is 85x85,
//   * an embed is 432 px wide.
//
// A custom emoji is drawn from its real art when --emojis points at a folder of
// <id>.png files (the CDN serves them at cdn.discordapp.com/emojis/<id>.png);
// without it the emoji is a neutral box exactly where it sits.

const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

const ROOT = path.resolve(__dirname, '..');
const config = require('../config.json');
const { Assets } = require('../src/utils/assets');
const { setEmojiSource } = require('../src/ui/fieldEmoji');
const economy = require('../src/ui/economyCards');
const { buildCard: buildLogCard } = require('../src/logs/card');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i > -1 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = argOf('out', '/tmp/economy');
const EMOJI_DIR = argOf('emojis', '');
const AVATAR_FILE = argOf('avatar', '');
fs.mkdirSync(OUT, { recursive: true });

// The fonts the bot itself ships, so the render matches the card's own text.
const assets = new Assets(require('../src/utils/config').loadConfig(ROOT), ROOT);
assets.registerFonts();
const FONTS = GlobalFonts.families.map((f) => f.family);

// His application emoji set, resolved by id: the config carries the ids, the
// stub client is the set the bot fetches at startup.
const emojiCache = new Map();
for (const [name, id] of Object.entries(config.emojis || {})) {
  emojiCache.set(String(id), { id: String(id), name, animated: false, toString: () => `<:${name}:${id}>` });
}
// The application emoji set is a collection, not a plain map: it can be searched
// by name, which is how the Nocturne set is resolved.
emojiCache.find = (fn) => [...emojiCache.values()].find(fn);
const client = { application: { emojis: { cache: emojiCache, fetch: async () => emojiCache } } };
setEmojiSource(client, config.emojis || {});

// ---- Discord's measured widths ----
const CARD_W = 566; // a container's column
const EMBED_W = 432; // an embed's width
const PAGE_PAD = 16;
const CARD_PAD = 16;
const BAR = 4;
const AVATAR_MAX = 350; // one image in a media gallery: 600x350 cap
const THUMB = 85; // a section thumbnail, for reference in the notes

const COLORS = {
  page: '#313338',
  card: '#2b2d31',
  text: '#f2f3f5',
  dim: '#b5bac1',
  line: '#3f4147',
  pill: '#4e5058',
  pillText: '#f2f3f5',
  quote: '#4e5058',
  placeholder: '#5c5f66',
};

const ARABIC = /[\u0600-\u06FF]/;
const MENTIONS = new Map([['1093503191951347783', 'Flower boy'], ['1093503191951347784', 'Goaz']]);
const ROLE_NAMES = new Map();
const TIME_TAG = /<t:(\d{9,11})(?::([fFdDtTR]))?>/g;

// Discord turns <@id> into the member's name and <t:secs:F> into their clock;
// the picture shows both the way the reader sees them.
function readable(text) {
  return String(text)
    .replace(/<@!?(\d{15,25})>/g, (_, id) => `@${MENTIONS.get(id) || 'member'}`)
    .replace(/<@&(\d{15,25})>/g, (_, id) => `\u2066@${ROLE_NAMES.get(id) || 'role'}\u2069`)
    .replace(/<#(\d{15,25})>/g, () => '#room')
    .replace(TIME_TAG, (_, secs, style) => {
      const date = new Date(Number(secs) * 1000);
      const opts =
        style === 'R'
          ? { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Cairo' }
          : { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' };
      return new Intl.DateTimeFormat('en-GB', opts).format(date);
    });
}
const CUSTOM_EMOJI = /<a?:[A-Za-z0-9_]+:(\d+)>/g;

// Arabic in the bot's own rounded face; Latin in a plain sans, because the
// bot's handwriting face is for its art, not for names in a card.
function family(text) {
  return ARABIC.test(text) ? 'ZainRounded' : 'DejaVu Sans';
}

const emojiImages = new Map();
async function loadEmojiArt() {
  if (!EMOJI_DIR || !fs.existsSync(EMOJI_DIR)) return 0;
  let loaded = 0;
  let seq = 0;
  for (const name of fs.readdirSync(EMOJI_DIR)) {
    const numeric = /^(\d{15,25})\.png$/.exec(name);
    // A file named after the emoji (goaz_tier.png) is a set that has not been
    // uploaded yet: it gets a stand-in id so the render can show the real art.
    const byName = /^([A-Za-z0-9_]+)\.png$/.exec(name);
    const id = numeric ? numeric[1] : byName ? `9${String((seq += 1)).padStart(16, '0')}` : null;
    if (!id) continue;
    try {
      emojiImages.set(id, await loadImage(path.join(EMOJI_DIR, name)));
      if (!numeric) {
        const label = byName[1];
        emojiCache.set(id, { id, name: label, animated: false, toString: () => `<:${label}:${id}>` });
      }
      loaded += 1;
    } catch (_) {
      /* the emoji falls back to its box */
    }
  }
  return loaded;
}

function emojiImage(id) {
  return emojiImages.get(String(id)) || null;
}

// A line split into text runs and emoji, so each emoji is drawn where it sits.
function segments(text) {
  const out = [];
  let last = 0;
  for (const match of String(text).matchAll(CUSTOM_EMOJI)) {
    if (match.index > last) out.push({ text: String(text).slice(last, match.index) });
    out.push({ emoji: match[1] });
    last = match.index + match[0].length;
  }
  if (last < String(text).length) out.push({ text: String(text).slice(last) });
  return out.length ? out : [{ text: String(text) }];
}

// No emoji font is installed here, so a native emoji would draw as a missing
// glyph. It is dropped instead: a custom emoji is drawn from its real art, and
// a native one simply does not appear in the render.
const NATIVE_EMOJI = /\p{Extended_Pictographic}\uFE0F?/gu;

function stripBold(text) {
  return String(text).replace(/\*\*/g, '').replace(NATIVE_EMOJI, '');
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

// One run of text, drawn with the direction its own script needs: an Arabic
// run is shaped right-to-left, a Latin one left-to-right. The anchor is always
// the run's left edge.
function drawRun(ctx, text, x, y, { size = 14, color = COLORS.text, weight = 400, align = 'left' } = {}) {
  const clean = stripBold(text);
  if (!clean) return 0;
  const rtl = ARABIC.test(clean);
  ctx.font = `${weight} ${size}px "${family(clean)}"`;
  ctx.fillStyle = color;
  ctx.direction = rtl ? 'rtl' : 'ltr';
  ctx.textAlign = 'left';
  const width = ctx.measureText(clean).width;
  const startX = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
  ctx.fillText(clean, startX, y);
  return width;
}

// A line that may mix Arabic and Latin. The base direction is the first strong
// character's; runs are laid out in logical order from that side, and each run
// is drawn with its own direction, so a mention or a date inside an Arabic line
// keeps its own order instead of being flipped.
const LATIN = /[A-Za-z0-9@#/:%._-]/;

function runsOf(text) {
  const runs = [];
  for (const part of segments(text)) {
    if (part.emoji) {
      runs.push({ emoji: part.emoji });
      continue;
    }
    let current = null;
    let pending = '';
    for (const ch of String(part.text)) {
      if (ch === '\u200E' || ch === '\u200F') {
        // A direction mark decides the base direction and draws nothing.
        runs.push({ kind: ch === '\u200E' ? 'ltr' : 'rtl', text: '', mark: true });
        current = null;
        pending = '';
        continue;
      }
      const kind = ARABIC.test(ch) ? 'rtl' : LATIN.test(ch) ? 'ltr' : 'neutral';
      if (kind === 'neutral') {
        // Held until the next strong character decides which side it belongs
        // to, so a separator never lands on the wrong side of an Arabic run.
        pending += ch;
        continue;
      }
      if (current && current.kind === kind) {
        current.text += pending + ch;
      } else {
        current = { kind, text: pending + ch };
        runs.push(current);
      }
      pending = '';
    }
    if (pending) {
      if (current) current.text += pending;
      else runs.push({ kind: 'neutral', text: pending });
    }
  }
  return runs;
}

function drawLine(ctx, text, x, y, { size = 14, color = COLORS.text, weight = 400, align = 'left' } = {}) {
  const clean = stripBold(readable(text));
  const runs = runsOf(clean);
  // Discord draws a custom emoji at about 1.35x the text size.
  const emojiSize = Math.round(size * 1.35);
  // Each run is measured in the face it will be drawn in, so the cursor never
  // drifts and a run can never land on top of the one before it.
  const widths = runs.map((run) => {
    if (run.emoji) return emojiSize + 4;
    if (!run.text) return 0;
    ctx.font = `${weight} ${size}px "${family(run.text)}"`;
    return ctx.measureText(run.text).width;
  });
  const total = widths.reduce((a, b) => a + b, 0);
  // Runs are laid out in logical order, left to right: a label starts at the
  // left edge with its emoji, then the value follows it. An RTL run keeps its
  // own glyph order inside its own box, which is what the client shows too.
  let cursor = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  runs.forEach((run, index) => {
    const width = widths[index];
    if (run.emoji) {
      const image = emojiImage(run.emoji);
      const top = y - emojiSize + 3;
      if (image) ctx.drawImage(image, cursor + 2, top, emojiSize, emojiSize);
      else {
        roundRect(ctx, cursor + 2, top, emojiSize - 2, emojiSize - 2, 4);
        ctx.fillStyle = COLORS.placeholder;
        ctx.fill();
      }
    } else if (run.text) {
      drawRun(ctx, run.text, cursor, y, { size, color, weight });
    }
    cursor += width;
  });
  return total;
}

function measureLine(ctx, text, size = 14, weight = 400) {
  const parts = segments(stripBold(readable(text)));
  const emojiSize = Math.round(size * 1.35);
  ctx.font = `${weight} ${size}px "${family(String(text))}"`;
  return parts.reduce((sum, part) => sum + (part.emoji ? emojiSize + 4 : ctx.measureText(part.text || '').width), 0);
}

// The images a payload attaches (attachment://name), so the picture the card
// sends is the picture the render shows.
const attachments = new Map();
function attachmentImage(url) {
  const match = /^attachment:\/\/(.+)$/.exec(String(url || ''));
  return match ? attachments.get(match[1]) || null : null;
}

// The member's picture. Without --avatar it is a stand-in: the same square at
// the same size Discord would give the real one.
let avatarImage = null;
async function loadAvatar() {
  if (!AVATAR_FILE) return;
  try {
    avatarImage = await loadImage(AVATAR_FILE);
  } catch (_) {
    avatarImage = null;
  }
}

function drawAvatar(ctx, x, y, size) {
  if (avatarImage) {
    ctx.drawImage(avatarImage, x, y, size, size);
    return;
  }
  const gradient = ctx.createLinearGradient(x, y, x + size, y + size);
  gradient.addColorStop(0, '#5865f2');
  gradient.addColorStop(1, '#8b7bff');
  roundRect(ctx, x, y, size, size, 8);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(size / 3)}px "Awkward"`;
  ctx.textAlign = 'center';
  ctx.direction = 'ltr';
  ctx.fillText('F', x + size / 2, y + size / 2 + size / 10);
  ctx.textAlign = 'left';
}

// ---- read a payload into the blocks Discord lays out ----
function blocksOf(payload) {
  const container = (payload.components || [])[0].toJSON ? payload.components[0].toJSON() : payload.components[0];
  const blocks = [];
  for (const node of container.components || []) {
    if (node.type === 10) {
      for (const raw of String(node.content || '').split('\n')) {
        if (!raw.trim()) continue;
        if (raw.startsWith('## ')) blocks.push({ kind: 'title', text: raw.slice(3) });
        else if (raw.startsWith('-# ')) blocks.push({ kind: 'small', text: raw.slice(3) });
        else blocks.push({ kind: 'body', text: raw });
      }
    } else if (node.type === 12) {
      blocks.push({ kind: 'media', count: (node.items || []).length, url: node.items?.[0]?.media?.url || null });
    } else if (node.type === 14) {
      blocks.push({ kind: 'rule' });
    } else if (node.type === 9) {
      const text = (node.components || []).map((c) => String(c.content || '')).join('\n');
      blocks.push({ kind: 'row', label: text, pill: node.accessory?.label || '' });
    } else if (node.type === 1) {
      const labels = (node.components || []).map((c) => c.label || c.placeholder || '').filter(Boolean);
      if (labels.length) blocks.push({ kind: 'actions', labels });
    }
  }
  return { blocks, accent: container.accent_color || 0x8b7bff };
}

// A section holding a 32px button accessory is 40px tall in the client.
const ROW_H = 40;
const PILL_H = 30;

function layout(ctx, blocks) {
  const heights = [];
  let y = CARD_PAD;
  for (const block of blocks) {
    if (block.kind === 'media') {
      const image = attachmentImage(block.url);
      const contentW = CARD_W - BAR - CARD_PAD * 2;
      const h = image ? Math.round((contentW * image.height) / image.width) : AVATAR_MAX;
      block.drawn = { w: contentW, h };
      heights.push({ y, h });
      y += h + 12;
    } else if (block.kind === 'title') {
      heights.push({ y, h: 30 });
      y += 30;
    } else if (block.kind === 'small') {
      heights.push({ y, h: 20 });
      y += 20;
    } else if (block.kind === 'body') {
      heights.push({ y, h: 22 });
      y += 22;
    } else if (block.kind === 'rule') {
      y += 6;
      heights.push({ y, h: 1 });
      y += 7;
    } else if (block.kind === 'row') {
      heights.push({ y, h: ROW_H });
      y += ROW_H;
    } else if (block.kind === 'actions') {
      heights.push({ y, h: 44 });
      y += 44;
    }
  }
  return y + CARD_PAD - 4;
}

async function render(payload, file) {
  for (const attachment of payload.files || []) {
    if (attachment?.name && attachment?.attachment && !attachments.has(attachment.name)) {
      try {
        attachments.set(attachment.name, await loadImage(attachment.attachment));
      } catch (_) {
        /* the picture falls back to the placeholder */
      }
    }
  }
  const { blocks, accent } = blocksOf(payload);
  const probe = createCanvas(CARD_W, 10).getContext('2d');
  const cardHeight = layout(probe, blocks);
  const canvas = createCanvas(CARD_W + PAGE_PAD * 2, cardHeight + PAGE_PAD * 2);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = COLORS.page;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const cardX = PAGE_PAD;
  const cardY = PAGE_PAD;
  roundRect(ctx, cardX, cardY, CARD_W, cardHeight, 8);
  ctx.fillStyle = COLORS.card;
  ctx.fill();

  const hex = `#${Number(accent).toString(16).padStart(6, '0')}`;
  roundRect(ctx, cardX, cardY, BAR, cardHeight, 3);
  ctx.fillStyle = hex;
  ctx.fill();

  const left = cardX + BAR + CARD_PAD;
  const right = cardX + CARD_W - CARD_PAD;
  let y = cardY + CARD_PAD;

  for (const block of blocks) {
    if (block.kind === 'media') {
      // One image in a gallery: its own shape, as wide as the column.
      const image = attachmentImage(block.url);
      const { w, h } = block.drawn || { w: right - left, h: AVATAR_MAX };
      if (image) ctx.drawImage(image, left, y, w, h);
      else drawAvatar(ctx, left + (right - left - AVATAR_MAX) / 2, y, AVATAR_MAX);
      y += h + 12;
    } else if (block.kind === 'title') {
      drawLine(ctx, block.text, left, y + 22, { size: 20, weight: 400 });
      y += 30;
    } else if (block.kind === 'small') {
      drawLine(ctx, block.text, left, y + 14, { size: 13, color: COLORS.dim, weight: 400 });
      y += 20;
    } else if (block.kind === 'body') {
      drawLine(ctx, block.text, left, y + 16, { size: 14, weight: 400 });
      y += 22;
    } else if (block.kind === 'rule') {
      y += 6;
      ctx.fillStyle = COLORS.line;
      ctx.fillRect(left, y, right - left, 1);
      y += 7;
    } else if (block.kind === 'row') {
      const baseline = y + ROW_H / 2 + 5;
      drawLine(ctx, block.label, left, baseline, { size: 15, weight: 400 });
      if (block.pill) {
        const text = stripBold(block.pill);
        ctx.font = `400 14px "${family(text)}"`;
        const pillW = Math.max(56, ctx.measureText(text).width + 32);
        roundRect(ctx, right - pillW, y + (ROW_H - PILL_H) / 2, pillW, PILL_H, PILL_H / 2);
        ctx.fillStyle = COLORS.pill;
        ctx.fill();
        ctx.direction = ARABIC.test(text) ? 'rtl' : 'ltr';
        ctx.font = `400 14px "${family(text)}"`;
        ctx.fillStyle = COLORS.pillText;
        ctx.textAlign = 'center';
        ctx.fillText(text, right - pillW / 2, y + ROW_H / 2 + 5);
        ctx.textAlign = 'left';
        ctx.direction = 'ltr';
      }
      y += ROW_H;
    } else if (block.kind === 'actions') {
      let x = right;
      for (const label of block.labels) {
        const text = stripBold(label);
        ctx.font = `400 14px "${family(text)}"`;
        const w = ctx.measureText(text).width + 34;
        roundRect(ctx, x - w, y + 6, w, 32, 6);
        ctx.fillStyle = COLORS.pill;
        ctx.fill();
        drawRun(ctx, text, x - w / 2, y + 27, { size: 14, color: COLORS.pillText, align: 'center' });
        x -= w + 8;
      }
      y += 44;
    }
  }

  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return { file, width: canvas.width, height: canvas.height, blocks: blocks.length, thumbPx: THUMB };
}

// ---- an embed, the shape the log lines still use ----
function embedBlocksOf(embed) {
  const data = embed.data || embed;
  const blocks = [];
  if (data.title) blocks.push({ kind: 'title', text: data.title });
  if (data.description) {
    for (const line of String(data.description).split('\n')) {
      if (!line.trim()) continue;
      if (line.startsWith('> ')) blocks.push({ kind: 'quote', text: line.slice(2) });
      else blocks.push({ kind: 'body', text: line });
    }
  }
  for (const field of data.fields || []) {
    if (field.name && field.name !== '\u200b') blocks.push({ kind: 'body', text: field.name });
    for (const line of String(field.value || '').split('\n')) {
      if (!line.trim()) continue;
      if (line.startsWith('> ')) blocks.push({ kind: 'quote', text: line.slice(2) });
      else blocks.push({ kind: 'body', text: line });
    }
  }
  if (data.image?.url) blocks.push({ kind: 'image' });
  return { blocks, accent: data.color ?? 0x2b2d31 };
}

function renderEmbed(embed, file) {
  const { blocks, accent } = embedBlocksOf(embed);
  const probe = createCanvas(EMBED_W, 10).getContext('2d');
  let y = 12;
  const measured = [];
  for (const block of blocks) {
    if (block.kind === 'title') {
      measured.push({ ...block, y, h: 26 });
      y += 26;
    } else if (block.kind === 'quote') {
      measured.push({ ...block, y, h: 24 });
      y += 24;
    } else if (block.kind === 'body') {
      measured.push({ ...block, y, h: 22 });
      y += 22;
    } else if (block.kind === 'image') {
      measured.push({ ...block, y, h: EMBED_W - 32 });
      y += EMBED_W - 32;
    }
  }
  const height = y + 8;
  const canvas = createCanvas(EMBED_W + PAGE_PAD * 2, height + PAGE_PAD * 2);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = COLORS.page;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  roundRect(ctx, PAGE_PAD, PAGE_PAD, EMBED_W, height, 4);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  const hex = `#${Number(accent).toString(16).padStart(6, '0')}`;
  ctx.fillStyle = hex;
  ctx.fillRect(PAGE_PAD, PAGE_PAD, BAR, height);

  const left = PAGE_PAD + 12 + 12;
  const right = PAGE_PAD + EMBED_W - 12;
  for (const block of measured) {
    const baseline = PAGE_PAD + block.y + 18;
    if (block.kind === 'title') {
      drawLine(ctx, block.text, left, baseline, { size: 16, weight: 400 });
    } else if (block.kind === 'quote') {
      // Discord's quote block: a 4 px bar down the left of the quoted lines.
      ctx.fillStyle = COLORS.quote;
      ctx.fillRect(left - 6, PAGE_PAD + block.y - 2, 4, block.h);
      drawLine(ctx, block.text, left + 4, baseline, { size: 14, weight: 400 });
    } else if (block.kind === 'body') {
      drawLine(ctx, block.text, left, baseline, { size: 14, weight: 400 });
    } else if (block.kind === 'image') {
      drawAvatar(ctx, left, PAGE_PAD + block.y, EMBED_W - 32);
    }
  }

  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return { file, width: canvas.width, height: canvas.height };
}

async function main() {
  // The render pins the clock so the card's timestamp reads like today.
  Date.now = () => Date.parse('2027-01-01T16:45:00+02:00');
  await loadEmojiArt();
  await loadAvatar();

// ---- the cards he asked to see ----
  const guild = { id: '1539363168579747840', name: 'GLORY', emojis: { cache: new Map() }, roles: { cache: new Map() } };
  const member = {
  id: '1093503191951347783',
  user: { id: '1093503191951347783', username: 'fahd' },
  displayAvatarURL: () => 'attachment://avatar.png',
};

  const { setRenderAssets } = require('../src/ui/profileHeader');
  const realAvatar = AVATAR_FILE || path.join(ROOT, 'assets', 'hunter.png');
  // The cards draw the member's own picture; in a render a real photo stands in
  // for it so he judges a finished card, not a placeholder blob.
  setRenderAssets({ avatarFile: realAvatar, bannerFile: path.join(ROOT, 'assets', 'glory-banner.jpg') });
  const art = null;

  const wallet = await economy.walletCard({
  guild,
  user: member,
  name: 'fahd',
  profile: { balance: 30, dailyStreak: 3, workCount: 12, itemsCount: 2 },
});

  const inventory = await economy.inventoryCard({
  guild,
  user: member,
  name: 'fahd',
  entries: [
    { name: 'رول أسود', note: 'معاك' },
    { name: 'صندوق كوينز', qty: 2 },
  ],
});

  const shop = await economy.shopSectionCard({
  guild,
  user: member,
  name: 'fahd',
  title: 'Roles',
  items: [
    { name: 'رول أسود', price: 5000 },
    { name: 'رول أزرق', price: 3000 },
  ],
  balance: 30,
});

  const daily = await economy.dailyCard({
  guild,
  user: member,
  name: 'fahd',
  amount: 100,
  bonus: 20,
  streak: 3,
  balance: 150,
});

  const logApp = { client, config: { logging: { language: 'ar' } } };
  const logMember = {
    id: '1093503191951347783',
    displayName: 'Flower boy',
    user: { id: '1093503191951347783', username: 'Flower boy' },
    displayAvatarURL: () => 'attachment://avatar.png',
  };
  const moderator = {
    id: '1093503191951347784',
    displayName: 'Goaz',
    user: { id: '1093503191951347784', username: 'Goaz' },
  };

  // The acceptance case: the exact warning he pasted, now in the row layout.
  const warnCard = await buildLogCard(
    logApp,
    { id: 'warn', label: 'Member warned', labelAr: 'عضو اتاخد تحذير', emoji: 'timeout', color: 'warning' },
    {
      guild,
      member: logMember,
      reason: 'نبهتك مره متقعدش تبعت نفس الحاجه',
      count: 2,
      moderator,
      banner: art,
    },
  );

  const timeoutCard = await buildLogCard(
    logApp,
    { id: 'timeout', label: 'Member timed out', labelAr: 'عضو اتاخد تايم أوت', emoji: 'timeout', color: 'warning' },
    {
      guild,
      member: logMember,
      reason: 'عدم سمعان كلام :time:',
      changes: [{ name: 'المدة', value: '10 ساعات' }],
      moderator,
      banner: art,
    },
  );

  // The level and rank cards, built by the bot's own code on its test world.
  const { createWorld } = require('../tests/helpers/mocks');
  const { buildRankMessage } = require('../src/systems/rankCard');
  const world = createWorld();
  await world.loadEmojis();
  const rec = world.app.levels.user(world.guild.id, world.user.id);
  // A card mid-progress: level 6, 38% of the way to 7, so the track and the
  // percent are both visible in the render.
  const xpAt6 = world.app.levels.math.xpForLevel(6);
  const xpAt7 = world.app.levels.math.xpForLevel(7);
  rec.xp = Math.round(xpAt6 + (xpAt7 - xpAt6) * 0.38);
  rec.messages = 1420;
  rec.voiceMs = 3 * 60 * 60 * 1000;
  const levelCard = await world.app.levelUp.buildCard({
    guild: world.guild,
    member: world.user,
    level: 6,
    result: { rewards: { levelRole: world.config.levelSystem.levelRoles['6'] }, coins: 100 },
  });
  // The same card for a member who has just joined: level 1 is the role
  // everyone starts with, so no role is mentioned anywhere on it.
  const level1Card = await world.app.levelUp.buildCard({
    guild: world.guild,
    member: world.user,
    level: 1,
    result: { rewards: { levelRole: world.config.levelSystem.levelRoles['1'] }, coins: 100 },
  });
  const rankCard = await buildRankMessage(world.app, world.user);
  for (const role of world.guild.roles.cache.values()) ROLE_NAMES.set(String(role.id), role.name);

  // The ticket card and the ticket panel, built by the bot's own code. Staff
  // applications are on, so the panel shows all four types he can open.
  world.app.store.setPath('settings.staffApplicationsOpen', true);
  let ticketCard = null;
  let ticketPanel = null;
  try {
    ticketCard = await world.app.tickets.ticketMessage(
      { number: 371, userId: world.user.id, type: 'support', createdAt: Date.now(), channelId: 'c1', guildId: world.guild.id },
      { mentionLine: `<@&${world.config.roles.admin}>` },
    );
    ticketPanel = await world.app.tickets.panelPayload({ guild: world.guild });
  } catch (err) {
    console.error('ticket render skipped:', err.message);
  }

  const results = [
  await render(wallet, path.join(OUT, 'economy-wallet.png')),
  await render(inventory, path.join(OUT, 'economy-inventory.png')),
  await render(shop, path.join(OUT, 'economy-shop.png')),
  await render(daily, path.join(OUT, 'economy-daily.png')),
  await render(warnCard, path.join(OUT, 'moderation-warn.png')),
  await render(timeoutCard, path.join(OUT, 'moderation-timeout.png')),
  await render(levelCard, path.join(OUT, 'level-up.png')),
  await render(level1Card, path.join(OUT, 'level-up-level1.png')),
  await render(rankCard, path.join(OUT, 'rank.png')),
  ...(ticketCard ? [await render(ticketCard, path.join(OUT, 'ticket-card.png'))] : []),
  ...(ticketPanel ? [await render(ticketPanel, path.join(OUT, 'ticket-panel.png'))] : []),
  ];
  console.log(
    JSON.stringify(
      { fonts: FONTS, emojiArt: emojiImages.size, avatar: AVATAR_FILE || null, results },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
