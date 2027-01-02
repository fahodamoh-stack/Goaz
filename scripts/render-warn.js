'use strict';

// Previews of what .warn puts on screen, drawn from the real payloads.
//
//   node scripts/render-warn.js --out /tmp/warn-before --stage before
//
// Nothing here invents a card: the script builds the payload with the same code
// the bot runs (resultEmbed, moderationEmbed, warningsEmbed, the log card) and
// then draws a Discord-shaped preview of it so the shape can be judged.
const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

const ROOT = path.join(__dirname, '..');
const { createWorld } = require('../tests/helpers/mocks');

const FONT = 'WarnPreview';
GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', FONT);
GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', `${FONT} Bold`);

const BG = '#313338';
const CARD = '#2b2d31';
const TEXT = '#dbdee1';
const MUTED = '#b5bac1';
const WHITE = '#f2f3f5';
const ACCENT = '#4e5058';

const emojiArt = new Map();

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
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

function wrap(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// An embed the way the client draws it: colour bar, title, description, footer.
function renderEmbed(embed, file, { width = 620 } = {}) {
  const data = embed?.data || embed;
  const pad = 18;
  const probe = createCanvas(width, 10).getContext('2d');
  probe.font = `15px "${FONT}"`;
  const bodyLines = String(data.description || '')
    .split('\n')
    .flatMap((line) => wrap(probe, line.replace(/\*\*/g, ''), width - pad * 2 - 16));
  const height = pad * 2 + 30 + bodyLines.length * 22 + (data.footer ? 26 : 0) + 14;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = CARD;
  roundRect(ctx, 0, 0, width, height, 6);
  ctx.fill();
  ctx.fillStyle = `#${Number(data.color ?? 0x2b2d31).toString(16).padStart(6, '0')}`;
  roundRect(ctx, 0, 0, 4, height, 2);
  ctx.fill();

  let y = pad + 20;
  if (data.title) {
    ctx.font = `17px "${FONT} Bold"`;
    ctx.fillStyle = WHITE;
    ctx.fillText(String(data.title), pad + 14, y);
    y += 26;
  }
  ctx.font = `15px "${FONT}"`;
  ctx.fillStyle = TEXT;
  for (const line of bodyLines) {
    ctx.fillText(line, pad + 14, y);
    y += 22;
  }
  if (data.footer?.text) {
    ctx.font = `12px "${FONT}"`;
    ctx.fillStyle = MUTED;
    ctx.fillText(String(data.footer.text), pad + 14, height - 14);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return { file, height };
}

// A Components V2 container the way the client draws it: the plate picture, the
// title line, then one row per fact with the value in a pill on the far edge.
async function renderContainer(payload, file, { width = 620 } = {}) {
  const container = payload.components?.[0]?.toJSON ? payload.components[0].toJSON() : payload.components?.[0];
  const children = container?.components || [];
  const images = new Map();
  for (const attachment of payload.files || []) {
    const name = attachment?.name;
    const source = attachment?.attachment;
    if (!name || !source) continue;
    try {
      images.set(name, await loadImage(source));
    } catch (_) {
      images.set(name, null);
    }
  }

  const pad = 18;
  const probe = createCanvas(width, 10).getContext('2d');
  const blocks = [];
  for (const child of children) {
    const type = child.type;
    if (type === 12 || type === 11) {
      // media gallery / thumbnail
      const url = child.items?.[0]?.media?.url || child.media?.url || '';
      const image = images.get(String(url).replace('attachment://', ''));
      blocks.push({ kind: 'image', image });
    } else if (type === 14) {
      blocks.push({ kind: 'rule' });
    } else if (type === 9) {
      // section: the row label in the text child, the value in the accessory pill
      const text = String(child.components?.[0]?.content || '').replace(/\*\*/g, '').replace(/^\u200E/, '');
      const value = String(child.accessory?.label || '');
      probe.font = `15px "${FONT}"`;
      blocks.push({ kind: 'row', label: text, value, lines: wrap(probe, text, width - pad * 2 - 16) });
    } else if (type === 10) {
      const text = String(child.content || '');
      const lines = text.split('\n');
      for (const line of lines) {
        const sub = line.startsWith('-#');
        const head = line.startsWith('#') || /^\u200e?\*\*[^*]+\*\*$/.test(line.trim());
        probe.font = head ? `19px "${FONT} Bold"` : sub ? `13px "${FONT}"` : `15px "${FONT}"`;
        const clean = line
          .replace(/^#+\s*/, '')
          .replace(/^-#\s*/, '')
          .replace(/\*\*/g, '')
          .replace(/\u200e/g, '');
        blocks.push({
          kind: 'text',
          lines: wrap(probe, clean, width - pad * 2 - 16),
          bold: head,
          sub,
        });
      }
    }
  }
  // Rows: the container's text children carry "label  ·  value" pairs from statRow.
  let height = pad * 2 + 12;
  for (const block of blocks) {
    if (block.kind === 'image') height += 170;
    else if (block.kind === 'rule') height += 14;
    else if (block.kind === 'row') height += 34;
    else height += block.lines.length * (block.sub ? 19 : 22) + (block.bold ? 12 : block.sub ? 4 : 6);
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = CARD;
  roundRect(ctx, 0, 0, width, height, 6);
  ctx.fill();
  ctx.fillStyle = ACCENT;
  roundRect(ctx, 0, 0, 4, height, 2);
  ctx.fill();

  let y = pad + 8;
  for (const block of blocks) {
    if (block.kind === 'image') {
      if (block.image) ctx.drawImage(block.image, pad + 12, y, width - pad * 2 - 24, 150);
      y += 170;
      continue;
    }
    if (block.kind === 'rule') {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(pad + 12, y + 6, width - pad * 2 - 24, 1);
      y += 14;
      continue;
    }
    if (block.kind === 'row') {
      let labelX = pad + 12;
      const icon = /^<a?:([A-Za-z0-9_]+):(\d+)>\s*/.exec(block.label);
      if (icon) {
        const file = emojiArt.get(icon[2]);
        if (file) {
          const image = await loadImage(file);
          ctx.drawImage(image, labelX, y + 4, 18, 18);
        }
        labelX += 24;
      }
      ctx.font = `15px "${FONT}"`;
      ctx.fillStyle = MUTED;
      ctx.fillText(block.label.replace(/^<a?:[A-Za-z0-9_]+:\d+>\s*/, ''), labelX, y + 18);
      if (block.value) {
        ctx.font = `14px "${FONT} Bold"`;
        const pillW = Math.min(width - pad * 2 - 40, ctx.measureText(block.value).width + 28);
        const pillX = width - pad - 12 - pillW;
        ctx.fillStyle = '#3f4147';
        roundRect(ctx, pillX, y + 4, pillW, 24, 12);
        ctx.fill();
        ctx.fillStyle = TEXT;
        ctx.textAlign = 'center';
        ctx.fillText(block.value.slice(0, 60), pillX + pillW / 2, y + 21);
        ctx.textAlign = 'left';
      }
      y += 34;
      continue;
    }
    for (const line of block.lines) {
      ctx.font = block.bold ? `19px "${FONT} Bold"` : block.sub ? `13px "${FONT}"` : `15px "${FONT}"`;
      ctx.fillStyle = block.bold ? WHITE : block.sub ? MUTED : TEXT;
      ctx.fillText(line, pad + 12, y + 14);
      y += block.sub ? 19 : 22;
    }
    y += block.bold ? 12 : block.sub ? 4 : 6;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return { file, height };
}

async function main() {
  const out = arg('out', '/tmp/warn-before');
  const stage = arg('stage', 'before');
  fs.mkdirSync(out, { recursive: true });

  const w = createWorld();
  const app = w.app;

  // The bot's own emoji set, registered as the application set so every row
  // label resolves the real icon instead of falling back to nothing.
  const EMOJI_DIR = process.env.EMOJI_DIR || '/workspace/emojiset/goaz-emojis/png/320';
  if (fs.existsSync(EMOJI_DIR)) {
    const cache = new Map();
    // The bot's resolver asks the set for both .get and .find, the way a
    // discord.js collection does.
    cache.find = (fn) => [...cache.values()].find(fn);
    let seq = 0;
    for (const file of fs.readdirSync(EMOJI_DIR)) {
      const named = /^([A-Za-z0-9_]+)\.png$/.exec(file);
      if (!named) continue;
      const id = `9${String((seq += 1)).padStart(16, '0')}`;
      cache.set(id, { id, name: named[1], animated: false, toString: () => `<:${named[1]}:${id}>` });
      emojiArt.set(id, path.join(EMOJI_DIR, file));
    }
    app.client.application = app.client.application || {};
    app.client.application.emojis = { cache };
    const { setEmojiSource } = require('../src/ui/fieldEmoji');
    setEmojiSource(app.client, app.config.emojis || {});
  }
  const guild = w.guild;
  const target = w.user;
  const moderator = w.admin || w.user;

  // Seed three warnings so the count and the list are real.
  const mod = require('../src/moderation/moderation');
  for (const reason of ['Posting invite links in #general', 'Ignoring a staff request', 'Spamming the same message']) {
    mod.addWarning(app, guild.id, target.id, moderator.id, reason);
  }
  const total = mod.warningsOf(app, guild.id, target.id).length;
  const list = mod.warningsOf(app, guild.id, target.id);

  const { resultEmbed } = require('../src/utils/reply');
  const { moderationEmbed } = require('../src/moderation/dmEmbeds');
  const { warningsEmbed } = require('../src/commands/moderationCommands');

  if (stage === 'after') {
    // The rebuilt surface: the same builders the command now calls.
    const { setRenderAssets } = require('../src/ui/profileHeader');
    const avatarFile = ['assets/hunter.png', 'assets/fahd.png', 'assets/wlc.png']
      .map((rel) => path.join(ROOT, rel))
      .find((file) => fs.existsSync(file));
    if (avatarFile) setRenderAssets({ avatarFile });
    const { warnCard, warningsCard, warnDmCard } = require('../src/ui/moderationCards');
    const { warningsPayload } = require('../src/commands/moderationCommands');

    const subject = { id: target.id, username: 'fahd', displayName: 'fahd' };
    const moderatorUser = { id: moderator.id, username: 'fahd', displayName: 'fahd' };

    const confirm = await warnCard({
      guild,
      user: subject,
      name: 'fahd',
      moderator: moderatorUser,
      reason: 'Posting invite links in #general',
      total,
    });
    await renderContainer(confirm, path.join(out, '1-confirmation.png'));

    const dm = await warnDmCard({
      guild,
      user: subject,
      name: 'fahd',
      reason: 'Posting invite links in #general',
      total,
    });
    await renderContainer(dm, path.join(out, '2-dm.png'));

    const panel = await warningsPayload(app, guild, subject, moderator.id);
    await renderContainer(panel, path.join(out, '3-warnings-panel.png'));

    console.log(JSON.stringify({ out, stage, total, files: fs.readdirSync(out) }, null, 2));
    w.cleanup();
    return;
  }

  // 1. what the channel shows when he types .warn
  const confirmText = `Warned <@${target.id}> — reason: Posting invite links in #general (total warnings: ${total}) — ⚠️ Warning: the next one is a timeout.`;
  const confirm = resultEmbed(
    { author: { username: 'fahd' } },
    confirmText,
    'warn',
  );
  renderEmbed(confirm, path.join(out, '1-confirmation.png'));

  // 2. the DM the warned member receives
  const dm = moderationEmbed(app, {
    guild,
    userId: target.id,
    kind: 'warn',
    reason: 'Posting invite links in #general\n⚠️ Warning: the next one is a one-minute timeout.',
    total,
  });
  renderEmbed(dm, path.join(out, '2-dm.png'));

  // 3. the list/count view (.warnings)
  const panel = warningsEmbed(app, guild, target);
  renderEmbed(panel, path.join(out, '3-warnings-panel.png'));

  // 4. the log entry: the log card is a canvas render, written straight out.
  const { logModeration } = require('../src/moderation/moderation');
  const sent = [];
  app.client.channels.cache.set('log-room', {
    id: 'log-room',
    send: async (payload) => {
      sent.push(payload);
      return payload;
    },
  });
  const toggles = require('../src/logs/toggles');
  try {
    toggles.setCategoryChannel(app, 'mod', 'log-room');
  } catch (_) {
    /* the stub may not expose toggles */
  }
  await logModeration(app, {
    guild,
    moderator,
    target: { id: target.id },
    command: 'warn',
    reason: 'Posting invite links in #general',
    channel: { id: '123456789012345678' },
    extra: ' — ⚠️ Warning: the next one is a timeout.',
  });
  const logged = sent.at(-1);
  if (logged?.files?.length) {
    const source = logged.files[0].attachment;
    fs.copyFileSync(source, path.join(out, '4-log.png'));
  } else if (logged) {
    const embed = logged.embeds?.[0];
    if (embed) renderEmbed(embed, path.join(out, '4-log.png'));
    else await renderContainer(logged, path.join(out, '4-log.png'));
  }

  console.log(JSON.stringify({ out, stage, total, listLength: list.length, files: fs.readdirSync(out) }, null, 2));
  w.cleanup();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
