'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const { securityCard, COLORS } = require('./cards');
const { securityEvent } = require('./log');
const { isTrusted } = require('./trust');
const { randomCode, renderCaptcha } = require('./captcha');
const { warn } = require('../utils/errors');

// Verification gate.
//
// A new member is held until they pass one of three modes:
//   button   - one confirm button
//   captcha  - an image captcha they read and type
//   passcode - a shared passcode typed into a modal
// Trusted people (src/security/trust.js) and the verification allowlist skip
// the gate entirely. Unverified members are kicked or left in place when the
// timeout runs out, and a verified role is granted on pass.
const CFG_KEY = 'security.verification.config';
const PENDING_KEY = 'security.verification.pending';
const PANEL_KEY = 'security.verification.panel';

const MODES = Object.freeze(['button', 'captcha', 'passcode']);

const DEFAULTS = Object.freeze({
  enabled: false,
  mode: 'button',
  channelId: null,
  verifiedRoleId: null,
  unverifiedRoleId: null,
  passcode: '',
  timeoutMinutes: 10,
  timeoutAction: 'kick', // 'kick' | 'leave'
  maxAttempts: 3,
  allowUsers: [],
  allowRoles: [],
  dm: true,
  noticeInChannel: true,
});

const MODE_LABEL = Object.freeze({
  button: 'Confirm button',
  captcha: 'Captcha (image)',
  passcode: 'Passcode',
});

// userId -> { code, at }. In memory on purpose: a restart invalidates the
// code, and the member can simply ask for a new one.
const codes = new Map();
// `${guildId}:${userId}` -> last notice timestamp (one gate notice per 30s).
const notices = new Map();
const NOTICE_EVERY_MS = 30 * 1000;

let sweepTimer = null;

function cfg(app) {
  const fromConfig = app.config?.security?.verification;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  if (!MODES.includes(merged.mode)) merged.mode = 'button';
  if (merged.timeoutAction !== 'kick' && merged.timeoutAction !== 'leave') merged.timeoutAction = 'kick';
  merged.timeoutMinutes = Math.max(1, Number(merged.timeoutMinutes) || DEFAULTS.timeoutMinutes);
  merged.maxAttempts = Math.max(1, Number(merged.maxAttempts) || DEFAULTS.maxAttempts);
  merged.allowUsers = (Array.isArray(merged.allowUsers) ? merged.allowUsers : []).map(String);
  merged.allowRoles = (Array.isArray(merged.allowRoles) ? merged.allowRoles : []).map(String);
  merged.passcode = String(merged.passcode || '');
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  const next = { ...current, ...patch };
  app.store.setPath(CFG_KEY, next);
  return cfg(app);
}

function pendingMap(app) {
  const raw = app.store?.getPath?.(PENDING_KEY, null);
  return raw && typeof raw === 'object' ? { ...raw } : {};
}

function pendingKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

function getPending(app, guildId, userId) {
  return pendingMap(app)[pendingKey(guildId, userId)] || null;
}

function setPending(app, guildId, userId, record) {
  const map = pendingMap(app);
  map[pendingKey(guildId, userId)] = record;
  app.store.setPath(PENDING_KEY, map);
  return record;
}

function clearPending(app, guildId, userId) {
  const map = pendingMap(app);
  const key = pendingKey(guildId, userId);
  if (!(key in map)) return false;
  delete map[key];
  app.store.setPath(PENDING_KEY, map);
  return true;
}

function pendingCount(app) {
  return Object.keys(pendingMap(app)).length;
}

// ----- allowlist + trust -----

function isAllowed(app, member, config = cfg(app)) {
  if (!member) return false;
  const id = String(member.id);
  if (config.allowUsers.includes(id)) return true;
  if (isTrusted(app, member)) return true;
  if (!config.allowRoles.length) return false;
  const cacheRoles = member.roles?.cache;
  if (!cacheRoles || typeof cacheRoles.keys !== 'function') return false;
  for (const roleId of cacheRoles.keys()) {
    if (config.allowRoles.includes(String(roleId))) return true;
  }
  return false;
}

function hasVerifiedRole(app, member, config = cfg(app)) {
  if (!member || !config.verifiedRoleId) return false;
  return Boolean(member.roles?.cache?.has?.(config.verifiedRoleId));
}

/**
 * Does this member still have to pass the gate?
 * @returns {boolean}
 */
function needsVerification(app, member, config = cfg(app)) {
  if (!config.enabled) return false;
  if (!member || member.user?.bot) return false;
  if (isAllowed(app, member, config)) return false;
  if (config.verifiedRoleId) return !hasVerifiedRole(app, member, config);
  return Boolean(member.guild && getPending(app, member.guild.id, member.id));
}

// ----- cards -----

function panelLines(config) {
  const lines = [
    'Press the button below to verify and join the server.',
    `Verification method: ${MODE_LABEL[config.mode] || MODE_LABEL.button}.`,
    `You have ${config.timeoutMinutes} minutes before you are ${config.timeoutAction === 'kick' ? 'kicked' : 'removed'}.`,
  ];
  if (config.mode === 'passcode') lines.push('Your code is in the direct message you received.');
  return lines;
}

function panelButton(config) {
  if (config.mode === 'captcha') {
    return new ButtonBuilder().setCustomId('verify:captcha').setLabel('Captcha').setStyle(ButtonStyle.Primary);
  }
  if (config.mode === 'passcode') {
    return new ButtonBuilder().setCustomId('verify:passcode').setLabel('Passcode').setStyle(ButtonStyle.Primary);
  }
  return new ButtonBuilder().setCustomId('verify:confirm').setLabel('Confirm').setStyle(ButtonStyle.Success);
}

function panelPayload(config) {
  return {
    embeds: [securityCard({ title: 'Verification', lines: panelLines(config) })],
    components: [new ActionRowBuilder().addComponents(panelButton(config))],
    allowedMentions: { parse: [] },
  };
}

/** Send (or refresh) the persistent verification panel in the verify room. */
async function sendPanel(app, channel) {
  if (!channel || typeof channel.send !== 'function') throw new Error('channel not found');
  const config = cfg(app);
  const sent = await channel.send(panelPayload(config));
  if (sent?.id) {
    app.store.setPath(PANEL_KEY, { channelId: channel.id, messageId: sent.id, at: Date.now() });
  }
  return sent;
}

// ----- role helpers -----

async function grantVerified(app, member, config, { reason = 'Verification passed' } = {}) {
  if (!member || !config.verifiedRoleId) return false;
  try {
    if (!member.roles?.cache?.has?.(config.verifiedRoleId)) {
      await member.roles.add(config.verifiedRoleId, reason);
    }
  } catch (err) {
    warn('security', `could not grant the verified role to ${member.id}`, err);
    return false;
  }
  if (config.unverifiedRoleId && member.roles?.cache?.has?.(config.unverifiedRoleId)) {
    try {
      await member.roles.remove(config.unverifiedRoleId, reason);
    } catch (err) {
      warn('security', `could not remove the unverified role from ${member.id}`, err);
    }
  }
  return true;
}

async function applyUnverified(app, member, config) {
  if (!config.unverifiedRoleId || !member) return false;
  try {
    if (!member.roles?.cache?.has?.(config.unverifiedRoleId)) {
      await member.roles.add(config.unverifiedRoleId, 'Verification: waiting for the member');
    }
    return true;
  } catch (err) {
    warn('security', `could not add the unverified role to ${member.id}`, err);
    return false;
  }
}

// ----- replies -----

async function replyCard(interaction, { title, lines, color = COLORS.neutral, files = null, components = null }) {
  const payload = { embeds: [securityCard({ title, lines, color })], flags: MessageFlags.Ephemeral };
  if (files) payload.files = files;
  if (components) payload.components = components;
  try {
    if (typeof interaction.reply === 'function' && !interaction.replied) return await interaction.reply(payload);
  } catch (err) {
    warn('security', 'verification reply failed', err);
  }
  try {
    if (typeof interaction.followUp === 'function') return await interaction.followUp(payload);
  } catch (err) {
    warn('security', 'verification follow-up failed', err);
  }
  return null;
}

// ----- the gate itself -----

/**
 * Called on every join. Returns {gated, skipped, verified}.
 */
async function onJoin(app, member) {
  const config = cfg(app);
  if (!config.enabled || !member?.guild) return { gated: false };
  if (member.user?.bot) return { gated: false, skipped: true };
  if (isAllowed(app, member, config)) {
    await grantVerified(app, member, config, { reason: 'Verification: allowlist' });
    return { gated: false, skipped: true };
  }
  if (hasVerifiedRole(app, member, config)) return { gated: false, verified: true };

  const now = Date.now();
  const record = {
    joinedAt: now,
    deadline: now + config.timeoutMinutes * 60 * 1000,
    attempts: 0,
    mode: config.mode,
  };
  setPending(app, member.guild.id, member.id, record);
  await applyUnverified(app, member, config);
  await announce(app, member, config);

  await securityEvent(app, {
    title: 'verification started',
    lines: [
      { name: 'Member', value: `<@${member.id}> (${member.id})` },
      { name: 'Method', value: MODE_LABEL[config.mode] || config.mode },
      {
        name: 'Deadline',
        value: `${config.timeoutMinutes} minutes, then ${config.timeoutAction === 'kick' ? 'kick' : 'leave unverified'}`,
      },
      { name: 'Room', value: config.channelId ? `<#${config.channelId}>` : 'Not set' },
    ],
  });
  return { gated: true, deadline: record.deadline };
}

async function announce(app, member, config) {
  if (config.noticeInChannel && config.channelId) {
    try {
      const channel =
        app.client.channels.cache.get(config.channelId) ||
        (await app.client.channels.fetch(config.channelId).catch(() => null));
      if (channel && typeof channel.send === 'function') {
        await channel.send({
          embeds: [
            securityCard({
              title: 'New member',
              lines: [`<@${member.id}> has ${config.timeoutMinutes} minutes to verify.`, ...panelLines(config)],
            }),
          ],
          components: [new ActionRowBuilder().addComponents(panelButton(config))],
          allowedMentions: { users: [member.id] },
        });
      }
    } catch (err) {
      warn('security', 'could not post the verification notice', err);
    }
  }
  if (config.dm) {
    try {
      const dm = await member.user?.createDM?.().catch(() => null);
      if (dm && typeof dm.send === 'function') {
        const lines = [
          `Welcome to **${member.guild.name}**.`,
          `Before you join you need to verify: ${MODE_LABEL[config.mode] || config.mode}.`,
          config.channelId ? `Go to <#${config.channelId}> and press the button.` : 'Press the button in the verification room.',
          `You have ${config.timeoutMinutes} minutes.`,
        ];
        if (config.mode === 'passcode' && config.passcode) lines.push(`Passcode: \`${config.passcode}\``);
        await dm.send({ embeds: [securityCard({ title: 'Verification', lines })], allowedMentions: { parse: [] } });
      }
    } catch (err) {
      warn('security', 'could not DM the verification instructions', err);
    }
  }
}

/**
 * Grant the verified role and close the pending record.
 */
async function pass(app, interaction, { via = 'button' } = {}) {
  const config = cfg(app);
  const member = interaction.member;
  if (!config.enabled) {
    await replyCard(interaction, { title: 'Verification is off', lines: ['Verification is not running right now.'], color: COLORS.warning });
    return false;
  }
  if (!member) {
    await replyCard(interaction, {
      title: 'Member not found',
      lines: ['I could not find your record in the server.'],
      color: COLORS.error,
    });
    return false;
  }
  if (hasVerifiedRole(app, member, config)) {
    clearPending(app, member.guild.id, member.id);
    await replyCard(interaction, { title: 'Already verified', lines: ['You are already verified.'], color: COLORS.success });
    return true;
  }
  const granted = await grantVerified(app, member, config, { reason: `Verification passed (${via})` });
  clearPending(app, member.guild.id, member.id);
  codes.delete(pendingKey(member.guild.id, member.id));
  await securityEvent(app, {
    title: 'verification passed',
    lines: [
      { name: 'Member', value: `<@${member.id}> (${member.id})` },
      { name: 'Method', value: MODE_LABEL[via] || via },
      { name: 'Role', value: config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : 'No role set' },
      {
        name: 'Result',
        value: granted ? 'Verified role granted' : 'Verified without a role (the verified role is not set or sits above the bot)',
      },
    ],
    color: COLORS.success,
  });
  await replyCard(interaction, {
    title: 'Verified',
    lines: ['You are verified now. Welcome in.'],
    color: COLORS.success,
  });
  return true;
}

/**
 * Wrong answer: count it, punish when the attempts run out.
 */
async function failAttempt(app, interaction, reason) {
  const config = cfg(app);
  const member = interaction.member;
  if (!member) return false;
  const guildId = member.guild.id;
  const record = getPending(app, guildId, member.id) || {
    joinedAt: Date.now(),
    deadline: Date.now() + config.timeoutMinutes * 60 * 1000,
    attempts: 0,
  };
  record.attempts = Number(record.attempts || 0) + 1;
  setPending(app, guildId, member.id, record);
  if (record.attempts >= config.maxAttempts) {
    await punish(app, member, `Verification: ${record.attempts} failed attempts (${reason})`, config);
    clearPending(app, guildId, member.id);
    await replyCard(interaction, {
      title: 'Out of attempts',
      lines: [
        `Attempts: ${record.attempts} of ${config.maxAttempts}.`,
        config.timeoutAction === 'kick' ? 'You were kicked from the server.' : 'Your access was removed.',
      ],
      color: COLORS.error,
    });
    return true;
  }
  await replyCard(interaction, {
    title: 'Wrong answer',
    lines: ['That answer is not right.', `${config.maxAttempts - record.attempts} attempts left of ${config.maxAttempts}.`],
    color: COLORS.warning,
  });
  return false;
}

/**
 * Kick (or just leave) an unverified member.
 */
async function punish(app, member, reason, config = cfg(app)) {
  if (!member) return false;
  if (isAllowed(app, member, config)) return false;
  if (config.timeoutAction !== 'kick') {
    await securityEvent(app, {
      title: 'verification timed out',
      lines: [
        { name: 'Member', value: `<@${member.id}> (${member.id})` },
        { name: 'Action', value: 'Member left unverified (no kick)' },
        { name: 'Reason', value: reason },
      ],
      color: COLORS.warning,
    });
    return true;
  }
  try {
    await member.kick(reason);
  } catch (err) {
    warn('security', `could not kick unverified member ${member.id}`, err);
    await securityEvent(app, {
      title: 'verification timeout failed',
      lines: [
        { name: 'Member', value: `<@${member.id}> (${member.id})` },
        { name: 'Reason', value: reason },
        { name: 'Error', value: 'The bot cannot kick the member (permissions or role order)' },
      ],
      color: COLORS.error,
    });
    return false;
  }
  await securityEvent(app, {
    title: 'verification timed out',
    lines: [
      { name: 'Member', value: `<@${member.id}> (${member.id})` },
      { name: 'Action', value: 'Kick' },
      { name: 'Reason', value: reason },
    ],
    color: COLORS.error,
  });
  return true;
}

// ----- interactions -----

function captchaModal() {
  return new ModalBuilder()
    .setCustomId('verify:modal')
    .setTitle('Captcha code')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('code')
          .setLabel('Type the code in the image')
          .setStyle(TextInputStyle.Short)
          .setMinLength(4)
          .setMaxLength(8)
          .setRequired(true),
      ),
    );
}

function passcodeModal() {
  return new ModalBuilder()
    .setCustomId('verify:modal')
    .setTitle('Passcode')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('code')
          .setLabel('Type the passcode')
          .setStyle(TextInputStyle.Short)
          .setMinLength(3)
          .setMaxLength(64)
          .setRequired(true),
      ),
    );
}

async function issueCaptcha(app, interaction) {
  const member = interaction.member;
  if (!member) return replyCard(interaction, { title: 'Member not found', lines: ['Try again.'], color: COLORS.error });
  const code = randomCode(5);
  codes.set(pendingKey(member.guild.id, member.id), { code, at: Date.now() });
  const png = renderCaptcha(code);
  const files = png ? [new AttachmentBuilder(png, { name: 'captcha.png' })] : null;
  const lines = ['Type the code from the image exactly (case does not matter).'];
  if (!png) lines.push(`Your code: \`${code}\``);
  const openButton = new ButtonBuilder()
    .setCustomId('verify:captcha-open')
    .setLabel('Type the code')
    .setStyle(ButtonStyle.Primary);
  await replyCard(interaction, {
    title: 'Captcha',
    lines,
    files,
    components: [new ActionRowBuilder().addComponents(openButton)],
  });
  return true;
}

/**
 * All button/modal interactions owned by the security suite.
 * Returns true when the interaction was handled.
 */
async function handleInteraction(app, interaction) {
  const id = String(interaction.customId || '');
  if (!id.startsWith('verify:')) return false;
  const config = cfg(app);
  const member = interaction.member;

  if (id === 'verify:confirm') {
    if (!config.enabled) {
      await replyCard(interaction, { title: 'Verification is off', lines: ['Verification is not running.'], color: COLORS.warning });
      return true;
    }
    if (config.mode !== 'button') {
      await replyCard(interaction, {
        title: 'Different verification method',
        lines: [`Required method: ${MODE_LABEL[config.mode]}. Use the button for it.`],
        color: COLORS.warning,
      });
      return true;
    }
    await pass(app, interaction, { via: 'button' });
    return true;
  }

  if (id === 'verify:captcha') {
    if (config.mode !== 'captcha') {
      await replyCard(interaction, {
        title: 'Different verification method',
        lines: [`Required method: ${MODE_LABEL[config.mode]}.`],
        color: COLORS.warning,
      });
      return true;
    }
    await issueCaptcha(app, interaction);
    return true;
  }

  if (id === 'verify:captcha-open') {
    if (typeof interaction.showModal !== 'function') return true;
    await interaction.showModal(captchaModal());
    return true;
  }

  if (id === 'verify:passcode') {
    if (config.mode !== 'passcode') {
      await replyCard(interaction, {
        title: 'Different verification method',
        lines: [`Required method: ${MODE_LABEL[config.mode]}.`],
        color: COLORS.warning,
      });
      return true;
    }
    if (!config.passcode) {
      await replyCard(interaction, {
        title: 'No passcode',
        lines: ['No passcode is set. Ask an admin.'],
        color: COLORS.error,
      });
      return true;
    }
    if (typeof interaction.showModal !== 'function') return true;
    await interaction.showModal(passcodeModal());
    return true;
  }

  if (id === 'verify:modal') {
    if (!member) return true;
    const answer = String(interaction.fields?.getTextInputValue?.('code') || '').trim();
    if (!answer) {
      await failAttempt(app, interaction, 'empty answer');
      return true;
    }
    if (config.mode === 'captcha') {
      const stored = codes.get(pendingKey(member.guild.id, member.id));
      const expected = stored?.code || '';
      if (expected && answer.toUpperCase() === expected.toUpperCase()) {
        codes.delete(pendingKey(member.guild.id, member.id));
        await pass(app, interaction, { via: 'captcha' });
      } else {
        await failAttempt(app, interaction, 'wrong captcha');
      }
      return true;
    }
    if (config.mode === 'passcode') {
      if (answer === config.passcode) await pass(app, interaction, { via: 'passcode' });
      else await failAttempt(app, interaction, 'wrong passcode');
      return true;
    }
    await replyCard(interaction, { title: 'No verification needed', lines: ['The current method does not need a code.'] });
    return true;
  }

  return false;
}

// ----- message gate -----

async function handleMessage(app, message) {
  const config = cfg(app);
  if (!config.enabled) return false;
  if (!message?.guild || !message.author || message.author.bot) return false;
  const member = message.member;
  if (!member) return false;
  if (isAllowed(app, member, config)) return false;
  if (hasVerifiedRole(app, member, config)) return false;
  if (config.channelId && String(message.channelId) === String(config.channelId)) return false;

  try {
    await message.delete();
  } catch (err) {
    warn('security', `could not delete an unverified member's message ${message.id}`, err);
  }
  const key = pendingKey(message.guild.id, member.id);
  const last = notices.get(key) || 0;
  if (Date.now() - last > NOTICE_EVERY_MS) {
    notices.set(key, Date.now());
    const where = config.channelId ? `<#${config.channelId}>` : 'the verification room';
    try {
      await message.channel.send({
        embeds: [
          securityCard({
            title: 'Verify first',
            lines: [`<@${member.id}> needs to verify in ${where} before talking.`],
            color: COLORS.warning,
          }),
        ],
        allowedMentions: { users: [member.id] },
      });
    } catch (err) {
      warn('security', 'could not send the unverified notice', err);
    }
  }
  return true;
}

// ----- timeout sweep -----

/**
 * Enforce deadlines. Exposed with an injectable clock so tests are not sleepy.
 * @returns {Promise<number>} how many members were acted on
 */
async function sweep(app, now = Date.now()) {
  const map = pendingMap(app);
  const entries = Object.entries(map);
  if (!entries.length) return 0;
  const config = cfg(app);
  let acted = 0;
  for (const [key, record] of entries) {
    if (!record || Number(record.deadline || 0) > now) continue;
    const [guildId, userId] = key.split(':');
    const guild = app.client.guilds?.cache?.get?.(guildId);
    if (!guild) {
      clearPending(app, guildId, userId);
      continue;
    }
    const member = await guild.members?.fetch?.(userId).catch(() => null);
    if (!member) {
      clearPending(app, guildId, userId);
      continue;
    }
    if (isAllowed(app, member, config) || hasVerifiedRole(app, member, config)) {
      clearPending(app, guildId, userId);
      continue;
    }
    await punish(app, member, `Verification timeout (${config.timeoutMinutes}m)`, config);
    clearPending(app, guildId, userId);
    acted += 1;
  }
  return acted;
}

function start(app, { intervalMs = 30_000 } = {}) {
  if (sweepTimer) return sweepTimer;
  sweepTimer = setInterval(() => {
    sweep(app).catch((err) => warn('security', 'verification sweep failed', err));
  }, intervalMs);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  app.timers?.push?.(sweepTimer);
  return sweepTimer;
}

function stop() {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

function _resetState() {
  codes.clear();
  notices.clear();
}

module.exports = {
  MODES,
  MODE_LABEL,
  DEFAULTS,
  CFG_KEY,
  PENDING_KEY,
  PANEL_KEY,
  cfg,
  setConfig,
  getPending,
  setPending,
  clearPending,
  pendingCount,
  isAllowed,
  hasVerifiedRole,
  needsVerification,
  panelPayload,
  sendPanel,
  onJoin,
  pass,
  punish,
  handleInteraction,
  handleMessage,
  sweep,
  start,
  stop,
  _resetState,
  _codes: codes,
};
