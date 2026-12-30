'use strict';

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { requireUserVoice, requireBotVoicePermissions } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { infoEmbed, successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { formatDuration, truncate } = require('../utils/format');
const { Track } = require('../music/track');

const PAGE_SIZE = 10;

function requirePlaylists(services) {
  if (!services.playlists) {
    throw new UserError('Saved playlists are not available right now.', { code: 'PLAYLISTS_UNAVAILABLE' });
  }
  return services.playlists;
}

function playlistSummary(playlist, { includeOwner = false } = {}) {
  const parts = [`**${truncate(playlist.name, 50)}**`, `\`${playlist.id}\``, `${playlist.tracks.length} track(s)`];
  if (playlist.shared) parts.push('shared');
  if (includeOwner) parts.push(`by <@${playlist.ownerId}>`);
  return parts.join(' • ');
}

function pageSlice(items, requested, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.max(1, Number(requested) || 1), pages);
  const start = (page - 1) * size;
  return { page, pages, start, slice: items.slice(start, start + size) };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('playlist')
    .setDescription('Create, manage and play saved playlists')
    .addSubcommand((s) =>
      s
        .setName('create')
        .setDescription('Create a new saved playlist')
        .addStringOption((o) => o.setName('name').setDescription('Playlist name').setRequired(true).setMaxLength(50)),
    )
    .addSubcommand((s) =>
      s
        .setName('list')
        .setDescription('List your saved playlists')
        .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1).setRequired(false)),
    )
    .addSubcommand((s) =>
      s
        .setName('view')
        .setDescription('View a playlist and its tracks')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        )
        .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1).setRequired(false)),
    )
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add a link or searched song to a saved playlist')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        )
        .addStringOption((o) =>
          o.setName('query').setDescription('Song name or URL / playlist URL').setRequired(true).setMaxLength(500),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Remove a track from a saved playlist')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        )
        .addIntegerOption((o) =>
          o.setName('index').setDescription('Track number from /playlist view').setRequired(true).setMinValue(1),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('clear')
        .setDescription('Remove all tracks from a saved playlist')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('rename')
        .setDescription('Rename one of your playlists')
        .addStringOption((o) =>
          o.setName('name').setDescription('Current name or ID').setRequired(true).setMaxLength(50),
        )
        .addStringOption((o) => o.setName('new_name').setDescription('New name').setRequired(true).setMaxLength(50)),
    )
    .addSubcommand((s) =>
      s
        .setName('delete')
        .setDescription('Delete one of your playlists')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('play')
        .setDescription('Queue all tracks from a saved playlist')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('share')
        .setDescription('Allow or stop other members from viewing/playing a playlist')
        .addStringOption((o) =>
          o.setName('name').setDescription('Playlist name or ID').setRequired(true).setMaxLength(50),
        )
        .addBooleanOption((o) => o.setName('public').setDescription('Share with the server?').setRequired(true)),
    ),
  cooldownMs: 1000,

  async execute({ interaction, services }) {
    const playlists = requirePlaylists(services);
    const sub = interaction.options.getSubcommand(true);
    const guildId = interaction.guildId || (interaction.guild && interaction.guild.id);
    if (!guildId) throw new UserError('Saved playlists can only be used inside a server.', { code: 'GUILD_ONLY' });
    const userId = interaction.user.id;

    if (sub === 'create') {
      const playlist = playlists.create(guildId, userId, interaction.options.getString('name', true));
      await respond(
        interaction,
        {
          embeds: [
            successEmbed(
              `Created playlist **${truncate(playlist.name, 50)}** (\`${playlist.id}\`).`,
              'Playlist created',
            ),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'list') {
      const { owned, shared } = playlists.list(guildId, userId);
      const entries = [
        ...owned.map((p) => ({ section: 'owned', line: playlistSummary(p) })),
        ...shared.map((p) => ({ section: 'shared', line: playlistSummary(p, { includeOwner: true }) })),
      ];
      if (entries.length === 0) {
        await respond(
          interaction,
          {
            embeds: [
              infoEmbed('You have no saved playlists yet. Use `/playlist create` to make one.', 'Saved playlists'),
            ],
          },
          { ephemeral: true },
        );
        return;
      }
      const { page, pages, slice } = pageSlice(entries, interaction.options.getInteger('page'));
      const lines = [];
      let section = null;
      for (const entry of slice) {
        if (entry.section !== section) {
          if (lines.length) lines.push('');
          section = entry.section;
          lines.push(
            section === 'owned'
              ? `**Your playlists (${owned.length})**`
              : `**Shared with the server (${shared.length})**`,
          );
        }
        lines.push(entry.line);
      }
      const embed = infoEmbed(lines.join('\n').slice(0, 4000), 'Saved playlists').setFooter({
        text: `Glory • Page ${page}/${pages}`,
      });
      await respond(interaction, { embeds: [embed] }, { ephemeral: true });
      return;
    }

    if (sub === 'view') {
      const playlist = playlists.view(guildId, userId, interaction.options.getString('name', true));
      const { page, pages, start, slice } = pageSlice(playlist.tracks, interaction.options.getInteger('page'));
      const lines = slice.map(
        (t, i) =>
          `**${start + i + 1}.** ${truncate(t.title, 70)} \`${formatDuration(Math.round((t.duration || 0) * 1000))}\`${t.artist ? ` • ${truncate(t.artist, 30)}` : ''}`,
      );
      const description = lines.length ? lines.join('\n') : 'This playlist is empty. Add songs with `/playlist add`.';
      const footer = ['Glory', `Page ${page}/${pages}`, `ID: ${playlist.id}`];
      if (playlist.shared) footer.push('shared');
      if (playlist.ownerId !== userId) footer.push(`owner: ${playlist.ownerId}`);
      await respond(
        interaction,
        {
          embeds: [
            infoEmbed(
              description.slice(0, 4000),
              `${truncate(playlist.name, 60)} • ${playlist.tracks.length} track(s)`,
            ).setFooter({ text: footer.join(' • ') }),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'add') {
      const name = interaction.options.getString('name', true);
      const query = interaction.options.getString('query', true).trim();
      if (!query) throw new UserError('Provide a song name or link.', { code: 'EMPTY_QUERY' });
      // Ownership is checked before any network work.
      const owned = playlists.requireOwned(guildId, userId, name);

      const requester = { id: interaction.user.id, name: interaction.user.username };
      if (!interaction.deferred && !interaction.replied) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      let tracks;
      if (services.engine.registry.forUrl(query)) {
        const resolved = await services.engine.resolve(query, { requester });
        tracks = resolved.tracks || [];
      } else {
        tracks = await services.engine.search(query, { limit: 1, requester });
      }
      if (!tracks || !tracks.length) throw new UserError('No playable track was found.', { code: 'NO_RESULTS' });
      const { playlist, added, skipped } = playlists.addTracks(guildId, userId, owned.id, tracks);
      if (added.length === 0) {
        if (skipped.some((s) => s.reason === 'full')) {
          throw new UserError(`That playlist is full (${playlists.maxTracks} tracks).`, { code: 'PLAYLIST_FULL' });
        }
        throw new UserError('That track is already in the playlist.', { code: 'DUPLICATE_TRACK' });
      }
      const reasons = {};
      for (const s of skipped) reasons[s.reason || 'unknown'] = (reasons[s.reason || 'unknown'] || 0) + 1;
      const skipText = skipped.length
        ? `\nSkipped: ${Object.entries(reasons)
            .map(([k, v]) => `${v} ${k}`)
            .join(', ')}`
        : '';
      await respond(
        interaction,
        {
          embeds: [
            successEmbed(
              `Added **${added.length}** track(s) to **${truncate(playlist.name, 50)}** (${playlist.tracks.length} total).${skipText}`,
              'Playlist updated',
            ),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'remove') {
      const name = interaction.options.getString('name', true);
      const index = interaction.options.getInteger('index', true);
      const { playlist, track } = playlists.removeTrack(guildId, userId, name, index);
      await respond(
        interaction,
        {
          embeds: [
            successEmbed(
              `Removed **${truncate(track.title, 70)}** from **${truncate(playlist.name, 50)}**.`,
              'Track removed',
            ),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'clear') {
      const name = interaction.options.getString('name', true);
      const { playlist, removed } = playlists.clearTracks(guildId, userId, name);
      await respond(
        interaction,
        {
          embeds: [
            successEmbed(
              `Removed **${removed}** track(s) from **${truncate(playlist.name, 50)}**.`,
              'Playlist cleared',
            ),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'rename') {
      const playlist = playlists.rename(
        guildId,
        userId,
        interaction.options.getString('name', true),
        interaction.options.getString('new_name', true),
      );
      await respond(
        interaction,
        {
          embeds: [successEmbed(`Renamed to **${truncate(playlist.name, 50)}**.`, 'Playlist renamed')],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'delete') {
      const playlist = playlists.delete(guildId, userId, interaction.options.getString('name', true));
      await respond(
        interaction,
        {
          embeds: [successEmbed(`Deleted **${truncate(playlist.name, 50)}**.`, 'Playlist deleted')],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'share') {
      const playlist = playlists.setShared(
        guildId,
        userId,
        interaction.options.getString('name', true),
        interaction.options.getBoolean('public', true),
      );
      await respond(
        interaction,
        {
          embeds: [
            successEmbed(
              `**${truncate(playlist.name, 50)}** is now ${playlist.shared ? 'shared with the server' : 'private'}.`,
              'Playlist sharing updated',
            ),
          ],
        },
        { ephemeral: true },
      );
      return;
    }

    if (sub === 'play') {
      const playlist = playlists.view(guildId, userId, interaction.options.getString('name', true));
      if (!playlist.tracks.length) throw new UserError('That playlist is empty.', { code: 'EMPTY_PLAYLIST' });
      let channel;
      try {
        channel = requireUserVoice(interaction);
      } catch (error) {
        const fixedId = String(services.config.fixedVoiceChannelId || '');
        if (fixedId) {
          const fixed =
            interaction.guild.channels.cache.get(fixedId) ||
            (await interaction.guild.channels.fetch(fixedId).catch(() => null));
          if (fixed && fixed.isVoiceBased && fixed.isVoiceBased()) channel = fixed;
        }
        if (!channel) throw error;
      }
      requireBotVoicePermissions(channel, interaction.guild.members.me);
      if (!interaction.deferred && !interaction.replied) await interaction.deferReply().catch(() => {});

      const requesterId = interaction.user.id;
      const requesterName = interaction.user.username;
      const tracks = playlist.tracks.map((t) => Track.fromJSON({ ...t, requesterId, requesterName })).filter(Boolean);
      if (!tracks.length) throw new UserError('That playlist has no playable tracks.', { code: 'EMPTY_PLAYLIST' });
      const player = services.players.getOrCreate(guildId, { textChannelId: interaction.channelId });
      const { added, skipped } = await player.enqueue(tracks, { channel, textChannelId: interaction.channelId });
      if (added.length === 0) {
        const reason = skipped[0] ? skipped[0].reason : 'unknown';
        if (reason === 'duplicate')
          throw new UserError('Those tracks are already in the queue.', { code: 'DUPLICATE' });
        if (reason === 'full')
          throw new UserError(`The queue is full (${services.config.queueLimit} tracks).`, { code: 'QUEUE_FULL' });
        throw new UserError('I could not queue that playlist.', { code: 'PLAY_FAILED' });
      }
      const skipText = skipped.length ? ` (skipped ${skipped.length} duplicate/full)` : '';
      await respond(interaction, {
        embeds: [
          successEmbed(
            `Queued **${added.length}** track(s) from **${truncate(playlist.name, 50)}**${skipText}.`,
            'Playlist queued',
          ),
        ],
      });
      return;
    }

    throw new UserError('Unknown playlist subcommand.', { code: 'UNKNOWN_SUBCOMMAND' });
  },
};
