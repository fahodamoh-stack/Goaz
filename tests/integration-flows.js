'use strict';

/* Offline integration tests with lightweight Discord mocks. */

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { config } = require('../src/utils/config');
const { db, DEFAULTS } = require('../src/database/store');

// Never let mocked panel/ticket writes touch the real data/milan-db.json.
db.file = path.join(os.tmpdir(), `milan-integration-${Date.now()}.json`);
db.data = JSON.parse(JSON.stringify(DEFAULTS));
const { handleSelect, handleButton, handleModal, getTicket } = require('../src/tickets/tickets');
const { handleMessage, registry } = require('../src/commands');
const { resolveTarget } = require('../src/utils/resolve');
const { handleReaction } = require('../src/reactionRoles/roles');
const { cooldowns } = require('../src/utils/cooldowns');

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL  ${name}: ${err.stack || err.message}`);
  }
}

function member(id, options = {}) {
  const roles = new Map();
  if (options.admin) roles.set(config.roles.admin, { id: config.roles.admin });
  if (options.staff) roles.set(config.roles.support, { id: config.roles.support });
  return {
    id,
    user: {
      id,
      username: options.username || 'milan',
      tag: `${options.username || 'milan'}#0001`,
      displayAvatarURL: () => 'https://example.com/avatar.png',
    },
    roles: { cache: roles },
    permissions: { has: () => Boolean(options.admin) },
  };
}

function discordCache(entries = []) {
  const cache = new Map(entries);
  cache.some = (fn) => [...cache.values()].some(fn);
  cache.find = (fn) => [...cache.values()].find(fn);
  return cache;
}

function makeEnvironment() {
  const sent = [];
  const overwrites = [];
  const edits = [];
  const deleted = [];
  const logMessages = [];

  const ticketMessage = {
    id: 'msg-ticket',
    edit: async (payload) => { edits.push(payload); return ticketMessage; },
  };
  const ticketChannel = {
    id: 'chan-ticket',
    name: 'milan',
    parentId: config.channels.ticketCategory,
    send: async (payload) => { sent.push(payload); return ticketMessage; },
    permissionOverwrites: { edit: async (id, permissions) => overwrites.push({ id, permissions }) },
    messages: { fetch: async () => ticketMessage },
    delete: async () => { deleted.push('chan-ticket'); },
  };

  const logChannel = {
    id: config.channels.ticketLogs,
    isTextBased: () => true,
    send: async (payload) => { logMessages.push(payload); },
  };
  const client = {
    channels: {
      cache: discordCache([[config.channels.ticketLogs, logChannel]]),
      fetch: async () => null,
    },
    users: { cache: new Map() },
    user: { id: 'bot', tag: 'Glory#0001' },
    config,
  };

  const guild = {
    id: 'guild-1',
    client,
    channels: {
      cache: discordCache([['chan-ticket', ticketChannel]]),
      create: async (options) => {
        ticketChannel.name = options.name;
        ticketChannel.parentId = options.parent;
        ticketChannel.permissionOverwritesRaw = options.permissionOverwrites;
        return ticketChannel;
      },
    },
    members: {
      cache: new Map(),
      me: { id: 'bot', permissions: { has: () => true }, roles: { highest: { position: 99 } } },
      ban: async () => {},
      bans: { fetch: async () => null, remove: async () => {} },
    },
    roles: { cache: new Map() },
  };

  const admin = member('111111111111111111', { admin: true, username: 'admin' });
  const staff = member('222222222222222222', { staff: true, username: 'staff' });
  const owner = member('333333333333333333', { username: 'owner' });
  const added = member('444444444444444444', { username: 'added-user' });
  guild.members.cache = discordCache();
  guild.members.cache.set(owner.id, { ...owner, user: owner.user, displayName: 'owner' });
  guild.members.cache.set(added.id, { ...added, user: added.user, displayName: 'added-user' });

  const replies = [];
  const modals = [];
  function interaction(user, extra = {}) {
    return {
      client,
      guild,
      member: user,
      user: user.user,
      channel: ticketChannel,
      channelId: ticketChannel.id,
      deferReply: async () => {},
      reply: async (payload) => { replies.push(payload); return payload; },
      editReply: async (payload) => { replies.push(payload); return payload; },
      showModal: async (modal) => { modals.push(modal); },
      values: ['support'],
      customId: 'ticket:select',
      fields: { getTextInputValue: () => 'added-user' },
      ...extra,
    };
  }

  return { client, guild, ticketChannel, admin, staff, owner, added, interaction, sent, overwrites, edits, deleted, logMessages, replies, modals };
}

(async () => {
  await db.init();

  await test('Command registry contains every requested prefix command', () => {
    const names = [
      'help', 'a', 'ban', 'unban', 'كيك', 'تايم', 'انتايم', 'وارن', 'ورنات', 'انوارن',
      'وارن كلو', 'سوفت', 'مسح', 'ق', 'ف', 'سلو', 'اخفي', 'اظهر', 'say', 'embed', 'رول', 'نك',
      'setprefix', 'autorole', 'welcome', 'logs', 'reopen', 'tct', 'clr', 'wlc',    ];
    for (const name of names) assert.ok(registry.has(name), `missing command ${name}`);
    assert.equal(registry.get('kick').name, 'كيك');
    assert.equal(registry.get('clear').name, 'مسح');
  });

  await test('Prefix commands enforce permissions and cooldowns', async () => {
    const env = makeEnvironment();
    const channel = {
      send: async (payload) => ({ ...payload, deletable: true, delete: async () => {} }),
      isTextBased: () => true,
    };
    const reactionLog = [];
    const fakeMessage = (content, user) => {
      const reactionCache = new Map();
      return {
        content,
        author: { id: user.id, bot: false, tag: user.user.tag, toString: () => `<@${user.id}>` },
        member: user,
        guild: env.guild,
        channel,
        client: env.client,
        reference: null,
        deletable: true,
        reactions: { cache: reactionCache },
        react: async (emoji) => { reactionLog.push(emoji); reactionCache.set(emoji, { me: true }); },
        delete: async () => {},
      };
    };

    cooldowns.clear(env.owner.id, 'ban');
    await handleMessage(fakeMessage('.ban 123456789012345678', env.owner), env.client);
    await new Promise((resolve) => setImmediate(resolve));
    const sentText = [];
    // Permission denial is sent through channel.send by quickReply, with no success reaction.
    assert.ok(channel.send);
    assert.equal(reactionLog.length, 0, 'failed commands must not get a success reaction');

    cooldowns.clear(env.owner.id, 'a');
    const avatarReplies = [];
    const avatarChannel = {
      send: async (payload) => { avatarReplies.push(payload); return { deletable: false, delete: async () => {} }; },
    };
    await handleMessage({ ...fakeMessage('.a', env.owner), channel: avatarChannel }, env.client);
    assert.equal(avatarReplies.length, 1);
    assert.ok(avatarReplies[0].embeds[0].data.image);
    assert.deepEqual(reactionLog, [config.commandSuccessEmoji], 'successful commands get the checkmark reaction');

    const before = avatarReplies.filter((r) => r.embeds).length;
    await handleMessage({ ...fakeMessage('.a', env.owner), channel: avatarChannel }, env.client);
    assert.equal(
      avatarReplies.filter((r) => r.embeds).length,
      before,
      'avatar cooldown should prevent a second avatar embed',
    );
  });

  await test('Help paginates commands, dedupes aliases and never exceeds 25 fields', async () => {
    const env = makeEnvironment();
    const replies = [];
    const channel = {
      send: async (payload) => { replies.push(payload); return { deletable: false, delete: async () => {} }; },
    };
    cooldowns.clear(env.admin.id, 'help');
    await handleMessage({
      content: '.help',
      author: { ...env.admin.user, bot: false, toString: () => `<@${env.admin.id}>` },
      member: env.admin,
      guild: env.guild,
      channel,
      client: env.client,
      deletable: true,
      delete: async () => {},
      reactions: { cache: new Map() },
      react: async () => {},
    }, env.client);
    assert.equal(replies.length, 1, 'help must send one reply');
    const embeds = replies[0].embeds;
    assert.ok(embeds.length >= 1 && embeds.length <= 10, 'help must send 1-10 embeds');
    const names = [];
    for (const embed of embeds) {
      const fields = embed.data.fields || [];
      assert.ok(fields.length > 0 && fields.length <= 25, `embed has ${fields.length} fields (max 25)`);
      for (const field of fields) names.push(field.name);
    }
    assert.equal(new Set(names).size, names.length, 'aliases must not be listed twice');
    const uniqueCommands = [...new Set([...registry.values()].map((c) => c.name))]
      .filter((name) => !registry.get(name).setup).length;
    assert.equal(names.length, uniqueCommands + 1, 'help lists each command once plus the setup field');
  });

  await test('Successful command reacts on the member message, then deletes it after a delay', async () => {
    const env = makeEnvironment();
    const events = [];
    cooldowns.clear(env.owner.id, 'a');
    const message = {
      content: '.a',
      author: { ...env.owner.user, bot: false, toString: () => `<@${env.owner.id}>` },
      member: env.owner,
      guild: env.guild,
      channel: { send: async () => ({ deletable: false, delete: async () => {} }) },
      client: env.client,
      reference: null,
      deletable: true,
      reactions: { cache: new Map() },
      react: async () => { events.push('react'); },
      delete: async () => { events.push('delete'); },
    };
    await handleMessage(message, env.client);
    assert.deepEqual(events, ['react'], 'reaction is added first; deletion must be delayed');
    assert.equal(config.commandDeleteMs, 5000);
  });

  await test('Mention prefix runs commands (@Glory .a and @Glory a)', async () => {
    const env = makeEnvironment();
    const events = [];
    for (const content of ['<@bot> .a', '<@bot> a']) {
      cooldowns.clear(env.owner.id, 'a');
      const message = {
        content,
        author: { ...env.owner.user, bot: false, toString: () => `<@${env.owner.id}>` },
        member: env.owner,
        guild: env.guild,
        channel: { send: async () => ({ deletable: false, delete: async () => {} }) },
        client: env.client,
        reference: null,
        deletable: true,
        reactions: { cache: new Map() },
        react: async () => { events.push('react'); },
        delete: async () => {},
      };
      await handleMessage(message, env.client);
    }
    assert.equal(events.length, 2, 'both mention forms must execute the command');
  });

  await test('Replying to a member resolves them as the command target', async () => {
    const env = makeEnvironment();
    const message = {
      guild: env.guild,
      client: env.client,
      channel: { messages: { fetch: async () => ({ author: env.added.user, member: env.added }) } },
      reference: { channelId: 'chan-ticket', messageId: 'reply-1' },
    };
    const result = await resolveTarget(message, []);
    assert.equal(result.member.id, env.added.id);
  });

  await test('Replying with .تايم times out that member for the default 10 minutes', async () => {
    const env = makeEnvironment();
    cooldowns.clear(env.admin.id, 'تايم');
    const timeouts = [];
    const target = {
      ...env.added,
      roles: { cache: env.added.roles.cache, highest: { position: 1 } },
      timeout: async (ms, reason) => { timeouts.push({ ms, reason }); },
    };
    const admin = { ...env.admin, roles: { cache: env.admin.roles.cache, highest: { position: 99 } } };
    const message = {
      content: '.تايم',
      author: { ...env.admin.user, bot: false },
      member: admin,
      guild: env.guild,
      client: env.client,
      channel: {
        send: async () => ({ deletable: false, delete: async () => {} }),
        messages: { fetch: async () => ({ author: target.user, member: target }) },
      },
      reference: { channelId: 'chan-ticket', messageId: 'reply-timeout' },
      deletable: true,
      reactions: { cache: new Map() },
      react: async () => {},
      delete: async () => {},
    };
    await handleMessage(message, env.client);
    assert.equal(timeouts.length, 1, 'the replied-to member must be timed out');
    assert.equal(timeouts[0].ms, 600_000, 'default timeout must be 10 minutes');
  });

  await test('Close button always closes, even when pressed by a non-staff non-owner', async () => {
    const env = makeEnvironment();
    delete db.collection('tickets')['chan-ticket'];
    await handleSelect(env.interaction(env.owner));
    const logsBefore = env.logMessages.length;

    await handleButton(env.interaction(env.added, { customId: 'ticket:close' }));
    assert.equal(getTicket('chan-ticket').status, 'closed', 'close must work for any press');
    assert.ok(env.replies.some((r) => r && r.content === 'Done!'));
    assert.equal(env.logMessages.length, logsBefore + 1, 'close is logged once');

    const logsAfter = env.logMessages.length;
    await handleButton(env.interaction(env.added, { customId: 'ticket:close' }));
    assert.equal(getTicket('chan-ticket').status, 'closed', 'already closed stays closed');
    assert.equal(env.logMessages.length, logsAfter, 'a second close must not duplicate the log');
  });

  await test('.wlc sends a real test welcome to both welcome channels', async () => {
    const env = makeEnvironment();
    const firstSent = [];
    const gifSent = [];
    const firstChannel = {
      id: config.channels.firstWelcome,
      isTextBased: () => true,
      send: async (payload) => { firstSent.push(payload); return payload; },
    };
    const gifChannel = {
      id: config.channels.gifWelcome,
      isTextBased: () => true,
      send: async (payload) => { gifSent.push(payload); return payload; },
    };
    env.client.channels.cache.set(firstChannel.id, firstChannel);
    env.client.channels.cache.set(gifChannel.id, gifChannel);

    const { createCanvas } = require('@napi-rs/canvas');
    const png = createCanvas(8, 8).toBuffer('image/png').toString('base64');
    const tester = {
      ...env.admin,
      client: env.client,
      guild: env.guild,
      user: {
        ...env.admin.user,
        displayAvatarURL: () => `data:image/png;base64,${png}`,
      },
      displayName: 'Test Admin',
    };
    const replies = [];
    cooldowns.clear(env.admin.id, 'wlc');
    await handleMessage({
      content: '.wlc',
      author: { ...tester.user, id: tester.id, bot: false, toString: () => `<@${tester.id}>` },
      member: tester,
      guild: env.guild,
      channel: { send: async (payload) => { replies.push(payload); return { deletable: false, delete: async () => {} }; } },
      client: env.client,
      deletable: true,
      delete: async () => {},
      reactions: { cache: new Map() },
      react: async () => {},
    }, env.client);

    assert.ok(firstSent.some((m) => String(m.content).includes('Welcome to Glory')), 'text welcome missing');
    assert.ok(firstSent.some((m) => Array.isArray(m.stickers) && m.stickers.length === 1), 'sticker welcome missing');
    assert.equal(gifSent.length, 1, 'GIF welcome must be sent');
    assert.ok(gifSent[0].files[0].attachment.length > 1000, 'GIF must be a real rendered file');
    assert.ok(replies.some((r) => String(r.content).includes('Test welcome sent')), 'confirmation reply missing');
  });

  await test('A user cannot have more than one open ticket at a time', async () => {
    const env = makeEnvironment();
    delete db.collection('tickets')['chan-ticket'];
    await handleSelect(env.interaction(env.owner));
    assert.equal(getTicket('chan-ticket').status, 'open');

    const repliesBefore = env.replies.length;
    await handleSelect(env.interaction(env.owner, { values: ['buybot'] }));
    assert.ok(
      env.replies.length > repliesBefore,
      'a reply must be sent when a second ticket is attempted',
    );
    const lastReply = env.replies[env.replies.length - 1];
    assert.ok(
      String(lastReply.content).includes('You already have an open ticket'),
      'second ticket must be blocked',
    );
    assert.equal(getTicket('chan-ticket').type, 'support', 'no second ticket channel is created');
  });

  await test('prefixless say is ignored in Glory (voice bot owns it)', async () => {
    const env = makeEnvironment();
    const channelSends = [];
    const channel = {
      send: async (payload) => { channelSends.push(payload); return { deletable: false, delete: async () => {} }; },
    };
    const handled = await handleMessage({
      content: 'say hello without dot',
      author: { ...env.admin.user, bot: false, toString: () => `<@${env.admin.id}>` },
      member: env.admin,
      guild: env.guild,
      channel,
      client: env.client,
      deletable: true,
      delete: async () => {},
      reactions: { cache: new Map() },
      react: async () => {},
    }, env.client);
    assert.equal(handled, false, 'prefixless say must not be handled');
    assert.ok(!channelSends.some((m) => m.content === 'hello without dot'), 'prefixless say must not send');
  });

  await test('.say sends the message, deletes the command immediately, and replies nothing', async () => {
    const env = makeEnvironment();
    const channelSends = [];
    const channel = {
      send: async (payload) => { channelSends.push(payload); return { deletable: false, delete: async () => {} }; },
    };
    const events = [];
    cooldowns.clear(env.admin.id, 'say');
    await handleMessage({
      content: '.say hello world',
      author: { ...env.admin.user, bot: false, toString: () => `<@${env.admin.id}>` },
      member: env.admin,
      guild: env.guild,
      channel,
      client: env.client,
      deletable: true,
      delete: async () => { events.push('delete'); },
      reactions: { cache: new Map() },
      react: async () => { events.push('react'); },
    }, env.client);
    assert.ok(channelSends.some((m) => m.content === 'hello world'), 'say must send the message');
    assert.ok(!channelSends.some((m) => m.content === 'Done!'), 'say must not reply Done!');
    assert.ok(events.includes('delete'), 'say must delete the command message immediately');
    assert.ok(!events.includes('react'), 'say must not add the success reaction');
  });

  await test('.tct and .clr send and re-register both panels', async () => {
    const env = makeEnvironment();

    const ticketSent = [];
    const ticketPanelChannel = {
      id: 'chan-panel',
      isTextBased: () => true,
      send: async (payload) => {
        ticketSent.push(payload);
        return { id: 'panel-new', deletable: false, delete: async () => {} };
      },
      messages: { fetch: async () => null },
    };
    db.setPath('messages.ticketPanel', 'old-panel');
    db.setPath('messages.ticketPanelChannel', 'chan-old');
    cooldowns.clear(env.admin.id, 'tct');
    const invoke = (content, channel) => handleMessage({
      content,
      author: { ...env.admin.user, bot: false, toString: () => `<@${env.admin.id}>` },
      member: env.admin,
      guild: env.guild,
      channel,
      client: env.client,
      deletable: true,
      delete: async () => {},
      reactions: { cache: new Map() },
      react: async () => {},
    }, env.client);

    await invoke('.tct', ticketPanelChannel);
    const sentPanels = ticketSent.filter((payload) => payload.components);
    assert.equal(sentPanels.length, 1, 'one ticket panel plus the text reply');
    assert.deepEqual(
      sentPanels[0].components[0].toJSON().components[0].options.map((o) => o.label),
      ['Support', 'Buy Bot'],
    );
    assert.equal(db.getPath('messages.ticketPanel'), 'panel-new');
    assert.equal(db.getPath('messages.ticketPanelChannel'), 'chan-panel');

    const roleSent = [];
    const reactionCache = discordCache();
    const colorMessage = {
      id: 'color-new',
      channelId: 'chan-color',
      content: 'MILAN・REACTION ROLES',
      reactions: { cache: reactionCache },
      react: async (emoji) => {
        const id = /^<a?:[^:]+:(\d+)>$/.exec(String(emoji))?.[1] || String(emoji);
        reactionCache.set(id, { emoji: { id }, users: { remove: async () => {} } });
      },
      deletable: false,
      delete: async () => {},
    };
    const colorPanelChannel = {
      id: 'chan-color',
      isTextBased: () => true,
      send: async (payload) => { roleSent.push(payload); return colorMessage; },
      messages: { fetch: async () => null },
    };
    db.setPath('messages.reactionRoles', 'old-color');
    db.setPath('messages.reactionRolesChannel', 'chan-old');
    cooldowns.clear(env.admin.id, 'clr');
    await invoke('.clr', colorPanelChannel);
    const sentColorPanels = roleSent.filter((payload) => payload.content && payload.content.includes(config.reactionRoles[0].roleId));
    assert.equal(sentColorPanels.length, 1, 'one color panel plus the text reply');
    assert.deepEqual(
      sentColorPanels[0].allowedMentions.roles,
      config.reactionRoles.map((entry) => entry.roleId),
      'the five roles must actually be mentioned',
    );
    for (const entry of config.reactionRoles) {
      assert.ok(
        sentColorPanels[0].content.includes(`<@&${entry.roleId}>˚₊⊹ ${entry.emojiId}`),
        `missing role/emoji line for ${entry.roleId}`,
      );
    }
    assert.equal(reactionCache.size, config.reactionRoles.length);
    for (const entry of config.reactionRoles) {
      assert.ok(reactionCache.has(entry.emojiId), `missing reaction ${entry.emojiId}`);
    }
    assert.equal(db.getPath('messages.reactionRoles'), 'color-new');
    assert.equal(db.getPath('messages.reactionRolesChannel'), 'chan-color');

    const target = {
      id: env.owner.id,
      roles: { cache: new Map(), add: async (id) => target.roles.cache.set(id, { id }), remove: async (id) => target.roles.cache.delete(id) },
    };
    env.guild.members.cache.set(env.owner.id, target);
    const handled = await handleReaction(
      { emoji: { id: config.reactionRoles[0].emojiId }, message: { ...colorMessage, guild: env.guild } },
      env.owner.user,
    );
    assert.equal(handled, true, 'reactions in the moved panel channel must still work');
    assert.ok(target.roles.cache.has(config.reactionRoles[0].roleId));
  });

  await test('Support ticket: create, claim, add, escalate, close, delete', async () => {
    const env = makeEnvironment();
    db.collection('tickets').chan_ticket = undefined;
    delete db.collection('tickets')['chan-ticket'];

    await handleSelect(env.interaction(env.owner));
    let ticket = getTicket('chan-ticket');
    assert.ok(ticket, `ticket record was not created: ${JSON.stringify(env.replies.map((r) => r && r.content))}`);
    assert.equal(ticket.type, 'support');
    assert.equal(ticket.ownerId, env.owner.id);
    assert.equal(env.sent[0].content, `<@${env.owner.id}> <@&${config.roles.support}>\nWait for support...`);
    assert.deepEqual(env.sent[0].components[0].toJSON().components.map((b) => b.label), ['Close', 'Claim', 'Add', 'Escalation']);
    assert.deepEqual(
      (env.ticketChannel.permissionOverwritesRaw || []).map((o) => o.type).sort(),
      [0, 0, 0, 1],
      'overwrites must use numeric Discord types',
    );
    assert.equal(env.logMessages.length, 1, 'ticket open action must be logged');

    await handleButton(env.interaction(env.staff, { customId: 'ticket:claim' }));
    ticket = getTicket('chan-ticket');
    assert.equal(ticket.claimedBy, env.staff.id);
    assert.ok(env.edits.some((e) => e.content === `Claimed by <@${env.staff.id}>`));

    await handleButton(env.interaction(env.staff, { customId: 'ticket:add' }));
    assert.equal(env.modals.length, 1);
    await handleModal(env.interaction(env.staff, { customId: 'ticket:add:modal' }));
    ticket = getTicket('chan-ticket');
    assert.ok(ticket.addedUsers.includes(env.added.id));
    assert.ok(env.sent.some((m) => m.content && m.content.includes('has been added to this ticket.')));

    await handleButton(env.interaction(env.staff, { customId: 'ticket:escalation' }));
    ticket = getTicket('chan-ticket');
    assert.equal(ticket.escalated, true);
    assert.ok(env.edits.some((e) => e.content && e.content.includes('<@&' + config.roles.escalation + '>')));

    await handleButton(env.interaction(env.staff, { customId: 'ticket:close' }));
    ticket = getTicket('chan-ticket');
    assert.equal(ticket.status, 'closed');
    assert.deepEqual(env.edits.at(-1).components[0].toJSON().components.map((b) => b.label), ['Delete']);

    cooldowns.clear(env.admin.id, 'reopen');
    await handleMessage({
      content: '.reopen',
      author: { ...env.admin.user, toString: () => `<@${env.admin.id}>` },
      member: env.admin,
      guild: env.guild,
      channel: env.ticketChannel,
      client: env.client,
      deletable: true,
      delete: async () => {},
      reactions: { cache: new Map() },
      react: async () => {},
    }, env.client);
    ticket = getTicket('chan-ticket');
    assert.equal(ticket.status, 'open', 'admin must be able to reopen a ticket');
    assert.deepEqual(env.edits.at(-1).components[0].toJSON().components.map((b) => b.label), ['Close', 'Claim', 'Add', 'Escalation']);

    const logCountBefore = env.logMessages.length;
    await handleButton(env.interaction(env.owner, { customId: 'ticket:delete' }));
    // Non-admin cannot delete (ticket is open again after the admin reopen).
    assert.equal(getTicket('chan-ticket')?.status, 'open');
    assert.equal(env.logMessages.length, logCountBefore);

    await handleButton(env.interaction(env.admin, { customId: 'ticket:delete' }));
    assert.ok(!getTicket('chan-ticket'), 'ticket record must be removed after deletion');
    assert.deepEqual(env.deleted, ['chan-ticket']);
    assert.ok(env.logMessages.length > logCountBefore);
  });

  await test('Buy Bot ticket only has Close and Claim buttons', async () => {
    const env = makeEnvironment();
    delete db.collection('tickets')['chan-ticket'];
    await handleSelect(env.interaction(env.owner, { values: ['buybot'] }));
    const ticket = getTicket('chan-ticket');
    assert.equal(ticket.type, 'buybot');
    assert.deepEqual(env.sent[0].components[0].toJSON().components.map((b) => b.label), ['Close', 'Claim']);
    assert.ok(env.sent[0].content.includes(`<@&${config.roles.buyBot}>`));
    delete db.collection('tickets')['chan-ticket'];
  });
})().then(() => {
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} integration tests passed.`);
  process.exit(failed ? 1 : 0);
});
