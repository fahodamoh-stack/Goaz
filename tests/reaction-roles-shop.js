'use strict';

// Reaction-role panels (src/reactionRoles/rolePanels.js) and shop-owned roles
// (src/systems/shop.js): grants, un-reacts, single/multi mode, restart,
// deleted and renamed roles, owned state, refunds, restore on rejoin.
const { Events } = require('discord.js');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, ROOT } = require('./helpers/mocks');
const { Store } = require('../src/database/store');
const { createApp } = require('../src/app');
const { entries: eventEntries } = require('../src/events/memberAndGuildEvents');

const handler = (name) => eventEntries.filter(([n]) => n === name).map(([, fn]) => fn);
const COLOR = '1563110033372356754'; // a colour-panel role (not on the new panels)
const SHOP_ROLE = '1566541164138594324'; // 5000 coins
const SHOP_ROLE2 = '1565079697614704752'; // 10000 coins
const ADMIN_ROLE = '1576700291892384065'; // privileged: must never be self-assigned

// A reaction object shaped like discord.js's MessageReaction.
function reactionOn(message, emoji, { me = false } = {}) {
  const removed = [];
  return {
    emoji,
    message,
    partial: false,
    me,
    users: {
      async remove(id) {
        removed.push(id);
      },
    },
    removed,
  };
}

function unicode(name) {
  return { id: null, name };
}

async function restart(world) {
  world.store.save();
  const store = new Store(world.dbPath, { debounceMs: 5 });
  const app = createApp({
    client: world.client,
    config: world.config,
    store,
    rootDir: ROOT,
    badwordsFile: world.badwordsFile,
    fetchBuffer: async () => Buffer.from(''),
  });
  return { app, store };
}

test('role panels: create sends a plain-name panel and stores it', async () => {
  const w = createWorld();
  const res = await w.app.rolePanels.create({ channel: w.chat, title: 'Pick a role', mode: 'multi' });
  assert(res.ok);
  const sent = w.sentTo(w.chat.id).pop();
  assert(sent.payload.content.includes('# Pick a role'), 'title in the panel');
  assert(sent.payload.content.includes('React to take the role'), 'hint line');
  assert(!sent.payload.content.includes('<@&'), 'panel never carries role mentions');
  eq(sent.payload.allowedMentions, { parse: [] });
  const stored = w.app.rolePanels.get(res.panel.messageId);
  eq([stored.channelId, stored.mode, stored.entries.length], [w.chat.id, 'multi', 0]);
  eq(w.app.rolePanels.panels().length, 1);
  w.cleanup();
});

test('role panels: add validates the role and the emoji, then reacts on the message', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const { panel } = await w.app.rolePanels.create({ channel: w.chat, mode: 'multi' });
  const panels = w.app.rolePanels;
  const message = w.chat.messageStore.get(panel.messageId);

  const ok = await panels.addEntry(panel.messageId, COLOR, '🎨');
  assert(ok.ok, JSON.stringify(ok));
  eq(message.reactionsAdded, ['🎨'], 'the bot reacts with the entry emoji');
  assert(message.content.includes('**Color 1**'), 'panel shows the role name');
  assert(!message.content.includes('<@&'), 'no role mention');

  const dupRole = await panels.addEntry(panel.messageId, COLOR, '🔥');
  assert(!dupRole.ok && /already on this panel/.test(dupRole.reason), 'one entry per role');
  const dupEmoji = await panels.addEntry(panel.messageId, SHOP_ROLE, '🎨');
  assert(!dupEmoji.ok && /emoji is already used/.test(dupEmoji.reason), 'one entry per emoji');

  const privileged = await panels.addEntry(panel.messageId, ADMIN_ROLE, '🛡');
  assert(!privileged.ok && /protected role/.test(privileged.reason), 'a staff role is never self-assignable');

  const unknown = await panels.addEntry(panel.messageId, SHOP_ROLE, '999999999999999999');
  assert(!unknown.ok && /cannot use that emoji/.test(unknown.reason), 'an unknown custom emoji is refused');

  const customEmoji = Object.keys(w.config.reactionRoles)[0];
  const withCustom = await panels.addEntry(panel.messageId, SHOP_ROLE, `<:x:${w.config.reactionRoles[customEmoji]}>`);
  assert(withCustom.ok, 'a known application emoji is accepted');
  eq(withCustom.panel.entries.length, 2);

  // 20 reactions per message is Discord's ceiling.
  for (let i = 0; i < 18; i += 1) {
    const id = `7000000000000010${String(i).padStart(2, '0')}`;
    w.guild.roles.cache.set(id, { id, name: `Bulk ${i}`, position: 5, managed: false, permissions: { bitfield: 0n } });
    await panels.addEntry(panel.messageId, id, `🎟${i}`);
  }
  const full = await panels.addEntry(panel.messageId, '700000000000000004', '🎯');
  assert(!full.ok && /at most 20/.test(full.reason), 'the panel stops at 20 entries');
  w.cleanup();
});

test('role panels: react grants, un-react removes, other members are independent', async () => {
  const w = createWorld();
  const { panel } = await w.app.rolePanels.create({ channel: w.chat, mode: 'multi' });
  const message = w.chat.messageStore.get(panel.messageId);
  await w.app.rolePanels.addEntry(panel.messageId, COLOR, '🎨');
  await w.app.rolePanels.addEntry(panel.messageId, SHOP_ROLE, '🔥');

  const granted = await w.app.rolePanels.onAdd(reactionOn(message, unicode('🎨')), w.user.user);
  eq([granted.granted, granted.roleId], [true, COLOR]);
  assert(w.user.roles.cache.has(COLOR));

  // Multi mode: a second role is added, the first is kept.
  const second = await w.app.rolePanels.onAdd(reactionOn(message, unicode('🔥')), w.user.user);
  eq(second.granted, true);
  eq(second.removed, []);
  assert(w.user.roles.cache.has(COLOR) && w.user.roles.cache.has(SHOP_ROLE));

  // Un-reacting removes exactly that role.
  const removed = await w.app.rolePanels.onRemove(reactionOn(message, unicode('🎨')), w.user.user);
  eq(removed.removed, [COLOR]);
  assert(!w.user.roles.cache.has(COLOR));
  assert(w.user.roles.cache.has(SHOP_ROLE), 'the other role is untouched');

  // A second member is unaffected by the first one's reactions.
  await w.app.rolePanels.onAdd(reactionOn(message, unicode('🎨')), w.user2.user);
  assert(w.user2.roles.cache.has(COLOR) && !w.user2.roles.cache.has(SHOP_ROLE));

  // Un-reacting a role the member does not hold does nothing.
  const nothing = await w.app.rolePanels.onRemove(reactionOn(message, unicode('🎨')), w.user.user);
  eq(nothing, null);

  // Bots are ignored.
  eq(await w.app.rolePanels.onAdd(reactionOn(message, unicode('🎨')), w.bot.user), null);
  w.cleanup();
});

test('role panels: single mode keeps exactly one role, stray reactions are cleared', async () => {
  const w = createWorld();
  const { panel } = await w.app.rolePanels.create({ channel: w.chat, mode: 'single' });
  const message = w.chat.messageStore.get(panel.messageId);
  await w.app.rolePanels.addEntry(panel.messageId, COLOR, '🎨');
  await w.app.rolePanels.addEntry(panel.messageId, SHOP_ROLE, '🔥');

  await w.app.rolePanels.onAdd(reactionOn(message, unicode('🎨')), w.user.user);
  const swap = await w.app.rolePanels.onAdd(reactionOn(message, unicode('🔥')), w.user.user);
  eq(swap.granted, true);
  eq(swap.removed, [COLOR]);
  assert(w.user.roles.cache.has(SHOP_ROLE) && !w.user.roles.cache.has(COLOR), 'only the new role is held');

  // An emoji that is not on the panel never grants anything and is taken off.
  const stray = reactionOn(message, unicode('🚀'));
  const res = await w.app.rolePanels.onAdd(stray, w.user2.user);
  eq(res, { ignored: true });
  eq(stray.removed, [w.user2.id]);
  assert(w.user2.roleOps.length === 0, 'no role was touched');
  w.cleanup();
});

test('role panels: survive a restart and prune a role deleted while the bot was off', async () => {
  const w = createWorld();
  const { panel } = await w.app.rolePanels.create({ channel: w.chat, mode: 'multi' });
  const message = w.chat.messageStore.get(panel.messageId);
  await w.app.rolePanels.addEntry(panel.messageId, COLOR, '🎨');
  await w.app.rolePanels.addEntry(panel.messageId, SHOP_ROLE, '🔥');

  const { app, store } = await restart(w);
  const restored = app.rolePanels.get(panel.messageId);
  eq(restored.entries.length, 2, 'both entries came back from the store');
  eq(restored.mode, 'multi');

  // The role was deleted while the process was down: the next sync drops it.
  w.guild.roles.cache.delete(COLOR);
  const result = await app.rolePanels.sync(panel.messageId);
  eq(result, 'pruned');
  eq(
    app.rolePanels.get(panel.messageId).entries.map((e) => e.roleId),
    [SHOP_ROLE],
  );
  assert(!message.content.includes('Color 1'), 'the deleted role is gone from the panel text');
  eq(message.edits.length > 0, true);

  // The pruned entry is not granted any more, even with a stale reaction.
  const res = await app.rolePanels.onAdd(reactionOn(message, unicode('🎨')), w.user.user);
  eq(res, { ignored: true });
  assert(!w.user.roles.cache.has(COLOR));

  // A panel whose message is gone is kept and reported, never re-sent.
  message.deleted = true;
  w.chat.messageStore.delete(panel.messageId);
  eq(await app.rolePanels.sync(panel.messageId), 'missing');
  eq(app.rolePanels.get(panel.messageId).missing, true);
  eq(w.sentTo(w.chat.id).length, 1, 'no duplicate panel was sent');
  store.close();
  w.cleanup();
});

test('role panels: a deleted role event prunes every panel using it, a rename refreshes the text', async () => {
  const w = createWorld();
  const first = (await w.app.rolePanels.create({ channel: w.chat, title: 'One', mode: 'multi' })).panel;
  const second = (await w.app.rolePanels.create({ channel: w.chat, title: 'Two', mode: 'multi' })).panel;
  await w.app.rolePanels.addEntry(first.messageId, COLOR, '🎨');
  await w.app.rolePanels.addEntry(second.messageId, COLOR, '🖌');
  await w.app.rolePanels.addEntry(second.messageId, SHOP_ROLE, '🔥');

  const role = w.guild.roles.cache.get(COLOR);
  role.name = 'Colour renamed';
  for (const fn of handler(Events.GuildRoleUpdate)) await fn(w.app, { ...role, name: 'Color 1' }, role);
  const msgTwo = w.chat.messageStore.get(second.messageId);
  assert(msgTwo.content.includes('Colour renamed'), 'the panel picked up the new role name');

  w.guild.roles.cache.delete(COLOR);
  for (const fn of handler(Events.GuildRoleDelete)) await fn(w.app, role);
  eq(w.app.rolePanels.get(first.messageId).entries.length, 0, 'first panel pruned');
  eq(
    w.app.rolePanels.get(second.messageId).entries.map((e) => e.roleId),
    [SHOP_ROLE],
    'second panel pruned',
  );
  w.cleanup();
});

test('role panels: removeEntry drops the reaction and the line; delete removes the message and the record', async () => {
  const w = createWorld();
  const { panel } = await w.app.rolePanels.create({ channel: w.chat, mode: 'multi' });
  const message = w.chat.messageStore.get(panel.messageId);
  await w.app.rolePanels.addEntry(panel.messageId, COLOR, '🎨');
  await w.app.rolePanels.addEntry(panel.messageId, SHOP_ROLE, '🔥');

  const res = await w.app.rolePanels.removeEntry(panel.messageId, COLOR);
  assert(res.ok);
  eq(
    w.app.rolePanels.get(panel.messageId).entries.map((e) => e.roleId),
    [SHOP_ROLE],
  );
  assert(!message.content.includes('Color 1'));

  const gone = await w.app.rolePanels.removePanel(panel.messageId);
  assert(gone.ok);
  eq(message.deleted, true, 'the panel message is deleted');
  eq(w.app.rolePanels.panels().length, 0);
  eq(await w.app.rolePanels.removePanel(panel.messageId), {
    ok: false,
    reason: 'No reaction-role panel found.',
  });
  w.cleanup();
});

test('shop: a purchase is recorded, shown as owned and cannot be bought twice', async () => {
  const w = createWorld();
  w.app.coins.add(w.guild.id, w.user.id, 6000);
  const res = await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  eq([res.ok, res.price, res.balance], [true, 5000, 1000]);
  eq(w.app.shop.purchases(w.guild.id, w.user.id)[SHOP_ROLE].price, 5000);
  eq(w.app.shop.owns(w.guild.id, w.user, SHOP_ROLE), true);

  // The panel shows Owned and the Buy button is disabled.
  const payload = await w.app.shop.pagePayload(w.guild, w.user, 0);
  assert(payload.embeds[0].data.description.includes('Owned'), 'owned item is labelled');
  const buttons = payload.components[0].components.map((b) => b.data);
  const buy = buttons.find((b) => String(b.custom_id).startsWith('shop:buy:'));
  eq(buy, undefined, 'no Buy button on an owned item');
  const owned = buttons.find((b) => String(b.custom_id).startsWith('shop:owned:'));
  eq(owned.disabled, true, 'Owned button is disabled');

  const again = await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  assert(!again.ok && /already own/.test(again.reason));
  eq(w.app.coins.balance(w.guild.id, w.user.id), 1000, 'never charged twice');
  w.cleanup();
});

test('shop: a member who owns the role but lost it gets it back for free', async () => {
  const w = createWorld();
  w.app.coins.add(w.guild.id, w.user.id, 5000);
  await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  w.user.roles.cache.delete(SHOP_ROLE); // a moderator took it off
  eq(w.app.coins.balance(w.guild.id, w.user.id), 0);

  const res = await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  eq([res.ok, res.restored, res.price], [true, true, 0]);
  assert(w.user.roles.cache.has(SHOP_ROLE), 'role granted again');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 0, 'no second charge');

  // And on rejoin: the GuildMemberAdd handler restores it.
  w.user.roles.cache.delete(SHOP_ROLE);
  const joins = handler(Events.GuildMemberAdd);
  for (const fn of joins) await fn(w.app, w.user);
  assert(w.user.roles.cache.has(SHOP_ROLE), 'restored on rejoin');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 0);
  w.cleanup();
});

test('shop: refund takes the role back and pays the purchase price', async () => {
  const w = createWorld();
  w.app.coins.add(w.guild.id, w.user.id, 12000);
  await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  w.app.shop.setPrice(SHOP_ROLE, 9999); // price changed after the purchase
  eq(w.app.coins.balance(w.guild.id, w.user.id), 7000);

  const res = await w.app.shop.refund(w.guild, w.user, SHOP_ROLE);
  eq([res.ok, res.refunded, res.balance], [true, 5000, 12000], 'refunded what was paid, not the new price');
  assert(!w.user.roles.cache.has(SHOP_ROLE), 'role removed');
  eq(w.app.coins.inventory(w.guild.id, w.user.id), [], 'inventory cleared');
  eq(w.app.shop.purchases(w.guild.id, w.user.id), {}, 'purchase record cleared');
  eq(w.app.shop.owns(w.guild.id, w.user, SHOP_ROLE), false);

  const again = await w.app.shop.refund(w.guild, w.user, SHOP_ROLE);
  assert(!again.ok && /does not own/.test(again.reason), 'a second refund is refused');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 12000, 'no double refund');
  w.cleanup();
});

test('shop: a deleted role is pruned from the catalogue, the inventory and the owned state', async () => {
  const w = createWorld();
  w.app.coins.add(w.guild.id, w.user.id, 6000);
  await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  const role = w.guild.roles.cache.get(SHOP_ROLE);
  w.guild.roles.cache.delete(SHOP_ROLE);
  w.user.roles.cache.delete(SHOP_ROLE);

  for (const fn of handler(Events.GuildRoleDelete)) await fn(w.app, role);
  eq(w.app.shop.find(SHOP_ROLE), undefined, 'the dead item is out of the shop');
  eq(w.app.coins.inventory(w.guild.id, w.user.id), [], 'the owned entry is gone');
  eq(w.app.shop.purchases(w.guild.id, w.user.id), {}, 'the purchase record is gone');
  eq(w.app.shop.items().length, 4);

  const refund = await w.app.shop.refund(w.guild, w.user, SHOP_ROLE);
  assert(!refund.ok && /does not own/.test(refund.reason), 'nothing left to refund');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 1000, 'no phantom refund');

  // The rest of the catalogue still works.
  const other = await w.app.shop.buy(w.guild, w.user, SHOP_ROLE2);
  assert(!other.ok, 'insufficient coins, not a crash');
  w.cleanup();
});

test('slash + prefix wiring: /reactionroles, .rr and /shop refund reach the same code', async () => {
  const w = createWorld();
  const { handlers } = require('../src/slash/index');
  const { handleCommand } = require('../src/commands');

  // /reactionroles create (role manager), then add a role by emoji.
  const create = w.interaction('chat', {
    commandName: 'reactionroles',
    member: w.admin,
    channel: w.chat,
    options: { sub: 'create', title: 'Self roles' },
  });
  await handlers.reactionroles(w.app, create);
  const created = create.last();
  assert(created.content.includes('Panel sent'), created.content);
  const messageId = w.app.rolePanels.panels()[0].messageId;

  const add = w.interaction('chat', {
    commandName: 'reactionroles',
    member: w.admin,
    options: { sub: 'add', role: w.guild.roles.cache.get(COLOR), emoji: '🎨' },
  });
  await handlers.reactionroles(w.app, add);
  assert(add.last().content.includes('Added'), add.last().content);
  eq(
    w.app.rolePanels.get(messageId).entries.map((e) => e.roleId),
    [COLOR],
  );

  // A plain member cannot build panels.
  const denied = w.interaction('chat', { commandName: 'reactionroles', member: w.user, options: { sub: 'list' } });
  await handlers.reactionroles(w.app, denied);
  eq(denied.last().content, "You don't have permission!");

  // .rr creates a panel through the prefix command.
  const before = w.app.rolePanels.panels().length;
  const msg = w.say(w.admin, w.chat, '.rr');
  await handleCommand(w.app, msg);
  eq(w.app.rolePanels.panels().length, before + 1, '.rr sends a panel');

  // /shop refund pays the member back through the slash handler.
  w.app.coins.add(w.guild.id, w.user.id, 5000);
  await w.app.shop.buy(w.guild, w.user, SHOP_ROLE);
  const refund = w.interaction('chat', {
    commandName: 'shop',
    member: w.admin,
    options: { sub: 'refund', role: w.guild.roles.cache.get(SHOP_ROLE), user: w.user.user },
  });
  await handlers.shop(w.app, refund);
  assert(refund.last().content.includes('Refunded'), refund.last().content);
  eq(w.app.coins.balance(w.guild.id, w.user.id), 5000);
  eq(w.app.coins.inventory(w.guild.id, w.user.id), []);
  w.cleanup();
});

run('reaction roles + shop roles');
