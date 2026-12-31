'use strict';

const { cardEmbed, createStandardEmbed } = require('../utils/embedStyle');
const { resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');
const { createCanvas } = require('../utils/draw');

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
    const r = result?.rewards || {};
    if (r.levelRole) lines.push(`role · <@&${r.levelRole}>`);
    if (r.bonus) lines.push(`role · <@&${s.role('levelPermanent')}>`);
    if (r.max) lines.push(`role · <@&${s.role('max')}>`);
    if (result?.coins > 0) {
      const emoji = await resolveEmojiText(this.app.client, this.app.config.emojis.coins, guild);
      lines.push(`coins · +${Number(result.coins).toLocaleString('en-US')} ${emoji}`.trim());
    }
    return lines;
  }

  // The level-up card: the owner's house shape — a lowercase bold title, one
  // quoted body split into sections, and no footer.
  async buildCard({ guild, member, level, prev, result }) {
    const math = this.app.levels.math;
    const tier = math.statusTier(level);
    const rec = this.app.levels.user(guild.id, member.id);
    const prog = math.progress(Number(rec?.xp) || 0);
    const nf = (n) => Number(n).toLocaleString('en-US');
    const name = member.displayName || member.user?.username || 'Member';
    const rewards = await this.buildRewardLines({ guild, result });

    const reached =
      Number(result?.levels) > 1
        ? `**${name}** reached level **${level}** (up from ${prev})`
        : `**${name}** reached level **${level}**`;
    const progressLine = prog.isMax
      ? `${nf(prog.xp)} xp · top of the ladder`
      : `${nf(prog.current)} / ${nf(prog.next)} xp · ${prog.pct}% to level ${prog.level + 1}`;

    return cardEmbed({
      title: 'level up',
      sections: [
        { lines: [reached, `<@${member.id}> · tier **${tier.name}**`] },
        { heading: 'rewards', lines: rewards.length ? rewards : ['no reward at this level'] },
        { heading: 'progress', lines: [progressLine] },
      ],
    });
  }

  // One announcement per level-up event, mentioning only the member. A single
  // XP award that crosses several levels produces one card, not one per level.
  async announce({ guild, member, level, prev, result }) {
    const gifChannel = await this.getChannel('levelUpGif');
    const embedChannel = await this.getChannel('levelUpEmbed');
    const target = gifChannel || embedChannel;
    if (!target) return;

    let payload;
    try {
      const embed = await this.buildCard({ guild, member, level, prev, result });
      payload = { embeds: [embed], allowedMentions: { users: [member.id] } };
    } catch (err) {
      // Fallback: a plain card if the house card cannot be rendered.
      warn('levelup', 'level-up card render failed, sending a plain card', err);
      const embed = createStandardEmbed({
        title: `level ${level}`,
        description: `<@${member.id}> reached level ${level}.`,
        footer: false,
      });
      payload = { embeds: [embed], allowedMentions: { users: [member.id] } };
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
