'use strict';

// One language per line. A card line is either fully Arabic or fully English,
// and Arabic is the default: a Latin word sitting inside an Arabic sentence is
// the "looks drunk" bug the owner sent screenshots of. Names, channel and role
// mentions, and inline-code command names are not part of the sentence, so they
// are allowed; everything else must be Arabic.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Collection } = require('discord.js');
const { textsOf, mixedLatin } = require('./helpers/cards');
const { welcomeBackCard } = require('../src/systems/afk');
const { walletCard } = require('../src/ui/walletCard');
const { resultCard } = require('../src/utils/reply');
const { buildBoostThanks } = require('../src/systems/boostThanks');
const { serPayload } = require('../src/systems/serverCard');
const { Tickets } = require('../src/tickets/tickets');

let n = 0;
const check = (name, fn) => {
  fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
};

// Proper nouns, the brand, and the one English word the bot itself is named
// after are allowed inside an Arabic line. Command names in inline code are
// stripped before the check, so they never need to be listed here.
const ALLOW = ['Glory', 'GLORY', 'Discord', 'XP', 'Omar', 'Salma', 'فهد', 'fahad', 'u1', 'r1'];

function assertArabicLines(name, payload, allow = ALLOW) {
  const bad = [];
  for (const text of textsOf(payload)) {
    for (const word of mixedLatin(text, allow)) bad.push(`${word} :: ${text}`);
  }
  assert.deepStrictEqual(bad, [], `${name} has a half-translated line:\n${bad.join('\n')}`);
}

const client = {
  application: { emojis: { cache: new Collection() } },
  guilds: { cache: new Collection([['g1', { id: 'g1', emojis: { cache: new Collection() } }]]) },
};
const guild = Object.assign(client.guilds.cache.get('g1'), {
  name: 'GLORY',
  ownerId: 'u9',
  memberCount: 120,
  premiumSubscriptionCount: 4,
  premiumTier: 1,
  createdTimestamp: 1600000000000,
});

check('the checker catches the bug it exists for', () => {
  assert.deepStrictEqual(mixedLatin('محمد is AFK من ساعة', ALLOW), ['is', 'AFK']);
  assert.deepStrictEqual(mixedLatin('نورت يا محمد', ALLOW), []);
  assert.deepStrictEqual(mixedLatin('**Omar** · <#c1> فينك', ALLOW), []);
  assert.deepStrictEqual(mixedLatin('## LEVEL UP', ALLOW), []);
});

check('the AFK card is Arabic end to end', () => {
  const payload = welcomeBackCard(
    {},
    {
      rec: {
        since: Date.now() - 3600 * 1000,
        reason: 'مشغول',
        queue: [{ messageId: 'm1', fromName: 'Omar', channelId: 'c1', content: 'فينك', at: Date.now() - 60000 }],
      },
      guild,
      mention: '<@u1>',
      seed: 'afk:u1:m1',
    },
  );
  assertArabicLines('afk', payload);
});

check('the wallet card is Arabic end to end', () => {
  const payload = walletCard({ guild, name: 'فهد', profile: { balance: 1200, dailyStreak: 4 } });
  assertArabicLines('wallet', payload);
});

check('a command result card is Arabic end to end', () => {
  const payload = resultCard({ author: { username: 'fahad' } }, 'الحالة · تم\nالسبب · اختبار', 'warn');
  assertArabicLines('result', payload);
});

check('the boost card is Arabic end to end', () => {
  const app = { config: { boostPerks: ['رول البوست', 'روم خاص'] } };
  const payload = buildBoostThanks(app, guild, { displayName: 'فهد', user: { username: 'fahad' } });
  assertArabicLines('boost', payload);
});

check('the server card is Arabic end to end', () => {
  const payload = serPayload({ config: { links: {} } }, guild, null);
  assertArabicLines('server', payload);
});

check('the ticket panel and the ticket card are Arabic where they are Arabic', async () => {
  const tickets = Object.create(Tickets.prototype);
  tickets.app = { guildId: 'g1', client, config: { emojis: {} }, settings: { staffApplicationsOpen: true } };
  const panel = await tickets.panelPayload();
  const card = await tickets.ticketMessage(
    { number: 7, userId: 'u1', type: 'support', createdAt: Date.now(), channelId: 'c1' },
    { mentionLine: '<@u1> <@&r1>' },
  );
  // The type names on the select are English by his own instruction; the Arabic
  // strings around them must still be whole.
  assertArabicLines('panel', panel, [...ALLOW, 'Support', 'Staff', 'Application', 'Female', 'Verification', 'Partner']);
  assertArabicLines('ticket-card', card);
});

// ---- the source sweep: no card builder may hold a half-translated literal ----
const FILES = [
  'src/ui/cardMessage.js',
  'src/ui/walletCard.js',
  'src/ui/fieldEmoji.js',
  'src/systems/afk.js',
  'src/systems/boostThanks.js',
  'src/systems/serverCard.js',
  'src/systems/levelUp.js',
  'src/systems/rankCard.js',
  'src/systems/shop.js',
  'src/tickets/tickets.js',
  'src/utils/reply.js',
  'src/utils/arabicTime.js',
  'src/utils/arabicDuration.js',
];

// Words that are part of a name, a brand, or a technical term the owner uses
// himself, so they may sit inside an Arabic sentence.
const SOURCE_ALLOW = new Set([
  'glory',
  'discord',
  'xp',
  'afk',
  'api',
  'id',
  'url',
  'embed',
  'bug',
  'code',
  'level',
  'up',
  'gif',
  'png',
  'jpg',
  'html',
  'warn',
  'dev',
  'by',
]);

// One line at a time: a literal never spans a line in this codebase, and a
// stray quote in a comment can then never shift the matches that follow it.
function literalsOf(source) {
  const out = [];
  const re = /'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|`([^`\\\n]*(?:\\.[^`\\\n]*)*)`/g;
  for (const line of String(source).split('\n')) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  }
  return out;
}

check('no card builder holds a half-translated string literal', () => {
  const root = path.resolve(__dirname, '..');
  const bad = [];
  for (const rel of FILES) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const literal of literalsOf(source)) {
      if (literal.includes('${')) continue; // a template is checked once it renders
      for (const word of mixedLatin(literal, [...ALLOW])) {
        if (SOURCE_ALLOW.has(word.toLowerCase())) continue;
        bad.push(`${rel}: ${word} :: ${literal.slice(0, 80)}`);
      }
    }
  }
  assert.deepStrictEqual(bad, [], `half-translated literals:\n${bad.join('\n')}`);
});

// Rule 2: one fact per line. No "label · value" dot separators and no comma
// chain inside a line, and no 12-hour clock anywhere.
check('no card line carries a dot separator, a comma chain or AM/PM', () => {
  const payloads = {
    afk: welcomeBackCard(
      {},
      {
        rec: {
          since: Date.now() - 3600 * 1000,
          reason: 'مشغول',
          queue: [{ messageId: 'm1', fromName: 'Omar', channelId: 'c1', content: 'فينك', at: Date.now() - 60000 }],
        },
        guild,
        mention: '<@u1>',
        seed: 'afk:u1:m1',
      },
    ),
    wallet: walletCard({ guild, name: 'فهد', profile: { balance: 1, dailyStreak: 1 } }),
    result: resultCard({ author: { username: 'fahd' } }, 'الحالة · تم\nالسبب · اختبار', 'warn'),
    boost: buildBoostThanks({ config: { boostPerks: ['رول البوست'] } }, guild, { displayName: 'فهد' }),
    server: serPayload({ config: { links: {} } }, guild, null),
  };
  const bad = [];
  for (const [name, payload] of Object.entries(payloads)) {
    for (const text of textsOf(payload)) {
      if (text.includes('·')) bad.push(`${name}: dot separator :: ${text}`);
      const commas = (text.match(/،/g) || []).length;
      if (commas > 1) bad.push(`${name}: comma chain :: ${text}`);
      if (/\b(AM|PM)\b/i.test(text)) bad.push(`${name}: 12-hour clock :: ${text}`);
    }
  }
  assert.deepStrictEqual(bad, [], `rule 2 / rule 5 broken:\n${bad.join('\n')}`);
});

console.log(`\n${n} checks passed`);
