'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { describeError } = require('../utils/errors');

/** Routes buttons and select menus by the prefix before the first colon. */
class ComponentRouter {
  constructor({ logger }) {
    this.logger = logger;
    this.buttons = new Map();
    this.menus = new Map();
  }

  loadDir(dir, target) {
    if (!fs.existsSync(dir)) return 0;
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.js')).sort();
    let loaded = 0;
    for (const file of files) {
      const fullPath = path.resolve(dir, file);
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const module = require(fullPath);
      const handler = module.default || module;
      if (!handler || typeof handler.handle !== 'function' || typeof handler.prefix !== 'string') {
        this.logger.warn('skipping invalid component module', { file });
        continue;
      }
      target.set(handler.prefix, handler);
      loaded += 1;
    }
    return loaded;
  }

  load({ buttonsDir, menusDir }) {
    const buttons = this.loadDir(buttonsDir, this.buttons);
    const menus = this.loadDir(menusDir, this.menus);
    this.logger.info('components loaded', { buttons, menus });
    return this;
  }

  prefixOf(customId) {
    return String(customId || '').split(':')[0];
  }

  resolveButton(customId) {
    return this.buttons.get(this.prefixOf(customId)) || null;
  }

  resolveMenu(customId) {
    return this.menus.get(this.prefixOf(customId)) || null;
  }

  async dispatch(interaction, services) {
    const isButton = interaction.isButton();
    const handler = isButton ? this.resolveButton(interaction.customId) : this.resolveMenu(interaction.customId);
    if (!handler) {
      this.logger.warn('no handler for component', { customId: interaction.customId });
      return false;
    }
    try {
      await handler.handle({ interaction, services });
      return true;
    } catch (error) {
      this.logger.error('component handler failed', {
        customId: interaction.customId,
        error: describeError(error),
      });
      throw error;
    }
  }
}

module.exports = { ComponentRouter };
