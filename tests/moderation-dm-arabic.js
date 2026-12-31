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
  check('timeout DM has an Arabic title', () => assert.strictEqual(timeoutEmbed.title, 'تايم أوت'));
  check('timeout DM is one fact per line', () => {
    const lines = timeoutEmbed.description.split('\n');
    assert.strictEqual(lines.length, 4);
    assert.ok(lines[0].startsWith('اتاخد تايم أوت'), lines[0]);
    assert.ok(/<@u1>/.test(lines[0]), 'the member mention sits inside the action line');
    assert.ok(lines[0].includes('**GLORY**'));
    assert.strictEqual(lines[1], '**السبب:** سبام');
    assert.strictEqual(lines[2], '**المدة:** ساعتين و 5 دقائق');
    assert.strictEqual(lines[3], '**مرات التايم أوت:** 0');
    // Nothing on the card is chained with a dash or a middle dot.
    assert.ok(!/[·—–]/.test(timeoutEmbed.description), 'dash or dot separator on the card');
  });

  const b = capture();
  await sendModerationDm(b.app, { guild, member: { id: 'u1' }, kind: 'ban', reason: null });
  const banEmbed = b.box.payload.embeds[0].toJSON();
  check('a missing reason reads as not set, not English', () => {
    assert.strictEqual(banEmbed.title, 'حظر');
    assert.ok(banEmbed.description.includes('**السبب:** مفيش سبب مكتوب'));
    // The server name is his data and may be Latin; the labels must not be.
    const withoutName = banEmbed.description.split('GLORY').join('');
    assert.ok(!/[A-Za-z]{3,}/.test(withoutName), 'latin words in the ban DM');
  });

  check('no English label survives in any kind', () => {
    const kinds = ['warn', 'kick', 'timeout', 'ban', 'softban', 'unwarn', 'warnall', 'untimeout', 'unban'];
    return Promise.all(
      kinds.map(async (kind) => {
        const c = capture();
        await sendModerationDm(c.app, { guild, member: { id: 'u1' }, kind, reason: 'سبب' });
        const embed = c.box.payload.embeds[0].toJSON();
        assert.ok(!/[A-Za-z]{3,}/.test(embed.title), `latin title for ${kind}: ${embed.title}`);
        const text = (embed.description || '').split('GLORY').join('');
        assert.ok(!/Reason:|Duration:|Your warnings:/.test(text), `english label in ${kind}`);
      }),
    );
  });

  check('ticket durations read in Arabic', () => {
    assert.strictEqual(formatOpenFor((31 * 60 + 15) * 1000), '31 دقيقة و 15 ثانية');
  });

  console.log(`\n${n} checks passed`);
})();
