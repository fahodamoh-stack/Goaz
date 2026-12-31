'use strict';

const { quick, adminReply, success } = require('../utils/reply');
const { cardEmbed } = require('../utils/embedStyle');
const { resolveTarget } = require('../utils/resolveTarget');

// Level commands.
//   .level [member]        own progress card, or another member's
//   .xp                    the curve and the rates (level managers)
//   .xp add|take <member> <n>   adjust XP by hand
//   .xp set <member> <level>    put a member exactly on a level
//   .xp reset <member>          wipe one member's progress and roles
//   .xp sync                    re-apply the role ladder for everyone

function progressLines(app, guild, userId) {
  const math = app.levels.math;
  const rec = app.levels.user(guild.id, userId);
  const prog = math.progress(Number(rec.xp) || 0);
  const nf = (n) => Number(n).toLocaleString('en-US');
  const tier = math.statusTier(prog.level);
  const lines = [
    `**level** · ${prog.level}${prog.isMax ? ' (top of the ladder)' : ''}`,
    `**xp** · ${nf(prog.xp)} total · ${prog.isMax ? '—' : `${nf(prog.current)} / ${nf(prog.next)} this level (${prog.pct}%)`}`,
  ];
  if (!prog.isMax) lines.push(`**next** · ${nf(prog.next - prog.current)} xp to level ${prog.level + 1}`);
  lines.push(`**tier** · ${tier.name}`);
  lines.push(`**voice** · ${app.levels.voiceMinutes(rec)} minute(s)`);
  const board = app.levels.leaderboard(guild.id, 100);
  const rank = board.findIndex((entry) => entry.userId === String(userId));
  lines.push(`**rank** · ${rank >= 0 ? `#${rank + 1} of ${board.length}` : 'unranked'}`);
  const role = math.levelRoleFor(prog.level);
  if (role) lines.push(`**role** · <@&${role.roleId}>`);
  return lines;
}

function levelCard(app, guild, member) {
  const name = member.displayName || member.user?.username || member.id;
  return cardEmbed({
    title: 'level',
    sections: [
      { lines: [`**${name}** <@${member.id}>`] },
      { heading: 'progress', lines: progressLines(app, guild, member.id) },
    ],
  });
}

const level = {
  name: 'level',
  category: 'Levels',
  description: 'Show your level and progress (or another member’s).',
  usage: 'level [member]',
  async run({ app, message, args }) {
    const target = args.length ? await resolveTarget(app, message, args) : null;
    const member = target?.member || message.member;
    if (!member) return quick(message, 'Member not found.');
    const embed = levelCard(app, message.guild, member);
    const sent = await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    if (sent) await success(app, message);
  },
};

const xp = {
  name: 'xp',
  category: 'Levels',
  description: 'Show the XP curve and rates, or grant, set, reset and re-sync XP.',
  usage: 'xp [add|take|set|reset <member> <n> | sync]',
  access: 'levelManager',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const action = String(args[0] || '').toLowerCase();
    const math = app.levels.math;
    const ls = app.settings.levelSystem;
    const reply = (text) => adminReply(message, { embeds: [cardEmbed({ title: 'xp', body: text })] });

    if (!action) {
      const lines = [
        `**curve** · xp for level L = ${math.curveScale} × L × (L + 1) ÷ ${math.xpSpeed}`,
        `**levels** · 1 → ${math.xpForLevel(1)} xp · 10 → ${math.xpForLevel(10).toLocaleString('en-US')} xp`,
        `**top** · ${math.maxLevel} → ${math.xpForLevel(math.maxLevel).toLocaleString('en-US')} xp`,
        `**text** · ${ls.textXpPerMessage} xp per message · ${ls.textCooldownSeconds}s cooldown · cap ${ls.xpRules?.dailyMessageCap ?? 0}/day`,
        `**voice** · ${ls.voiceXpPerMinute} xp per credited minute · needs someone else in the room`,
        `**voice guard** · ${ls.voiceMinSessionSeconds ?? 60}s minimum session · ${ls.voiceXpCooldownSeconds ?? 60}s between awards`,
        'use `.xp add|take <member> <n>`, `.xp set <member> <level>`, `.xp reset <member>`, `.xp sync`.',
      ];
      return reply(lines.join('\n'));
    }

    if (action === 'sync') {
      const r = await app.levels.reconcileGuild(message.guild);
      return reply(
        `checked **${r.checked}** member(s): granted **${r.granted}**, removed **${r.removed}** stale role(s), skipped **${r.skipped}** offline.`,
      );
    }

    if (!['add', 'take', 'remove', 'set', 'reset'].includes(action)) {
      return quick(message, `Unknown action. Use \`${app.settings.prefix}xp add|take|set|reset|sync\`.`);
    }

    const target = await resolveTarget(app, message, args.slice(1));
    if (!target?.member) return quick(message, 'Member not found.');
    const member = target.member;
    const rest = args.slice(1 + (target.consumed || 0));

    if (action === 'reset') {
      const r = await app.levels.resetMember(message.guild, member);
      return reply(`reset <@${member.id}> (was level **${r.level}**) and took back ${r.removed.length} role(s).`);
    }

    const amount = Math.floor(Number(rest[0]));
    if (!Number.isFinite(amount)) return quick(message, 'Give a whole number.');
    let result;
    if (action === 'set') result = await app.levels.setLevel(message.guild, member, amount);
    else if (action === 'add') result = await app.levels.adjustXp(message.guild, member, Math.abs(amount));
    else result = await app.levels.adjustXp(message.guild, member, -Math.abs(amount));
    const prog = math.progress(result.xp);
    return reply(
      `<@${member.id}> is level **${result.level}** · ${prog.current.toLocaleString('en-US')} / ${prog.next.toLocaleString('en-US')} xp this level · ${result.xp.toLocaleString('en-US')} xp total.`,
    );
  },
};

// Shared renderer for the rank-room word and /level me.
function rankEmbed(app, guild, member) {
  return levelCard(app, guild, member);
}

module.exports = [level, xp];
module.exports.levelCard = levelCard;
module.exports.rankEmbed = rankEmbed;
module.exports.progressLines = progressLines;
