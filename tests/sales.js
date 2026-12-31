'use strict';

// "I want to buy": the request reaches the owner as a DM, or waits in the store
// until it can. Nothing is lost when he is offline.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Store } = require('../src/database/store');
const { Sales, OFFERS } = require('../src/licensing/sales');

const OWNER_ID = '1093503191951347783';
const BUYER_ID = '700000000000000001';
const GUILD_ID = '700000000000000002';

function fakeClient({ fail = false } = {}) {
  const sent = [];
  return {
    sent,
    users: {
      async fetch(id) {
        return {
          id,
          async send(payload) {
            if (fail) throw new Error('Cannot send messages to this user');
            sent.push({ to: id, payload });
            return { id: `msg-${sent.length}` };
          },
        };
      },
    },
  };
}

function makeWorld({ fail = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-sales-'));
  const store = new Store(path.join(dir, 'db.json'), { debounceMs: 1, backups: false });
  const client = fakeClient({ fail });
  let clock = 1_800_000_000_000;
  const app = {
    store,
    client,
    config: { licensing: { ownerIds: [OWNER_ID] } },
    licensing: { ownerIds: [OWNER_ID] },
  };
  const sales = new Sales(app, { now: () => clock });
  return {
    dir,
    store,
    client,
    app,
    sales,
    advance(ms) {
      clock += ms;
    },
    reopen() {
      // A restart: same database, a new process.
      const next = new Sales(app, { now: () => clock });
      return next;
    },
    cleanup() {
      sales.stop();
      store.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const buyer = (id = BUYER_ID) => ({ id, username: 'buyer' });

function fakeInteraction(user = buyer()) {
  const replies = [];
  const interaction = {
    user,
    guild: { id: GUILD_ID, name: 'Buyer Server' },
    guildId: GUILD_ID,
    replied: false,
    async reply(payload) {
      replies.push(payload);
      interaction.replied = true;
      return payload;
    },
    last() {
      return replies[replies.length - 1];
    },
  };
  return interaction;
}

const embedText = (payload) => JSON.stringify((payload.embeds || []).map((e) => e.toJSON()));

test('a buy request reaches the owner with who, which server and which plan', async () => {
  const world = makeWorld();
  try {
    const result = await world.sales.request({
      userId: BUYER_ID,
      username: 'buyer',
      guildId: GUILD_ID,
      guildName: 'Buyer Server',
      plan: 'pro',
    });
    eq(result.ok, true);
    eq(result.delivered, true);
    eq(result.lead.status, 'sent');

    eq(world.client.sent.length, 1);
    const dm = world.client.sent[0];
    eq(dm.to, OWNER_ID);
    const text = dm.payload.content;
    assert(text.includes(`<@${BUYER_ID}>`), 'the buyer is named');
    assert(text.includes(GUILD_ID), 'the server is named');
    assert(text.includes('Buyer Server'), 'the server name is there');
    assert(text.includes('Pro'), 'the plan is named');
    assert(text.includes('$5'), 'the price is there');
    assert(text.includes('will contact them'), 'the owner is told the buyer expects a reply');
    eq(dm.payload.allowedMentions.parse, [], 'no ping spam in the DM');
  } finally {
    world.cleanup();
  }
});

test('the whole bot at $45 is an offer too', async () => {
  const world = makeWorld();
  try {
    eq(OFFERS.bot.price, '$45 once');
    const result = await world.sales.request({ userId: BUYER_ID, username: 'buyer', guildId: GUILD_ID, plan: 'bot' });
    eq(result.ok, true);
    assert(world.client.sent[0].payload.content.includes('$45'), 'the one-time price is in the DM');
    eq((await world.sales.request({ userId: BUYER_ID, plan: 'gold' })).reason, 'bad-plan');
  } finally {
    world.cleanup();
  }
});

test('an owner who is offline does not lose the request: it waits and is sent later', async () => {
  const world = makeWorld({ fail: true });
  try {
    const result = await world.sales.request({
      userId: BUYER_ID,
      username: 'buyer',
      guildId: GUILD_ID,
      guildName: 'Buyer Server',
      plan: 'pro',
    });
    eq(result.ok, true);
    eq(result.delivered, false, 'the DM did not go through');
    const lead = result.lead;
    eq(lead.status, 'pending');
    eq(lead.attempts, 1);
    assert(lead.lastError.includes('Cannot send'), 'the reason is kept');

    // The owner is reachable again.
    world.app.client = fakeClient();
    const flushed = await world.sales.flush();
    eq(flushed.sent, 1);
    eq(flushed.pending, 0);
    eq(world.app.client.sent.length, 1);
    eq(world.sales.list()[0].status, 'sent');
  } finally {
    world.cleanup();
  }
});

test('the queue survives a restart', async () => {
  const world = makeWorld({ fail: true });
  try {
    await world.sales.request({ userId: BUYER_ID, username: 'buyer', guildId: GUILD_ID, plan: 'pro' });
    eq(world.sales.list()[0].status, 'pending');

    world.app.client = fakeClient();
    const restarted = world.reopen();
    eq(restarted.list().length, 1, 'the lead is still in the database');
    const started = await restarted.start();
    eq(started.sent, 1);
    eq(restarted.list()[0].status, 'sent');
    restarted.stop();
  } finally {
    world.cleanup();
  }
});

test('the same person cannot flood the owner with requests', async () => {
  const world = makeWorld();
  try {
    eq((await world.sales.request({ userId: BUYER_ID, plan: 'pro' })).ok, true);
    const again = await world.sales.request({ userId: BUYER_ID, plan: 'pro' });
    eq(again.ok, false);
    eq(again.reason, 'too-soon');
    assert(again.retryAfterMs > 0);
    eq(world.sales.list().length, 1);

    world.advance(11 * 60 * 1000);
    eq((await world.sales.request({ userId: BUYER_ID, plan: 'pro' })).ok, true);
    eq(world.sales.list().length, 2);
  } finally {
    world.cleanup();
  }
});

test('the buyer gets an answer: request sent, and queued when the owner is away', async () => {
  const world = makeWorld();
  try {
    const interaction = fakeInteraction();
    await world.sales.handleBuyInteraction(world.app, interaction, 'pro');
    const text = embedText(interaction.last());
    assert(text.includes('Pro'), text);
    assert(text.includes('contact you here on Discord'), text);
    assert(!text.includes('queued'), 'the owner was reachable, so nothing is queued');

    const offline = makeWorld({ fail: true });
    try {
      const second = fakeInteraction(buyer('700000000000000009'));
      await offline.sales.handleBuyInteraction(offline.app, second, 'bot');
      assert(embedText(second.last()).includes('queued'), 'the buyer is told it is queued');
    } finally {
      offline.cleanup();
    }
  } finally {
    world.cleanup();
  }
});

run('sales');
