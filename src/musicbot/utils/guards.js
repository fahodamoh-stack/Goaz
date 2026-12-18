'use strict';

const { PermissionsBitField } = require('discord.js');
const { UserError } = require('./errors');

/** The user must be in a voice channel to start playback. */
function requireUserVoice(interaction) {
  const channel = interaction.member && interaction.member.voice ? interaction.member.voice.channel : null;
  if (!channel) throw new UserError('Join a voice channel first.', { code: 'NO_VOICE' });
  return channel;
}

/** The bot must be able to connect and speak in that channel. */
function requireBotVoicePermissions(channel, me) {
  const permissions = channel.permissionsFor(me);
  const needed = [PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak];
  if (!permissions || !permissions.has(needed)) {
    throw new UserError('I need **Connect** and **Speak** permissions in that voice channel.', {
      code: 'MISSING_VOICE_PERMS',
    });
  }
  const everyone = channel.permissionsFor(channel.guild.roles.everyone);
  if (everyone && !everyone.has(PermissionsBitField.Flags.Connect)) {
    throw new UserError('I cannot connect: the channel is locked for everyone.', { code: 'CHANNEL_LOCKED' });
  }
  return true;
}

/** Control commands require the bot to be connected and the user to share its channel. */
function requireSameVoiceChannel(interaction, player) {
  const userChannel = interaction.member && interaction.member.voice ? interaction.member.voice.channel : null;
  if (!userChannel) throw new UserError('Join my voice channel to control playback.', { code: 'NO_VOICE' });
  const botChannelId = player && player.connection ? player.connection.joinConfig.channelId : null;
  if (!botChannelId) throw new UserError('I am not in a voice channel.', { code: 'NOT_CONNECTED' });
  if (botChannelId !== userChannel.id) {
    throw new UserError('You must be in the same voice channel as me.', { code: 'WRONG_CHANNEL' });
  }
  return userChannel;
}

function requirePlayer(players, guildId) {
  const player = players.get(guildId);
  if (!player) throw new UserError('Nothing is playing in this server.', { code: 'NO_PLAYER' });
  return player;
}

module.exports = {
  requireUserVoice,
  requireBotVoicePermissions,
  requireSameVoiceChannel,
  requirePlayer,
};
