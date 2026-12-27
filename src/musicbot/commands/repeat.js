'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed, infoEmbed } = require('../utils/embeds');
const { loopLabel } = require('../utils/format');
const { LOOP_MODES } = require('../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('repeat')
    .setDescription('Set repeat mode (off, track, queue)')
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('off, track or queue')
        .setRequired(false)
        .addChoices(
          { name: 'Off', value: 'off' },
          { name: 'Track', value: 'track' },
          { name: 'Queue', value: 'queue' },
        ),
    ),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);
    const mode = interaction.options.getString('mode');
    if (!mode) {
      const next = await player.cycleLoop();
      await respond(interaction, { embeds: [successEmbed(`Repeat mode is now **${loopLabel(next)}**.`)] });
      return;
    }
    if (!LOOP_MODES.includes(mode)) throw new Error(`Invalid loop mode ${mode}`);
    requireSameVoiceChannel(interaction, player);
    const applied = await player.setLoop(mode);
    await respond(interaction, {
      embeds: [
        applied === 'off' ? infoEmbed('Repeat is off.') : successEmbed(`Repeat mode is now **${loopLabel(applied)}**.`),
      ],
    });
  },
};
