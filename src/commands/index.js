'use strict';

const { config } = require('../utils/config');
const { prefix } = require('../utils/settings');
const { isAdmin, missingBotPermissions } = require('../utils/permissions');
const { cooldowns } = require('../utils/cooldowns');
const { resolveTarget } = require('../utils/resolve');
const { logAdminAction } = require('../logs');
const { resolveEmoji } = require('../utils/emojis');
const logger = require('../utils/logger');

const FAILURE_RE = /^(?:you don't have permission!|member not found!|invalid command usage!|slow down!|command failed:|i can't moderate|unknown command!)/i;

function replyText(payload) {
  if (typeof payload === 'string') return payload;
  return (payload && payload.content) || '';
}

// One success reaction per execution, only on a genuinely successful command.
async function addSuccessReaction(message) {
  const emoji = config.commandSuccessEmoji;
  if (!emoji || !message || typeof message.react !== 'function') return false;
  const cached = message.reactions && message.reactions.cache && message.reactions.cache.get(emoji);
  if (cached && cached.me === true) return false;
  const identifier = await resolveEmoji(message.client, emoji);
  try {
    await message.react(identifier);
    return true;
  } catch (err) {
    const expected = /unknown message|missing access|message not found/i.test(err.message);
    (expected ? logger.debug : logger.warn)(`Command success reaction ${emoji} could not be added: ${err.message}`);
    return false;
  }
}

const registry = new Map();

for (const file of ['general', 'moderation', 'channel', 'messages', 'roles', 'tickets', 'panels', 'welcome', 'setup', 'voice']) {
  for (const command of require(`./${file}`)) {
    registry.set(command.name, command);
    for (const alias of command.aliases || []) {
      if (!registry.has(alias.toLowerCase())) registry.set(alias.toLowerCase(), command);
    }
  }
}

function deleteMessage(message) {
  if (message.deletable) message.delete().catch(() => {});
}

function scheduleDelete(message, ms) {
  if (!message || !message.deletable) return;
  setTimeout(() => message.delete().catch(() => {}), ms).unref();
}

async function quickReply(message, content) {
  try {
    const sent = await message.channel.send({ content, allowedMentions: { parse: [] } });
    scheduleDelete(sent, 5000);
  } catch (err) {
    logger.debug(`Reply failed: ${err.message}`);
  }
}

async function handleMessage(message, client) {
  if (!message.guild || message.author.bot || !message.content) return false;

  const p = prefix();
  let content = message.content.trim();
  let backtickSay = content.startsWith('`');

  // Mention prefix: "@Glory .help" or "@Glory help" both run a command.
  const botId = client.user && client.user.id;
  const mention = botId ? new RegExp(`^<@!?${botId}>\\s*`).exec(content) : null;
  const usedMention = Boolean(mention);
  if (mention) {
    content = content.slice(mention[0].length).trim();
    backtickSay = content.startsWith('`');
    if (!content) content = 'help';
  }

  // "say" requires the dot prefix (.say). Other commands can run without prefix.
  const startsWithPrefix = content.startsWith(p);
  let raw;
  if (backtickSay) {
    raw = content.slice(1).trim();
  } else if (startsWithPrefix) {
    raw = content.slice(p.length).trim();
  } else if (usedMention) {
    raw = content.trim();
  } else {
    // No-prefix mode: only accept if it matches a known command name/alias.
    const first = content.trim().split(/\s+/)[0]?.toLowerCase();
    if (!first) return false;
    const maybe = registry.get(first);
    if (!maybe) return false;
    // Never run "say" without dot prefix.
    if (maybe.name === 'say') return false;
    raw = content.trim();
  }
  if (!raw) return false;

  let name;
  let args;
  if (backtickSay) {
    name = 'say';
    args = raw.split(/\s+/).filter(Boolean);
  } else {
    const parts = raw.split(/\s+/);
    name = parts[0].toLowerCase();
    args = parts.slice(1);
    if (name === 'وارن' && args[0] === 'كلو') {
      name = 'وارن كلو';
      args = args.slice(1);
    }
  }

  const command = registry.get(name);
  if (!command) {
    await quickReply(message, 'Unknown command!');
    deleteMessage(message);
    return true;
  }

  if ((command.admin || command.setup) && !isAdmin(message.member)) {
    await quickReply(message, "You don't have permission!");
    deleteMessage(message);
    return true;
  }

  const missing = missingBotPermissions(message.guild, message.channel, command.botPerms || []);
  if (missing.length) {
    await quickReply(message, "You don't have permission!");
    deleteMessage(message);
    return true;
  }

  const cooldown = command.cooldown ?? config.cooldowns.default ?? 3;
  const left = cooldowns.check(message.author.id, command.name, cooldown);
  if (left > 0) {
    await quickReply(message, `Slow down! Try again in ${left}s.`);
    deleteMessage(message);
    return true;
  }

  const replies = [];
  const state = { success: true };
  const ctx = {
    client,
    config,
    registry,
    message,
    guild: message.guild,
    channel: message.channel,
    member: message.member,
    args,
    resolve: () => resolveTarget(message, args),
    reply: async (payload) => {
      if (FAILURE_RE.test(replyText(payload))) state.success = false;
      const options = typeof payload === 'string'
        ? { content: payload, allowedMentions: { parse: [] } }
        : { allowedMentions: { parse: [] }, ...payload };
      const sent = await message.channel.send(options);
      replies.push(sent);
      return sent;
    },
    logAdmin: async (action, options = {}) => logAdminAction(client, {
      action,
      moderator: message.author,
      target: options.target || null,
      command: message.content,
      reason: options.reason,
      duration: options.duration,
      channel: message.channel,
      extra: options.extra || [],
      dedupe: options.dedupe || [],
    }),
  };

  // For immediate-delete commands, remove the member's command message BEFORE
  // running, so the output appears cleanly without the original command.
  if (command.deleteImmediately) deleteMessage(message);

  try {
    await command.run(ctx);
  } catch (err) {
    state.success = false;
    logger.error(`Command "${command.name}" failed: ${err.stack || err.message}`);
    await quickReply(message, `Command failed: ${err.message}`);
  }

  if (state.success) {
    // A command that deletes its own invocation cannot be reacted to.
    if (!command.noSuccessReaction && !command.deleteImmediately) await addSuccessReaction(message);
    if (!command.deleteImmediately) scheduleDelete(message, config.commandDeleteMs || 5000);
  } else {
    deleteMessage(message);
  }
  const keep = command.keepMs || config.replyDeleteMs || 8000;
  for (const reply of replies) scheduleDelete(reply, keep);
  return true;
}

module.exports = { registry, handleMessage, addSuccessReaction };
