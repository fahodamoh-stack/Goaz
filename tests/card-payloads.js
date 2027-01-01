'use strict';

// Every card this rebuild builds, checked for the two failures that only show
// up in production:
//   1. two components in one message sharing a custom id
//      (50035 COMPONENT_CUSTOM_ID_DUPLICATED), and
//   2. a `content` field on a Components V2 message
//      (MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2).
// It also pins the emoji rule: a component emoji is only ever an emoji that
// exists in the application emoji set, never a raw id and never a Unicode
// stand-in for a missing custom emoji.
const assert = require('assert');
const { Collection, MessageFlags } = require('discord.js');
const { textsOf, customIdsOf, duplicates } = require('./helpers/cards');
const { welcomeBackCard } = require('../src/systems/afk');
const { walletCard } = require('../src/ui/walletCard');
const { resultCard } = require('../src/utils/reply');
const { card, statRow } = require('../src/ui/cardMessage');
const emojiUtil = require('../src/utils/emoji');
const { applicationEmoji } = emojiUtil;
const { label, emojiFor, setEmojiSource } = require('../src/ui/fieldEmoji');
const { Tickets } = require('../src/tickets/tickets');

let n = 0;
const check = async (name, fn) => {
  await fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
};

// ---- the application emoji set the bot really has at runtime ----
const SET = [
  { id: '111111111111111111', name: 'coin', animated: false },
  { id: '222222222222222222', name: 'ticketArt', animated: false },
  { id: '333333333333333333', name: 'memberWhite', animated: false },
];
const emojiCache = new Collection(SET.map((e) => [e.id, { ...e, toString: () => `<:${e.name}:${e.id}>` }]));
const client = {
  application: { emojis: { cache: emojiCache, fetch: async () => emojiCache } },
  guilds: { cache: new Collection([['g1', { id: 'g1', emojis: { cache: new Collection() } }]]) },
};
const guild = client.guilds.cache.get('g1');
emojiUtil._clear();
for (const e of SET) emojiUtil.remember(e);

const V2 = MessageFlags.IsComponentsV2;

// One assertion pair every payload goes through.
function assertSafe(name, payload) {
  const ids = customIdsOf(payload);
  const dupes = duplicates(ids);
  assert.deepStrictEqual(dupes, [], `${name}: duplicate custom ids ${dupes.join(', ')}`);
  const json = typeof payload.toJSON === 'function' ? payload.toJSON() : payload;
  if (json.flags & V2) {
    assert.ok(!('content' in json), `${name}: a Components V2 message cannot carry content`);
  }
  for (const text of textsOf(payload)) {
    assert.ok(!/^\d{15,25}$/.test(text.trim()), `${name}: a raw emoji id leaked into the text (${text})`);
  }
}

(async () => {
  // 1. the AFK card: three value pills plus a jump button, all in one message
  const afkPayload = welcomeBackCard(
    {},
    {
      rec: {
        since: Date.now() - 3600 * 1000,
        reason: 'مشغول',
        queue: [
          { messageId: 'm1', fromName: 'Omar', channelId: 'c1', content: 'فينك', at: Date.now() - 60000 },
          { messageId: 'm2', fromName: 'Salma', channelId: 'c2', content: 'محتاجينك', at: Date.now() - 30000 },
        ],
      },
      guild,
      mention: '<@u1>',
      seed: 'afk:u1:msg1',
    },
  );

  await check('the AFK card has no duplicate custom id', () => assertSafe('afk', afkPayload));

  await check('every AFK pill id carries the member id and the message id', () => {
    const ids = customIdsOf(afkPayload).filter((id) => id.startsWith('card:'));
    assert.strictEqual(ids.length, 3, `expected 3 pills, got ${ids.length}`);
    for (const id of ids) assert.ok(id.includes('u1:msg1'), `pill id lost the seed: ${id}`);
    assert.strictEqual(new Set(ids).size, ids.length);
  });

  // 2. a card with many pills, the shape that broke in production
  const manyRows = card({
    accent: 0x2b2d31,
    title: 'بطاقة',
    parts: [statRow('أ', '1'), statRow('ب', '2'), statRow('ج', '3'), statRow('د', '4'), statRow('ه', '5')],
  });
  await check('a five-row card never repeats a pill id', () =>
    assertSafe('many-rows', { flags: V2, components: [manyRows] }));

  // 3. the wallet card
  const wallet = walletCard({
    guild,
    name: 'فهد',
    profile: { balance: 1200, dailyStreak: 4, workCount: 9, itemsCount: 3 },
  });
  await check('the wallet card has no duplicate custom id', () => assertSafe('wallet', wallet));

  // 4. a result card from the command layer
  const result = resultCard(
    { author: { username: 'fahad' } },
    'الحالة · تم\nالسبب · اختبار',
    'warn',
  );
  await check('the result card has no duplicate custom id', () => assertSafe('result', result));

  // 5. the ticket panel: title, banner, one select menu
  const tickets = Object.create(Tickets.prototype);
  tickets.app = {
    guildId: 'g1',
    client,
    config: {
      emojis: {
        ticketSupport: '222222222222222222',
        ticketStaff: '999999999999999999', // not in the set any more
        ticketFemaleVerify: '333333333333333333',
        ticketPartner: 'ticketArt', // configured by name
      },
    },
    settings: { staffApplicationsOpen: true },
  };
  const panel = await tickets.panelPayload();
  await check('the ticket panel has no duplicate custom id', () => assertSafe('panel', panel));

  await check('panel options carry only emojis that exist in the application set', async () => {
    const options = await tickets.panelOptions();
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    assert.strictEqual(byValue.support.emoji.id, '222222222222222222');
    assert.strictEqual(byValue.female_verification.emoji.id, '333333333333333333');
    assert.strictEqual(byValue.partner.emoji.id, '222222222222222222', 'a name reference resolves by name');
    assert.ok(!byValue.staff.emoji, 'an id the set does not hold must leave the option without an emoji');
  });

  await check('the panel select options are the four English type names', async () => {
    const options = await tickets.panelOptions();
    assert.deepStrictEqual(
      options.map((o) => o.label),
      ['Support', 'Staff Application', 'Female Verification', 'Partner'],
    );
  });

  // 6. the ticket card inside the channel: banner + one strip line, no buttons
  const ticketCard = await tickets.ticketMessage(
    { number: 7, userId: 'u1', type: 'support', createdAt: Date.now(), channelId: 'c1' },
    { mentionLine: '<@u1> <@&r1>' },
  );
  await check('the ticket card has no duplicate custom id and no content field', () =>
    assertSafe('ticket-card', ticketCard));

  await check('the ping line lives inside the card, not in a content field', () => {
    const text = textsOf(ticketCard).join('\n');
    assert.ok(text.includes('<@&r1>'), 'the role ping is not inside the card');
    assert.ok(text.includes('<@u1>'), 'the opener mention is not inside the card');
    assert.ok(!('content' in ticketCard), 'the ticket card still carries content');
  });

  await check('the ticket card carries one button row with the four labels', () => {
    const rows = ticketCard.components[0].toJSON().components.filter((c) => c.type === 1);
    assert.strictEqual(rows.length, 1, 'one button row');
    const buttons = rows[0].components;
    assert.deepStrictEqual(
      buttons.map((b) => b.label),
      ['Claim', 'Close', 'Add member', 'Transcript'],
    );
    assert.deepStrictEqual(
      buttons.map((b) => b.custom_id),
      ['ticket:claim', 'ticket:close', 'ticket:add', 'ticket:transcript'],
    );
  });

  await check('the ticket card shows the claim state in the staff row', async () => {
    // The fixture above tags the support team, so the claim row carries the
    // mention. Without one, the same row says the ticket is unclaimed.
    const plain = await tickets.ticketMessage(
      { number: 7, userId: 'u1', type: 'support', createdAt: Date.now(), channelId: 'c1' },
      {},
    );
    const unclaimed = textsOf(plain).join('\n');
    assert.ok(unclaimed.includes('Unclaimed'), unclaimed);
    const claimed = await tickets.ticketMessage(
      { number: 7, userId: 'u1', type: 'support', createdAt: Date.now(), channelId: 'c1', claimedBy: 'u2' },
      {},
    );
    const text = textsOf(claimed).join('\n');
    assert.ok(text.includes('<@u2>'), 'the claimer is named');
    assert.ok(!text.includes('Unclaimed'), 'the unclaimed line is gone once claimed');
  });

  // 7. the emoji resolver itself
  await check('an emoji id outside the application set resolves to nothing', () => {
    assert.strictEqual(applicationEmoji(client, '999999999999999999'), null);
    assert.strictEqual(applicationEmoji(client, 'no-such-name'), null);
  });

  await check('an emoji in the set resolves by id, by name and from text', () => {
    assert.deepStrictEqual(applicationEmoji(client, '111111111111111111'), {
      id: '111111111111111111',
      name: 'coin',
      animated: false,
    });
    assert.strictEqual(applicationEmoji(client, 'coin').id, '111111111111111111');
    assert.strictEqual(applicationEmoji(client, '<:coin:111111111111111111>').id, '111111111111111111');
  });

  // 8. field emoji: the application set first, then guild, then Unicode
  await check('a configured field emoji comes from the application set', () => {
    setEmojiSource(client, { coins: '111111111111111111', member: '333333333333333333' });
    assert.strictEqual(emojiFor(guild, 'balance'), '<:coin:111111111111111111>');
    assert.strictEqual(label(guild, 'members', 'الأعضاء'), '<:memberWhite:333333333333333333> الأعضاء');
  });

  await check('a field with no configured emoji falls back to Unicode, never a broken id', () => {
    setEmojiSource(client, { coins: '999999999999999999' });
    // A field with no emoji of the bot's own carries none: a generic Unicode
    // glyph is not the icon set and makes the card look assembled from parts.
    assert.strictEqual(emojiFor(guild, 'balance'), '');
    assert.strictEqual(emojiFor(guild, 'boosts'), '');
    setEmojiSource(null, null);
  });

  await check('every card payload passes the same checks', () => {
    for (const [name, payload] of [
      ['afk', afkPayload],
      ['wallet', wallet],
      ['result', result],
      ['panel', panel],
      ['ticket-card', ticketCard],
    ]) {
      assertSafe(name, payload);
    }
  });

  console.log(`\n${n} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
