'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  EmbedBuilder,
} = require('discord.js');
const { formatDuration, progressBar, truncate, loopLabel } = require('../utils/format');
const { colorFromHex } = require('../utils/embeds');
const { describeError } = require('../utils/errors');

const PANEL_DEBOUNCE_MS = 700;
const MAX_SELECT_OPTIONS = 25;

const STATUS_LABELS = {
  playing: '▶ Playing',
  paused: '⏸ Paused',
  idle: '⏹ Idle',
};

function button(id, label, style = ButtonStyle.Secondary, options = {}) {
  const built = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (options.disabled) built.setDisabled(true);
  if (options.emoji) built.setEmoji(options.emoji);
  return built;
}

/** Builds the music panel payload (embed + components) for a guild player. */
function buildPanel(gp, config) {
  const snapshot = gp.snapshot();
  const track = snapshot.current;
  const playing = snapshot.status !== 'idle' && track;
  const elapsed = snapshot.elapsedMs;
  const total = track ? track.durationMs : 0;

  const embed = new EmbedBuilder()
    .setColor(colorFromHex(config.embedColor))
    .setAuthor({ name: config.panel.title || 'Music Panel' });

  if (track) {
    embed.setTitle(truncate(track.title, 100));
    if (config.panel.showThumbnail && track.thumbnail) embed.setThumbnail(track.thumbnail);
    const bar = config.panel.showProgressBar ? `${progressBar(elapsed, total)}\n` : '';
    embed.setDescription(
      `${bar}\`${formatDuration(elapsed)} / ${track.isLive ? 'LIVE' : formatDuration(total)}\``,
    );
    embed.addFields(
      { name: 'Artist', value: truncate(track.artist || 'Unknown', 40), inline: true },
      { name: 'Requested by', value: truncate(track.requesterName || 'Unknown', 40), inline: true },
      { name: 'Status', value: STATUS_LABELS[snapshot.status] || '⏹ Idle', inline: true },
      { name: 'Queue', value: `${snapshot.queueSize} track${snapshot.queueSize === 1 ? '' : 's'}`, inline: true },
      { name: 'Volume', value: `${snapshot.volume}%`, inline: true },
      { name: 'Loop', value: loopLabel(snapshot.loopMode), inline: true },
    );
  } else {
    embed.setDescription('Nothing is playing. Use `/play` to add a song.');
    embed.addFields(
      { name: 'Status', value: STATUS_LABELS.idle, inline: true },
      { name: 'Queue', value: `${snapshot.queueSize} track${snapshot.queueSize === 1 ? '' : 's'}`, inline: true },
      { name: 'Volume', value: `${snapshot.volume}%`, inline: true },
    );
  }

  if (config.panel.footer) embed.setFooter({ text: config.panel.footer });

  const isPaused = snapshot.status === 'paused';
  const noTrack = !track || snapshot.status === 'idle';

  const rowOne = new ActionRowBuilder().addComponents(
    button('panel:previous', 'Previous', ButtonStyle.Secondary, { disabled: !gp.queue.hasPrevious() }),
    button('panel:pause', isPaused ? 'Resume' : 'Pause', isPaused ? ButtonStyle.Success : ButtonStyle.Primary, {
      disabled: noTrack,
      emoji: isPaused ? '▶️' : '⏸️',
    }),
    button('panel:skip', 'Skip', ButtonStyle.Secondary, { disabled: noTrack }),
    button('panel:stop', 'Stop', ButtonStyle.Danger, { disabled: noTrack }),
    button('panel:queue', 'Queue', ButtonStyle.Secondary),
  );

  const rowTwo = new ActionRowBuilder().addComponents(
    button('panel:voldown', 'Vol -', ButtonStyle.Secondary, { disabled: snapshot.volume <= 0 }),
    button('panel:volup', 'Vol +', ButtonStyle.Secondary, { disabled: snapshot.volume >= config.maxVolume }),
    button('panel:looptrack', 'Loop Track', snapshot.loopMode === 'track' ? ButtonStyle.Success : ButtonStyle.Secondary),
    button('panel:loopqueue', 'Loop Queue', snapshot.loopMode === 'queue' ? ButtonStyle.Success : ButtonStyle.Secondary),
    button('panel:shuffle', 'Shuffle', ButtonStyle.Secondary, { disabled: snapshot.queueSize < 2 }),
  );

  const rowThree = new ActionRowBuilder().addComponents(
    button('panel:nowplaying', 'Now Playing', ButtonStyle.Secondary),
    button('panel:remove', 'Remove Track', ButtonStyle.Secondary, { disabled: snapshot.queueSize === 0 }),
    button('panel:clear', 'Clear Queue', ButtonStyle.Danger, { disabled: snapshot.queueSize === 0 }),
    button('panel:leave', 'Leave Voice', ButtonStyle.Danger, { disabled: !snapshot.connectedChannelId }),
  );

  const components = [rowOne, rowTwo, rowThree];

  if (snapshot.queueSize > 0) {
    const options = snapshot.queue.slice(0, MAX_SELECT_OPTIONS).map((item, index) => ({
      label: truncate(item.title, 90),
      description: `${formatDuration(item.durationMs)}${item.artist ? ` • ${truncate(item.artist, 40)}` : ''}`,
      value: String(index),
    }));
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel:queueselect')
      .setPlaceholder('Jump to a track in the queue')
      .addOptions(options);
    components.push(new ActionRowBuilder().addComponents(select));
  }

  return { embeds: [embed], components };
}

/** Sends and edits the single panel message per guild. */
class PanelManager {
  constructor({ config, logger, client }) {
    this.config = config;
    this.logger = logger;
    this.client = client;
    this.timers = new Map();
    this.inFlight = new Set();
  }

  schedule(gp) {
    if (!gp || gp.destroyed) return;
    const guildId = gp.guildId;
    const existing = this.timers.get(guildId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(guildId);
      this.update(gp).catch((error) => {
        this.logger.debug('panel update failed', { guildId, error: describeError(error) });
      });
    }, PANEL_DEBOUNCE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(guildId, timer);
  }

  async flush(gp) {
    const timer = this.timers.get(gp.guildId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(gp.guildId);
    }
    return this.update(gp);
  }

  async resolveChannel(gp) {
    if (!gp.textChannelId || !this.client) return null;
    const cached = this.client.channels.cache.get(gp.textChannelId);
    if (cached) return cached;
    try {
      return await this.client.channels.fetch(gp.textChannelId);
    } catch {
      return null;
    }
  }

  async update(gp) {
    if (!gp || gp.destroyed) return null;
    if (this.inFlight.has(gp.guildId)) return null;
    this.inFlight.add(gp.guildId);

    try {
      const channel = await this.resolveChannel(gp);
      if (!channel || typeof channel.send !== 'function') return null;

      const payload = buildPanel(gp, this.config);

      if (gp.panelMessageId) {
        try {
          const message = await channel.messages.fetch(gp.panelMessageId);
          await message.edit(payload);
          return message;
        } catch (error) {
          this.logger.debug('panel message gone, sending a new one', {
            guildId: gp.guildId,
            error: describeError(error),
          });
          gp.panelMessageId = null;
        }
      }

      const message = await channel.send(payload);
      gp.panelMessageId = message.id;
      if (gp.settings) gp.settings.setPanel(gp.guildId, channel.id, message.id);
      return message;
    } catch (error) {
      this.logger.warn('panel send/edit failed', { guildId: gp.guildId, error: describeError(error) });
      return null;
    } finally {
      this.inFlight.delete(gp.guildId);
    }
  }

  async sendPanel(gp, channel) {
    gp.textChannelId = channel.id;
    gp.panelMessageId = null;
    return this.update(gp);
  }

  clearTimer(guildId) {
    const timer = this.timers.get(guildId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(guildId);
    }
  }
}

module.exports = { PanelManager, buildPanel, PANEL_DEBOUNCE_MS };
