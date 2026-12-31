'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
} = require('discord.js');
const { formatDuration, progressBar, truncate, loopLabel, statusLabel } = require('../utils/format');
const { colorFromHex, BRAND_COLOR } = require('../utils/embeds');
const { describeError } = require('../utils/errors');
const { sourceEmoji } = require('../utils/sourceEmoji');
const em = require('../emojis');

const PANEL_DEBOUNCE_MS = 700;
const MAX_SELECT_OPTIONS = 25;

const STATUS_LABELS = {
  playing: 'Playing',
  paused: 'Paused',
  idle: 'Idle',
};

function button(id, label, style = ButtonStyle.Secondary, options = {}) {
  const built = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (options.disabled) built.setDisabled(true);
  if (options.emoji) built.setEmoji(options.emoji);
  return built;
}

function emojiFor(key) {
  const v = em.btn(key);
  return v || undefined;
}

const fs = require('node:fs');
const path = require('node:path');
const { AttachmentBuilder } = require('discord.js');

const ASSETS_DIR = path.resolve(__dirname, '..', '..', '..', 'assets');
const IDLE_GIF = path.join(ASSETS_DIR, 'music-idle.gif');
const LOADING_GIF = path.join(ASSETS_DIR, 'music-loading.gif');
const SKIP_GIF = path.join(ASSETS_DIR, 'music-skip.gif');

function pickImage(snapshot) {
  const loading = snapshot.loading; // 'play' | 'skip' | null
  if (loading === 'skip') return { file: SKIP_GIF, name: 'music-skip.gif' };
  if (loading === 'play') return { file: LOADING_GIF, name: 'music-loading.gif' };
  const track = snapshot.current;
  if (track && snapshot.status !== 'idle') {
    if (track.thumbnail) return { url: track.thumbnail };
  }
  // idle / stopped / finished
  return { file: IDLE_GIF, name: 'music-idle.gif' };
}

/** Builds the music panel payload (Components V2 card: image + buttons inside one container). */
function buildPanel(gp, config, titles = null) {
  const snapshot =
    typeof gp?.snapshot === 'function'
      ? gp.snapshot()
      : gp || {
          status: 'idle',
          current: null,
          elapsedMs: 0,
          volume: config.defaultVolume ?? 70,
          loopMode: config.defaultLoopMode || 'off',
          queue: [],
          queueSize: 0,
          connectedChannelId: null,
          loading: null,
        };
  const track = snapshot.current;
  const loading = snapshot.loading || null;
  const elapsed = snapshot.elapsedMs || 0;
  const total = track ? track.durationMs : 0;
  const fryOn = Boolean(gp && gp.fry);

  const files = [];
  const img = pickImage(snapshot);
  let imageUrl = null;
  if (img.url) {
    imageUrl = img.url;
  } else if (img.file && fs.existsSync(img.file)) {
    files.push(new AttachmentBuilder(img.file, { name: img.name }));
    imageUrl = `attachment://${img.name}`;
  }

  const container = new ContainerBuilder().setAccentColor(colorFromHex(config.embedColor, BRAND_COLOR));

  // Header / title
  const panelTitle = (titles && titles.title) || config.panel?.title || 'Music Panel';
  const panelFooter = (titles && titles.footer) || config.panel?.footer || 'Glory';
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${panelTitle}`));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));

  // Track info
  if (loading === 'play') {
    const title = track ? truncate(track.title, 100) : 'Loading…';
    const req = track
      ? track.requesterId
        ? `<@${track.requesterId}>`
        : truncate(track.requesterName || 'Unknown', 40)
      : null;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${title}**\nLoading track…${req ? `\n\n**Requested by:** ${req}` : ''}`),
    );
  } else if (loading === 'skip') {
    const title = track ? truncate(track.title, 100) : 'Skipping…';
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${title}**\nSkipping track…`));
  } else if (track && snapshot.status !== 'idle') {
    const bar = config.panel?.showProgressBar ? `${progressBar(elapsed, total)}\n` : '';
    const requester = track.requesterId ? `<@${track.requesterId}>` : truncate(track.requesterName || 'Unknown', 40);
    const totalLabel = track.isLive ? 'LIVE' : formatDuration(total);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**${sourceEmoji(track)}${truncate(track.title, 100)}**\n${bar}\`${formatDuration(elapsed)} / ${totalLabel}\`\n\n**Requested by:** ${requester}`,
      ),
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Artist:** ${truncate(track.artist || 'Unknown', 40)}\n**Status:** ${STATUS_LABELS[snapshot.status] || statusLabel(snapshot.status)}\n**Queue:** ${snapshot.queueSize} track${snapshot.queueSize === 1 ? '' : 's'} • **Volume:** ${snapshot.volume}% • **Loop:** ${loopLabel(snapshot.loopMode)}${fryOn ? ' • **Fry:** ON' : ''}`,
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**No track playing**\nUse \`/play\` to start playback.\n\n**Status:** ${STATUS_LABELS.idle}\n**Queue:** ${snapshot.queueSize || 0} track${(snapshot.queueSize || 0) === 1 ? '' : 's'} • **Volume:** ${snapshot.volume ?? config.defaultVolume ?? 70}%`,
      ),
    );
  }

  // Big image inside the same card
  if (imageUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(imageUrl)),
    );
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));

  const isPaused = snapshot.status === 'paused';
  const noTrack = !track || snapshot.status === 'idle';
  const hasPrevious = typeof gp?.queue?.hasPrevious === 'function' ? gp.queue.hasPrevious() : false;
  const busy = Boolean(loading);

  const rowOne = new ActionRowBuilder().addComponents(
    button('panel:previous', 'Previous', ButtonStyle.Secondary, {
      disabled: !hasPrevious || busy,
    }),
    button('panel:pause', isPaused ? 'Resume' : 'Pause', ButtonStyle.Primary, {
      disabled: noTrack || busy,
      emoji: emojiFor(isPaused ? 'musicResume' : 'musicPause'),
    }),
    button('panel:skip', 'Skip', ButtonStyle.Secondary, { disabled: noTrack || busy, emoji: emojiFor('musicSkip') }),
    button('panel:stop', 'Stop', ButtonStyle.Danger, { disabled: noTrack || busy, emoji: emojiFor('musicStop') }),
    button('panel:queue', 'Queue', ButtonStyle.Secondary, { emoji: emojiFor('musicQueue') }),
  );

  const rowTwo = new ActionRowBuilder().addComponents(
    button('panel:voldown', 'Vol -', ButtonStyle.Secondary, {
      disabled: (snapshot.volume ?? 0) <= 0,
      emoji: emojiFor('musicVolume'),
    }),
    button('panel:volup', 'Vol +', ButtonStyle.Secondary, {
      disabled: (snapshot.volume ?? 0) >= (config.maxVolume ?? 200),
      emoji: emojiFor('musicVolume'),
    }),
    button(
      'panel:looptrack',
      snapshot.loopMode === 'track' ? 'Loop Track: On' : 'Loop Track',
      snapshot.loopMode === 'track' ? ButtonStyle.Primary : ButtonStyle.Secondary,
      { emoji: emojiFor('musicLoop') },
    ),
    button(
      'panel:loopqueue',
      snapshot.loopMode === 'queue' ? 'Loop Queue: On' : 'Loop Queue',
      snapshot.loopMode === 'queue' ? ButtonStyle.Primary : ButtonStyle.Secondary,
      { emoji: emojiFor('musicPlaylist') },
    ),
    button('panel:shuffle', 'Shuffle', ButtonStyle.Secondary, {
      disabled: (snapshot.queueSize || 0) < 2 || busy,
      emoji: emojiFor('musicShuffle'),
    }),
  );

  const rowThree = new ActionRowBuilder().addComponents(
    button('panel:nowplaying', 'Now Playing', ButtonStyle.Secondary, { emoji: emojiFor('nowPlaying') }),
    button('panel:remove', 'Remove', ButtonStyle.Secondary, {
      disabled: (snapshot.queueSize || 0) === 0 || busy,
    }),
    button('panel:clear', 'Clear', ButtonStyle.Danger, {
      disabled: (snapshot.queueSize || 0) === 0 || busy,
      emoji: emojiFor('logDelete'),
    }),
    button('panel:leave', 'Leave', ButtonStyle.Danger, {
      disabled: !snapshot.connectedChannelId && !busy,
      emoji: emojiFor('logLeave'),
    }),
  );

  container.addActionRowComponents(rowOne);
  container.addActionRowComponents(rowTwo);
  container.addActionRowComponents(rowThree);

  const rowFour = new ActionRowBuilder().addComponents(
    button('panel:like', 'Like', ButtonStyle.Secondary, { disabled: !track || busy, emoji: emojiFor('heartFilled') }),
    button('panel:replay', 'Replay', ButtonStyle.Secondary, { disabled: !track || busy }),
    button('panel:fry', fryOn ? 'Fry: On' : 'Fry', fryOn ? ButtonStyle.Danger : ButtonStyle.Secondary, {
      disabled: busy,
    }),
  );
  container.addActionRowComponents(rowFour);

  if (snapshot.queueSize > 0 && !busy) {
    const options = snapshot.queue.slice(0, MAX_SELECT_OPTIONS).map((item, index) => ({
      label: truncate(item.title, 90) || `Track ${index + 1}`,
      description: `${item.isLive ? 'LIVE' : formatDuration(item.durationMs)}${item.artist ? ` • ${truncate(item.artist, 40)}` : ''}`,
      value: String(index),
    }));
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel:queueselect')
      .setPlaceholder('Jump to a track in the queue')
      .addOptions(options);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(1));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${panelFooter}`));

  const payload = { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  if (files.length) payload.files = files;
  return payload;
}

/** Sends and edits the single panel message per guild. */
class PanelManager {
  constructor({ config, logger, client, titles = null }) {
    this.config = config;
    this.logger = logger;
    this.client = client;
    // titles(guildId) -> {title, footer}: /customize music.panelTitle|panelFooter.
    this.titles = typeof titles === 'function' ? titles : null;
    this.timers = new Map();
    this.inFlight = new Set();
  }

  schedule(gp, { immediate = false } = {}) {
    if (!gp || gp.destroyed) return;
    const guildId = gp.guildId;
    const existing = this.timers.get(guildId);
    if (existing) clearTimeout(existing);
    const run = () => {
      this.timers.delete(guildId);
      this.update(gp).catch((error) => {
        this.logger.debug('panel update failed', { guildId, error: describeError(error) });
      });
    };
    if (immediate) {
      run();
      return;
    }
    const timer = setTimeout(run, PANEL_DEBOUNCE_MS);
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

  async pinMessage(message) {
    try {
      if (!message || typeof message.pin !== 'function') return false;
      if (message.pinned) return true;
      await message.pin().catch(() => null);
      return true;
    } catch (_) {
      return false;
    }
  }

  async cleanupPanelMessage(gp, { deleteMessage = true, clearStored = true } = {}) {
    if (!gp) return false;
    const channel = await this.resolveChannel(gp);
    if (!channel || !gp.panelMessageId) {
      if (clearStored && gp) {
        gp.panelMessageId = null;
        if (gp.settings) gp.settings.setPanel(gp.guildId, gp.textChannelId || channel?.id || null, null);
      }
      return false;
    }
    try {
      const message = await channel.messages.fetch(gp.panelMessageId).catch(() => null);
      if (deleteMessage && message && typeof message.delete === 'function') {
        await message.delete().catch(() => null);
      } else if (message && message.pinned && typeof message.unpin === 'function') {
        await message.unpin().catch(() => null);
      }
    } catch (_) {
      // best-effort cleanup
    }
    if (clearStored) {
      gp.panelMessageId = null;
      if (gp.settings) gp.settings.setPanel(gp.guildId, gp.textChannelId || channel?.id || null, null);
    }
    return true;
  }

  async update(gp) {
    if (!gp || gp.destroyed) return null;
    if (this.inFlight.has(gp.guildId)) return null;
    this.inFlight.add(gp.guildId);

    try {
      const channel = await this.resolveChannel(gp);
      if (!channel || typeof channel.send !== 'function') return null;

      const payload = buildPanel(gp, this.config, this.titles ? this.titles(gp.guildId) : null);
      // Edits must not re-set V2 flags; also clear old attachments.
      const editPayload = { ...payload, attachments: [] };
      delete editPayload.flags;

      if (gp.panelMessageId) {
        try {
          const message = await channel.messages.fetch(gp.panelMessageId);
          await message.edit(editPayload);
          await this.pinMessage(message);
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
      await this.pinMessage(message);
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
