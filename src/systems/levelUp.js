'use strict';

const {
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { createCanvas, hexToRgb } = require('../utils/draw');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const { tierName } = require('../cards/format');

// A number inside an Arabic line is wrapped in an isolate, so bidi cannot move
// it to the wrong side of the words around it.
const iso = (value) => `\u2066${value}\u2069`;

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
  buildRewardRows({ guild, level, result }) {
    const { roleMention } = require('../ui/cardMessage');
    const rows = [];
    const s = this.app.settings;
    const r = result.rewards || {};
    // A role is shown as a real mention (<@&id>) so it reads as the role and
    // not as a name that may have been renamed since.
    // The level-1 ladder role is the one everybody starts with, so it is never
    // a mention: at level 1 every reward row reads as plain text.
    const base = String(this.app.config.levelSystem?.levelRoles?.['1'] || '');
    const roleRef = (id) => (level > 1 && String(id) !== base ? roleMention(guild, id) : null);
    // When the role is not mentioned (level 1, or the base role) the row still
    // names it: the role's own name as plain text, never a mention.
    const nameOf = (id) => {
      const role = id ? guild?.roles?.cache?.get?.(String(id)) : null;
      return role ? `@${role.name}` : null;
    };
    const row = (label, id, fallback) => {
      const ref = roleRef(id);
      return { label, value: ref || nameOf(id) || fallback, mention: Boolean(ref) };
    };
    if (r.levelRole) rows.push(row('الرتبة الجديدة', r.levelRole, 'رتبة جديدة'));
    if (r.bonus) rows.push(row('بونص', s.role('levelPermanent'), 'بونص'));
    if (r.max) rows.push(row('أقصى مستوى', s.role('max'), 'أقصى مستوى'));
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
    const { roleMention } = require('../ui/cardMessage');
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji = await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild);
    const lines = await this.buildRewardLines({ guild, level, result });
    return new EmbedBuilder().setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0)).addFields(
      { name: 'مستوى جديد', value: `<@${member.id}>\nالمستوى: **${level}**`, inline: false },
      { name: 'المكافآت', value: lines.length ? lines.join('\n') : '—', inline: false },
      // Status role mention is display-only; it is never granted.
      {
        name: 'الرتبة',
        value: `${statusEmoji} ${(level > 1 && tier.min > 1 && roleMention(guild, tier.roleId)) || tier.name || 'مش متظبط'}`.trim(),
        inline: false,
      },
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

    const rewardRows = this.buildRewardRows({ guild, level, result });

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
    const { statRow, mentionRow, divider, roleMention } = require('../ui/cardMessage');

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

    // The picture is one generated image: the banner art with the member's
    // avatar as a circle over its lower-left corner (src/ui/personBanner.js).
    // A separate banner block plus a floating square avatar is the shape he
    // called ugly, so there is exactly one image at the top.

    // First section: the banner line (text fallback when there is no banner
    // file) with the member's own avatar as the thumbnail beside it.
    // Plain Arabic on two lines: the level sits on the title line, and nothing
    // in front of the second line, so no placeholder can garble the bidi.
    if (!banner) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## مستوى جديد ${level}`));
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent('كمل كده'));
    }

    const { personBanner } = require('../ui/personBanner');
    const art = await personBanner(member, {
      accent: 0x2b2d31,
      name: 'levelup-banner',
      bannerFile: banner ? banner.buffer : null,
    });
    if (art) {
      files.push(...art.files);
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(art.url)),
      );
      container.addSeparatorComponents(divider());
    }

    // Nothing on this card pings a role: the tier is shown, not announced.
    const roleMentions = [];
    const rows = [
      statRow('الاسم', `@${username}`, { guild, field: 'member' }),
      statRow('المستوى', `${level}`, { guild, field: 'level' }),
      // Level 1 is the role everyone starts with, so it is never mentioned:
      // the tier reads as plain text and the card cannot ping the base role.
      level > 1 && tier.min > 1 && roleMention(guild, tier.roleId)
        ? mentionRow('الرتبة', roleMention(guild, tier.roleId), { guild, field: 'rank' })
        : statRow('الرتبة', tierName(tier.name, 'ar') || 'مش متظبط', { guild, field: 'rank' }),
    ];
    for (const row of rows) {
      container.addSeparatorComponents(divider());
      const isText = row && (row.type === 10 || row.data?.type === 10);
      if (isText) container.addTextDisplayComponents(row);
      else container.addSectionComponents(row);
    }

    // The thin progress line, then the quiet XP footer: what his reference
    // shows under the rows. The bar uses full blocks and light shade, the two
    // characters every client draws; the earlier ▰▱ pair came out as tofu.
    const cells = 14;
    const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
    const bar = '█'.repeat(filled) + '░'.repeat(cells - filled);
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(bar));

    // The XP is two rows, not one sentence: the totals in one, what is left for
    // the next level in the other, each value in its own pill.
    container.addSeparatorComponents(divider());
    container.addSectionComponents(
      statRow('الخبرة', `${iso(nf(prog.current))} من ${iso(nf(prog.next))}`, { guild, field: 'level' }),
    );
    container.addSeparatorComponents(divider());
    if (prog.isMax) {
      container.addSectionComponents(statRow('أقصى مستوى', `${pct}%`, { guild, field: 'level' }));
    } else {
      container.addSectionComponents(
        statRow('باقي للفل التالي', iso(nf(Math.max(0, prog.next - prog.current))), { guild, field: 'wait' }),
      );
    }
    // One reward per row, label on one side and the value in a pill: no dash
    // and no separator anywhere on the card.
    for (const row of rewardRows) {
      container.addSeparatorComponents(divider());
      if (row.mention) {
        container.addTextDisplayComponents(mentionRow(row.label, row.value, { guild, field: 'rank' }));
      } else {
        container.addSectionComponents(statRow(row.label, row.value));
      }
    }

    // The quiet line his reference ends on: the numbers and the percent.
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${nf(prog.current)} / ${nf(prog.next)} XP · ${pct}%`),
    );

    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files,
      allowedMentions: { users: [member.id], roles: roleMentions, parse: [] },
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
