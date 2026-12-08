'use strict';

const { config } = require('./config');
const { db } = require('../database/store');

function prefix() {
  return db.getPath('settings.prefix') || config.prefix || '.';
}

function logChannel(client, key) {
  const id = db.getPath(`settings.logChannels.${key}`) || config.channels[key];
  if (!id) return null;
  return client.channels.cache.get(id) || null;
}

async function fetchChannel(client, id) {
  if (!id) return null;
  if (client.channels.cache.has(id)) return client.channels.cache.get(id);
  try {
    return await client.channels.fetch(id);
  } catch {
    return null;
  }
}

function welcomeChannel(client, kind) {
  const fallback = kind === 'gif' ? config.channels.gifWelcome : config.channels.firstWelcome;
  const id = db.getPath(`settings.welcomeChannels.${kind}`) || fallback;
  if (!id) return null;
  return client.channels.cache.get(id) || null;
}

function welcomeEnabled() {
  const saved = db.getPath('settings.welcomeEnabled');
  return saved === null ? true : Boolean(saved);
}

module.exports = {
  prefix, logChannel, fetchChannel, welcomeChannel, welcomeEnabled,
};
