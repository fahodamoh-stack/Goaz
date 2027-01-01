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
    const rows = [];
    const s = this.app.settings;
    const r = result.rewards || {};
    // A role is shown as a real mention (<@&id>) so it reads as the role and
    // not as a name that may have been renamed since.
    // The level-1 ladder role is the one everybody starts with, so it is never
    // a mention: at level 1 every reward row reads as plain text.
    // No row ever mentions a role: a button label cannot carry a mention, so a
    // mention would print as a raw id. The row names the role instead, and the
    // card pings nobody.
    const roleRef = () => null;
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
    if (r.levelRole) rows.push(row('New role', r.levelRole, 'New role'));
    if (r.bonus) rows.push(row('Bonus', s.role('levelPermanent'), 'Bonus'));
    if (r.max) rows.push(row('Max level', s.role('max'), 'Max level'));
    if (result.coins > 0) rows.push({ label: 'Coins', value: `+${result.coins}` });
    return rows;
  }

  async buildRewardLines({ guild, result }) {
    const emoji = await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild);
    return this.buildRewardRows({ guild, result }).map((row) =>
      row.label === 'Coins' ? `${row.label} ${row.value} ${emoji}`.trim() : `${row.label} ${row.value}`,
    );
  }

  async buildEmbedAnnouncement({ guild, member, level, result }) {
    const tier = this.app.levels.math.statusTier(level);
    const statusEmoji = await resolveEmojiText(this.app.client, this.app.config.emojis.statusIcon, guild);
    const lines = await this.buildRewardLines({ guild, level, result });
    const tierRef = level > 1 && tier.min > 1 ? roleMention(guild, tier.roleId) : null;
    return new EmbedBuilder().setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0)).addFields(
      {
        name: 'Level up',
        value: `${member.displayName || member.user?.username || member.id}\n<@${member.id}> · level **${level}**`,
        inline: false,
      },
      { name: 'Rewards', value: lines.length ? lines.join('\n') : '—', inline: false },
      // The status role is display-only; it is never granted, and at level 1 it
      // is the base role, so it reads as plain text.
      { name: 'Tier', value: `${statusEmoji} ${tierRef || tier.name || 'Unranked'}`.trim(), inline: false },
    );
  }

  // Components V2 card in three parts separated by dividers: the welcome
  // greeting with the member's avatar as the thumbnail on the RIGHT, the
  // level/tier/rewards block, and the progress caption block (no bar image —
  // the owner dropped the bar from the level-up card). The member's highest-role
  // image sits at the bottom and the member's name is the last line, right
  // under that image. No buttons — the whole card is read-only.
  async buildCard({ guild, member, level, result, prev = null }) {
    const math = this.app.levels.math;
    const tier = math.statusTier(level);
    const rec = this.app.levels.user(guild.id, member.id);
    const prog = math.progress(Number(rec?.messages) || 0);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const displayName = member.displayName || member.user?.username || 'Member';
    const rewardRows = this.buildRewardRows({ guild, level, result });

    const { card, statRow } = require('../ui/cardMessage');
    const { MessageFlags } = require('discord.js');
    const { profileHeader } = require('../ui/profileHeader');
    const { themeFor, tierAccent } = require('../cards/theme');
    const { tierName } = require('../cards/format');

    const accent = tierAccent(tier.color);
    const accentInt = require('../ui/tokens').CONTAINER_NEUTRAL;
    const fonts = themeFor(this.app.config.rankCard?.design || 'ascend', this.app.config).fonts;
    const tierLabel = tierName(tier.name, 'en') || 'Unranked';
    const previous = Number(prev) > 0 ? Number(prev) : Math.max(1, Number(level) - 1);

    // The picture is the card's identity: the member's banner with their avatar
    // tucked into its lower-left corner, the new level as the hero numeral, the
    // tier chip and the painted progress track. No second image, no text bar.
    const art = await profileHeader({
      member,
      name: displayName,
      accent,
      fonts,
      tier: { label: tierLabel, color: accent },
      chips: previous && previous !== Number(level) ? [`from ${previous}`] : [],
      eyebrow: 'Level up',
      value: String(level),
      caption: prog.isMax ? 'Max level' : `${prog.pct}%`,
      progress: prog.pct,
      attachmentName: 'levelup-card',
    });

    // Every row is label left and value in the pill on the right; the tier is
    // named in its pill, so the card pings no role at all.
    const parts = [
      statRow('Tier', tierLabel, { guild, field: 'tier' }),
      statRow('XP', `${nf(prog.current)} / ${nf(prog.next)}`, { guild, field: 'level' }),
    ];
    if (prog.isMax) {
      parts.push(statRow('Max level', `${prog.pct}%`, { guild, field: 'level' }));
    } else {
      parts.push(statRow('To next level', nf(Math.max(0, prog.next - prog.current)), { guild, field: 'wait' }));
    }
    for (const row of rewardRows) {
      parts.push(statRow(row.label, row.value, { guild, field: row.label === 'Coins' ? 'balance' : 'reward' }));
    }

    // No closing line: the rows already carry the numbers, and a second copy of
    // the XP under them only loosens the card.
    const container = card({ accent: accentInt, avatar: art ? art.url : null, parts, separators: false });

    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files: art ? [...art.files] : [],
      // Nothing on this card pings a role: the tier is shown, not announced.
      allowedMentions: { users: [member.id], roles: [], parse: [] },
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
      payload = await this.buildCard({ guild, member, level, result, prev });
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
