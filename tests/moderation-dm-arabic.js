'use strict';

// Pins the moderation DM text: Arabic title, one fact per line, Arabic duration.
const assert = require('assert');
const { sendModerationDm, formatOpenFor } = require('../src/moderation/dmEmbeds');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

function capture() {
  const box = { payload: null };
  const app = {
    store: { getPath: (k, d) => d, setPath: () => {} },
    client: {
      users: {
        cache: new Map([
          ['u1', { createDM: async () => ({ send: async (p) => { box.payload = p; return true; } }) }],
        ]),
      },
    },
  };
  return { app, box };
}

(async () => {
  const guild = { id: 'g1', name: 'GLORY', iconURL: () => null };

  const a = capture();
  await sendModerationDm(a.app, { guild, member: { id: 'u1' }, kind: 'timeout', reason: 'سبام', durationMs: (2 * 3600 + 5 * 60) * 1000 });
  const timeoutEmbed = a.box.payload.embeds[0].toJSON();
  check('timeout DM has its own title', () => assert.strictEqual(timeoutEmbed.title, 'timeout'));
  check('timeout DM is one fact per line', () => {
    const lines = timeoutEmbed.description.split('\n');
    assert.strictEqual(lines.length, 4);
    assert.ok(lines[0].includes('was timed out'), lines[0]);
    assert.ok(/<@u1>/.test(lines[0]), 'the member mention sits inside the action line');
    assert.ok(lines[0].includes('**GLORY**'));
    assert.strictEqual(lines[1], '**Reason:** سبام');
    assert.strictEqual(lines[2], '**Duration:** 2 hours 5 minutes');
    assert.strictEqual(lines[3], '**Timeouts:** 0');
    // Nothing on the card is chained with a dash or a middle dot.
    assert.ok(!/[·—–]/.test(timeoutEmbed.description), 'dash or dot separator on the card');
  });

  const b = capture();
  await sendModerationDm(b.app, { guild, member: { id: 'u1' }, kind: 'ban', reason: null });
  const banEmbed = b.box.payload.embeds[0].toJSON();
  check('a missing reason reads as not set', () => {
    assert.strictEqual(banEmbed.title, 'ban');
    assert.ok(banEmbed.description.includes('**Reason:** No reason given'));
    // The server name is his data and may be Latin; the labels are English now.
    const withoutName = banEmbed.description.split('GLORY').join('');
    assert.ok(!/[\u0600-\u06FF]/.test(withoutName), 'Arabic labels came back in the ban DM');
  });

  check('the warn DM is the record card, with no Arabic label', async () => {
    const c = capture();
    await sendModerationDm(c.app, { guild, member: { id: 'u1' }, kind: 'warn', reason: 'سبب', total: 1 });
    const card = JSON.stringify(c.box.payload.components.map((x) => (x.toJSON ? x.toJSON() : x)));
    const withoutReason = card.split('GLORY').join('').split('سبب').join('');
    assert.ok(!/[\u0600-\u06FF]/.test(withoutReason), `Arabic label in the warn card: ${withoutReason}`);
    assert.ok(card.includes('1 of 3'), 'the count is on the ladder');
    assert.ok(card.includes('Warning'), 'the card is titled');
  });

  check('no Arabic label survives in any kind', () => {
    const kinds = ['kick', 'timeout', 'ban', 'softban', 'unwarn', 'warnall', 'untimeout', 'unban'];
    return Promise.all(
      kinds.map(async (kind) => {
        const c = capture();
        await sendModerationDm(c.app, { guild, member: { id: 'u1' }, kind, reason: 'سبب' });
        const embed = c.box.payload.embeds[0].toJSON();
        assert.ok(!/[\u0600-\u06FF]/.test(embed.title), `Arabic title for ${kind}: ${embed.title}`);
        // The reason is the moderator's own words, so it may be Arabic; the
        // labels around it are the bot's prose and are English now.
        const text = (embed.description || '').split('GLORY').join('').split('سبب').join('');
        assert.ok(!/[\u0600-\u06FF]/.test(text), `Arabic label in ${kind}: ${text}`);
      }),
    );
  });

  check('durations read out in full', () => {
    assert.strictEqual(formatOpenFor((31 * 60 + 15) * 1000), '31 minutes 15 seconds');
  });

  console.log(`\n${n} checks passed`);
})();
