'use strict';

const { requirePlayer, requireSameVoiceChannel } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');
const { UserError } = require('../utils/errors');

/** Select menu from /remove with no position given. */
module.exports = {
  prefix: 'remove',

  async handle({ interaction, services }) {
    const [, action, ownerId] = interaction.customId.split(':');
    if (action !== 'select') return;
    if (ownerId && ownerId !== interaction.user.id) {
      throw new UserError('Run `/remove` yourself to use this menu.', { code: 'NOT_YOURS' });
    }

    const player = requirePlayer(services.players, interaction.guildId);
    requireSameVoiceChannel(interaction, player);

    const index = Number.parseInt(interaction.values[0], 10);
    const removed = await player.removeAt(index);
    await respond(
      interaction,
      { embeds: [successEmbed(`Removed **${truncate(removed.title, 70)}**.`)], components: [] },
      { ephemeral: true },
    );
  },
};
