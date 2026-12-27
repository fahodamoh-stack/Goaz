'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requireUserVoice, requireBotVoicePermissions } = require('../utils/guards');
const { successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('artist')
    .setDescription('Play all tracks from a Spotify artist (albums/singles, oldest to newest)')
    .addStringOption((option) =>
      option.setName('url').setDescription('Spotify artist URL').setRequired(true).setMaxLength(500),
    ),
  cooldownMs: 3000,

  async execute({ interaction, services }) {
    const { engine, players, logger, config } = services;
    const url = interaction.options.getString('url', true).trim();
    if (!/^https?:\/\/open\.spotify\.com\/(intl-[a-z-]+\/)?artist\/[A-Za-z0-9]+/i.test(url)) {
      throw new UserError('Please provide a valid Spotify artist URL.', { code: 'BAD_ARTIST_URL' });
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
    if (!interaction.deferred && !interaction.replied) await interaction.deferReply().catch(() => {});

    const requester = { id: interaction.user.id, name: interaction.user.username };
    const player = players.getOrCreate(interaction.guildId, { textChannelId: interaction.channelId });

    const { tracks, playlistTitle, artistName, totalAlbums } = await engine.resolve(url, { requester });
    const { added, skipped } = await player.enqueue(tracks, {
      channel,
      textChannelId: interaction.channelId,
      sourceUrl: url,
    });

    if (added.length === 0) {
      const reason = skipped[0] ? skipped[0].reason : 'unknown';
      if (reason === 'duplicate') throw new UserError('Those tracks are already in the queue.', { code: 'DUPLICATE' });
      if (reason === 'full')
        throw new UserError(`The queue is full (${config.queueLimit} tracks).`, { code: 'QUEUE_FULL' });
      throw new UserError('I could not add that artist.', { code: 'ADD_FAILED' });
    }

    const label = truncate(artistName || playlistTitle || 'Artist', 80);
    const extra = [];
    if (totalAlbums) extra.push(`${totalAlbums} albums/singles`);
    if (skipped.length > 0) extra.push(`skipped ${skipped.length} duplicate/full/unavailable`);
    const suffix = extra.length ? `\n${extra.join(' • ')}` : '';
    await interaction.editReply({
      embeds: [successEmbed(`Added **${added.length}** tracks from **${label}**.${suffix}`, 'Artist queued')],
    });
    logger.info('artist queued', { guildId: interaction.guildId, url, added: added.length, skipped: skipped.length });
  },
};
