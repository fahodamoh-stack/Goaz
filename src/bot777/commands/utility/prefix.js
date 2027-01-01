'use strict';
const lang = require('../../utils/lang');
module.exports = {
  name: 'prefix',
  aliases: [],
  description: 'Shows the prefix',
  category: 'utility',
  async execute(message) {
    return message.reply({ content: lang.prefixMsg });
  },
};
