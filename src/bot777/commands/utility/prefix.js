'use strict';
const lang = require('../../utils/lang');
module.exports = {
  name: 'prefix',
  aliases: [],
  description: 'يعرض البريفكس',
  category: 'utility',
  async execute(message) {
    return message.reply({ content: lang.prefixMsg });
  },
};
