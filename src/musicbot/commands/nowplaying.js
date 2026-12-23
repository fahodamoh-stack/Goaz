'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { requirePlayer } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { baseEmbed, infoEmbed } = require('../utils/embeds');
const { formatDuration, progressBar, truncate, loopLabel } = require('../utils/format');
const { sourceEmoji } = require('../utils/sourceEmoji');
const em = require('../emojis');

module.exports = {
  data: new SlashCommandBuilder().setName('nowplaying').setDescription('Show the song that is playing now'),
  cooldownMs: 800,
  async execute({ interaction, services }) {
    const player = requirePlayer(services.players, interaction.guildId);
    const snapshot = player.snapshot();

    if (!snapshot.current) {
      await respond(interaction, { embeds: [infoEmbed('Nothing is playing right now.')] });
      return;
    }

    const track = snapshot.current;
    const embed = baseEmbed()
      .setTitle(`${sourceEmoji(track)}${em.e('musicNotes')} ${truncate(track.title, 100)}`)
      .setDescription(
        `${progressBar(snapshot.elapsedMs, track.durationMs)}\n\`${formatDuration(snapshot.elapsedMs)} / ${formatDuration(track.durationMs)}\``,
      )
      .addFields(
        { name: 'Artist', value: truncate(track.artist || 'Unknown', 40), inline: true },
        { name: 'Requested by', value: truncate(track.requesterName || 'Unknown', 40), inline: true },
        { name: 'Status', value: snapshot.status, inline: true },
        { name: 'Volume', value: `${snapshot.volume}%`, inline: true },
        { name: 'Loop', value: loopLabel(snapshot.loopMode), inline: true },
        { name: 'In queue', value: `${snapshot.queueSize}`, inline: true },
      );

    if (track.thumbnail) embed.setThumbnail(track.thumbnail);
    if (track.url) embed.setURL(track.url);

    await respond(interaction, { embeds: [embed] });
  },
};
