'use strict';

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { createCanvas, drawCover, drawCircleImage, loadAvatar, renderGif, hexToRgb, fitText } = require('../utils/draw');
const { renderRankCard } = require('./rankCard');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

class LevelUp {
  constructor(app) {
    this.app = app;
  }

  async getChannel(key) {
    const id = this.app.settings.channel(key);
    if (!id) return null;
    try {
      return this.app.client.channels.cache.get(id) || (await this.app.client.channels.fetch(id));
    } catch (err) {
      warn('levelup', `channel ${id} (${key}) unavailable`, err);
      return null;
    }
  }

  // Animated level-up GIF: circular avatar with white ring (left), name + "Level up" + "Level N";
  // everything bobs together with a sin wave.
  async renderGif(member, level) {
    const cfg = this.app.config.levelUp;
    const bg = await this.app.assets.loadImage(this.app.config.assets.levelUpBackground);
    const avatar = await loadAvatar(this.app, member, 256, member.displayName);
    const name = member.displayName || member.user?.username || 'Member';
    const assets = this.app.assets;
    // Canvas follows the background's real size (the old layout); config size is only a fallback.
    const width = bg ? bg.width : cfg.width;
    const height = bg ? bg.height : cfg.height;
    const size = Math.min(width, height) * 0.34;
    const cx = width * 0.22;
    const baseCy = height * 0.56;
    const shown = name.length > 18 ? `${name.slice(0, 17)}…` : name;
    return renderGif(
      { width, height, frames: cfg.frames, delay: cfg.delayMs, quality: cfg.quality },
      (ctx, i) => {
        ctx.clearRect(0, 0, width, height);
        if (bg) ctx.drawImage(bg, 0, 0, width, height);
        else {
          const g = ctx.createLinearGradient(0, 0, width, height);
          g.addColorStop(0, '#1e1f22');
          g.addColorStop(1, '#5865f2');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, width, height);
        }
        const bounce = Math.round(Math.sin((i / cfg.frames) * Math.PI * 2) * cfg.waveAmplitude);
        const cy = baseCy + bounce;
        const r = size / 2;

        // Avatar on the left, bouncing.
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(avatar, cx - r, cy - r, size, size);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.restore();

        // Text on the far left, bouncing together with the avatar.
        ctx.save();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.lineWidth = 6;
        ctx.font = assets.font(42, 'Level up');
        ctx.strokeText('Level up', 40, 72 + bounce);
        ctx.fillText('Level up', 40, 72 + bounce);
        ctx.font = assets.font(28, `Level ${level}`);
        ctx.strokeText(`Level ${level}`, 40, 112 + bounce);
        ctx.fillText(`Level ${level}`, 40, 112 + bounce);
        ctx.font = assets.font(24, shown);
        ctx.strokeText(shown, 40, height - 40 + bounce);
        ctx.fillText(shown, 40, height - 40 + bounce);
        ctx.restore();
      },
    );
  }

  async buildRewardLines({ guild, level, result }) {
    const lines = [];
    const s = this.app.settings;
    const r = result.rewards;
    if (r.levelRole) lines.push(`Level Role: <@&${r.levelRole}>`);
    if (r.bonus) lines.push(`Bonus: <@&${s.role('levelPermanent')}>`);
    if (r.max) lines.push(`MAX: <@&${s.role('max')}>`);
    if (result.coins > 0) {
      const emoji = await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild);
      lines.push(`Coins: +${result.coins} ${emoji}`.trim());
    }
    return lines;
  }

  async buildEmbedAnnouncement({ guild, member, level, result }) {
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji = await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild);
    const lines = await this.buildRewardLines({ guild, level, result });
    return new EmbedBuilder()
      .setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0))
      .addFields(
        { name: 'Level up', value: `Your Level Now: <@${member.id}>\nLevel: **${level}**`, inline: false },
        { name: 'Rewards', value: lines.length ? lines.join('\n') : '—', inline: false },
        // Status role mention is display-only; it is never granted.
        { name: 'Status', value: `${statusEmoji} <@&${tier.roleId}>`.trim(), inline: false },
      );
  }

  async announce({ guild, member, level, prev, result }) {
    const gifChannel = await this.getChannel('levelUpGif');
    if (gifChannel) {
      try {
        const gif = await this.renderGif(member, level);
        const embed = new EmbedBuilder()
          .setTitle('Level up')
          .setDescription(`Level ${level}\n<@${member.id}>`)
          .setImage('attachment://levelup.gif')
          .setColor(0x2b2d31);
        await gifChannel.send({
          content: `<@${member.id}>`,
          embeds: [embed],
          files: [new AttachmentBuilder(gif, { name: 'levelup.gif' })],
          allowedMentions: { users: [member.id] },
        });
        if (prev < this.app.config.levelSystem.permanentRoleLevel && level >= this.app.config.levelSystem.permanentRoleLevel) {
          await gifChannel.send({ content: 'Add *photo*', allowedMentions: { parse: [] } });
        }
      } catch (err) {
        warn('levelup', 'could not send level-up gif announcement', err);
      }
    }
    const embedChannel = await this.getChannel('levelUpEmbed');
    // Fallback: if the configured embed room no longer exists, announce in the GIF room instead of losing it.
    const embedTarget = embedChannel || gifChannel;
    if (embedTarget) {
      try {
        const embed = await this.buildEmbedAnnouncement({ guild, member, level, result });
        // One separate embed per person, mentioning only that member, with the sketch-style banner on top.
        const payload = { content: `<@${member.id}>`, embeds: [embed], allowedMentions: { users: [member.id] } };
        try {
          const banner = await renderRankCard(this.app, member);
          embed.setImage('attachment://rank-card.png');
          payload.files = [new AttachmentBuilder(banner.buffer, { name: 'rank-card.png' })];
        } catch (err) {
          warn('levelup', 'level banner render failed, sending fields only', err);
        }
        await embedTarget.send(payload);
      } catch (err) {
        warn('levelup', 'could not send level-up embed announcement', err);
      }
    }
  }
}

module.exports = { LevelUp, createCanvas };
