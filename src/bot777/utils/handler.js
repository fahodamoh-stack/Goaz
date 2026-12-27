'use strict';

const fs = require('fs');
const path = require('path');
const { Collection } = require('discord.js');
const { PREFIX } = require('../config');
const lang = require('../utils/lang');
const { e } = require('../utils/emojis');
const { checkGlobal, setGlobal, checkCommand, setCommand, remainingSeconds } = require('../utils/cooldown');

function loadCommands(client) {
  client.commands = new Collection();
  const base = path.join(__dirname, '..', 'commands');
  const categories = fs.existsSync(base) ? fs.readdirSync(base) : [];
  for (const cat of categories) {
    const catDir = path.join(base, cat);
    if (!fs.statSync(catDir).isDirectory()) continue;
    for (const file of fs.readdirSync(catDir).filter((f) => f.endsWith('.js'))) {
      const cmd = require(path.join(catDir, file));
      if (!cmd || !cmd.name || typeof cmd.execute !== 'function') continue;
      cmd.category = cmd.category || cat;
      client.commands.set(cmd.name.toLowerCase(), cmd);
      for (const alias of cmd.aliases || []) {
        client.commands.set(String(alias).toLowerCase(), cmd);
      }
    }
  }
  console.log(
    `[commands] loaded ${new Set(client.commands.values()).size} commands (${client.commands.size} names/aliases)`,
  );
}

function parseMessage(content) {
  const raw = content.trim();
  const lower = raw.toLowerCase();
  const p = PREFIX.toLowerCase();
  if (!lower.startsWith(p)) return null;
  const rest = raw.slice(PREFIX.length).trim(); // supports "777hunt" and "777 hunt"
  if (!rest) return { name: 'prefix', args: [] };
  const parts = rest.split(/\s+/);
  const name = parts.shift().toLowerCase();
  return { name, args: parts };
}

async function handleMessage(message, client) {
  try {
    if (!message || message.author?.bot) return false;
    if (!message.content) return false;
    const parsed = parseMessage(message.content);
    if (!parsed) return false;

    const cmd = client.commands.get(parsed.name);
    if (!cmd) return false;

    // Global cooldown (20s)
    const g = checkGlobal(message.author.id);
    if (!g.ok) {
      await message
        .reply({ content: `${e('cooldown')} ${lang.cooldown(remainingSeconds(g.remainingMs))}` })
        .catch(() => {});
      return true;
    }

    // Per-command cooldown (can only be longer)
    if (cmd.cooldown) {
      const c = checkCommand(message.author.id, cmd.name, cmd.cooldown);
      if (!c.ok) {
        await message
          .reply({ content: `${e('cooldown')} ${lang.cooldown(remainingSeconds(c.remainingMs))}` })
          .catch(() => {});
        return true;
      }
    }

    // Mark cooldowns before execute (TTL recorded so stale map entries can be swept)
    setGlobal(message.author.id);
    if (cmd.cooldown) setCommand(message.author.id, cmd.name, cmd.cooldown);

    await cmd.execute(message, parsed.args, client);
    return true;
  } catch (err) {
    console.error('[777 command error]', err);
    try {
      await message.reply({ content: `${e('error')} ${lang.genericError}` });
    } catch {
      /* reply failure must not mask the original error */
    }
    return true;
  }
}

module.exports = { loadCommands, handleMessage, parseMessage };
