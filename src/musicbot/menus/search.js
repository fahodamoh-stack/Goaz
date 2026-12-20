'use strict';

const { requireUserVoice, requireBotVoicePermissions } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { truncate, formatDuration } = require('../utils/format');

/** Select menu attached to the /play search results. */
module.exports = {
  prefix: 'search',

  async handle({ interaction, services }) {
    const sessionId = interaction.customId.split(':')[1];
    const session = services.searchSessions.get(sessionId);

    if (!session) throw new UserError('This search expired. Run `/play` again.', { code: 'SESSION_EXPIRED' });
    if (session.userId !== interaction.user.id) {
      throw new UserError('This search belongs to someone else. Run your own `/play`.', { code: 'NOT_YOURS' });
    }

    const index = Number.parseInt(interaction.values[0], 10);
    const track = session.tracks[index];
    if (!track) throw new UserError('That result is no longer available.', { code: 'BAD_SELECTION' });

    const channel = requireUserVoice(interaction);
    requireBotVoicePermissions(channel, interaction.guild.members.me);

    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferUpdate().catch(() => {});
    }

    const player = services.players.getOrCreate(interaction.guildId, { textChannelId: interaction.channelId });
    const { added, skipped } = await player.enqueue([track], {
      channel,
      textChannelId: interaction.channelId,
    });

    if (added.length === 0) {
      if (skipped[0] && skipped[0].reason === 'duplicate') {
        throw new UserError('That song is already in the queue.', { code: 'DUPLICATE' });
      }
      throw new UserError('The queue is full.', { code: 'QUEUE_FULL' });
    }

    services.searchSessions.consume(sessionId);

    await respond(interaction, {
      embeds: [
        successEmbed(
          `Added **${truncate(track.title, 70)}** \`${formatDuration(track.durationMs)}\` to the queue.`,
          'Added to queue',
        ),
      ],
      components: [],
    });
  },
};
