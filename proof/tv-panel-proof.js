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
  // A room is opened by the press, exactly as the bot opens one.
  const made = await w.app.tempVoice.createForMember(w.guild, owner);
  const room = (w.created || []).filter((c) => c.id === made.channelId).pop();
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
  // The temp voice panel exactly as the bot sends it: the panel channel copy
  // (no room) and the copy posted inside the room, then one group drawn open.
  const panelLobby = await tv.buildControlPanel(null);
  const panelRoom = await tv.buildControlPanel(room.id);
  const openPanel = JSON.parse(JSON.stringify(panelRoom.components[0].toJSON()));
  for (const row of openPanel.components || []) {
    for (const child of row.components || []) {
      if (child.type === 3 && String(child.custom_id || '').startsWith('tvp:access')) child.open = true;
    }
  }
  const entries = [
    entry('tv-panel', 'temp voice panel (panel channel)', panelLobby),
    entry('tv-panel-room', 'temp voice panel (inside the room)', panelRoom),
    {
      id: 'tv-panel-open',
      title: 'temp voice panel, access menu open',
      payload: { content: '', embeds: [], components: [openPanel] },
    },
    entry('tv-actions', 'temp voice room actions card', await tv.buildActionsPanel(room.id)),
    entry('tv-room', 'temp voice room card', await tv.buildPanel(room.id)),
    entry('tv-room-locked', 'temp voice room card (locked + hidden)', await (async () => {
      const r = tv.getRecord(room.id);
      r.locked = true;
      r.hidden = true;
      tv.saveRecord(r);
      return tv.buildPanel(room.id);
    })()),
    entry('tv-settings', 'temp voice settings card', await tv.buildVoicePanel(room.id)),
  ];
  fs.mkdirSync('/tmp/proof', { recursive: true });
  fs.mkdirSync('/tmp/proof/files', { recursive: true });
  for (const name of ['glory-banner.jpg', 'fahd.png']) {
    const src = path.join(__dirname, '..', 'assets', name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join('/tmp/proof/files', name));
  }
  fs.writeFileSync('/tmp/proof/payloads.json', JSON.stringify({ entries }, null, 2));
  console.log('entries:', entries.length);
  w.cleanup();
})();
