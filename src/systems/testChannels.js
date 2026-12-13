'use strict';

const { ChannelType } = require('discord.js');
const { resolveVoiceCategory } = require('./voiceCategory');

// Test voice channels (`tst1` … `tst20` by default) the owner uses to try
// the bot's voice presence/sound without touching the real rooms. `.tst`
// (admin only) creates whichever ones are missing — existing channels are
// kept, never duplicated — always inside the VV category
// (1565806593726087300) like every other voice room the bot makes, and
// `.tstdel` removes them all again.

const TEST_PREFIX = 'tst';
const DEFAULT_COUNT = 20;
const MAX_COUNT = 50;

function testName(n) {
  return `${TEST_PREFIX}${n}`;
}

function isTestVoiceChannel(channel, n) {
  if (!channel || channel.name !== testName(n)) return false;
  return (
    channel.type === ChannelType.GuildVoice ||
    channel.isVoiceBased?.() === true ||
    channel.createOpts?.type === ChannelType.GuildVoice
  );
}

function findExisting(guild, n) {
  for (const ch of guild.channels.cache.values()) {
    if (isTestVoiceChannel(ch, n)) return ch;
  }
  return null;
}

// Category new voice rooms are created in: the configured TempVoice panel
// category, then the fixed VV category (1565806593726087300), then the
// creator channel's category — see voiceCategory.js.
async function resolveCategoryId(app, guild) {
  return resolveVoiceCategory(app, guild);
}

// Creates every missing tst1..tst<count> voice channel. Returns the created
// and already-existing channel objects.
async function ensureTestChannels(app, guild, { count = DEFAULT_COUNT } = {}) {
  const total = Math.min(MAX_COUNT, Math.max(1, Math.floor(Number(count)) || DEFAULT_COUNT));
  const parentId = await resolveCategoryId(app, guild);
  const created = [];
  const existed = [];
  for (let n = 1; n <= total; n += 1) {
    const existing = findExisting(guild, n);
    if (existing) {
      existed.push(existing);
      continue;
    }
    const opts = {
      name: testName(n),
      type: ChannelType.GuildVoice,
      reason: 'Glory test voice channels (.tst)',
      ...(parentId ? { parent: parentId } : {}),
    };
    created.push(await guild.channels.create(opts));
  }
  return { created, existed, count: total };
}

// Deletes every `tstN` voice channel (tst1, tst2, …) currently in the guild.
// Only channels that look exactly like a test room are touched — a normal
// room whose name merely starts with "tst" is safe. Returns the names that
// went away and the ones Discord refused to remove.
async function removeTestChannels(guild) {
  const deleted = [];
  const failed = [];
  for (const ch of [...guild.channels.cache.values()]) {
    if (!/^tst\d+$/.test(ch.name)) continue;
    if (
      !(
        ch.type === ChannelType.GuildVoice ||
        ch.isVoiceBased?.() === true ||
        ch.createOpts?.type === ChannelType.GuildVoice
      )
    ) {
      continue;
    }
    try {
      await ch.delete('Test voice channels removed (.tstdel)');
      deleted.push(ch.name);
    } catch (err) {
      failed.push(ch.name);
    }
  }
  return { deleted, failed };
}

module.exports = {
  ensureTestChannels,
  removeTestChannels,
  findExisting,
  isTestVoiceChannel,
  resolveCategoryId,
  testName,
  DEFAULT_COUNT,
  MAX_COUNT,
};
