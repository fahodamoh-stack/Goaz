'use strict';

const logger = require('../utils/logger');

module.exports = [
  {
    name: 'shardDisconnected',
    execute: (client, closeEvent, shardId) => {
      logger.warn(`Shard ${shardId} disconnected (code ${closeEvent?.code || 'unknown'}). Gateway will reconnect.`);
      client.reconnectTimer = setTimeout(async () => {
        if (client.isReady()) return;
        logger.warn('Gateway did not recover automatically — restarting connection.');
        client.destroy();
        try {
          await client.login(process.env.DISCORD_TOKEN);
        } catch (err) {
          logger.error(`Manual reconnect failed: ${err.message}`);
        }
      }, 45_000);
      if (client.reconnectTimer.unref) client.reconnectTimer.unref();
    },
  },
  {
    name: 'shardReconnecting',
    execute: (client, shardId) => logger.info(`Shard ${shardId} reconnecting...`),
  },
  {
    name: 'shardReady',
    execute: (client, shardId) => {
      if (client.reconnectTimer) {
        clearTimeout(client.reconnectTimer);
        client.reconnectTimer = null;
      }
      logger.ok(`Shard ${shardId} ready.`);
    },
  },
  {
    name: 'shardError',
    execute: (client, error, shardId) => logger.error(`Shard ${shardId} error:`, error.message),
  },
  {
    name: 'error',
    execute: (client, error) => logger.error('Client error:', error.message),
  },
  {
    name: 'warn',
    execute: (client, message) => logger.warn(`Client warning: ${message}`),
  },
];
