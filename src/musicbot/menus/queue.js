'use strict';

const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');
const { UserError } = require('../utils/errors');

/** "Jump to a track" menu on the /queue message. */
module.exports = {
  prefix: 'queue',

  async handle({ interaction, services }) {
    const [, action, ownerId] = interaction.customId.split(':');
    if (action !== 'jump') return;
    if (ownerId && ownerId !== interaction.user.id) {
      throw new UserError('Run `/queue` yourself to use this menu.', { code: 'NOT_YOURS' });
    }

    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);

    const index = Number.parseInt(interaction.values[0], 10);
    const track = await player.jumpTo(index);
    await respond(
      interaction,
      { embeds: [successEmbed(`Jumped to **${truncate(track.title, 70)}**.`)] },
      { ephemeral: true },
    );
  },
};
