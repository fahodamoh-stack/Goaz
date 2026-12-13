'use strict';

const {
  AttachmentBuilder,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { createCanvas, gifBadge, loadAvatar, renderGif, hexToRgb } = require('../utils/draw');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const roleImages = require('./roleImages');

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

  // Animated level-up banner GIF: the bouncing artwork only (background,
  // avatar, "Level up", level and name). The stats live in the V2 card below.
  async renderGif(member, level) {
    const cfg = this.app.config.levelUp;
    const bg = await this.app.assets.loadImage(this.app.config.assets.levelUpBackground);
    const avatar = await loadAvatar(this.app, member, 256, member.displayName);
    const name = member.displayName || member.user?.username || 'Member';
    const assets = this.app.assets;

    const width = bg ? bg.width : cfg.width;
    const artH = bg ? bg.height : cfg.height;
    const height = artH;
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

        // Small "GIF" badge, bottom-right (the member name owns the left side).
        gifBadge(ctx, { width, height, app: this.app, corner: 'right' });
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

  // Components V2 card in the same shape as the welcome card: a greeting block
  // with the member's avatar as the thumbnail on the RIGHT, a divider, the
  // animated banner GIF full width (with its "GIF" corner badge), the
  // member's highest-role image, then the progress bar and the XP caption.
  // No buttons — the whole card is read-only.
  async buildCard({ guild, member, level, result }) {
    const math = this.app.levels.math;
    const tier = math.statusTier(level);
    const rec = this.app.levels.user(guild.id, member.id);
    const prog = math.progress(Number(rec?.messages) || 0);
    const gif = await this.renderGif(member, level);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const pct = Math.max(0, Math.min(100, Number(prog.pct) || 0));
    const filled = Math.round(pct / 5);
    const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
    const caption = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} XP · ${pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} XP to level ${prog.level + 1} · ${pct}%`;
    const username = member.displayName || member.user?.username || 'Member';

    const rewards = await this.buildRewardLines({ guild, level, result });
    const lines = [
      `## Level up, ${username}!`,
      `### <@${member.id}> reached level **${level}**`,
      `tier · **${tier.name}**`,
      ...rewards,
    ];

    const avatarUrl =
      (typeof member.displayAvatarURL === 'function' && member.displayAvatarURL({ size: 256 })) ||
      (typeof member.user?.displayAvatarURL === 'function' && member.user.displayAvatarURL({ size: 256 })) ||
      null;

    const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
    const container = new ContainerBuilder().setAccentColor(0xf0b232);
    const text = new TextDisplayBuilder().setContent(lines.join('\n'));
    if (avatarUrl) {
      // Section thumbnail = the member's avatar, top-right of the greeting.
      container.addSectionComponents(
        new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(
          new ThumbnailBuilder().setURL(avatarUrl).setSpoiler(false),
        ),
      );
    } else {
      container.addTextDisplayComponents(text);
    }
    const files = [new AttachmentBuilder(gif, { name: 'levelup.gif' })];
    container
      .addSeparatorComponents(sep())
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://levelup.gif')));
    // Highest-role image (special-person image wins) — the same pick as
    // the rank card. Skipped silently when the member holds no mapped
    // role or the picked file is missing/invalid.
    const pick = roleImages.pickRoleImage(this.app, member);
    if (pick) {
      const data = this.app.assets.readImage(pick.file);
      if (data) {
        const ext = (pick.file.split('.').pop() || 'png').toLowerCase();
        const fileName = `role-image.${ext === 'jpeg' ? 'jpg' : ext}`;
        files.push(new AttachmentBuilder(data.buffer, { name: fileName }));
        container
          .addSeparatorComponents(sep())
          .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`)));
      }
    }
    container
      .addSeparatorComponents(sep())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`\`${bar}\` **${pct}%**`))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(caption));
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files,
      allowedMentions: { users: [member.id] },
    };
  }

  // One announcement per level-up: a single Components V2 card whose media is
  // the animated banner GIF, mentioning only the member.
  async announce({ guild, member, level, prev, result }) {
    const gifChannel = await this.getChannel('levelUpGif');
    const embedChannel = await this.getChannel('levelUpEmbed');
    const target = gifChannel || embedChannel;
    if (!target) return;

    let payload;
    try {
      payload = await this.buildCard({ guild, member, level, result });
    } catch (err) {
      // Fallback: fields-only embed (title + three fields) if the GIF render fails.
      warn('levelup', 'level-up card render failed, sending fields only', err);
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
