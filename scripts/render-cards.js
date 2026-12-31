'use strict';

// Renders the real cards, through the real renderer, for review.
//
//   node scripts/render-cards.js [--design ascend|pass|aurora|all]
//                                [--variant phone|wide|all]
//                                [--locale ar|en]
//                                [--out /tmp/cards]
//
// Nothing here re-draws anything: it builds a stub app (config, assets,
// levels, coins) with the same classes the bot uses at runtime, then calls
// renderRankCard / renderLevelUpCard / renderLeaderboardCard / renderWalletCard.
// The PNG you see is the PNG the bot posts.

const fs = require('fs');
const path = require('path');
const config = require('../config.json');
const { Assets } = require('../src/utils/assets');
const { Settings } = require('../src/utils/settings');
const { Levels } = require('../src/systems/levels');
const { Coins } = require('../src/systems/coins');
const { renderRankCard } = require('../src/cards/rankCard');

const ROOT = path.join(__dirname, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function memoryStore(seed = {}) {
  const data = JSON.parse(JSON.stringify(seed));
  const get = (p) => p.split('.').reduce((node, key) => (node == null ? undefined : node[key]), data);
  return {
    data,
    getPath: (p, fallback) => {
      const v = get(p);
      return v === undefined ? fallback : v;
    },
    setPath: (p, value) => {
      const keys = p.split('.');
      let node = data;
      for (const key of keys.slice(0, -1)) {
        if (typeof node[key] !== 'object' || node[key] === null) node[key] = {};
        node = node[key];
      }
      node[keys[keys.length - 1]] = value;
      return value;
    },
    deletePath: (p) => {
      const keys = p.split('.');
      const parent = get(keys.slice(0, -1).join('.'));
      if (parent) delete parent[keys[keys.length - 1]];
    },
    backupNow: () => null,
  };
}

const GUILD = '900000000000000001';

// Realistic members. Levels are real numbers on the real curve
// (milestones 1:100, 10:1500, 25:5000, 50:14000, 75:30000, 100:55000).
const CASES = [
  { key: 'low', label: 'Low level', name: 'Misho', messages: 9, coins: 480, avatar: 'assets/guy.png' },
  { key: 'mid', label: 'Mid level', name: 'Fahd', messages: 1730, coins: 12480, avatar: 'assets/fahod.png' },
  { key: 'top', label: 'Top level', name: 'Goaz', messages: 61200, coins: 1284900, avatar: 'assets/abo.png' },
  {
    key: 'long-ar',
    label: 'Long Arabic name',
    name: 'فهد اسد السجون وملك الرولات كلها',
    messages: 4200,
    coins: 32800,
    avatar: 'assets/fahd.png',
  },
  {
    key: 'long-en',
    label: 'Long English name',
    name: 'FahdTheLionOfPrisonsAndEverythingElse',
    messages: 980,
    coins: 6100,
    avatar: 'assets/hunter.png',
  },
  { key: 'no-avatar', label: 'No avatar', name: 'Nour', messages: 240, coins: 2150, avatar: null },
];

// A stable roster so the rank position is real rather than invented: each case
// member sits in a server of 340 tracked members.
function seedRoster(store) {
  const levels = {};
  for (const item of CASES) levels[item.name] = { messages: item.messages };
  for (let i = 0; i < 334; i += 1) {
    const messages = Math.max(1, Math.round(1800 * Math.pow(0.985, i)));
    levels[`10000000000000${String(i).padStart(4, '0')}`] = { messages };
  }
  store.setPath(`levels.${GUILD}`, levels);
  const coins = {};
  for (const item of CASES) coins[item.name] = item.coins;
  store.setPath(`coins.${GUILD}`, coins);
}

function memberStub(item, index) {
  const id = item.name;
  const _roles = { cache: new Map() };
  return {
    id,
    guild: { id: GUILD, roles: { cache: new Map() } },
    displayName: item.name,
    user: { id, username: item.name, displayAvatarURL: () => null },
    displayAvatarURL: () => (item.avatar ? `file://${path.join(ROOT, item.avatar)}` : 'https://cdn.discordapp.com/embed/avatars/3.png'),
    index,
  };
}

async function main() {
  const design = arg('design', 'all');
  const variant = arg('variant', 'all');
  const locale = arg('locale', config.rankCard?.locale || 'ar');
  const outDir = arg('out', '/tmp/cards');
  fs.mkdirSync(outDir, { recursive: true });

  const store = memoryStore();
  seedRoster(store);
  const assets = new Assets(config, ROOT);
  const registered = assets.registerFonts();
  const app = {
    config,
    store,
    rootDir: ROOT,
    settings: new Settings(config, store),
    assets,
    // File URLs and Discord CDN both go through the same fetch path the bot uses.
    fetchBuffer: async (url) => {
      if (String(url).startsWith('file://')) return fs.readFileSync(new URL(url));
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return Buffer.from(await response.arrayBuffer());
    },
    guildId: GUILD,
    coins: new Coins(store),
    client: { guilds: { cache: new Map() } },
  };
  app.levels = new Levels(app);

  const designs = design === 'all' ? ['ascend', 'pass', 'aurora'] : [design];
  const variants = variant === 'all' ? ['phone', 'wide'] : [variant];
  const manifest = [];

  for (const d of designs) {
    for (const v of variants) {
      for (const item of CASES) {
        const member = memberStub(item, CASES.indexOf(item));
        const result = await renderRankCard(app, member, { design: d, variant: v, locale });
        const file = path.join(outDir, `${d}-${v}-${item.key}.png`);
        fs.writeFileSync(file, result.buffer);
        manifest.push({
          file,
          design: d,
          variant: v,
          case: item.key,
          label: item.label,
          width: result.width,
          height: result.height,
          level: result.model.level,
          pct: result.model.pct,
          rank: result.model.rank,
          overflow: result.report.overflow.length,
          smallestText: Math.min(...result.report.texts.filter((x) => x.size).map((x) => x.size)),
        });
        console.log(
          `${d}/${v}/${item.key} -> ${path.basename(file)} ${result.width}x${result.height} lvl ${result.model.level} ${result.model.pct}% rank ${result.model.rank}`,
        );
      }
    }
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ fonts: registered, locale, manifest }, null, 2));
  console.log(`\n${manifest.length} cards in ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
