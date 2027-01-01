'use strict';

const { quick } = require('../utils/reply');
const { isAdmin, isOwner, isRoleManager, isLevelManager, isSuperuserOrOwner, botHasPerms } = require('../utils/permissions');
const { describeError, warn } = require('../utils/errors');

const NO_PERMISSION = "You don't have permission!";

function loadAll() {
  return [
    ...require('./general'),
    ...require('./moderationCommands'),
    ...require('./channelCommands'),
    ...require('./roleCommands'),
    ...require('./admin'),
    ...require('./logCommands'),
    ...require('./ticketCommands'),
    ...require('./securityCommands'),
    ...require('./dashboardCommand'),
    ...require('./levelCommands'),
    ...require('./shopCommands'),
    ...require('./autoResponder'),
    ...require('./emojiSet'),
  ];
}

class Registry {
  constructor(commands = loadAll()) {
    this.list = commands;
    this.map = new Map();
    for (const cmd of commands) {
      for (const key of [cmd.name, ...(cmd.aliases || [])]) {
        const k = key.toLowerCase();
        if (this.map.has(k)) throw new Error(`duplicate command key: ${k}`);
        this.map.set(k, cmd);
      }
    }
  }

  get(name) {
    return this.map.get(String(name).toLowerCase()) || null;
  }
}

// Splits "<prefix|@bot><name> <rest>" into {prefixed, command, name, rest, args}. Two-word names are tried first.
function parseMessage(app, content, registry) {
  let text = String(content || '').trim();
  if (!text) return null;
  // Forgiving prefix: a fullwidth/Arabic dot typed instead of "." still counts as the prefix.
  text = text.replace(/^[\uFF0E\u06D4]/, '.');
  let prefixed = false;
  let backtick = false;
  const botId = app.client.user?.id;
  const mentionRe = botId ? new RegExp(`^<@!?${botId}>\\s*`) : null;
  const prefix = app.settings.prefix;
  if (mentionRe && mentionRe.test(text)) {
    text = text.replace(mentionRe, '');
    prefixed = true;
  } else if (prefix && text.startsWith(prefix)) {
    text = text.slice(prefix.length).trimStart();
    prefixed = true;
  } else if (text.startsWith('/') && /[\p{L}\p{N}]/u.test(text[1] || '')) {
    text = text.slice(1); // "/rst" typed in chat works like "rst"
  } else if (text.startsWith('`say')) {
    text = text.slice(1);
    prefixed = true;
    backtick = true;
  }
  const m = text.match(/^(\S+)(?:[ \t]+(\S+))?/);
  if (!m) return null;
  // Forgiving command names: a trailing "." or "," (common at sentence ends) is ignored.
  const cleanToken = (t) => String(t || '').replace(/[.,!?;:\u061F\u060C\u061B\uFF0E]+$/u, '');
  let command = null;
  let consumed = m[1].length;
  let name = cleanToken(m[1]);
  if (m[2]) {
    const two = registry.get(`${cleanToken(m[1])} ${cleanToken(m[2])}`);
    if (two) {
      command = two;
      name = `${cleanToken(m[1])} ${cleanToken(m[2])}`;
      consumed = m[0].length;
    }
  }
  if (!command) command = registry.get(cleanToken(m[1]));
  if (backtick && (!command || command.name !== 'say')) return null;
  const rest = text.slice(consumed).replace(/^[ \t]+/, '');
  return { prefixed, command, name, rest, args: rest.split(/\s+/).filter(Boolean) };
}

function hasAccess(app, member, cmd) {
  if (!member) return false;
  if (cmd.access === 'owner') return isOwner(member, app);
  if (cmd.access === 'admin') return isAdmin(member, app);
  if (cmd.access === 'roleManager') return isRoleManager(member, app);
  if (cmd.access === 'levelManager') return isLevelManager(member, app);
  if (cmd.access === 'superuser') return isSuperuserOrOwner(app, member);
  if (cmd.userPerm) return isAdmin(member, app) || member.permissions.has(cmd.userPerm);
  return true;
}

// Returns true when the message was consumed as a command (including "Unknown command!").
async function handleCommand(app, message) {
  const registry = app.registry;
  const parsed = parseMessage(app, message.content, registry);
  if (!parsed) return false;
  const { command, prefixed } = parsed;
  if (!command) {
    if (prefixed && /[\p{L}\p{N}]/u.test(parsed.name)) {
      await quick(message, 'Unknown command!');
      return true;
    }
    return false;
  }
  // With the prefix cleared (setprefix none) every command runs bare, even the
  // ones that normally insist on a prefix.
  const noPrefixMode = app.settings.prefix === '';
  if (!prefixed && command.noPrefix === false && !noPrefixMode) return false;

  if (!hasAccess(app, message.member, command)) {
    await quick(message, NO_PERMISSION);
    return true;
  }
  if (command.botPerms && !botHasPerms(message.guild, message.channel, command.botPerms)) {
    await quick(message, NO_PERMISSION);
    return true;
  }
  const seconds = app.config.cooldowns[command.cooldown || 'default'] ?? app.config.cooldowns.default;
  const left = app.cooldowns.hit(message.author.id, command.name, seconds);
  if (left > 0) {
    await quick(message, `Please wait ${Math.ceil(left / 1000)}s before using this command again.`);
    return true;
  }
  try {
    await command.run({ app, message, args: parsed.args, rest: parsed.rest, command, registry });
  } catch (err) {
    warn('commands', `command ${command.name} failed`, err);
    await quick(message, `Command failed: ${describeError(err)}`);
  }
  return true;
}

module.exports = { Registry, parseMessage, handleCommand, hasAccess, NO_PERMISSION };
