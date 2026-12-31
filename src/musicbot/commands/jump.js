'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('jump')
    .setDescription('Jump straight to a track in the queue (the number from /queue)')
    .addIntegerOption((option) =>
      option.setName('position').setDescription('Queue position (see /queue)').setMinValue(1).setRequired(true),
    ),
  cooldownMs: 1000,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const position = interaction.options.getInteger('position', true);
    const queued = player.snapshot().queueSize;
    if (position > queued) {
      throw new UserError(
        queued === 0 ? 'The queue is empty.' : `There are only ${queued} track${queued === 1 ? '' : 's'} in the queue.`,
        { code: 'BAD_POSITION' },
      );
    }
    const track = await player.jumpTo(position - 1);
    await respond(interaction, {
      embeds: [successEmbed(`Now playing **${truncate(track.title, 70)}** (was #${position}).`)],
    });
  },
};
