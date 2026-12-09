'use strict';

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { sendLog, logEmbed } = require('../logs/logger');
const { sendTicketDm, guildIconUrl } = require('../moderation/dmEmbeds');
const { isTicketStaff, hasRole } = require('../utils/permissions');
const { warn } = require('../utils/errors');

const TYPE_KEYS = { support: 'support', buy_bot: 'buyBot' };
const TICKET_PERMS = ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'];

function slug(text) {
  return String(text || 'user').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'user';
}

function signature(rows) {
  return JSON.stringify(
    (rows || []).flatMap((r) => (r.toJSON ? r.toJSON() : r).components || []).map((c) => ({
      id: c.custom_id,
      options: (c.options || []).map((o) => [o.label, o.value, o.emoji?.id || null]),
    })),
  );
}

class Tickets {
  constructor(app) {
    this.app = app;
    this.deleteTimers = new Map();
    this.expireTimers = new Map();
  }

  get records() {
    return this.app.store.collection('tickets');
  }

  get(channelId) {
    return this.records.get(channelId);
  }

  typeLabel(type) {
    return this.app.config.ticketOptions[TYPE_KEYS[type]].label;
  }

  // ---------- panel ----------
  panelComponents() {
    const o = this.app.config.ticketOptions;
    const menu = new StringSelectMenuBuilder()
      .setCustomId('ticket:select')
      .setPlaceholder('Select a ticket type')
      .addOptions(
        { label: o.support.label, value: 'support', emoji: { id: o.support.emoji } },
        { label: o.buyBot.label, value: 'buy_bot', emoji: { id: o.buyBot.emoji } },
      );
    return [new ActionRowBuilder().addComponents(menu)];
  }

  panelPayload() {
    const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('Tickets').setDescription('Choose a ticket type from the menu below.');
    const payload = { embeds: [embed], components: this.panelComponents(), allowedMentions: { parse: [] } };
    const img = this.app.assets.readImage(this.app.config.assets.ticketPanel);
    if (img) {
      embed.setImage('attachment://tic.png');
      payload.files = [new AttachmentBuilder(img.buffer, { name: 'tic.png' })];
    }
    return payload;
  }

  // Manual .tct: delete the previous panel (if any), send a new one, remember it.
  async sendPanel(channel) {
    const { store, client } = this.app;
    const oldId = store.getPath('messages.ticketPanel');
    const oldCh = store.getPath('messages.ticketPanelChannel') || this.app.config.channels.ticketPanel;
    if (oldId) {
      try {
        const ch = client.channels.cache.get(oldCh) || (await client.channels.fetch(oldCh));
        const old = await ch.messages.fetch(oldId);
        await old.delete();
      } catch (_) { /* previous panel already gone */ }
    }
    const sent = await channel.send(this.panelPayload());
    store.setPath('messages.ticketPanel', sent.id);
    store.setPath('messages.ticketPanelChannel', channel.id);
    return sent;
  }

  // Startup: update the saved panel only if its components changed. Never sends a new panel.
  async refreshPanel() {
    const { store, client } = this.app;
    const messageId = store.getPath('messages.ticketPanel');
    const channelId = store.getPath('messages.ticketPanelChannel') || this.app.config.channels.ticketPanel;
    if (!messageId) {
      console.log('[tickets] no saved ticket panel; not sending a new one (use .tct)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(channelId) || (await client.channels.fetch(channelId));
      const message = await channel.messages.fetch(messageId);
      const wanted = this.panelComponents();
      if (signature(message.components) !== signature(wanted)) {
        await message.edit({ components: wanted });
        console.log('[tickets] ticket panel components updated');
        return 'updated';
      }
      return 'unchanged';
    } catch (err) {
      warn('tickets', `saved ticket panel ${messageId} could not be refreshed (it is not re-sent)`, err);
      return 'missing';
    }
  }

  // ---------- ticket message ----------
  staffRoleFor(type) {
    return type === 'support' ? this.app.settings.role('support') : this.app.config.buyBotId;
  }

  buttons(record) {
    const mk = (id, label, style, disabled = false) =>
      new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
    const row = new ActionRowBuilder();
    row.addComponents(mk('ticket:close', 'Close', ButtonStyle.Danger));
    row.addComponents(mk('ticket:claim', record.claimedBy ? 'Claimed' : 'Claim', ButtonStyle.Success, Boolean(record.claimedBy)));
    if (record.type === 'support') {
      row.addComponents(mk('ticket:add', 'Add', ButtonStyle.Secondary));
      row.addComponents(mk('ticket:escalate', 'Escalation', ButtonStyle.Primary, Boolean(record.escalated)));
    }
    return [row];
  }

  ticketMessage(record) {
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle(`${this.typeLabel(record.type)} Ticket`)
      .addFields(
        { name: 'Owner', value: `<@${record.userId}>`, inline: true },
        { name: 'Claimed by', value: record.claimedBy ? `<@${record.claimedBy}>` : 'Not claimed', inline: true },
      );
    if (record.escalated) embed.addFields({ name: 'Escalated', value: 'Yes', inline: true });
    const icon = guildIconUrl(this.app.client.guilds.cache.get(record.guildId));
    if (icon) embed.setThumbnail(icon);
    return { embeds: [embed], components: this.buttons(record) };
  }

  async log(action, record, by, extra = []) {
    const fields = [
      { name: 'Action', value: action },
      { name: 'Ticket', value: `<#${record.channelId}> (${record.channelName || record.channelId})` },
      { name: 'Type', value: this.typeLabel(record.type) },
      { name: 'Owner', value: `<@${record.userId}>` },
      { name: 'By', value: by ? `<@${by}>` : 'System' },
      { name: 'Claimed by', value: record.claimedBy ? `<@${record.claimedBy}>` : 'Nobody' },
      { name: 'Opened', value: `<t:${Math.floor(record.createdAt / 1000)}:F>` },
      { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
      ...extra,
    ];
    return sendLog(this.app, 'ticketLogs', { embeds: [logEmbed(`Ticket ${action}`, fields, 0x2b2d31, this.app.client.guilds.cache.get(record.guildId))] });
  }

  // ---------- auto-delete after the configured lifetime (default 4 hours) ----------
  expireDelayMs() {
    const h = Number(this.app.config.tickets?.autoDeleteAfterHours);
    return (Number.isFinite(h) && h > 0 ? h : 4) * 3600 * 1000;
  }

  clearExpiry(channelId) {
    const timer = this.expireTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.expireTimers.delete(channelId);
    }
  }

  scheduleExpiry(record) {
    if (!record) return null;
    this.clearExpiry(record.channelId);
    if (record.status !== 'open') return null;
    const delay = (Number(record.createdAt) || Date.now()) + this.expireDelayMs() - Date.now();
    if (delay <= 0) {
      void this.expireTicket(record.channelId);
      return null;
    }
    const timer = setTimeout(() => {
      this.expireTimers.delete(record.channelId);
      void this.expireTicket(record.channelId);
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.expireTimers.set(record.channelId, timer);
    return timer;
  }

  // Re-arm expiry for every still-open ticket (called on startup after cleanup).
  restoreExpiryTimers() {
    for (const [, record] of this.records.entries()) this.scheduleExpiry(record);
  }

  async expireTicket(channelId) {
    this.expireTimers.delete(channelId);
    const record = this.get(channelId);
    if (!record || record.status !== 'open') return false;
    const cfg = this.app.config.tickets;
    const hours = Number(cfg.autoDeleteAfterHours) > 0 ? Number(cfg.autoDeleteAfterHours) : 4;
    record.status = 'closed';
    record.closedBy = null;
    record.closedAt = Date.now();
    record.autoDeleted = true;
    this.records.set(record.channelId, record);

    let channel = null;
    try {
      channel = this.app.client.channels.cache.get(channelId) || (await this.app.client.channels.fetch(channelId));
    } catch (_) { channel = null; }
    if (!channel) {
      this.records.delete(channelId);
      return true;
    }
    try {
      await channel.send({
        content: `This ticket has been open for ${hours} hour(s) and will be deleted now.`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      warn('tickets', 'ticket expiry notice failed', err);
    }
    await this.log('Closed', record, null);
    await sendTicketDm(this.app, record, 'closed', {});
    const delay = Math.max(0, Number(cfg.deleteDelaySeconds) || 0) * 1000;
    const timer = setTimeout(async () => {
      this.deleteTimers.delete(record.channelId);
      try {
        await channel.delete('Ticket expired');
        this.records.delete(record.channelId);
        await this.log('Deleted', record, null);
      } catch (err) {
        warn('tickets', `expired ticket channel ${record.channelId} could not be deleted`, err);
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.deleteTimers.set(record.channelId, timer);
    return true;
  }

  // ---------- flows ----------
  findOpenFor(guild, userId) {
    for (const [channelId, rec] of this.records.entries()) {
      if (rec.userId === userId && rec.status === 'open') {
        if (guild.channels.cache.has(channelId)) return rec;
        this.records.delete(channelId); // stale record
      }
    }
    return null;
  }

  async open(interaction, type) {
    if (!TYPE_KEYS[type]) return interaction.reply({ content: 'Unknown ticket type.', flags: 64 });
    const guild = interaction.guild;
    const user = interaction.user;
    const existing = this.findOpenFor(guild, user.id);
    if (existing) {
      return interaction.reply({ content: `You already have an open ticket: <#${existing.channelId}>`, flags: 64 });
    }
    await interaction.deferReply({ flags: 64 });
    const staffRole = this.staffRoleFor(type);
    const overwrites = [
      { id: guild.id, deny: ['ViewChannel'] },
      { id: user.id, allow: TICKET_PERMS },
      { id: this.app.client.user.id, allow: [...TICKET_PERMS, 'ManageChannels'] },
    ];
    if (staffRole) overwrites.push({ id: staffRole, allow: TICKET_PERMS });
    let channel;
    try {
      channel = await guild.channels.create({
        name: `${type === 'support' ? 'support' : 'buy-bot'}-${slug(user.username)}`,
        type: ChannelType.GuildText,
        parent: this.app.settings.channel('ticketCategory') || undefined,
        topic: `ticket:${user.id}`,
        permissionOverwrites: overwrites,
        reason: `${this.typeLabel(type)} ticket for ${user.id}`,
      });
    } catch (err) {
      warn('tickets', 'ticket channel could not be created', err);
      return interaction.editReply({ content: 'I could not create the ticket channel. Please tell an admin.' });
    }
    const number = (Number(this.app.store.getPath('meta.ticketCounter', 0)) || 0) + 1;
    this.app.store.setPath('meta.ticketCounter', number);
    const record = {
      channelId: channel.id,
      channelName: channel.name,
      guildId: guild.id,
      userId: user.id,
      type,
      number,
      status: 'open',
      claimedBy: null,
      escalated: false,
      added: [],
      createdAt: Date.now(),
    };
    this.records.set(channel.id, record);
    this.scheduleExpiry(record);
    try {
      await channel.send({
        content: `<@${user.id}>${staffRole ? ` <@&${staffRole}>` : ''}`,
        ...this.ticketMessage(record),
        allowedMentions: { users: [user.id], roles: staffRole ? [staffRole] : [] },
      });
    } catch (err) {
      warn('tickets', 'ticket welcome message failed', err);
    }
    await this.log('Opened', record, user.id);
    await sendTicketDm(this.app, record, 'opened');
    return interaction.editReply({ content: `Your ticket has been created: <#${channel.id}>` });
  }

  async close(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') {
      return interaction.reply({ content: 'This is not an open ticket.', flags: 64 });
    }
    const cfg = this.app.config.tickets;
    record.status = 'closed';
    record.closedBy = interaction.user.id;
    record.closedAt = Date.now();
    this.records.set(record.channelId, record);
    this.clearExpiry(record.channelId);
    const del = cfg.deleteOnClose;
    await interaction.reply({
      content: `Ticket closed by <@${interaction.user.id}>.${del ? ` This channel will be deleted in ${cfg.deleteDelaySeconds} seconds.` : ''}`,
      allowedMentions: { users: [interaction.user.id] },
    });
    await this.log('Closed', record, interaction.user.id);
    await sendTicketDm(this.app, record, 'closed', { closedBy: interaction.user.id });
    const channel = interaction.channel;
    if (del) {
      const timer = setTimeout(async () => {
        this.deleteTimers.delete(record.channelId);
        try {
          await channel.delete(`Ticket closed by ${interaction.user.id}`);
          this.records.delete(record.channelId);
          await this.log('Deleted', record, interaction.user.id);
        } catch (err) {
          warn('tickets', `ticket channel ${record.channelId} could not be deleted`, err);
        }
      }, cfg.deleteDelaySeconds * 1000);
      if (typeof timer.unref === 'function') timer.unref();
      this.deleteTimers.set(record.channelId, timer);
    } else {
      try {
        await channel.permissionOverwrites.edit(record.userId, { SendMessages: false });
      } catch (err) {
        warn('tickets', 'could not lock closed ticket', err);
      }
    }
    return record;
  }

  async reopen(channel, byId) {
    const record = this.get(channel.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status === 'open') return { ok: false, reason: 'This ticket is already open.' };
    const timer = this.deleteTimers.get(channel.id);
    if (timer) {
      clearTimeout(timer);
      this.deleteTimers.delete(channel.id);
    }
    record.status = 'open';
    record.reopenedBy = byId;
    delete record.closedAt;
    this.records.set(channel.id, record);
    this.scheduleExpiry(record);
    try {
      await channel.permissionOverwrites.edit(record.userId, { SendMessages: true });
    } catch (err) {
      warn('tickets', 'could not unlock reopened ticket', err);
    }
    await this.log('Reopened', record, byId);
    return { ok: true, record };
  }

  async claim(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') return interaction.reply({ content: 'This is not an open ticket.', flags: 64 });
    if (!isTicketStaff(interaction.member, this.app) && !hasRole(interaction.member, this.staffRoleFor(record.type))) {
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    }
    if (record.claimedBy) return interaction.reply({ content: `Already claimed by <@${record.claimedBy}>.`, flags: 64 });
    record.claimedBy = interaction.user.id;
    this.records.set(record.channelId, record);
    await interaction.update(this.ticketMessage(record));
    await this.log('Claimed', record, interaction.user.id);
    return record;
  }

  async showAddModal(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') return interaction.reply({ content: 'This is not an open ticket.', flags: 64 });
    if (!isTicketStaff(interaction.member, this.app)) return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const modal = new ModalBuilder()
      .setCustomId('ticket:addmodal')
      .setTitle('Add member to ticket')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('userId').setLabel('User ID or mention').setStyle(TextInputStyle.Short).setRequired(true),
        ),
      );
    return interaction.showModal(modal);
  }

  async submitAdd(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') return interaction.reply({ content: 'This is not an open ticket.', flags: 64 });
    if (!isTicketStaff(interaction.member, this.app)) return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const raw = interaction.fields.getTextInputValue('userId');
    const id = (raw.match(/\d{15,20}/) || [])[0];
    const member = id ? await interaction.guild.members.fetch(id).catch(() => null) : null;
    if (!member) return interaction.reply({ content: 'Member not found.', flags: 64 });
    try {
      await interaction.channel.permissionOverwrites.edit(member.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    } catch (err) {
      warn('tickets', `could not add ${member.id} to ticket`, err);
      return interaction.reply({ content: 'I could not add that member (missing permissions).', flags: 64 });
    }
    if (!record.added.includes(member.id)) record.added.push(member.id);
    this.records.set(record.channelId, record);
    await interaction.reply({ content: `Added <@${member.id}> to the ticket.`, allowedMentions: { users: [member.id] } });
    await this.log('Member Added', record, interaction.user.id, [{ name: 'Added', value: `<@${member.id}>` }]);
    return record;
  }

  async escalate(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') return interaction.reply({ content: 'This is not an open ticket.', flags: 64 });
    if (record.type !== 'support') return interaction.reply({ content: 'Escalation is only available for Support tickets.', flags: 64 });
    if (!isTicketStaff(interaction.member, this.app)) return interaction.reply({ content: "You don't have permission!", flags: 64 });
    if (record.escalated) return interaction.reply({ content: 'This ticket is already escalated.', flags: 64 });
    const roleId = this.app.settings.role('escalation');
    try {
      await interaction.channel.permissionOverwrites.edit(roleId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    } catch (err) {
      warn('tickets', 'could not add the escalation role', err);
      return interaction.reply({ content: 'I could not add the escalation role (missing permissions).', flags: 64 });
    }
    record.escalated = true;
    record.escalatedBy = interaction.user.id;
    this.records.set(record.channelId, record);
    await interaction.update(this.ticketMessage(record));
    try {
      await interaction.channel.send({
        content: `<@&${roleId}> this ticket was escalated by <@${interaction.user.id}>.`,
        allowedMentions: { roles: [roleId] },
      });
    } catch (err) {
      warn('tickets', 'escalation notice failed', err);
    }
    await this.log('Escalated', record, interaction.user.id);
    return record;
  }

  // Remove records whose channels no longer exist.
  cleanup(guild) {
    let removed = 0;
    for (const channelId of this.records.keys()) {
      if (!guild.channels.cache.has(channelId)) {
        this.clearExpiry(channelId);
        this.records.delete(channelId);
        removed += 1;
      }
    }
    return removed;
  }

  onChannelDelete(channel) {
    const t = this.deleteTimers.get(channel.id);
    if (t) clearTimeout(t);
    this.deleteTimers.delete(channel.id);
    this.clearExpiry(channel.id);
    return this.records.delete(channel.id);
  }

  clearTimers() {
    for (const t of this.deleteTimers.values()) clearTimeout(t);
    this.deleteTimers.clear();
    for (const t of this.expireTimers.values()) clearTimeout(t);
    this.expireTimers.clear();
  }

  async handleInteraction(interaction) {
    const id = interaction.customId;
    if (interaction.isStringSelectMenu?.() && id === 'ticket:select') return this.open(interaction, interaction.values[0]);
    if (interaction.isButton?.()) {
      if (id === 'ticket:close') return this.close(interaction);
      if (id === 'ticket:claim') return this.claim(interaction);
      if (id === 'ticket:add') return this.showAddModal(interaction);
      if (id === 'ticket:escalate') return this.escalate(interaction);
    }
    if (interaction.isModalSubmit?.() && id === 'ticket:addmodal') return this.submitAdd(interaction);
    return null;
  }
}

module.exports = { Tickets, signature, TICKET_PERMS };
