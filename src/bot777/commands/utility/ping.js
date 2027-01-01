'use strict';
const { e } = require('../../utils/emojis');
module.exports = {
  name: 'ping',
  aliases: [],
  description: 'Shows the bot latency',
  category: 'utility',
  async execute(message, args, client) {
    const sent = await message.reply({ content: '🏓...' });
    const ms = sent.createdTimestamp - message.createdTimestamp;
    return sent.edit({ content: `${e('info')} Pong! \`${ms}ms\` | WS: \`${client.ws.ping}ms\`` }).catch(() => {});
  },
};
