'use strict';

// .emojiset - put the Goaz emoji set on the bot itself.
//
// Owner only: it writes to the application's emoji set and to config.json.
// ".emojiset" reports what a run would do; ".emojiset upload" does it.

const { EmbedBuilder } = require('discord.js');
const { adminReply } = require('../utils/reply');
const emojiSet = require('../systems/emojiSet');

const ACCENT = 0x9295ff;

function report(result) {
  const lines = [];
  lines.push(
    result.applied
      ? `**${result.created.length}** created · **${result.skipped.length}** already there · **${result.written}** config keys written`
      : `**${result.total - result.skipped.length}** to create · **${result.skipped.length}** already there · **${result.keys.length}** config keys to write`,
  );
  if (result.created.length) lines.push(`\nCreated: ${result.created.map((e) => `<:${e.name}:${e.id}>`).join(' ')}`);
  if (result.keys.length) {
    lines.push(`\nWired: ${result.keys.slice(0, 12).map((k) => `\`${k.key}\``).join(', ')}${result.keys.length > 12 ? ` and ${result.keys.length - 12} more` : ''}`);
  }
  if (result.failed.length) lines.push(`\nFailed: ${result.failed.map((f) => `\`${f.name}\` (${f.reason})`).join(', ')}`);
  if (result.problems?.length) lines.push(`\nSkipped files: ${result.problems.join('; ')}`);
  if (!result.applied) lines.push('\nRun `.emojiset upload` to do it.');
  return lines.join('\n');
}

const emojiset = {
  name: 'emojiset',
  aliases: ['eset'],
  category: 'Admin',
  description: 'Upload the Goaz emoji set as application emojis and write their ids into the config.',
  usage: 'emojiset [upload]',
  access: 'owner',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const upload = String((args || [])[0] || '').toLowerCase() === 'upload';
    let result;
    try {
      result = await emojiSet.run({
        client: app.client,
        config: app.config,
        rootDir: app.rootDir,
        apply: upload,
      });
    } catch (err) {
      return adminReply(message, {
        embeds: [
          new EmbedBuilder()
            .setColor(0xe87979)
            .setTitle('Emoji set failed')
            .setDescription(`\`\`\`${String(err?.message || err).slice(0, 900)}\`\`\``)
            .setFooter({ text: 'Goaz' }),
        ],
      });
    }
    if (!result.ok) {
      return adminReply(message, {
        embeds: [
          new EmbedBuilder()
            .setColor(0xe7b968)
            .setTitle('Emoji set cannot run')
            .setDescription(result.reason || 'Unknown reason')
            .setFooter({ text: 'Goaz' }),
        ],
        allowedMentions: { parse: [] },
      });
    }
    return adminReply(message, {
      embeds: [
        new EmbedBuilder()
          .setColor(ACCENT)
          .setTitle(upload ? 'Emoji set uploaded' : 'Emoji set (dry run)')
          .setDescription(report(result))
          .setFooter({ text: `Goaz · ${result.total} emojis in the set` }),
      ],
      allowedMentions: { parse: [] },
    });
  },
};

module.exports = [emojiset];
