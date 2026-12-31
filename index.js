'use strict';

const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadConfig, validateConfig } = require('./src/utils/config');
const { isValidToken } = require('./src/utils/token');
const { Store } = require('./src/database/store');
const { createApp } = require('./src/app');
const { registerEvents } = require('./src/events');
const { handleUnhandledRejection, handleUncaughtException } = require('./src/utils/processHandlers');

const ROOT = __dirname;
const CRASH_GUARD_REL = path.join('data', '.crash-guard.json');
const CRASH_WINDOW_MS = 5 * 60 * 1000;
const CRASH_LIMIT = 3;
const CRASH_LOOP_DELAY_MS = 60 * 1000;

function readCrashGuard(root = ROOT) {
  try {
    const p = path.join(root, CRASH_GUARD_REL);
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const crashes = Array.isArray(raw.crashes) ? raw.crashes.filter((n) => Number.isFinite(n)) : [];
    return { crashes };
  } catch (_) {
    return { crashes: [] };
  }
}

function noteCrash(root = ROOT) {
  const now = Date.now();
  const p = path.join(root, CRASH_GUARD_REL);
  const guard = readCrashGuard(root);
  const crashes = guard.crashes.filter((t) => now - t <= CRASH_WINDOW_MS);
  crashes.push(now);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ crashes }, null, 2));
  } catch (_) {
    /* do not block fatal handling */
  }
  return { count: crashes.length, windowMs: CRASH_WINDOW_MS };
}

function createClient() {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildEmojisAndStickers,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildVoiceStates,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.GuildMember, Partials.User],
  });
}

// Flushes runtime state, then disconnects. On fatal crashes we skip persisting
// store data because in-memory state may be suspect (better to keep last good DB).
async function shutdown(app, client, reason = 'shutdown', options = {}) {
  const { persistStore = true, timeoutMs = 5000 } = options;
  console.log(`[main] ${reason}: shutting down (persistStore=${persistStore})`);
  const work = (async () => {
    try {
      try {
        app.levels.flushVoice();
      } catch (_) {
        /* best effort */
      }
      try {
        app.security?.stop?.();
      } catch (_) {
        /* best effort */
      }
      try {
        app.tickets.clearTimers();
      } catch (_) {
        /* best effort */
      }
      try {
        app.tempVoice.clearTimers();
      } catch (_) {
        /* best effort */
      }
      try {
        app.games?.clearTimers?.();
        app.gamesAr?.clearTimers?.();
      } catch (_) {
        /* best effort */
      }
      try {
        app.voice.stop();
      } catch (_) {
        /* best effort */
      }
      for (const t of app.timers || []) {
        try {
          clearInterval(t);
        } catch (_) {
          /* ignore */
        }
      }
      try {
        require('./src/bot777').shutdown();
      } catch (_) {
        /* 777 was never loaded */
      }
      if (persistStore) {
        try {
          app.store.flush();
        } catch (err) {
          console.error(`[main] store flush failed: ${err && err.message ? err.message : err}`);
        }
      } else {
        console.error(
          '[main] skipping store flush after fatal error to avoid overwriting healthy data with suspect state',
        );
      }
    } finally {
      try {
        await client.destroy();
      } catch (_) {
        /* already closed */
      }
    }
  })();
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
}

async function main() {
  // .env is the single source of truth: override any stale DISCORD_TOKEN in the shell environment.
  require('dotenv').config({ path: path.join(ROOT, '.env'), override: true });
  const config = loadConfig(ROOT);
  const problems = validateConfig(config);
  if (problems.length) {
    console.error(`[main] config.json is invalid:\n - ${problems.join('\n - ')}`);
    process.exit(1);
  }
  const token = String(process.env.GLORY_BOT_TOKEN || process.env.DISCORD_TOKEN || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (!isValidToken(token)) {
    console.error('[main] DISCORD_TOKEN is missing or malformed. Put it in .env (see .env.example).');
    process.exit(1);
  }
  const voiceOnly = process.env.GLORY_VOICE_ONLY === '1' || process.env.GLORY_VOICE_ONLY === 'true';
  const voiceOnlyChannelId = String(process.env.GLORY_VOICE_CHANNEL_ID || '').trim() || null;

  const store = new Store(
    process.env.GLORY_DATA_FILE
      ? path.resolve(ROOT, process.env.GLORY_DATA_FILE)
      : path.join(ROOT, 'data', 'milan-db.json'),
  );
  const client = createClient();
  const app = createApp({ client, config, store, rootDir: ROOT });
  try {
    require('./src/systems/badwords').initBadWords(app);
  } catch (err) {
    console.error(`[badwords] failed to initialize badwords storage: ${err && err.message ? err.message : err}`);
  }
  app.voiceOnly = voiceOnly;
  app.voiceOnlyChannelId = voiceOnlyChannelId;
  if (!voiceOnly) app.assets.registerFonts();
  registerEvents(client, app);

  // Maintenance: clean stale temp/staging/log/backup files and report sizes.
  try {
    const maintenance = require('./src/utils/maintenance');
    const runCleanup = () => {
      try {
        const dataDir = path.dirname(store.filePath || path.join(ROOT, 'data', 'milan-db.json'));
        const res = maintenance.runMaintenance({ rootDir: ROOT, dataDir, logsDir: path.join(ROOT, 'logs') });
        const cleaned = Object.values(res).reduce((a, b) => a + b, 0);
        if (cleaned > 0) console.log(`[maintenance] cleanup: ${JSON.stringify(res)}`);
        const stats = maintenance.collectStorageStats({ rootDir: ROOT, dataDir, logsDir: path.join(ROOT, 'logs') });
        const free = stats.freeMb == null ? '' : ` free=${stats.freeMb}MB`;
        console.log(
          `[storage] data=${maintenance.formatBytes(stats.dataBytes)} (backups=${maintenance.formatBytes(stats.backupsBytes)} musicLogs=${maintenance.formatBytes(stats.musicLogsBytes)} tmp=${maintenance.formatBytes(stats.tmpBytes)}) logs=${maintenance.formatBytes(stats.logsBytes)} assets=${maintenance.formatBytes(stats.assetsBytes)} node_modules=${maintenance.formatBytes(stats.nodeModulesBytes)}${free}`,
        );
        if (stats.freeMb != null && stats.freeMb < 100) {
          console.warn('[storage] WARNING: low free disk space (under 100 MB); check data/tmp, logs and ~/.npm cache');
        }
      } catch (err) {
        console.error(`[maintenance] cleanup failed: ${err && err.message ? err.message : err}`);
      }
    };
    runCleanup();
    app.timers.push(setInterval(runCleanup, 6 * 60 * 60 * 1000));
  } catch (err) {
    console.error(`[maintenance] unavailable: ${err && err.message ? err.message : err}`);
  }

  // Periodic RAM log (for Orihost measurements; not a guarantee of panel limits).
  const logMemory = (label = 'periodic') => {
    try {
      const m = process.memoryUsage();
      const mb = (v) => `${Math.round((v / 1024 / 1024) * 10) / 10}MB`;
      console.log(
        `[memory:${label}] rss=${mb(m.rss)} heapUsed=${mb(m.heapUsed)} heapTotal=${mb(m.heapTotal)} external=${mb(m.external)} arrayBuffers=${mb(m.arrayBuffers || 0)} uptimeMin=${Math.round(process.uptime() / 60)}`,
      );
    } catch (_) {
      /* ignore */
    }
  };
  logMemory('startup');
  app.timers.push(setInterval(() => logMemory('periodic'), 5 * 60 * 1000));

  // Periodic cache sweep (config.cacheSweep): frees discord.js caches, decoded
  // images and stale timers so a small host does not grow without limit. Live
  // games, open tickets and temp voice rooms are always skipped.
  try {
    const { startCacheSweeper } = require('./src/systems/cacheSweeper');
    startCacheSweeper(app);
  } catch (err) {
    console.error(`[cache-sweep] unavailable: ${err && err.message ? err.message : err}`);
  }

  let closing = false;
  const stop = async (signal) => {
    if (closing) return;
    closing = true;
    await shutdown(app, client, signal, { persistStore: true, timeoutMs: 5000 });
    process.exit(0);
  };
  process.once('SIGINT', () => {
    void stop('SIGINT');
  });
  process.once('SIGTERM', () => {
    void stop('SIGTERM');
  });
  process.on('unhandledRejection', (err) => {
    handleUnhandledRejection(err, console);
  });
  process.on('uncaughtException', (err) => {
    if (closing) return;
    closing = true;
    void handleUncaughtException(err, {
      logger: console,
      noteCrashFn: () => noteCrash(ROOT),
      crashLimit: CRASH_LIMIT,
      crashWindowMs: CRASH_WINDOW_MS,
      crashLoopDelayMs: CRASH_LOOP_DELAY_MS,
      shutdownFn: () => shutdown(app, client, 'uncaughtException', { persistStore: false, timeoutMs: 5000 }),
    });
  });
  client.on('error', (err) => console.error(`[client] ${err.message}`));
  client.on('warn', (msg) => console.warn(`[client] ${msg}`));

  await client.login(token.trim());
  try {
    require('./start').clearPendingBoot(ROOT);
  } catch (_) {
    /* start.js helper unavailable */
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[main] failed to start: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { createClient, shutdown, main };
