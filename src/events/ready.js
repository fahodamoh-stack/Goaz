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
const bot777Emojis = require('../bot777/utils/emojis');
const bot777 = require('../bot777');
const musicEmojis = require('../musicbot/emojis');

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
  // R1: enable the 777 coin bridge once the real guild id is known (never guild 0).
  // The lazy call inside handleMessage remains as a fallback.
  if (app._guildId && app._guildId !== '0') {
    try {
      bot777.configureBridge(app);
    } catch (err) {
      warn('ready', '777 coin bridge configure failed', err);
    }
  }

  try {
    client.user.setPresence({ activities: [{ name: config.activity, type: ActivityType.Watching }], status: 'online' });
  } catch (err) {
    warn('ready', 'could not set presence', err);
  }

  // Voice-only worker mode: sit in a voice channel and do nothing else.
  if (app.voiceOnly) {
    const target = app.voiceOnlyChannelId || app.settings.voiceChannel || config.channels?.voice247 || null;
    console.log(`[ready] voice-only mode enabled; target=${target || 'none'}`);
    if (target) {
      app.store.setPath('settings.voiceChannel', target);
      try {
        const joined = await app.voice.join(target);
        console.log(`[voice] startup join result=${joined}`);
      } catch (err) {
        warn('ready', 'voice join failed', err);
      }
    } else {
      warn('ready', 'voice-only mode has no GLORY_VOICE_CHANNEL_ID / configured voice channel');
    }
    app.voice.startWatchdog();
    try {
      await bot777Emojis.verifyApplicationEmojis(client);
    } catch (err) {
      warn('777', 'emoji verification failed', err);
    }
    try {
      await musicEmojis.verifyApplicationEmojis(client);
    } catch (err) {
      warn('music', 'emoji verification failed', err);
    }
    console.log(`[ready] logged in as ${client.user.tag} (voice-only)`);
    return true;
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
  const refreshAllPanels = async () => {
    await pace('ticket panel refresh', () => app.tickets.refreshPanel());
    await pace('color panel refresh', () => app.reactionRoles.refreshPanel());
    await pace('games panel refresh', () => app.gamesPanel.refreshPanel());
    await pace('picture panel refresh', () => app.picturePanel.refreshPanel());
    if (guild) await pace('shop panel refresh', () => app.shop.refreshPanel(guild));
  };
  await refreshAllPanels();
  // Hourly: delete the old panel messages and send fresh ones for every panel.
  const panelTimer = setInterval(
    () => {
      refreshAllPanels().catch((err) => warn('ready', 'hourly panel refresh failed', err));
    },
    60 * 60 * 1000,
  );
  if (typeof panelTimer.unref === 'function') panelTimer.unref();
  app.timers.push(panelTimer);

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
    app.tickets.restoreDeleteTimers();
    app.levels.seedVoice(client);
    await step('forum catch-up', () => catchUpForumThanks(app));
    // Split log rooms in the logs category (idempotent: missing ones only).
    await step('log rooms setup', () => ensureLogChannels(app, guild));
    // Anti-nuke keeps its own live snapshot of channels/roles for restores.
    try {
      const seeded = app.antiNuke ? app.antiNuke.seed(guild) : { channels: 0, roles: 0 };
      console.log(`[antiNuke] snapshots: ${seeded.channels} channel(s), ${seeded.roles} role(s)`);
      // Without View Audit Log Discord sends no audit entries and anti-nuke
      // can never see who did what: say it out loud instead of failing quiet.
      const me = guild.members?.me;
      if (me && !me.permissions?.has?.('ViewAuditLog')) {
        console.warn('[antiNuke] the bot lacks View Audit Log: anti-nuke cannot see executors until it is granted');
      }
    } catch (err) {
      warn('antiNuke', 'snapshot seed failed', err);
    }
    // First roles/channels snapshot for /rec (only when none is stored yet,
    // so a restart never overwrites the last known-good structure).
    await step('temp voice timers', () => app.tempVoice.restoreTimers());
    await step('temp voice panel', () => app.tempVoice.ensurePanelChannel());
    await step('daily partner opening', () => ensureDailyPartnerOpen(app, guild));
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

  const flusher = setInterval(() => app.levels.flushVoice(Date.now(), true), 5 * 60 * 1000);
  if (typeof flusher.unref === 'function') flusher.unref();
  app.timers.push(flusher);
  try {
    await bot777Emojis.verifyApplicationEmojis(client);
  } catch (err) {
    warn('777', 'emoji verification failed', err);
  }
  try {
    await musicEmojis.verifyApplicationEmojis(client);
  } catch (err) {
    warn('music', 'emoji verification failed', err);
  }
  try {
    const { onMusicReady } = require('../musicbot/bridge');
    await onMusicReady(app);
  } catch (err) {
    warn('music', 'music ready hook failed', err);
  }
  console.log(`[ready] logged in as ${client.user.tag}`);
  return true;
}

module.exports = { name: Events.ClientReady, once: true, execute, discoverGuild };
