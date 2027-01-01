'use strict';

const { securityCard, COLORS } = require('./cards');
const { securityEvent, alertOwner } = require('./log');
const { isTrusted } = require('./trust');
const { warn } = require('../utils/errors');

// Honeypot room.
//
// A channel nobody is supposed to talk in. Any message from a member who is not
// on the trust list is punished on the spot (kick or ban per config) and the
// message is deleted. Bots and webhooks are ignored by default so an
// integration posting there cannot get a member banned.
const CFG_KEY = 'security.honeypot.config';

const DEFAULTS = Object.freeze({
  enabled: false,
  channelIds: [],
  action: 'kick', // 'kick' | 'ban'
  deleteMessage: true,
  purgeRecent: 0, // extra messages from the same author in that room
  exemptBots: true,
  alertOwner: false,
});

function cfg(app) {
  const fromConfig = app.config?.security?.honeypot;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  if (merged.action !== 'kick' && merged.action !== 'ban') merged.action = 'kick';
  merged.channelIds = (Array.isArray(merged.channelIds) ? merged.channelIds : []).map(String).filter(Boolean);
  merged.purgeRecent = Math.max(0, Number(merged.purgeRecent) || 0);
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  app.store.setPath(CFG_KEY, { ...current, ...patch });
  return cfg(app);
}

function isHoneypotChannel(app, channelId, config = cfg(app)) {
  if (!config.enabled) return false;
  return config.channelIds.includes(String(channelId || ''));
}

/**
 * Punish + clean up. Returns true when the message was consumed.
 */
async function handleMessage(app, message) {
  const config = cfg(app);
  if (!config.enabled) return false;
  if (!message?.guild || !message.author) return false;
  if (!isHoneypotChannel(app, message.channelId, config)) return false;
  if (config.exemptBots && (message.author.bot || message.webhookId)) return false;

  const member = message.member;
  if (member && isTrusted(app, member)) return false;

  if (config.deleteMessage) {
    try {
      await message.delete();
    } catch (err) {
      warn('security', `could not delete a honeypot message ${message.id}`, err);
    }
  }

  // Extra cleanup: the same author's recent messages in the trap room.
  if (config.purgeRecent > 0 && message.channel?.messages?.fetch) {
    try {
      const recent = await message.channel.messages.fetch({ limit: Math.min(100, config.purgeRecent + 1) });
      let removed = 0;
      for (const m of recent.values()) {
        if (removed >= config.purgeRecent) break;
        if (String(m.author?.id) !== String(message.author.id)) continue;
        if (m.id === message.id) continue;
        if (m.deletable === false) continue;
        await m.delete().catch(() => {});
        removed += 1;
      }
    } catch (err) {
      warn('security', 'could not purge recent honeypot messages', err);
    }
  }

  const reason = `Honeypot: message in <#${message.channelId}>`;
  let result;
  let ok = false;
  if (config.action === 'ban') {
    try {
      await message.guild.members.ban(message.author.id, { reason, deleteMessageSeconds: 3600 });
      result = 'banned';
      ok = true;
    } catch (err) {
      warn('security', `could not ban honeypot offender ${message.author.id}`, err);
      result = 'ban failed (permissions or role order)';
    }
  } else if (member) {
    try {
      await member.kick(reason);
      result = 'kicked';
      ok = true;
    } catch (err) {
      warn('security', `could not kick honeypot offender ${message.author.id}`, err);
      result = 'kick failed (permissions or role order)';
    }
  } else {
    result = 'member is not in the server';
  }

  await securityEvent(app, {
    title: 'honeypot triggered',
    lines: [
      { name: 'Member', value: `<@${message.author.id}> (${message.author.id})` },
      { name: 'Room', value: `<#${message.channelId}>` },
      { name: 'Action', value: `${config.action === 'ban' ? 'ban' : 'kick'} — ${result}` },
      { name: 'Message', value: String(message.content || '(no text)').slice(0, 300) },
      { name: 'Message deleted', value: config.deleteMessage ? 'yes' : 'no' },
    ],
    color: COLORS.error,
  });

  if (config.alertOwner && ok) {
    await alertOwner(app, message.guild, {
      title: 'honeypot',
      lines: [
        `A member entered the honeypot room <#${message.channelId}>.`,
        `Member: <@${message.author.id}> (${message.author.id})`,
        `Action: ${result}`,
      ],
    });
  }

  // A short notice in the trap room, deleted by the quick-reply timer style.
  try {
    await message.channel.send({
      embeds: [
        securityCard({
          title: 'Honeypot',
          lines: [`<@${message.author.id}> entered the honeypot room: ${result}.`],
          color: COLORS.error,
        }),
      ],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    warn('security', 'could not post the honeypot notice', err);
  }
  return true;
}

module.exports = { CFG_KEY, DEFAULTS, cfg, setConfig, isHoneypotChannel, handleMessage };
