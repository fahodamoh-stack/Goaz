'use strict';

const {
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { createCanvas, hexToRgb } = require('../utils/draw');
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

  async buildRewardLines({ guild, result }) {
    const lines = [];
    const s = this.app.settings;
    const r = result.rewards;
    if (r.levelRole) lines.push(`Level Role: <@&${r.levelRole}>`);
    if (r.bonus) lines.push(`Bonus: <@&${s.role('levelPermanent')}>`);
    if (r.max) lines.push(`MAX: <@&${s.role('max')}>`);
    if (result.coins > 0) {
      const customEmoji =
        this.app.customize && guild ? await this.app.customize.emoji(guild.id, 'coins', guild).catch(() => '') : '';
      const emoji = customEmoji || (await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild));
      lines.push(`Coins: +${result.coins} ${emoji}`.trim());
    }
    return lines;
  }

  async buildEmbedAnnouncement({ guild, member, level, result }) {
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji = await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild);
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
    // XP, not the message count: the ladder is xp-based.
    const prog = math.progress(Number(rec?.xp) || 0);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const pct = Math.max(0, Math.min(100, Number(prog.pct) || 0));
    const username = member.displayName || member.user?.username || 'Member';

    const rewards = await this.buildRewardLines({ guild, level, result });

    // The card he sent, rebuilt as Components V2: the banner block with the
    // member's own avatar beside it, then Name / Level / Tier rows with their
    // values on the far side, the progress line, and the XP caption at the
    // bottom. Nothing is drawn; the bar is block glyphs in a text line.
    const {
      AttachmentBuilder,
      ContainerBuilder,
      MediaGalleryBuilder,
      MediaGalleryItemBuilder,
      SectionBuilder,
      TextDisplayBuilder,
      ThumbnailBuilder,
    } = require('discord.js');
    const { statRow, divider } = require('../ui/cardMessage');

    const avatarUrl =
      (typeof member.displayAvatarURL === 'function' && member.displayAvatarURL({ size: 256 })) ||
      (typeof member.user?.displayAvatarURL === 'function' && member.user.displayAvatarURL({ size: 256 })) ||
      null;

    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    const files = [];

    // The banner: one static file from assets/, his art, never generated and
    // never rendered per member. When the file is missing the card falls back
    // to the text banner so nothing breaks.
    const bannerName = this.app.config?.assets?.levelUpBanner || 'levelup.gif';
    let banner;
    try {
      banner = this.app.assets?.readImage?.(bannerName) || null;
    } catch (_) {
      banner = null;
    }

    if (banner) {
      files.push(new AttachmentBuilder(banner.buffer, { name: bannerName }));
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${bannerName}`)),
      );
    }

    // First section: the banner line (text fallback when there is no banner
    // file) with the member's own avatar as the thumbnail beside it.
    // His stored /customize text wins; the shipped lines are only the fallback.
    const cz = this.app.customize;
    const gid = guild?.id;
    const vars = { user: `<@${member.id}>`, user_name: username, level };
    const customHeading =
      cz && gid && cz.isOverridden(gid, 'levels.heading') ? cz.render(gid, 'levels.heading', vars) : '';
    const customSubtitle =
      cz && gid && cz.isOverridden(gid, 'levels.subtitle') ? cz.render(gid, 'levels.subtitle', vars) : '';
    const bannerText = new TextDisplayBuilder().setContent(
      `${customHeading || '## LEVEL UP'}\n${customSubtitle || '### NEW LEVEL UNLOCKED'}`,
    );
    // The banner image replaces the heading only when he has not written his own
    // heading: his stored text always shows, with or without the picture.
    if (!banner || customHeading || customSubtitle) container.addTextDisplayComponents(bannerText);

    // Name row. A section carries one accessory, so when his avatar is shown as
    // the thumbnail the name rides beside it as text; without an avatar the row
    // keeps its value pill.
    if (avatarUrl) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Name**\n@${username}`))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl).setSpoiler(false)),
      );
    } else {
      container.addSectionComponents(statRow('Name', `@${username}`));
    }

    const rows = [statRow('Level', `${level}`), statRow('Tier', `○ ${tier.name || 'مش متظبط'}`)];
    for (const row of rows) {
      container.addSeparatorComponents(divider());
      container.addSectionComponents(row);
    }

    // Progress line: twelve cells, filled to the member's percentage.
    const cells = 12;
    const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
    const bar = '▰'.repeat(filled) + '▱'.repeat(cells - filled);
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(bar));

    const xpLine = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} XP · ${pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} XP to level ${prog.level + 1} · ${pct}%`;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${xpLine}`));
    if (rewards.length) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${rewards.join(' · ')}`));
    }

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
      embed.setTitle('Level up').setDescription(`Level ${level}\n<@${member.id}>`);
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
      await target.send({ content: 'Add *photo*', allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
}

module.exports = { LevelUp, createCanvas };
