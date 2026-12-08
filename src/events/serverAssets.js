'use strict';

const {
  AuditLogEvent,
  auditActor,
  auditFields,
  logEvent,
  nowField,
} = require('../logs');
const { COLORS } = require('../utils/embeds');

function emojiLabel(emoji) {
  if (!emoji) return 'Unknown';
  const text = emoji.name ? `<:${emoji.name}:${emoji.id}>` : String(emoji);
  return `${text} (\`${emoji.id || 'unknown'}\`)`;
}

// discord.js only exposes `webhooksUpdate`, so webhook create/delete are read
// from the Audit Logs on a short poll and each audit entry is logged once.
async function scanWebhooks(client, state, announce) {
  for (const guild of client.guilds.cache.values()) {
    for (const [type, title] of [
      [AuditLogEvent.WebhookCreate, 'Webhook Created'],
      [AuditLogEvent.WebhookDelete, 'Webhook Deleted'],
    ]) {
      let logs = null;
      try {
        logs = await guild.fetchAuditLogs({ type, limit: 10 });
      } catch {
        continue;
      }
      for (const entry of logs.entries.values()) {
        if (state.seen.has(entry.id)) continue;
        state.seen.add(entry.id);
        if (!announce || entry.createdTimestamp < state.startedAt) continue;
        const target = entry.target;
        await logEvent(client, title, [
          { name: 'Webhook', value: target ? `${target.name || 'Webhook'} (\`${target.id || 'unknown'}\`)` : 'Unknown' },
          { name: 'Webhook ID', value: target && target.id ? String(target.id) : 'Unknown' },
          ...auditFields(entry.executor || null),
          nowField(),
        ], COLORS.info);
      }
    }
  }
}

module.exports = [
  {
    name: 'emojiCreate',
    execute: async (client, emoji) => {
      if (!emoji.guild) return;
      const actor = await auditActor(emoji.guild, [AuditLogEvent.EmojiCreate], emoji.id);
      await logEvent(client, 'Emoji Created', [
        { name: 'Emoji', value: emojiLabel(emoji) },
        { name: 'Emoji ID', value: emoji.id },
        ...auditFields(actor),
        nowField(),
      ], COLORS.success);
    },
  },
  {
    name: 'emojiDelete',
    execute: async (client, emoji) => {
      if (!emoji.guild) return;
      const actor = await auditActor(emoji.guild, [AuditLogEvent.EmojiDelete], emoji.id);
      await logEvent(client, 'Emoji Deleted', [
        { name: 'Emoji', value: emojiLabel(emoji) },
        { name: 'Emoji ID', value: emoji.id },
        ...auditFields(actor),
        nowField(),
      ], COLORS.error);
    },
  },
  {
    name: 'clientReady',
    once: true,
    execute: async (client) => {
      const state = { seen: new Set(), startedAt: Date.now() };
      await scanWebhooks(client, state, false);
      setInterval(() => {
        scanWebhooks(client, state, true).catch((err) => {
          client.logger?.debug?.(`Webhook audit watcher failed: ${err.message}`);
        });
      }, 60_000).unref();
    },
  },
];
