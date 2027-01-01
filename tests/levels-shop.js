'use strict';

// Level system + shop: the rebuilt surfaces.
//   node tests/levels-shop.js
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { Store } = require('../src/database/store');
const { handleCommand } = require('../src/commands');
const { handleSlash, handleShopComponent } = require('../src/slash');

function lastCard(w, channelId) {
  const sent = w.sentTo(channelId || w.chat.id);
  const withEmbed = [...sent].reverse().find((entry) => entry.payload?.embeds?.length);
  return withEmbed ? withEmbed.payload.embeds[0].toJSON() : null;
}

// ----- curve and records ---------------------------------------------------

test('curve: one documented formula drives every level, and legacy records keep their level', () => {
  const w = createWorld();
  const math = w.app.levels.math;
  const scale = w.config.levelSystem.curve.scale;
  for (const lv of [1, 3, 10, 25, 50, 100]) {
    eq(math.xpForLevel(lv), Math.round((scale * lv * (lv + 1)) / 1), `formula at level ${lv}`);
    eq(math.levelFromXp(math.xpForLevel(lv)), lv, `inverse at level ${lv}`);
  }
  // A v1 record counted messages; its level must survive the curve change.
  w.store.setPath(`levels.${w.guild.id}.${w.user.id}`, {
    messages: 5000,
    xp: 15000,
    level: 25,
    rewardsGiven: ['level:1'],
  });
  const rec = w.app.levels.user(w.guild.id, w.user.id);
  eq(rec.level, 25, 'the stored level is kept');
  eq(rec.xp, math.xpForLevel(25), 'the XP baseline moves up to that level');
  eq(rec.curve, 2, 'the record is marked migrated once');
  eq(math.levelFromXp(rec.xp), 25);
  w.cleanup();
});

test('text XP: the configured rate and cooldown are the only way XP grows', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const t0 = 2_000_000;
  const msg = w.say(w.user, w.chat, 'a real sentence');
  await levels.handleText(msg, t0);
  eq(levels.user(w.guild.id, w.user.id).xp, w.config.levelSystem.textXpPerMessage);
  await levels.handleText(msg, t0 + (w.config.levelSystem.textCooldownSeconds * 1000 - 1));
  eq(
    levels.user(w.guild.id, w.user.id).xp,
    w.config.levelSystem.textXpPerMessage,
    'inside the cooldown nothing counts',
  );
  await levels.handleText(msg, t0 + w.config.levelSystem.textCooldownSeconds * 1000);
  eq(levels.user(w.guild.id, w.user.id).xp, 2 * w.config.levelSystem.textXpPerMessage, 'the next message counts');
  // A custom rate from the settings overlay is used, not the config default.
  w.store.setPath('settings.levelSystem', { textXpPerMessage: 10 });
  w.app.levels.math = require('../src/systems/levelMath').makeMath(w.app.settings.levelSystem);
  const t1 = t0 + 10 * 60 * 1000;
  await levels.handleText(msg, t1);
  eq(levels.user(w.guild.id, w.user.id).xp, 2 * 3 + 10, 'the new rate applies immediately');
  w.cleanup();
});

test('voice XP: alone earns nothing, company pays whole minutes, and the cooldown holds', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const st = (member, channelId) => ({ member, guild: w.guild, channelId });
  const rate = w.config.levelSystem.voiceXpPerMinute;
  const t0 = 9_000_000;

  levels.handleVoiceState(st(w.user, null), st(w.user, 'a'), t0);
  levels.handleVoiceState(st(w.user, 'a'), st(w.user, null), t0 + 10 * 60_000);
  eq(levels.user(w.guild.id, w.user.id).xp, 0, 'ten minutes alone earn nothing');

  levels.handleVoiceState(st(w.user, null), st(w.user, 'a'), t0);
  levels.handleVoiceState(st(w.user2, null), st(w.user2, 'a'), t0 + 500);
  levels.handleVoiceState(st(w.user, 'a'), st(w.user, null), t0 + 5 * 60_000);
  const rec = levels.user(w.guild.id, w.user.id);
  eq(rec.xp, 4 * rate, '299 shared seconds pay four whole minutes');
  // The per-user cooldown stops a second award inside the same window.
  const before = rec.xp;
  levels.voiceJoin(w.guild.id, w.user.id, t0, 'a');
  levels.voiceJoin(w.guild.id, w.user2.id, t0, 'a');
  levels.flushVoice(t0 + 5 * 60_000 + 2_000);
  eq(levels.user(w.guild.id, w.user.id).xp, before, 'no award inside the voice cooldown');
  w.cleanup();
});

// ----- role ladder ---------------------------------------------------------

test('ladder: highest role only, a deleted role never demotes, and a config edit takes the old role back', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const roles = w.config.levelSystem.levelRoles;
  const setLevel = (level) => {
    const rec = levels.user(w.guild.id, w.user.id);
    rec.xp = levels.math.xpForLevel(level);
    return levels.applyLevelRewards(w.guild, w.user);
  };
  await setLevel(1);
  assert(w.user.roles.cache.has(roles['1']), 'level 1 role granted');
  await setLevel(10);
  assert(w.user.roles.cache.has(roles['10']) && !w.user.roles.cache.has(roles['1']), 'only the highest rung is held');

  // The level 25 role is deleted from the guild: the member keeps level 10.
  w.guild.roles.cache.delete(roles['25']);
  const blocked = await setLevel(25);
  eq(blocked.roleBlocked, 'missing-role');
  assert(w.user.roles.cache.has(roles['10']), 'a missing role never demotes the member');

  // Config edit: the level 25 rung now points at another role.
  const replacement = '700000000000000004';
  w.config.levelSystem.levelRoles['25'] = replacement;
  w.guild.roles.cache.set(replacement, { id: replacement, name: 'New25', position: 12, permissions: { bitfield: 0n } });
  w.app.levels.math = require('../src/systems/levelMath').makeMath(w.app.settings.levelSystem);
  await setLevel(25);
  assert(w.user.roles.cache.has(replacement), 'the new rung is granted');
  assert(!w.user.roles.cache.has(roles['10']), 'the old rung is taken back after the config edit');
  w.cleanup();
});

test('ladder: a restart re-applies the roles, a rejoin restores them, and the top of the ladder is stable', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const roles = w.config.levelSystem.levelRoles;
  const rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(50);
  rec.level = 50;
  levels.save(w.guild.id, w.user.id, rec);
  // Simulate a manual edit while the bot was down: the role is gone.
  w.user.roles.cache.delete(roles['50']);
  const r = await levels.reconcileGuild(w.guild);
  eq([r.checked, r.granted], [1, 1], 'startup reconcile restores the role');
  assert(w.user.roles.cache.has(roles['50']));

  // Leave and rejoin: the same roles come back.
  w.user.roles.cache.delete(roles['50']);
  await levels.reconcileMember(w.user);
  assert(w.user.roles.cache.has(roles['50']), 'rejoin restores the ladder role');

  // Top of the ladder: no crash, no extra role, progress is MAX.
  rec.xp = levels.math.xpForLevel(levels.math.maxLevel) + 999999;
  const top = await levels.applyLevelRewards(w.guild, w.user);
  eq([top.level, top.progress.isMax], [levels.math.maxLevel, true]);
  assert(w.user.roles.cache.has(w.config.roles.max), 'MAX role granted at the top');
  eq(levels.math.progress(rec.xp).next, 0, 'no next level at the top');
  w.cleanup();
});

// ----- commands ------------------------------------------------------------

test('.level shows your own card and another member’s, in the house shape', async () => {
  const w = createWorld();
  const rec = w.app.levels.user(w.guild.id, w.user.id);
  rec.xp = w.app.levels.math.xpForLevel(3);
  const msg = w.say(w.user, w.chat, '.level');
  await handleCommand(w.app, msg);
  const card = lastCard(w);
  eq(card.title, '**level**');
  eq(card.fields.length, 1, 'one quoted body');
  assert(!card.footer, 'no footer');
  assert(card.fields[0].value.includes('**level** · 3'), card.fields[0].value);
  assert(card.fields[0].value.includes('**next**'), 'shows the next-level XP');
  const other = w.say(w.user2, w.chat, `.level <@${w.user.id}>`);
  await handleCommand(w.app, other);
  assert(lastCard(w).fields[0].value.includes(`<@${w.user.id}>`), 'shows the picked member');
  w.cleanup();
});

test('.top shows the XP leaderboard; .xp add/set/reset is the admin path and is permission-gated', async () => {
  const w = createWorld();
  w.config.cooldowns.setup = 0; // the test runs three admin commands back to back
  w.store.setPath(`levels.${w.guild.id}.${w.user.id}`, { xp: 500, level: 3 });
  w.store.setPath(`levels.${w.guild.id}.${w.user2.id}`, { xp: 900, level: 4 });
  // .top is rank-room only (existing rule).
  const inRankRoom = w.say(w.user, w.ch('rankRoom'), '.top');
  await handleCommand(w.app, inRankRoom);
  const board = lastCard(w, w.config.channels.rankRoom);
  eq(board.title, 'top chat XP');
  const boardText = board.fields[0].value;
  assert(boardText.indexOf('XP 900') < boardText.indexOf('XP 500'), 'highest XP first');
  assert(boardText.indexOf('#1') < boardText.indexOf('#2'), 'the leader is first');

  // A regular member cannot use the admin path.
  await handleCommand(w.app, w.say(w.user, w.chat, `.xp add <@${w.user2.id}> 100`));
  assert(
    w.sentTo(w.chat.id).some((entry) => /permission/i.test(entry.payload?.content || '')),
    'a regular member is denied',
  );

  // A level manager can add, set and reset.
  const manager = w.makeMember('100000000000000010', {
    name: 'LevelManager',
    roleIds: [w.config.permissions.coinsManagerRole],
  });
  await handleCommand(w.app, w.say(manager, w.chat, `.xp add <@${w.user.id}> 100`));
  eq(w.app.levels.user(w.guild.id, w.user.id).xp, 600, 'XP added');
  await handleCommand(w.app, w.say(manager, w.chat, `.xp set <@${w.user.id}> 10`));
  eq(w.app.levels.user(w.guild.id, w.user.id).level, 10, 'level set');
  assert(w.user.roles.cache.has(w.config.levelSystem.levelRoles['10']), 'the ladder role follows the set level');
  await handleCommand(w.app, w.say(manager, w.chat, `.xp reset <@${w.user.id}>`));
  eq(w.app.levels.user(w.guild.id, w.user.id).level, 0, 'progress reset');
  assert(!w.user.roles.cache.has(w.config.levelSystem.levelRoles['10']), 'level roles taken back on reset');
  w.cleanup();
});

test('/level me and /level grant work through the slash handlers', async () => {
  const w = createWorld();
  const me = w.interaction('chat', { commandName: 'level', member: w.user, options: { sub: 'me' } });
  await handleSlash(w.app, me);
  const reply = me.last();
  eq(reply.embeds[0].toJSON().title, '**level**');

  const manager = w.makeMember('100000000000000011', {
    name: 'LevelManager2',
    roleIds: [w.config.permissions.coinsManagerRole],
  });
  const grant = w.interaction('chat', {
    commandName: 'level',
    member: manager,
    options: { sub: 'grant', user: w.user.user, amount: 100 },
  });
  await handleSlash(w.app, grant);
  eq(w.app.levels.user(w.guild.id, w.user.id).xp, 100, 'grant went through');

  const denied = w.interaction('chat', {
    commandName: 'level',
    member: w.user,
    options: { sub: 'grant', user: w.user2.user, amount: 100 },
  });
  await handleSlash(w.app, denied);
  assert(/permission/i.test(denied.last().content || ''), 'a regular member cannot grant');
  w.cleanup();
});

// ----- shop ----------------------------------------------------------------

test('shop: categories, sections, prices and stock are one catalogue with no code edits', async () => {
  const w = createWorld();
  const shop = w.app.shop;
  const added = shop.addItem({
    name: 'Lucky Box',
    kind: 'consumable',
    price: 250,
    category: 'extras',
    stock: 2,
    limit: 1,
  });
  assert(added.ok, added.reason);
  eq(added.item.category, 'extras');
  eq(added.item.stock, 2);
  eq(added.item.limit, 1);
  const sections = shop.categories();
  eq(
    sections.map((s) => s.key),
    ['roles', 'extras'],
    'sections follow the configured order',
  );
  eq(sections[1].items.length, 1);
  const payload = shop.categoryPayload(w.guild, w.user, 'extras');
  const cardJson = JSON.stringify(payload.components.map((c) => c.toJSON()));
  assert(/## .*extras/.test(cardJson), 'each section has its own card');
  assert(!payload.files || !payload.files.length, 'a section card carries no attachment');
  assert(cardJson.includes('**Lucky Box**') && cardJson.includes('250 coins'), 'the item line carries its name and price');
  assert(cardJson.includes('2 left'), 'stock is shown');
  assert(cardJson.includes('limit 1 per member'), 'the limit is shown');
  // Admin edit/restock/remove all work from data, not code.
  eq(shop.updateItem(added.item.id, { price: 300 }).price, 300);
  eq(shop.restock(added.item.id, 3).stock, 5);
  eq(shop.setStock(added.item.id, 0).stock, 0);
  assert(shop.removeItem(added.item.id), 'removed');
  eq(shop.items().length, 5);
  w.cleanup();
});

test('shop: stock, per-user limit and a clear message when the member lacks funds', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  const g = w.guild.id;
  const box = shop.addItem({ name: 'Snack', kind: 'consumable', price: 100, stock: 1 }).item;
  coins.add(g, w.user.id, 50);
  const poor = await shop.buy(w.guild, w.user, box.id);
  eq([poor.ok, poor.code, poor.shortfall], [false, 'insufficient-funds', 50]);
  assert(/need \*\*50\*\* more coins/.test(poor.reason), poor.reason);
  eq(coins.balance(g, w.user.id), 50, 'nothing was taken');

  coins.add(g, w.user.id, 1000);
  const first = await shop.buy(w.guild, w.user, box.id);
  eq([first.ok, first.qty], [true, 1]);
  const soldOut = await shop.buy(w.guild, w.user, box.id);
  eq([soldOut.ok, soldOut.code], [false, 'blocked']);
  assert(/out of stock/.test(soldOut.reason), soldOut.reason);
  eq(coins.balance(g, w.user.id), 950, 'only the successful purchase was charged');

  const limited = shop.addItem({ name: 'Perk', kind: 'consumable', price: 10, limit: 2 }).item;
  await shop.buy(w.guild, w.user, limited.id);
  await shop.buy(w.guild, w.user, limited.id);
  const third = await shop.buy(w.guild, w.user, limited.id);
  eq(third.ok, false);
  assert(/limit is 2/.test(third.reason), third.reason);
  w.cleanup();
});

test('shop: a consumable lands in the inventory and can be opened; a role item grants its role', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  const g = w.guild.id;
  coins.add(g, w.user.id, 5000);
  const box = shop.addItem({
    name: 'Coin Box',
    kind: 'consumable',
    price: 100,
    effect: { type: 'coins', amount: 250 },
  }).item;
  await shop.buy(w.guild, w.user, box.id);
  await shop.buy(w.guild, w.user, box.id);
  const inventory = shop.inventory(g, w.user.id);
  eq(inventory.length, 1);
  eq([inventory[0].itemId, inventory[0].qty], [box.id, 2]);
  const invJson = JSON.stringify(shop.inventoryPayload(w.guild, w.user).components.map((c) => c.toJSON()));
  assert(/## .*Inventory/.test(invJson), 'the inventory card title');
  assert(invJson.includes('**Coin Box**'), 'the item is named in its own row');
  assert(invJson.includes('"label":"× 2"'), 'its count sits in the row pill');
  const before = coins.balance(g, w.user.id);
  const used = await shop.useItem(w.guild, w.user, box.id);
  eq([used.ok, used.coins, used.qty], [true, 250, 1]);
  eq(coins.balance(g, w.user.id), before + 250, 'the effect lands in the wallet');

  const roleItem = shop.items().find((item) => item.kind === 'role');
  const bought = await shop.buy(w.guild, w.user, roleItem.id);
  eq(bought.ok, true);
  assert(w.user.roles.cache.has(roleItem.roleId), 'the role item grants its role');
  w.cleanup();
});

test('shop: purchases are atomic — one charge per click, no negative balance, no lost role', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  const g = w.guild.id;
  coins.add(g, w.user.id, 10000);
  const item = shop.items().find((it) => it.kind === 'role' && it.roleId !== '1565079697614704752');

  // Two clicks at once: one charge, one rejection.
  const [a, b] = await Promise.all([shop.buy(w.guild, w.user, item.id), shop.buy(w.guild, w.user, item.id)]);
  eq([a, b].filter((r) => r.ok).length, 1, JSON.stringify([a, b]));
  eq(coins.balance(g, w.user.id), 10000 - item.price, 'charged exactly once');

  // Two different items at once: both may succeed, the wallet never goes below zero.
  const cheap = shop.addItem({ name: 'Token', kind: 'consumable', price: 9000 }).item;
  coins.set(g, w.user2.id, 9000);
  const [x, y] = await Promise.all([shop.buy(w.guild, w.user2, cheap.id), shop.buy(w.guild, w.user2, item.id)]);
  eq([x, y].filter((r) => r.ok).length, 1, 'the wallet can only pay for one of them');
  assert(coins.balance(g, w.user2.id) >= 0, 'the balance never goes negative');

  // A failed role grant leaves no role behind and refunds every coin.
  w.roleFail.add('1565025879644446760');
  coins.add(g, w.user.id, 20000);
  const before = coins.balance(g, w.user.id);
  const failed = await shop.buy(w.guild, w.user, '1565025879644446760');
  eq([failed.ok, failed.refunded], [false, true]);
  eq(coins.balance(g, w.user.id), before, 'refunded in full');
  assert(!w.user.roles.cache.has('1565025879644446760'), 'no role left behind');
  eq(shop.purchaseCount(g, w.user.id, '1565025879644446760'), 0, 'no purchase recorded');
  w.cleanup();
});

test('shop components: the panel button, the section picker, the buy button and the inventory', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  coins.add(w.guild.id, w.user.id, 6000);
  const panel = await shop.panelPayload(w.guild);
  const panelJson = JSON.stringify(panel.components.map((c) => c.toJSON()));
  assert(/## .*Shop/.test(panelJson), 'the panel carries the Arabic title block');
  assert(!panel.files || !panel.files.length, 'the panel carries no attachment');
  assert(panelJson.includes('coins'), 'the panel lists the items with their prices');
  eq(panelJson.includes('"custom_id":"shop:open"'), true, 'the panel carries its way in');

  const open = w.interaction('button', { customId: 'shop:open', member: w.user });
  await handleShopComponent(w.app, open);
  assert(
    /## .*roles/.test(JSON.stringify(open.last().components.map((c) => c.toJSON()))),
    'the panel opens on the first section',
  );

  const item = shop.items().find((it) => it.kind === 'role' && it.price <= 6000);
  const buy = w.interaction('button', { customId: `shop:buy:${item.id}`, member: w.user });
  await handleShopComponent(w.app, buy);
  const bought = buy.last().embeds[0].toJSON();
  eq(bought.title, '**purchased**');
  assert(bought.fields[0].value.includes('coins'), bought.fields[0].value);
  assert(w.user.roles.cache.has(item.roleId));

  const inv = w.interaction('button', { customId: 'shop:inv', member: w.user });
  await handleShopComponent(w.app, inv);
  assert(
    /## .*Inventory/.test(JSON.stringify(inv.last().components.map((c) => c.toJSON()))),
    'the inventory button answers with the inventory card',
  );
  w.cleanup();
});

test('/shop add, edit, restock and remove run from Discord with no code edit', async () => {
  const w = createWorld();
  const manager = w.makeMember('100000000000000012', {
    name: 'ShopManager',
    roleIds: [w.config.permissions.shopManagerRole],
  });
  const role = w.guild.roles.cache.get('700000000000000004');
  const add = w.interaction('chat', {
    commandName: 'shop',
    member: manager,
    options: { sub: 'add', name: 'Vip Room', price: 1234, role, category: 'extras', stock: 3, limit: 1 },
  });
  await handleSlash(w.app, add);
  const item = w.app.shop.resolve('Vip Room');
  assert(item, 'the item was added');
  eq([item.kind, item.price, item.category, item.stock, item.limit], ['role', 1234, 'extras', 3, 1]);
  assert(item.roleId === role.id);

  const edit = w.interaction('chat', {
    commandName: 'shop',
    member: manager,
    options: { sub: 'edit', item: item.id, price: 1500 },
  });
  await handleSlash(w.app, edit);
  eq(w.app.shop.find(item.id).price, 1500);

  const restock = w.interaction('chat', {
    commandName: 'shop',
    member: manager,
    options: { sub: 'restock', item: item.id, amount: 2 },
  });
  await handleSlash(w.app, restock);
  eq(w.app.shop.find(item.id).stock, 5);

  const denied = w.interaction('chat', {
    commandName: 'shop',
    member: w.user,
    options: { sub: 'remove', item: item.id },
  });
  await handleSlash(w.app, denied);
  assert(/permission/i.test(denied.last().content || ''), 'a regular member cannot remove items');

  const remove = w.interaction('chat', {
    commandName: 'shop',
    member: manager,
    options: { sub: 'remove', item: item.id },
  });
  await handleSlash(w.app, remove);
  eq(w.app.shop.find(item.id), null, 'removed');
  w.cleanup();
});

test('data: the migrated catalogue and inventory survive a restart', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  coins.add(w.guild.id, w.user.id, 300);
  const box = shop.addItem({ name: 'Survivor Box', kind: 'consumable', price: 100 }).item;
  await shop.buy(w.guild, w.user, box.id);
  w.store.flush();
  const reloaded = new Store(w.dbPath);
  eq(reloaded.getPath(`shopInv.${w.guild.id}.${w.user.id}.${box.id}.qty`), 1);
  eq(reloaded.getPath('meta.shopSchema'), 2);
  const items = reloaded.getPath('shopItems', []);
  assert(
    items.every((it) => it && typeof it.id === 'string' && it.kind),
    'every stored row is in the current shape',
  );
  w.cleanup();
});

run('levels + shop');
