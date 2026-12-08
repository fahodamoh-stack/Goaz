'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  MessageFlags,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { config } = require('../utils/config');
const { db } = require('../database/store');
const { logTicket, ticketFields } = require('../logs');
const { isAdmin, isStaff } = require('../utils/permissions');
const { fetchMember, fetchUser } = require('../utils/resolve');
const { COLORS } = require('../utils/embeds');
const { SELECT_ID } = require('./panel');
const logger = require('../utils/logger');

const IDS = {
  close: 'ticket:close',
  claim: 'ticket:claim',
  add: 'ticket:add',
  escalation: 'ticket:escalation',
  delete: 'ticket:delete',
  modal: 'ticket:add:modal',
  input: 'ticket:add:user',
};

const VIEW = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.AttachFiles,
];

function button(id, label, style) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

function buildButtons(type, closed) {
  if (closed) {
    return new ActionRowBuilder().addComponents(button(IDS.delete, 'Delete', ButtonStyle.Danger));
  }
  const buttons = [button(IDS.close, 'Close', ButtonStyle.Danger), button(IDS.claim, 'Claim', ButtonStyle.Primary)];
  if (type === 'support') {
    buttons.push(button(IDS.add, 'Add', ButtonStyle.Secondary));
    buttons.push(button(IDS.escalation, 'Escalation', ButtonStyle.Secondary));
  }
  return new ActionRowBuilder().addComponents(...buttons);
}

function getTicket(channelId) {
  return db.collection('tickets')[channelId] || null;
}

function saveTicket(channelId, ticket) {
  db.collection('tickets')[channelId] = ticket;
  db.scheduleSave();
  return ticket;
}

function removeTicket(channelId) {
  delete db.collection('tickets')[channelId];
  db.scheduleSave();
}

function pruneStaleTickets(guild) {
  for (const [channelId, ticket] of Object.entries(db.collection('tickets'))) {
    if (!guild.channels.cache.has(channelId)) {
      delete db.collection('tickets')[channelId];
      logger.info(`Removed stale ticket record for deleted channel ${channelId}`);
    }
  }
  db.scheduleSave();
}

// Discord API overwrite types: 0 = role, 1 = member.
const OVERWRITE_ROLE = 0;
const OVERWRITE_MEMBER = 1;

function buildOverwrites(guild, ownerId, type) {
  const entries = new Map();
  entries.set(`role:${guild.id}`, {
    id: guild.id, type: OVERWRITE_ROLE, deny: [PermissionFlagsBits.ViewChannel],
  });

  const addAllow = (id, overwriteType) => {
    const key = `${overwriteType}:${id}`;
    const existing = entries.get(key);
    if (existing) existing.allow = [...new Set([...(existing.allow || []), ...VIEW])];
    else entries.set(key, { id, type: overwriteType, allow: [...VIEW] });
  };

  addAllow(ownerId, OVERWRITE_MEMBER);
  addAllow(type === 'support' ? config.roles.support : config.roles.buyBot, OVERWRITE_ROLE);
  addAllow(config.roles.admin, OVERWRITE_ROLE);
  return [...entries.values()];
}

function safeChannelName(name) {
  const clean = String(name || 'ticket')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\u0600-\u06ff-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || 'ticket';
}

async function uniqueChannelName(guild, base) {
  let name = base;
  let counter = 2;
  while (guild.channels.cache.some((c) => c.name === name && c.parentId === config.channels.ticketCategory)) {
    name = `${base.slice(0, 75)}-${counter}`.replace(/-+$/, '');
    counter += 1;
  }
  return name;
}

async function createTicket(interaction, type) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const guild = interaction.guild;
  const member = interaction.member;
  pruneStaleTickets(guild);

  const existing = Object.values(db.collection('tickets')).find(
    (t) => t.ownerId === member.id && t.status === 'open',
  );
  if (existing) {
    return interaction.editReply({
      content: `You already have an open ticket: <#${existing.channelId}>`,
    });
  }

  const roleMention = type === 'support' ? config.roles.support : config.roles.buyBot;
  try {
    const channel = await guild.channels.create({
      name: await uniqueChannelName(guild, safeChannelName(member.user.username)),
      type: ChannelType.GuildText,
      parent: config.channels.ticketCategory,
      topic: `${type} ticket • ${member.user.tag}`,
      permissionOverwrites: buildOverwrites(guild, member.id, type),
    });

    const content = `<@${member.id}> <@&${roleMention}>\nWait for support...`;
    const message = await channel.send({
      content,
      components: [buildButtons(type, false)],
      allowedMentions: { parse: ['users', 'roles'] },
    });

    const ticket = saveTicket(channel.id, {
      channelId: channel.id,
      ownerId: member.id,
      type,
      status: 'open',
      claimedBy: null,
      escalated: false,
      addedUsers: [],
      messageId: message.id,
      createdAt: Date.now(),
    });

    await logTicket(clientOf(interaction), 'Opened', ticketFields(ticket));

    return interaction.editReply({ content: 'Done!' });
  } catch (err) {
    logger.error('Ticket creation failed:', err.message);
    return interaction.editReply({ content: `Could not create ticket: ${err.message}` }).catch(() => {});
  }
}

function clientOf(interaction) {
  return interaction.client;
}

async function logAction(interaction, ticket, action, extra = []) {
  await logTicket(interaction.client, action, ticketFields(ticket, [
    { name: 'Staff', value: `<@${interaction.user.id}> (\`${interaction.user.id}\`)` },
    ...extra,
  ]));
}

async function handleSelect(interaction) {
  if (interaction.customId !== SELECT_ID) return false;
  const type = interaction.values && interaction.values[0];
  if (type !== 'support' && type !== 'buybot') {
    await interaction.reply({ content: 'Invalid command usage!', flags: MessageFlags.Ephemeral });
    return true;
  }
  await createTicket(interaction, type);
  return true;
}

async function editTicketMessage(interaction, ticket, updates) {
  const channel = interaction.guild.channels.cache.get(ticket.channelId)
    || (await interaction.guild.channels.fetch(ticket.channelId).catch(() => null));
  if (!channel) return null;
  const message = ticket.messageId
    ? await channel.messages.fetch(ticket.messageId).catch(() => null)
    : null;
  if (!message) return null;
  try {
    await message.edit(updates);
  } catch (err) {
    logger.debug(`Ticket message edit failed: ${err.message}`);
  }
  return message;
}

async function handleButton(interaction) {
  const buttonIds = [IDS.close, IDS.claim, IDS.add, IDS.escalation, IDS.delete];
  const ticket = getTicket(interaction.channelId);
  if (!ticket || !buttonIds.includes(interaction.customId)) return false;

  const member = interaction.member;
  const admin = isAdmin(member);
  const staff = isStaff(member);

  if (interaction.customId === IDS.add) {
    if (!staff || ticket.status !== 'open') {
      await interaction.reply({ content: "You don't have permission!", flags: MessageFlags.Ephemeral });
      return true;
    }
    const modal = new ModalBuilder().setCustomId(IDS.modal).setTitle('Add member to ticket');
    const input = new TextInputBuilder()
      .setCustomId(IDS.input)
      .setLabel('User ID or Username')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('123456789012345678 or username')
      .setMinLength(2)
      .setMaxLength(100)
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (interaction.customId === IDS.claim) {
    if (ticket.status !== 'open') return interaction.editReply({ content: 'This ticket is closed.' });
    if (!staff) return interaction.editReply({ content: "You don't have permission!" });
    if (ticket.claimedBy && ticket.claimedBy !== interaction.user.id && !admin) {
      return interaction.editReply({ content: 'This ticket is already claimed.' });
    }
    saveTicket(ticket.channelId, { ...ticket, claimedBy: interaction.user.id });
    await editTicketMessage(interaction, ticket, {
      content: `Claimed by <@${interaction.user.id}>`,
      allowedMentions: { parse: ['users'] },
      components: [buildButtons(ticket.type, false)],
    });
    await logAction(interaction, ticket, 'Claimed', [
      { name: 'Claimed By', value: `<@${interaction.user.id}>`, inline: true },
    ]);
    return interaction.editReply({ content: 'Done!' });
  }

  if (interaction.customId === IDS.escalation) {
    if (ticket.type !== 'support') return interaction.editReply({ content: 'Buy Bot tickets cannot be escalated.' });
    if (!staff || ticket.status !== 'open' || ticket.escalated) {
      return interaction.editReply({ content: "You don't have permission!" });
    }
    saveTicket(ticket.channelId, { ...ticket, escalated: true });
    await interaction.channel.permissionOverwrites.edit(config.roles.escalation, {
      ViewChannel: true,
      ReadMessageHistory: true,
      SendMessages: true,
      AttachFiles: true,
    });
    await editTicketMessage(interaction, ticket, {
      content: `<@&${config.roles.escalation}>\nThis ticket has been escalated.`,
      allowedMentions: { parse: ['roles'] },
      components: [buildButtons(ticket.type, false)],
    });
    await logAction(interaction, ticket, 'Escalated', [
      { name: 'Escalation Role', value: `<@&${config.roles.escalation}>`, inline: true },
    ]);
    return interaction.editReply({ content: 'Done!' });
  }

  if (interaction.customId === IDS.close) {
    // Close always works: whoever presses the button closes the ticket, even
    // if they are neither staff nor the ticket owner, or it is already closed.
    const wasOpen = ticket.status === 'open';
    saveTicket(ticket.channelId, { ...ticket, status: 'closed', closedAt: ticket.closedAt || Date.now() });
    await interaction.channel.permissionOverwrites.edit(ticket.ownerId, {
      ViewChannel: true,
      SendMessages: false,
      ReadMessageHistory: true,
      AttachFiles: false,
    });
    // Keep @everyone denied from viewing; only block sending in the closed ticket.
    await interaction.channel.permissionOverwrites.edit(interaction.guild.id, {
      SendMessages: false,
    });
    await editTicketMessage(interaction, ticket, {
      content: `Ticket closed by <@${interaction.user.id}>. Only administrators can delete it.`,
      allowedMentions: { parse: ['users'] },
      components: [buildButtons(ticket.type, true)],
    });
    if (wasOpen) {
      await logAction(interaction, ticket, 'Closed', [
        { name: 'Closed By', value: `<@${interaction.user.id}>`, inline: true },
      ]);
    }
    return interaction.editReply({ content: 'Done!' });
  }

  if (interaction.customId === IDS.delete) {
    if (!admin) return interaction.editReply({ content: "You don't have permission!" });
    await logAction(interaction, ticket, 'Deleted', [
      { name: 'Deleted By', value: `<@${interaction.user.id}>`, inline: true },
    ]);
    removeTicket(ticket.channelId);
    await interaction.channel.delete(`Ticket deleted by ${interaction.user.tag}`).catch((err) => {
      logger.error(`Ticket channel delete failed: ${err.message}`);
    });
    return interaction.editReply({ content: 'Done!' });
  }

  return false;
}

async function findUserForAdd(client, guild, input) {
  const clean = input.trim().replace(/^<@!?(\d+)>$/, '$1').replace(/^@/, '');
  if (/^\d{15,25}$/.test(clean)) {
    const member = await fetchMember(guild, clean);
    return (member && member.user) || (await fetchUser(client, clean));
  }
  const needle = clean.toLowerCase();
  const found = guild.members.cache.find(
    (m) => m.user.username.toLowerCase() === needle
      || m.displayName.toLowerCase() === needle
      || m.user.tag.toLowerCase() === needle
      || m.user.username.toLowerCase().includes(needle),
  );
  if (!found) {
    try {
      const fetched = await guild.members.fetch({ query: clean, limit: 5 });
      return fetched.first() ? fetched.first().user : null;
    } catch {
      return null;
    }
  }
  return found.user;
}

async function handleModal(interaction) {
  if (interaction.customId !== IDS.modal) return false;
  const ticket = getTicket(interaction.channelId);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!ticket || !isStaff(interaction.member)) {
    return interaction.editReply({ content: "You don't have permission!" });
  }

  const input = interaction.fields.getTextInputValue(IDS.input);
  const user = await findUserForAdd(interaction.client, interaction.guild, input);
  if (!user) return interaction.editReply({ content: 'Member not found!' });

  try {
    await interaction.channel.permissionOverwrites.edit(user.id, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    });
  } catch (err) {
    return interaction.editReply({ content: `Could not add member: ${err.message}` });
  }

  const added = new Set([...(ticket.addedUsers || []), user.id]);
  saveTicket(ticket.channelId, { ...ticket, addedUsers: [...added] });
  await interaction.channel.send({
    content: `${user} has been added to this ticket.`,
    allowedMentions: { parse: ['users'] },
  });
  await logTicket(interaction.client, 'Member Added', ticketFields(ticket, [
    { name: 'Added', value: `${user} (\`${user.id}\`)` },
    { name: 'By', value: `<@${interaction.user.id}> (\`${interaction.user.id}\`)` },
  ]));
  return interaction.editReply({ content: 'Done!' });
}

async function reopenTicket(ctx) {
  const channel = ctx.channel;
  const ticket = channel && getTicket(channel.id);
  if (!ticket) return ctx.reply('Member not found!');
  if (ticket.status !== 'closed') return ctx.reply('Invalid command usage!');

  const reopened = saveTicket(ticket.channelId, {
    ...ticket,
    status: 'open',
    closedAt: null,
    reopenedAt: Date.now(),
  });

  try {
    await channel.permissionOverwrites.edit(ticket.ownerId, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    });
    await channel.permissionOverwrites.edit(ctx.guild.id, { SendMessages: null });
  } catch (err) {
    logger.warn(`Ticket reopen permissions failed: ${err.message}`);
  }

  const roleMention = ticket.type === 'support' ? config.roles.support : config.roles.buyBot;
  await editTicketMessage(ctx, ticket, {
    content: `<@${ticket.ownerId}> <@&${roleMention}>\nWait for support...`,
    allowedMentions: { parse: ['users', 'roles'] },
    components: [buildButtons(ticket.type, false)],
  });

  await logTicket(ctx.client, 'Reopened', ticketFields(reopened, [
    { name: 'Reopened By', value: `${ctx.message.author} (\`${ctx.message.author.id}\`)` },
  ]));
  return ctx.reply('Done!');
}

module.exports = {
  IDS,
  handleSelect,
  handleButton,
  handleModal,
  buildButtons,
  getTicket,
  pruneStaleTickets,
  reopenTicket,
  COLORS,
};
