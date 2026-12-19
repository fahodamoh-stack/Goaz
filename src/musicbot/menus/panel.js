'use strict';

const { requireSameVoiceChannel, requireUserVoice } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');
const { UserError } = require('../utils/errors');

/** The "jump to a track" select menu on the panel itself. */
module.exports = {
  prefix: 'panel',

  async handle({ interaction, services }) {
    const player = services.players.get(interaction.guildId);
    if (!player) throw new UserError('Nothing is playing in this server. Use /play first.', { code: 'NO_PLAYER' });
    if (player.connection) requireSameVoiceChannel(interaction, player);
    else requireUserVoice(interaction);

    const index = Number.parseInt(interaction.values[0], 10);
    const track = await player.jumpTo(index);
    await respond(
      interaction,
      { embeds: [successEmbed(`Jumped to **${truncate(track.title, 70)}**.`)] },
      { ephemeral: true },
    );
  },
};
