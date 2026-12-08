'use strict';

const { ChannelType } = require('discord.js');
const { AuditLogEvent, auditActor, auditFields, diffFields, logEvent, nowField, wasRecentAction } = require('../logs');
const { COLORS } = require('../utils/embeds');

function overwriteSignature(channel) {
  const cache = channel && channel.permissionOverwrites && channel.permissionOverwrites.cache;
  if (!cache || typeof cache.values !== 'function') return '';
  return JSON.stringify([...cache.values()].map((overwrite) => ({
    id: overwrite.id,
    type: overwrite.type,
    allow: overwrite.allow && overwrite.allow.bitfield ? overwrite.allow.bitfield.toString() : '0',
    deny: overwrite.deny && overwrite.deny.bitfield ? overwrite.deny.bitfield.toString() : '0',
  })).sort((a, b) => String(a.id).localeCompare(String(b.id))));
}

module.exports = [
  {
    name: 'channelCreate',
    execute: async (client, channel) => {
      if (!channel.guild) return;
      const category = channel.type === ChannelType.GuildCategory;
      const actor = await auditActor(channel.guild, [AuditLogEvent.ChannelCreate], channel.id);
      await logEvent(client, category ? 'Category Created' : 'Channel Created', [
        { name: 'Channel', value: `${channel} (\`${channel.id}\`)` },
        { name: 'Channel ID', value: channel.id },
        { name: 'Type', value: String(channel.type), inline: true },
        ...auditFields(actor),
        nowField(),
      ], COLORS.success);
    },
  },
  {
    name: 'channelDelete',
    execute: async (client, channel) => {
      if (!channel.guild) return;
      const category = channel.type === ChannelType.GuildCategory;
      const actor = await auditActor(channel.guild, [AuditLogEvent.ChannelDelete], channel.id);
      await logEvent(client, category ? 'Category Deleted' : 'Channel Deleted', [
        { name: 'Channel', value: `${channel.name} (\`${channel.id}\`)` },
        { name: 'Channel ID', value: channel.id },
        { name: 'Type', value: String(channel.type), inline: true },
        ...auditFields(actor),
        nowField(),
      ], COLORS.error);
    },
  },
  {
    name: 'channelUpdate',
    execute: async (client, oldChannel, newChannel) => {
      if (!newChannel.guild || wasRecentAction(`channelupdate:${newChannel.id}`)) return;

      const permissionChanged = overwriteSignature(oldChannel) !== overwriteSignature(newChannel);
      const actor = await auditActor(newChannel.guild, [AuditLogEvent.ChannelUpdate], newChannel.id);

      if (permissionChanged) {
        await logEvent(client, 'Permission Changes', [
          { name: 'Channel', value: `${newChannel} (\`${newChannel.id}\`)` },
          { name: 'Channel ID', value: newChannel.id },
          ...auditFields(actor),
          { name: 'Before', value: overwriteSignature(oldChannel).slice(0, 1024) || '*None*' },
          { name: 'After', value: overwriteSignature(newChannel).slice(0, 1024) || '*None*' },
          nowField(),
        ], COLORS.warn);
      }

      const changes = diffFields([
        ['Name', oldChannel.name, newChannel.name],
        ['Topic', oldChannel.topic, newChannel.topic],
        ['Position', oldChannel.rawPosition, newChannel.rawPosition],
        ['NSFW', oldChannel.nsfw, newChannel.nsfw],
        ['Slowmode', oldChannel.rateLimitPerUser, newChannel.rateLimitPerUser],
      ]);
      if (!changes.length) return;
      await logEvent(client, 'Channel Updated', [
        { name: 'Channel', value: `${newChannel} (\`${newChannel.id}\`)` },
        { name: 'Channel ID', value: newChannel.id },
        ...auditFields(actor),
        ...changes,
        nowField(),
      ], COLORS.info);
    },
  },
];
