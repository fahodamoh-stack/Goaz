'use strict';

const { requireSameVoiceChannel, requireUserVoice } = require('../utils/guards');
const { respond } = require('../utils/respond');
const { infoEmbed, successEmbed } = require('../utils/embeds');
const { UserError } = require('../utils/errors');
const { truncate, formatDuration, statusLabel, loopLabel } = require('../utils/format');
const { buildQueueView } = require('../utils/queueView');
const { qualityLabel } = require('../music/quality');

// Every button that changes playback needs the user in the player's channel.
const VOICE_ACTIONS = new Set([
  'previous',
  'pause',
  'skip',
  'stop',
  'voldown',
  'volup',
  'volreset',
  'looptrack',
  'shuffle',
  'remove',
  'clear',
  'leave',
  'fry',
  'replay',
  'seekback',
  'seekfwd',
  'hd',
]);

/** Every button on the music panel. */
module.exports = {
  prefix: 'panel',

  async handle({ interaction, services }) {
    let player = services.players.get(interaction.guildId);
    const action = interaction.customId.split(':')[1];

    // Create an idle player so controls can respond consistently.
    if (!player) {
      player = services.players.getOrCreate(interaction.guildId, { textChannelId: interaction.channelId });
    }

    if (VOICE_ACTIONS.has(action)) {
      // If no active voice connection yet, only require user to be in a voice channel.
      if (player.connection) requireSameVoiceChannel(interaction, player);
      else requireUserVoice(interaction);
    }

    const step = Number(services.config.volumeStep) || 10;
    const seekStepMs = (Number(services.config.seekStepSeconds) || 10) * 1000;

    switch (action) {
      case 'previous': {
        const track = await player.previous();
        await respond(
          interaction,
          { embeds: [successEmbed(`Back to **${truncate(track.title, 60)}**.`)] },
          { ephemeral: true },
        );
        return;
      }
      case 'pause': {
        if (player.status === 'paused') {
          await player.resume();
          await respond(interaction, { embeds: [successEmbed('Resumed.')] }, { ephemeral: true });
        } else {
          await player.pause();
          await respond(interaction, { embeds: [successEmbed('Paused.')] }, { ephemeral: true });
        }
        return;
      }
      case 'skip': {
        const { next } = await player.skip();
        await respond(
          interaction,
          {
            embeds: [
              successEmbed(
                next ? `Skipped. Now playing **${truncate(next.title, 60)}**.` : 'Skipped. The queue is empty.',
              ),
            ],
          },
          { ephemeral: true },
        );
        return;
      }
      case 'stop': {
        await player.stop({ clear: true });
        await respond(interaction, { embeds: [successEmbed('Stopped and cleared the queue.')] }, { ephemeral: true });
        return;
      }
      case 'queue': {
        const view = buildQueueView(player.snapshot());
        await respond(
          interaction,
          { embeds: [infoEmbed(view.description, 'Queue').setFooter({ text: view.footer })] },
          { ephemeral: true },
        );
        return;
      }
      case 'voldown': {
        const applied = await player.setVolume(player.volume - step);
        await respond(interaction, { embeds: [successEmbed(`Volume **${applied}%**.`)] }, { ephemeral: true });
        return;
      }
      case 'volup': {
        const applied = await player.setVolume(player.volume + step);
        await respond(interaction, { embeds: [successEmbed(`Volume **${applied}%**.`)] }, { ephemeral: true });
        return;
      }
      case 'volreset': {
        const applied = await player.setVolume(services.config.defaultVolume);
        await respond(interaction, { embeds: [successEmbed(`Volume back to **${applied}%**.`)] }, { ephemeral: true });
        return;
      }
      case 'fry': {
        const on = await player.toggleFry();
        await respond(
          interaction,
          { embeds: [successEmbed(on ? 'Fry: **On** (max volume + amplified echo).' : 'Fry: **Off**.')] },
          { ephemeral: true },
        );
        return;
      }
      case 'looptrack': {
        // One button cycles off -> track -> queue -> off.
        const mode = await player.cycleLoop();
        await respond(interaction, { embeds: [successEmbed(`Loop: **${loopLabel(mode)}**.`)] }, { ephemeral: true });
        return;
      }
      case 'shuffle': {
        const count = await player.shuffle();
        await respond(interaction, { embeds: [successEmbed(`Shuffled **${count}** tracks.`)] }, { ephemeral: true });
        return;
      }
      case 'seekback': {
        const applied = await player.seekBy(-seekStepMs);
        await respond(
          interaction,
          { embeds: [successEmbed(`Jumped back to \`${formatDuration(applied)}\`.`)] },
          { ephemeral: true },
        );
        return;
      }
      case 'seekfwd': {
        const applied = await player.seekBy(seekStepMs);
        await respond(
          interaction,
          { embeds: [successEmbed(`Jumped forward to \`${formatDuration(applied)}\`.`)] },
          { ephemeral: true },
        );
        return;
      }
      case 'hd': {
        const on = await player.toggleHd();
        await respond(
          interaction,
          {
            embeds: [
              successEmbed(
                on
                  ? `HD on: **${qualityLabel(player.quality)}**, highest bitrate the stream allows.`
                  : `HD off: back to **${qualityLabel(player.quality)}**.`,
              ),
            ],
          },
          { ephemeral: true },
        );
        return;
      }
      case 'nowplaying': {
        const snapshot = player.snapshot();
        if (!snapshot.current) {
          await respond(interaction, { embeds: [infoEmbed('Nothing is playing.')] }, { ephemeral: true });
          return;
        }
        const dur = snapshot.current.isLive ? 'LIVE' : formatDuration(snapshot.current.durationMs);
        await respond(
          interaction,
          {
            embeds: [
              infoEmbed(
                `**${truncate(snapshot.current.title, 80)}**\n${truncate(snapshot.current.artist || 'Unknown', 50)} • \`${formatDuration(snapshot.elapsedMs)} / ${dur}\` • ${statusLabel(snapshot.status)} • Requested by ${truncate(snapshot.current.requesterName || 'Unknown', 40)}\nQuality: **${snapshot.qualityLabel}** • Bot: **${snapshot.botLabel}**`,
                'Now Playing',
              ),
            ],
          },
          { ephemeral: true },
        );
        return;
      }
      case 'remove': {
        const snapshot = player.snapshot();
        const lastIndex = snapshot.queueSize - 1;
        if (lastIndex < 0) {
          await respond(interaction, { embeds: [infoEmbed('The queue is empty.')] }, { ephemeral: true });
          return;
        }
        const removed = await player.removeAt(lastIndex);
        await respond(
          interaction,
          { embeds: [successEmbed(`Removed the last queued track: **${truncate(removed.title, 60)}**.`)] },
          { ephemeral: true },
        );
        return;
      }
      case 'clear': {
        const removed = await player.clearQueue();
        await respond(interaction, { embeds: [successEmbed(`Cleared **${removed}** tracks.`)] }, { ephemeral: true });
        return;
      }
      case 'leave': {
        await services.players.destroy(interaction.guildId, { leave: true });
        await respond(interaction, { embeds: [successEmbed('Left the voice channel.')] }, { ephemeral: true });
        return;
      }
      case 'like': {
        const track = player.current;
        if (!track) {
          await respond(interaction, { embeds: [infoEmbed('No track is playing.')] }, { ephemeral: true });
          return;
        }
        const store = services.store || services.settings?.store || null;
        if (!store) throw new UserError('Likes are not available right now.', { code: 'NO_STORE' });
        const key = `musicLikes.${interaction.user.id}`;
        const list = Array.isArray(store.getPath(key, [])) ? store.getPath(key, []) : [];
        const item = {
          title: track.title,
          url: track.url || track.uri || null,
          artist: track.artist || track.author || null,
          savedAt: Date.now(),
        };
        if (!list.some((x) => x && x.url && x.url === item.url)) {
          list.unshift(item);
          store.setPath(key, list.slice(0, 25));
          try {
            if (typeof store.flush === 'function') store.flush();
          } catch {
            /* flush is best-effort; store debounces the write */
          }
        }
        await respond(
          interaction,
          { embeds: [successEmbed(`Saved **${truncate(track.title, 60)}** to your likes.`)] },
          { ephemeral: true },
        );
        return;
      }
      case 'replay': {
        const track = await player.replay();
        await respond(
          interaction,
          { embeds: [successEmbed(`Replaying **${truncate(track.title, 60)}**.`)] },
          { ephemeral: true },
        );
        return;
      }
      default:
        throw new UserError('Unknown panel button.', { code: 'UNKNOWN_BUTTON' });
    }
  },
};
