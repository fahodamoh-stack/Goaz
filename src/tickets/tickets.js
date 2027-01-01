'use strict';

const { randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  OverwriteType,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { label } = require('../ui/fieldEmoji');
const { card, statRow, detailRow, buttonRow } = require('../ui/cardMessage');
const { formatStamp } = require('../utils/arabicTime');
const { arabicDuration } = require('../utils/arabicDuration');
const { sendLog, logEmbed } = require('../logs/logger');
const { sendDm, sendTicketDm, formatOpenFor } = require('../moderation/dmEmbeds');
const { isTicketStaff, hasRole } = require('../utils/permissions');
const { warn } = require('../utils/errors');
const { applicationEmoji } = require('../utils/emoji');
const { parsePartnerInvite, REASONS: PARTNER_LINK_REASONS } = require('./partnerLink');
const {
  TICKET_SCHEMA_VERSION,
  TICKET_PRIORITIES,
  isPriority,
  canTransition,
  transition,
  createTicketRecord,
  planTicketMigration,
} = require('./model');
const ticketStats = require('./stats');
const {
  hasType,
  typeLabel: typeLabelOf,
  typeNameEn,
  channelPrefix,
  staffRoleFor: staffRoleOf,
  staffRolesFor: staffRolesOf,
  displayRoleFor,
  hasExtendedControls,
  panelTypeKeys,
  getType,
} = require('./types');

const TICKET_PERMS = ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'];

function slug(text) {
  return (
    String(text || 'user')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20) || 'user'
  );
}

// Panel fingerprint used to decide whether the saved message needs an edit.
// The option description is part of the identity: a changed description must
// re-render the panel even when labels/values/emojis stay the same.
function signature(rows) {
  // The menu sits inside the card's action row, so the fingerprint walks the
  // whole tree: a nested select whose options changed must still count as a
  // change, or the saved panel would never be edited.
  const flat = [];
  const walk = (node) => {
    const json = node && typeof node.toJSON === 'function' ? node.toJSON() : node;
    if (!json || typeof json !== 'object') return;
    if (json.custom_id || Array.isArray(json.options)) {
      flat.push({
        id: json.custom_id || null,
        options: (json.options || []).map((o) => [o.label, o.value, o.description || null, o.emoji?.id || null]),
      });
    } else if (typeof json.content === 'string') {
      flat.push({ text: json.content });
    }
    for (const child of json.components || []) walk(child);
  };
  for (const row of rows || []) walk(row);
  return JSON.stringify(flat);
}

// Whole-message fingerprint: the components *and* the card body. A restyled
// panel or a changed section list must reach the saved message, not only a
// changed select menu.
function payloadSignature(payload) {
  const embeds = (payload?.embeds || []).map((e) => (typeof e?.toJSON === 'function' ? e.toJSON() : e?.data || e));
  return JSON.stringify({ components: signature(payload?.components), embeds });
}

// The banner he sent, shipped with the build as a real file. It sits inside the
// card itself (a media gallery item on the attachment), never a hotlink and
// never a separate message, and it is never scaled down to a thumbnail.
const BANNER_FILE = 'glory-banner.jpg';
const BANNER_PATH = path.join(__dirname, '..', '..', 'assets', BANNER_FILE);

function banner() {
  try {
    const data = fs.readFileSync(BANNER_PATH);
    return {
      file: new AttachmentBuilder(data, { name: BANNER_FILE }),
      gallery: new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(`attachment://${BANNER_FILE}`),
      ),
    };
  } catch (err) {
    warn('tickets', 'banner asset missing, card posted without it', err);
    return null;
  }
}

// One line per ticket type for the panel body: its emoji from his set (or the
// Unicode fallback resolved in panelOptions), the label, and the type's own
// description. Exported for the test.
function panelTypeLines(options = []) {
  return options.map((option) => {
    const emoji = option && option.emoji ? `${option.emoji} ` : '';
    const labelText = option && option.label ? `**${option.label}**` : '';
    const description = option && option.description ? ` · ${option.description}` : '';
    return `${emoji}${labelText}${description}`;
  });
}

class Tickets {
  constructor(app) {
    this.app = app;
    this.deleteTimers = new Map();
    this.expireTimers = new Map();
    this.reminderTimers = new Map();
    this.pendingOpens = new Set();
    this.closing = new Set();
    this.migration = this.migrateRecords();
    this.prunedRatings = this.pruneRatingTokens();
  }

  get records() {
    return this.app.store.collection('tickets');
  }

  get(channelId) {
    return this.records.get(channelId);
  }

  // Upgrade legacy (versionless) ticket records to the current schema once.
  // The file backup is taken before any record is mutated, and a second run
  // is a no-op with no extra backup.
  migrateRecords() {
    const collection = this.records;
    const current = collection.all();
    const fallbackGuild = this.app.settings?.guildId || null;
    const plan = planTicketMigration(current, { now: Date.now(), guildId: fallbackGuild });
    const result = { changed: plan.changed, total: plan.total, backup: null };
    if (!plan.changed) return result;
    try {
      result.backup =
        typeof this.app.store.backupNow === 'function' ? this.app.store.backupNow('pre-ticket-migration') : null;
    } catch (err) {
      warn('tickets', 'pre-migration backup failed', err);
    }
    for (const [id, record] of Object.entries(plan.records)) {
      if (record !== current[id]) collection.set(id, record);
    }
    console.log(
      `[tickets] migrated ${plan.changed} record(s) to schema v${TICKET_SCHEMA_VERSION}${result.backup ? ` (backup: ${require('path').basename(result.backup)})` : ''}`,
    );
    return result;
  }

  // Pending rating links older than their expiry are dropped at startup.
  pruneRatingTokens(now = Date.now()) {
    const collection = this.app.store.collection('ticketRatings');
    let removed = 0;
    for (const [token, pending] of collection.entries()) {
      if (!pending || typeof pending !== 'object' || !Number(pending.expiresAt) || Number(pending.expiresAt) <= now) {
        collection.delete(token);
        removed += 1;
      }
    }
    return removed;
  }

  // ---------- ticket blacklist ----------
  blacklistAll(guildId) {
    const list = this.app.store.getPath(`ticketBlacklist.${guildId}`, {});
    return list && typeof list === 'object' && !Array.isArray(list) ? list : {};
  }

  blacklistEntry(guildId, userId) {
    const entry = this.blacklistAll(guildId)[userId];
    return entry && typeof entry === 'object' ? entry : null;
  }

  isBlacklisted(guildId, userId) {
    return Boolean(guildId && userId && this.blacklistEntry(guildId, userId));
  }

  blacklistAdd(guildId, userId, { by = null, reason = '', at = Date.now() } = {}) {
    if (!guildId || !userId) return null;
    const entry = { by: by || null, at, reason: String(reason || '').slice(0, 200) };
    this.app.store.setPath(`ticketBlacklist.${guildId}.${userId}`, entry);
    return entry;
  }

  blacklistRemove(guildId, userId) {
    if (!guildId || !userId || !this.isBlacklisted(guildId, userId)) return false;
    this.app.store.deletePath(`ticketBlacklist.${guildId}.${userId}`);
    return true;
  }

  blacklistList(guildId) {
    return Object.entries(this.blacklistAll(guildId)).map(([userId, entry]) => ({ userId, ...(entry || {}) }));
  }

  typeLabel(type) {
    return typeLabelOf(this.app, type);
  }

  // ---------- panel ----------
  // Select options carry the owner-chosen application emojis from
  // config.emojis.<emojiKey>, resolved at render time. An id that cannot be
  // resolved (deleted emoji, wrong server) is omitted instead of being sent
  // raw, so an invalid id can no longer break the panel with
  // 50035 COMPONENT_INVALID_EMOJI. The Staff option only exists while
  // settings.staffApplicationsOpen is on (R4); stale clients that still hold
  // the old panel are refused in open().
  //
  // The owner picks these ids himself, so a configured id is used as given —
  // including one that another config entry also uses. Only an id that does not
  // resolve at all is dropped.
  async panelOptions() {
    const options = [];
    for (const type of panelTypeKeys()) {
      const def = getType(type);
      if (!def) continue;
      if (type === 'staff' && !this.app.settings.staffApplicationsOpen) continue;
      // Type names stay in his English wording (with their emoji in front);
      // the description line under each option stays Arabic.
      const option = { label: typeNameEn(type), value: type, description: def.description };
      const emojiRef = def.emojiKey ? this.app.config.emojis?.[def.emojiKey] : null;
      // The bot's emoji set is its application emojis, not a guild's. The id is
      // confirmed against that set (by id, or by name when the config names
      // one); an emoji the set does not hold is left out, never sent as a raw
      // id or a Unicode stand-in.
      const emoji = emojiRef ? applicationEmoji(this.app.client, emojiRef) : null;
      if (emoji) option.emoji = emoji;
      // Only the server's own custom emoji belong on this menu. A type with no
      // configured emoji, or an id that no longer resolves, gets no emoji at
      // all rather than a Unicode stand-in.
      options.push(option);
    }
    return options;
  }

  // One button per type, five to a row; a sixth type starts a second row of the
  // same shape rather than falling back to a menu.
  // The panel's type strip is one select menu, not buttons: his call, and the
  // custom id stays `ticket:select` so an existing panel is edited in place
  // instead of reposted, and ticket creation keeps working unchanged.
  panelRows(options = []) {
    if (!options.length) return [];
    const menu = new StringSelectMenuBuilder()
      .setCustomId('ticket:select')
      .setPlaceholder('Choose a ticket type')
      .addOptions(
        options.slice(0, 25).map((opt) => {
          const option = { label: String(opt.label).slice(0, 100), value: String(opt.value) };
          // panelOptions already resolved this against the application emoji
          // set, so it is the parsed object a select option wants.
          if (opt.emoji && typeof opt.emoji === 'object' && opt.emoji.id && opt.emoji.name) {
            option.emoji = { name: opt.emoji.name, id: opt.emoji.id, animated: Boolean(opt.emoji.animated) };
          } else if (typeof opt.emoji === 'string') {
            const match = opt.emoji.match(/^<(a?):([^:]+):(\d+)>$/);
            if (match) option.emoji = { name: match[2], id: match[3], animated: Boolean(match[1]) };
          }
          if (opt.description) option.description = String(opt.description).slice(0, 100);
          return option;
        }),
      );
    return [new ActionRowBuilder().addComponents(menu)];
  }

  async panelComponents(options = null) {
    const opts = options || (await this.panelOptions());
    return this.panelRows(opts);
  }

  async panelPayload() {
    // The same card language as everything else: a title with the bot's emoji,
    // then one row per ticket type the member can open, then the picker.
    const opts = await this.panelOptions();
    const guild = this.app.client?.guilds?.cache?.get(this.app.guildId) || null;
    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    const art = banner();
    if (art) container.addMediaGalleryComponents(art.gallery);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`## ${label(guild, 'ticket', 'Tickets')}`),
    );
    for (const opt of opts.slice(0, 10)) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
      container.addSectionComponents(statRow(String(opt.label), 'Available', { guild, field: 'ticket' }));
    }
    for (const row of this.panelRows(opts)) container.addActionRowComponents(row);
    const payload = {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      allowedMentions: { parse: [] },
    };
    if (art) payload.files = [art.file];
    return payload;
  }

  // Manual .tct: delete the previous panel (if any), send a new one, remember it.
  async sendPanel(channel) {
    // One panel, always. If a panel already exists in this channel it is
    // edited in place; extras left by earlier runs are deleted, so a re-run can
    // never stack a second card.
    const { store } = this.app;
    const wanted = await this.panelPayload();
    const signatureNow = payloadSignature(wanted);

    const isPanel = (message) => {
      if (!message || message.author?.id !== this.app.client?.user?.id) return false;
      try {
        return payloadSignature({ components: message.components, embeds: message.embeds }) === signatureNow;
      } catch (_) {
        return false;
      }
    };

    let existing = null;
    const savedId = store.getPath('messages.ticketPanel');
    if (savedId) {
      existing = await channel.messages.fetch(savedId).catch(() => null);
      if (existing && existing.author?.id !== this.app.client?.user?.id) existing = null;
    }

    // Sweep the channel for older panels (same shape) and remove all but one.
    let found = [];
    if (typeof channel.messages?.fetch === 'function') {
      const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
      if (recent) {
        found = [...recent.values()].filter(isPanel).sort((a, b) => b.createdTimestamp - a.createdTimestamp);
      }
    }
    if (!existing && found.length) existing = found[0];
    for (const message of found) {
      if (existing && message.id === existing.id) continue;
      await message.delete().catch(() => {});
    }

    if (existing) {
      const edit = { components: wanted.components };
      if (wanted.embeds && wanted.embeds.length) edit.embeds = wanted.embeds;
      if (wanted.files && wanted.files.length) edit.files = wanted.files;
      const edited = await existing.edit(edit).catch(() => null);
      if (edited) {
        store.setPath('messages.ticketPanel', existing.id);
        store.setPath('messages.ticketPanelChannel', channel.id);
        return edited;
      }
    }

    const sent = await channel.send(wanted);
    store.setPath('messages.ticketPanel', sent.id);
    store.setPath('messages.ticketPanelChannel', channel.id);
    return sent;
  }

  // Repost the saved panel: delete old message, send a fresh one, save new IDs.
  async repostPanel() {
    const { store, client } = this.app;
    const oldId = store.getPath('messages.ticketPanel');
    const oldCh = store.getPath('messages.ticketPanelChannel') || this.app.config.channels.ticketPanel;
    if (!oldId || !oldCh) {
      console.log('[tickets] no saved ticket panel; not sending a new one (use .tct)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(oldCh) || (await client.channels.fetch(oldCh));
      const sent = await channel.send(await this.panelPayload());
      try {
        const old = await channel.messages.fetch(oldId).catch(() => null);
        if (old) await old.delete();
      } catch (_) {
        /* old panel already gone */
      }
      store.setPath('messages.ticketPanel', sent.id);
      store.setPath('messages.ticketPanelChannel', channel.id);
      return 'reposted';
    } catch (err) {
      warn('tickets', `saved ticket panel ${oldId} could not be reposted`, err);
      return 'missing';
    }
  }

  // Startup / hourly: update the saved panel in place. It never re-sends, so a
  // refresh costs one edit call instead of send + fetch + delete.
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
      const wanted = await this.panelPayload();
      const current = { components: message.components, embeds: message.embeds };
      if (payloadSignature(current) !== payloadSignature(wanted)) {
        const edit = { components: wanted.components };
        if (wanted.embeds && wanted.embeds.length) edit.embeds = wanted.embeds;
        // The card carries attachment://tic.png, so the file is re-sent with it.
        if (wanted.files && wanted.files.length) edit.files = wanted.files;
        await message.edit(edit);
        console.log('[tickets] ticket panel updated');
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
    return staffRoleOf(this.app, type);
  }

  // Every visibility/ping role for a ticket type (config roleIds + fallback),
  // e.g. support -> [Support], staff -> [admin role, staff role].
  staffRolesFor(type) {
    return staffRolesOf(this.app, type);
  }

  // The role shown (and pinged) as Support Team inside support tickets.
  supportTeamRoleId(type) {
    return displayRoleFor(this.app, type);
  }

  // A configured role id can outlive the role itself (deleted role, or an id
  // that belongs to another server): mentioning it renders as "@unknown-role"
  // in Discord, so only roles that still exist in the guild are mentioned.
  // An uncached guild cannot be verified, so the mention is kept as-is.
  roleExists(guild, roleId) {
    if (!roleId) return false;
    if (guild?.roles?.cache && !guild.roles.cache.has(roleId)) return false;
    return true;
  }

  buttons(record) {
    const mk = (id, label, style, disabled = false) =>
      new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
    const row = new ActionRowBuilder();
    row.addComponents(mk('ticket:close', 'Close', ButtonStyle.Danger));
    row.addComponents(
      mk('ticket:claim', record.claimedBy ? 'Claimed' : 'Claim', ButtonStyle.Success, Boolean(record.claimedBy)),
    );
    if (hasExtendedControls(record.type)) {
      row.addComponents(mk('ticket:add', 'Add member', ButtonStyle.Secondary));
      row.addComponents(mk('ticket:remove', 'Remove member', ButtonStyle.Secondary));
      row.addComponents(mk('ticket:escalate', 'Escalate', ButtonStyle.Primary, Boolean(record.escalated)));
      const row2 = new ActionRowBuilder().addComponents(
        mk('ticket:rename', 'Rename', ButtonStyle.Secondary),
        mk('ticket:transcript', 'Transcript', ButtonStyle.Secondary),
      );
      return [row, row2];
    }
    return [row];
  }

  // The card's one button row: claim, close, add a member, the transcript. The
  // handlers behind these ids are the same ones the commands use, so the
  // permission rules are identical: claim is staff, close is the owner or the
  // support team, the transcript is staff.
  cardButtons(record) {
    // Each button carries the bot's own application emoji, taken from the same
    // config keys temp voice uses (tvClaim, tvClose, userGroup, comment). An
    // emoji the set does not hold is simply left off the button.
    const emoji = (key) => applicationEmoji(this.app.client, this.app.config.emojis?.[key]);
    const mk = (id, label, style, emojiKey, disabled = false) => {
      const button = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
      const art = emojiKey ? emoji(emojiKey) : null;
      if (art) button.setEmoji(art);
      return button;
    };
    const buttons = [];
    // A claimed ticket loses its claim button: the staff row already names who
    // has it, so the row is three buttons.
    if (!record.claimedBy) buttons.push(mk('ticket:claim', 'Claim', ButtonStyle.Success, 'tvClaim'));
    buttons.push(
      mk('ticket:close', 'Close', ButtonStyle.Danger, 'tvClose'),
      mk('ticket:add', 'Add member', ButtonStyle.Secondary, 'userGroup'),
      mk('ticket:transcript', 'Transcript', ButtonStyle.Secondary, 'comment'),
    );
    return new ActionRowBuilder().addComponents(...buttons);
  }

  // Inside the ticket: one row per fact - number, opener, type, who has it, when
  // it opened - each with the bot's own emoji, then the Glory banner, then the
  // one button row. No run-on line and no comma chain: a mention gets its own
  // row so it still pings.
  async ticketMessage(record, { mentionLine = '' } = {}) {
    const guild = this.app.client?.guilds?.cache?.get(record.guildId || this.app.guildId) || null;
    const num = record.number ? String(record.number).padStart(4, '0') : record.channelId;
    const typeAr = this.typeLabel(record.type);
    const opened = formatStamp(record.createdAt);
    const claimLabel = label(guild, 'claim', 'Claimed by');

    // The number is the title, so it is not repeated as a row.
    const parts = [
      detailRow(`**${label(guild, 'opener', 'Requester')}** — <@${record.userId}>`),
      statRow(label(guild, 'ticketType', 'Type'), typeAr),
    ];
    if (record.claimedBy) {
      parts.push(detailRow(`**${claimLabel}** — <@${record.claimedBy}>`));
    } else if (mentionLine) {
      // Nobody has it yet: the support team is tagged on this row, so the ping
      // lands inside a labelled row instead of at the end of a sentence.
      parts.push(detailRow(`**${claimLabel}** — ${mentionLine}`));
    } else {
      parts.push(statRow(claimLabel, 'Unclaimed'));
    }
    parts.push(statRow(label(guild, 'openedAt', 'Opened'), opened));

    // A claimed ticket also states what the claim did to access, as its own
    // row, instead of one sentence that runs the two facts together.
    if (record.claimedBy) {
      parts.push(detailRow(`**${label(guild, 'access', 'Access')}** — The support team cannot see this room yet; only a role with the bypass permission and Add User can.`));
    }

    // His order: the picture and the title, the rows, then the buttons at the
    // very bottom. The picture is the opener's banner with their avatar as a
    // circle over it, the same block as every other card.
    const { personBanner } = require('../ui/personBanner');
    const opener = guild?.members?.cache?.get?.(record.userId) || null;
    const face = opener ? await personBanner(opener, { accent: 0x2b2d31, name: 'ticket-banner' }) : null;
    const container = card({
      accent: 0x2b2d31,
      avatar: face ? face.url : null,
      title: label(guild, 'ticket', `Ticket #${num}`),
      parts,
    });
    // One picture only: the member block at the top. The ticket banner is not
    // repeated under the rows.
    container.addActionRowComponents(buttonRow([...this.cardButtons(record).components]));
    const payload = {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      allowedMentions: { parse: [] },
    };
    payload.files = [...((face && face.files) || [])];
    return payload;
  }

  async log(action, record, by, extra = [], files = null) {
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
    const payload = {
      embeds: [logEmbed(`Ticket ${action}`, fields, 0x2b2d31, this.app.client.guilds.cache.get(record.guildId))],
    };
    if (files && files.length) payload.files = files;
    return sendLog(this.app, 'ticketLogs', payload);
  }

  // ---------- auto-delete after the configured lifetime (default 4 hours) ----------
  // Auto-delete is off unless the owner sets a positive number of hours: 0, a
  // negative value or a missing setting all mean "a ticket stays open until
  // someone closes it". No hidden default, no fallback window.
  // @returns {number | null} milliseconds, or null when auto-delete is off
  expireDelayMs() {
    const h = Number(this.app.config.tickets?.autoDeleteAfterHours);
    if (!Number.isFinite(h) || h <= 0) return null;
    return h * 3600 * 1000;
  }

  // Optional inactive reminder sent a bit before auto-delete. Disabled when
  // the value is missing/non-positive or not shorter than the delete window.
  reminderDelayMs() {
    const expiry = this.expireDelayMs();
    if (expiry === null) return null; // no auto-delete, so no reminder before it
    const h = Number(this.app.config.tickets?.reminderAfterHours);
    if (!Number.isFinite(h) || h <= 0) return null;
    const ms = h * 3600 * 1000;
    return ms < expiry ? ms : null;
  }

  lastActivityOf(record) {
    return Number(record.lastActivityAt) || Number(record.createdAt) || Date.now();
  }

  clearReminder(channelId) {
    const timer = this.reminderTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.reminderTimers.delete(channelId);
    }
  }

  clearExpiry(channelId) {
    const timer = this.expireTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.expireTimers.delete(channelId);
    }
    this.clearReminder(channelId);
  }

  clearDeleteTimer(channelId) {
    const timer = this.deleteTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.deleteTimers.delete(channelId);
    }
  }

  async sendReminder(channelId) {
    this.reminderTimers.delete(channelId);
    const record = this.get(channelId);
    // Partner tickets are never auto-deleted, so they never get a reminder
    // either (including ones that were already open at a restart).
    if (!record || record.status !== 'open' || record.type === 'partner') return false;
    const now = Date.now();
    const last = this.lastActivityOf(record);
    if (record.reminderSentAt && Number(record.reminderSentAt) >= last) return false;
    let channel;
    try {
      channel = this.app.client.channels.cache.get(channelId) || (await this.app.client.channels.fetch(channelId));
    } catch {
      channel = null;
    }
    if (!channel) return false;
    const expiryAt = last + this.expireDelayMs();
    const remaining = Math.max(0, expiryAt - now);
    try {
      await channel.send({
        content: `No reply on this ticket for ${formatOpenFor(Math.max(0, now - last))}. It closes automatically in ${formatOpenFor(remaining)} if nobody answers.`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      warn('tickets', 'ticket inactivity reminder failed', err);
    }
    record.reminderSentAt = now;
    this.records.set(record.channelId, record);
    return true;
  }

  // Auto-close counts from the last user/staff message, not from creation.
  // Partner tickets are exempt: they stay open until someone closes them by
  // hand (R6), so no expiry/reminder timer is ever armed for them — including
  // tickets that were open before a restart (restoreExpiryTimers).
  scheduleExpiry(record) {
    if (!record) return null;
    this.clearExpiry(record.channelId);
    if (record.status !== 'open') return null;
    if (record.type === 'partner') return null;
    const now = Date.now();
    const last = this.lastActivityOf(record);
    const windowMs = this.expireDelayMs();
    if (windowMs === null) return null; // auto-delete off: no timer at all
    const delay = last + windowMs - now;
    if (delay <= 0) {
      this.expireTicket(record.channelId).catch((err) => warn('tickets', 'auto-expiry failed', err));
      return null;
    }
    const timer = setTimeout(() => {
      this.expireTimers.delete(record.channelId);
      this.clearReminder(record.channelId);
      this.expireTicket(record.channelId).catch((err) => warn('tickets', 'auto-expiry failed', err));
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.expireTimers.set(record.channelId, timer);
    const reminderMs = this.reminderDelayMs();
    if (reminderMs) {
      const reminderDue = last + reminderMs;
      const expiryAt = last + this.expireDelayMs();
      const alreadySent = record.reminderSentAt && Number(record.reminderSentAt) >= last;
      if (reminderDue < expiryAt && !alreadySent) {
        const reminderIn = reminderDue - now;
        if (reminderIn <= 0) {
          Promise.resolve()
            .then(() => this.sendReminder(record.channelId))
            .catch((err) => warn('tickets', 'ticket inactivity reminder failed', err));
        } else {
          const rtimer = setTimeout(() => {
            this.reminderTimers.delete(record.channelId);
            this.sendReminder(record.channelId).catch((err) =>
              warn('tickets', 'ticket inactivity reminder failed', err),
            );
          }, reminderIn);
          if (typeof rtimer.unref === 'function') rtimer.unref();
          this.reminderTimers.set(record.channelId, rtimer);
        }
      }
    }
    return timer;
  }

  // Re-arm expiry for every still-open ticket (called on startup after cleanup).
  restoreExpiryTimers() {
    for (const [, record] of this.records.entries()) this.scheduleExpiry(record);
  }

  // Re-arm pending deletions for closed tickets after a restart; previously the
  // timer lived only in memory and closed channels were left behind forever.
  restoreDeleteTimers() {
    for (const [, record] of this.records.entries()) {
      if (record.status !== 'closed') continue;
      const cfg = this.app.config.tickets || {};
      const dueAt =
        Number(record.deleteAt) ||
        (cfg.deleteOnClose ? (Number(record.closedAt) || Date.now()) + Number(cfg.deleteDelaySeconds || 0) * 1000 : 0);
      if (!dueAt) continue;
      this.scheduleDelete(record, null, dueAt);
    }
  }

  scheduleDelete(record, channel, dueAt) {
    this.clearDeleteTimer(record.channelId);
    const delay = Math.max(0, Number(dueAt || Date.now()) - Date.now());
    const timer = setTimeout(async () => {
      this.deleteTimers.delete(record.channelId);
      const closedBy = record.closedBy || null;
      try {
        let ch = channel;
        if (!ch) {
          ch =
            this.app.client.channels.cache.get(record.channelId) ||
            (await this.app.client.channels.fetch(record.channelId).catch(() => null));
        }
        if (ch) await ch.delete(closedBy ? `Ticket closed by ${closedBy}` : 'Ticket expired');
        if (canTransition(record.status, 'deleted')) transition(record, 'deleted');
        ticketStats.recordDeleted(this.app, record);
        this.records.delete(record.channelId);
        await this.log('Deleted', record, closedBy);
      } catch (err) {
        warn('tickets', `ticket channel ${record.channelId} could not be deleted`, err);
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.deleteTimers.set(record.channelId, timer);
    return timer;
  }

  // Called for every guild message; keeps a ticket's inactivity clock fresh.
  noteMessage(message) {
    if (!message || !message.channelId) return null;
    const record = this.get(message.channelId);
    if (!record || record.status !== 'open') return null;
    const now = Date.now();
    const member = message.member || null;
    const staff = Boolean(
      member &&
      (isTicketStaff(member, this.app) ||
        this.staffRolesFor(record.type).some((id) => hasRole(member, id)) ||
        this.app.client.guilds.cache.get(record.guildId)?.ownerId === message.author?.id),
    );
    const authorId = message.author?.id;
    const userActivity = authorId === record.userId || (record.added || []).includes(authorId);
    record.lastActivityAt = now;
    record.updatedAt = now;
    record.reminderSentAt = null;
    if (staff) {
      record.lastStaffActivityAt = now;
      if (!record.firstResponseAt && authorId && authorId !== record.userId) {
        record.firstResponseAt = now;
        ticketStats.recordFirstResponse(this.app, record, now - (Number(record.createdAt) || now));
      }
    }
    if (userActivity || !staff) record.lastUserActivityAt = now;
    this.records.set(record.channelId, record);
    this.scheduleExpiry(record);
    return record;
  }

  async expireTicket(channelId) {
    this.expireTimers.delete(channelId);
    const record = this.get(channelId);
    if (!record || record.status !== 'open') return false;
    const cfg = this.app.config.tickets;
    // Never delete on a disabled or non-positive window.
    const hours = Number(cfg.autoDeleteAfterHours);
    if (!Number.isFinite(hours) || hours <= 0) return false;
    record.autoDeleted = true;
    this.records.set(record.channelId, record);

    let channel;
    try {
      channel = this.app.client.channels.cache.get(channelId) || (await this.app.client.channels.fetch(channelId));
    } catch {
      channel = null;
    }
    if (!channel) {
      this.records.delete(channelId);
      return true;
    }
    try {
      await channel.send({
        content: `This ticket has been open for ${arabicDuration(hours * 3600 * 1000)} and is being deleted now.`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      warn('tickets', 'ticket expiry notice failed', err);
    }
    await this.performClose(record, null, channel);
    return true;
  }

  // ---------- flows ----------
  findOpenFor(guild, userId) {
    for (const [channelId, rec] of this.records.entries()) {
      if (rec.userId === userId && rec.status === 'open' && (!rec.guildId || rec.guildId === guild.id)) {
        if (guild.channels.cache.has(channelId)) return rec;
        this.records.delete(channelId); // stale record
      }
    }
    return null;
  }

  // `details` only carries the partner modal answers (members / server link / active).
  async open(interaction, type, details = null) {
    if (!hasType(type)) return interaction.reply({ content: 'Unknown ticket type.', flags: 64 });
    // Staff applications are a toggle (/staff on|off). The panel hides the
    // option while off, but a stale client may still submit it — refuse here
    // so no channel is ever created for a closed application window.
    if (type === 'staff' && !this.app.settings.staffApplicationsOpen) {
      return interaction.reply({ content: 'Staff applications are closed.', flags: 64 });
    }
    const guild = interaction.guild;
    const user = interaction.user;
    const blocked = guild?.id ? this.blacklistEntry(guild.id, user.id) : null;
    if (blocked) {
      const reason = blocked.reason ? ` Reason: ${blocked.reason}` : '';
      return interaction.reply({ content: `You cannot open tickets.${reason}`, flags: 64 });
    }
    const lockKey = `${guild.id}:${user.id}`;
    if (this.pendingOpens.has(lockKey)) {
      return interaction.reply({ content: 'You already have an open ticket.', flags: 64 });
    }
    const existing = this.findOpenFor(guild, user.id);
    if (existing) {
      return interaction.reply({ content: `You already have an open ticket: <#${existing.channelId}>`, flags: 64 });
    }
    // Claim the per-user lock BEFORE the first await; without this two fast
    // menu selections both pass the check and create two channels.
    this.pendingOpens.add(lockKey);
    try {
      return await this.openLocked(interaction, type, details);
    } finally {
      this.pendingOpens.delete(lockKey);
    }
  }

  async openLocked(interaction, type, details) {
    const guild = interaction.guild;
    const user = interaction.user;
    await interaction.deferReply({ flags: 64 });
    // Every configured role for this section can see the channel (R7); a role
    // id that no longer exists in the guild is skipped with a warning instead
    // of failing the whole channel create.
    const staffRoles = this.staffRolesFor(type).filter((id) => {
      const exists = this.roleExists(guild, id);
      if (!exists) warn('tickets', `role ${id} (${type}) does not exist in this server; skipped`);
      return exists;
    });
    // `type` is explicit: without it discord.js guesses from its caches and
    // throws "Supplied parameter is not a cached User or Role" when the
    // member who opened the ticket is not in the member cache.
    const overwrites = [
      { id: guild.id, deny: ['ViewChannel'], type: OverwriteType.Role },
      { id: user.id, allow: TICKET_PERMS, type: OverwriteType.Member },
      { id: this.app.client.user.id, allow: [...TICKET_PERMS, 'ManageChannels'], type: OverwriteType.Member },
    ];
    for (const id of staffRoles) overwrites.push({ id, allow: TICKET_PERMS, type: OverwriteType.Role });
    let channel;
    try {
      channel = await guild.channels.create({
        name: `${channelPrefix(type)}-${slug(user.username)}`,
        type: ChannelType.GuildText,
        parent: this.app.settings.channel('ticketCategory') || undefined,
        topic: `ticket:${user.id}`,
        permissionOverwrites: overwrites,
        reason: `${this.typeLabel(type)} ticket for ${user.id}`,
      });
    } catch (err) {
      warn('tickets', 'ticket channel could not be created', err);
      return interaction.editReply({ content: 'Could not create the ticket room. Tell an admin.' });
    }
    const number = (Number(this.app.store.getPath('meta.ticketCounter', 0)) || 0) + 1;
    this.app.store.setPath('meta.ticketCounter', number);
    const now = Date.now();
    const record = createTicketRecord({
      channelId: channel.id,
      channelName: channel.name,
      guildId: guild.id,
      userId: user.id,
      type,
      number,
      details,
      now,
    });
    this.records.set(channel.id, record);
    ticketStats.recordOpen(this.app, record);
    this.scheduleExpiry(record);
    try {
      // Ping the ticket owner + every configured section role that actually
      // exists in the guild (R7). Missing roles were already warned above.
      const visibleRoleIds = staffRoles.filter((id) => this.roleExists(guild, id));
      // The opener is pinged from their own row inside the card; the section
      // roles are pinged from the claim row.
      const contentParts = visibleRoleIds.map((id) => `<@&${id}>`);
      const welcome = await channel.send({
        ...(await this.ticketMessage(record, { mentionLine: contentParts.join(' ') })),
        allowedMentions: { users: [user.id], roles: visibleRoleIds },
      });
      if (welcome?.id) {
        record.messageId = welcome.id;
        this.records.set(channel.id, record);
      }

      // R6 (partner only): after the welcome, post (1) a message containing
      // ONLY the server link with no pings/mentions, then (2) an embed with
      // exactly two fields: the server name and the member count.
      if (type === 'partner' && details) {
        const link = String(details.serverLink || '').trim();
        if (link) {
          await channel.send({ content: link, allowedMentions: { parse: [] } });
        }
        const infoEmbed = new EmbedBuilder()
          .setColor(0x2b2d31)
          .addFields(
            { name: 'Server name', value: String(details.serverName || '—').slice(0, 1024) },
            { name: 'Member count', value: String(details.members || '—').slice(0, 1024) },
          );
        await channel.send({ embeds: [infoEmbed], allowedMentions: { parse: [] } });
      }
    } catch (err) {
      warn('tickets', 'ticket welcome message failed', err);
    }
    await this.log('Opened', record, user.id);
    await sendTicketDm(this.app, record, 'opened');
    if (type === 'partner') await this.notifyOwner(guild, record);
    return interaction.editReply({ content: `Ticket opened: <#${channel.id}>` });
  }

  // Partner tickets ping the server owner the moment they open (DM first;
  // if the owner blocks DMs the notice lands in the ticket log room).
  async notifyOwner(guild, record) {
    const ownerId = guild?.ownerId;
    if (!ownerId) return false;
    const num = record.number ? String(record.number).padStart(4, '0') : record.channelId;
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('New partner ticket')
      .setDescription(`A new partner ticket was opened in the server: <#${record.channelId}>\nRequested by: <@${record.userId}>`)
      .addFields(
        { name: 'Ticket number', value: `#${num}` },
        { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` },
      )
      .setFooter({ text: 'Glory • Partner tickets' });
    const dmed = await sendDm(this.app, ownerId, embed);
    if (!dmed) await sendLog(this.app, 'ticketLogs', { embeds: [embed], allowedMentions: { parse: [] } });
    return dmed;
  }

  // Paginate through the whole channel history (Discord returns 100 per page),
  // guarded against stale/repeated pages from fetchers that ignore `before`.
  async collectMessages(channel, maxMessages = 5000) {
    const all = [];
    const seen = new Set();
    let before = null;
    while (all.length < maxMessages) {
      const fetched = await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 });
      const page = [...fetched.values()].filter((m) => m && m.id && !seen.has(m.id));
      if (!page.length) break;
      for (const m of page) {
        seen.add(m.id);
        all.push(m);
      }
      if (fetched.size < 100) break;
      // The oldest message id of this page is the next cursor.
      before = page.reduce((oldest, m) => (BigInt(m.id) < BigInt(oldest) ? m.id : oldest), page[0].id);
      if (page.length < 100) break;
    }
    all.sort((a, b) => {
      const byTime = (a.createdTimestamp || 0) - (b.createdTimestamp || 0);
      return byTime || String(a.id).localeCompare(String(b.id));
    });
    return all.slice(-maxMessages);
  }

  formatTranscript(channel, list, { guild = null } = {}) {
    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const generatedAt = new Date().toISOString();
    const channelName = channel?.name || channel?.id || 'ticket';
    const guildName = guild?.name || '';
    const rows = list.map((m) => {
      const when = new Date(m.createdTimestamp || Date.now()).toISOString();
      const who = m.author?.username || m.author?.id || 'unknown';
      const authorId = m.author?.id || '';
      const attachments = m.attachments?.size ? [...m.attachments.values()].map((a) => a.name || 'file') : [];
      const content = m.content || '';
      const edited = m.editedTimestamp ? ' (edited)' : '';
      return { when, who, authorId, content, attachments, edited };
    });
    const textLines = [
      `Ticket transcript: #${channelName} (${channel?.id || ''})`,
      guildName ? `Guild: ${guildName}` : null,
      `Messages: ${rows.length}`,
      `Generated: ${generatedAt}`,
      '='.repeat(60),
      ...rows.map(
        (r) =>
          `[${r.when}] ${r.who}${r.authorId ? ` (${r.authorId})` : ''}${r.edited}: ${r.content}${r.attachments.length ? ` [attachment: ${r.attachments.join(', ')}]` : ''}`,
      ),
    ].filter((l) => l !== null);
    const htmlRows = rows
      .map(
        (r) => `
    <article class="msg">
      <header><strong>${esc(r.who)}</strong>${r.authorId ? ` <span class="id">(${esc(r.authorId)})</span>` : ''} <time>${esc(r.when)}</time>${r.edited ? ' <span class="edited">edited</span>' : ''}</header>
      <div class="body">${esc(r.content).replace(/\n/g, '<br>')}</div>${
        r.attachments.length
          ? `
      <div class="attachments">Attachments: ${r.attachments.map((a) => `<span>${esc(a)}</span>`).join(', ')}</div>`
          : ''
      }
    </article>`,
      )
      .join('\n');
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ticket transcript - ${esc(channelName)}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#1e1f22;color:#dbdee1;margin:0;padding:24px}
h1{font-size:20px;margin:0 0 4px}
.meta{color:#949ba4;font-size:13px;margin-bottom:20px}
.msg{background:#2b2d31;border-radius:8px;padding:10px 14px;margin-bottom:8px}
.msg header{font-size:13px;color:#949ba4;margin-bottom:4px}
.msg header strong{color:#f2f3f5}
.msg .id{color:#6d6f78}
.msg .edited{color:#f0b232}
.body{white-space:normal;line-height:1.45;word-wrap:break-word}
.attachments{margin-top:6px;font-size:12px;color:#b5bac1}
</style>
</head>
<body>
<h1>Ticket transcript: #${esc(channelName)}</h1>
<div class="meta">${guildName ? `Guild: ${esc(guildName)} &middot; ` : ''}Messages: ${rows.length} &middot; Generated: ${esc(generatedAt)}</div>
${htmlRows}
</body>
</html>`;
    return { text: textLines.join('\n'), html, count: rows.length };
  }

  async generateTranscript(channel) {
    const list = await this.collectMessages(channel);
    const guild = channel?.guild || (channel?.guildId ? this.app.client.guilds.cache.get(channel.guildId) : null);
    return this.formatTranscript(channel, list, { guild });
  }

  // ---------- rating ----------
  createRatingToken(record) {
    const token = randomBytes(8).toString('hex');
    const now = Date.now();
    this.app.store.setPath(`ticketRatings.${token}`, {
      guildId: record.guildId || null,
      ticketId: record.channelId,
      channelName: record.channelName || null,
      number: record.number || 0,
      type: record.type || 'support',
      userId: record.userId,
      createdAt: now,
      expiresAt: now + 7 * 24 * 3600 * 1000,
      ratedAt: null,
      stars: null,
    });
    return token;
  }

  deleteRatingToken(token) {
    if (token) this.app.store.deletePath(`ticketRatings.${token}`);
  }

  ratingComponents(token) {
    const row = new ActionRowBuilder();
    for (let stars = 1; stars <= 5; stars += 1) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`ticket:rate:${token}:${stars}`)
          .setLabel(String(stars))
          .setStyle(ButtonStyle.Secondary),
      );
    }
    return [row];
  }

  async rateTicket(interaction) {
    const [, , token, starText] = String(interaction.customId || '').split(':');
    const stars = Number(starText);
    if (!token || !Number.isInteger(stars) || stars < 1 || stars > 5) {
      return interaction.reply({ content: 'That rating is not valid.', flags: 64 });
    }
    const pending = this.app.store.getPath(`ticketRatings.${token}`);
    if (!pending || !Number(pending.expiresAt) || Number(pending.expiresAt) <= Date.now()) {
      if (pending) this.deleteRatingToken(token);
      return interaction.reply({ content: 'That rating link has expired.', flags: 64 });
    }
    if (interaction.user?.id !== pending.userId) {
      return interaction.reply({ content: 'Only the ticket opener can rate it.', flags: 64 });
    }
    if (pending.ratedAt) {
      return interaction.reply({ content: 'You already rated this ticket.', flags: 64 });
    }
    const now = Date.now();
    const record = this.get(pending.ticketId);
    if (record) {
      record.rating = { stars, by: pending.userId, at: now };
      record.updatedAt = now;
      this.records.set(record.channelId, record);
    }
    ticketStats.recordRating(this.app, pending, stars);
    this.app.store.setPath(`ticketRatings.${token}.ratedAt`, now);
    this.app.store.setPath(`ticketRatings.${token}.stars`, stars);
    await interaction.update({
      content: `Thanks for rating this ticket · ${stars}/5`,
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
    return pending;
  }

  // Shared close path (manual confirm + auto-expiry): status, transcript in the
  // Closed log, DM to the owner, then delete (or lock) after the configured delay.
  async performClose(record, closedBy, channel) {
    // Idempotent: two concurrent close confirmations (or a confirm racing the
    // auto-expiry timer) must only close/log/DM once.
    if (this.closing.has(record.channelId) || record.status !== 'open' || !canTransition(record.status, 'closed'))
      return record;
    this.closing.add(record.channelId);
    try {
      const cfg = this.app.config.tickets;
      const del = cfg.deleteOnClose;
      const now = Date.now();
      transition(record, 'closed', { at: now });
      record.closedBy = closedBy;
      record.closedAt = now;
      record.deleteAt = null;
      this.records.set(record.channelId, record);
      this.clearExpiry(record.channelId);
      const closerMember = closedBy ? channel?.guild?.members?.cache?.get(closedBy) : null;
      const staffCloser = closedBy && (closerMember ? this.isStaffFor(record, closerMember) : true);
      ticketStats.recordClose(this.app, record, {
        by: staffCloser ? closedBy : null,
        auto: Boolean(record.autoDeleted),
      });

      let transcriptFiles = null;
      try {
        const transcript = await this.generateTranscript(channel);
        transcriptFiles = [
          new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: `transcript-${record.channelId}.txt` }),
          new AttachmentBuilder(Buffer.from(transcript.html, 'utf8'), { name: `transcript-${record.channelId}.html` }),
        ];
      } catch (err) {
        warn('tickets', 'transcript generation failed', err);
      }
      await this.log('Closed', record, closedBy, [], transcriptFiles);
      const ratingToken = this.createRatingToken(record);
      const dmSent = await sendTicketDm(this.app, record, 'closed', {
        closedBy,
        components: this.ratingComponents(ratingToken),
      });
      if (!dmSent) this.deleteRatingToken(ratingToken);

      if (del) {
        const delay = Math.max(0, Number(cfg.deleteDelaySeconds || 0)) * 1000;
        record.deleteAt = Date.now() + delay;
        this.records.set(record.channelId, record);
        this.scheduleDelete(record, channel, record.deleteAt);
      } else {
        try {
          await channel.permissionOverwrites.edit(record.userId, { SendMessages: false });
        } catch (err) {
          warn('tickets', 'could not lock closed ticket', err);
        }
      }
      return record;
    } finally {
      this.closing.delete(record.channelId);
    }
  }

  isStaffFor(record, member) {
    return isTicketStaff(member, this.app) || this.staffRolesFor(record.type).some((id) => hasRole(member, id));
  }

  isParticipant(record, userId) {
    return userId === record.userId || (record.added || []).includes(userId);
  }

  canCloseTicket(record, interaction) {
    return this.isParticipant(record, interaction.user?.id) || this.isStaffFor(record, interaction.member);
  }

  // Close button: confirmation prompt first (ephemeral, only the presser sees it).
  async close(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') {
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    }
    if (!this.canCloseTicket(record, interaction)) {
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    }
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Close Ticket?')
      .setDescription(
        'Are you sure you want to close this ticket?\n\nA transcript will be generated and the channel will be deleted after a short delay.\n\nThis action cannot be undone.',
      )
      .setFooter({ text: 'Glory' });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:closeconfirm').setLabel('Close Ticket').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('ticket:closecancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({ embeds: [embed], components: [row], flags: 64 });
  }

  async closeCancel(interaction) {
    return interaction.update({ content: 'The lock was lifted.', embeds: [], components: [] });
  }

  async closeConfirm(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open') {
      return interaction.update({ content: 'This ticket is not open.', embeds: [], components: [] });
    }
    if (!this.canCloseTicket(record, interaction)) {
      return interaction.update({ content: "You don't have permission!", embeds: [], components: [] });
    }
    if (this.closing.has(record.channelId)) {
      return interaction.update({ content: 'This ticket is already closing.', embeds: [], components: [] });
    }
    const cfg = this.app.config.tickets;
    await interaction.update({
      content: `Closed by <@${interaction.user.id}>.${cfg.deleteOnClose ? ` The room is deleted in ${arabicDuration(cfg.deleteDelaySeconds * 1000)}.` : ''}`,
      embeds: [],
      components: [],
      allowedMentions: { users: [interaction.user.id] },
    });
    return this.performClose(record, interaction.user.id, interaction.channel);
  }

  async reopen(channel, byId) {
    const record = this.get(channel.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status === 'open') return { ok: false, reason: 'This ticket is already open.' };
    if (!canTransition(record.status, 'open')) return { ok: false, reason: 'This ticket cannot be reopened.' };
    const now = Date.now();
    transition(record, 'open', { at: now });
    this.clearDeleteTimer(channel.id);
    record.deleteAt = null;
    record.autoDeleted = false;
    record.reopenedBy = byId;
    record.reopenedAt = now;
    record.closedBy = null;
    record.closedAt = null;
    // Keep createdAt as the original open time; the fresh expiry window is
    // driven by lastActivityAt (reopen counts as activity).
    record.lastActivityAt = now;
    record.reopenCount = (Number(record.reopenCount) || 0) + 1;
    record.reminderSentAt = null;
    ticketStats.recordReopen(this.app, record);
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

  // ---------- staff features (priority, notes, lock, claim transfer) ----------
  async setPriority(channel, priority, byId = null) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    if (!isPriority(priority))
      return { ok: false, reason: `Priority must be one of: ${TICKET_PRIORITIES.join(', ')}.` };
    const next = String(priority).toLowerCase();
    const previous = record.priority || 'normal';
    if (previous === next) return { ok: true, record, changed: false, previous };
    record.priority = next;
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    await this.refreshTicketMessage(channel, record);
    await this.log('Priority Changed', record, byId, [{ name: 'Priority', value: `${previous} -> ${next}` }]);
    return { ok: true, record, changed: true, previous };
  }

  addNote(channel, text, byId = null) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    const clean = String(text ?? '').trim();
    if (!clean) return { ok: false, reason: 'Write the note text first.' };
    if (clean.length > 500) return { ok: false, reason: 'Notes can be at most 500 characters.' };
    if (!Array.isArray(record.notes)) record.notes = [];
    if (record.notes.length >= 25) return { ok: false, reason: 'This ticket already has the maximum of 25 notes.' };
    const note = { by: byId || null, at: Date.now(), text: clean };
    record.notes.push(note);
    record.updatedAt = note.at;
    this.records.set(record.channelId, record);
    return { ok: true, record, note };
  }

  removeNote(channel, index) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    const notes = Array.isArray(record.notes) ? record.notes : [];
    const n = Number(index);
    if (!Number.isInteger(n) || n < 1 || n > notes.length) {
      return {
        ok: false,
        reason: notes.length ? `Choose a note number from 1 to ${notes.length}.` : 'There are no notes on this ticket.',
      };
    }
    const [note] = notes.splice(n - 1, 1);
    record.notes = notes;
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    return { ok: true, record, note, index: n };
  }

  clearNotes(channel) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    const count = Array.isArray(record.notes) ? record.notes.length : 0;
    if (!count) return { ok: false, reason: 'There are no notes to clear.' };
    record.notes = [];
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    return { ok: true, record, count };
  }

  async setLocked(channel, byId, locked) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    const want = Boolean(locked);
    if (Boolean(record.locked) === want) {
      return { ok: false, reason: want ? 'This ticket is already locked.' : 'This ticket is not locked.' };
    }
    try {
      await channel.permissionOverwrites.edit(record.userId, { SendMessages: !want });
    } catch (err) {
      warn('tickets', `could not ${want ? 'lock' : 'unlock'} ticket`, err);
      return { ok: false, reason: 'I could not update the ticket channel (missing permissions).' };
    }
    record.locked = want;
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    await this.refreshTicketMessage(channel, record);
    await this.log(want ? 'Locked' : 'Unlocked', record, byId);
    return { ok: true, record };
  }

  async refreshTicketMessage(channel, record) {
    if (!channel || !record?.messageId) return false;
    try {
      const message = await channel.messages.fetch(record.messageId);
      if (!message) return false;
      await message.edit(await this.ticketMessage(record));
      return true;
    } catch (err) {
      warn('tickets', `could not refresh ticket message ${record.messageId}`, err);
      return false;
    }
  }

  async transferClaim(channel, target, byId) {
    const record = this.get(channel?.id);
    if (!record) return { ok: false, reason: 'This channel is not a ticket.' };
    if (record.status !== 'open') return { ok: false, reason: 'This is not an open ticket.' };
    if (!target?.id) return { ok: false, reason: 'Member not found.' };
    if (target.user?.bot) return { ok: false, reason: 'Bots cannot handle tickets.' };
    if (!this.isStaffFor(record, target.member)) return { ok: false, reason: 'That member is not ticket staff.' };
    if (record.claimedBy === target.id) return { ok: false, reason: 'Already claimed by that member.' };
    const previous = record.claimedBy || null;
    const now = Date.now();
    record.claimedBy = target.id;
    record.claimedAt = now;
    record.updatedAt = now;
    this.records.set(record.channelId, record);
    ticketStats.recordClaim(this.app, record, target.id);
    await this.refreshTicketMessage(channel, record);
    await this.log('Claim Transferred', record, byId, [
      { name: 'Previous', value: previous ? `<@${previous}>` : 'Nobody' },
      { name: 'New', value: `<@${target.id}>` },
    ]);
    return { ok: true, record, previous };
  }

  async claim(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member)) {
      return interaction.reply({ content: 'Only the support team can claim.', flags: 64 });
    }
    if (record.claimedBy)
      return interaction.reply({ content: `Already claimed by <@${record.claimedBy}>.`, flags: 64 });
    const now = Date.now();
    record.claimedBy = interaction.user.id;
    record.claimedAt = now;
    record.updatedAt = now;
    this.records.set(record.channelId, record);
    ticketStats.recordClaim(this.app, record, interaction.user.id);
    await interaction.update(await this.ticketMessage(record));
    await this.log('Claimed', record, interaction.user.id);
    return record;
  }

  canManageTicket(record, interaction) {
    return this.isStaffFor(record, interaction.member) || this.isParticipant(record, interaction.user?.id);
  }

  warningText(guild = null) {
    const serverName = guild?.name || this.app.client.guilds.cache.first()?.name || 'Glory';
    return `This form will be submitted to **${serverName}**. Do not share passwords or other sensitive information.`;
  }

  userIdModal(customId, title, placeholder, guild = null) {
    return new ModalBuilder()
      .setCustomId(customId)
      .setTitle(title)
      .addComponents(
        new TextDisplayBuilder().setContent(this.warningText(guild)),
        new LabelBuilder()
          .setLabel('User ID')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('userId')
              .setPlaceholder(placeholder)
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
      );
  }

  async showAddModal(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    return interaction.showModal(
      this.userIdModal('ticket:addmodal', 'Add User to Ticket', 'Enter the user ID to add...', interaction.guild),
    );
  }

  async showRemoveModal(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    return interaction.showModal(
      this.userIdModal(
        'ticket:removemodal',
        'Remove User from Ticket',
        'Enter the user ID to remove...',
        interaction.guild,
      ),
    );
  }

  async submitRemove(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const raw = interaction.fields.getTextInputValue('userId');
    const id = (raw.match(/\d{15,20}/) || [])[0];
    if (!id) return interaction.reply({ content: 'Member not found.', flags: 64 });
    if (id === record.userId) return interaction.reply({ content: 'You cannot remove the ticket opener.', flags: 64 });
    // Only participants explicitly added to this ticket may be removed. Without
    // this check any snowflake (a staff role, the guild id, the bot itself,
    // @everyone) could be edited through the overwrite API.
    const added = record.added || [];
    if (!added.includes(id))
      return interaction.reply({ content: 'That member is not added to this ticket.', flags: 64 });
    try {
      await interaction.channel.permissionOverwrites.edit(id, {
        ViewChannel: null,
        SendMessages: null,
        ReadMessageHistory: null,
        AttachFiles: null,
      });
    } catch (err) {
      warn('tickets', `could not remove ${id} from ticket`, err);
      return interaction.reply({ content: 'Could not remove that member, a permission is missing.', flags: 64 });
    }
    record.added = added.filter((x) => x !== id);
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    await interaction.reply({ content: `Removed <@${id}> from the ticket.`, allowedMentions: { users: [id] } });
    await this.log('Member Removed', record, interaction.user.id, [{ name: 'Removed', value: `<@${id}>` }]);
    return record;
  }

  async showRenameModal(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.canManageTicket(record, interaction))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const modal = new ModalBuilder()
      .setCustomId('ticket:renamemodal')
      .setTitle('Rename Ticket')
      .addComponents(
        new TextDisplayBuilder().setContent(this.warningText(interaction.guild)),
        new LabelBuilder()
          .setLabel('New Channel Name')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('name')
              .setPlaceholder('Enter new channel name...')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
      );
    return interaction.showModal(modal);
  }

  async submitRename(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.canManageTicket(record, interaction))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const raw = interaction.fields.getTextInputValue('name') || '';
    const name = raw
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\p{L}\p{N}-]/gu, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100);
    if (!name) return interaction.reply({ content: 'That room name is not valid.', flags: 64 });
    try {
      if (typeof interaction.channel.setName === 'function') await interaction.channel.setName(name);
      else interaction.channel.name = name;
    } catch (err) {
      warn('tickets', 'ticket rename failed', err);
      return interaction.reply({ content: 'Could not rename the room.', flags: 64 });
    }
    record.channelName = name;
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    await interaction.reply({ content: `Room renamed to **${name}**.` });
    await this.log('Renamed', record, interaction.user.id, [{ name: 'New Name', value: name }]);
    return record;
  }

  async transcript(interaction) {
    const record = this.get(interaction.channelId);
    if (!record) return interaction.reply({ content: 'This is not a ticket.', flags: 64 });
    if (!this.canManageTicket(record, interaction))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    try {
      const transcript = await this.generateTranscript(interaction.channel);
      return interaction.reply({
        content: 'Transcript:',
        files: [
          new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: `transcript-${record.channelId}.txt` }),
          new AttachmentBuilder(Buffer.from(transcript.html, 'utf8'), { name: `transcript-${record.channelId}.html` }),
        ],
        flags: 64,
      });
    } catch (err) {
      warn('tickets', 'transcript generation failed', err);
      return interaction.reply({ content: 'Could not build the transcript.', flags: 64 });
    }
  }

  async submitAdd(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    const raw = interaction.fields.getTextInputValue('userId');
    const id = (raw.match(/\d{15,20}/) || [])[0];
    const member = id ? await interaction.guild.members.fetch(id).catch(() => null) : null;
    if (!member || member.user?.bot) return interaction.reply({ content: 'Member not found.', flags: 64 });
    try {
      await interaction.channel.permissionOverwrites.edit(member.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
    } catch (err) {
      warn('tickets', `could not add ${member.id} to ticket`, err);
      return interaction.reply({ content: 'Could not add that member, a permission is missing.', flags: 64 });
    }
    const added = Array.isArray(record.added) ? record.added : [];
    if (!added.includes(member.id)) added.push(member.id);
    record.added = added;
    record.updatedAt = Date.now();
    this.records.set(record.channelId, record);
    await interaction.reply({
      content: `Added <@${member.id}> to the ticket.`,
      allowedMentions: { users: [member.id] },
    });
    await this.log('Member Added', record, interaction.user.id, [{ name: 'Added', value: `<@${member.id}>` }]);
    return record;
  }

  async escalate(interaction) {
    const record = this.get(interaction.channelId);
    if (!record || record.status !== 'open')
      return interaction.reply({ content: 'This ticket is not open.', flags: 64 });
    if (record.type !== 'support')
      return interaction.reply({ content: 'Escalation is only for support tickets.', flags: 64 });
    if (!this.isStaffFor(record, interaction.member))
      return interaction.reply({ content: "You don't have permission!", flags: 64 });
    if (record.escalated) return interaction.reply({ content: 'This ticket is already escalated.', flags: 64 });
    const roleId = this.app.settings.role('escalation');
    if (!this.roleExists(interaction.guild, roleId)) {
      return interaction.reply({
        content: 'No escalation role is configured.',
        flags: 64,
      });
    }
    try {
      await interaction.channel.permissionOverwrites.edit(roleId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
    } catch (err) {
      warn('tickets', 'could not add the escalation role', err);
      return interaction.reply({ content: 'Could not add the escalation role, a permission is missing.', flags: 64 });
    }
    const now = Date.now();
    record.escalated = true;
    record.escalatedBy = interaction.user.id;
    record.escalatedAt = now;
    record.updatedAt = now;
    this.records.set(record.channelId, record);
    ticketStats.recordEscalated(this.app, record);
    await interaction.update(await this.ticketMessage(record));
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
    for (const t of this.reminderTimers.values()) clearTimeout(t);
    this.reminderTimers.clear();
  }

  async showPartnerModal(interaction) {
    const modal = new ModalBuilder().setCustomId('ticket:partnermodal').setTitle('Partner Request');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('server_name')
          .setLabel('Server name')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('For example: Glory')
          .setRequired(true)
          .setMaxLength(100),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('server_link')
          .setLabel('Server link')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('https://discord.gg/...')
          .setRequired(true)
          .setMaxLength(200),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('members')
          .setLabel('Member count')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('For example: 500')
          .setRequired(true)
          .setMaxLength(20),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('active')
          .setLabel('Is the server active?')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('For example: yes / medium / low')
          .setRequired(true)
          .setMaxLength(100),
      ),
    );
    return interaction.showModal(modal);
  }

  async submitPartnerModal(interaction) {
    const serverName = String(interaction.fields.getTextInputValue('server_name') || '').trim();
    const serverLink = String(interaction.fields.getTextInputValue('server_link') || '').trim();
    const membersRaw = String(interaction.fields.getTextInputValue('members') || '').trim();
    const active = String(interaction.fields.getTextInputValue('active') || '').trim();

    // Validate before open(): a bad name/link/member count must NOT create a
    // channel. Discord's required flag accepts a field of spaces, so the name is
    // checked after trimming.
    if (!serverName) {
      return interaction.reply({ content: 'A server name is required.', flags: 64 });
    }
    const invite = parsePartnerInvite(serverLink);
    if (!invite.ok) {
      const content =
        invite.reason === PARTNER_LINK_REASONS.wrong_form
          ? 'discord.com/invite links are not accepted here. Use a link like https://discord.gg/<code>.'
          : 'That server link is not valid. It has to be a Discord invite such as https://discord.gg/example';
      return interaction.reply({ content, flags: 64 });
    }
    const membersNum = Number(membersRaw);
    const membersOk = Number.isInteger(membersNum) && membersNum > 0 && /^\d+$/.test(membersRaw);
    if (!membersOk) {
      return interaction.reply({ content: 'The member count has to be a whole number above 0.', flags: 64 });
    }

    // The stored link is the normalized invite (query string dropped).
    return this.open(interaction, 'partner', {
      serverName,
      serverLink: invite.url,
      members: String(membersNum),
      active,
    });
  }

  async handleInteraction(interaction) {
    const id = interaction.customId;
    if (interaction.isStringSelectMenu?.() && id === 'ticket:select') {
      const type = interaction.values[0];
      if (type === 'partner') return this.showPartnerModal(interaction);
      return this.open(interaction, type);
    }
    if (interaction.isButton?.()) {
      if (id.startsWith('ticket:rate:')) return this.rateTicket(interaction);
      if (id === 'ticket:close') return this.close(interaction);
      if (id === 'ticket:closeconfirm') return this.closeConfirm(interaction);
      if (id === 'ticket:closecancel') return this.closeCancel(interaction);
      if (id === 'ticket:claim') return this.claim(interaction);
      if (id === 'ticket:add') return this.showAddModal(interaction);
      if (id === 'ticket:remove') return this.showRemoveModal(interaction);
      if (id === 'ticket:rename') return this.showRenameModal(interaction);
      if (id === 'ticket:transcript') return this.transcript(interaction);
      if (id === 'ticket:escalate') return this.escalate(interaction);
      if (id.startsWith('ticket:type:')) {
        const type = id.slice('ticket:type:'.length);
        if (type === 'partner') return this.showPartnerModal(interaction);
        return this.open(interaction, type);
      }
    }
    if (interaction.isModalSubmit?.()) {
      if (id === 'ticket:addmodal') return this.submitAdd(interaction);
      if (id === 'ticket:removemodal') return this.submitRemove(interaction);
      if (id === 'ticket:renamemodal') return this.submitRename(interaction);
      if (id === 'ticket:partnermodal') return this.submitPartnerModal(interaction);
    }
    return null;
  }
}

module.exports = {
  Tickets,
  panelTypeLines,
  signature,
  payloadSignature,
  TICKET_PERMS,
};
