'use strict';

// Definitive check: dumps the guild's voice_states from GUILD_CREATE so we
// can see whether the bot is actually seated in a voice channel.
const path = require('path');
const { Client, GatewayIntentBits, Events } = require('discord.js');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), override: true });

async function main() {
  const token = String(process.env.GLORY_BOT_TOKEN || process.env.DISCORD_TOKEN || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(token);
  await new Promise((r) => {
    if (client.isReady()) r();
    else client.once(Events.ClientReady, r);
  });
  const guild = client.guilds.cache.first();
  const states = guild.voiceStates.cache;
  console.log(`[check] guild=${guild.name} voice states=${states.size}`);
  for (const vs of states.values()) {
    console.log(`[check] user=${vs.id} channel=${vs.channelId} mute=${vs.mute} deaf=${vs.deaf}`);
  }
  const botState = states.get(client.user.id);
  console.log(`[check] BOT in voice: ${botState ? botState.channelId : 'NO'}`);
  client.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error(`[check] fatal: ${err.message}`);
  process.exit(1);
});
