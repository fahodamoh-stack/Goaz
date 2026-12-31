'use strict';

const { Events, MessageFlags } = require('discord.js');
const { handleSlash, handleShopComponent, handleAdminConfirm } = require('../slash');
const roleMenu = require('../moderation/roleMenu');
const { handleHelpInteraction } = require('../commands/general');
const { handleWarnPanelInteraction } = require('../commands/moderationCommands');
const { isIgnorableDiscordError, warn } = require('../utils/errors');
const { isMusicInteraction, handleMusicInteraction } = require('../musicbot/bridge');
const { ComponentRateLimiter } = require('../utils/componentRateLimiter');
const { handleSetupInteraction } = require('../systems/tempVoiceSetup');

function limiterFor(app) {
  if (!app.componentLimiter) {
    app.componentLimiter = new ComponentRateLimiter(ComponentRateLimiter.optionsFromEnv());
  }
  return app.componentLimiter;
}

// Ephemeral "slow down" reply for rate-limited component interactions.
// Failures (expired/already-acknowledged interactions) are ignored.
async function denyInteraction(interaction, verdict) {
  try {
    if (typeof interaction.reply !== 'function') return;
    const seconds = Math.max(1, Math.ceil((Number(verdict && verdict.retryAfterMs) || 1000) / 1000));
    await interaction.reply({
      content: `Too many interactions. Please wait ${seconds}s and try again.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } catch (_) {
    /* interaction expired or was already answered */
  }
}

// Interactions on deleted messages / expired tokens are ignored quietly.
async function execute(app, interaction) {
  try {
    const isChatInput = typeof interaction.isChatInputCommand === 'function' && interaction.isChatInputCommand();

    // Buttons, select menus and modals share one per-user rate limit so spam
    // cannot hammer role grants, DB writes, image downloads or the music queue.
    // Slash commands keep their own handlers/cooldowns and bypass this guard.
    if (!isChatInput) {
      const verdict = limiterFor(app).check(interaction);
      if (!verdict.allowed) {
        if (verdict.duplicate) return true; // Discord retry of an interaction already processed
        await denyInteraction(interaction, verdict);
        return true;
      }
    }

    // Music system (slash commands + music buttons/menus) first when relevant.
    if (isMusicInteraction(interaction)) {
      const handled = await handleMusicInteraction(app, interaction);
      if (handled) return true;
    }

    if (isChatInput) return await handleSlash(app, interaction);
    const id = interaction.customId || '';
    if (id.startsWith('ticket:')) return await app.tickets.handleInteraction(interaction);
    if (id.startsWith('color:')) return await app.reactionRoles.handleToggle(interaction);
    if (id.startsWith('games:')) return await app.gamesPanel.handleToggle(interaction);
    if (id.startsWith('g:')) return await app.games.handleComponent(interaction);
    if (id.startsWith('picture:')) return await app.picturePanel.handleToggle(interaction);
    if (/^role(select|page|close|indicator)/.test(id)) return await roleMenu.handleInteraction(app, interaction);
    if (id.startsWith('confirm:')) return await handleAdminConfirm(app, interaction);
    if (id.startsWith('shop:')) return await handleShopComponent(app, interaction);
    if (id.startsWith('help:')) return await handleHelpInteraction(app, interaction);
    if (id.startsWith('warnpanel:')) return await handleWarnPanelInteraction(app, interaction);
    if (id.startsWith('tvcreate')) return await app.tempVoice.handleCreate(interaction);
    if (id.startsWith('tvtype')) return await app.tempVoice.handleTypeSelect(interaction);
    if (id.startsWith('tvsetup:')) return await handleSetupInteraction(app, interaction);
    if (id.startsWith('tv:') || id.startsWith('tvmodal:') || id.startsWith('tvregion:'))
      return await app.tempVoice.handleInteraction(interaction);
    return null;
  } catch (err) {
    if (!isIgnorableDiscordError(err))
      warn('interaction', `interaction ${interaction.customId || interaction.commandName} failed`, err);
    return null;
  }
}

module.exports = { name: Events.InteractionCreate, execute };
