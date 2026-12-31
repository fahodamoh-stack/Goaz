'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { formatDuration, parseTimestamp } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('seek')
    .setDescription('Jump to a time inside the current track (1:23, 83 or 1:02:03)')
    .addStringOption((option) =>
      option.setName('position').setDescription('Time to jump to').setRequired(true).setMaxLength(20),
    ),
  cooldownMs: 1500,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);

    const raw = interaction.options.getString('position', true);
    const ms = parseTimestamp(raw);
    if (ms === null) {
      throw new UserError('Give a time like `1:23`, `83` or `1:02:03`.', { code: 'BAD_TIME' });
    }
    if (!player.current) throw new UserError('Nothing is playing to seek in.', { code: 'NOTHING_TO_SEEK' });
    if (player.current.isLive)
      throw new UserError('This is a live stream; there is nothing to seek.', { code: 'LIVE' });

    const applied = await player.seekTo(ms);
    await respond(interaction, {
      embeds: [
        successEmbed(
          `Jumped to \`${formatDuration(applied)} / ${formatDuration(player.current.durationMs)}\` in **${player.current.title.slice(0, 60)}**.`,
        ),
      ],
    });
  },
};
