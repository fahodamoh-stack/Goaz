'use strict';

const { EmbedBuilder } = require('discord.js');
const { buildMusicHelp } = require('./helpText');
const { quick, scheduleDelete, timings } = require('../utils/reply');

/**
 * `.m` - the music help for the prefix side of the bot.
 *
 * It is the same content as `/help`, built from the live command registry, so
 * the two can never disagree about what the music system supports.
 */
const musicHelp = {
  name: 'm',
  aliases: ['music', 'اغاني', 'موسيقى'],
  category: 'Music',
  description: 'Show every music command and what the panel buttons do.',
  usage: 'm',
  async run({ app, message }) {
    const music = app.music;
    if (!music) {
      await quick(message, 'The music system is not running.');
      return;
    }
    const help = buildMusicHelp({
      registry: music.registry,
      config: music.services.config,
      sources: music.services.engine.sources,
    });
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Music')
      .setDescription('Everything the music system can do.')
      .setFooter({ text: 'Glory' });
    for (const section of help.sections) {
      if (section.value.length <= 1000) {
        embed.addFields({ name: section.name, value: section.value });
        continue;
      }
      // Split long sections rather than lose the tail to Discord's field limit.
      const lines = section.value.split('\n');
      let chunk = [];
      let part = 1;
      const flush = () => {
        if (!chunk.length) return;
        embed.addFields({ name: part === 1 ? section.name : `${section.name} (cont.)`, value: chunk.join('\n') });
        chunk = [];
        part += 1;
      };
      for (const line of lines) {
        if (chunk.join('\n').length + line.length + 1 > 1000) flush();
        chunk.push(line);
      }
      flush();
    }
    const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => null);
    if (sent) scheduleDelete(sent, timings.admin);
  },
};

module.exports = { musicHelp };
