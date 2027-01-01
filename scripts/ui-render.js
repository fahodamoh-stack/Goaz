'use strict';

// Renders the rebuilt surfaces to PNG at a desktop and a phone width.
// Same stub app the proof sheet used: real config, real assets, no gateway.
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.UI_OUT || '/tmp/after';

const config = require('../src/utils/config').loadConfig(ROOT);
const { Assets } = require('../src/utils/assets');
const assets = new Assets(config, ROOT);
assets.registerFonts();

const GUILD_ID = '1539363168579747840';
const MEMBER_ID = '1093503191951347783';
const AVATAR_URL = 'https://cdn.discordapp.com/avatars/1093503191951347783/a_1f2e3d4c5b6a79887766554433221100.png';

const guild = { id: GUILD_ID, name: 'GLORY', iconURL: () => null, memberCount: 1024, roles: { cache: new Map() }, members: { cache: new Map() } };
const member = {
  id: MEMBER_ID,
  displayName: 'Fahd',
  joinedTimestamp: Date.parse('2026-12-25T08:00:00Z'),
  user: { id: MEMBER_ID, username: 'fahd', bot: false, createdTimestamp: Date.parse('2023-01-12T00:00:00Z'), displayAvatarURL: () => AVATAR_URL },
  displayAvatarURL: () => AVATAR_URL,
  guild,
  roles: { cache: { has: () => false, get: () => null, values: () => [] } },
};

async function fetchBuffer(url) {
  if (String(url).includes('/avatars/')) return fs.readFileSync(assets.file('fahd.png'));
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const app = { config, assets, fetchBuffer, guildId: GUILD_ID };
const rules = require('../src/systems/rules');
const PREFIX = '.';

// The real command registry, grouped the way members see it.
// Arabic one-liners written from each command's own English description; the
// command behaviour is not extended beyond what the registry says.
const EN_DESCRIPTIONS = {
  info: 'Explains the server systems and every command members use.',
  a: 'Shows a member avatar, yours when you name nobody.',
  bost: 'Takes the booster role and doubles XP.',
  i: 'Shows how many members joined from your link.',
  m: 'The music helper: text playback, slash commands and the panel.',
  top: 'Shows the XP leaderboard for chat and voice.',
};

const EN_CATEGORIES = {
  General: 'General',
  Music: 'Music',
  Levels: 'Levels',
  Admin: 'Admin',
  Moderation: 'Moderation',
  Tickets: 'Tickets',
  Roles: 'Roles',
  Channels: 'Channels',
};

function helpGroups() {
  const { Registry } = require('../src/commands');
  const registry = new Registry();
  for (const file of ['general', 'admin', 'ticketCommands', 'roleCommands', 'channelCommands', 'moderationCommands', 'dashboardCommand']) {
    try {
      const mod = require(`../src/commands/${file}`);
      if (mod.register) mod.register(registry);
    } catch (err) {
      console.error('registry', file, err.message);
    }
  }
  const byCat = new Map();
  for (const cmd of registry.list) {
    const audience = cmd.audience || (cmd.access || cmd.userPerm ? 'admin' : 'public');
    if (audience !== 'public') continue;
    const text = EN_DESCRIPTIONS[cmd.name] || cmd.description;
    if (!text) continue;
    const category = EN_CATEGORIES[cmd.category] || cmd.category;
    if (!byCat.has(category)) byCat.set(category, []);
    byCat.get(category).push({ ...cmd, description: text });
  }
  return [...byCat.entries()].map(([name, commands]) => ({ name, commands }));
}

const TYPES = [
  { key: 'support', label: 'Support', description: 'Any problem with the server or the bot', iconKey: 'ticketSupport' },
  { key: 'staff', label: 'Staff application', description: 'Apply to join the staff team', iconKey: 'ticketStaff' },
  { key: 'female_verification', label: 'Account verification', description: 'Verify the account with voice', iconKey: 'ticketFemaleVerify' },
  { key: 'partner', label: 'Partnership', description: 'A partner or a link between two servers', iconKey: 'ticketPartner' },
];

// Stand-ins for the server's shop rows: the display names come through the
// locale layer, the prices are the ones in config.shop.items.
const SHOP = [
  { name: 'Princes', nameAr: 'رتبة الأمير', price: 5000 },
  { name: 'Silver', nameAr: 'رتبة النخبة', price: 10000 },
  { name: 'Gold', nameAr: 'رتبة الأسطورة', price: 15000 },
  { name: 'Platinum', nameAr: 'رتبة المحارب', price: 20000 },
  { name: 'Diamond', nameAr: 'رتبة البداية', price: 25000 },
];

const CATEGORIES = ['All', 'Roles', 'Tools', 'Features'];

const LEADERBOARD = [
  { name: 'Omar', value: 6400 },
  { name: 'Salma', value: 5210 },
  { name: 'Youssef', value: 4800 },
  { name: 'Nour', value: 3900 },
  { name: 'Fahd', value: 3120 },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const {
    renderWelcomeCard,
    renderTicketPanelCard,
    renderTicketCard,
    renderShopPageCard,
    renderLeaderboardCard,
    renderRulesCard,
    renderHelpCard,
    renderLogCard,
    renderServerCard,
  } = require('../src/ui/surfaces');
  const HELP_GROUPS = helpGroups();
  console.log('help groups', HELP_GROUPS.map((g) => `${g.name}:${g.commands.length}`).join(', '));
  const banner = await assets.loadImage('wlc.png');
  for (const width of [520, 390]) {
    const suffix = width === 520 ? 'desk' : 'phone';
    fs.writeFileSync(
      path.join(OUT, `welcome-${suffix}.png`),
      await renderWelcomeCard(app, { member, memberCount: 1024, inviterName: 'Fahd', banner, width }),
    );
    fs.writeFileSync(path.join(OUT, `ticket-panel-${suffix}.png`), await renderTicketPanelCard(app, { types: TYPES, width }));
    fs.writeFileSync(
      path.join(OUT, `ticket-created-${suffix}.png`),
      await renderTicketCard(app, {
        record: { number: 42, createdAt: Date.now() - 7 * 60 * 1000 },
        requester: '@Fahd',
        typeLabel: 'Support',
        teamLabel: 'Support',
        width,
      }),
    );
    fs.writeFileSync(
      path.join(OUT, `shop-page-${suffix}.png`),
      await renderShopPageCard(app, { categories: CATEGORIES, activeCategory: 'All', items: SHOP, width }),
    );
    fs.writeFileSync(
      path.join(OUT, `leaderboard-${suffix}.png`),
      await renderLeaderboardCard(app, {
        title: 'Top chat XP',
        subtitle: 'Last updated from the server messages',
        rows: LEADERBOARD,
        width,
      }),
    );
    const bannerPath = path.join(__dirname, '..', 'assets', 'rules.gif');
    const rulesBanner = fs.existsSync(bannerPath) ? await assets.loadImage('rules.gif') : null;
    fs.writeFileSync(
      path.join(OUT, `rules-${suffix}.png`),
      await renderRulesCard(app, { rules: rules.RULES, banner: rulesBanner, width }),
    );
    fs.writeFileSync(
      path.join(OUT, `help-${suffix}.png`),
      renderHelpCard(app, {
        groups: HELP_GROUPS,
        prefix: PREFIX,
        title: 'Commands',
        subtitle: 'Prefix . · every command and what it does',
        width,
      }),
    );
    const logAvatar = await assets.loadImage('fahd.png');
    fs.writeFileSync(
      path.join(OUT, `log-join-${suffix}.png`),
      await renderLogCard(app, {
        label: 'سجل الأعضاء',
        event: 'عضو جديد',
        member: { name: 'Fahd', handle: '@fahd', initials: 'F', image: logAvatar },
        avatar: logAvatar,
        rows: [
          { label: 'العضوية', value: '#0001' },
          { label: 'الحساب اتعمل', value: '12 Apr 2019' },
          { label: 'دعوة من', value: 'Omar' },
          { label: 'عضو رقم', value: '1,024' },
        ],
        footer: '31 Dec 2026 · 13:33',
        width,
      }),
    );
    const serverIcon = await assets.loadImage('guy.png');
    fs.writeFileSync(
      path.join(OUT, `ser-${suffix}.png`),
      await renderServerCard(app, {
        guild: { name: 'GLORY', handle: 'discord.gg/glory', members: 1024, online: 212 },
        icon: serverIcon,
        stats: [
          { label: 'الأعضاء', value: '1,024' },
          { label: 'البوستات', value: '3 · مستوى 1' },
          { label: 'اتعمل في', value: '12 Apr 2019' },
          { label: 'المالك', value: 'Fahd' },
        ],
        actions: [
          { label: 'خد اسم السيرفر', primary: true },
          { label: 'صورة السيرفر؟', primary: false },
        ],
        note: 'ديسكورد بيدي حساب البوت صورة واحدة في كل السيرفرات، فالصورة لكل سيرفر مش ممكنة. الطريق الحقيقي: بوت لكل سيرفر من قائمة التوكنز، فيبقى له اسمه وصورته.',
        width,
      }),
    );
  }
  console.log('rendered into', OUT);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
