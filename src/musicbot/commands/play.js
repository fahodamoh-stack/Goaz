'use strict';

const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
const { requireUserVoice, requireBotVoicePermissions } = require('../utils/guards');
const { infoEmbed, successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { formatDuration, truncate } = require('../utils/format');
const { queueUpload, describeUpload } = require('../music/uploadPlay');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a song by name or link (YouTube, Spotify, SoundCloud, etc.)')
    .addStringOption((option) =>
      option.setName('query').setDescription('Song name or link').setRequired(false).setMaxLength(500),
    )
    .addStringOption((option) =>
      option
        .setName('playlist')
        .setDescription('Playlist/album URL to enqueue fully')
        .setRequired(false)
        .setMaxLength(500),
    )
    .addAttachmentOption((option) =>
      option
        .setName('file')
        .setDescription('An audio file to play (mp3, m4a, wav, flac, ogg, opus, webm…)')
        .setRequired(false),
    ),
  cooldownMs: 1500,

  async execute({ interaction, services }) {
    const { config, engine, players, searchSessions, logger } = services;
    const playlistInput = interaction.options.getString('playlist');
    const queryInput = interaction.options.getString('query');
    const fileInput =
      typeof interaction.options.getAttachment === 'function' ? interaction.options.getAttachment('file') : null;
    const query = String(playlistInput || queryInput || '').trim();
    if (!query && !fileInput) {
      throw new UserError('Provide a song name/link, a playlist URL, or attach an audio file.', {
        code: 'EMPTY_QUERY',
      });
    }

    let channel;
    try {
      channel = requireUserVoice(interaction);
    } catch (e) {
      const fixedId = String(services.config.fixedVoiceChannelId || '');
      if (fixedId) {
        const fixed =
          interaction.guild.channels.cache.get(fixedId) ||
          (await interaction.guild.channels.fetch(fixedId).catch(() => null));
        if (fixed && fixed.isVoiceBased && fixed.isVoiceBased()) channel = fixed;
      }
      if (!channel) throw e;
    }
    requireBotVoicePermissions(channel, interaction.guild.members.me);

    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply().catch(() => {});
    }

    const requester = { id: interaction.user.id, name: interaction.user.username };

    // An uploaded file: same pipeline as a search result, played from disk.
    if (fileInput) {
      const track = await queueUpload({
        services,
        guildId: interaction.guildId,
        channel,
        textChannelId: interaction.channelId,
        attachment: fileInput,
        requester,
      });
      await interaction.editReply({
        embeds: [successEmbed(`Added **${truncate(track.title, 80)}** — ${describeUpload(track)}.`, 'Added to queue')],
      });
      logger.info('play upload', { guildId: interaction.guildId, title: track.title, upload: track.upload });
      return;
    }

    const player = players.getOrCreate(interaction.guildId, { textChannelId: interaction.channelId });
    const isUrl = Boolean(engine.registry.forUrl(query));

    if (isUrl) {
      const resolved = await engine.resolve(query, { requester });
      const tracks = resolved.tracks || [];
      const playlistTitle = resolved.playlistTitle || null;
      const { added, skipped } = await player.enqueue(tracks, {
        channel,
        textChannelId: interaction.channelId,
        sourceUrl: query,
      });

      if (added.length === 0) {
        const reason = skipped[0] ? skipped[0].reason : 'unknown';
        if (reason === 'duplicate')
          throw new UserError('That song/playlist is already in the queue (or all tracks were duplicates).', {
            code: 'DUPLICATE',
          });
        if (reason === 'full')
          throw new UserError(`The queue is full (${config.queueLimit} tracks).`, { code: 'QUEUE_FULL' });
        throw new UserError('I could not add that link.', { code: 'ADD_FAILED' });
      }

      const label = playlistTitle
        ? `playlist **${truncate(playlistTitle, 60)}**`
        : `**${truncate(added[0].title, 80)}**`;
      const reasonCounts = {};
      for (const s of skipped) reasonCounts[s.reason || 'unknown'] = (reasonCounts[s.reason || 'unknown'] || 0) + 1;
      const skippedText =
        skipped.length > 0
          ? `\nSkipped: ${Object.entries(reasonCounts)
              .map(([k, v]) => `${v} ${k}`)
              .join(', ')}`
          : '';
      const description =
        added.length === 1 && !playlistTitle
          ? `Added ${label} • \`${formatDuration(added[0].durationMs)}\`${skippedText}`
          : `Added **${added.length}** tracks${playlistTitle ? ` from ${label}` : ''}.${skippedText}\nSource items detected: **${tracks.length}**.`;
      await interaction.editReply({ embeds: [successEmbed(description, 'Added to queue')] });
      logger.info('play url', {
        guildId: interaction.guildId,
        query,
        added: added.length,
        skipped: skipped.length,
        playlist: Boolean(playlistTitle),
      });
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
        `**${index + 1}.** ${truncate(track.title, 70)}\n${truncate(track.artist || 'Unknown', 40)} • \`${track.isLive ? 'LIVE' : formatDuration(track.durationMs)}\``,
    );

    const embed = infoEmbed(lines.join('\n\n'), `Search Results: ${truncate(query, 60)}`).setFooter({
      text: 'Glory • Select a track below',
    });

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`search:${sessionId}`)
      .setPlaceholder('Choose a song')
      .addOptions(
        results.map((track, index) => ({
          label: truncate(track.title, 95),
          description: `${formatDuration(track.durationMs)}${track.artist ? ` • ${truncate(track.artist, 40)}` : ''}`,
          value: String(index),
        })),
      );

    await interaction.editReply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] });
  },
};
