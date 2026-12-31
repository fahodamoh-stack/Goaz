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
const { createCanvas, hexToRgb } = require('../utils/draw');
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

  async buildRewardLines({ guild, result }) {
    const lines = [];
    const s = this.app.settings;
    const r = result.rewards;
    if (r.levelRole) lines.push(`Level Role: <@&${r.levelRole}>`);
    if (r.bonus) lines.push(`Bonus: <@&${s.role('levelPermanent')}>`);
    if (r.max) lines.push(`MAX: <@&${s.role('max')}>`);
    if (result.coins > 0) {
      // /customize emoji coins wins; otherwise the bot's configured emoji.
      const emoji =
        (await this.app.customize.emoji(guild?.id, 'coins', guild)) ||
        (await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild));
      lines.push(`Coins: +${result.coins} ${emoji}`.trim());
    }
    return lines;
  }

  async buildEmbedAnnouncement({ guild, member, level, result }) {
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji =
      (await this.app.customize.emoji(guild?.id, 'statusIcon', guild)) ||
      (await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild));
    const lines = await this.buildRewardLines({ guild, level, result });
    return new EmbedBuilder().setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0)).addFields(
      { name: 'Level up', value: `Your Level Now: <@${member.id}>\nLevel: **${level}**`, inline: false },
      { name: 'Rewards', value: lines.length ? lines.join('\n') : '—', inline: false },
      // Status role mention is display-only; it is never granted.
      { name: 'Status', value: `${statusEmoji} <@&${tier.roleId}>`.trim(), inline: false },
    );
  }

  // Components V2 card in three parts separated by dividers: the welcome
  // greeting with the member's avatar as the thumbnail on the RIGHT, the
  // level/tier/rewards block, and the progress caption block (no bar image —
  // the owner dropped the bar from the level-up card). The member's highest-role
  // image sits at the bottom and the member's name is the last line, right
  // under that image. No buttons — the whole card is read-only.
  async buildCard({ guild, member, level, result }) {
    const math = this.app.levels.math;
    const tier = math.statusTier(level);
    const rec = this.app.levels.user(guild.id, member.id);
    const prog = math.progress(Number(rec?.messages) || 0);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const pct = Math.max(0, Math.min(100, Number(prog.pct) || 0));
    const caption = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} XP · ${pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} XP to level ${prog.level + 1} · ${pct}%`;
    const username = member.displayName || member.user?.username || 'Member';

    const rewards = await this.buildRewardLines({ guild, level, result });

    const avatarUrl =
      (typeof member.displayAvatarURL === 'function' && member.displayAvatarURL({ size: 256 })) ||
      (typeof member.user?.displayAvatarURL === 'function' && member.user.displayAvatarURL({ size: 256 })) ||
      null;

    const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    const files = [];

    // Part 1 — welcome: the greeting with the member's avatar on the right.
    const vars = { user: `<@${member.id}>`, user_name: username, level, server: guild?.name || 'the server' };
    const welcome = new TextDisplayBuilder().setContent(
      [
        `## ${this.app.customize.render(guild?.id, 'levels.heading', vars)}`,
        `### ${this.app.customize.render(guild?.id, 'levels.subtitle', vars)}`,
      ].join('\n'),
    );
    if (avatarUrl) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(welcome)
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl).setSpoiler(false)),
      );
    } else {
      container.addTextDisplayComponents(welcome);
    }

    // Part 2 — level: status tier + the rewards this level granted.
    container
      .addSeparatorComponents(sep())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent([`tier · **${tier.name}**`, ...rewards].join('\n')),
      );

    // Part 3 — progress: caption only (the bar image was removed on request).
    container.addSeparatorComponents(sep());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${pct}%**\n${caption}`));

    // Bottom image — the member's highest-role image (the special-person
    // image wins), the same pick as the rank card — then the member's name
    // as the final line, right under that image.
    const pick = roleImages.pickRoleImage(this.app, member);
    if (pick) {
      const data = this.app.assets.readImage(pick.file);
      if (data) {
        const ext = (pick.file.split('.').pop() || 'png').toLowerCase();
        const fileName = `role-image.${ext === 'jpeg' ? 'jpg' : ext}`;
        files.push(new AttachmentBuilder(data.buffer, { name: fileName }));
        container
          .addSeparatorComponents(sep())
          .addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`)),
          );
      }
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(username));

    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files,
      allowedMentions: { users: [member.id] },
    };
  }

  // One announcement per level-up: a single Components V2 card, mentioning
  // only the member.
  async announce({ guild, member, level, prev, result }) {
    const gifChannel = await this.getChannel('levelUpGif');
    const embedChannel = await this.getChannel('levelUpEmbed');
    const target = gifChannel || embedChannel;
    if (!target) return;

    let payload;
    try {
      payload = await this.buildCard({ guild, member, level, result });
    } catch (err) {
      // Fallback: fields-only embed (title + three fields) if the card render fails.
      warn('levelup', 'level-up card render failed, sending fields only', err);
      const embed = await this.buildEmbedAnnouncement({ guild, member, level, result });
      embed
        .setTitle(this.app.customize.render(guild?.id, 'levels.embedTitle', { level, user: `<@${member.id}>` }))
        .setDescription(`Level ${level}\n<@${member.id}>`);
      payload = { content: `<@${member.id}>`, embeds: [embed], allowedMentions: { users: [member.id] } };
    }

    try {
      await target.send(payload);
    } catch (err) {
      warn('levelup', 'could not send level-up announcement', err);
      return;
    }

    if (
      prev < this.app.config.levelSystem.permanentRoleLevel &&
      level >= this.app.config.levelSystem.permanentRoleLevel
    ) {
      await target
        .send({
          content: this.app.customize.render(guild?.id, 'levels.photoPrompt', { user: `<@${member.id}>`, level }),
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }
  }
}

module.exports = { LevelUp, createCanvas };
