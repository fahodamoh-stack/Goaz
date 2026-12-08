'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

const { config } = require('../src/utils/config');
const { Store } = require('../src/database/store');
const { parseDuration } = require('../src/utils/resolve');
const { Cooldowns } = require('../src/utils/cooldowns');
const { buildPanelRow } = require('../src/tickets/panel');
const { buildButtons } = require('../src/tickets/tickets');
const { routeFor, logAdminAction, ticketFields, markAction, wasRecentAction } = require('../src/logs');
const { resolveEmoji } = require('../src/utils/emojis');
const { addSuccessReaction } = require('../src/commands');
const { panelContent } = require('../src/reactionRoles/roles');
const autoEmoji = require('../src/slash/autoEmoji');
const { generateWelcomeGif } = require('../src/welcome/gifWelcome');

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push([true, name]);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push([false, name]);
    console.error(`FAIL  ${name}: ${err.stack || err.message}`);
  }
}

(async () => {
  await test('IDs and assets are configured', () => {
    for (const [key, value] of Object.entries(config.channels)) {
      assert.match(String(value), /^\d{15,25}$/, `channel ${key}`);
    }
    for (const entry of config.reactionRoles) {
      assert.match(entry.roleId, /^\d{15,25}$/);
      assert.match(entry.emojiId, /^\d{15,25}$/);
    }
    for (const file of ['assets/tic.png', 'assets/wlc.png', 'assets/Awkward.ttf', 'assets/alfont_com_Zain-Rounded-mob.ttf']) {
      assert.ok(fs.existsSync(path.join(__dirname, '..', file)), `missing ${file}`);
    }
  });

  await test('Ticket panel has only Support and Buy Bot with the configured option emojis', () => {
    const row = buildPanelRow().toJSON();
    const values = row.components[0].options.map((o) => o.value);
    assert.deepEqual(values, ['support', 'buybot']);
    assert.deepEqual(row.components[0].options.map((o) => o.emoji.id), [
      '1575883561393848462',
      '1570690002839539742',
    ]);
    const forbidden = ['Report a Staff/Member', 'Girl Verification', 'Suggestions', 'Advertisements'];
    for (const option of row.components[0].options) {
      assert.ok(!forbidden.includes(option.label));
    }
  });

  await test('All log events are routed to one of the five channels', () => {
    const expected = {
      logs: ['Member Joined', 'Member Left'],
      moderationLogs: [
        'Ban', 'Unban', 'Softban', 'Kick', 'Timeout', 'Timeout Removed',
        'Warning Added', 'Warning Removed', 'Warnings Cleared', 'Clear Messages',
        'Lock Channel', 'Unlock Channel', 'Slowmode', 'Hide Channel', 'Show Channel',
        'Nickname Changed', 'Role Add', 'Role Remove', 'Say', 'Embed',
        'Set Prefix', 'Autorole Updated', 'Welcome Updated', 'Log Channel Updated',
        'Member Banned', 'Member Unbanned',
        'Member Kicked', 'Member Timed Out', 'Role Added', 'Role Removed',
      ],
      deletedMessages: ['Message Deleted'],
      editedMessages: ['Message Edited'],
      serverLogs: [
        'Channel Created', 'Channel Deleted', 'Channel Updated', 'Category Created',
        'Category Deleted', 'Permission Changes', 'Role Created', 'Role Deleted',
        'Role Updated', 'Server Settings Updated', 'Emoji Created', 'Emoji Deleted',
        'Webhook Created', 'Webhook Deleted', 'Webhooks Updated',
      ],
      ticketLogs: [
        'Ticket • Opened', 'Ticket • Claimed', 'Ticket • Member Added',
        'Ticket • Escalated', 'Ticket • Closed', 'Ticket • Reopened', 'Ticket • Deleted',
      ],
    };
    for (const [channelKey, titles] of Object.entries(expected)) {
      for (const title of titles) {
        assert.equal(routeFor(title), channelKey, `${title} must go to ${channelKey}`);
      }
    }
    assert.equal(config.channels.logs, '1560996893499334697');
    assert.equal(config.channels.moderationLogs, '1560996901287891036');
    assert.equal(config.channels.deletedMessages, '1560996906686091284');
    assert.equal(config.channels.editedMessages, '1560996906686091284');
    assert.equal(config.channels.serverLogs, '1560996912256131132');
    assert.equal(config.channels.ticketLogs, '1560996917754859633');
    assert.notEqual(routeFor('Some Unknown Event'), 'logs', 'member channel is join/leave only');
    assert.equal(routeFor('Ticket • Custom'), 'ticketLogs');
  });

  await test('Stale interactions on deleted messages are ignored quietly', async () => {
    const { execute } = require('../src/events/interactionCreate');
    let replied = false;
    const interaction = {
      isStringSelectMenu: () => false,
      isButton: () => false,
      isModalSubmit: () => false,
      isChatInputCommand: () => false,
      reply: async () => { replied = true; throw new Error('Unknown Message'); },
      editReply: async () => { replied = true; throw new Error('Unknown Message'); },
    };
    await execute({}, interaction);
    assert.equal(replied, false, 'must not attempt an error reply for Unknown Message');
  });

  await test('Admin logs contain moderator, target, command, reason, channel and time', async () => {
    const sent = [];
    const channel = {
      id: config.channels.moderationLogs,
      isTextBased: () => true,
      send: async (payload) => { sent.push(payload); return payload; },
    };
    const client = { channels: { cache: new Map([[channel.id, channel]]), fetch: async () => null } };
    await logAdminAction(client, {
      action: 'Ban',
      moderator: { id: '111111111111111111', tag: 'admin#0001', toString: () => '<@111111111111111111>' },
      target: { id: '222222222222222222', tag: 'member#0002', toString: () => '<@222222222222222222>' },
      command: '.ban 222222222222222222 spam',
      reason: 'spam',
      duration: '10m',
      channel: { id: '333333333333333333' },
      dedupe: ['ban:222222222222222222'],
    });
    assert.equal(sent.length, 1, 'admin action must be written exactly once');
    const fields = sent[0].embeds[0].data.fields.map((f) => f.name);
    for (const name of ['Moderator', 'Moderator ID', 'Target', 'Target ID', 'Command', 'Reason', 'Duration', 'Channel', 'Time']) {
      assert.ok(fields.includes(name), `missing admin field ${name}`);
    }
    assert.ok(wasRecentAction('ban:222222222222222222'));
    markAction('unit:dedupe');
    assert.ok(wasRecentAction('unit:dedupe'));
  });

  await test('Ticket logs include full ticket data', () => {
    const fields = ticketFields({
      channelId: '123456789012345678',
      ownerId: '222222222222222222',
      type: 'support',
      status: 'closed',
      claimedBy: '333333333333333333',
      escalated: true,
      addedUsers: ['444444444444444444'],
      createdAt: 1_700_000_000_000,
      closedAt: 1_700_000_100_000,
      reopenedAt: 1_700_000_200_000,
    }).map((f) => f.name);
    for (const name of ['Ticket Channel', 'Type', 'Status', 'Owner', 'Claimed By', 'Escalated', 'Added Users', 'Created At', 'Closed At', 'Reopened At']) {
      assert.ok(fields.includes(name), `missing ticket field ${name}`);
    }
  });

  await test('Five color reaction roles use the new IDs', () => {
    assert.equal(config.reactionRoles.length, 5);
    assert.deepEqual(config.reactionRoles.map((r) => [r.roleId, r.emojiId]), [
      ['1563110033372356754', '1570689989384347689'],
      ['1563118956426960979', '1570689977195433994'],
      ['1563110031870795860', '1570689981142274169'],
      ['1563110027781472266', '1570689991066132560'],
      ['1563119991644098664', '1570692858208460860'],
    ]);
  });

  await test('Ticket buttons are correct per type and have no emojis', () => {
    const support = buildButtons('support', false).toJSON().components;
    assert.deepEqual(support.map((b) => b.label), ['Close', 'Claim', 'Add', 'Escalation']);
    const buy = buildButtons('buybot', false).toJSON().components;
    assert.deepEqual(buy.map((b) => b.label), ['Close', 'Claim']);
    assert.deepEqual(buildButtons('support', true).toJSON().components.map((b) => b.label), ['Delete']);
    for (const button of [...support, ...buy]) assert.equal(button.emoji, undefined);
  });

  await test('Reaction role message lists each mentioned role with its emoji on its own line only', () => {
    const map = Object.fromEntries(config.reactionRoles.map((entry) => [entry.emojiId, `<:emoji:${entry.emojiId}>`]));
    const text = panelContent(map);
    const lines = text.split('\n');
    assert.equal(lines.length, config.reactionRoles.length, 'only the role lines remain');
    assert.equal(lines.every((line) => line.startsWith('❖│')), true);
    for (const entry of config.reactionRoles) {
      const expected = `❖│<@&${entry.roleId}>˚₊⊹ <:emoji:${entry.emojiId}>`;
      assert.ok(lines.includes(expected), `missing role line ${expected}`);
    }
    assert.ok(!text.includes('MILAN・REACTION ROLES'));
    assert.ok(!text.includes('Choose your roles below.'));
    assert.ok(!text.includes('MILAN・ROLE SELECTION'));
  });

  await test('Application emojis resolve to named identifiers, with a safe raw-ID fallback', async () => {
    const id = config.commandSuccessEmoji;
    const applicationEmoji = {
      id,
      name: 'greencheck',
      animated: false,
      toString: () => `<:greencheck:${id}>`,
    };
    const client = {
      application: { emojis: { cache: new Map([[id, applicationEmoji]]) } },
      emojis: { cache: new Map() },
    };
    assert.equal(await resolveEmoji(client, id), `<:greencheck:${id}>`);
    assert.equal(await resolveEmoji({}, id), id, 'mocks without an emoji cache keep the raw ID');
  });

  await test('Command success reaction uses the configured emoji, once per execution', async () => {
    assert.equal(config.commandSuccessEmoji, '1570678793545322609');
    assert.equal(config.roleMentionMessage, undefined);
    assert.equal(config.ticketPanel.openReaction, undefined);
    const id = config.commandSuccessEmoji;
    const applicationEmoji = {
      id,
      name: 'greencheck',
      animated: false,
      toString: () => `<:greencheck:${id}>`,
    };
    const client = {
      application: { emojis: { cache: new Map([[id, applicationEmoji]]) } },
      emojis: { cache: new Map() },
    };
    const cache = new Map();
    const reacted = [];
    const message = {
      client,
      reactions: { cache },
      react: async (emoji) => { reacted.push(emoji); cache.set(id, { me: true }); },
    };
    assert.equal(await addSuccessReaction(message), true);
    assert.equal(await addSuccessReaction(message), false, 'must not react twice for the same execution');
    assert.deepEqual(reacted, [`<:greencheck:${id}>`], 'react with the resolved name, not undefined:ID');

    const failing = { client, reactions: { cache: new Map() }, react: async () => { throw new Error('Missing Access'); } };
    assert.equal(await addSuccessReaction(failing), false, 'reaction failure must not throw');
  });

  await test('Duration parser understands English and Arabic units', () => {
    assert.equal(parseDuration(['30', 'دقيقة']).ms, 30 * 60_000);
    assert.equal(parseDuration(['45m']).ms, 45 * 60_000);
    assert.equal(parseDuration([]).ms, 600_000);
    assert.equal(parseDuration(['2', 'ساعة']).ms, 2 * 3_600_000);
    assert.equal(parseDuration(['10']).ms, 10 * 60_000);
    assert.equal(parseDuration(['999', 'يوم']).ms, 28 * 86_400_000);
  });

  await test('Command cooldown blocks repeats', () => {
    const cd = new Cooldowns();
    assert.equal(cd.check('user-1', 'a', 10), 0);
    assert.ok(cd.check('user-1', 'a', 10) > 0);
    assert.equal(cd.check('user-2', 'a', 10), 0);
  });

  await test('JSON database survives re-opening', async () => {
    const file = path.join(os.tmpdir(), `milan-test-${Date.now()}.json`);
    const first = new Store(file);
    await first.init();
    first.setPath('settings.prefix', '!');
    first.collection('tickets')['123456789012345678'] = { type: 'support', status: 'open' };
    first.collection('warnings')['123456789012345678'] = [{ number: 1, reason: 'test' }];
    await first.flush();

    const second = new Store(file);
    await second.init();
    assert.equal(second.getPath('settings.prefix'), '!');
    assert.equal(second.collection('tickets')['123456789012345678'].type, 'support');
    assert.equal(second.collection('warnings')['123456789012345678'][0].reason, 'test');
    fs.unlinkSync(file);
  });

  await test('Auto emoji entries add, list and delete', () => {
    autoEmoji.reset();
    const fakeClient = { emojis: { cache: new Map([['1570689989384347689', {}]]) } };
    assert.ok(autoEmoji.isValidEmoji(fakeClient, '1570689989384347689'));
    assert.ok(autoEmoji.isValidEmoji(fakeClient, '🔥'));
    assert.ok(!autoEmoji.isValidEmoji(fakeClient, 'not-an-emoji'));
    autoEmoji.add('hello', '🔥');
    autoEmoji.add('hello', '1570689989384347689');
    autoEmoji.add('milan', '🔥');
    assert.match(autoEmoji.list(), /hello/);
    assert.match(autoEmoji.list(), /milan/);
    autoEmoji.remove('hello', '🔥');
    assert.match(autoEmoji.list(), /hello/);
    autoEmoji.remove('milan');
    assert.ok(!autoEmoji.list().includes('milan'));
    autoEmoji.reset();
    assert.equal(autoEmoji.list(), 'No entries configured.');
  });

  await test('Welcome renderer produces a real looping animated GIF', async () => {
    const canvas = createCanvas(180, 180);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#cf4b8f';
    ctx.fillRect(0, 0, 180, 180);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 100px sans-serif';
    ctx.fillText('M', 48, 130);
    const dataUrl = `data:image/png;base64,${Buffer.from(await canvas.encode('png')).toString('base64')}`;
    const member = {
      displayName: 'MILAN Tester',
      user: { username: 'milan', tag: 'milan#0001', displayAvatarURL: () => dataUrl },
    };
    const buffer = await generateWelcomeGif(member);
    const out = path.join(__dirname, '..', 'data', 'test-welcome.gif');
    fs.writeFileSync(out, buffer);
    assert.equal(buffer.subarray(0, 6).toString(), 'GIF89a');
    assert.ok(buffer.length > 100_000, 'GIF should contain real rendered frames');
  });
})().then(() => {
  const failed = results.filter(([ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} tests passed.`);
  process.exit(failed ? 1 : 0);
});
