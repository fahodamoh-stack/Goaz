'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { sendLog, logEmbed } = require('../logs/logger');
const { warn } = require('../utils/errors');

// Presentation for the recovery system (systems/backup.js): the preview, the
// history and status cards, the confirmation buttons and the restore log.
// Shared by `/rc`, `/rec` and the `.rc` text command so all three show the
// same thing.

const COLOR = 0x2b2d31;
const DANGER = 0xed4245;
const MAX_LIST = 8;

const fmtTime = (ms) => {
  const at = Number(ms);
  if (!at) return 'unknown';
  return `<t:${Math.floor(at / 1000)}:f> (<t:${Math.floor(at / 1000)}:R>)`;
};

const listOf = (items, render) => {
  if (!items.length) return '';
  const shown = items.slice(0, MAX_LIST).map(render).join(', ');
  return items.length > MAX_LIST ? `${shown} …and ${items.length - MAX_LIST} more` : shown;
};

function previewDescription(plan) {
  const snap = plan.snap || {};
  const lines = [];
  lines.push(
    `Snapshot \`${snap.id || 'stored'}\` from ${fmtTime(snap.takenAt)}${snap.source ? ` (${snap.source})` : ''}.`,
  );
  const scopeLabel = plan.scope === 'all' ? 'roles, channels and members' : plan.scope;
  lines.push(
    `Scope: **${scopeLabel}**${plan.exact ? ' · exact' : ''}${plan.targetId ? ` · item \`${plan.targetId}\`` : ''}.`,
  );

  if (plan.roles) {
    const r = plan.roles;
    lines.push(
      '',
      `**Roles** — create ${r.create.length} · update ${r.update.length} · keep ${r.extra.length} extra · admin skipped ${r.adminSkipped} · unchanged ${r.unchanged}`,
    );
    if (r.create.length) lines.push(`+ ${listOf(r.create, (x) => x.name)}`);
    if (r.update.length) lines.push(`~ ${listOf(r.update, (x) => `${x.name} (${x.changes.join(', ')})`)}`);
    if (r.extra.length)
      lines.push(
        `= kept: ${listOf(r.extra, (x) => x.name)}${plan.exact ? ' — deleted by this exact restore' : ' — deleted only with an exact restore'}`,
      );
  }
  if (plan.channels) {
    const c = plan.channels;
    lines.push(
      '',
      `**Channels** — create ${c.create.length} · update ${c.update.length} · keep ${c.extra.length} extra · unchanged ${c.unchanged}`,
    );
    if (c.create.length) lines.push(`+ ${listOf(c.create, (x) => `#${x.name}`)}`);
    if (c.update.length) lines.push(`~ ${listOf(c.update, (x) => `#${x.name} (${x.changes.join(', ')})`)}`);
    if (c.extra.length) lines.push(`= kept: ${listOf(c.extra, (x) => `#${x.name}`)} (channels are never deleted)`);
  }
  if (plan.members) {
    const m = plan.members;
    if (m.item) {
      const it = m.item;
      lines.push('', `**Member** <@${it.id}>${it.present ? '' : ' (not in the server right now)'}`);
      if (it.add.length) lines.push(`+ roles: ${it.add.map((id) => `<@&${id}>`).join(', ')}`);
      if (it.remove.length) lines.push(`- roles: ${it.remove.map((id) => `<@&${id}>`).join(', ')}`);
      lines.push(
        `coins: **${it.coins.from}** → **${it.coins.to}** · level: **${it.level.from}** → **${it.level.to ?? '?'}**`,
      );
    } else {
      lines.push(
        '',
        `**Members** — ${m.recorded} recorded · ${m.updated.length} need roles back · ${m.missing} not in the server · coins differ ${m.coinsDiffer} · levels differ ${m.levelsDiffer} · unchanged ${m.unchanged}`,
      );
      if (m.updated.length)
        lines.push(`+ ${listOf(m.updated, (x) => `<@${x.id}> (${x.add.length} in, ${x.remove.length} out)`)}`);
      lines.push('A normal restore only adds roles back; it never removes a role or changes coins or levels.');
    }
  }
  const empty =
    !plan.roles?.create.length &&
    !plan.roles?.update.length &&
    !plan.channels?.create.length &&
    !plan.channels?.update.length &&
    !plan.members?.updated.length &&
    !plan.targetId;
  if (empty) lines.push('', 'Nothing to change: the live structure already matches this snapshot.');
  return lines.join('\n').slice(0, 4000);
}

function previewEmbed(plan, { title = 'Restore preview' } = {}) {
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(title)
    .setDescription(previewDescription(plan))
    .setFooter({ text: 'Glory' });
}

function historyEmbed(app, guildId, { limit = 15 } = {}) {
  const entries = require('./backup').listHistory(app, guildId).slice(0, limit);
  if (!entries.length) {
    return new EmbedBuilder()
      .setColor(COLOR)
      .setTitle('Snapshots')
      .setDescription('No snapshot yet. One is taken automatically, or run `/rc save` now.')
      .setFooter({ text: 'Glory' });
  }
  const lines = entries.map((e, i) => {
    const flags = [e.anomaly ? '⚠ structure drop' : null, e.source === 'pre-restore' ? 'pre-restore' : null]
      .filter(Boolean)
      .join(' · ');
    return `${i + 1}. ${fmtTime(e.takenAt)} · \`${e.source || 'auto'}\` · ${e.roles} roles · ${e.channels} channels · ${e.members ?? 0} members${flags ? ` · ${flags}` : ''}`;
  });
  lines.push('', 'Restore one with `/rc restore <number>` (or `2h`, `30m`, `pre`), `.rc restore <number>`.');
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('Snapshots')
    .setDescription(lines.join('\n').slice(0, 4000))
    .setFooter({ text: 'Glory' });
}

function statusEmbed(app, guildId) {
  const backup = require('./backup');
  const st = backup.status(app, guildId);
  const next = st.lastAutoAt ? st.lastAutoAt + st.intervalMinutes * 60 * 1000 : Date.now();
  const lines = [
    `Automatic snapshot: every **${st.intervalMinutes} minutes**.`,
    `Last snapshot: ${fmtTime(st.currentTakenAt)}`,
    `Next automatic snapshot: ${fmtTime(next)}`,
    `Last automatic run: ${st.lastAutoAt ? fmtTime(st.lastAutoAt) : 'not yet since the last restart'}`,
    `Stored snapshots: **${st.entries}** (newest ${st.newest ? fmtTime(st.newest.takenAt) : '—'}, oldest ${st.oldest ? fmtTime(st.oldest.takenAt) : '—'})`,
    `Last good structure: **${st.currentRoles}** roles · **${st.currentChannels}** channels · **${st.currentMembers}** members`,
  ];
  if (st.membersCached && st.memberCount && st.membersCached < st.memberCount) {
    lines.push(
      `Note: only ${st.membersCached} of ${st.memberCount} members were visible when the last snapshot was taken, so member roles are partial.`,
    );
  }
  lines.push('', '`.rc save` now · `.rc list` · `.rc preview` · `.rc restore`');
  return new EmbedBuilder().setColor(COLOR).setTitle('Recovery status').setDescription(lines.join('\n')).setFooter({
    text: 'Glory',
  });
}

// Custom id: confirm:<action>:<yes|no>:<requesterId>[:<token>]
function confirmRow(action, userId, token = null) {
  const suffix = token ? `:${token}` : '';
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`confirm:${action}:yes:${userId}${suffix}`)
      .setLabel('Confirm')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`confirm:${action}:no:${userId}${suffix}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
}

function summarizeRestore(r) {
  const lines = ['Snapshot restored:'];
  if (r.roles)
    lines.push(
      `Roles: recreated ${r.roles.recreated}, updated ${r.roles.updated}, deleted ${r.roles.deleted}, kept ${r.roles.kept}, admin roles skipped ${r.roles.skippedAdmin}${r.roles.failed ? `, failed ${r.roles.failed}` : ''}.`,
    );
  if (r.channels)
    lines.push(
      `Channels: recreated ${r.channels.recreated}, updated ${r.channels.updated}${r.channels.overwrites ? `, permissions synced ${r.channels.overwrites}` : ''}, kept extra ${r.channels.kept}${r.channels.failed ? `, failed ${r.channels.failed}` : ''}.`,
    );
  if (r.members)
    lines.push(
      `Members: ${r.members.checked} checked, ${r.members.updated} updated (${r.members.rolesAdded} role(s) given back, ${r.members.rolesRemoved} removed)${r.members.dataRestored ? `, ${r.members.dataRestored} data record(s) restored` : ''}${r.members.missing ? `, ${r.members.missing} not in the server` : ''}${r.members.failed ? `, failed ${r.members.failed}` : ''}.`,
    );
  return lines.join('\n');
}

// Every restore is written to the protection log with who ran it and what it
// touched, so a restore is never anonymous.
async function logRestore(app, guild, info) {
  const { actorId, actorTag, result, via, durationMs, snapshot } = info;
  try {
    const embed = logEmbed(
      'Restore executed',
      [
        { name: 'By', value: `${actorTag || 'unknown'} (<@${actorId}>)` },
        { name: 'Via', value: via || 'command' },
        {
          name: 'Snapshot',
          value: `${snapshot?.id ? `\`${snapshot.id}\` · ` : ''}${fmtTime(snapshot?.takenAt)}${snapshot?.source ? ` (${snapshot.source})` : ''}`,
        },
        {
          name: 'Scope',
          value: `${result?.scope || 'all'}${result?.exact ? ' · exact' : ''}${result?.targetId ? ` · item \`${result.targetId}\`` : ''}`,
        },
        {
          name: 'Result',
          value: summarizeRestore(result || {})
            .replace('Snapshot restored:', '')
            .trim(),
        },
        { name: 'Took', value: `${Math.round(Number(durationMs) || 0)} ms` },
      ],
      DANGER,
      guild,
    );
    await sendLog(app, 'protectionLogs', { embeds: [embed] });
  } catch (err) {
    warn('backup', 'could not write the restore log', err);
  }
}

module.exports = {
  COLOR,
  DANGER,
  fmtTime,
  previewDescription,
  previewEmbed,
  historyEmbed,
  statusEmbed,
  confirmRow,
  summarizeRestore,
  logRestore,
};
