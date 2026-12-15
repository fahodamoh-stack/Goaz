'use strict';

const { ActivityType, Events } = require('discord.js');
const { loadApplicationEmojis } = require('../utils/emoji');
const { registerSlash } = require('../slash');
const { restoreTempBans } = require('../moderation/moderation');
const { catchUpForumThanks } = require('../systems/forum');
const { startDailyStats } = require('../systems/stats');
const { prime: primeInvites } = require('../systems/invites');
const { ensureOpen: ensureDailyPartnerOpen } = require('../systems/dailyPartner');
const roleImages = require('../systems/roleImages');
const { ensureLogChannels } = require('../logs/logChannels');
const backup = require('../systems/backup');
const { warn } = require('../utils/errors');

// Discovers the single guild: config.guildId when set, otherwise the first guild.
function discoverGuild(app) {
  const { client, settings } = app;
  const guild = (settings.guildId && client.guilds.cache.get(settings.guildId)) || client.guilds.cache.first();
  if (guild) app._guildId = guild.id;
  return guild || null;
}

// ready order: presence -> application emojis -> ticket panel -> color panel -> slash -> voice.
async function execute(app) {
  if (app.readyDone) {
    console.log('[ready] already initialised; skipping duplicate startup');
    return false;
  }
  app.readyDone = true;
  const { client, config } = app;
  const guild = discoverGuild(app);

  try {
    client.user.setPresence({ activities: [{ name: config.activity, type: ActivityType.Watching }], status: 'online' });
  } catch (err) {
    warn('ready', 'could not set presence', err);
  }
  await loadApplicationEmojis(client);
  // Every panel refresh is best-effort: one deleted message must never abort
  // the rest of startup.
  const step = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      warn('ready', `${label} failed`, err);
    }
  };
  // Music-worker mode: skip every other system (no command panels, no
  // slash registration, no 24/7 voice seat) — Lavalink + music only, so
  // many worker bots can each own one voice room at a time.
  if (app.isMusicWorker) {
    await step('music setup', async () => {
      await app.music.init();
      if (guild) await app.music.refreshStoredPanels(guild);
    });
    // Sit idle in the worker's own home room between jobs.
    if (guild) await step('worker home seat', () => app.music.seatHome(guild));
    console.log(`[ready] music worker ${app.workerTag || ''} online as ${client.user.tag}`);
    return true;
  }
  // Role-image settings live in the DB collection and load automatically;
  // first run seeds it from config.json (guarded, never re-seeds duplicates).
  await step('role images database load', () => {
    const map = roleImages.loadRoleImages(app);
    console.log(`[roleImages] loaded ${Object.keys(map).length} role image record(s) from the database`);
  });
  // Paced: every refresh is a fetch + an edit, and firing them back-to-back
  // on boot is exactly the request burst that gets a shared host IP rate
  // limited. A quarter second between panels is invisible to users.
  const pace = async (label, fn) => {
    await step(label, fn);
    await new Promise((resolve) => setTimeout(resolve, 250));
  };
  await pace('ticket panel refresh', () => app.tickets.refreshPanel());
  await pace('color panel refresh', () => app.reactionRoles.refreshPanel());
  await pace('games panel refresh', () => app.gamesPanel.refreshPanel());
  await pace('picture panel refresh', () => app.picturePanel.refreshPanel());
  if (guild) await pace('shop panel refresh', () => app.shop.refreshPanel(guild));

  if (guild) {
    try {
      await primeInvites(guild);
    } catch (err) {
      warn('ready', 'invite snapshot failed', err);
    }
    try {
      await registerSlash(app, guild);
    } catch (err) {
      warn('ready', 'slash registration failed', err);
    }
    const removed = app.tickets.cleanup(guild);
    if (removed) console.log(`[tickets] removed ${removed} record(s) of deleted channels`);
    app.tickets.restoreExpiryTimers();
    app.levels.seedVoice(client);
    await step('forum catch-up', () => catchUpForumThanks(app));
    // Split log rooms in the logs category (idempotent: missing ones only).
    await step('log rooms setup', () => ensureLogChannels(app, guild));
    // First roles/channels snapshot for /rec (only when none is stored yet,
    // so a restart never overwrites the last known-good structure).
    await step('temp voice timers', () => app.tempVoice.restoreTimers());
    await step('temp voice panel', () => app.tempVoice.ensurePanelChannel());
    // Music: autostart the local Lavalink when needed and refresh any
    // stored music panels to the current format. Never blocks voice join.
    await step('daily partner opening', () => ensureDailyPartnerOpen(app, guild));
    await step('music setup', async () => {
      await app.music.init();
      await app.music.refreshStoredPanels(guild);
    });
    await step('backup snapshot', () => {
      if (!backup.getSnapshot(app, guild.id)) {
        backup.takeSnapshot(app, guild);
        console.log('[backup] initial roles/channels snapshot saved');
      }
    });
    startDailyStats(app);
  } else {
    console.warn('[ready] the bot is not in any server; slash commands were not registered');
  }
  restoreTempBans(app);

  // Workers mode: the main bot plays nothing itself (the audio nodes do), so
  // it never takes the 24/7 seat — a second bot parked in a music room is
  // exactly what nobody wants. A manual .voicejoin still works.
  if (config.music && config.music.mode === 'workers') {
    console.log('[voice] workers mode: the main bot stays out of voice (audio nodes own the rooms)');
  } else {
    app.voice.seedDefault();
    const target = app.settings.voiceChannel;
    console.log(`[voice] startup target=${target || 'none'}`);
    if (target) {
      await step('voice join', async () => {
        const joined = await app.voice.join(target);
        console.log(`[voice] startup join result=${joined}`);
      });
    }
    app.voice.startWatchdog();
  }

  const flusher = setInterval(() => app.levels.flushVoice(Date.now(), true), 5 * 60 * 1000);
  if (typeof flusher.unref === 'function') flusher.unref();
  app.timers.push(flusher);
  console.log(`[ready] logged in as ${client.user.tag}`);
  return true;
}

module.exports = { name: Events.ClientReady, once: true, execute, discoverGuild };
