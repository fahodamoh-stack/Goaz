'use strict';

const { AttachmentBuilder } = require('discord.js');
const { quick } = require('../utils/reply');
const { botHasPerms } = require('../utils/permissions');
const { fail, finish } = require('./helpers');
const { NO_PERMISSION } = require('./constants');
const { arabicDuration } = require('../utils/arabicDuration');
const { sendLog, logEmbed } = require('../logs/logger');

const cat = 'Channels';

function targetChannel(message, args) {
  const m = args[0] && args[0].match(/^<#(\d+)>$/);
  const ch = m ? message.guild.channels.cache.get(m[1]) : null;
  return { channel: ch || message.channel, consumed: ch ? 1 : 0 };
}

async function ensureBot(message, channel, perms) {
  if (botHasPerms(message.guild, channel, perms)) return true;
  await quick(message, NO_PERMISSION);
  return false;
}

function overwriteCommand({ name, description, usage, field, value, text }) {
  return {
    name,
    category: cat,
    description,
    usage,
    userPerm: 'ManageChannels',
    botPerms: ['ManageChannels'],
    cooldown: 'moderation',
    async run(ctx) {
      const { message, args } = ctx;
      const { channel } = targetChannel(message, args);
      if (!(await ensureBot(message, channel, ['ManageChannels']))) return;
      try {
        await channel.permissionOverwrites.edit(
          message.guild.id,
          { [field]: value },
          { reason: `${name} by ${message.author.id}` },
        );
      } catch (err) {
        return fail(message, err, name);
      }
      await finish(ctx, { text: `${text} <#${channel.id}>`, command: name, reason: text });
    },
  };
}

const clear = {
  name: 'مسح',
  category: cat,
  description: 'Delete a number of recent messages (1-100).',
  usage: 'مسح <count>',
  userPerm: 'ManageMessages',
  botPerms: ['ManageMessages'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args, app } = ctx;
    const n = Number(args[0]);
    if (!Number.isInteger(n) || n < 1 || n > 100) return quick(message, 'Give a number between 1 and 100.');
    let deleted;
    let msgs;
    try {
      // `before` keeps the command message out of the count — it is removed
      // explicitly after the confirmation goes out (see below).
      msgs = await message.channel.messages.fetch({ limit: n, before: message.id });
      // Tell the gateway logger this bulk delete is ours (it sends the transcript).
      (app.recentBulkDeletes ||= new Map()).set(message.channelId, Date.now());
      deleted = await message.channel.bulkDelete(msgs, true);
    } catch (err) {
      return fail(message, err, 'Clear');
    }
    const count = deleted?.size ?? 0;

    // Bulk-delete transcript (text file) so moderators can see what was cleared.
    try {
      const lines = [...(deleted?.values?.() || msgs?.values?.() || [])]
        .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0))
        .map((m) => {
          const time = m.createdAt ? m.createdAt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown time';
          const author = m.author ? `${m.author.tag || m.author.username || m.author.id} (${m.author.id})` : 'Unknown';
          const content = (m.content || '').replace(/\s+/g, ' ').trim() || '[no text content]';
          const extra = [];
          if (m.attachments?.size)
            extra.push(`attachments: ${[...m.attachments.values()].map((a) => a.url || a.name).join(', ')}`);
          if (m.embeds?.length) extra.push(`embeds: ${m.embeds.length}`);
          const suffix = extra.length ? ` (${extra.join(' | ')})` : '';
          return `[${time}] ${author}: ${content}${suffix}`;
        });
      if (lines.length) {
        const header = [
          `Bulk delete (مسح)`,
          `Channel: #${message.channel?.name || message.channelId} (${message.channelId})`,
          `Moderator: ${message.author?.tag || message.author?.id} (${message.author?.id})`,
          `Time: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`,
          `Messages: ${lines.length}`,
          '',
        ].join('\n');
        const file = new AttachmentBuilder(Buffer.from(header + lines.join('\n'), 'utf8'), {
          name: `bulk-delete-${message.channelId}-${Date.now()}.txt`,
        });
        const embed = logEmbed(
          'Bulk Messages Deleted',
          [
            { name: 'Moderator', value: `<@${message.author.id}> (${message.author.id})` },
            { name: 'Channel', value: `<#${message.channelId}>` },
            { name: 'Count', value: String(lines.length) },
            { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
          ],
          0xed4245,
          message.guild,
        );
        await sendLog(app, 'bulkDeleteLogs', { embeds: [embed], files: [file] });
      }
    } catch (_) {
      // transcript is best-effort; the delete itself already succeeded
    }

    await finish(ctx, {
      text: `Deleted ${count} message(s).`,
      command: 'مسح',
      reason: `${count} messages cleared`,
      quickReply: true,
    });
    // مسح cleans up after itself: the command message goes too, so a cleared
    // channel is left with nothing but the 5-second confirmation.
    await message.delete().catch(() => {});
  },
};

const lock = overwriteCommand({
  name: 'ق',
  description: 'Lock a channel for @everyone.',
  usage: 'ق [#channel]',
  field: 'SendMessages',
  value: false,
  text: 'Locked',
});
const unlock = overwriteCommand({
  name: 'ف',
  description: 'Unlock a channel for @everyone.',
  usage: 'ف [#channel]',
  field: 'SendMessages',
  value: null,
  text: 'Unlocked',
});
const hide = overwriteCommand({
  name: 'اخفي',
  description: 'Hide a channel from @everyone.',
  usage: 'اخفي [#channel]',
  field: 'ViewChannel',
  value: false,
  text: 'Hid',
});
const show = overwriteCommand({
  name: 'اظهر',
  description: 'Show a hidden channel to @everyone.',
  usage: 'اظهر [#channel]',
  field: 'ViewChannel',
  value: null,
  text: 'Showed',
});

const slow = {
  name: 'سلو',
  category: cat,
  description: 'Set slowmode in seconds (0 disables, max 21600).',
  usage: 'سلو <seconds> [#channel]',
  userPerm: 'ManageChannels',
  botPerms: ['ManageChannels'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const seconds = Number(args[0]);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600)
      return quick(message, 'Give seconds between 0 and 21600.');
    const { channel } = targetChannel(message, args.slice(1));
    if (!(await ensureBot(message, channel, ['ManageChannels']))) return;
    try {
      await channel.setRateLimitPerUser(seconds, `Slowmode by ${message.author.id}`);
    } catch (err) {
      return fail(message, err, 'Slowmode');
    }
    await finish(ctx, {
      text: seconds ? `اتظبط السلو مود على ${arabicDuration(seconds * 1000)} في <#${channel.id}>` : `اتشال السلو مود من <#${channel.id}>`,
      command: 'سلو',
      reason: arabicDuration(seconds * 1000),
    });
  },
};

module.exports = [clear, lock, unlock, slow, hide, show];
