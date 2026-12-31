'use strict';

const { UserError } = require('../utils/errors');
const { formatDuration, truncate } = require('../utils/format');
const { looksLikeAudio, megabytes } = require('./uploads');

const MAX_FILES_PER_MESSAGE = 3;

/** "mp3 · 3:12 · 2.4 MB" - what the file turned out to be. */
function describeUpload(track) {
  const info = (track && track.upload) || {};
  const bits = [];
  if (info.codec) bits.push(info.codec);
  bits.push(track && track.durationMs > 0 ? formatDuration(track.durationMs) : 'length unknown');
  if (info.bytes) bits.push(megabytes(info.bytes));
  return bits.join(' · ');
}

/**
 * Take an attachment all the way to the queue: validate, download, probe,
 * enqueue. The file is deleted again if it never makes it into the player.
 */
async function queueUpload({ services, guildId, channel, textChannelId, attachment, requester = {} }) {
  const { uploads, players } = services;
  if (!uploads) throw new UserError('File playback is not set up on this bot.', { code: 'UPLOAD_DISABLED' });

  const track = await uploads.accept(attachment, { requester });
  const player = players.getOrCreate(guildId, { textChannelId });
  try {
    const { added } = await player.enqueue([track], { channel, textChannelId });
    if (!added.length) throw new UserError('The queue is full, so the file was not added.', { code: 'QUEUE_FULL' });
  } catch (error) {
    uploads.release(track);
    throw error;
  }
  return track;
}

/**
 * A plain audio file posted in the channel plays it, the same as a search
 * result. Only when the author is actually in a voice channel (or the server
 * has a fixed music room), so a stray voice note in another channel cannot
 * hijack the player.
 */
async function handleMessageUploads({ app, message, resolveChannel }) {
  const music = app && app.music;
  if (!music || !message || !message.guild) return false;
  const attachments = [...(message.attachments?.values?.() || [])];
  if (!attachments.length) return false;

  const audio = attachments.filter((attachment) =>
    looksLikeAudio({
      name: attachment.name || attachment.filename,
      contentType: attachment.contentType || attachment.content_type,
    }),
  );
  if (!audio.length) return false;

  const services = music.services;
  let channel = null;
  try {
    channel = resolveChannel ? await resolveChannel() : null;
  } catch (_) {
    // No channel resolution is the same as no channel.
  }
  if (!channel) {
    // No voice channel to join: stay quiet rather than answering every upload.
    return false;
  }

  const files = audio.slice(0, MAX_FILES_PER_MESSAGE);
  const added = [];
  const failed = [];
  for (const attachment of files) {
    try {
      const track = await queueUpload({
        services,
        guildId: message.guild.id,
        channel,
        textChannelId: message.channelId,
        attachment,
        requester: { id: message.author.id, name: message.author.username },
      });
      added.push(track);
    } catch (error) {
      failed.push({
        name: attachment.name || 'file',
        message: error instanceof UserError ? error.message : 'I could not play that file.',
      });
    }
  }

  if (added.length) {
    const lines = added.map((track) => `**${truncate(track.title, 60)}** — ${describeUpload(track)}`);
    const text = `▶ ${lines.join('\n▶ ')}`;
    if (message.channel && typeof message.channel.send === 'function') {
      await message.channel.send({ content: text, allowedMentions: { parse: [] } }).catch(() => null);
    }
  }
  for (const problem of failed) {
    if (message.channel && typeof message.channel.send === 'function') {
      await message.channel
        .send({
          content: `**${truncate(problem.name, 40)}**: ${problem.message}`,
          allowedMentions: { parse: [] },
        })
        .catch(() => null);
    }
  }
  return added.length > 0 || failed.length > 0;
}

module.exports = { queueUpload, handleMessageUploads, describeUpload, MAX_FILES_PER_MESSAGE };
