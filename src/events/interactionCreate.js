'use strict';

const { MessageFlags } = require('discord.js');
const { handleSelect, handleButton, handleModal } = require('../tickets/tickets');
const { handleSlash } = require('../slash/handlers');
const { handleShopInteraction } = require('../systems/shop');
const logger = require('../utils/logger');

module.exports = {
  name: 'interactionCreate',
  execute: async (client, interaction) => {
    try {
      if (await handleShopInteraction(interaction)) return;
      if (interaction.isStringSelectMenu() && await handleSelect(interaction)) return;
      if (interaction.isButton() && await handleButton(interaction)) return;
      if (interaction.isModalSubmit() && await handleModal(interaction)) return;
      if (interaction.isChatInputCommand() && await handleSlash(interaction)) return;
    } catch (err) {
      // Expired/duplicate interactions and interactions whose original message
      // has since been deleted cannot be answered; ignore them quietly.
      const message = String(err.message || '');
      if (/Unknown (interaction|message)/i.test(message) || err.code === 40015 || err.code === 10008) return;
      logger.error(`Interaction failed: ${err.message}`);
      try {
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: `Command failed: ${err.message}` });
        else await interaction.reply({ content: `Command failed: ${err.message}`, flags: MessageFlags.Ephemeral });
      } catch (replyError) {
        logger.debug(`Interaction error reply failed: ${replyError.message}`);
      }
    }
  },
};
