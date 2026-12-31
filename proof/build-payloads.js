'use strict';
/* Proof-sheet payload builder: runs the real builders from the repo at 7cbd803
   and dumps the payloads the bot actually sends. Nothing here re-implements UI. */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const OUT = '/tmp/proof';
const FILES = path.join(OUT, 'files');
fs.mkdirSync(FILES, { recursive: true });

const config = require(path.join(ROOT, 'src/utils/config')).loadConfig(ROOT);
const { configureEmbedStyle } = require(path.join(ROOT, 'src/utils/embedStyle'));
configureEmbedStyle(config);
const { Assets } = require(path.join(ROOT, 'src/utils/assets'));
const assets = new Assets(config, ROOT);
const fonts = assets.registerFonts();

// ---- emoji cache (real names from docs/application-emojis.json) ----
const emojiDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/application-emojis.json'), 'utf8'));
const emojiMap = new Map();
for (const e of emojiDoc.emojis || []) emojiMap.set(String(e.id), { id: String(e.id), name: e.name, animated: false });
for (const [k, v] of Object.entries(config.emojis || {})) {
  if (/^\d{15,25}$/.test(String(v)) && !emojiMap.has(String(v))) emojiMap.set(String(v), { id: String(v), name: k, animated: false });
}

// ---- guild / roles / member ----
const GUILD_ID = '1539363168579747840';
const AVATAR_URL = 'https://cdn.discordapp.com/avatars/1093503191951347783/a_1f2e3d4c5b6a79887766554433221100.png';
const MEMBER_ID = '1093503191951347783';
const roleNames = {
  [config.roles.admin]: ['Admins', 0xf1c40f],
  [config.roles.support]: ['Support', 0x2ecc71],
  [config.roles.escalation]: ['Escalation', 0xe67e22],
  [config.roles.levelPermanent]: ['Level 10+', 0x3498db],
  [config.roles.level100]: ['Level 100', 0x9b59b6],
  [config.roles.max]: ['MAX', 0xe91e63],
  '1565446860359868508': ['Staff', 0x3498db],
  '1539363458145853590': ['Admin', 0xe74c3c],
  '1572861667396554773': ['Moderator', 0x1abc9c],
  '1587890132126797955': ['Verified Female', 0xff77aa],
  '1561044845269876736': ['Partner', 0xf39c12],
  '1566541164138594324': ['Princes', 0xffd700],
};
for (const [lvl, id] of Object.entries(config.levelSystem.levelRoles || {})) roleNames[id] = [`Level ${lvl}`, 0x5865f2];

const roleCache = new Map();
let pos = 1;
for (const [id, [name, color]] of Object.entries(roleNames)) {
  roleCache.set(String(id), { id: String(id), name, color, position: pos++, toString: () => `<@&${id}>` });
}
const memberRoleIds = [config.roles.support, config.levelSystem.levelRoles['50']].filter(Boolean);

const client = {
  application: { emojis: { cache: emojiMap, fetch: async (id) => emojiMap.get(String(id)) || null } },
  user: { id: '1539363168579747840', username: 'Glory', bot: true, displayAvatarURL: () => AVATAR_URL },
  emojis: { cache: new Map() },
  channels: { cache: new Map(), fetch: async () => null },
};
const guild = {
  id: GUILD_ID,
  name: 'GLORY',
  iconURL: () => null,
  memberCount: 1024,
  client,
  roles: { cache: roleCache },
  members: { cache: new Map() },
  emojis: { cache: new Map() },
  channels: { cache: new Map() },
};
client.guilds = { cache: { get: () => guild, first: () => guild } };

const member = {
  id: MEMBER_ID,
  displayName: 'Fahd',
  joinedTimestamp: Date.parse('2026-12-25T08:00:00Z'),
  user: {
    id: MEMBER_ID,
    username: 'fahd',
    bot: false,
    createdTimestamp: Date.parse('2023-01-12T00:00:00Z'),
    displayAvatarURL: () => AVATAR_URL,
    toString: () => '<@1093503191951347783>',
  },
  displayAvatarURL: () => AVATAR_URL,
  guild,
  roles: {
    cache: {
      has: (id) => memberRoleIds.includes(String(id)),
      get: (id) => roleCache.get(String(id)) || null,
      values: () => memberRoleIds.map((id) => roleCache.get(String(id))).filter(Boolean),
    },
  },
};
guild.members.cache.set(MEMBER_ID, member);

// ---- fetchBuffer: local assets + Discord CDN (emoji) ----
async function fetchBuffer(url) {
  const u = String(url);
  if (u.startsWith('local:')) return fs.readFileSync(assets.file(u.slice(6)));
  if (u.includes('/avatars/')) return fs.readFileSync(assets.file('fahd.png'));
  const res = await fetch(u, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`fetch ${res.status} ${u}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---- fake store / settings / app ----
const storeData = {};
function walk(parts, create) {
  let node = storeData;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i];
    if (typeof node[k] !== 'object' || node[k] === null) {
      if (!create) return undefined;
      node[k] = {};
    }
    node = node[k];
  }
  return node;
}
const store = {
  getPath(p, d) {
    const parts = String(p).split('.');
    const parent = walk(parts, false);
    if (!parent) return d;
    const v = parent[parts[parts.length - 1]];
    return v === undefined ? d : v;
  },
  setPath(p, v) {
    const parts = String(p).split('.');
    const parent = walk(parts, true);
    parent[parts[parts.length - 1]] = v;
    return v;
  },
  deletePath(p) {
    const parts = String(p).split('.');
    const parent = walk(parts, false);
    if (parent) delete parent[parts[parts.length - 1]];
  },
  flush() {},
  reload() {},
  collection() { return { all: () => ({}), entries: () => [], values: () => [], has: () => false, get: () => undefined, set() {}, delete() {}, size: 0 }; },
};
const settings = {
  prefix: '.',
  guildId: GUILD_ID,
  staffApplicationsOpen: true,
  welcomeEnabled: true,
  welcomeChannel: (k) => config.channels[k],
  channel: (k) => config.channels[k],
  logChannel: (k) => config.channels[k],
  role: (k) => config.roles?.[k] || null,
  levelSystem: config.levelSystem,
};
const app = {
  config, assets, store, settings, client,
  guildId: GUILD_ID,
  fetchBuffer,
  coins: { balance: () => 12480, add() {}, spend: () => true },
};
const { Levels } = require(path.join(ROOT, 'src/systems/levels'));
app.levels = new Levels(app);

// level record: level 42-ish
store.setPath(`levels.${GUILD_ID}.${MEMBER_ID}`, {
  messages: 41250, xp: 0, level: 0, lastTextXpAt: 0, voiceMs: 0,
  rewardsGiven: Array.from({ length: 30 }, (_, i) => `level:${i + 1}`),
  xpDay: '', xpDayCount: 0,
});
store.setPath('shopItems', Object.entries(config.shop.items).map(([roleId, price]) => ({ roleId, price })));

// ---- helpers ----
const entries = [];
function saveAttachment(att) {
  const name = att.name || path.basename(String(att.attachment || 'file.bin'));
  const dest = path.join(FILES, name);
  if (Buffer.isBuffer(att.attachment)) fs.writeFileSync(dest, att.attachment);
  else if (typeof att.attachment === 'string' && fs.existsSync(att.attachment)) fs.copyFileSync(att.attachment, dest);
  return { name, path: dest };
}
function serialize(payload) {
  const out = { content: payload.content || null, embeds: [], components: [], flags: payload.flags ?? null, files: [] };
  for (const e of payload.embeds || []) out.embeds.push(typeof e.toJSON === 'function' ? e.toJSON() : e);
  for (const c of payload.components || []) out.components.push(typeof c.toJSON === 'function' ? c.toJSON() : c);
  for (const f of payload.files || []) out.files.push(saveAttachment(f));
  return out;
}
function add(id, title, caption, payload, extra = {}) {
  entries.push({ id, title, caption, payload: serialize(payload), ...extra });
}

(async () => {
  const { sendWelcome } = require(path.join(ROOT, 'src/welcome/welcome.js'));
  const { Tickets } = require(path.join(ROOT, 'src/tickets/tickets.js'));
  const { Shop } = require(path.join(ROOT, 'src/systems/shop.js'));
  const { buildRulesPayload } = require(path.join(ROOT, 'src/systems/rules.js'));
  const { buildPanel } = require(path.join(ROOT, 'src/musicbot/music/panel.js'));
  const musicConfig = require(path.join(ROOT, 'src/musicbot/config/index.js')).config;
  const { renderRankCard, buildRankMessage } = require(path.join(ROOT, 'src/systems/rankCard.js'));
  const { helpPayload } = require(path.join(ROOT, 'src/commands/general.js'));
  const { Registry } = require(path.join(ROOT, 'src/commands/index.js'));
  const { logEmbed } = require(path.join(ROOT, 'src/logs/logger.js'));
  const { logEmoji } = require(path.join(ROOT, 'src/logs/logEmojis.js'));

  // 1. welcome: run the real sendWelcome against capturing channels
  const captured = [];
  const mkChannel = (id) => ({ id, send: async (p) => { captured.push({ id, payload: p }); return { id: 'msg-' + id }; } });
  for (const id of [String(config.channels.firstWelcome), String(config.channels.gifWelcome)]) {
    client.channels.cache.set(id, mkChannel(id));
  }
  await sendWelcome(app, member, { force: true, inviterId: '1551340851047702528' });
  const gifRoom = captured.find((c) => c.id === String(config.channels.gifWelcome));
  const chatRoom = captured.find((c) => c.id === String(config.channels.firstWelcome));
  if (gifRoom) add('welcome-card', 'Welcome card (gifWelcome room)', 'The card a new member gets in the welcome room: greeting, avatar, rules line, talk-here line, the animated GIF.', gifRoom.payload, { room: 'gifWelcome' });
  if (chatRoom) add('welcome-chat', 'Welcome message (chat room)', 'The plain welcome in the chat room with the three link buttons.', chatRoom.payload, { room: 'chat' });

  // 2. rules
  add('rules', 'Rules card', 'The rules card, reposted with .rules.', buildRulesPayload());

  // 3. tickets
  const tickets = new Tickets(app);
  add('ticket-panel', 'Ticket panel', 'The ticket panel: title, one Arabic line, the type menu.', await tickets.panelPayload());
  const record = {
    number: 42, channelId: '1560996792202690680', channelName: 'support-0042', guildId: GUILD_ID,
    userId: MEMBER_ID, type: 'support', createdAt: Date.now() - 1000 * 60 * 7,
    priority: 'normal', claimedBy: null, details: null, locked: false, escalated: false,
  };
  add('ticket-created', 'Ticket created', 'What the member sees inside the new ticket channel.', await tickets.ticketMessage(record));

  // 4. help
  const registry = new Registry();
  add('help', 'Command list (/help)', 'The whole command list as one embed.', await helpPayload(app, registry));

  // 5. shop
  const shop = new Shop(app);
  add('shop-panel', 'Shop panel', 'The shop panel posted in the shop channel.', await shop.panelPayload());
  add('shop-item', 'Shop item view', 'One item per page: role, price, your balance, and the buy controls.', await shop.pagePayload(guild, member, 0));

  // 6. levels
  const rankCard = await renderRankCard(app, member);
  const rankFile = path.join(OUT, 'rank-card.png');
  fs.writeFileSync(rankFile, rankCard.buffer);
  const rankMsg = await buildRankMessage(app, member);
  add('rank-message', 'Rank card message (rank room)', 'The Components V2 rank card: name, level, tier, XP, with the role image on top.', rankMsg);

  // 6b. leaderboard (.top)
  const others = [
    ['110000000000000001', 'Omar', 6400, 1800000],
    ['110000000000000002', 'Salma', 5210, 900000],
    ['110000000000000003', 'Youssef', 4800, 3600000],
    ['110000000000000004', 'Nour', 3900, 1200000],
    ['110000000000000005', 'Karim', 2200, 600000],
    ['110000000000000006', 'Mariam', 1500, 300000],
  ];
  for (const [id, , xp, voiceMs] of others) {
    store.setPath(`levels.${GUILD_ID}.${id}`, {
      messages: Math.round(xp / 3), xp, level: 0, lastTextXpAt: 0, voiceMs, rewardsGiven: [], xpDay: '', xpDayCount: 0,
    });
  }
  const myRec = store.getPath(`levels.${GUILD_ID}.${MEMBER_ID}`);
  myRec.xp = 3120; myRec.voiceMs = 2400000;
  store.setPath(`levels.${GUILD_ID}.${MEMBER_ID}`, myRec);
  const top = require(path.join(ROOT, 'src/commands/general.js')).find((c) => c && c.name === 'top');
  let topPayload = null;
  const fakeMessage = {
    channelId: String(config.channels.rankRoom),
    guild,
    author: { id: MEMBER_ID },
    channel: { send: async (p) => { topPayload = p; return { id: 'msg-top', delete: async () => {} }; } },
    react: async () => {},
  };
  try {
    await top.run({ app, message: fakeMessage, args: [], registry: null });
    if (topPayload) add('leaderboard', 'XP leaderboard (.top)', 'The .top leaderboard: text XP and voice XP in two embeds.', topPayload);
  } catch (err) { console.error('top failed:', err.message); }

  // 7. music
  const gp = {
    fry: false,
    queue: { hasPrevious: () => true },
    snapshot: () => ({
      status: 'playing',
      current: { title: 'Tamally Maak', artist: 'Amr Diab', durationMs: 254000, requesterId: MEMBER_ID, requesterName: 'Fahd', isLive: false, thumbnail: null },
      elapsedMs: 96000,
      volume: 70,
      loopMode: 'off',
      queueSize: 3,
      connectedChannelId: '1581620562998857820',
      loading: null,
      queue: [
        { title: 'Tamally Maak', artist: 'Amr Diab', durationMs: 254000, isLive: false },
        { title: 'Nour El Ein', artist: 'Amr Diab', durationMs: 289000, isLive: false },
        { title: 'Btmoun', artist: 'Cairokee', durationMs: 231000, isLive: false },
      ],
    }),
  };
  add('music-panel', 'Music panel', 'The live music panel: title, track, progress bar, image, three button rows and the queue jump menu.', buildPanel(gp, musicConfig));

  // 8. log card
  const joinEmoji = await logEmoji(client, guild, 'memberJoin');
  const now = Math.floor(Date.now() / 1000);
  const logCard = logEmbed(
    `${joinEmoji}Member Joined`,
    [
      { name: 'Member', value: `${member.user} (\`${MEMBER_ID}\`)` },
      { name: 'Member ID', value: MEMBER_ID },
      { name: 'Joined At', value: `<t:${now}:F>` },
      { name: 'Account Created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:f>` },
      { name: 'Member Count', value: '1,024', inline: true },
      { name: 'Time', value: `<t:${now}:F>` },
    ],
    0x57f287,
  );
  add('log-join', 'Log card (member joined)', 'A log-room card: the join event with the same fields the logger builds.', { embeds: [logCard] });

  fs.writeFileSync(path.join(OUT, 'payloads.json'), JSON.stringify({ generatedFrom: '7cbd803', fonts, entries, rankCard: rankFile }, null, 2));
  console.log('entries:', entries.map((e) => e.id).join(', '));
  console.log('rank card:', rankFile);
})().catch((err) => { console.error(err); process.exit(1); });
