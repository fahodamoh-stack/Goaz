'use strict';

const { Events } = require('discord.js');
const { describeError } = require('../utils/errors');

module.exports = {
  name: Events.Error,
  execute({ error, services }) {
    services.logger.error('discord client error', { error: describeError(error) });
  },
};
