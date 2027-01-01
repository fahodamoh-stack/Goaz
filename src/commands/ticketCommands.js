'use strict';

const { EmbedBuilder, ChannelType } = require('discord.js');
const { quick, adminReply, success, resultEmbed } = require('../utils/reply');
const { isTicketStaff, hasRole } = require('../utils/permissions');
const { resolveTarget } = require('../utils/resolveTarget');
const stats = require('../tickets/stats');
const { TICKET_PRIORITIES } = require('../tickets/model');

const cat = 'Tickets';

const channelFromToken = (guild, token) => {
  const m = token && (token.match(/^<#(\d+)>$/) || token.match(/^(\d{15,20})$/));
  return m ? guild.channels.cache.get(m[1]) || null : null;
};

function okReply(app, message, text, command) {
  return adminReply(message, { embeds: [resultEmbed(message, text, command)] });
}

function canStaff(app, message, record) {
  return app.tickets.isStaffFor(record, message.member) || isTicketStaff(message.member, app);
}

async function finishOk(app, message, text, command) {
  await okReply(app, message, text, command);
  await success(app, message);
  return undefined;
}

const tpriority = {
  name: 'tpriority',
  category: cat,
  audience: 'staff',
  description: 'Set the priority of this ticket (low, normal, high, urgent).',
  usage: 'tpriority <low|normal|high|urgent>',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This channel is not a ticket.');
    if (!canStaff(app, message, record)) return quick(message, "You don't have permission!");
    const value = String(args[0] || '').toLowerCase();
    if (!value)
      return quick(
        message,
        `Current priority: **${record.priority || 'normal'}**. Use \`.tpriority <low|normal|high|urgent>\`.`,
      );
    if (!TICKET_PRIORITIES.includes(value)) {
      return quick(message, `Priority must be one of: ${TICKET_PRIORITIES.join(', ')}.`);
    }
    const r = await app.tickets.setPriority(message.channel, value, message.author.id);
    if (!r.ok) return quick(message, r.reason);
    if (!r.changed) return okReply(app, message, `Priority is already **${value}**.`, 'tpriority');
    return finishOk(app, message, `Ticket priority changed from **${r.previous}** to **${value}**.`, 'tpriority');
  },
};

const tnote = {
  name: 'tnote',
  category: cat,
  audience: 'staff',
  description: 'Private staff notes on this ticket.',
  usage: 'tnote [add <text> | list | remove <number> | clear]',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This channel is not a ticket.');
    if (!canStaff(app, message, record)) return quick(message, "You don't have permission!");
    const sub = String(args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      const notes = Array.isArray(record.notes) ? record.notes : [];
      if (!notes.length) return okReply(app, message, 'No staff notes on this ticket.', 'tnote');
      const lines = notes.map((n, i) => {
        const when = n.at ? `<t:${Math.floor(Number(n.at) / 1000)}:R>` : '';
        const who = n.by ? `<@${n.by}>` : 'Staff';
        return `**${i + 1}.** ${who}${when ? ` ${when}` : ''}\n${String(n.text || '').replace(/\n/g, ' ')}`;
      });
      return okReply(app, message, lines.join('\n').slice(0, 3900), 'tnote');
    }
    if (sub === 'add') {
      const text = args.slice(1).join(' ').trim();
      if (!text) return quick(message, 'Usage: `.tnote add <text>`.');
      const r = app.tickets.addNote(message.channel, text, message.author.id);
      if (!r.ok) return quick(message, r.reason);
      await app.tickets.log('Note Added', r.record, message.author.id);
      return finishOk(app, message, `Note added to this ticket (#${r.record.notes.length}).`, 'tnote');
    }
    if (sub === 'remove') {
      const n = Number(args[1]);
      if (!Number.isInteger(n)) return quick(message, 'Usage: `.tnote remove <number>` (see `.tnote list`).');
      const r = app.tickets.removeNote(message.channel, n);
      if (!r.ok) return quick(message, r.reason);
      await app.tickets.log('Note Removed', r.record, message.author.id, [{ name: 'Note', value: String(r.index) }]);
      return finishOk(app, message, `Removed note #${r.index}.`, 'tnote');
    }
    if (sub === 'clear') {
      const r = app.tickets.clearNotes(message.channel);
      if (!r.ok) return quick(message, r.reason);
      await app.tickets.log('Notes Cleared', r.record, message.author.id, [{ name: 'Count', value: String(r.count) }]);
      return finishOk(app, message, `Cleared ${r.count} note(s).`, 'tnote');
    }
    return quick(message, 'Usage: `.tnote [add <text> | list | remove <number> | clear]`.');
  },
};

const ttransfer = {
  name: 'ttransfer',
  category: cat,
  audience: 'staff',
  description: 'Transfer the ticket claim to another ticket staff member.',
  usage: 'ttransfer <@member|id>',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This channel is not a ticket.');
    if (!canStaff(app, message, record)) return quick(message, "You don't have permission!");
    if (!args.length) return quick(message, 'Usage: `.ttransfer <@member|id>`.');
    const target = await resolveTarget(app, message, args);
    if (!target || !target.member) return quick(message, 'Member not found.');
    if (target.user?.bot) return quick(message, 'Bots cannot handle tickets.');
    if (!app.tickets.isStaffFor(record, target.member)) return quick(message, 'That member is not ticket staff.');
    if (record.claimedBy === target.id) return quick(message, 'Already claimed by that member.');
    const r = await app.tickets.transferClaim(message.channel, target, message.author.id);
    if (!r.ok) return quick(message, r.reason);
    return finishOk(app, message, `Transferred the claim to <@${target.id}>.`, 'ttransfer');
  },
};

const tlock = {
  name: 'tlock',
  category: cat,
  audience: 'staff',
  description: 'Lock the ticket owner from sending messages in this ticket.',
  usage: 'tlock',
  cooldown: 'setup',
  async run({ app, message }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This channel is not a ticket.');
    if (!canStaff(app, message, record)) return quick(message, "You don't have permission!");
    const r = await app.tickets.setLocked(message.channel, message.author.id, true);
    if (!r.ok) return quick(message, r.reason);
    return finishOk(app, message, 'Ticket locked. The owner cannot send messages until it is unlocked.', 'tlock');
  },
};

const tunlock = {
  name: 'tunlock',
  category: cat,
  audience: 'staff',
  description: 'Unlock the ticket owner so they can send messages again.',
  usage: 'tunlock',
  cooldown: 'setup',
  async run({ app, message }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This channel is not a ticket.');
    if (!canStaff(app, message, record)) return quick(message, "You don't have permission!");
    const r = await app.tickets.setLocked(message.channel, message.author.id, false);
    if (!r.ok) return quick(message, r.reason);
    return finishOk(app, message, 'Ticket unlocked. The owner can send messages again.', 'tunlock');
  },
};

const tcategory = {
  name: 'tcategory',
  category: cat,
  description: 'Set or reset the category where new ticket channels are created.',
  usage: 'tcategory <#category|reset>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const token = String(args[0] || '').toLowerCase();
    if (!token) {
      const current = app.settings.channel('ticketCategory');
      return okReply(
        app,
        message,
        current ? `New tickets are created in <#${current}>.` : 'No ticket category is configured.',
        'tcategory',
      );
    }
    if (['reset', 'off', 'default'].includes(token)) {
      app.store.deletePath('settings.channels.ticketCategory');
      const current = app.settings.channel('ticketCategory');
      return finishOk(
        app,
        message,
        current ? `Ticket category reset to the config default: <#${current}>.` : 'Ticket category reset.',
        'tcategory',
      );
    }
    const channel = channelFromToken(message.guild, args[0]);
    if (!channel || channel.type !== ChannelType.GuildCategory) {
      return quick(message, 'Mention a category channel (or `reset`).');
    }
    app.store.setPath('settings.channels.ticketCategory', channel.id);
    return finishOk(app, message, `New tickets will be created in <#${channel.id}>.`, 'tcategory');
  },
};

const tblacklist = {
  name: 'tblacklist',
  category: cat,
  description: 'Block or unblock members from opening tickets.',
  usage: 'tblacklist [add <member> [reason] | remove <member> | list]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const sub = String(args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      const entries = app.tickets.blacklistList(message.guild.id);
      if (!entries.length) return okReply(app, message, 'The ticket blacklist is empty.', 'tblacklist');
      const lines = entries.map((e) => {
        const reason = e.reason ? ` — ${e.reason}` : '';
        const by = e.by ? ` (by <@${e.by}>)` : '';
        return `<@${e.userId}>${reason}${by}`;
      });
      return okReply(app, message, lines.join('\n').slice(0, 3900), 'tblacklist');
    }
    if (sub === 'add') {
      if (args.length < 2) return quick(message, 'Usage: `.tblacklist add <member> [reason]`.');
      const target = await resolveTarget(app, message, args.slice(1));
      if (!target) return quick(message, 'Member not found.');
      const reason = args
        .slice(1 + (target.consumed || 0))
        .join(' ')
        .trim()
        .slice(0, 200);
      app.tickets.blacklistAdd(message.guild.id, target.id, { by: message.author.id, reason });
      return finishOk(
        app,
        message,
        `Blacklisted <@${target.id}> from opening tickets.${reason ? ` Reason: ${reason}` : ''}`,
        'tblacklist',
      );
    }
    if (sub === 'remove') {
      const token = String(args[1] || '');
      const match = token.match(/(\d{15,20})/);
      let id = match ? match[1] : null;
      if (!id && args.length >= 2) {
        const target = await resolveTarget(app, message, args.slice(1));
        id = target?.id || null;
      }
      if (!id) return quick(message, 'Usage: `.tblacklist remove <member>`.');
      if (!app.tickets.blacklistRemove(message.guild.id, id)) return quick(message, 'That member is not blacklisted.');
      return finishOk(app, message, `Removed <@${id}> from the ticket blacklist.`, 'tblacklist');
    }
    return quick(message, 'Usage: `.tblacklist [add <member> [reason] | remove <member> | list]`.');
  },
};

const tstats = {
  name: 'tstats',
  category: cat,
  audience: 'staff',
  description: 'Show ticket statistics for this server.',
  usage: 'tstats',
  cooldown: 'setup',
  async run({ app, message }) {
    const member = message.member;
    const staff =
      isTicketStaff(member, app) ||
      stats.TICKET_TYPES.some((t) => (app.tickets.staffRolesFor(t) || []).some((id) => hasRole(member, id)));
    if (!staff) return quick(message, "You don't have permission!");
    const s = stats.read(app, message.guild.id);
    const counts = stats.TICKET_TYPES.map((t) => {
      const c = s.byType[t] || { opened: 0, closed: 0 };
      if (!c.opened && !c.closed) return null;
      return `• ${app.tickets.typeLabel(t)}: **${c.opened}** opened, **${c.closed}** closed`;
    }).filter(Boolean);
    const openNow = [...app.tickets.records.entries()].filter(
      ([, r]) => r && r.status === 'open' && (!r.guildId || r.guildId === message.guild.id),
    ).length;
    const avgResponse = s.responseMs.samples
      ? `${Math.round(s.responseMs.total / s.responseMs.samples / 1000)}s (${s.responseMs.samples} ticket(s))`
      : 'No staff replies yet';
    const avgRating = s.ratings.count
      ? `${(s.ratings.total / s.ratings.count).toFixed(2)}/5 (${s.ratings.count} rating(s))`
      : 'No ratings yet';
    const staffRows = Object.entries(s.byStaff)
      .map(([id, c]) => ({ id, ...c, score: (c.claimed || 0) + (c.closed || 0) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((x) => `<@${x.id}> — **${x.claimed}** claimed, **${x.closed}** closed`);
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Ticket statistics')
      .setDescription(
        `**Open now:** ${openNow}\n**Opened:** ${s.opened} • **Closed:** ${s.closed} (auto ${s.autoClosed})\n**Reopened:** ${s.reopened} • **Escalated:** ${s.escalated} • **Deleted:** ${s.deleted}`,
      )
      .addFields(
        { name: 'By type', value: counts.length ? counts.join('\n') : 'No tickets recorded yet.' },
        { name: 'Average first staff response', value: avgResponse },
        { name: 'Average rating', value: avgRating },
        { name: 'Top staff', value: staffRows.length ? staffRows.join('\n') : 'No staff data yet.' },
      );
    return adminReply(message, { embeds: [embed] });
  },
};

// The ticket card inside the channel carries no buttons any more, so the command
// is the way to close one. Same rule as the old close button: the owner of the
// ticket or a member of its support team, nothing else.
const tclose = {
  name: 'close',
  aliases: ['قفل', 'اغلاق'],
  category: cat,
  description: 'Close the ticket in this channel.',
  usage: 'close',
  async run({ app, message }) {
    const record = app.tickets.get(message.channel.id);
    if (!record || record.status !== 'open') {
      return quick(message, 'This ticket is not open.');
    }
    const who = { user: message.author, member: message.member };
    if (!app.tickets.canCloseTicket(record, who)) {
      return quick(message, "You don't have permission!");
    }
    const cfg = app.config.tickets;
    const delay = cfg.deleteOnClose ? ` The room is deleted in ${cfg.deleteDelaySeconds} seconds.` : '';
    await message.channel.send({ content: `Closed by <@${message.author.id}>.${delay}`, allowedMentions: { parse: [] } });
    await app.tickets.performClose(record, message.author.id, message.channel);
    return null;
  },
};

// ---------- ticket actions that used to live on the card buttons ----------
// The card inside a ticket has no components any more, so every action is a
// command now. Same permission rules as the button handlers had: staff for
// claim / add / remove / escalate, owner or staff for rename / transcript.
const openRecord = (app, message) => {
  const record = app.tickets.get(message.channel.id);
  if (!record || record.status !== 'open') return null;
  return record;
};

const tclaim = {
  name: 'claim',
  aliases: ['استلام'],
  category: cat,
  description: 'Claim the ticket in this channel.',
  usage: 'claim',
  async run({ app, message }) {
    const record = openRecord(app, message);
    if (!record) return quick(message, 'This ticket is not open.');
    if (!app.tickets.isStaffFor(record, message.member)) return quick(message, 'Only the support team can claim.');
    if (record.claimedBy) return quick(message, `Already claimed by <@${record.claimedBy}>.`);
    const now = Date.now();
    record.claimedBy = message.author.id;
    record.claimedAt = now;
    record.updatedAt = now;
    app.tickets.records.set(record.channelId, record);
    stats.recordClaim(app, record, message.author.id);
    await app.tickets.log('Claimed', record, message.author.id);
    return okReply(app, message, 'Claimed.', 'claim');
  },
};

const tadd = {
  name: 'add',
  aliases: ['اضافة'],
  category: cat,
  description: 'Add a member to the ticket in this channel.',
  usage: 'add @member',
  async run({ app, message, args }) {
    const record = openRecord(app, message);
    if (!record) return quick(message, 'This ticket is not open.');
    if (!app.tickets.isStaffFor(record, message.member)) return quick(message, "You don't have permission!");
    const target = await resolveTarget(app, message, args).catch(() => null);
    const member = target?.member || null;
    if (!member || member.user?.bot) return quick(message, 'Member not found.');
    try {
      await message.channel.permissionOverwrites.edit(member.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
    } catch {
      return quick(message, 'Could not add that member, a permission is missing.');
    }
    const added = Array.isArray(record.added) ? record.added : [];
    if (!added.includes(member.id)) added.push(member.id);
    record.added = added;
    record.updatedAt = Date.now();
    app.tickets.records.set(record.channelId, record);
    await app.tickets.log('Member Added', record, message.author.id, [{ name: 'Added', value: `<@${member.id}>` }]);
    return okReply(app, message, `Added <@${member.id}> to the ticket.`, 'add');
  },
};

const tremove = {
  name: 'remove',
  aliases: ['ازالة'],
  category: cat,
  description: 'Remove a member from the ticket in this channel.',
  usage: 'remove @member',
  async run({ app, message, args }) {
    const record = openRecord(app, message);
    if (!record) return quick(message, 'This ticket is not open.');
    if (!app.tickets.isStaffFor(record, message.member)) return quick(message, "You don't have permission!");
    const target = await resolveTarget(app, message, args).catch(() => null);
    const member = target?.member || null;
    if (!member) return quick(message, 'Member not found.');
    if (member.id === record.userId) return quick(message, 'You cannot remove the ticket opener.');
    const added = Array.isArray(record.added) ? record.added : [];
    if (!added.includes(member.id)) return quick(message, 'That member is not added to this ticket.');
    try {
      await message.channel.permissionOverwrites.delete(member.id);
    } catch {
      return quick(message, 'Could not remove that member, a permission is missing.');
    }
    record.added = added.filter((id) => id !== member.id);
    record.updatedAt = Date.now();
    app.tickets.records.set(record.channelId, record);
    await app.tickets.log('Member Removed', record, message.author.id, [
      { name: 'Removed', value: `<@${member.id}>` },
    ]);
    return okReply(app, message, `Removed <@${member.id}> from the ticket.`, 'remove');
  },
};

const tesc = {
  name: 'escalate',
  aliases: ['تصعيد'],
  category: cat,
  description: 'Escalate the support ticket in this channel.',
  usage: 'escalate',
  async run({ app, message }) {
    const record = openRecord(app, message);
    if (!record) return quick(message, 'This ticket is not open.');
    if (record.type !== 'support') return quick(message, 'Escalation is only for support tickets.');
    if (!app.tickets.isStaffFor(record, message.member)) return quick(message, "You don't have permission!");
    if (record.escalated) return quick(message, 'This ticket is already escalated.');
    const roleId = app.settings.role('escalation');
    if (!app.tickets.roleExists(message.guild, roleId)) return quick(message, 'No escalation role is configured.');
    try {
      await message.channel.permissionOverwrites.edit(roleId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
    } catch {
      return quick(message, 'Could not add the escalation role, a permission is missing.');
    }
    const now = Date.now();
    record.escalated = true;
    record.escalatedBy = message.author.id;
    record.escalatedAt = now;
    record.updatedAt = now;
    app.tickets.records.set(record.channelId, record);
    stats.recordEscalated(app, record);
    await app.tickets.log('Escalated', record, message.author.id);
    return okReply(app, message, 'Escalated.', 'escalate');
  },
};

const trename = {
  name: 'rename',
  aliases: ['تسمية'],
  category: cat,
  description: 'Rename the ticket channel.',
  usage: 'rename new name',
  async run({ app, message }) {
    const record = openRecord(app, message);
    if (!record) return quick(message, 'This ticket is not open.');
    if (!app.tickets.canManageTicket(record, { user: message.author, member: message.member })) {
      return quick(message, "You don't have permission!");
    }
    const name = String(message.content || '')
      .trim()
      .split(/\s+/)
      .slice(1)
      .join(' ')
      .trim();
    if (!name) return quick(message, 'Write the new name after the command.');
    const clean = name.replace(/\s+/g, '-').slice(0, 90);
    try {
      await message.channel.setName(clean);
    } catch {
      return quick(message, 'Could not rename the room, a permission is missing.');
    }
    record.channelName = clean;
    record.updatedAt = Date.now();
    app.tickets.records.set(record.channelId, record);
    await app.tickets.log('Renamed', record, message.author.id, [{ name: 'New name', value: clean }]);
    return okReply(app, message, `Renamed to \`${clean}\`.`, 'rename');
  },
};

const ttranscript = {
  name: 'transcript',
  aliases: ['نسخة'],
  category: cat,
  description: 'Export this ticket as a transcript.',
  usage: 'transcript',
  async run({ app, message }) {
    const record = app.tickets.get(message.channel.id);
    if (!record) return quick(message, 'This is not a ticket.');
    if (!app.tickets.canManageTicket(record, { user: message.author, member: message.member })) {
      return quick(message, "You don't have permission!");
    }
    let transcript;
    try {
      transcript = await app.tickets.generateTranscript(message.channel);
    } catch {
      return quick(message, 'Could not build the transcript.');
    }
    const { AttachmentBuilder } = require('discord.js');
    await message.channel.send({
      content: 'Transcript:',
      files: [
        new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: `transcript-${record.channelId}.txt` }),
        new AttachmentBuilder(Buffer.from(transcript.html, 'utf8'), { name: `transcript-${record.channelId}.html` }),
      ],
    });
    return null;
  },
};

module.exports = [tpriority, tnote, ttransfer, tlock, tunlock, tcategory, tblacklist, tstats, tclose, tclaim, tadd, tremove, tesc, trename, ttranscript];
