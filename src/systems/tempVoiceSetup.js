'use strict';

// One-click TempVoice setup.
//
// The spec asks for a single action that builds the whole system: the
// category, one creation voice room per room type, the lobby panel room and
// the admin log room — plus a warning with a restore button when one of those
// setup channels is deleted later.
//
// Everything created here is recorded in settings.tempVoiceSetup:
//   { categoryId, creators: {typeKey: channelId}, panelChannelId,
//     logChannelId, warningMessageId, createdAt }
// and the live channel ids are written back into config.channels at runtime
// (and kept in settings.tempVoiceChannels) so a restart re-applies them.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  OverwriteType,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveEmoji, isRawId } = require('../utils/emoji');
const { types, defaultType } = require('./tempVoiceTypes');

const SETTINGS = 'settings.tempVoiceSetup';
const CHANNELS_SETTINGS = 'settings.tempVoiceChannels';
const CATEGORY_NAME = 'Temp Voice';
const PANEL_NAME = 'temp-voice-panel';
const LOG_NAME = 'temp-voice-logs';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function setupSettings(app) {
  const raw = app.store.getPath(SETTINGS);
  return isObject(raw) ? raw : {};
}

function saveSetup(app, patch) {
  const next = { ...setupSettings(app), ...patch };
  app.store.setPath(SETTINGS, next);
  return next;
}

// Channel ids the running bot should use, re-applied after a restart.
function applyStored(app) {
  const stored = app.store.getPath(CHANNELS_SETTINGS);
  if (!isObject(stored)) return {};
  app.config.channels = app.config.channels || {};
  for (const [key, id] of Object.entries(stored)) {
    if (id) app.config.channels[key] = String(id);
  }
  return stored;
}

function rememberChannels(app, { panelChannelId, logChannelId, creators }) {
  const first = defaultType(app);
  const patch = {
    tempVoicePanel: panelChannelId || null,
    tempVoiceLogs: logChannelId || null,
    tempVoiceCreator: (first && creators?.[first.key]) || null,
  };
  app.store.setPath(CHANNELS_SETTINGS, patch);
  app.config.channels = app.config.channels || {};
  for (const [key, id] of Object.entries(patch)) {
    if (id) app.config.channels[key] = String(id);
  }
  return patch;
}

function findChild(guild, { name, parentId = null, type = null }) {
  for (const channel of guild.channels.cache.values()) {
    if (channel.name !== name) continue;
    if (parentId && channel.parentId !== parentId) continue;
    if (type !== null && channel.type !== type) continue;
    return channel;
  }
  return null;
}

async function ensureChannel(guild, spec, result) {
  const existing = spec.find ? findChild(guild, spec.find) : null;
  if (existing) {
    result.reused.push(spec.label);
    return existing;
  }
  const channel = await guild.channels.create({
    name: spec.name,
    type: spec.type,
    ...(spec.parent ? { parent: spec.parent } : {}),
    ...(spec.permissionOverwrites ? { permissionOverwrites: spec.permissionOverwrites } : {}),
    reason: 'TempVoice one-click setup',
  });
  result.created.push(spec.label);
  return channel;
}

/**
 * Builds (or repairs) the whole TempVoice system in one pass. Existing pieces
 * are reused by name, so running it twice never duplicates a channel.
 * @returns {Promise<{created: string[], reused: string[], category: object|null,
 *   creators: Record<string, string>, panel: object|null, log: object|null}>}
 */
async function runSetup(app, guild, { actorId = null } = {}) {
  if (!guild) throw new Error('setup needs a guild');
  const result = { created: [], reused: [], category: null, creators: {}, panel: null, log: null };
  const saved = setupSettings(app);
  const botId = app.client.user?.id;

  // 1. the category every temp room and creation room lives in
  let category = saved.categoryId ? guild.channels.cache.get(String(saved.categoryId)) : null;
  if (!category) {
    category = await ensureChannel(
      guild,
      { name: CATEGORY_NAME, type: ChannelType.GuildCategory, label: 'Category', find: { name: CATEGORY_NAME } },
      result,
    );
  } else {
    result.reused.push('Category');
  }
  result.category = category;

  // 2. one creation voice room per type
  const list = types(app);
  for (const type of list) {
    const name = `Create ${type.label}`;
    const channel = await ensureChannel(
      guild,
      {
        name,
        type: ChannelType.GuildVoice,
        parent: category?.id,
        label: `Create ${type.label}`,
        find: { name, parentId: category?.id },
        // Every overwrite states its type: without it discord.js resolves the
        // target out of cache and throws when it is not there.
        permissionOverwrites: [
          { id: guild.id, type: OverwriteType.Role, allow: ['ViewChannel', 'Connect'] },
          ...(botId
            ? [
                {
                  id: botId,
                  type: OverwriteType.Member,
                  allow: ['ViewChannel', 'Connect', 'ManageChannels', 'MoveMembers', 'Speak'],
                },
              ]
            : []),
        ],
      },
      result,
    );
    result.creators[type.key] = channel.id;
  }

  // 3. the lobby panel room (read-only for members, writable by staff)
  const panel = await ensureChannel(
    guild,
    {
      name: PANEL_NAME,
      type: ChannelType.GuildText,
      parent: category?.id,
      label: 'Panel room',
      find: { name: PANEL_NAME, parentId: category?.id },
      permissionOverwrites: [
        { id: guild.id, type: OverwriteType.Role, allow: ['ViewChannel'], deny: ['SendMessages'] },
        ...(botId
          ? [{ id: botId, type: OverwriteType.Member, allow: ['ViewChannel', 'SendMessages', 'EmbedLinks'] }]
          : []),
      ],
    },
    result,
  );
  result.panel = panel;

  // 4. the admin log room
  const log = await ensureChannel(
    guild,
    {
      name: LOG_NAME,
      type: ChannelType.GuildText,
      parent: category?.id,
      label: 'Log room',
      find: { name: LOG_NAME, parentId: category?.id },
      permissionOverwrites: [
        { id: guild.id, type: OverwriteType.Role, deny: ['ViewChannel', 'SendMessages'] },
        ...(botId
          ? [{ id: botId, type: OverwriteType.Member, allow: ['ViewChannel', 'SendMessages', 'EmbedLinks'] }]
          : []),
      ],
    },
    result,
  );
  result.log = log;

  saveSetup(app, {
    categoryId: category?.id || null,
    creators: result.creators,
    panelChannelId: panel?.id || null,
    logChannelId: log?.id || null,
    createdAt: saved.createdAt || Date.now(),
    updatedAt: Date.now(),
    createdBy: actorId || saved.createdBy || null,
  });
  rememberChannels(app, {
    panelChannelId: panel?.id || null,
    logChannelId: log?.id || null,
    creators: result.creators,
  });
  return result;
}

// Every setup channel that no longer exists, as a short list.
async function checkHealth(app, guild) {
  const saved = setupSettings(app);
  const missing = [];
  if (!saved.categoryId) return missing;
  if (!guild.channels.cache.get(String(saved.categoryId))) missing.push({ kind: 'category', label: 'Category' });
  for (const type of types(app)) {
    const id = saved.creators?.[type.key];
    if (!id) continue;
    if (!guild.channels.cache.get(String(id))) {
      missing.push({ kind: 'creator', key: type.key, label: `Create ${type.label}` });
    }
  }
  if (saved.panelChannelId && !guild.channels.cache.get(String(saved.panelChannelId))) {
    missing.push({ kind: 'panel', label: 'Panel room' });
  }
  if (saved.logChannelId && !guild.channels.cache.get(String(saved.logChannelId))) {
    missing.push({ kind: 'log', label: 'Log room' });
  }
  return missing;
}

// Where the warning goes: the panel room when it still exists, then the log
// room, then the guild's system channel.
async function warningTarget(app, guild) {
  const saved = setupSettings(app);
  const ids = [saved.panelChannelId, saved.logChannelId, guild.systemChannelId].filter(Boolean);
  for (const id of ids) {
    const channel = guild.channels.cache.get(String(id));
    if (channel && typeof channel.send === 'function') return channel;
  }
  return null;
}

/**
 * Posts (or refreshes) the "setup channel deleted" warning with its restore
 * button. Returns true when the user was warned.
 */
async function warnMissing(app, guild, missing) {
  if (!missing || missing.length === 0) return false;
  const channel = await warningTarget(app, guild);
  if (!channel) {
    warn('tempVoiceSetup', `setup channels missing (${missing.map((m) => m.label).join(', ')}) and no room to warn in`);
    return false;
  }
  const saved = setupSettings(app);
  const container = new ContainerBuilder().setAccentColor(0x2b2d31);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### Warning\n**TempVoice setup rooms are missing:**\n${missing
        .map((m) => `• ${m.label}`)
        .join('\n')}\nPress **Restore** to rebuild them with the same settings.`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
  const button = new ButtonBuilder().setCustomId('tvsetup:restore').setLabel('Restore').setStyle(ButtonStyle.Primary);
  const emojiId = app.config.emojis?.tvEdit;
  // Resolved by name, like every other application emoji in the build: an id
  // alone renders as an empty box, and an id that does not resolve is dropped.
  if (emojiId) {
    const token = await resolveEmoji(app.client, emojiId, guild).catch(() => null);
    if (token && !isRawId(token)) button.setEmoji(token);
  }
  container.addActionRowComponents(new ActionRowBuilder().addComponents(button));
  const payload = { flags: MessageFlags.IsComponentsV2, components: [container] };

  // One warning card, edited in place: never a stack of them.
  if (saved.warningMessageId && typeof channel.messages?.fetch === 'function') {
    const existing = await channel.messages.fetch(String(saved.warningMessageId)).catch(() => null);
    if (existing && typeof existing.edit === 'function') {
      delete payload.flags; // an update must not re-set flags on a V2 message
      await existing.edit(payload).catch((err) => warn('tempVoiceSetup', 'warning refresh failed', err));
      return true;
    }
  }
  const msg = await channel.send(payload).catch((err) => {
    warn('tempVoiceSetup', 'could not post the setup warning', err);
    return null;
  });
  if (msg?.id) saveSetup(app, { warningMessageId: msg.id });
  return Boolean(msg);
}

// The restore button: rebuilds whatever is missing and clears the warning.
async function handleSetupInteraction(app, interaction) {
  const id = String(interaction.customId || '');
  if (!id.startsWith('tvsetup:')) return false;
  const action = id.split(':')[1];
  if (action !== 'restore') return false;
  const guild = interaction.guild;
  const member = interaction.member;
  if (!guild) return true;
  if (!app.tempVoice || !app.tempVoice.isStaff(member)) {
    await interaction
      .reply({
        content: 'Only staff can restore the TempVoice setup.',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return true;
  }
  await interaction
    .reply({ content: 'Restoring the TempVoice setup…', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } })
    .catch(() => {});
  try {
    const result = await runSetup(app, guild, { actorId: interaction.user?.id });
    await app.tempVoice.ensurePanelChannel().catch(() => {});
    await interaction
      .editReply({
        content: `Setup restored: ${result.created.length} created, ${result.reused.length} kept.`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  } catch (err) {
    warn('tempVoiceSetup', 'restore failed', err);
    await interaction
      .editReply({ content: 'Restore failed — check my Manage Channels permission.', allowedMentions: { parse: [] } })
      .catch(() => {});
  }
  return true;
}

module.exports = {
  SETTINGS,
  CHANNELS_SETTINGS,
  CATEGORY_NAME,
  PANEL_NAME,
  LOG_NAME,
  setupSettings,
  applyStored,
  rememberChannels,
  runSetup,
  checkHealth,
  warnMissing,
  handleSetupInteraction,
};
