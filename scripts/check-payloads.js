'use strict';

// Builds every card payload the bot sends with the real discord.js builders and
// serialises it, so a malformed container or section fails here instead of in
// the server. Run with: node scripts/check-payloads.js
const path = require('path');

async function main() {
  const { createWorld } = require(path.join(__dirname, '..', 'tests', 'helpers', 'mocks'));
  const world = createWorld();
  await world.loadEmojis();
  const { app, guild, user } = world;
  const checks = [];

  const add = (name, fn) => checks.push({ name, fn });

  add('shop panel', async () => {
    const payload = await app.shop.panelPayload(guild);
    return payload.components.map((c) => c.toJSON());
  });
  add('shop item page', () => {
    const item = app.shop.items()[0];
    return app.shop.itemPayload(guild, user, item.id).components.map((c) => c.toJSON());
  });
  add('shop section', () => {
    const key = app.shop.featuredCategory();
    return app.shop.categoryPayload(guild, user, key).components.map((c) => c.toJSON());
  });
  add('shop inventory', () => app.shop.inventoryPayload(guild, user).components.map((c) => c.toJSON()));

  add('rank message', async () => {
    const { buildRankMessage } = require(path.join(__dirname, '..', 'src', 'systems', 'rankCard'));
    const payload = await buildRankMessage(app, user);
    if (!payload.components) throw new Error('the rank message carries no components');
    return payload.components.map((c) => c.toJSON());
  });
  add('rank card image', async () => {
    const { renderRankCard } = require(path.join(__dirname, '..', 'src', 'systems', 'rankCard'));
    const card = await renderRankCard(app, user);
    if (!card.buffer || !card.buffer.length) throw new Error('the rank card rendered no buffer');
    return [{ bytes: card.buffer.length }];
  });

  add('level-up card', async () => {
    const payload = await app.levelUp.buildCard({
      guild,
      member: user,
      level: 5,
      result: { rewards: {}, coins: 25 },
    });
    return payload.components.map((c) => c.toJSON());
  });

  // The shipped banner itself: the real animated GIF in assets/, read through
  // the same path the card uses, and attached as attachment://levelup.gif.
  add('level-up banner asset (assets/levelup.gif)', () => {
    const image = app.assets.readImage('levelup.gif');
    if (!image || !image.buffer || !image.buffer.length) throw new Error('assets/levelup.gif did not load');
    const head = image.buffer.slice(0, 6).toString();
    if (head !== 'GIF89a' && head !== 'GIF87a') throw new Error(`not a GIF: ${head}`);
    return [{ bytes: image.buffer.length, width: image.width, height: image.height, head }];
  });

  // The level card has two branches: with the banner asset and without it (the
  // text heading fallback). Both must build.
  add('level-up card with the banner asset', async () => {
    const assets = app.assets;
    const originalRead = assets.readImage.bind(assets);
    assets.readImage = (name) => {
      if (String(name).includes('levelup')) {
        // A 1x1 png is enough: the card only attaches the bytes.
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          'base64',
        );
        return { buffer: png, width: 1, height: 1 };
      }
      return originalRead(name);
    };
    try {
      const payload = await app.levelUp.buildCard({
        guild,
        member: user,
        level: 5,
        result: { rewards: {}, coins: 25 },
      });
      if (!payload.files || !payload.files.length) throw new Error('the banner branch attached no file');
      const attached = payload.files.map((f) => String(f.name || f.attachment || ''));
      if (!attached.some((n) => n.includes('levelup'))) {
        throw new Error(`the banner file is not the levelup asset: ${attached.join(', ')}`);
      }
      const json = JSON.stringify(payload.components.map((c) => c.toJSON()));
      if (!json.includes('attachment://')) throw new Error('the banner is not referenced by the container');
      return payload.components.map((c) => c.toJSON());
    } finally {
      assets.readImage = originalRead;
    }
  });

  add('level-up card without the banner asset', async () => {
    const assets = app.assets;
    const originalRead = assets.readImage.bind(assets);
    assets.readImage = (name) => (String(name).includes('levelup') ? null : originalRead(name));
    try {
      const payload = await app.levelUp.buildCard({
        guild,
        member: user,
        level: 5,
        result: { rewards: {}, coins: 25 },
      });
      const json = JSON.stringify(payload.components.map((c) => c.toJSON()));
      if (!json.includes('LEVEL UP') && !json.includes('لفل')) {
        throw new Error('the text heading fallback is missing');
      }
      if ((payload.files || []).length) throw new Error('the fallback branch attached a file');
      return payload.components.map((c) => c.toJSON());
    } finally {
      assets.readImage = originalRead;
    }
  });

  add('boost thanks', () => {
    const { buildBoostThanks } = require(path.join(__dirname, '..', 'src', 'systems', 'boostThanks'));
    const payload = buildBoostThanks(app, guild, user);
    return payload.components.map((c) => c.toJSON());
  });

  add('server identity card', () => {
    const { serPayload } = require(path.join(__dirname, '..', 'src', 'systems', 'serverCard'));
    const payload = serPayload(app, guild, user);
    if (payload.embeds) return payload.embeds.map((e) => e.toJSON());
    return payload.components.map((c) => c.toJSON());
  });

  add('ticket panel', async () => {
    const payload = await app.tickets.panelPayload();
    return payload.components.map((c) => c.toJSON());
  });

  let failed = 0;
  for (const { name, fn } of checks) {
    try {
      const json = await fn();
      const size = JSON.stringify(json).length;
      if (!size) throw new Error('serialised to nothing');
      console.log(`ok   ${name} (${size} bytes of JSON)`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL ${name}: ${err.message}`);
    }
  }
  if (typeof world.cleanup === 'function') world.cleanup();
  console.log(`\npayload checks: ${checks.length - failed}/${checks.length} passed`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.log(`payload checks could not run: ${err.message}`);
  process.exit(1);
});
