'use strict';

const {
  ActionRowBuilder,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { isAdmin } = require('../utils/permissions');
const { t } = require('./strings');
const { formatDuration, sourceEmojiKey, truncate } = require('./search');
const { EPHEMERAL_V2, buildQueuePayload, buildSettingsPayload, presetOptions, emojiId } = require('./panel');

const STALE_TEXT = 'This panel is out of date — rejoin the voice channel to get a fresh one.\nهذه اللوحة قديمة — ادخل الروم الصوتي تاني عشان توصلك لوحة جديدة.';
const SEARCH_TTL_MS = 3 * 60 * 1000;

const ephem = (interaction, content) =>
  interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

// Discord gives interactions 3 seconds to acknowledge. Anything that can
// wait on Lavalink (joining voice, loading a track) defers first and
// edits the ephemeral reply when done — otherwise members see
// "didn't respond in time".
const deferEphem = (interaction) => interaction.deferReply({ flags: MessageFlags.Ephemeral });
const editEphem = (interaction, content) =>
  interaction.editReply({ content, allowedMentions: { parse: [] } });

// After enqueueing a track that should start now: show "Loading…" first,
// then only claim "Now playing" once Lavalink actually started it (or
// report the failure). The interaction was already deferred, so waiting
// up to the load timeout here is safe.
async function confirmStarted(manager, interaction, session, res, settings, { multi = false } = {}) {
  const first = res && res.first;
  if (!first) return editEphem(interaction, t(settings, 'queueEmpty'));
  await editEphem(interaction, `⏳ Loading **${truncate(first.title, 90)}**…`);
  const ok = await manager.waitForStart(session, first.uid, 60000);
  if (!ok) return editEphem(interaction, '⚠️ Could not load that track — it was skipped. Try another result.');
  // A deafened member hears nothing even when playback is perfect — say so.
  const deafNote = interaction.member?.voice?.deaf
    ? '\n⚠️ You are deafened in the voice channel — undeafen yourself to hear the music.'
    : '';
  if (multi) return editEphem(interaction, t(settings, 'enqueuedCount', { n: res.added }) + deafNote);
  return editEphem(interaction, t(settings, 'nowPlayingConfirm', { title: truncate(first.title, 90) }) + deafNote);
}

const requesterOf = (interaction) => ({
  id: interaction.user?.id || null,
  name: interaction.member?.displayName || interaction.user?.username || null,
});

function textModal(customId, title, inputId, label, opts = {}) {
  const field = new TextInputBuilder()
    .setCustomId(inputId)
    .setLabel(label)
    .setStyle(TextInputStyle.Short)
    .setRequired(opts.required !== false);
  if (opts.placeholder) field.setPlaceholder(opts.placeholder);
  if (opts.maxLength) field.setMaxLength(opts.maxLength);
  if (opts.value) field.setValue(opts.value);
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title.slice(0, 45))
    .addComponents(new ActionRowBuilder().addComponents(field));
}

function ephemeralContainer(lines, rows = []) {
  const container = new ContainerBuilder().setAccentColor(0xf0b232);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  for (const row of rows) container.addActionRowComponents(row);
  return { flags: EPHEMERAL_V2, components: [container], files: [], allowedMentions: { parse: [] } };
}

function optionEmoji(app, key, guild) {
  const id = emojiId(app, key, guild);
  return id ? { id } : undefined;
}

function panelContext(manager, interaction, voiceChannelId) {
  const guild = interaction.guild;
  if (!guild || !voiceChannelId) return null;
  const panelRecord = manager.getPanelRecord(voiceChannelId);
  if (!panelRecord || panelRecord.guildId !== guild.id) return null;
  const session = manager.getOrCreateSession(guild.id, voiceChannelId, panelRecord.textChannelId);
  const settings = manager.getSettings(guild.id);
  return { guild, panelRecord, session, settings };
}

const inAnyVoice = (member) => Boolean(member?.voice?.channelId);

// Controllers (and the guild owner/admins) may act from the panel even when
// they stepped out of the voice room; everyone else must be sitting in it.
function inPanelVoice(app, interaction, panelRecord) {
  const member = interaction.member;
  if (member?.voice?.channelId === panelRecord.voiceChannelId) return true;
  if (member && interaction.guild && member.id === interaction.guild.ownerId) return true;
  try {
    return isAdmin(member, app);
  } catch (_) {
    return false;
  }
}

function requireController(manager, app, interaction, ctx) {
  const { session, panelRecord, settings } = ctx;
  if (!manager.isController(interaction.member, session, panelRecord)) {
    return ephem(interaction, t(settings, 'noPermission'));
  }
  if (!inPanelVoice(app, interaction, panelRecord)) {
    return ephem(interaction, t(settings, 'joinPanelVoice'));
  }
  return null;
}

function requireRequester(interaction, settings) {
  if (!inAnyVoice(interaction.member)) return ephem(interaction, t(settings, 'joinVoiceFirst'));
  return null;
}

function moveSessionToPanel(session, panelRecord) {
  if (session.voiceChannelId !== panelRecord.voiceChannelId) {
    session.voiceChannelId = panelRecord.voiceChannelId;
  }
  session.textChannelId = panelRecord.textChannelId;
}

function backendProblem(manager, interaction, settings) {
  // Native/remote setups never need a Lavalink node: search runs natively on
  // the main bot and the audio comes from worker bots.
  if (manager.fake || manager.mode === 'remote' || manager.mode === 'worker') return null;
  if (!manager.configured) return ephem(interaction, t(settings, 'musicNotSetUp'));
  if (!manager.nodeConnected()) return ephem(interaction, t(settings, 'noNode'));
  return null;
}

function pruneToken(manager, token) {
  const entry = manager.searches.get(token);
  if (entry && entry.expiresAt && entry.expiresAt < Date.now()) {
    manager.searches.delete(token);
    return null;
  }
  return entry || null;
}

function remember(manager, token, entry) {
  entry.expiresAt = Date.now() + SEARCH_TTL_MS;
  manager.searches.set(token, entry);
  const timer = setTimeout(() => manager.searches.delete(token), SEARCH_TTL_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

// ----- button actions -----

async function onPlay(manager, interaction, ctx) {
  const { settings, panelRecord } = ctx;
  const refused = backendProblem(manager, interaction, settings) || requireRequester(interaction, settings);
  if (refused) return refused;
  moveSessionToPanel(ctx.session, panelRecord);
  return interaction.showModal(
    textModal(`musicmodal:search:${panelRecord.voiceChannelId}`, 'Glory Music — Search', 'query', 'Song name or link', {
      placeholder: 'Song name, or a YouTube / Spotify / Apple Music link',
      maxLength: 300,
    }),
  );
}

async function onPauseToggle(manager, interaction, ctx) {
  const { session, settings } = ctx;
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  if (!session.current) return ephem(interaction, t(settings, 'nothingPlaying'));
  await deferEphem(interaction);
  const paused = await manager.togglePause(session);
  return editEphem(interaction, t(settings, paused ? 'pausedDone' : 'resumedDone'));
}

async function onSkip(manager, interaction, ctx) {
  const { session, settings } = ctx;
  if (!session.current) return ephem(interaction, t(settings, 'nothingPlaying'));
  if (!inPanelVoice(manager.app, interaction, ctx.panelRecord)) {
    return ephem(interaction, t(settings, 'joinPanelVoice'));
  }
  await deferEphem(interaction);
  const res = await manager.requestSkip(session, interaction.member);
  if (res.action === 'skipped') return editEphem(interaction, t(settings, 'skipped'));
  if (res.action === 'voted') return editEphem(interaction, t(settings, 'voteCast', { votes: res.votes, needed: res.needed }));
  if (res.error === 'alreadyVoted') {
    return editEphem(interaction, t(settings, 'alreadyVoted', { votes: res.votes, needed: res.needed }));
  }
  return editEphem(interaction, t(settings, 'nothingPlaying'));
}

async function onStop(manager, interaction, ctx) {
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  await deferEphem(interaction);
  await manager.stopSession(ctx.session);
  return editEphem(interaction, t(ctx.settings, 'stoppedDone'));
}

async function onLoop(manager, interaction, ctx) {
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  const mode = await manager.cycleLoop(ctx.session);
  const key = `loop${mode[0].toUpperCase()}${mode.slice(1)}`;
  return ephem(interaction, t(ctx.settings, 'loopSet', { mode: t(ctx.settings, key) }));
}

async function onShuffle(manager, interaction, ctx) {
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  if (ctx.session.queue.length < 2) return ephem(interaction, t(ctx.settings, 'queueEmpty'));
  manager.shuffle(ctx.session);
  await manager.updateSessionPanel(ctx.session);
  return ephem(interaction, t(ctx.settings, 'shuffled'));
}

async function onVolume(manager, interaction, ctx) {
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  return interaction.showModal(
    textModal(`musicmodal:volume:${ctx.panelRecord.voiceChannelId}`, 'Glory Music — Volume', 'volume', `Volume 0-100 (now ${ctx.session.volume})`, {
      placeholder: '80',
      maxLength: 3,
    }),
  );
}

async function onFilters(manager, interaction, ctx) {
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  const select = new StringSelectMenuBuilder()
    .setCustomId(`musicselect:filter:${ctx.panelRecord.voiceChannelId}`)
    .setPlaceholder('Choose a sound filter…')
    .addOptions(presetOptions(manager.app, interaction.guild));
  return interaction.reply(ephemeralContainer(['🎛️ **Filters**'], [new ActionRowBuilder().addComponents(select)]));
}

async function onLyrics(manager, interaction, ctx) {
  const { session, settings } = ctx;
  if (!session.current) return ephem(interaction, t(settings, 'nothingPlaying'));
  let text = null;
  try {
    text = await manager.getLyrics(session);
  } catch (_) {
    text = null;
  }
  if (!text) return ephem(interaction, t(settings, 'lyricsUnavailable'));
  const body = String(text).slice(0, 3800);
  return ephem(interaction, `**${t(settings, 'lyricsTitle', { title: truncate(session.current.title, 80) })}**\n${body}`);
}

async function onQueue(manager, interaction, ctx, pageRaw) {
  const built = buildQueuePayload(manager.app, ctx.session, ctx.settings, ctx.panelRecord, pageRaw ? Number(pageRaw) : 1);
  if (pageRaw !== undefined && pageRaw !== '') return interaction.update(built.payload);
  return interaction.reply(built.payload);
}

async function onFav(manager, interaction, ctx) {
  const { session, settings, panelRecord } = ctx;
  const refused = requireRequester(interaction, settings);
  if (refused) return refused;
  if (!session.current) {
    const favorites = manager.getFavorites(interaction.user.id);
    if (!favorites.length) return ephem(interaction, t(settings, 'favEmpty'));
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(`Play all favorites (${favorites.length})`)
      .setValue('play');
    const emoji = optionEmoji(manager.app, 'musicFavorite', ctx.guild);
    if (emoji) opt.setEmoji(emoji);
    const select = new StringSelectMenuBuilder()
      .setCustomId(`musicselect:favPlay:${panelRecord.voiceChannelId}`)
      .setPlaceholder(t(settings, 'pickFavorites'))
      .addOptions(opt);
    return interaction.reply(
      ephemeralContainer([`♥ ${t(settings, 'pickFavorites')}`], [new ActionRowBuilder().addComponents(select)]),
    );
  }
  const res = manager.toggleFavorite(interaction.user.id, session.current);
  await manager.updateGuildPanels(session.guildId).catch(() => {});
  return ephem(
    interaction,
    t(settings, res.added ? 'favAdded' : 'favRemoved', { title: truncate(session.current.title, 80) }),
  );
}

async function onPlaylist(manager, interaction, ctx) {
  const { session, settings, panelRecord } = ctx;
  const refused = requireRequester(interaction, settings);
  if (refused) return refused;
  const userId = interaction.user.id;
  const playlists = manager.getPlaylists(userId);
  const favorites = manager.getFavorites(userId);
  const playOptions = [];
  if (session.current) {
    for (const pl of playlists) {
      const opt = new StringSelectMenuOptionBuilder()
        .setLabel(truncate(`Add to ${pl.name}`, 100))
        .setValue(`add:${pl.id}`)
        .setDescription(`${pl.tracks.length} songs`);
      const emoji = optionEmoji(manager.app, 'musicPlaylist', ctx.guild);
      if (emoji) opt.setEmoji(emoji);
      playOptions.push(opt);
    }
  }
  for (const pl of playlists) {
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(truncate(`Play ${pl.name}`, 100))
      .setValue(`play:${pl.id}`)
      .setDescription(`${pl.tracks.length} songs`);
    const emoji = optionEmoji(manager.app, 'musicPlay', ctx.guild);
    if (emoji) opt.setEmoji(emoji);
    playOptions.push(opt);
  }
  if (favorites.length) {
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(`Play Favorites (${favorites.length})`)
      .setValue('play:favorites');
    const emoji = optionEmoji(manager.app, 'musicFavorite', ctx.guild);
    if (emoji) opt.setEmoji(emoji);
    playOptions.push(opt);
  }
  if (playlists.length) {
    playOptions.push(new StringSelectMenuOptionBuilder().setLabel(t(settings, 'playlistManage')).setValue('__manage__'));
  }

  const rows = [];
  if (playOptions.length) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`musicselect:playlistAction:${panelRecord.voiceChannelId}`)
      .setPlaceholder(t(settings, session.current ? 'playlistPickAdd' : 'playlistPickPlay'))
      .addOptions(playOptions.slice(0, 25));
    rows.push(new ActionRowBuilder().addComponents(select));
  }
  const newOpt = new StringSelectMenuOptionBuilder()
    .setLabel(t(settings, session.current ? 'playlistNewWithCurrent' : 'playlistNewEmpty'))
    .setValue('__new__');
  const newEmoji = optionEmoji(manager.app, 'musicPlaylist', ctx.guild);
  if (newEmoji) newOpt.setEmoji(newEmoji);
  const newSelect = new StringSelectMenuBuilder()
    .setCustomId(`musicselect:playlistNew:${panelRecord.voiceChannelId}`)
    .setPlaceholder(t(settings, 'playlistNewEmpty'))
    .addOptions(newOpt);
  rows.push(new ActionRowBuilder().addComponents(newSelect));

  const lines = [`🎵 **${t(settings, 'playlistPickPlay')}**`];
  if (!playlists.length && !favorites.length) lines.push(t(settings, 'noPlaylists'));
  if (session.current) lines.push(`♪ ${truncate(session.current.title, 100)}`);
  return interaction.reply(ephemeralContainer(lines, rows));
}

async function onSettings(manager, interaction, ctx) {
  let allowed = false;
  try {
    allowed = isAdmin(interaction.member, manager.app);
  } catch (_) { /* fall through */ }
  if (!allowed) return ephem(interaction, t(ctx.settings, 'settingsOnlyAdmin'));
  return interaction.reply(buildSettingsPayload(manager.app, ctx.settings, ctx.panelRecord));
}

// ----- modal submits -----

async function onSearchModal(manager, interaction, vcId) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const { session, settings, panelRecord } = ctx;
  const problem = backendProblem(manager, interaction, settings) || requireRequester(interaction, settings);
  if (problem) return problem;
  const query = String(interaction.fields.getTextInputValue('query') || '').trim();
  if (!query) return ephem(interaction, t(settings, 'joinVoiceFirst'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let resolved;
  try {
    resolved = await manager.resolveInput(query);
  } catch (err) {
    const content = err && err.message === 'noNode' ? t(settings, 'noNode') : t(settings, 'musicNotSetUp');
    return interaction.editReply({ content, allowedMentions: { parse: [] } });
  }
  if (!resolved || !resolved.tracks || !resolved.tracks.length) {
    return interaction.editReply({
      content: 'I could not find anything for that. Try another song name or link.',
      allowedMentions: { parse: [] },
    });
  }
  moveSessionToPanel(session, panelRecord);
  const requester = requesterOf(interaction);

  if (resolved.kind === 'direct') {
    const res = await manager.enqueue(session, resolved.tracks, requester);
    if (res.started) return confirmStarted(manager, interaction, session, res, settings, { multi: resolved.tracks.length > 1 });
    const content = resolved.tracks.length > 1
      ? t(settings, 'enqueuedCount', { n: res.added })
      : t(settings, 'addedAt', { pos: session.queue.length, title: truncate(res.first.title, 90) });
    return interaction.editReply({ content, allowedMentions: { parse: [] } });
  }

  const token = manager.makeToken();
  remember(manager, token, {
    kind: 'search',
    userId: interaction.user.id,
    guildId: ctx.guild.id,
    voiceChannelId: vcId,
    query,
    tracks: resolved.tracks,
  });
  // Start pulling the top result right now: extraction happens while the
  // user reads the results, so picking it plays almost immediately.
  manager.preflight(session, resolved.tracks[0]);
  const options = resolved.tracks.slice(0, 25).map((track, i) => {
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(truncate(`${i + 1}. ${track.title}`, 100))
      .setValue(String(i))
      .setDescription(truncate(`${track.author || ''} • ${formatDuration(track.durationMs)}`, 100));
    const emoji = optionEmoji(manager.app, sourceEmojiKey(track.sourceName), ctx.guild);
    if (emoji) opt.setEmoji(emoji);
    return opt;
  });
  const select = new StringSelectMenuBuilder()
    .setCustomId(`musicselect:search:${token}`)
    .setPlaceholder('Pick a song…')
    .addOptions(options);
  const container = new ContainerBuilder().setAccentColor(0xf0b232);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(t(settings, 'resultsFor', { query: truncate(query, 90) })),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  return interaction.editReply({
    flags: EPHEMERAL_V2,
    components: [container],
    files: [],
    allowedMentions: { parse: [] },
  });
}

async function onVolumeModal(manager, interaction, vcId) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  const raw = interaction.fields.getTextInputValue('volume');
  const pct = Number(raw);
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
    return ephem(interaction, 'Give a whole number between 0 and 100.');
  }
  await manager.setVolume(ctx.session, pct);
  return ephem(interaction, t(ctx.settings, 'volumeSet', { volume: pct }));
}

async function openPlaylistNameModal(manager, interaction, vcId, withTrack) {
  const token = manager.makeToken();
  remember(manager, token, {
    kind: 'playlistCreate',
    userId: interaction.user.id,
    guildId: interaction.guild.id,
    voiceChannelId: vcId,
    withTrack: Boolean(withTrack),
  });
  return interaction.showModal(
    textModal(`musicmodal:playlistName:${vcId}:${token}`, 'New playlist — Glory Music', 'name', 'Playlist name', {
      placeholder: 'My Glory mix',
      maxLength: 80,
    }),
  );
}

async function onPlaylistNameModal(manager, interaction, vcId, token) {
  const entry = pruneToken(manager, token);
  if (!entry || entry.userId !== interaction.user.id) return ephem(interaction, t(manager.getSettings(interaction.guild.id), 'searchExpired'));
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const name = String(interaction.fields.getTextInputValue('name') || '').trim();
  if (!name) return ephem(interaction, 'Give the playlist a name.');
  manager.searches.delete(token);
  const track = entry.withTrack ? ctx.session.current : null;
  manager.createPlaylist(interaction.user.id, name, track);
  return ephem(interaction, t(ctx.settings, track ? 'playlistCreated' : 'playlistCreatedNoSong', { name: truncate(name, 60) }));
}

async function onPlaylistRenameModal(manager, interaction, vcId, token) {
  const entry = pruneToken(manager, token);
  if (!entry || entry.userId !== interaction.user.id) return ephem(interaction, t(manager.getSettings(interaction.guild.id), 'searchExpired'));
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const name = String(interaction.fields.getTextInputValue('name') || '').trim();
  if (!name) return ephem(interaction, 'Give the playlist a name.');
  manager.searches.delete(token);
  manager.renamePlaylist(interaction.user.id, entry.playlistId, name);
  return ephem(interaction, t(ctx.settings, 'playlistRenamed', { name: truncate(name, 60) }));
}

// ----- select menus -----

async function onSearchSelect(manager, interaction, token) {
  const entry = pruneToken(manager, token);
  const anySettings = manager.getSettings(interaction.guild.id);
  if (!entry) return ephem(interaction, t(anySettings, 'searchExpired'));
  if (entry.userId !== interaction.user.id) return ephem(interaction, t(anySettings, 'notYourSearch'));
  const ctx = panelContext(manager, interaction, entry.voiceChannelId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const refused = backendProblem(manager, interaction, ctx.settings) || requireRequester(interaction, ctx.settings);
  if (refused) return refused;
  const index = Number(interaction.values?.[0]);
  const record = entry.tracks[index];
  if (!record) return ephem(interaction, t(ctx.settings, 'searchExpired'));
  // Another result picked: drop the speculative download of the first one.
  if (index !== 0) manager.cancelPreflight(ctx.session);
  moveSessionToPanel(ctx.session, ctx.panelRecord);
  await deferEphem(interaction);
  const res = await manager.enqueue(ctx.session, [record], requesterOf(interaction));
  manager.searches.delete(token);
  if (res.started) return confirmStarted(manager, interaction, ctx.session, res, ctx.settings);
  return editEphem(interaction, t(ctx.settings, 'addedAt', { pos: ctx.session.queue.length, title: truncate(record.title, 90) }));
}

async function onFilterSelect(manager, interaction, vcId) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const refused = requireController(manager, manager.app, interaction, ctx);
  if (refused) return refused;
  const preset = await manager.setFilter(ctx.session, String(interaction.values?.[0] || 'off'));
  return ephem(interaction, t(ctx.settings, 'filterSet', { filter: preset.label }));
}

async function onFavPlaySelect(manager, interaction, vcId) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const refused = backendProblem(manager, interaction, ctx.settings) || requireRequester(interaction, ctx.settings);
  if (refused) return refused;
  const favorites = manager.getFavorites(interaction.user.id);
  if (!favorites.length) return ephem(interaction, t(ctx.settings, 'favEmpty'));
  moveSessionToPanel(ctx.session, ctx.panelRecord);
  await deferEphem(interaction);
  const res = await manager.enqueue(ctx.session, favorites, requesterOf(interaction));
  if (res.started) return confirmStarted(manager, interaction, ctx.session, res, ctx.settings, { multi: true });
  return editEphem(interaction, t(ctx.settings, 'playlistPlaying', { name: 'Favorites', n: res.added }));
}

async function onPlaylistActionSelect(manager, interaction, vcId, kind) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const { session, settings, panelRecord } = ctx;
  const value = String(interaction.values?.[0] || '');
  const userId = interaction.user.id;

  if (kind === 'playlistNew') {
    const refused = requireRequester(interaction, settings);
    if (refused) return refused;
    return openPlaylistNameModal(manager, interaction, vcId, Boolean(session.current));
  }

  // play/add/manage come from the first select.
  const refused = requireRequester(interaction, settings);
  if (refused) return refused;

  if (value === '__manage__') {
    const playlists = manager.getPlaylists(userId);
    if (!playlists.length) return ephem(interaction, t(settings, 'noPlaylists'));
    const options = [];
    for (const pl of playlists) {
      options.push(
        new StringSelectMenuOptionBuilder()
          .setLabel(truncate(`Rename: ${pl.name}`, 100))
          .setValue(`ren:${pl.id}`)
          .setDescription(`${pl.tracks.length} songs`),
        new StringSelectMenuOptionBuilder()
          .setLabel(truncate(`Delete: ${pl.name}`, 100))
          .setValue(`del:${pl.id}`)
          .setDescription('This cannot be undone'),
      );
    }
    const select = new StringSelectMenuBuilder()
      .setCustomId(`musicselect:playlistManage:${vcId}`)
      .setPlaceholder('Rename or delete a playlist…')
      .addOptions(options.slice(0, 25));
    return interaction.reply(ephemeralContainer(['🎵 **Playlists**'], [new ActionRowBuilder().addComponents(select)]));
  }

  if (value.startsWith('add:')) {
    if (!session.current) return ephem(interaction, t(settings, 'nothingPlaying'));
    const pl = manager.addToPlaylist(userId, value.slice(4), session.current);
    if (!pl) return ephem(interaction, t(settings, 'noPlaylists'));
    return ephem(interaction, t(settings, 'playlistAdded', { title: truncate(session.current.title, 80), name: truncate(pl.name, 60) }));
  }

  if (value.startsWith('play:')) {
    const problem = backendProblem(manager, interaction, settings);
    if (problem) return problem;
    const target = value.slice(5);
    const tracks = target === 'favorites'
      ? manager.getFavorites(userId)
      : (manager.getPlaylist(userId, target)?.tracks || []);
    const name = target === 'favorites' ? 'Favorites' : manager.getPlaylist(userId, target)?.name || 'Playlist';
    if (!tracks.length) return ephem(interaction, t(settings, 'queueEmpty'));
    moveSessionToPanel(session, panelRecord);
    await deferEphem(interaction);
    const res = await manager.enqueue(session, tracks, requesterOf(interaction));
    if (res.started) return confirmStarted(manager, interaction, session, res, settings, { multi: true });
    return editEphem(interaction, t(settings, 'playlistPlaying', { name: truncate(name, 60), n: res.added }));
  }

  return ephem(interaction, t(settings, 'noPlaylists'));
}

async function onPlaylistManageSelect(manager, interaction, vcId) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  const value = String(interaction.values?.[0] || '');
  const userId = interaction.user.id;
  if (value.startsWith('del:')) {
    const pl = manager.getPlaylist(userId, value.slice(4));
    if (!pl) return ephem(interaction, t(ctx.settings, 'noPlaylists'));
    manager.deletePlaylist(userId, pl.id);
    return ephem(interaction, t(ctx.settings, 'playlistDeleted', { name: truncate(pl.name, 60) }));
  }
  if (value.startsWith('ren:')) {
    const pl = manager.getPlaylist(userId, value.slice(4));
    if (!pl) return ephem(interaction, t(ctx.settings, 'noPlaylists'));
    const token = manager.makeToken();
    remember(manager, token, {
      kind: 'playlistRename',
      userId,
      guildId: ctx.guild.id,
      voiceChannelId: vcId,
      playlistId: pl.id,
    });
    return interaction.showModal(
      textModal(`musicmodal:playlistRename:${vcId}:${token}`, 'Rename playlist — Glory Music', 'name', 'New playlist name', {
        placeholder: pl.name,
        maxLength: 80,
      }),
    );
  }
  return ephem(interaction, t(ctx.settings, 'noPlaylists'));
}

// ----- settings panel interactions -----

function requireAdmin(manager, interaction, settings) {
  let allowed = false;
  try {
    allowed = isAdmin(interaction.member, manager.app);
  } catch (_) { /* fall through */ }
  if (!allowed) ephem(interaction, t(settings, 'settingsOnlyAdmin'));
  return allowed;
}

async function onSettingsSelect(manager, interaction, vcId, kind) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  if (!requireAdmin(manager, interaction, ctx.settings)) return null;
  const guildId = ctx.guild.id;
  const value = String(interaction.values?.[0] || '');
  let next = ctx.settings;
  if (kind === 'djrole') {
    next = manager.saveSettings(guildId, { djRoleId: value && value !== 'none' ? value : null });
  } else if (kind === 'textchannel') {
    next = manager.saveSettings(guildId, { textChannelId: value && value !== 'none' ? value : null });
  } else if (kind === 'toggle') {
    const patch = {};
    if (value === 'toggle:voteSkip') patch.voteSkip = !ctx.settings.voteSkip;
    else if (value === 'toggle:autoDisconnect') patch.autoDisconnect = !ctx.settings.autoDisconnect;
    else if (value === 'toggle:mode247') patch.mode247 = !ctx.settings.mode247;
    else if (value === 'toggle:language') patch.language = ctx.settings.language === 'ar' ? 'en' : 'ar';
    else if (value === 'clear:djrole') patch.djRoleId = null;
    else if (value === 'clear:textchannel') patch.textChannelId = null;
    next = manager.saveSettings(guildId, patch);
    const session = manager.getSession(guildId);
    if (session) {
      if (next.mode247) session._idleTimer && clearTimeout(session._idleTimer);
      else if (next.autoDisconnect && session.connected) {
        // Re-check emptiness on the new setting right away.
        session._idleTimer && clearTimeout(session._idleTimer);
        session._idleTimer = null;
      }
    }
  }
  return interaction.update(buildSettingsPayload(manager.app, next, ctx.panelRecord));
}

async function onSettingsButton(manager, interaction, vcId, kind) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  if (!requireAdmin(manager, interaction, ctx.settings)) return null;
  if (kind === 'volume') {
    return interaction.showModal(
      textModal(`musicsetmodal:defaultVolume:${vcId}`, 'Music Settings — Volume', 'volume', 'Default volume 0-100', {
        placeholder: String(ctx.settings.defaultVolume),
        maxLength: 3,
      }),
    );
  }
  return interaction.showModal(
    textModal(`musicsetmodal:idle:${vcId}`, 'Music Settings — Idle time', 'seconds', 'Seconds before leaving an empty room (0-3600)', {
      placeholder: String(ctx.settings.idleSeconds),
      maxLength: 4,
    }),
  );
}

async function onSettingsModal(manager, interaction, vcId, kind) {
  const ctx = panelContext(manager, interaction, vcId);
  if (!ctx) return ephem(interaction, STALE_TEXT);
  if (!requireAdmin(manager, interaction, ctx.settings)) return null;
  const guildId = ctx.guild.id;
  if (kind === 'defaultVolume') {
    const pct = Number(interaction.fields.getTextInputValue('volume'));
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) return ephem(interaction, 'Give a whole number between 0 and 100.');
    manager.saveSettings(guildId, { defaultVolume: pct });
    return ephem(interaction, t(ctx.settings, 'volumeSet', { volume: pct }));
  }
  const secs = Number(interaction.fields.getTextInputValue('seconds'));
  if (!Number.isInteger(secs) || secs < 0 || secs > 3600) return ephem(interaction, 'Give a whole number between 0 and 3600.');
  manager.saveSettings(guildId, { idleSeconds: secs });
  return ephem(interaction, `Idle time set to **${secs}s**.`);
}

// ----- dispatch -----

const BUTTON_ACTIONS = new Set([
  'play', 'pause', 'resume', 'skip', 'stop', 'loop', 'queue', 'volume', 'filters', 'lyrics', 'shuffle', 'playlist', 'fav', 'settings',
]);

async function handle(manager, interaction) {
  const id = String(interaction.customId || '');
  const isMusic =
    id.startsWith('music:') || id.startsWith('musicmodal:') || id.startsWith('musicselect:') ||
    id.startsWith('musicset:') || id.startsWith('musicsetmodal:');
  if (!isMusic) return false;
  try {
    const parts = id.split(':');

    if (id.startsWith('musicmodal:')) {
      const action = parts[1];
      if (action === 'search') return await onSearchModal(manager, interaction, parts[2]);
      if (action === 'volume') return await onVolumeModal(manager, interaction, parts[2]);
      if (action === 'playlistName') return await onPlaylistNameModal(manager, interaction, parts[2], parts[3]);
      if (action === 'playlistRename') return await onPlaylistRenameModal(manager, interaction, parts[2], parts[3]);
      return false;
    }
    if (id.startsWith('musicsetmodal:')) {
      return await onSettingsModal(manager, interaction, parts[2], parts[1]);
    }
    if (id.startsWith('musicselect:')) {
      const kind = parts[1];
      if (kind === 'search') return await onSearchSelect(manager, interaction, parts.slice(2).join(':'));
      if (kind === 'filter') return await onFilterSelect(manager, interaction, parts[2]);
      if (kind === 'favPlay') return await onFavPlaySelect(manager, interaction, parts[2]);
      if (kind === 'playlistAction') return await onPlaylistActionSelect(manager, interaction, parts[2], 'playlistAction');
      if (kind === 'playlistNew') return await onPlaylistActionSelect(manager, interaction, parts[2], 'playlistNew');
      if (kind === 'playlistManage') return await onPlaylistManageSelect(manager, interaction, parts[2]);
      return false;
    }
    if (id.startsWith('musicset:')) {
      const kind = parts[1];
      if (kind === 'volume' || kind === 'idle') return await onSettingsButton(manager, interaction, parts[2], kind);
      return await onSettingsSelect(manager, interaction, parts[2], kind);
    }
    // music:<action>:<vcId>[:extra]
    const action = parts[1];
    if (!BUTTON_ACTIONS.has(action)) return false;
    const ctx = panelContext(manager, interaction, parts[2]);
    if (!ctx) return ephem(interaction, STALE_TEXT);
    switch (action) {
      case 'play': return await onPlay(manager, interaction, ctx);
      case 'pause':
      case 'resume': return await onPauseToggle(manager, interaction, ctx);
      case 'skip': return await onSkip(manager, interaction, ctx);
      case 'stop': return await onStop(manager, interaction, ctx);
      case 'loop': return await onLoop(manager, interaction, ctx);
      case 'queue': return await onQueue(manager, interaction, ctx, parts[3]);
      case 'volume': return await onVolume(manager, interaction, ctx);
      case 'filters': return await onFilters(manager, interaction, ctx);
      case 'lyrics': return await onLyrics(manager, interaction, ctx);
      case 'shuffle': return await onShuffle(manager, interaction, ctx);
      case 'playlist': return await onPlaylist(manager, interaction, ctx);
      case 'fav': return await onFav(manager, interaction, ctx);
      case 'settings': return await onSettings(manager, interaction, ctx);
      default: return false;
    }
  } catch (err) {
    if (err && (err.code === 10062 || err.code === 40060 || err.code === 10008)) return false;
    warn('music', `interaction ${id} failed`, err);
    try {
      await ephem(interaction, 'Something went wrong while handling that. Please try again.');
    } catch (_) { /* already acknowledged */ }
    return false;
  }
}

module.exports = { handle };
