'use strict';

const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { createCanvas, drawCover, drawCircleImage, loadAvatar, renderGif, hexToRgb, fitText } = require('../utils/draw');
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

  // Animated level-up GIF, composite layout: the bouncing artwork on top
  // (avatar + Level up), then an info panel drawn below it (Level up /
  // Your Level Now / Level / Rewards / Status) so the GIF sits above the text.
  async renderGif(member, level, result = null) {
    const cfg = this.app.config.levelUp;
    const bg = await this.app.assets.loadImage(this.app.config.assets.levelUpBackground);
    const avatar = await loadAvatar(this.app, member, 256, member.displayName);
    const name = member.displayName || member.user?.username || 'Member';
    const assets = this.app.assets;
    const guild = member.guild;
    const tier = this.app.levels.math.statusTier(level);

    const roleLine = (roleId) => {
      const role = roleId ? guild?.roles?.cache?.get(roleId) : null;
      return {
        text: `@${role?.name || roleId}`,
        color: role?.color ? `#${role.color.toString(16).padStart(6, '0')}` : tier.color,
      };
    };
    const lines = [];
    const r = result?.rewards || {};
    if (r.levelRole) lines.push({ text: `Level Role: ${roleLine(r.levelRole).text}`, color: roleLine(r.levelRole).color });
    if (r.bonus) {
      const x = roleLine(this.app.settings.role('levelPermanent'));
      lines.push({ text: `Bonus: ${x.text}`, color: x.color });
    }
    if (r.max) {
      const x = roleLine(this.app.settings.role('max'));
      lines.push({ text: `MAX: ${x.text}`, color: x.color });
    }
    const coins = result ? Number(result.coins || 0) : this.app.levels.math.rewardCoins(level);
    if (coins > 0) lines.push({ text: `Coins: +${coins}`, color: '#ffffff', coin: true });

    // Canvas follows the background's real size for the art; the info panel goes below it.
    const width = bg ? bg.width : cfg.width;
    const artH = bg ? bg.height : cfg.height;
    const panelH = 290 + Math.max(1, lines.length) * 38;
    const height = artH + panelH;
    const size = Math.min(width, artH) * 0.34;
    const cx = width * 0.22;
    const baseCy = artH * 0.56;
    const shown = name.length > 18 ? `${name.slice(0, 17)}…` : name;
    return renderGif(
      { width, height, frames: cfg.frames, delay: cfg.delayMs, quality: cfg.quality },
      (ctx, i) => {
        ctx.clearRect(0, 0, width, height);

        // --- animated artwork (top) ---
        if (bg) ctx.drawImage(bg, 0, 0, width, artH);
        else {
          const g = ctx.createLinearGradient(0, 0, width, artH);
          g.addColorStop(0, '#1e1f22');
          g.addColorStop(1, '#5865f2');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, width, artH);
        }
        const bounce = Math.round(Math.sin((i / cfg.frames) * Math.PI * 2) * cfg.waveAmplitude);
        const cy = baseCy + bounce;
        const r = size / 2;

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
        ctx.strokeText(shown, 40, artH - 40 + bounce);
        ctx.fillText(shown, 40, artH - 40 + bounce);
        ctx.restore();

        // --- info panel (below the artwork, static across frames) ---
        const top = artH;
        ctx.fillStyle = '#232428';
        ctx.fillRect(0, top, width, panelH);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(0, top, width, 2);

        const pad = 36;
        let y = top + 48;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#ffffff';
        ctx.font = assets.font(34, 'Level up');
        ctx.fillText('Level up', pad, y);
        y += 42;

        ctx.font = assets.font(26, 'Your Level Now:');
        const labelW = ctx.measureText('Your Level Now: ').width;
        ctx.fillStyle = '#b5bac1';
        ctx.fillText('Your Level Now: ', pad, y);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(fitText(ctx, `@${name}`, width - pad * 2 - labelW), pad + labelW, y);
        y += 40;

        ctx.font = assets.font(26, 'Level:');
        const levelLabelW = ctx.measureText('Level: ').width;
        ctx.fillStyle = '#b5bac1';
        ctx.fillText('Level: ', pad, y);
        ctx.fillStyle = tier.color;
        ctx.font = assets.font(30, String(level));
        ctx.fillText(String(level), pad + levelLabelW, y);
        y += 52;

        ctx.fillStyle = '#ffffff';
        ctx.font = assets.font(28, 'Rewards');
        ctx.fillText('Rewards', pad, y);
        y += 38;

        if (!lines.length) {
          ctx.fillStyle = '#b5bac1';
          ctx.font = assets.font(24, '—');
          ctx.fillText('—', pad, y);
          y += 38;
        }
        for (const line of lines) {
          let tx = pad;
          if (line.coin) {
            ctx.beginPath();
            ctx.arc(pad + 10, y - 9, 10, 0, Math.PI * 2);
            ctx.fillStyle = '#f7c948';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#b8860b';
            ctx.stroke();
            tx = pad + 30;
          }
          ctx.fillStyle = line.color;
          ctx.font = assets.font(26, line.text);
          ctx.fillText(fitText(ctx, line.text, width - tx - pad), tx, y);
          y += 38;
        }
        y += 14;

        ctx.fillStyle = '#ffffff';
        ctx.font = assets.font(28, 'Status');
        ctx.fillText('Status', pad, y);
        y += 38;
        ctx.beginPath();
        ctx.arc(pad + 9, y - 9, 9, 0, Math.PI * 2);
        ctx.fillStyle = tier.color;
        ctx.fill();
        ctx.font = assets.font(26, tier.name);
        ctx.fillText(tier.name, pad + 28, y);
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

  // One announcement per level-up: a single embed whose image is the composite
  // animated GIF (artwork on top, info panel below), mentioning only the member.
  async announce({ guild, member, level, prev, result }) {
    const gifChannel = await this.getChannel('levelUpGif');
    const embedChannel = await this.getChannel('levelUpEmbed');
    const target = gifChannel || embedChannel;
    if (!target) return;

    const tier = this.app.levels.math.statusTier(level);
    const tierColor = hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0);
    let payload;
    try {
      const gif = await this.renderGif(member, level, result);
      const embed = new EmbedBuilder().setColor(tierColor).setImage('attachment://levelup.gif');
      payload = {
        content: `<@${member.id}>`,
        embeds: [embed],
        files: [new AttachmentBuilder(gif, { name: 'levelup.gif' })],
        allowedMentions: { users: [member.id] },
      };
    } catch (err) {
      // Fallback: fields-only embed (title + three fields) if the GIF render fails.
      warn('levelup', 'level-up gif render failed, sending fields only', err);
      const embed = await this.buildEmbedAnnouncement({ guild, member, level, result });
      embed.setTitle('Level up').setDescription(`Level ${level}\n<@${member.id}>`);
      payload = { content: `<@${member.id}>`, embeds: [embed], allowedMentions: { users: [member.id] } };
    }

    try {
      await target.send(payload);
    } catch (err) {
      warn('levelup', 'could not send level-up announcement', err);
      return;
    }

    if (prev < this.app.config.levelSystem.permanentRoleLevel && level >= this.app.config.levelSystem.permanentRoleLevel) {
      await target.send({ content: 'Add *photo*', allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
}

module.exports = { LevelUp, createCanvas };
