'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { baseEmbed, infoEmbed } = require('../utils/embeds');
const { formatDuration, progressBar, truncate, loopLabel, statusLabel } = require('../utils/format');
const { sourceEmoji } = require('../utils/sourceEmoji');

module.exports = {
  data: new SlashCommandBuilder().setName('nowplaying').setDescription('Show the song that is playing now'),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    const snapshot = player.snapshot();

    if (!snapshot.current) {
      await respond(interaction, { embeds: [infoEmbed('Nothing is playing right now.', 'Now Playing')] });
      return;
    }

    const track = snapshot.current;
    const totalLabel = track.isLive ? 'LIVE' : formatDuration(track.durationMs);
    const elapsedLabel = track.isLive ? 'LIVE' : formatDuration(snapshot.elapsedMs);
    const embed = baseEmbed()
      .setTitle(`${sourceEmoji(track)}${truncate(track.title, 100)}`)
      .setDescription(`${progressBar(snapshot.elapsedMs, track.durationMs)}\n\`${elapsedLabel} / ${totalLabel}\``)
      .addFields(
        { name: 'Artist', value: truncate(track.artist || 'Unknown', 40), inline: true },
        { name: 'Requested by', value: truncate(track.requesterName || 'Unknown', 40), inline: true },
        { name: 'Status', value: statusLabel(snapshot.status), inline: true },
        { name: 'Volume', value: `${snapshot.volume}%`, inline: true },
        { name: 'Loop', value: loopLabel(snapshot.loopMode), inline: true },
        { name: 'Queue', value: `${snapshot.queueSize}`, inline: true },
        { name: 'Quality', value: snapshot.qualityLabel, inline: true },
        { name: 'Music bot', value: truncate(snapshot.botLabel, 40), inline: true },
      );

    if (track.thumbnail) embed.setThumbnail(track.thumbnail);
    if (track.url) embed.setURL(track.url);

    await respond(interaction, { embeds: [embed] });
  },
};
