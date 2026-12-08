'use strict';

const { config } = require('../utils/config');
const { db } = require('../database/store');
const { logEvent, nowField } = require('../logs');
const { COLORS } = require('../utils/embeds');
const { welcomeEnabled } = require('../utils/settings');
const { sendFirstWelcome } = require('../welcome/firstWelcome');
const { sendGifWelcome, generateWelcomeGif } = require('../welcome/gifWelcome');

module.exports = {
  name: 'guildMemberAdd',
  execute: async (client, member) => {
    await logEvent(client, 'Member Joined', [
      { name: 'Member', value: `${member.user} (\`${member.id}\`)` },
      { name: 'Member ID', value: member.id },
      { name: 'Joined At', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
      { name: 'Account Created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:f>` },
      { name: 'Member Count', value: String(member.guild.memberCount), inline: true },
      nowField(),
    ], COLORS.success, { thumbnail: member.user.displayAvatarURL?.({ size: 128, forceStatic: false }) });

    const autoroleId = db.getPath('settings.autoroleId');
    if (autoroleId && member.guild.roles.cache.has(autoroleId)) {
      try {
        await member.roles.add(autoroleId, 'Auto role');
      } catch (err) {
        client.logger?.warn(`Autorole failed: ${err.message}`);
      }
    }

    if (welcomeEnabled() === false) return;

    let gifBuffer = null;
    try {
      gifBuffer = await generateWelcomeGif(member);
    } catch (err) {
      logger.error(`Welcome GIF render failed: ${err.stack || err.message}`);
    }

    await sendFirstWelcome(member, gifBuffer);
    await sendGifWelcome(member, gifBuffer);
  },
};
