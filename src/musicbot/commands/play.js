'use strict';

const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
const { requireUserVoice, requireBotVoicePermissions } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { infoEmbed, successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { formatDuration, truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a song by name or link (YouTube, Spotify, SoundCloud, etc.)')
    .addStringOption((option) =>
      option.setName('query').setDescription('Song name or link (YouTube/Spotify/SoundCloud/...)').setRequired(true).setMaxLength(500),
    ),
  cooldownMs: 1500,

  async execute({ interaction, services }) {
    const { config, engine, players, searchSessions, logger } = services;
    const query = interaction.options.getString('query', true).trim();
    if (!query) throw new UserError('Write a song name or a link.', { code: 'EMPTY_QUERY' });

    const channel = requireUserVoice(interaction);
    requireBotVoicePermissions(channel, interaction.guild.members.me);

    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply().catch(() => {});
    }

    const requester = { id: interaction.user.id, name: interaction.user.username };
    const player = players.getOrCreate(interaction.guildId, { textChannelId: interaction.channelId });
    const isUrl = Boolean(engine.registry.forUrl(query));

    if (isUrl) {
      const { tracks, playlistTitle } = await engine.resolve(query, { requester });
      const { added, skipped } = await player.enqueue(tracks, {
        channel,
        textChannelId: interaction.channelId,
      });

      if (added.length === 0) {
        const reason = skipped[0] ? skipped[0].reason : 'unknown';
        if (reason === 'duplicate') throw new UserError('That song is already in the queue.', { code: 'DUPLICATE' });
        if (reason === 'full') throw new UserError(`The queue is full (${config.queueLimit} tracks).`, { code: 'QUEUE_FULL' });
        throw new UserError('I could not add that link.', { code: 'ADD_FAILED' });
      }

      const label = playlistTitle ? `playlist **${truncate(playlistTitle, 60)}**` : `**${truncate(added[0].title, 80)}**`;
      const extra = skipped.length > 0 ? `\nSkipped ${skipped.length} duplicate/full entries.` : '';
      const description =
        added.length === 1
          ? `Added ${label} ? \`${formatDuration(added[0].durationMs)}\`${extra}`
          : `Added **${added.length}** tracks from ${label}.${extra}`;
      await interaction.editReply({ embeds: [successEmbed(description, 'Added to queue')] });
      logger.info('play url', { guildId: interaction.guildId, query, added: added.length });
      return;
    }

    const results = await engine.search(query, { limit: config.searchResultsLimit, requester });
    if (results.length === 0) {
      throw new UserError('No results found. Try different words or paste a link.', { code: 'NO_RESULTS' });
    }

    const sessionId = searchSessions.create({
      kind: 'search',
      userId: interaction.user.id,
      guildId: interaction.guildId,
      query,
      tracks: results,
    });

    const lines = results.map(
      (track, index) =>
        `**${index + 1}.** ${truncate(track.title, 70)}\n> ${truncate(track.artist || 'Unknown artist', 40)} ? \`${formatDuration(track.durationMs)}\``,
    );

    const embed = infoEmbed(lines.join('\n'), `Results for “${truncate(query, 60)}”`).setFooter({
      text: 'Pick a track from the menu below',
    });

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`search:${sessionId}`)
      .setPlaceholder('Choose a song')
      .addOptions(
        results.map((track, index) => ({
          label: truncate(track.title, 95),
          description: `${formatDuration(track.durationMs)}${track.artist ? ` ? ${truncate(track.artist, 40)}` : ''}`,
          value: String(index),
        })),
      );

    await interaction.editReply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] });
  },
};
