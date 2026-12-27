'use strict';

const { Events, MessageFlags } = require('discord.js');
const { respondError } = require('../utils/respond');
const { errorEmbed } = require('../utils/embeds');
const { describeError, UserError } = require('../utils/errors');
const { humanizeMs } = require('../utils/format');

module.exports = {
  name: Events.InteractionCreate,

  async execute({ interaction, services }) {
    const { logger, registry, components, cooldowns, config } = services;

    if (interaction.isChatInputCommand()) {
      const command = registry.get(interaction.commandName);
      if (!command) {
        await respondError(interaction, new UserError('That command is not available.'), { logger });
        return;
      }

      const cooldownMs = command.cooldownMs === undefined ? config.cooldownMs : command.cooldownMs;
      const remaining = cooldowns.remaining(interaction.user.id, interaction.commandName, cooldownMs);
      if (remaining > 0) {
        await respondError(
          interaction,
          new UserError(`Slow down: try again in ${humanizeMs(remaining)}.`, { code: 'COOLDOWN' }),
          { logger },
        );
        return;
      }
      cooldowns.start(interaction.user.id, interaction.commandName, cooldownMs);

      try {
        await command.execute({ interaction, services });
      } catch (error) {
        await respondError(interaction, error, { logger });
      }
      return;
    }

    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      try {
        const handled = await components.dispatch(interaction, services);
        if (!handled) {
          await interaction.reply({
            embeds: [errorEmbed('This control is no longer available.')],
            flags: MessageFlags.Ephemeral,
          });
        }
      } catch (error) {
        await respondError(interaction, error, { logger });
      }
      return;
    }

    logger.debug('unhandled interaction type', { type: interaction.type });
  },
};

module.exports.describeError = describeError;
