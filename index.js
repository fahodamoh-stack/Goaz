'use strict';

const path = require('path');
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadConfig, validateConfig } = require('./src/utils/config');
const { isValidToken } = require('./src/utils/token');
const { Store } = require('./src/database/store');
const { createApp } = require('./src/app');
const { registerEvents } = require('./src/events');

const ROOT = __dirname;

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

// Flushes voice sessions and the database, then disconnects.
async function shutdown(app, client, reason = 'shutdown') {
  console.log(`[main] ${reason}: flushing data`);
  try {
    app.levels.flushVoice();
    app.tickets.clearTimers();
    app.tempVoice.clearTimers();
    app.voice.stop();
    for (const t of app.timers) clearInterval(t);
    try { require('./src/bot777').shutdown(); } catch (_) { /* 777 was never loaded */ }
    app.store.flush();
  } finally {
    try {
      await client.destroy();
    } catch (_) { /* already closed */ }
  }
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
  const token = String(process.env.GLORY_BOT_TOKEN || process.env.DISCORD_TOKEN || '').trim().replace(/^["']|["']$/g, '');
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

  let closing = false;
  const stop = async (signal) => {
    if (closing) return;
    closing = true;
    await shutdown(app, client, signal);
    process.exit(0);
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.on('unhandledRejection', (err) => console.error(`[main] unhandled rejection: ${err && err.message ? err.message : err}`));
  process.on('uncaughtException', (err) => console.error(`[main] uncaught exception: ${err.message}`));
  client.on('error', (err) => console.error(`[client] ${err.message}`));
  client.on('warn', (msg) => console.warn(`[client] ${msg}`));

  await client.login(token.trim());
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[main] failed to start: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { createClient, shutdown, main };
