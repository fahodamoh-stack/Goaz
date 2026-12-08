'use strict';

// .env is the single source of truth: override any stale DISCORD_TOKEN
// that may exist in the shell/Windows environment.
require('dotenv').config({ override: true });

const fs = require('node:fs');
const path = require('node:path');
const {
  Client,
  GatewayIntentBits,
  Partials,
} = require('discord.js');

const { config, root } = require('./src/utils/config');
const { db } = require('./src/database/store');
const logger = require('./src/utils/logger');

const token = String(process.env.DISCORD_TOKEN || '')
  .trim()
  .replace(/^["']|["']$/g, '');

if (!token || /your_bot_token|paste|here/i.test(token)) {
  logger.error('DISCORD_TOKEN is missing or still a placeholder. Copy .env.example to .env and paste your real bot token.');
  process.exit(1);
}

if (token.split('.').length !== 3 || token.length < 50) {
  logger.error('DISCORD_TOKEN format looks wrong. It must be the Bot token (3 dot-separated parts), not a client secret or OAuth token.');
  process.exit(1);
}

const client = new Client({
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
  allowedMentions: { parse: ['users', 'roles'] },
});

client.config = config;
client.logger = logger;
client.guildId = config.guildId;

function loadEvents() {
  const eventsDir = path.join(root, 'src', 'events');
  for (const file of fs.readdirSync(eventsDir).filter((f) => f.endsWith('.js'))) {
    const loaded = require(path.join(eventsDir, file));
    const events = Array.isArray(loaded) ? loaded : [loaded];
    for (const event of events) {
      const listener = (...args) => {
        Promise.resolve(event.execute(client, ...args)).catch((err) => {
          logger.error(`Event "${event.name}" failed: ${err.stack || err.message}`);
        });
      };
      if (event.once) client.once(event.name, listener);
      else client.on(event.name, listener);
    }
  }
  logger.info(`Loaded events from ${fs.readdirSync(eventsDir).length} file(s).`);
}

let retryTimer = null;
async function login() {
  try {
    await client.login(token);
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  } catch (err) {
    if (/invalid token|unauthorized|401|authentication/i.test(err.message)) {
      logger.error('Login failed: Discord rejected this token.');
      logger.error('Fix: Developer Portal > your app > Bot > Reset Token, copy the NEW token, replace the DISCORD_TOKEN line in .env, then run npm start again.');
      process.exit(1);
    }
    logger.error(`Login failed: ${err.message}. Retrying in 10 seconds...`);
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(login, 10_000);
    retryTimer.unref();
  }
}

async function shutdown(signal) {
  logger.warn(`${signal} received. Saving data and shutting down...`);
  try {
    await db.flush();
  } catch (err) {
    logger.error(`Final save failed: ${err.message}`);
  }
  client.destroy();
  process.exit(0);
}

process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection:', reason));
process.on('uncaughtException', (err) => logger.error('Uncaught exception:', err.stack || err.message));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

(async () => {
  await db.init();
  loadEvents();
  await login();
})();
