'use strict';

const { Events } = require('discord.js');
const { handleSlash, handleShopComponent, handleAdminConfirm } = require('../slash');
const roleMenu = require('../moderation/roleMenu');
const { handleHelpInteraction } = require('../commands/general');
const { handleWarnPanelInteraction } = require('../commands/moderationCommands');
const { isIgnorableDiscordError, warn } = require('../utils/errors');
const { isMusicInteraction, handleMusicInteraction } = require('../musicbot/bridge');

// Interactions on deleted messages / expired tokens are ignored quietly.
async function execute(app, interaction) {
  try {
    // Music system (slash commands + music buttons/menus) first when relevant.
    if (isMusicInteraction(interaction)) {
      const handled = await handleMusicInteraction(app, interaction);
      if (handled) return true;
    }

    if (interaction.isChatInputCommand?.()) return await handleSlash(app, interaction);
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
    if (id.startsWith('tv:') || id.startsWith('tvmodal:') || id.startsWith('tvregion:')) return await app.tempVoice.handleInteraction(interaction);
    return null;
  } catch (err) {
    if (!isIgnorableDiscordError(err)) warn('interaction', `interaction ${interaction.customId || interaction.commandName} failed`, err);
    return null;
  }
}

module.exports = { name: Events.InteractionCreate, execute };
