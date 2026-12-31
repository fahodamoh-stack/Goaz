'use strict';

const { describeError, UserError } = require('./utils/errors');
const { errorEmbed } = require('./utils/embeds');
const { respondError } = require('./utils/respond');
const { humanizeMs } = require('./utils/format');
const { warn } = require('../utils/errors');

const MUSIC_COMMANDS = new Set([
  'play',
  'pause',
  'resume',
  'skip',
  'previous',
  'stop',
  'leave',
  'queue',
  'remove',
  'clear',
  'shuffle',
  'jump',
  'move',
  'loop',
  'nowplaying',
  'volume',
  'panel',
  'help',
  'artist',
  'repeat',
  'playlist',
]);

function isMusicInteraction(interaction) {
  if (interaction.isChatInputCommand?.()) return MUSIC_COMMANDS.has(interaction.commandName);
  if (interaction.isButton?.() || interaction.isStringSelectMenu?.()) {
    const id = String(interaction.customId || '');
    return (
      id.startsWith('music:') ||
      id.startsWith('queue:') ||
      id.startsWith('search:') ||
      id.startsWith('remove:') ||
      id.startsWith('panel:')
    );
  }
  return false;
}

async function handleMusicInteraction(app, interaction) {
  const music = app.music;
  if (!music) return false;
  const { services, registry, components, logger, config } = music;

  if (interaction.isChatInputCommand?.()) {
    const command = registry.get(interaction.commandName);
    if (!command) return false;
    const cooldownMs = command.cooldownMs === undefined ? config.cooldownMs : command.cooldownMs;
    const remaining = services.cooldowns.remaining(interaction.user.id, interaction.commandName, cooldownMs);
    if (remaining > 0) {
      await respondError(
        interaction,
        new UserError(`Slow down: try again in ${humanizeMs(remaining)}.`, { code: 'COOLDOWN' }),
        { logger },
      );
      return true;
    }
    services.cooldowns.start(interaction.user.id, interaction.commandName, cooldownMs);
    try {
      await command.execute({ interaction, services });
    } catch (error) {
      await respondError(interaction, error, { logger });
    }
    return true;
  }

  if (interaction.isButton?.() || interaction.isStringSelectMenu?.()) {
    try {
      const handled = await components.dispatch(interaction, services);
      if (!handled) {
        await interaction
          .reply({ embeds: [errorEmbed('This control is no longer available.')], flags: 64 })
          .catch(() => null);
      }
    } catch (error) {
      await respondError(interaction, error, { logger });
    }
    return true;
  }
  return false;
}

async function onMusicReady(app) {
  const music = app.music;
  if (!music) return;
  const { services, logger } = music;
  // clean stale panels (same as musicbot ready)
  try {
    for (const guild of app.client.guilds.cache.values()) {
      const settings = services.settings.get(guild.id);
      if (settings.panelMessageId) services.settings.setPanel(guild.id, settings.panelChannelId, null);
    }
  } catch (error) {
    logger.debug('panel cleanup on boot failed', { error: describeError(error) });
  }
  // Bring up every configured music account. One failed login leaves the
  // others working; the pool records why each account is not usable.
  try {
    services.bots.setPrimaryClient(app.client);
    const started = await services.bots.start();
    const ready = started.filter((bot) => bot.status === 'ready').length;
    const failed = started.filter((bot) => bot.status === 'failed').length;
    if (failed) {
      logger.warn('some music bots did not log in', { ready, failed });
    } else {
      logger.info('music bots ready', { ready });
    }
  } catch (error) {
    logger.error('music bot pool failed to start', { error: describeError(error) });
  }
  // Uploaded files that survived a restart are cleaned up by age.
  try {
    const swept = services.uploads.sweep();
    if (swept) logger.info('stale uploads removed on boot', { removed: swept });
  } catch (error) {
    logger.debug('upload sweep failed', { error: describeError(error) });
  }
  // Ensure yt-dlp exists on hosts that don't have it preinstalled.
  try {
    const { ensureYtDlp } = require('./ensureYtDlp');
    await ensureYtDlp(services.config, logger);
  } catch (err) {
    logger.warn('yt-dlp bootstrap failed', { error: describeError(err) });
  }
  try {
    const health = await services.engine.registry.get('youtube').healthCheck();
    if (!health.ok) logger.error('audio source unavailable', { detail: health.detail });
    else logger.info('audio source ready', { detail: health.detail });
  } catch (err) {
    warn('music', `health check failed: ${describeError(err)}`);
  }
  // Auto-join fixed music voice channel (if configured)
  const fixedId = String(services.config.fixedVoiceChannelId || '');
  if (fixedId) {
    try {
      const ch = await app.client.channels.fetch(fixedId).catch(() => null);
      if (ch && ch.isVoiceBased && ch.isVoiceBased()) {
        const guildId = ch.guildId;
        const player = services.players.getOrCreate(guildId, {
          textChannelId: services.settings.get(guildId).panelChannelId || null,
        });
        await player.connect(ch);
        logger.info('music fixed voice connected', { guildId, channelId: fixedId });
      } else {
        logger.warn('music fixed voice channel not found or not voice', { channelId: fixedId });
      }
    } catch (err) {
      logger.warn('music fixed voice auto-join failed', { channelId: fixedId, error: describeError(err) });
    }
  }

  logger.info('music system ready', { commands: services.registry.size });
}

async function onMusicVoiceState(app, oldState, newState) {
  const music = app.music;
  if (!music) return;
  // delegate to the musicbot voiceStateUpdate handler logic
  try {
    const handler = require('./events/voiceStateUpdate');
    await handler.execute({ oldState, newState, services: music.services });
  } catch (err) {
    music.logger.error('music voiceStateUpdate failed', { error: describeError(err) });
  }
}

async function shutdownMusic(app) {
  const music = app.music;
  if (!music) return;
  try {
    await music.services.players.destroyAll();
  } catch {
    /* best-effort shutdown */
  }
  try {
    await music.services.bots.destroy();
  } catch {
    /* best-effort shutdown */
  }
}

module.exports = {
  isMusicInteraction,
  handleMusicInteraction,
  onMusicReady,
  onMusicVoiceState,
  shutdownMusic,
  MUSIC_COMMANDS,
};
