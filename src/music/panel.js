'use strict';

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  RoleSelectMenuBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { t } = require('./strings');
const { formatDuration, progressBar, sourceEmojiKey, sourceLabel, truncate } = require('./search');
const { PRESETS, presetFor } = require('./filters');
const { gloryArtwork } = require('./artwork');

const EPHEMERAL_V2 = MessageFlags.Ephemeral | MessageFlags.IsComponentsV2;

function emojiId(app, key, guild) {
  if (!key) return null;
  // Music-worker bots are separate Discord applications: the main app's
  // application emojis are unavailable to them, so resolve by NAME from
  // the guild's own emojis instead (plain buttons otherwise — never a
  // wrong-app emoji id, which the API would reject).
  if (app.isMusicWorker) {
    const found = guild?.emojis?.cache?.find?.((e) => e.name === key);
    return found ? found.id : null;
  }
  return app.config.emojis?.[key] || null;
}

function button(app, customId, label, emojiKey, style = ButtonStyle.Secondary, guild = null) {
  const btn = new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
  const id = emojiId(app, emojiKey, guild);
  if (id) btn.setEmoji({ id });
  return btn;
}

function containerOf() {
  return new ContainerBuilder().setAccentColor(0xf0b232);
}

function upgradedArtwork(url) {
  // mqdefault is tiny; hqdefault exists for every YouTube video.
  return String(url).replace('/mqdefault.jpg', '/hqdefault.jpg');
}

// The small "Made by فهد اسد السججون <emoji>" signature + Copyright line
// on every music panel/help message.
async function madeByLine(app, guild) {
  const id = app.config.emojis?.madeByGlory || '1580575004016246925';
  const emoji = await resolveEmojiText(app.client, id, guild).catch(() => '');
  return [
    `-# Made by فهد اسد السججون${emoji ? ` ${emoji}` : ''}`,
    '-# Copyright © فهد اسد السججون',
  ].join('\n');
}

// ----- Help (posted once next to each voice room's panel) -----

async function buildHelpPayload(app, settings, guild) {
  const container = containerOf();
  const lines = [
    `# 🎵 ${t(settings, 'helpTitle')}`,
    t(settings, 'helpIntro'),
    '',
    t(settings, 'helpControls'),
    t(settings, 'helpQueue'),
    t(settings, 'helpFavPlaylist'),
    t(settings, 'helpFilters'),
    t(settings, 'helpVolume'),
    t(settings, 'helpControl'),
  ];
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(await madeByLine(app, guild)));
  return { flags: MessageFlags.IsComponentsV2, components: [container], files: [], allowedMentions: { parse: [] } };
}

// ----- Main music panel (one per voice channel, edited in place) -----

async function buildPanelPayload(app, session, panelRecord, settings, { isFavorite = false } = {}) {
  const guild = app.client.guilds.cache.get(session.guildId) || null;
  const vcId = panelRecord.voiceChannelId;
  const current = session.current || null;
  const files = [];

  const container = containerOf();

  if (current) {
    const art = await gloryArtwork(app, current).catch(() => null);
    if (art) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(`attachment://${art.name}`).setDescription(truncate(current.title, 200)),
        ),
      );
      files.push(new AttachmentBuilder(art.buffer, { name: art.name }));
    } else if (current.artworkUrl) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(upgradedArtwork(current.artworkUrl)).setDescription(truncate(current.title, 200)),
        ),
      );
    }
  }

  const nowPlayingEmoji = current && !session.paused
    ? await resolveEmojiText(app.client, emojiId(app, 'nowPlaying'), guild).catch(() => '')
    : '';
  const failedRecently = !current && !session.loading && session.lastFailed && Date.now() - session.lastFailed.at < 90000;
  const status = session.loading
    ? '⏳ **Loading...**'
    : failedRecently
      ? `⚠️ **Couldn't load:** ${truncate(session.lastFailed.title, 60)}`
      : !current
        ? `💤 **${t(settings, 'statusIdle')}**`
        : session.paused
          ? `⏸️ **${t(settings, 'statusPaused')}**`
          : `${nowPlayingEmoji || '💿'} **${t(settings, 'statusPlaying')}**`;
  const lines = [`# 🎵 ${t(settings, 'title')}`, status];

  if (current) {
    const titleText = current.uri ? `[${truncate(current.title, 120)}](${current.uri})` : truncate(current.title, 120);
    lines.push(`**♪ ${titleText}**`, truncate(current.author || '', 120));
    const durText = current.isStream || !current.durationMs
      ? `${progressBar(session.positionMs || 0, 0)} ${t(settings, 'live')}`
      : `${progressBar(session.positionMs || 0, current.durationMs)} ${formatDuration(session.positionMs || 0)} / ${formatDuration(current.durationMs)}`;
    lines.push(durText);
    const sourceText = `${await resolveEmojiText(app.client, emojiId(app, sourceEmojiKey(current.sourceName)), guild).catch(() => '')} ${sourceLabel(current.sourceName)}`.trim();
    const requester = current.requestedBy ? `<@${current.requestedBy}>` : truncate(current.requestedByName || '—', 40);
    lines.push(`👤 ${t(settings, 'requestedBy')} ${requester} · 🎧 ${sourceText}`);
  } else {
    lines.push(t(settings, 'idleHint'));
  }

  const loopText = session.loop === 'track'
    ? t(settings, 'loopTrack')
    : session.loop === 'queue'
      ? t(settings, 'loopQueue')
      : t(settings, 'loopOff');
  lines.push(`📋 ${t(settings, 'queueLabel')}: **${session.queue.length}** ${t(settings, 'songs')} · 🔊 ${t(settings, 'volumeLabel')}: **${session.volume}%**`);
  lines.push(`🎛️ ${t(settings, 'filterLabel')}: **${presetFor(session.filter).label}** · 🔁 ${loopText}`);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));

  const pauseBtn = session.paused
    ? button(app, `music:resume:${vcId}`, 'RESUME', 'musicResume', ButtonStyle.Primary, guild)
    : button(app, `music:pause:${vcId}`, 'PAUSE', 'musicPause', ButtonStyle.Primary, guild);
  const loopBtn = button(
    app,
    `music:loop:${vcId}`,
    session.loop === 'track' ? 'LOOP: TRACK' : session.loop === 'queue' ? 'LOOP: QUEUE' : 'LOOP',
    'musicLoop',
    session.loop === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success,
    guild,
  );
  const favBtn = button(
    app,
    `music:fav:${vcId}`,
    'FAVORITE',
    'musicFavorite',
    isFavorite ? ButtonStyle.Danger : ButtonStyle.Secondary,
    guild,
  );

  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    button(app, `music:play:${vcId}`, 'PLAY', 'musicPlay', ButtonStyle.Success, guild),
    pauseBtn,
    button(app, `music:skip:${vcId}`, 'SKIP', 'musicSkip', ButtonStyle.Secondary, guild),
    button(app, `music:stop:${vcId}`, 'STOP', 'musicStop', ButtonStyle.Danger, guild),
    loopBtn,
  ));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    button(app, `music:queue:${vcId}`, 'QUEUE', 'musicQueue', ButtonStyle.Secondary, guild),
    button(app, `music:volume:${vcId}`, 'VOLUME', 'musicVolume', ButtonStyle.Secondary, guild),
    button(app, `music:filters:${vcId}`, 'FILTERS', 'musicFilters', ButtonStyle.Secondary, guild),
    button(app, `music:lyrics:${vcId}`, 'LYRICS', 'musicLyrics', ButtonStyle.Secondary, guild),
    button(app, `music:shuffle:${vcId}`, 'SHUFFLE', 'musicShuffle', ButtonStyle.Secondary, guild),
  ));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    button(app, `music:playlist:${vcId}`, 'PLAYLIST', 'musicPlaylist', ButtonStyle.Secondary, guild),
    favBtn,
    button(app, `music:settings:${vcId}`, 'SETTINGS', 'settingsGear', ButtonStyle.Secondary, guild),
  ));

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(1));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(await madeByLine(app, guild)));

  return { flags: MessageFlags.IsComponentsV2, components: [container], files, allowedMentions: { parse: [] } };
}

// ----- Queue (ephemeral, paged) -----

const QUEUE_PAGE_SIZE = 10;

function buildQueuePayload(app, session, settings, panelRecord, page = 1) {
  const vcId = panelRecord.voiceChannelId;
  const total = session.queue.length;
  const pages = Math.max(1, Math.ceil(total / QUEUE_PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, page), pages);
  const container = containerOf();
  const lines = [`## 📋 ${t(settings, 'queueTitle')} — ${total} ${t(settings, 'songs')}`];
  if (session.current) {
    lines.push(`${t(settings, 'nowPlayingLine')}: **${truncate(session.current.title, 100)}** — ${truncate(session.current.author || '', 60)}`);
    lines.push('');
  }
  if (!total) {
    lines.push(t(settings, 'queueEmpty'));
  } else {
    const start = (currentPage - 1) * QUEUE_PAGE_SIZE;
    session.queue.slice(start, start + QUEUE_PAGE_SIZE).forEach((track, i) => {
      lines.push(`**${start + i + 1}.** ${truncate(track.title, 90)} — ${truncate(track.author || '', 50)}${track.requestedBy ? ` · <@${track.requestedBy}>` : ''}`);
    });
  }
  lines.push('', `-# ${t(settings, 'pageOf', { page: currentPage, pages })}`);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));

  const row = new ActionRowBuilder().addComponents(
    button(app, `music:queue:${vcId}:${currentPage - 1}`, '◀ Prev', 'caretLeft', ButtonStyle.Secondary)
      .setDisabled(currentPage <= 1),
    button(app, `music:queue:${vcId}:${currentPage + 1}`, 'Next ▶', 'caretRight', ButtonStyle.Secondary)
      .setDisabled(currentPage >= pages),
  );
  container.addActionRowComponents(row);

  return {
    payload: { flags: EPHEMERAL_V2, components: [container], files: [], allowedMentions: { parse: [] } },
    page: currentPage,
    pages,
  };
}

// ----- Admin settings panel (ephemeral) -----

function toggleOption(value, label, enabled, app) {
  const opt = new StringSelectMenuOptionBuilder()
    .setLabel(label)
    .setValue(value)
    .setDescription(enabled ? 'ON — click to turn off' : 'OFF — click to turn on');
  const gear = emojiId(app, enabled ? 'check' : 'filterReset');
  if (gear) opt.setEmoji({ id: gear });
  return opt;
}

function buildSettingsPayload(app, settings, panelRecord) {
  const vcId = panelRecord.voiceChannelId;
  const container = containerOf();
  const onOff = (v) => (v ? 'ON' : 'OFF');
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent([
      `# ⚙️ ${t(settings, 'settingsTitle')}`,
      `🎧 DJ Role: ${settings.djRoleId ? `<@&${settings.djRoleId}>` : '—'} · 💬 Music channel: ${settings.textChannelId ? `<#${settings.textChannelId}>` : '— (auto)'}`,
      `🔊 Default volume: **${settings.defaultVolume}%** · 🗳️ Vote Skip: **${onOff(settings.voteSkip)}** · 🚪 Auto disconnect: **${onOff(settings.autoDisconnect)}** (${settings.idleSeconds}s) · 🏠 Empty room → voice247 in **10s**`,
      `♾️ 24/7 mode: **${onOff(settings.mode247)}** · 🌐 Language: **${settings.language === 'ar' ? 'العربية' : 'English'}**`,
    ].join('\n')),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));

  const djSelect = new RoleSelectMenuBuilder()
    .setCustomId(`musicset:djrole:${vcId}`)
    .setPlaceholder('Pick the DJ role (controls without owning the room)');
  if (settings.djRoleId) {
    try {
      djSelect.setDefaultValues([{ id: settings.djRoleId, type: 'role' }]);
    } catch (_) { /* older mock shapes */ }
  }
  container.addActionRowComponents(new ActionRowBuilder().addComponents(djSelect));

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`musicset:textchannel:${vcId}`)
    .setPlaceholder('Music text channel (blank = auto per room)')
    .setChannelTypes(ChannelType.GuildText);
  if (settings.textChannelId) {
    try {
      channelSelect.setDefaultValues([{ id: settings.textChannelId, type: 'channel' }]);
    } catch (_) { /* older mock shapes */ }
  }
  container.addActionRowComponents(new ActionRowBuilder().addComponents(channelSelect));

  const toggleSelect = new StringSelectMenuBuilder()
    .setCustomId(`musicset:toggle:${vcId}`)
    .setPlaceholder('Toggle a setting…')
    .addOptions(
      toggleOption('toggle:voteSkip', 'Vote Skip', settings.voteSkip, app),
      toggleOption('toggle:autoDisconnect', 'Auto Disconnect', settings.autoDisconnect, app),
      toggleOption('toggle:mode247', '24/7 Mode', settings.mode247, app),
      new StringSelectMenuOptionBuilder()
        .setLabel('Language / اللغة')
        .setValue('toggle:language')
        .setDescription(settings.language === 'ar' ? 'العربية — اضغط للإنجليزية' : 'English — click for Arabic (العربية)'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Remove DJ Role')
        .setValue('clear:djrole')
        .setDescription('Nobody gets DJ controls'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Remove music text channel')
        .setValue('clear:textchannel')
        .setDescription('Back to automatic per-room channels'),
    );
  container.addActionRowComponents(new ActionRowBuilder().addComponents(toggleSelect));

  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    button(app, `musicset:volume:${vcId}`, 'DEFAULT VOLUME', 'musicVolume'),
    button(app, `musicset:idle:${vcId}`, 'IDLE TIME', 'musicPause'),
  ));

  return { flags: EPHEMERAL_V2, components: [container], files: [], allowedMentions: { parse: [] } };
}

function presetOptions(app, guild) {
  return Object.entries(PRESETS).map(([key, preset]) => {
    const opt = new StringSelectMenuOptionBuilder().setLabel(preset.label).setValue(key);
    const id = emojiId(app, preset.emojiKey, guild);
    if (id) opt.setEmoji({ id });
    return opt;
  });
}

module.exports = {
  EPHEMERAL_V2,
  QUEUE_PAGE_SIZE,
  emojiId,
  buildHelpPayload,
  buildPanelPayload,
  buildQueuePayload,
  buildSettingsPayload,
  presetOptions,
  madeByLine,
};
