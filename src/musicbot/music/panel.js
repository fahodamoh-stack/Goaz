'use strict';

const fs = require('node:fs');
const path = require('node:path');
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
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const { formatDuration, progressBar, truncate, loopLabel, statusLabel } = require('../utils/format');
const { colorFromHex, BRAND_COLOR } = require('../utils/embeds');
const { describeError } = require('../utils/errors');
const { sourceEmoji } = require('../utils/sourceEmoji');
const em = require('../emojis');

const PANEL_DEBOUNCE_MS = 700;
const MAX_SELECT_OPTIONS = 25;

// Discord allows 40 components in a Components V2 message and 5 action rows.
// The card is built to stay under both, with room to spare.
const MAX_ACTION_ROWS = 5;
const MAX_COMPONENTS = 40;

const STATUS_LABELS = {
  playing: 'Playing',
  paused: 'Paused',
  idle: 'Idle',
};

const ASSETS_DIR = path.resolve(__dirname, '..', '..', '..', 'assets');
const IDLE_GIF = path.join(ASSETS_DIR, 'music-idle.gif');
const LOADING_GIF = path.join(ASSETS_DIR, 'music-loading.gif');
const SKIP_GIF = path.join(ASSETS_DIR, 'music-skip.gif');

function button(id, label, style = ButtonStyle.Secondary, options = {}) {
  const built = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (options.disabled) built.setDisabled(true);
  if (options.emoji) built.setEmoji(options.emoji);
  return built;
}

function emojiFor(key) {
  return em.btn(key) || undefined;
}

function pickImage(snapshot) {
  const loading = snapshot.loading; // 'play' | 'skip' | 'seek' | null
  if (loading === 'skip') return { file: SKIP_GIF, name: 'music-skip.gif' };
  if (loading === 'play' || loading === 'seek') return { file: LOADING_GIF, name: 'music-loading.gif' };
  const track = snapshot.current;
  if (track && snapshot.status !== 'idle' && track.thumbnail) return { url: track.thumbnail };
  return { file: IDLE_GIF, name: 'music-idle.gif' };
}

function loadingLine(loading, track) {
  const title = track ? truncate(track.title, 90) : 'Loading…';
  if (loading === 'skip') return `**${title}**\nSkipping…`;
  if (loading === 'seek') return `**${title}**\nSeeking…`;
  return `**${title}**\nLoading track…`;
}

/**
 * Builds the music panel payload: one Components V2 card holding the track,
 * the progress, who is playing and every control.
 *
 * Layout is phone-first: short button labels, at most five rows, the state
 * (volume, loop, quality, bot) on one compact line instead of a wall of text.
 */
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
  const elapsed = snapshot.elapsedMs || snapshot.positionMs || 0;
  const total = track ? track.durationMs : 0;
  const fryOn = Boolean(gp && gp.fry);
  const seekStep = Number(snapshot.seekStepSeconds) || config.seekStepSeconds || 10;
  const maxVolume = snapshot.maxVolume ?? config.maxVolume ?? 150;
  const volume = snapshot.volume ?? config.defaultVolume ?? 70;
  const qualityLabelText = snapshot.qualityLabel || 'High';
  const hdOn = Boolean(snapshot.hd);
  const botLabel = snapshot.botLabel || config.primaryBotLabel || 'Main bot';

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

  // Track + progress
  if (loading) {
    const requester = track && track.requesterId ? `\n\n**Requested by:** <@${track.requesterId}>` : '';
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(loadingLine(loading, track) + requester));
  } else if (track && snapshot.status !== 'idle') {
    const bar = config.panel?.showProgressBar === false ? '' : `${progressBar(elapsed, total)}\n`;
    const totalLabel = track.isLive ? 'LIVE' : total > 0 ? formatDuration(total) : '?:??';
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**${sourceEmoji(track)}${truncate(track.title, 90)}**\n${bar}\`${formatDuration(elapsed)} / ${totalLabel}\``,
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**No track playing**\nUse \`/play\` to start playback.`),
    );
  }

  // One compact state line: requester, artist, volume, loop, quality, bot.
  const stateBits = [];
  if (track && !loading) {
    const requester = track.requesterId ? `<@${track.requesterId}>` : truncate(track.requesterName || 'Unknown', 24);
    stateBits.push(`**Requested by:** ${requester}`);
    if (track.artist) stateBits.push(`**Artist:** ${truncate(track.artist, 30)}`);
  }
  const controlBits = [
    `**Volume:** ${volume}%`,
    `**Loop:** ${loopLabel(snapshot.loopMode)}`,
    `**Quality:** ${qualityLabelText}`,
    `**Bot:** ${truncate(botLabel, 24)}`,
    `**Queue:** ${snapshot.queueSize || 0}`,
  ];
  // "Playing" is obvious from the Pause button; only spell out other states.
  if (track && snapshot.status !== 'idle' && snapshot.status !== 'playing')
    controlBits.push(`**Status:** ${STATUS_LABELS[snapshot.status] || statusLabel(snapshot.status)}`);
  if (fryOn) controlBits.push('**Fry:** On');
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [...(stateBits.length ? [stateBits.join(' • ')] : []), controlBits.join(' • ')].join('\n'),
    ),
  );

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
  const canSeek = !noTrack && !busy && !(track && track.isLive);

  // Row 1: transport
  const rowOne = new ActionRowBuilder().addComponents(
    button('panel:previous', 'Prev', ButtonStyle.Secondary, {
      disabled: !hasPrevious || busy,
      emoji: emojiFor('musicPlay'),
    }),
    button('panel:pause', isPaused ? 'Resume' : 'Pause', ButtonStyle.Primary, {
      disabled: noTrack || busy,
      emoji: emojiFor(isPaused ? 'musicResume' : 'musicPause'),
    }),
    button('panel:skip', 'Skip', ButtonStyle.Secondary, {
      disabled: noTrack || busy,
      emoji: emojiFor('musicSkip'),
    }),
    button('panel:stop', 'Stop', ButtonStyle.Danger, { disabled: noTrack || busy, emoji: emojiFor('musicStop') }),
    button('panel:queue', 'Queue', ButtonStyle.Secondary, { emoji: emojiFor('musicQueue') }),
  );

  // Row 2: volume + loop
  const rowTwo = new ActionRowBuilder().addComponents(
    button('panel:voldown', 'Vol -', ButtonStyle.Secondary, {
      disabled: volume <= 0,
      emoji: emojiFor('musicVolume'),
    }),
    button('panel:volreset', `${volume}%`, ButtonStyle.Secondary, {
      disabled: volume === (config.defaultVolume ?? 70),
    }),
    button('panel:volup', 'Vol +', ButtonStyle.Secondary, {
      disabled: volume >= maxVolume,
      emoji: emojiFor('musicVolume'),
    }),
    button('panel:looptrack', 'Loop', snapshot.loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary, {
      emoji: emojiFor('musicLoop'),
    }),
    button('panel:shuffle', 'Shuffle', ButtonStyle.Secondary, {
      disabled: (snapshot.queueSize || 0) < 2 || busy,
      emoji: emojiFor('musicShuffle'),
    }),
  );

  // Row 3: seek + queue edits
  const rowThree = new ActionRowBuilder().addComponents(
    button('panel:seekback', `-${seekStep}s`, ButtonStyle.Secondary, { disabled: !canSeek }),
    button('panel:seekfwd', `+${seekStep}s`, ButtonStyle.Secondary, { disabled: !canSeek }),
    button('panel:remove', 'Remove', ButtonStyle.Secondary, {
      disabled: (snapshot.queueSize || 0) === 0 || busy,
    }),
    button('panel:clear', 'Clear', ButtonStyle.Danger, {
      disabled: (snapshot.queueSize || 0) === 0 || busy,
      emoji: emojiFor('logDelete'),
    }),
    button('panel:leave', 'Leave', ButtonStyle.Danger, {
      disabled: !snapshot.connectedChannelId,
      emoji: emojiFor('logLeave'),
    }),
  );

  // Row 4: info, likes, replay, fry, HD
  const rowFour = new ActionRowBuilder().addComponents(
    button('panel:nowplaying', 'Info', ButtonStyle.Secondary, { emoji: emojiFor('nowPlaying') }),
    button('panel:like', 'Like', ButtonStyle.Secondary, {
      disabled: !track || busy,
      emoji: emojiFor('heartFilled'),
    }),
    button('panel:replay', 'Replay', ButtonStyle.Secondary, { disabled: !track || busy }),
    button('panel:fry', 'Fry', fryOn ? ButtonStyle.Danger : ButtonStyle.Secondary, { disabled: busy }),
    button('panel:hd', hdOn ? 'HD On' : 'HD', hdOn ? ButtonStyle.Primary : ButtonStyle.Secondary, {
      disabled: busy,
    }),
  );

  container.addActionRowComponents(rowOne);
  container.addActionRowComponents(rowTwo);
  container.addActionRowComponents(rowThree);
  container.addActionRowComponents(rowFour);

  // Row 5: jump to a track
  if (snapshot.queueSize > 0 && !busy) {
    const options = snapshot.queue.slice(0, MAX_SELECT_OPTIONS).map((item, index) => ({
      label: truncate(item.title, 90) || `Track ${index + 1}`,
      description: `${formatDuration(item.durationMs)}${item.artist ? ` • ${truncate(item.artist, 40)}` : ''}`,
      value: String(index),
    }));
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel:queueselect')
      .setPlaceholder('Jump to a track in the queue')
      .addOptions(options);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${panelFooter} • ${botLabel}`),
  );

  const payload = { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
  if (files.length) payload.files = files;
  return payload;
}

/** Counts every component in a payload, nested ones included. */
function countComponents(components) {
  let total = 0;
  for (const component of components || []) {
    total += 1;
    const data = typeof component.toJSON === 'function' ? component.toJSON() : component;
    if (data && Array.isArray(data.components)) total += countComponents(data.components);
  }
  return total;
}

/** The layout limits the card must respect; exported so tests can hold it to them. */
const PANEL_LIMITS = {
  maxActionRows: MAX_ACTION_ROWS,
  maxComponents: MAX_COMPONENTS,
  maxSelectOptions: MAX_SELECT_OPTIONS,
};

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

module.exports = { PanelManager, buildPanel, countComponents, PANEL_LIMITS, PANEL_DEBOUNCE_MS };
