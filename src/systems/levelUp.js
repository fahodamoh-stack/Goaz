'use strict';

const {
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { createCanvas, hexToRgb } = require('../utils/draw');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const { tierName } = require('../cards/format');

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

  // Rewards as label/value pairs, so the card can render them as rows with a
  // pill each. A pill holds text, so a reward role goes in by its name.
  buildRewardRows({ guild, result }) {
    const rows = [];
    const s = this.app.settings;
    const r = result.rewards || {};
    const roleName = (id) => guild?.roles?.cache?.get?.(String(id))?.name || null;
    if (r.levelRole) rows.push({ label: 'الرتبة الجديدة', value: roleName(r.levelRole) || 'رتبة جديدة' });
    if (r.bonus) rows.push({ label: 'بونص', value: roleName(s.role('levelPermanent')) || 'بونص' });
    if (r.max) rows.push({ label: 'أقصى مستوى', value: roleName(s.role('max')) || 'أقصى مستوى' });
    if (result.coins > 0) rows.push({ label: 'كوينز', value: `+${result.coins}` });
    return rows;
  }

  async buildRewardLines({ guild, result }) {
    const emoji = await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild);
    return this.buildRewardRows({ guild, result }).map((row) =>
      row.label === 'كوينز' ? `${row.label} ${row.value} ${emoji}`.trim() : `${row.label} ${row.value}`,
    );
  }

  async buildEmbedAnnouncement({ guild, member, level, result }) {
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji = await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild);
    const lines = await this.buildRewardLines({ guild, level, result });
    return new EmbedBuilder().setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0)).addFields(
      { name: 'مستوى جديد', value: `<@${member.id}>\nالمستوى: **${level}**`, inline: false },
      { name: 'المكافآت', value: lines.length ? lines.join('\n') : '—', inline: false },
      // Status role mention is display-only; it is never granted.
      { name: 'الرتبة', value: `${statusEmoji} <@&${tier.roleId}>`.trim(), inline: false },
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
    const _caption = prog.isMax
      ? `${nf(prog.current)} / ${nf(prog.next)} · ${pct}%`
      : `${nf(prog.current)} / ${nf(prog.next)} · باقي ${nf(Math.max(0, prog.next - prog.current))} للفل ${prog.level + 1}`;
    const username = member.displayName || member.user?.username || 'Member';

    const rewardRows = this.buildRewardRows({ guild, result });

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
    // Plain Arabic on two lines: the level sits on the title line, and nothing
    // in front of the second line, so no placeholder can garble the bidi.
    if (!banner) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## مستوى جديد ${level}`));
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent('كمل كده'));
    }

    // Name row. A section carries one accessory, so when his avatar is shown as
    // the thumbnail the name rides beside it as text; without an avatar the row
    // keeps its value pill.
    if (avatarUrl) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**الاسم**\n@${username}`))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl).setSpoiler(false)),
      );
    } else {
      container.addSectionComponents(statRow('العضو', `@${username}`));
    }

    const rows = [statRow('المستوى', `${level}`), statRow('الرتبة', tierName(tier.name, 'ar') || 'مش متظبط')];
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

    // The XP is two rows, not one sentence: the totals in one, what is left for
    // the next level in the other, each value in its own pill.
    container.addSeparatorComponents(divider());
    container.addSectionComponents(statRow('الخبرة', `${nf(prog.current)} من ${nf(prog.next)}`));
    container.addSeparatorComponents(divider());
    if (prog.isMax) {
      container.addSectionComponents(statRow('أقصى مستوى', `${pct}%`));
    } else {
      container.addSectionComponents(
        statRow('باقي للفل التالي', `${nf(Math.max(0, prog.next - prog.current))}`),
      );
    }
    // One reward per row, label on one side and the value in a pill: no dash
    // and no separator anywhere on the card.
    for (const row of rewardRows) {
      container.addSeparatorComponents(divider());
      container.addSectionComponents(statRow(row.label, row.value));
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
