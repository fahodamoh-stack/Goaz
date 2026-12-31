'use strict';
// Dumps the real temp voice cards (built by the bot itself) for the HTML proof
// renderer, so the panel can be looked at the way Discord draws it.
const fs = require('fs');
const path = require('path');
const os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvproof-'));
process.env.GLORY_777_DB_PATH = path.join(tmp, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
const { createWorld } = require('../tests/helpers/mocks');

(async () => {
  const w = createWorld();
  await w.loadEmojis();
  const owner = w.makeMember('100000000000000201', { name: 'فهد' });
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: w.ch('tempVoiceCreator').id },
  );
  const room = (w.created || []).filter((c) => c.createOpts?.type === 2).pop();
  const tv = w.app.tempVoice;
  const rec = tv.getRecord(room.id);
  rec.limit = 5;
  rec.bitrate = 96;
  tv.saveRecord(rec);
  const entry = (id, title, payload) => ({
    id,
    title,
    payload: { content: '', embeds: [], components: payload.components.map((c) => c.toJSON()) },
  });
  const entries = [
    entry('tv-room', 'temp voice room card', await tv.buildPanel(room.id)),
    entry('tv-room-locked', 'temp voice room card (locked + hidden)', await (async () => {
      const r = tv.getRecord(room.id);
      r.locked = true;
      r.hidden = true;
      tv.saveRecord(r);
      return tv.buildPanel(room.id);
    })()),
    entry('tv-settings', 'temp voice settings card', tv.buildVoicePanel(room.id)),
    entry('tv-lobby', 'temp voice lobby', await tv.buildPanel(null, { lobby: true })),
  ];
  fs.mkdirSync('/tmp/proof', { recursive: true });
  fs.writeFileSync('/tmp/proof/payloads.json', JSON.stringify({ entries }, null, 2));
  console.log('entries:', entries.length);
  w.cleanup();
})();
