'use strict';

// Environment diagnostics. Never prints secrets. Missing assets are warnings, not failures.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const results = [];
const add = (level, name, detail = '') => {
  results.push({ level, name, detail });
  console.log(`${level.padEnd(4)} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  const pkg = require('../package.json');

  const [maj, min] = process.versions.node.split('.').map(Number);
  add(
    maj > 22 || (maj === 22 && min >= 13) ? 'PASS' : 'FAIL',
    'Node version',
    `${process.version} (needs >= 22.13 for node:sqlite)`,
  );
  try {
    require('node:sqlite');
    add('PASS', 'node:sqlite', 'built-in module available');
  } catch (_) {
    try {
      require('better-sqlite3');
      add('PASS', 'better-sqlite3', 'optional fallback available');
    } catch (__) {
      add('FAIL', 'sqlite driver', 'needs Node >= 22.13 (node:sqlite) or the better-sqlite3 package');
    }
  }

  for (const dep of Object.keys(pkg.dependencies)) {
    try {
      const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', dep, 'package.json'), 'utf8')).version;
      add('PASS', `dependency ${dep}`, version);
    } catch (_) {
      add('FAIL', `dependency ${dep}`, 'not installed (run npm install)');
    }
  }

  const { loadConfig, validateConfig } = require('../src/utils/config');
  const config = loadConfig(ROOT);
  const problems = validateConfig(config);
  add(
    problems.length ? 'FAIL' : 'PASS',
    'config.json',
    problems.length ? problems.join('; ') : 'all IDs are valid snowflakes',
  );

  require('dotenv').config({ path: path.join(ROOT, '.env') });
  const { isValidToken } = require('../src/utils/token');
  const token = String(process.env.GLORY_BOT_TOKEN || process.env.DISCORD_TOKEN || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  add(
    isValidToken(token) ? 'PASS' : 'WARN',
    'bot token',
    token ? 'present and well-formed' : 'not set in .env (needed to run the bot)',
  );

  const { Assets } = require('../src/utils/assets');
  const assets = new Assets(config, ROOT);
  for (const item of assets.inventory()) {
    add(
      item.status === 'ok' ? 'PASS' : 'WARN',
      `asset ${item.name}`,
      item.status === 'ok' ? `${item.type}, ${item.bytes} bytes` : item.status,
    );
  }
  const fonts = assets.registerFonts();
  add(
    fonts.length ? 'PASS' : 'WARN',
    'fonts',
    fonts.length ? fonts.join(', ') : 'none registered (generic fallback font is used)',
  );

  try {
    const { createCanvas, renderGif, countGifFrames } = require('../src/utils/draw');
    const c = createCanvas(40, 40);
    c.getContext('2d').fillRect(0, 0, 10, 10);
    const png = c.toBuffer('image/png');
    const gif = await renderGif({ width: 40, height: 40, frames: 3, delay: 50, quality: 10 }, (ctx, i) => {
      ctx.fillStyle = i % 2 ? '#fff' : '#000';
      ctx.fillRect(0, 0, 40, 40);
    });
    add(
      png.length && countGifFrames(gif) === 3 ? 'PASS' : 'FAIL',
      'canvas + gif encoder',
      `png ${png.length}B, gif ${countGifFrames(gif)} frames`,
    );
  } catch (err) {
    add('FAIL', 'canvas + gif encoder', err.message);
  }

  try {
    const { Registry } = require('../src/commands');
    const registry = new Registry();
    add('PASS', 'text commands', `${registry.list.length} commands, ${registry.map.size} names`);
    const { definitions } = require('../src/slash');
    add('PASS', 'slash commands', `${definitions().length} definitions build`);
    const { eventList } = require('../src/events');
    add('PASS', 'event handlers', `${eventList().length} registrations`);
  } catch (err) {
    add('FAIL', 'module graph', err.message);
  }

  try {
    const dir = path.join(ROOT, 'data');
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    add('PASS', 'data directory writable', 'data/');
  } catch (err) {
    add('FAIL', 'data directory writable', err.message);
  }

  const fails = results.filter((r) => r.level === 'FAIL').length;
  const warns = results.filter((r) => r.level === 'WARN').length;
  console.log(`\ndiagnose: ${results.length - fails - warns} passed, ${warns} warning(s), ${fails} failed`);
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(`diagnose crashed: ${err.message}`);
  process.exit(1);
});
