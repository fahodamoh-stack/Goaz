'use strict';

// Local performance benchmark (no Discord network, no .env).
// Usage: node scripts/benchmark.js
// Or:    node scripts/benchmark.js --child-startup

const t0 = process.hrtime.bigint();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function rssMb() {
  return process.memoryUsage().rss / (1024 * 1024);
}

function ms(startNs) {
  return Number(process.hrtime.bigint() - startNs) / 1e6;
}

function median(values) {
  const a = [...values].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

async function measure(fn, { warmup = 1, runs = 5 } = {}) {
  for (let i = 0; i < warmup; i += 1) await fn();
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const s = process.hrtime.bigint();
    await fn();
    times.push(ms(s));
  }
  return { medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times) };
}

async function runChildStartup() {
  const { createWorld } = require('../tests/helpers/mocks');
  const w = createWorld();
  const worldNs = process.hrtime.bigint();
  w.app.assets.registerFonts();
  w.register();
  const setupMs = ms(t0);
  const result = {
    setupMs,
    createWorldMs: ms(worldNs),
    rssMb: rssMb(),
  };
  w.cleanup();
  process.stdout.write(`\nBENCH_JSON:${JSON.stringify(result)}\n`);
}

async function runParent() {
  const { createWorld } = require('../tests/helpers/mocks');
  const messageCreate = require('../src/events/messageCreate');
  const { renderRankCard, barPalette } = require('../src/systems/rankCard');
  const { renderWelcomeGif } = require('../src/welcome/welcome');
  const { Store } = require('../src/database/store');

  const out = {};

  // Cold process startup (require modules + createWorld + registerFonts + registerEvents).
  const startups = [];
  for (let i = 0; i < 5; i += 1) {
    const r = spawnSync(process.execPath, [__filename, '--child-startup'], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`startup child failed: ${r.stderr}`);
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith('BENCH_JSON:'));
    if (!line) throw new Error(`startup child produced no result: ${r.stdout}`);
    const child = JSON.parse(line.slice('BENCH_JSON:'.length));
    startups.push(child);
  }
  out.startupSetupMs = median(startups.map((s) => s.setupMs));
  out.startupRssMb = median(startups.map((s) => s.rssMb));

  // Store save/write cost on a temp copy of the real data shape if present.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-bench-store-'));
    const src = path.join(ROOT, 'data', 'milan-db.json');
    let seedPath = src;
    if (!fs.existsSync(src)) {
      seedPath = path.join(dir, 'seed.json');
      fs.writeFileSync(seedPath, JSON.stringify({ settings: {}, tickets: {}, levels: {}, coins: {}, meta: { x: 1 } }));
    }
    const file = path.join(dir, 'bench-db.json');
    fs.copyFileSync(seedPath, file);
    const store = new Store(file, { backups: false });
    const saves = [];
    for (let i = 0; i < 15; i += 1) {
      store.setPath(`meta.bench${i}`, { n: i, data: 'x'.repeat(200) });
      const s = process.hrtime.bigint();
      store.save({ skipBackup: true });
      saves.push(ms(s));
    }
    out.storeSaveMs = median(saves);
    out.storeFileKb = fs.statSync(file).size / 1024;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Message hot-path and commands in a test world.
  {
    const w = createWorld({ small: true });
    await w.loadEmojis();
    w.app.cooldowns.clear();
    w.app.config.channels.rankRoom = w.chat.id;
    // plain chat messages
    const plain = await measure(
      async () => {
        const m = w.say(w.user, w.chat, 'hello there this is a normal chat message');
        await messageCreate.execute(w.app, m);
      },
      { warmup: 3, runs: 20 },
    );
    out.plainMessageMs = plain.medianMs;

    // .help command
    const help = await measure(
      async () => {
        w.app.cooldowns.clear();
        const m = w.say(w.user, w.chat, '.help');
        await messageCreate.execute(w.app, m);
      },
      { warmup: 3, runs: 15 },
    );
    out.helpCommandMs = help.medianMs;

    // rank word command (buildRankMessage + send)
    const rankWord = await measure(
      async () => {
        const m = w.say(w.user, w.chat, 'رانك');
        await messageCreate.execute(w.app, m);
      },
      { warmup: 2, runs: 10 },
    );
    out.rankWordMs = rankWord.medianMs;

    // canvas ranking card
    w.user.roles.cache.set('1566541164138594324', w.guild.roles.cache.get('1566541164138594324'));
    const rec = w.app.levels.user(w.guild.id, w.user.id);
    rec.messages = 1400;
    const rankCard = await measure(() => renderRankCard(w.app, w.user), { warmup: 1, runs: 5 });
    out.rankCardRenderMs = rankCard.medianMs;

    const band = w.config.levelSystem.barBands[0];
    const palette = await measure(() => barPalette(w.app, band), { warmup: 2, runs: 20 });
    out.barPaletteMs = palette.medianMs;

    // welcome GIF with production dimensions (24 frames)
    const w2 = createWorld({ small: false });
    const welcome = await measure(() => renderWelcomeGif(w2.app, w2.user), { warmup: 1, runs: 3 });
    out.welcomeGifMs = welcome.medianMs;
    out.welcomeGifBytes = (await renderWelcomeGif(w2.app, w2.user)).length;
    out.rssAfterRenderMb = rssMb();
    w2.cleanup();
    w.cleanup();
  }

  // Asset footprint.
  {
    let total = 0;
    let count = 0;
    for (const f of fs.readdirSync(path.join(ROOT, 'assets'))) {
      const full = path.join(ROOT, 'assets', f);
      if (!fs.statSync(full).isFile()) continue;
      if (!/\.(png|jpe?g|gif|webp)$/i.test(f)) continue;
      total += fs.statSync(full).size;
      count += 1;
    }
    out.assetImagesKb = total / 1024;
    out.assetImageCount = count;
    const big = [
      'music-skip.gif',
      'music-loading.gif',
      'voice.png',
      'shp.gif',
      'd9bcef84-9c30-4561-9eca-c0c5242d15aa.png',
      'color.gif',
      '1.prn.gif',
      'music-idle.gif',
      'dv.jpg',
    ];
    out.bigAssetsKb =
      big.reduce((sum, f) => {
        const p = path.join(ROOT, 'assets', f);
        return sum + (fs.existsSync(p) ? fs.statSync(p).size : 0);
      }, 0) / 1024;
  }

  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

if (process.argv.includes('--child-startup')) {
  runChildStartup().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runParent().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
