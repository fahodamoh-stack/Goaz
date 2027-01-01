'use strict';

const fs = require('fs');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  OverwriteType,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveEmoji, isRawId } = require('../utils/emoji');
const { card, divider, statRow, banner } = require('../ui/cardMessage');
const diag = require('./tempVoiceDiag');
const { resolveVoiceCategory } = require('./voiceCategory');
const {
  CHAT_MODES,
  DEFAULT_ROOM_NAME,
  ROOM_NAME_PREFIX,
  roomNameFor,
  chatLabel,
  clampLimit,
  normalizeChat,
  defaultType,
  types,
  typeByKey,
} = require('./tempVoiceTypes');
const tvLog = require('./tempVoiceLog');
const tvStats = require('./tempVoiceStats');
const tvSetup = require('./tempVoiceSetup');

// Temporary voice channels ("TempVoice"):
// - Joining the creator voice channel (config.channels.tempVoiceCreator)
//   creates a personal voice room, moves the member into it and posts the
//   control panel (gold V2 card + emoji buttons) there. Every voice room the
//   bot creates (rooms, waiting rooms, test rooms) lives in the VV category
//   1565806593726087300 and nowhere else.
// - Empty rooms (and their waiting rooms) are deleted automatically.
// - Records live in the dedicated `tempVoice` DB collection, keyed by
//   channel ID: {channelId, guildId, ownerId, createdAt, locked, chatLocked,
//   waiting, waitingRoomId, trusted[], blocked[], expiresAt, panelMessageId}.
// - The room owner (or trusted members) controls it from the panel buttons:
//   name/limit/privacy/waiting/chat/trust/untrust/invite/kick/region/block/
//   unblock/claim/transfer/delete/time/edit/close. Delete/transfer/close are
//   owner-only; claim works when the owner is not in the room.

const COLLECTION = 'tempVoice';

// The lobby card's banner: the file the owner sent, shipped in assets and
// uploaded with the panel. No hotlink, no resizing, no generated picture.
const LOBBY_BANNER_NAME = 'glory-banner.jpg';
const LOBBY_BANNER_PATH = require('path').join(__dirname, '..', '..', 'assets', LOBBY_BANNER_NAME);

// The temp voice panel, in the shape of his reference screenshot and in the
// bot's own language (English; only the commands stay as they are):
//   ## <voice> Temp Voice System
//   **<sparkle> Join your own voice channel**
//   -# Join <#trigger> and press Create Room ...
//   [banner]
//   [Access & privacy] [Channel settings] [People & access] [Moderation & ownership]
//   [Create Room]
const PANEL_TITLE = 'Temp Voice System';
const PANEL_INVITE = 'Join your own voice channel';
const PANEL_HINT = 'Join {channel} and press **Create Room** — I move you straight in';
const PANEL_HINT_FALLBACK = 'Press **Create Room** and I move you straight in';

// The four groups, in his order, each control a select option instead of a
// button. `label` and `description` read the room record so a toggle always
// says what pressing it will do.
const PANEL_GROUPS = [
  {
    key: 'access',
    placeholder: 'Access & privacy',
    options: [
      {
        action: 'privacy',
        emojiKey: 'tvPrivacy',
        label: (rec) => (rec?.locked ? 'Unlock Room' : 'Lock Room'),
        description: (rec) => (rec?.locked ? 'Everyone can join again' : 'Nobody new can join'),
      },
      {
        action: 'hide',
        emojiKey: 'tvClose',
        label: (rec) => (rec?.hidden ? 'Show Room' : 'Hide Room'),
        description: (rec) => (rec?.hidden ? 'Visible to the server again' : 'Hidden from the channel list'),
      },
      {
        action: 'invite',
        emojiKey: 'tvInvite',
        label: () => 'Room Link',
        description: () => 'A link you can send to anyone',
      },
    ],
  },
  {
    key: 'channel',
    placeholder: 'Channel settings',
    options: [
      {
        action: 'name',
        emojiKey: 'tvName',
        label: () => 'Rename',
        description: () => 'The room name',
      },
      {
        action: 'limit',
        emojiKey: 'tvLimit',
        label: () => 'Member Limit',
        description: (rec) => (Number(rec?.limit) ? `Up to ${rec.limit} members` : 'No limit set'),
      },
      {
        action: 'bitrate',
        emojiKey: 'tvRegion',
        label: () => 'Bitrate',
        description: (rec) => (Number(rec?.bitrate) ? `Now ${rec.bitrate} kbps` : 'Voice quality'),
      },
    ],
  },
  {
    key: 'people',
    placeholder: 'People & access',
    options: [
      {
        action: 'trusted',
        emojiKey: 'tvTrusted',
        label: () => 'Trust Member',
        description: () => 'They can join and talk freely',
      },
      {
        action: 'block',
        emojiKey: 'tvBlock',
        label: () => 'Block Member',
        description: () => 'They cannot join the room',
      },
      {
        action: 'kick',
        emojiKey: 'tvKick',
        label: () => 'Kick Member',
        description: () => 'Removes them from the room',
      },
    ],
  },
  {
    key: 'ownership',
    placeholder: 'Moderation & ownership',
    options: [
      {
        action: 'transferown',
        emojiKey: 'tvTransfer',
        label: () => 'Transfer Ownership',
        description: () => 'Hand the room to someone else',
      },
      {
        action: 'claim',
        emojiKey: 'tvClaim',
        label: () => 'Claim Room',
        description: () => 'When the owner has left',
      },
    ],
  },
];

// The panel's own select prefix: `tvp:<group>`.
const PANEL_SELECT_PREFIX = 'tvp:';
// Pressed by someone with no room of their own and no room around them.
const PANEL_NO_ROOM = 'You do not have a temp voice room yet — join the trigger channel and press **Create Room**.';

// The room card, in his order: four groups, each control one button under its
// heading. A label is a function of the room record, so a toggle always names
// what pressing it will do (Lock Room while the room is open, Unlock Room while
// it is locked). customIds keep the `tv:<action>:<channelId>` shape the router
// already reads.
// The room card's own controls: the two that cannot live inside the member
// menu. Everything else about the room sits on the settings card, and
// everything about a person sits behind the member menu.
const ROOM_CONTROLS = [
  { action: 'close', emojiKey: 'tvClose', label: () => 'Close Room' },
  { action: 'delete', emojiKey: 'tvDelete', label: () => 'Delete Room' },
];

const SETTINGS_GROUPS = [
  {
    key: 'voice',
    heading: 'Voice',
    rows: [
      [
        { action: 'muteall', emojiKey: 'tvBlock', label: () => 'Mute All' },
        { action: 'unmuteall', emojiKey: 'tvUnblock', label: () => 'Unmute All' },
        { action: 'joinmuted', emojiKey: 'tvWaiting', label: () => 'Join Muted' },
      ],
      [
        { action: 'speakers', emojiKey: 'tvTrusted', label: () => 'Speakers' },
        { action: 'clearspeakers', emojiKey: 'tvUntrust', label: () => 'Clear Speakers' },
      ],
    ],
  },
  {
    key: 'chat',
    heading: 'Chat',
    rows: [
      [
        { action: 'chat', emojiKey: 'tvChat', label: () => 'Chat Mode' },
        { action: 'clearchat', emojiKey: 'tvDelete', label: () => 'Clear Chat' },
      ],
    ],
  },
  {
    key: 'access',
    heading: 'Access',
    select: 'room',
    rows: [
      [
        { action: 'privacy', emojiKey: 'tvPrivacy', label: (rec) => (rec?.locked ? 'Unlock Room' : 'Lock Room') },
        { action: 'hide', emojiKey: 'tvClose', label: (rec) => (rec?.hidden ? 'Show Room' : 'Hide Room') },
        { action: 'invite', emojiKey: 'tvInvite', label: () => 'Room Link' },
        { action: 'claim', emojiKey: 'tvClaim', label: () => 'Claim' },
      ],
    ],
  },
  {
    key: 'more',
    heading: 'More',
    rows: [
      [
        { action: 'waiting', emojiKey: 'tvWaiting', label: () => 'Waiting Room' },
        { action: 'region', emojiKey: 'tvRegion', label: () => 'Region' },
        { action: 'time', emojiKey: 'tvTime', label: () => 'Auto-Delete' },
        { action: 'edit', emojiKey: 'tvEdit', label: () => 'Edit Name & Limit' },
      ],
      [{ action: 'name', emojiKey: 'tvName', label: () => 'Rename' }],
    ],
  },
];

// Every control on both cards, flattened: what the tests walk and what the
// panel documentation lists.
const ACTIONS = ROOM_CONTROLS;
const VOICE_ACTIONS = SETTINGS_GROUPS.flatMap((group) => group.rows.flat());

// The bitrate menu: his list, cut down to what the guild's boost tier allows
// (64 kbps for everyone, 384 kbps only at tier 3).
const BITRATE_STEPS = [64, 96, 128, 256, 384];
const TIER_BITRATE = { 0: 96000, 1: 128000, 2: 256000, 3: 384000 };

function maxBitrate(guild) {
  const tier = Number(guild?.premiumTier);
  return TIER_BITRATE[Number.isFinite(tier) ? tier : 0] || TIER_BITRATE[0];
}

// The room card lists people; a long room keeps the card inside Discord's 40
// components instead of listing everyone.
const MAX_MEMBER_ROWS = 7;
// Trust and block: the same state change from the member menu or the modal.
const MEMBER_FLAGS = new Set(['trusted', 'untrust', 'block', 'unblock']);
const MODAL_ACTIONS = new Set([
  'name',
  'limit',
  'time',
  'trusted',
  'untrust',
  'kick',
  'block',
  'unblock',
  'transfer',
  'edit',
  'speakers',
]);

const REGIONS = [
  ['US East (Virginia)', 'us-east'],
  ['US West (Oregon)', 'us-west'],
  ['EU West (London)', 'eu-west'],
  ['EU Central (Frankfurt)', 'eu-central'],
  ['Singapore', 'singapore'],
  ['Sydney', 'sydney'],
  ['Brazil (São Paulo)', 'brazil'],
  ['Japan (Tokyo)', 'japan'],
  ['Hong Kong', 'hong-kong'],
  ['India (Mumbai)', 'india'],
  ['South Africa (Johannesburg)', 'south-africa'],
];

const ephem = (interaction, content) =>
  interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

class TempVoice {
  constructor(app) {
    this.app = app;
    this.timers = new Map();
    this.locks = new Map(); // per-room promise chain: serializes claim/transfer/delete
  }

  // Runs fn exclusively for one room. Concurrent calls queue behind each other
  // so claim/transfer/delete can never interleave on stale record reads.
  runLocked(channelId, fn) {
    const key = String(channelId);
    const prev = this.locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.locks.set(key, tail);
    return prev.then(fn).finally(() => {
      release();
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
  }

  creatorId() {
    return this.app.config.channels?.tempVoiceCreator || null;
  }

  table() {
    return this.app.store.collection(COLLECTION);
  }

  getRecord(channelId) {
    if (!channelId) return null;
    return this.app.store.collection(COLLECTION).get(String(channelId)) || null;
  }

  saveRecord(rec) {
    this.app.store.collection(COLLECTION).set(String(rec.channelId), { ...rec });
    return rec;
  }

  deleteRecord(channelId) {
    this.clearTimer(channelId);
    return this.app.store.collection(COLLECTION).delete(String(channelId));
  }

  clearTimer(channelId) {
    const timer = this.timers.get(String(channelId));
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(String(channelId));
    }
  }

  // Clears every scheduled TIME-expiry timer (called on shutdown).
  clearTimers() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  scheduleExpiry(rec) {
    this.clearTimer(rec.channelId);
    if (!rec.expiresAt) return null;
    const delay = Math.min(Math.max(Number(rec.expiresAt) - Date.now(), 0), 2 ** 31 - 1);
    const timer = setTimeout(() => {
      this.timers.delete(String(rec.channelId));
      this.deleteChannel(rec.guildId, rec.channelId, 'Temporary voice channel expired (TIME)').catch((err) =>
        warn('tempVoice', 'expiry delete failed', err),
      );
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(String(rec.channelId), timer);
    return timer;
  }

  // Deletes the waiting room linked to a record (best effort).
  async removeWaitingRoom(rec, reason = 'Temp voice room deleted') {
    if (!rec?.waitingRoomId) return;
    const guild = this.app.client.guilds.cache.get(rec.guildId) || null;
    if (!guild) return;
    const waiting = await this.fetchChannel(guild, rec.waitingRoomId).catch(() => null);
    if (waiting && typeof waiting.delete === 'function') await waiting.delete(reason).catch(() => {});
  }

  // ChannelDelete hook: if a temp room was deleted manually (by an admin or
  // the owner from Discord's UI), drop its record and waiting room so the
  // owner is not stuck with a dead room forever.
  async onChannelDelete(channel) {
    const channelId = channel?.id;
    if (!channelId) return false;
    const rec = this.getRecord(channelId);
    if (rec) {
      this.clearTimer(channelId);
      tvStats.endSessionsForRoom(this.app, channelId);
      await this.removeWaitingRoom(rec, 'Temp voice room deleted');
      this.logEvent('delete', {
        member: this.memberOf(rec.guildId, rec.ownerId),
        roomName: rec.name,
        roomId: channelId,
        detail: 'Room deleted from Discord',
      });
      this.deleteRecord(channelId);
    }
    // A setup channel (category, creation room, panel room or log room) may be
    // what just disappeared: warn staff and offer the restore button.
    const guild = channel.guild || this.app.client.guilds.cache.get(channel.guildId || '') || null;
    if (guild) {
      const missing = await tvSetup.checkHealth(this.app, guild).catch(() => []);
      if (missing.length) await tvSetup.warnMissing(this.app, guild, missing).catch(() => false);
    }
    return Boolean(rec);
  }

  // Re-arms TIME expiries after a restart (and deletes already-expired rooms).
  async restoreTimers() {
    let restored = 0;
    for (const rec of Object.values(this.table().all())) {
      if (!rec?.channelId) continue;
      const guild = this.app.client.guilds.cache.get(rec.guildId) || null;
      // Drop records whose room vanished while the bot was offline.
      if (guild) {
        const existing = await this.fetchChannel(guild, rec.channelId).catch(() => null);
        if (!existing) {
          await this.removeWaitingRoom(rec, 'Temp voice room no longer exists');
          this.deleteRecord(rec.channelId);
          continue;
        }
      }
      if (rec.expiresAt) {
        if (Number(rec.expiresAt) <= Date.now()) {
          await this.deleteChannel(rec.guildId, rec.channelId, 'Temporary voice channel expired (TIME)');
          continue;
        } else {
          this.scheduleExpiry(rec);
          restored += 1;
        }
      }
      // A restart never leaves a room without its controls: the control card is
      // re-resolved when its message still exists and re-posted when it does
      // not, so the buttons in the room always point at a live card.
      try {
        const guild = this.app.client.guilds.cache.get(rec.guildId);
        const channel = guild ? await this.fetchChannel(guild, rec.channelId) : null;
        if (channel) {
          const stillThere =
            rec.panelMessageId && typeof channel.messages?.fetch === 'function'
              ? await channel.messages.fetch(String(rec.panelMessageId)).catch(() => null)
              : null;
          if (!stillThere) await this.ensureRoomPanel(channel).catch(() => {});
          if (!rec.controlPanelMessageId) await this.refreshControlPanel(channel, rec).catch(() => {});
          if (!rec.voicePanelMessageId) await this.refreshVoicePanel(channel, rec);
          if (!rec.musicPanelMessageId) await this.postMusicPanel(channel, null);
        }
      } catch (err) {
        warn('tempVoice', `restore room panels failed for ${rec.channelId}`, err);
      }
    }
    return restored;
  }

  channelOf(guild, id) {
    if (!guild || !id) return null;
    return guild.channels.cache.get(id) || null;
  }

  async fetchChannel(guild, id) {
    const cached = this.channelOf(guild, id);
    if (cached || typeof guild.channels.fetch !== 'function') return cached;
    return guild.channels.fetch(id).catch(() => null);
  }

  async deleteChannel(guildId, channelId, reason = 'Temporary voice channel closed') {
    return this.runLocked(channelId, async () => {
      const rec = this.getRecord(channelId);
      this.clearTimer(channelId);
      const guild = this.app.client.guilds.cache.get(guildId) || null;
      if (rec?.waitingRoomId && guild) {
        const waiting = await this.fetchChannel(guild, rec.waitingRoomId).catch(() => null);
        if (waiting && typeof waiting.delete === 'function') await waiting.delete(reason).catch(() => {});
      }
      if (guild) {
        const channel = await this.fetchChannel(guild, channelId).catch(() => null);
        if (channel && typeof channel.delete === 'function') await channel.delete(reason).catch(() => {});
      }
      if (rec) {
        tvStats.endSessionsForRoom(this.app, channelId);
        this.logEvent('delete', {
          member: this.memberOf(rec.guildId, rec.ownerId),
          roomName: rec.name,
          roomId: channelId,
          detail: reason,
        });
      }
      this.deleteRecord(channelId);
      return true;
    });
  }

  // The room cards, built with the house card helper (src/ui/cardMessage) so a
  // temp voice panel reads like every other card in the build: a title block,
  // one fact per line with its value in a pill, then the controls grouped under
  // their Arabic headings. Nothing is drawn: no banner image, no generated
  // picture — a "banner" here is the title block.
  //
  // Two messages, because Discord caps a Components V2 message at 40
  // components:
  //   - the control card: his four groups (Access & Privacy, Room Settings,
  //     Members & Access, Moderation & Ownership) plus the bitrate menu,
  //   - the settings card: the voice controls and the room settings that are
  //     not in those four groups.
  // The lobby variant (posted once in the panel text channel) keeps the
  // room-type menu and CREATE VOICE; the control buttons never appear there,
  // they only work inside a real room.
  async buildPanel(channelId = null, { lobby = false } = {}) {
    if (lobby) return await this.buildControlPanel(null);
    const rec = this.getRecord(channelId) || {};
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const channel = guild ? this.channelOf(guild, channelId) : null;
    const members = channel ? this.roomMembers(channel) : [];
    const limit = Number(rec.limit) || 0;
    const emojis = await this.emojiTokens(
      ['tvKick', 'tvDelete', 'tvClose', 'tvClaim', 'userGroup', 'tvPrivacy', 'tvLimit', 'moderator', 'member'],
      guild,
    );
    const title = rec.name || channel?.name || 'Room';
    const ownerId = rec.ownerId || null;
    const admins = (rec.trusted || []).filter((id) => id !== ownerId);
    const nameOf = (id) => {
      const member = guild ? this.memberOf(guild.id, id) : null;
      return member?.displayName || member?.user?.username || `<@${id}>`;
    };
    const roleOf = (member) => {
      if (member.id === ownerId) return 'Owner';
      if (admins.includes(member.id)) return 'Admin';
      return 'Member';
    };
    // Who can get in: the room is either open, invite-only while hidden, or shut.
    const access = rec.locked ? 'Locked' : rec.hidden ? 'Invite only' : 'Everyone';
    const cap = limit ? String(limit) : 'No cap';

    // The card is a list of rows: title on top, then one fact per row with the
    // label on the right and the value in a pill on the left.
    const container = card({ accent: 0x2b2d31, title, subtitle: `<#${channelId}>` });
    // Every row carries his own emoji on its pill, resolved by name.
    const roleEmoji = { Owner: emojis.tvClaim, Admin: emojis.moderator, Member: emojis.member };
    const rows = [statRow('Owner', ownerId ? nameOf(ownerId) : 'None', { emoji: emojis.tvClaim })];
    if (admins.length)
      for (const id of admins.slice(0, 3)) rows.push(statRow('Admin', nameOf(id), { emoji: emojis.moderator }));
    else rows.push(statRow('Admins', 'None', { emoji: emojis.moderator }));
    rows.push(statRow('Members', String(members.length), { emoji: emojis.userGroup }));
    // A member row always lays out the same way: name in the label position on
    // the left, role pill on the right. The mark forces that direction, so an
    // Arabic name cannot flip the row.
    const ltr = '\u200E';
    for (const member of members.slice(0, MAX_MEMBER_ROWS))
      rows.push(statRow(`${ltr}${nameOf(member.id)}`, roleOf(member), { emoji: roleEmoji[roleOf(member)] }));
    if (!members.length) rows.push(statRow('In the room', 'No one yet', { emoji: emojis.member }));
    if (members.length > MAX_MEMBER_ROWS)
      rows.push(statRow('Also in', `+${members.length - MAX_MEMBER_ROWS} more`, { emoji: emojis.userGroup }));
    rows.push(statRow('Access', access, { emoji: emojis.tvPrivacy }));
    rows.push(
      statRow('Limit', limit ? `${members.length} / ${cap}` : `${members.length} / no cap`, { emoji: emojis.tvLimit }),
    );
    // No separators: each section already spaces itself, and Discord counts
    // every component in the message against a hard limit of 40.
    for (const row of rows) container.addSectionComponents(row);
    if (members.length) container.addActionRowComponents(this.memberMenuRow(channelId, members, emojis.member));
    // Only what cannot live inside the member menu: closing the room and deleting it.
    const actions = [
      { action: 'close', label: () => 'Close Room', emojiKey: 'tvClose' },
      { action: 'delete', label: () => 'Delete Room', emojiKey: 'tvDelete' },
    ];
    container.addActionRowComponents(this.controlRow(actions, rec, channelId, emojis));
    return { flags: MessageFlags.IsComponentsV2, components: [container], files: [] };
  }

  // One menu for the people in the room. Picking a member opens their actions
  // instead of filling the card with a button per action.
  memberMenuRow(channelId, members, emoji = null) {
    const select = new StringSelectMenuBuilder().setCustomId(`tvm:${channelId}`).setPlaceholder('Member actions…');
    for (const member of members.slice(0, 25)) {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(String(member.displayName || member.user?.username || member.id).slice(0, 100))
        .setValue(member.id)
        .setDescription(member.user?.bot ? 'Bot' : 'In this room');
      if (emoji) option.setEmoji(emoji);
      select.addOptions(option);
    }
    return new ActionRowBuilder().addComponents(select);
  }

  // The temp voice panel, in the shape of his reference: the system name with
  // its emoji, the bold line that invites the member in, the small grey line
  // that explains the trigger channel, the banner filling the card, then one
  // full-width select menu per group and the one button that opens a room. The
  // same panel is posted in the panel channel and inside every room; the menus
  // act on the room the press comes from (or on the room the presser owns), so
  // one builder serves both.
  async buildControlPanel(channelId = null) {
    const rec = channelId ? this.getRecord(channelId) || {} : {};
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const keys = ['voice', 'sparkleHearts', ...PANEL_GROUPS.flatMap((g) => g.options.map((o) => o.emojiKey))];
    const emojis = await this.emojiTokens(keys, guild);
    const token = (key) => (emojis[key] ? `${emojis[key]} ` : '');
    const title = `${token('voice')}${PANEL_TITLE}`.trim();
    const invite = `${token('sparkleHearts')}${PANEL_INVITE}`.trim();
    const creator = this.creatorId();
    const hint = creator ? PANEL_HINT.replace('{channel}', `<#${creator}>`) : PANEL_HINT_FALLBACK;

    const container = card({ accent: 0x2b2d31 });
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}\n**${invite}**\n-# ${hint}`));
    const files = [];
    if (fs.existsSync(LOBBY_BANNER_PATH)) {
      files.push(new AttachmentBuilder(LOBBY_BANNER_PATH, { name: LOBBY_BANNER_NAME }));
      container.addMediaGalleryComponents(banner(LOBBY_BANNER_NAME));
    }
    for (const group of PANEL_GROUPS) container.addActionRowComponents(this.panelGroupRow(group, rec, emojis));
    const createBtn = new ButtonBuilder().setCustomId('tvcreate').setLabel('Create Room').setStyle(ButtonStyle.Primary);
    if (emojis.voice) createBtn.setEmoji(emojis.voice);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(createBtn));
    return { flags: MessageFlags.IsComponentsV2, components: [container], files, allowedMentions: { parse: [] } };
  }

  // One group of the panel: a full-width select menu, the group's own name in
  // the placeholder, one option per control.
  panelGroupRow(group, rec = {}, emojis = {}) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`${PANEL_SELECT_PREFIX}${group.key}`)
      .setPlaceholder(group.placeholder)
      .setMinValues(1)
      .setMaxValues(1);
    for (const def of group.options) {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(def.label(rec).slice(0, 100))
        .setValue(def.action)
        .setDescription(def.description(rec).slice(0, 100));
      const emoji = emojis[def.emojiKey];
      if (emoji) option.setEmoji(emoji);
      select.addOptions(option);
    }
    return new ActionRowBuilder().addComponents(select);
  }

  // The application emoji behind a config key, resolved by name the way the
  // ticket panel resolves its own: "<:name:id>". discord.js given only an id
  // renders an application emoji as an empty box, because the name is what the
  // client matches on. An id that does not resolve to a named emoji is dropped
  // entirely, so a missing emoji shows nothing instead of a broken box.
  async emojiToken(emojiKey, guild = null) {
    const id = emojiKey ? this.app.config.emojis?.[emojiKey] : null;
    if (!id) return null;
    const scope = guild || this.app.client.guilds?.cache?.first?.() || null;
    const token = await resolveEmoji(this.app.client, id, scope).catch(() => null);
    return token && !isRawId(token) ? token : null;
  }

  async emojiTokens(keys, guild = null) {
    const out = {};
    for (const key of new Set((keys || []).filter(Boolean))) out[key] = await this.emojiToken(key, guild);
    return out;
  }

  // One fact line: the label on one side, the value in a pill on the other. The
  // hairline between facts is what makes a long card readable.
  addFact(container, [label, value], { first = false } = {}) {
    if (!first) container.addSeparatorComponents(divider());
    container.addSectionComponents(statRow(label, value));
    return container;
  }

  // One row of buttons for a group. Every button carries the room id in its
  // customId, so a press always resolves to the room it belongs to.
  controlRow(controls, rec, channelId, emojis = {}) {
    const row = new ActionRowBuilder();
    for (const def of controls) {
      const button = new ButtonBuilder()
        .setCustomId(`tv:${def.action}:${channelId}`)
        .setLabel(def.label(rec))
        .setStyle(def.action === 'delete' || def.action === 'close' ? ButtonStyle.Danger : ButtonStyle.Secondary);
      const emoji = emojis[def.emojiKey];
      if (emoji) button.setEmoji(emoji);
      row.addComponents(button);
    }
    return row;
  }

  // The bitrate menu: the current quality in the placeholder, the guild's tier
  // in the list. A tier-0 guild sees 64 and 96 only, because that is all
  // Discord will accept there.
  bitrateRow(channelId, rec = {}) {
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const max = maxBitrate(guild);
    const current = Number(rec.bitrate) || 0;
    const select = new StringSelectMenuBuilder()
      .setCustomId(`tvbitrate:${channelId}`)
      .setPlaceholder(current ? `Bitrate · ${current} kbps` : 'Bitrate');
    for (const kbps of BITRATE_STEPS) {
      if (kbps * 1000 > max) continue;
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(`${kbps} kbps`)
        .setValue(String(kbps))
        .setDescription(
          kbps === current ? 'Current' : kbps >= 256 ? 'Clearest' : kbps <= 64 ? 'Light on data' : 'Balanced',
        );
      select.addOptions(option);
    }
    return new ActionRowBuilder().addComponents(select);
  }

  // The room's type menu: the same five presets, switched from inside the room.
  // Owner only — a shared message cannot hide a control from the other members,
  // so the press itself is what refuses them.
  roomTypeRow(channelId, rec = {}, emojis = {}) {
    const list = types(this.app);
    const current = typeByKey(this.app, rec.typeKey);
    const select = new StringSelectMenuBuilder()
      .setCustomId(`tvroomtype:${channelId}`)
      .setPlaceholder(current ? `Room Type · ${current.label}` : 'Room Type');
    for (const type of list) {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(type.label)
        .setValue(type.key)
        .setDescription(
          `Limit ${type.defaults.limit || 'none'} · Chat ${chatLabel(type.defaults.chat)}${
            type.defaults.locked ? ' · Locked' : ''
          }`.slice(0, 100),
        );
      if (type.key === (current && current.key)) option.setDescription('Current type');
      const emoji = emojis[type.emojiKey];
      if (emoji) option.setEmoji(emoji);
      select.addOptions(option);
    }
    return new ActionRowBuilder().addComponents(select);
  }

  // Second card in a room: everything that is not about the people in it —
  // voice rules, chat, access, and the room's own settings. Kept on its own
  // message so the room card above stays a short list of who is inside.
  async buildVoicePanel(channelId) {
    const rec = this.getRecord(channelId) || {};
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const channel = guild ? this.channelOf(guild, channelId) : null;
    const members = channel ? this.roomMembers(channel) : [];
    const emojis = await this.emojiTokens(
      [
        'tvBlock',
        'tvUnblock',
        'tvWaiting',
        'tvTrusted',
        'tvChat',
        'tvPrivacy',
        'tvLimit',
        'tvRegion',
        'tvTime',
        'tvName',
        'tvDelete',
        'tvClose',
        'tvInvite',
        'tvClaim',
        'tvEdit',
        'tvTransfer',
        ...types(this.app).map((t) => t.emojiKey),
      ],
      guild,
    );

    const allMuted = members.length > 0 && members.every((m) => Boolean(m.voice?.serverMute));
    const autoDelete = rec.expiresAt
      ? `${Math.max(1, Math.round((Number(rec.expiresAt) - Date.now()) / 60000))} min`
      : 'Off';

    // The shortest list that still covers every setting: one row per concept,
    // a value only where there is a value to show, and every action in the one
    // menu under it. Discord caps a message at 40 components, which is what
    // keeps this to eleven rows.
    const rows = [
      statRow('Mute All', allMuted ? 'On' : 'Off', { emoji: emojis.tvBlock }),
      statRow('Speakers', String((rec.speakers || []).length || 'None'), { emoji: emojis.tvTrusted }),
      statRow('Chat Mode', chatLabel(rec.chatMode), { emoji: emojis.tvChat }),
      statRow('Lock', rec.locked ? 'Locked' : 'Open', { emoji: emojis.tvPrivacy }),
      statRow('Hide', rec.hidden ? 'Hidden' : 'Visible', { emoji: emojis.tvClose }),
      // Bitrate and Room Type are their own menus below; the menu itself states
      // the current value, so a row would say it twice.
      statRow('Region', channel?.rtcRegion || 'Auto', { emoji: emojis.tvRegion }),
      statRow('Waiting Room', rec.waiting ? 'On' : 'Off', { emoji: emojis.tvWaiting }),
      statRow('Auto-Delete', autoDelete, { emoji: emojis.tvTime }),
    ];

    const container = card({ accent: 0x2b2d31, title: 'Room Settings', subtitle: `<#${channelId}>` });
    for (const row of rows) container.addSectionComponents(row);

    container.addActionRowComponents(this.bitrateRow(channelId, rec));
    container.addActionRowComponents(this.roomTypeRow(channelId, rec, emojis));
    return { flags: MessageFlags.IsComponentsV2, components: [container] };
  }

  // Room actions live on their own card, every one of them visible: sixteen
  // actions behind a menu is hunting, and he does not want to hunt.
  async buildActionsPanel(channelId) {
    const rec = this.getRecord(channelId) || {};
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const channel = guild ? this.channelOf(guild, channelId) : null;
    const members = channel ? this.roomMembers(channel) : [];
    const emojis = await this.emojiTokens(
      ['tvBlock', 'tvUnblock', 'tvWaiting', 'tvTrusted', 'tvChat', 'tvDelete', 'tvPrivacy', 'tvClose'],
      guild,
    );
    emojis.tvInvite = await this.emojiToken('tvInvite', guild);
    emojis.tvClaim = await this.emojiToken('tvClaim', guild);
    emojis.tvRegion = await this.emojiToken('tvRegion', guild);
    emojis.tvTime = await this.emojiToken('tvTime', guild);
    emojis.tvEdit = await this.emojiToken('tvEdit', guild);
    emojis.tvName = await this.emojiToken('tvName', guild);
    emojis.tvTransfer = await this.emojiToken('tvTransfer', guild);
    const allMuted = members.length > 0 && members.every((m) => Boolean(m.voice?.serverMute));

    const buttons = this.actionButtons(rec, channelId, emojis, { allMuted });
    const container = card({ accent: 0x2b2d31, title: 'Room actions', subtitle: `<#${channelId}>` });
    for (let i = 0; i < buttons.length; i += 5) {
      container.addActionRowComponents(new ActionRowBuilder().addComponents(...buttons.slice(i, i + 5)));
    }
    return { flags: MessageFlags.IsComponentsV2, components: [container] };
  }

  // One button per action, in the order he sees them, each with its emoji and a
  // label that flips with the room's state.
  actionButtons(rec, channelId, emojis = {}, { allMuted = false } = {}) {
    const defs = [
      ['muteall', allMuted ? 'Unmute All' : 'Mute All', allMuted ? 'tvUnblock' : 'tvBlock', ButtonStyle.Secondary],
      ['joinmuted', rec.joinMuted ? 'Join Unmute' : 'Join Mute', 'tvWaiting', ButtonStyle.Secondary],
      ['speakers', 'Speakers', 'tvTrusted', ButtonStyle.Secondary],
      ['clearspeakers', 'Clear Spkrs', 'tvTrusted', ButtonStyle.Secondary],
      ['chat', 'Chat', 'tvChat', ButtonStyle.Secondary],
      ['clearchat', 'Clear Chat', 'tvDelete', ButtonStyle.Secondary],
      ['privacy', rec.locked ? 'Unlock' : 'Lock', 'tvPrivacy', ButtonStyle.Secondary],
      ['hide', rec.hidden ? 'Show' : 'Hide', 'tvClose', ButtonStyle.Secondary],
      ['invite', 'Link', 'tvInvite', ButtonStyle.Secondary],
      ['claim', 'Claim', 'tvClaim', ButtonStyle.Secondary],
      ['region', 'Region', 'tvRegion', ButtonStyle.Secondary],
      ['waiting', 'Waiting', 'tvWaiting', ButtonStyle.Secondary],
      ['time', 'Auto-Del', 'tvTime', ButtonStyle.Secondary],
      ['edit', 'Name/Limit', 'tvEdit', ButtonStyle.Secondary],
      ['name', 'Rename', 'tvName', ButtonStyle.Secondary],
      ['transferown', 'Transfer', 'tvTransfer', ButtonStyle.Primary],
    ];
    return defs.map(([action, label, emojiKey, style]) => {
      const button = new ButtonBuilder().setCustomId(`tv:${action}:${channelId}`).setLabel(label).setStyle(style);
      if (emojis[emojiKey]) button.setEmoji(emojis[emojiKey]);
      return button;
    });
  }

  // Kept for the older panels: the same actions as one menu.
  settingsActionRow(channelId, rec = {}, emojis = {}, { allMuted = false } = {}) {
    const option = (value, label, emojiKey) => {
      const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(value);
      if (emojis[emojiKey]) opt.setEmoji(emojis[emojiKey]);
      return opt;
    };
    const select = new StringSelectMenuBuilder()
      .setCustomId(`tvs:${channelId}`)
      .setPlaceholder('Room actions…')
      .addOptions(
        option(
          allMuted ? 'unmuteall' : 'muteall',
          allMuted ? 'Unmute All' : 'Mute All',
          allMuted ? 'tvUnblock' : 'tvBlock',
        ),
        option('joinmuted', rec.joinMuted ? 'Join Muted: Off' : 'Join Muted: On', 'tvWaiting'),
        option('speakers', 'Speakers', 'tvTrusted'),
        option('clearspeakers', 'Clear Speakers', 'tvTrusted'),
        option('chat', 'Chat Mode', 'tvChat'),
        option('clearchat', 'Clear Chat', 'tvDelete'),
        option('privacy', rec.locked ? 'Unlock Room' : 'Lock Room', 'tvPrivacy'),
        option('hide', rec.hidden ? 'Show Room' : 'Hide Room', 'tvClose'),
        option('invite', 'Room Link', 'tvInvite'),
        option('claim', 'Claim', 'tvClaim'),
        option('region', 'Region', 'tvRegion'),
        option('waiting', 'Waiting Room', 'tvWaiting'),
        option('time', 'Auto-Delete', 'tvTime'),
        option('edit', 'Edit Name & Limit', 'tvEdit'),
        option('name', 'Rename', 'tvName'),
        option('transferown', 'Transfer Ownership', 'tvTransfer'),
      );
    return new ActionRowBuilder().addComponents(select);
  }

  // Creates a personal room for `member`. The room type decides the defaults
  // (name, limit, lock, chat mode, join-muted, waiting room); the owner's
  // remembered choices from their previous room win over those defaults.
  async createForMember(guild, member, { typeKey = null } = {}) {
    const type = typeByKey(this.app, typeKey) || defaultType(this.app);
    const defaults = (type && type.defaults) || {};
    const memory = this.ownerMemory(member.id) || {};
    // The pattern's number is only spent when the pattern is what names the room.
    const generated = memory.name || defaults.name ? null : this.nextRoomNumber();
    const name = String(memory.name || defaults.name || roomNameFor(guild, { index: generated })).slice(0, 100);
    const limit = clampLimit(memory.limit === undefined || memory.limit === null ? defaults.limit : memory.limit, 0);
    const locked = memory.locked === undefined ? Boolean(defaults.locked) : Boolean(memory.locked);
    const chatMode = normalizeChat(memory.chat || defaults.chat);
    // Every overwrite carries an explicit type, so discord.js never has to look
    // the target up in a cache it may not have (see overwriteFor).
    const overwrites = [];
    const addOverwrite = async (id, perms, kind) => {
      const target = await this.overwriteFor(guild, id, kind);
      if (target) overwrites.push({ ...target, ...perms });
    };
    await addOverwrite(
      guild.id,
      {
        allow: ['ViewChannel', 'Speak', ...(locked ? [] : ['Connect'])],
        ...(locked ? { deny: ['Connect'] } : {}),
      },
      'role',
    );
    await addOverwrite(member.id, { allow: ['ViewChannel', 'Connect', 'Speak', 'Stream'] }, 'member');
    if (this.app.client.user?.id) {
      await addOverwrite(
        this.app.client.user.id,
        { allow: ['ViewChannel', 'Connect', 'Speak', 'ManageChannels'] },
        'member',
      );
    }
    // Staff can always see and join a room, locked or not.
    for (const roleId of this.staffRoleIds()) {
      if (roleId === guild.id) continue;
      await addOverwrite(roleId, { allow: ['ViewChannel', 'Connect', 'Speak', 'ManageChannels'] }, 'role');
    }
    // Every voice room lives in the VV category (1565806593726087300) only —
    // resolveVoiceCategory never lets a new room land anywhere else.
    const parentId = await resolveVoiceCategory(this.app, guild);
    const channel = await guild.channels.create({
      name,
      type: ChannelType.GuildVoice,
      ...(parentId ? { parent: parentId } : {}),
      ...(limit ? { userLimit: limit } : {}),
      permissionOverwrites: overwrites,
      reason: 'Temporary voice channel (TempVoice)',
    });
    const rec = {
      channelId: channel.id,
      guildId: guild.id,
      ownerId: member.id,
      typeKey: type ? type.key : null,
      name,
      limit,
      createdAt: Date.now(),
      locked,
      hidden: false,
      bitrate: Number(channel.bitrate) ? Math.round(Number(channel.bitrate) / 1000) : 64,
      chatMode,
      chatLocked: chatMode !== 'open',
      waiting: false,
      waitingRoomId: null,
      joinMuted: Boolean(defaults.joinMuted),
      allMuted: false,
      allDeafened: false,
      speakers: [],
      trusted: [],
      blocked: [],
      expiresAt: null,
      panelMessageId: null,
      controlPanelMessageId: null,
      voicePanelMessageId: null,
      actionsMessageId: null,
    };
    this.saveRecord(rec);
    let movedIn = false;
    try {
      // The press is the move: a member who is sitting in a voice channel is
      // carried into the room the press just made. Discord cannot move someone
      // who is not connected to voice at all, so that press leaves the room
      // waiting and the reply says so. `movedIn` is what the caller answers
      // from, so the panel never claims a move Discord refused.
      if (!member.voice?.channelId) {
        /* not in voice: there is nothing to move, and the reply says it */
      } else if (typeof member.voice.setChannel === 'function') {
        await member.voice.setChannel(channel);
        movedIn = true;
      } else if (member.voice) {
        member.voice.channelId = channel.id;
        movedIn = true;
      }
    } catch (err) {
      warn('tempVoice', `could not move ${member.id} into ${channel.id}`, err);
    }
    // Read by the caller, never stored: a spread copy (saveRecord) drops it.
    Object.defineProperty(rec, 'movedIn', { value: movedIn, enumerable: false, configurable: true });
    if (chatMode !== 'open') await this.applyChatMode(channel, rec).catch(() => {});
    if (defaults.waiting) await this.enableWaitingRoom(rec, channel).catch(() => {});
    if (Number(defaults.timeMinutes) > 0) {
      rec.expiresAt = Date.now() + Number(defaults.timeMinutes) * 60000;
      this.saveRecord(rec);
      this.scheduleExpiry(rec);
    }
    try {
      const panel = await channel.send(await this.buildPanel(channel.id));
      rec.panelMessageId = panel?.id || null;
      this.saveRecord(rec);
    } catch (err) {
      warn('tempVoice', `could not post the panel in ${channel.id}`, err);
    }
    // The same temp voice panel the trigger channel carries, posted inside the
    // room so the owner controls it from there too.
    await this.refreshControlPanel(channel, rec).catch((err) => warn('tempVoice', 'temp voice panel post failed', err));
    await this.refreshVoicePanel(channel, rec).catch((err) => warn('tempVoice', 'voice panel post failed', err));
    // Post the music panel in the temp voice room (requested).
    await this.postMusicPanel(channel, member).catch((err) => warn('tempVoice', 'music panel post failed', err));
    // Exactly one panel per room: sweep anything else we posted there.
    await this.enforceRoomPanels(channel).catch((err) => warn('tempVoice', 'panel sweep failed', err));
    this.rememberOwner(rec);
    tvStats.recordRoomOpen(this.app, { ownerId: member.id, name: member.displayName });
    this.logEvent('create', {
      member,
      roomName: name,
      roomId: channel.id,
      detail: `Type: ${type ? type.label : 'Public'} · Limit: ${limit || 'none'} · Chat: ${chatLabel(chatMode)}`,
    });
    return rec;
  }

  // When this bot claims a room it has no DB record for (the channel predates
  // us, or the record was lost), rebuild a local record from the channel —
  // the owner is the member permission overwrite the creator stamped on it.
  synthesizeRecord(channel) {
    const guild = channel?.guild;
    if (!channel || !guild) return null;
    const myId = this.app.client.user?.id;
    let ownerId = null;
    try {
      const overwrites = [...(channel.permissionOverwrites?.cache?.values?.() || [])];
      const isMemberOverwrite = (o) => o && String(o.id) !== String(guild.id) && String(o.id) !== String(myId);
      const memberOwned = overwrites.find((o) => isMemberOverwrite(o) && o.type === 1);
      const anyOwned = overwrites.find(isMemberOverwrite);
      ownerId = (memberOwned || anyOwned)?.id || null;
    } catch (_) {
      /* overwrites unreadable — owner stays unknown */
    }
    return {
      channelId: channel.id,
      guildId: guild.id,
      ownerId,
      typeKey: null,
      name: channel.name || null,
      limit: Number(channel.userLimit) || 0,
      createdAt: Date.now(),
      locked: false,
      hidden: false,
      bitrate: Number(channel.bitrate) ? Math.round(Number(channel.bitrate) / 1000) : 64,
      chatMode: 'open',
      chatLocked: false,
      waiting: false,
      waitingRoomId: null,
      joinMuted: false,
      allMuted: false,
      allDeafened: false,
      speakers: [],
      trusted: [],
      blocked: [],
      expiresAt: null,
      panelMessageId: null,
      controlPanelMessageId: null,
      voicePanelMessageId: null,
    };
  }

  // Posts (once) this bot's TempVoice control panel into a claimed room and
  // sweeps any extra cards of ours, keeping exactly one panel per room.
  async ensureRoomPanel(channel) {
    if (!channel || typeof channel.send !== 'function') return null;
    let rec = this.getRecord(channel.id);
    if (!rec) {
      rec = this.synthesizeRecord(channel);
      if (rec) this.saveRecord(rec);
    }
    if (rec?.panelMessageId && typeof channel.messages?.fetch === 'function') {
      const existing = await channel.messages.fetch(rec.panelMessageId).catch(() => null);
      if (existing) return existing;
    }
    const panel = await channel.send(await this.buildPanel(channel.id));
    if (rec) {
      rec.panelMessageId = panel?.id || null;
      this.saveRecord(rec);
    }
    await this.refreshControlPanel(channel, rec).catch(() => {});
    await this.refreshVoicePanel(channel, rec).catch(() => {});
    await this.enforceRoomPanels(channel).catch(() => {});
    return panel;
  }

  // Every temp room keeps exactly its TempVoice control panel (+ music panel) in its chat.
  // Any other bot card (a stray help message, a duplicate panel) is swept away.
  async enforceRoomPanels(channel) {
    try {
      if (!channel || typeof channel.messages?.fetch !== 'function') return;
      const keep = new Set();
      const rec = this.getRecord(channel.id);
      if (rec?.panelMessageId) keep.add(String(rec.panelMessageId));
      if (rec?.controlPanelMessageId) keep.add(String(rec.controlPanelMessageId));
      if (rec?.musicPanelMessageId) keep.add(String(rec.musicPanelMessageId));
      if (rec?.voicePanelMessageId) keep.add(String(rec.voicePanelMessageId));
      if (rec?.actionsMessageId) keep.add(String(rec.actionsMessageId));
      const me = this.app.client.user?.id;
      const msgs = await channel.messages.fetch({ limit: 50 });
      for (const msg of msgs.values()) {
        if (msg.deleted) continue;
        if (me && msg.author?.id && String(msg.author.id) !== String(me)) continue;
        if (!Array.isArray(msg.components) || msg.components.length === 0) continue;
        if (keep.has(String(msg.id))) continue;
        if (typeof msg.delete === 'function') await msg.delete().catch(() => {});
      }
    } catch (err) {
      warn('tempVoice', 'room panel sweep failed', err);
    }
  }

  async postMusicPanel(channel, member, { force = false } = {}) {
    if (!channel || typeof channel.send !== 'function') return null;
    const rec = this.getRecord(channel.id);
    if (!force && rec?.musicPanelMessageId) return null;
    const music = this.app.music;
    const { buildPanel } = require('../musicbot/music/panel');
    const config =
      music && music.config
        ? music.config
        : {
            embedColor: '#2b2d31',
            defaultVolume: 70,
            maxVolume: 200,
            defaultLoopMode: 'off',
            panel: {
              title: 'Music Panel',
              showThumbnail: true,
              showProgressBar: true,
              footer: 'Glory',
              credit: '',
            },
          };
    // If a guild player exists, post/update through PanelManager so it stays live.
    const guildId = channel.guildId || channel.guild?.id;
    const player = music?.services?.players?.get?.(guildId);
    let msg = null;
    if (player && music?.services?.panel) {
      try {
        msg = await music.services.panel.sendPanel(player, channel);
      } catch (err) {
        warn('tempVoice', 'live music panel post failed, falling back to static', err);
      }
    }
    if (!msg) {
      const idleSnapshot = {
        status: 'idle',
        current: null,
        elapsedMs: 0,
        volume: config.defaultVolume ?? 70,
        loopMode: config.defaultLoopMode || 'off',
        queue: [],
        queueSize: 0,
        connectedChannelId: channel.id,
      };
      const payload = buildPanel(idleSnapshot, config);
      msg = await channel.send(payload);
    }
    const rec2 = this.getRecord(channel.id);
    if (rec2 && msg?.id) {
      rec2.musicPanelMessageId = msg.id;
      this.saveRecord(rec2);
    }
    return msg;
  }

  // CREATE VOICE button (or a room-type pick from the lobby select menu): the
  // clicker must be sitting in a voice channel; they get their own room of the
  // chosen type, with that type's defaults and their own remembered choices.
  async handleCreate(interaction, { typeKey = null } = {}) {
    const guild = interaction.guild;
    const userId = interaction.user?.id;
    if (!guild || !userId) return ephem(interaction, 'This panel is no longer available.');
    const member = interaction.member || this.memberOf(guild.id, userId);
    const type = typeByKey(this.app, typeKey) || defaultType(this.app);
    const inVoice = Boolean(member?.voice?.channelId);
    // A room they already own is reused, and the press is what puts them in it.
    const owned = await this.findOwnedRoom(guild, userId);
    if (owned) {
      const room = await this.fetchChannel(guild, owned.channelId).catch(() => null);
      if (!room) {
        // The channel is gone; the loop below prunes the dead record.
      } else if (!inVoice) {
        return ephem(
          interaction,
          `Your room <#${owned.channelId}> already exists — join a voice channel and press **Create Room** to be moved straight into it.`,
        );
      } else {
        if (member.voice.channelId === room.id) {
          return ephem(interaction, `You are already in your room <#${room.id}>.`);
        }
        try {
          if (typeof member.voice?.setChannel === 'function') await member.voice.setChannel(room);
          else if (member.voice) member.voice.channelId = room.id;
        } catch (err) {
          warn('tempVoice', `could not move ${member.id} into ${room.id}`, err);
          return ephem(interaction, diag.describe(err, 'move'));
        }
        return ephem(interaction, `Moved you into your room <#${room.id}>.`);
      }
    }
    for (const rec of Object.values(this.table().all())) {
      if (!rec || rec.guildId !== guild.id || rec.ownerId !== userId) continue;
      // Stale record whose channel is gone: clean it up and let the owner make a new room.
      await this.removeWaitingRoom(rec, 'Temp voice room no longer exists');
      this.deleteRecord(rec.channelId);
    }
    // The bot's own permissions in the category and the position of its top
    // role are read first, but the create is still attempted: a preflight can
    // be wrong about a room that would have worked, and refusing it would be
    // worse than the message it saves. When the create really fails, the
    // preflight's finding is what explains it.
    const categoryId = await resolveVoiceCategory(this.app, guild).catch(() => null);
    const preflight = diag.preflightCreate(guild, categoryId, { roleIds: this.staffRoleIds() });
    // Read before the create: createForMember moves the member into the room it
    // just made, so afterwards everyone looks like they were already in voice.
    const wasInVoice = Boolean(member?.voice?.channelId);
    let rec;
    try {
      rec = await this.createForMember(guild, member, { typeKey: type ? type.key : null });
    } catch (err) {
      const category = categoryId ? guild.channels?.cache?.get?.(String(categoryId)) : null;
      const target = category ? `category "${category.name}" (${category.id})` : `server (${guild.id})`;
      warn(
        'tempVoice',
        `CREATE VOICE failed for ${member?.id || userId} in ${target} [code=${err?.code ?? '-'} status=${err?.httpStatus ?? err?.status ?? '-'} raw=${err?.rawError?.message || err?.message || '-'}]`,
        err,
      );
      const raw = diag.detail(err, { target, action: 'create' });
      if (!preflight.ok) {
        // The preflight already knows what is missing and where; the raw error
        // rides underneath so nothing is hidden.
        warn('tempVoice', `CREATE VOICE preflight (${preflight.reason})`, new Error(preflight.line));
        return ephem(interaction, `${preflight.line}\n${raw}`);
      }
      return ephem(interaction, `${diag.describe(err, 'create', { guild, roleIds: this.staffRoleIds() })}\n${raw}`);
    }
    // Not in a voice channel: Discord cannot move a member who is not connected
    // to voice, so the room is built and waiting and the reply is the link.
    if (!wasInVoice) {
      return ephem(
        interaction,
        `Your room is ready: <#${rec.channelId}>. You are not in a voice channel, so I could not move you in — join it from the channel list.`,
      );
    }
    // In voice but Discord refused the move: say that, never claim they are in.
    if (!rec.movedIn) {
      return ephem(
        interaction,
        `Your room <#${rec.channelId}> (${type ? type.label : 'Public'}) is ready, but I could not move you into it — join it from the channel list.`,
      );
    }
    return ephem(
      interaction,
      `Your room <#${rec.channelId}> (${type ? type.label : 'Public'}) is ready and you are in it — open its chat for the controls.`,
    );
  }

  // Which room a panel menu acts on, in order: the room whose chat the press
  // came from, the room the presser owns, then the room the presser is sitting
  // in (that last one is what lets CLAIM work from the panel channel).
  async panelRoomId(guild, userId, interaction) {
    const here = String(interaction.channelId || interaction.channel?.id || '');
    const hereRec = here ? this.getRecord(here) : null;
    if (hereRec && hereRec.guildId === guild.id) return hereRec.channelId;
    const owned = await this.findOwnedRoom(guild, userId).catch(() => null);
    if (owned) return owned.channelId;
    const member = interaction.member || this.memberOf(guild.id, userId);
    const seated = this.memberChannelId(member);
    const seatedRec = seated ? this.getRecord(seated) : null;
    if (seatedRec && seatedRec.guildId === guild.id) return seatedRec.channelId;
    return null;
  }

  // A member's live room, if they still own one.
  async findOwnedRoom(guild, ownerId) {
    if (!guild || !ownerId) return null;
    for (const rec of Object.values(this.table().all())) {
      if (!rec || rec.guildId !== guild.id || rec.ownerId !== ownerId) continue;
      const channel = await this.fetchChannel(guild, rec.channelId).catch(() => null);
      if (channel) return rec;
    }
    return null;
  }

  // Panel room visibility while the owner is still editing the setup:
  // DB override (set by `.tvpanel hide|show`) wins over config default.
  panelHidden() {
    const stored = this.app.store.getPath('settings.tempVoicePanelHidden');
    if (typeof stored === 'boolean') return stored;
    return this.app.config.tempVoicePanelHidden === true;
  }

  // Puts the panel room first in its category: visible and read-only for
  // regular members, writable by staff + bot. `hidden` (config or an explicit
  // `.tvpanel hide`) is the only mode that hides the room from regular members.
  async applyPanelRoomStyle(channel) {
    if (!channel) return;
    try {
      if (typeof channel.setPosition === 'function') {
        await channel.setPosition(0, { reason: 'Glory TempVoice panel room first' });
      }
    } catch (err) {
      warn('tempVoice', `could not move panel room ${channel.id} to the top`, err);
    }
    if (typeof channel.permissionOverwrites?.edit !== 'function' || !channel.guild) return;
    const hidden = this.panelHidden();
    const guild = channel.guild;
    const staffRole = this.app.config.permissions?.staffManagerRole;
    const adminRole = this.app.config.roles?.admin;
    const roleExists = (id) => Boolean(id && guild.roles?.cache?.has?.(id));
    const edits = [
      [guild.id, { ViewChannel: !hidden, SendMessages: false }, 'role'],
      ...(roleExists(staffRole) && staffRole !== guild.id
        ? [[staffRole, { ViewChannel: true, SendMessages: true }, 'role']]
        : []),
      ...(roleExists(adminRole) && adminRole !== guild.id && adminRole !== staffRole
        ? [[adminRole, { ViewChannel: true, SendMessages: true }, 'role']]
        : []),
      ...(this.app.client.user?.id
        ? [[this.app.client.user.id, { ViewChannel: true, SendMessages: true }, 'member']]
        : []),
    ];
    for (const [targetId, perms, kind] of edits) {
      // Same rule as everywhere else: the type is stated, so discord.js never
      // resolves the target out of a cache that may not have it.
      const target = await this.overwriteFor(guild, targetId, kind);
      if (!target) continue;
      try {
        await channel.permissionOverwrites.edit(target.id, perms, { type: target.type });
      } catch (err) {
        warn('tempVoice', `panel room overwrite for ${targetId} failed`, err);
      }
    }
  }

  // Resolves the configured panel destination to a messageable channel.
  // The configured ID may be a category: then the panel goes into its
  // `temp-voice-panel` text room (created inside the category when missing),
  // since categories themselves cannot receive messages.
  async resolvePanelChannel() {
    const app = this.app;
    const channelId = app.config.channels?.tempVoicePanel;
    if (!channelId) return null;
    let channel = app.client.channels.cache.get(channelId) || null;
    if (!channel) {
      try {
        channel = await app.client.channels.fetch(channelId);
      } catch (err) {
        warn(
          'tempVoice',
          `panel channel ${channelId} unavailable: ${err.message} (check the ID is in this server and the bot can see it)`,
        );
        return null;
      }
    }
    if (!channel) return null;
    if (channel.type === ChannelType.GuildCategory) {
      const guild = channel.guild;
      const existing = guild
        ? [...guild.channels.cache.values()].find(
            (ch) => ch.parentId === channel.id && ch.type === ChannelType.GuildText && ch.name === 'temp-voice-panel',
          )
        : null;
      if (existing) return existing;
      if (typeof channel.children?.create === 'function') {
        return channel.children.create({
          name: 'temp-voice-panel',
          type: ChannelType.GuildText,
          reason: 'Glory TempVoice lobby panel',
        });
      }
      warn('tempVoice', `panel category ${channelId} has no temp-voice-panel room and cannot create one`);
      return null;
    }
    if (typeof channel.send !== 'function') {
      warn('tempVoice', `panel channel ${channelId} cannot receive messages (type=${channel.type})`);
      return null;
    }
    return channel;
  }

  // Deletes old lobby panels left in the channel (only our own messages that
  // carry the tvcreate button). Returns how many were removed.
  async sweepOldPanels(channel) {
    if (typeof channel.messages?.fetch !== 'function') return 0;
    let removed = 0;
    try {
      const msgs = await channel.messages.fetch({ limit: 50 });
      const me = String(this.app.client?.user?.id || '');
      for (const msg of msgs.values()) {
        if (msg.deleted) continue;
        if (me && msg.author?.id && String(msg.author.id) !== me) continue;
        const raw = JSON.stringify(msg.components || []);
        if (!raw.includes('tvcreate') && !raw.includes(PANEL_SELECT_PREFIX)) continue;
        if (typeof msg.delete !== 'function') continue;
        if (
          await msg
            .delete()
            .then(() => true)
            .catch(() => false)
        )
          removed += 1;
      }
    } catch (_) {
      /* best effort */
    }
    return removed;
  }

  // Posts (or refreshes) the lobby panel in the configured panel text
  // channel (config.channels.tempVoicePanel). The message ID is stored in
  // the DB so restarts edit the same message instead of duplicating it.
  async ensurePanelChannel() {
    const app = this.app;
    const channel = await this.resolvePanelChannel();
    if (!channel) return null;
    const channelId = channel.id;
    await this.applyPanelRoomStyle(channel);
    const stored = app.store.getPath('settings.tempVoicePanel') || {};
    if (stored.channelId === channelId && stored.messageId && typeof channel.messages?.fetch === 'function') {
      try {
        const msg = await channel.messages.fetch(stored.messageId);
        const payload = await this.buildPanel(null, { lobby: true });
        delete payload.flags; // updates must not set flags on an already-V2 message
        await msg.edit(payload);
        return { channel, message: msg, created: false };
      } catch (err) {
        // Deleted or unreadable message: say why, then clean up and repost once.
        warn('tempVoice', `saved panel ${stored.messageId} could not be refreshed (${err.message}); replacing it`, err);
        try {
          const old = await channel.messages.fetch(stored.messageId);
          if (old && typeof old.delete === 'function') await old.delete();
        } catch (_) {
          /* already gone */
        }
      }
    }
    // Never pile up panels: drop the copies previous restarts left behind,
    // then post exactly one fresh panel.
    const swept = await this.sweepOldPanels(channel);
    if (swept) console.log(`[tempVoice] removed ${swept} old panel message(s)`);
    const msg = await channel.send(await this.buildPanel(null, { lobby: true }));
    app.store.setPath('settings.tempVoicePanel', { channelId, messageId: msg.id });
    console.log(`[tempVoice] panel posted in <#${channelId}>`);
    return { channel, message: msg, created: true };
  }

  async handleVoiceState(oldState, newState) {
    const guild = (newState && newState.guild) || (oldState && oldState.guild);
    const member = (newState && newState.member) || (oldState && oldState.member);
    if (!guild || !member || member.user?.bot) return;
    const fromId = oldState?.channelId || null;
    const toId = newState?.channelId || null;
    if (fromId === toId) return;

    // Leaving a temp room: close the stats session, then the owner's departure
    // takes the whole suite with them (room + waiting room + record), and an
    // empty room still goes too.
    if (fromId) {
      const oldRec = this.getRecord(fromId);
      if (oldRec && oldRec.guildId === guild.id) {
        tvStats.endSession(this.app, { memberId: member.id });
        this.logEvent('leave', {
          member,
          roomName: oldRec.name,
          roomId: fromId,
          detail: 'Left the room',
        });
        // Stepping into the suite's own waiting room is not a departure.
        const ownerLeft = oldRec.ownerId === member.id && (!toId || toId !== oldRec.waitingRoomId);
        const channel = this.channelOf(guild, fromId);
        const size = channel?.members?.size;
        if (ownerLeft || size === 0) {
          await this.deleteChannel(
            guild.id,
            fromId,
            ownerLeft ? 'Temporary voice channel closed (owner left)' : 'Temporary voice channel closed (empty)',
          ).catch((err) => warn('tempVoice', 'room delete failed', err));
        }
      }
    }

    // Joining a voice channel never opens a room and never moves anybody. The
    // CREATE VOICE button is the only thing that does either — that is what
    // keeps the trigger channel (and the music room it shares an id with) safe
    // to sit in.

    // Blocked / waiting-room / voice-rule handling for temp rooms.
    const joinedRec = toId ? this.getRecord(toId) : null;
    if (joinedRec && joinedRec.guildId === guild.id) {
      const isOwner = joinedRec.ownerId === member.id;
      const isTrusted = (joinedRec.trusted || []).includes(member.id);
      if (!isOwner && (joinedRec.blocked || []).includes(member.id)) {
        if (typeof member.voice?.disconnect === 'function')
          await member.voice.disconnect('Blocked from this temporary voice channel').catch(() => {});
        return;
      }
      if (!isOwner && !isTrusted && joinedRec.waiting && joinedRec.waitingRoomId) {
        const waiting = await this.fetchChannel(guild, joinedRec.waitingRoomId);
        if (waiting && typeof member.voice?.setChannel === 'function') {
          await member.voice.setChannel(waiting).catch(() => {});
          return;
        }
      }
      // Join-muted, mute-all and the speaker allowlist apply on entry.
      await this.applyJoinVoiceState(joinedRec, member);
      tvStats.startSession(this.app, { memberId: member.id, roomId: toId, name: member.displayName });
      this.logEvent('join', {
        member,
        roomName: joinedRec.name,
        roomId: toId,
        detail: 'Joined the room',
      });
      // Ensure music panel exists in this temp voice room.
      if (!joinedRec.musicPanelMessageId) {
        const ch = this.channelOf(guild, toId) || (await this.fetchChannel(guild, toId));
        if (ch) this.postMusicPanel(ch, member).catch((err) => warn('tempVoice', 'music panel on join failed', err));
      }
    }
  }

  // ----- roles, owner memory and voice rules -----

  // Roles that may control any room even when it is locked.
  staffRoleIds() {
    const cfg = this.app.config || {};
    const ids = new Set();
    const admin = cfg.roles && cfg.roles.admin;
    if (admin) ids.add(String(admin));
    for (const id of (cfg.permissions && cfg.permissions.roleManagerRoles) || []) if (id) ids.add(String(id));
    for (const key of ['staffManagerRole', 'coinsManagerRole', 'shopManagerRole']) {
      const id = cfg.permissions && cfg.permissions[key];
      if (id) ids.add(String(id));
    }
    const extra = cfg.tempVoice && cfg.tempVoice.adminRoles;
    if (Array.isArray(extra)) for (const id of extra) if (id) ids.add(String(id));
    return [...ids];
  }

  // Roles that are never muted by mute-all / join-muted.
  exemptRoleIds() {
    const extra = (this.app.config.tempVoice && this.app.config.tempVoice.exemptRoles) || [];
    const ids = new Set(this.staffRoleIds());
    if (Array.isArray(extra)) for (const id of extra) if (id) ids.add(String(id));
    return [...ids];
  }

  isStaff(member) {
    if (!member) return false;
    if (member.guild && member.guild.ownerId && member.guild.ownerId === member.id) return true;
    try {
      if (member.permissions?.has?.('Administrator') || member.permissions?.has?.('ManageChannels')) return true;
    } catch (_) {
      /* permissions unreadable — fall through to the role check */
    }
    return this.staffRoleIds().some((id) => member.roles?.cache?.has?.(id));
  }

  isExempt(member) {
    if (!member) return false;
    if (this.isStaff(member)) return true;
    return this.exemptRoleIds().some((id) => member.roles?.cache?.has?.(id));
  }

  memberOf(guildId, userId) {
    const guild = this.app.client.guilds.cache.get(String(guildId));
    return guild?.members?.cache?.get?.(String(userId)) || null;
  }

  // The next room number for the name pattern ("Glory TempVc #7"). Kept in the
  // store so a restart never hands out the same number twice.
  nextRoomNumber() {
    const key = 'settings.tempVoiceRoomNumber';
    const current = Number(this.app.store.getPath(key)) || 0;
    const next = current + 1;
    this.app.store.setPath(key, next);
    return next;
  }

  // The owner's remembered choices from their last room: name, limit, lock and
  // chat mode. Their next room opens the way they left the previous one.
  ownerMemory(ownerId) {
    if (!ownerId) return null;
    const memory = this.app.store.collection('tempVoiceOwners').get(String(ownerId));
    return memory && typeof memory === 'object' ? memory : null;
  }

  rememberOwner(rec) {
    if (!rec || !rec.ownerId) return null;
    // Only a name the owner actually chose is remembered: the build's own
    // default and the generated "Glory TempVc #N" pattern are not choices.
    const chosen =
      rec.name && rec.name !== DEFAULT_ROOM_NAME && !String(rec.name).startsWith(ROOM_NAME_PREFIX) ? rec.name : null;
    const entry = {
      name: chosen,
      limit: Number(rec.limit) || 0,
      locked: Boolean(rec.locked),
      chat: normalizeChat(rec.chatMode),
      typeKey: rec.typeKey || null,
      updatedAt: Date.now(),
    };
    this.app.store.collection('tempVoiceOwners').set(String(rec.ownerId), entry);
    return entry;
  }

  logEvent(key, entry) {
    return tvLog.logEvent(this.app, key, entry);
  }

  // Applies a chat mode (open / locked / none) to the room's text chat.
  // Discord cannot remove a voice channel's built-in text chat, so "none" means
  // members can neither read nor write it while the owner, trusted members and
  // staff keep access — otherwise the control panel itself would disappear.
  async applyChatMode(channel, rec) {
    const guild = channel && channel.guild;
    if (!guild || !rec) return false;
    const mode = normalizeChat(rec.chatMode);
    const open = mode === 'open';
    await this.setOverwrite(
      channel,
      guild.id,
      {
        SendMessages: open ? null : false,
        AddReactions: open ? null : false,
        AttachFiles: open ? null : false,
        ReadMessageHistory: mode === 'none' ? false : null,
      },
      'role',
    );
    const keep = new Set([rec.ownerId, ...(rec.trusted || [])].filter(Boolean).map(String));
    for (const id of keep) {
      await this.setOverwrite(
        channel,
        id,
        { ViewChannel: true, ReadMessageHistory: true, SendMessages: true },
        'member',
      );
    }
    for (const roleId of this.staffRoleIds()) {
      if (roleId === guild.id) continue;
      await this.setOverwrite(
        channel,
        roleId,
        { ViewChannel: true, ReadMessageHistory: true, SendMessages: true },
        'role',
      );
    }
    return true;
  }

  // Server-mutes / deafens one member (falls back to the state fields when the
  // mock or an old gateway payload has no setter).
  async setMemberVoice(member, { mute, deaf }) {
    const voice = member && member.voice;
    if (!voice) return false;
    let ok = false;
    try {
      if (mute !== undefined) {
        if (typeof voice.setMute === 'function') await voice.setMute(mute, 'TempVoice');
        else voice.serverMute = mute;
        ok = true;
      }
      if (deaf !== undefined) {
        if (typeof voice.setDeaf === 'function') await voice.setDeaf(deaf, 'TempVoice');
        else voice.serverDeaf = deaf;
        ok = true;
      }
    } catch (err) {
      warn('tempVoice', `could not change the voice state of ${member.id}`, err);
      return false;
    }
    return ok;
  }

  roomMembers(channel) {
    return channel && channel.members && channel.members.values ? [...channel.members.values()] : [];
  }

  // Mute and deafen everyone in one press — the same press undoes it. Staff,
  // exempt roles and the owner's chosen speakers are left alone.
  async setEveryoneMuted(rec, channel, { muted }) {
    let changed = 0;
    for (const member of this.roomMembers(channel)) {
      if (!member || !member.id) continue;
      if (String(member.id) === String(this.app.client.user?.id)) continue;
      if (this.isExempt(member)) continue;
      if (muted && (rec.speakers || []).includes(member.id)) continue;
      if (await this.setMemberVoice(member, { mute: muted, deaf: muted })) changed += 1;
    }
    rec.allMuted = Boolean(muted);
    rec.allDeafened = Boolean(muted);
    this.saveRecord(rec);
    return changed;
  }

  // Who may speak: everyone else in the room is server-muted. An empty list
  // means the whole room may speak again (unless mute-all is on).
  async applySpeakers(rec, channel) {
    const allowed = new Set((rec.speakers || []).map(String));
    for (const member of this.roomMembers(channel)) {
      if (!member || !member.id) continue;
      if (String(member.id) === String(this.app.client.user?.id)) continue;
      if (this.isExempt(member)) continue;
      const maySpeak = allowed.size === 0 ? !rec.allMuted : allowed.has(String(member.id));
      await this.setMemberVoice(member, { mute: !maySpeak });
    }
    this.saveRecord(rec);
    return allowed.size;
  }

  // The room's voice rules applied to one member who just joined.
  async applyJoinVoiceState(rec, member) {
    if (!rec || !member || this.isExempt(member)) return;
    const isOwner = rec.ownerId === member.id;
    const isTrusted = (rec.trusted || []).includes(member.id);
    const isSpeaker = (rec.speakers || []).includes(member.id);
    const hasSpeakers = (rec.speakers || []).length > 0;
    if (rec.allMuted && !isSpeaker) {
      await this.setMemberVoice(member, { mute: true, deaf: true });
      return;
    }
    if (hasSpeakers && !isSpeaker && !isOwner && !isTrusted) {
      await this.setMemberVoice(member, { mute: true });
      return;
    }
    if (rec.joinMuted && !isOwner && !isTrusted && !isSpeaker) {
      await this.setMemberVoice(member, { mute: true });
    }
  }

  // Posts (or refreshes) the temp voice panel inside a room, so the owner can
  // drive the room from its own chat as well as from the panel channel. One
  // message, edited in place for the rest of the room's life.
  async refreshControlPanel(channel, rec = null) {
    const record = rec || this.getRecord(channel && channel.id);
    if (!record || !channel || typeof channel.send !== 'function') return null;
    return this.postOrEdit(
      channel,
      record,
      'controlPanelMessageId',
      await this.buildControlPanel(record.channelId),
      'temp voice panel',
    );
  }

  // Posts (or refreshes) the room's second card: voice + chat controls.
  async refreshVoicePanel(channel, rec = null) {
    const record = rec || this.getRecord(channel && channel.id);
    if (!record || !channel || typeof channel.send !== 'function') return null;
    const settings = await this.buildVoicePanel(record.channelId);
    const msg = await this.postOrEdit(channel, record, 'voicePanelMessageId', settings, 'voice panel');
    await this.postOrEdit(
      channel,
      record,
      'actionsMessageId',
      await this.buildActionsPanel(record.channelId),
      'room actions',
    );
    return msg;
  }

  // Post the card once, then edit that same message forever.
  async postOrEdit(channel, record, key, payload, label) {
    if (record[key] && typeof channel.messages?.fetch === 'function') {
      const existing = await channel.messages.fetch(String(record[key])).catch(() => null);
      if (existing && typeof existing.edit === 'function') {
        delete payload.flags; // an update must not re-set flags on a V2 message
        await existing.edit(payload).catch((err) => warn('tempVoice', `${label} refresh failed`, err));
        return existing;
      }
    }
    const msg = await channel.send(payload).catch((err) => {
      warn('tempVoice', `${label} post failed`, err);
      return null;
    });
    if (msg && msg.id) {
      record[key] = msg.id;
      this.saveRecord(record);
    }
    return msg;
  }

  // Waiting room creation, shared by the WAITING button and by a room type whose
  // defaults park newcomers outside until the owner invites them in.
  async enableWaitingRoom(rec, channel) {
    const guild = channel && channel.guild;
    if (!guild || !rec) return null;
    // Waiting rooms sit in the same VV category as every other voice room.
    const parentId = (await resolveVoiceCategory(this.app, guild)) || channel.parentId || null;
    const waiting = await guild.channels.create({
      name: `${channel.name} waiting`.slice(0, 100),
      type: ChannelType.GuildVoice,
      ...(parentId ? { parent: parentId } : {}),
      reason: 'TempVoice waiting room',
    });
    rec.waiting = true;
    rec.waitingRoomId = waiting.id;
    this.saveRecord(rec);
    return waiting;
  }

  // Clears the room chat without touching our own panels.
  async clearChat(channel, rec) {
    if (!channel || typeof channel.messages?.fetch !== 'function') return 0;
    const keep = new Set(
      [
        rec && rec.panelMessageId,
        rec && rec.controlPanelMessageId,
        rec && rec.voicePanelMessageId,
        rec && rec.musicPanelMessageId,
      ]
        .filter(Boolean)
        .map(String),
    );
    const fetched = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!fetched) return 0;
    const targets = [...fetched.values()].filter((msg) => !msg.deleted && !keep.has(String(msg.id)));
    if (targets.length === 0) return 0;
    if (typeof channel.bulkDelete === 'function') {
      const removed = await channel.bulkDelete(targets).catch(() => null);
      if (removed) return targets.length;
    }
    let removed = 0;
    for (const msg of targets) {
      if (
        await msg
          .delete()
          .then(() => true)
          .catch(() => false)
      )
        removed += 1;
    }
    return removed;
  }

  // Re-applies the stored setup channel ids after a restart and warns about any
  // setup channel that disappeared while the bot was offline.
  async applyStoredSetup() {
    tvSetup.applyStored(this.app);
    const guild = this.app.client.guilds.cache.first?.() || null;
    if (!guild) return [];
    const missing = await tvSetup.checkHealth(this.app, guild).catch(() => []);
    if (missing.length) await tvSetup.warnMissing(this.app, guild, missing).catch(() => false);
    return missing;
  }

  // ----- panel interactions -----

  // Owner and trusted members control a room; staff roles control any room,
  // locked or not.
  canControl(rec, userId, member = null) {
    if (!rec) return false;
    if (rec.ownerId === userId) return true;
    if ((rec.trusted || []).includes(userId)) return true;
    return this.isStaff(member || this.memberOf(rec.guildId, userId));
  }

  async targetMember(guild, raw) {
    const text = String(raw || '').trim();
    const m = text.match(/^<@!?(\d{17,20})>$/) || text.match(/^(\d{17,20})$/);
    const id = m ? m[1] : null;
    if (!id) return null;
    return guild.members.cache.get(id) || (await guild.members.fetch(id).catch(() => null));
  }

  // A permission overwrite target discord.js can always resolve.
  //
  // discord.js looks an overwrite target up in cache unless its type is stated,
  // and throws at the user when it is not there: "Supplied parameter is not a
  // cached User or Role" while creating a channel, "User nor a Role" while
  // editing one. That hits a member who joined while the bot was offline, the
  // guild owner, or a role nobody fetched yet. So the target is looked up in
  // cache, fetched once if it is missing, and the type is always passed on.
  // A target that really is gone is skipped with a logged warning instead of
  // throwing in the member's face.
  async overwriteFor(guild, id, kind = 'member') {
    const raw = String(id || '');
    if (!raw || !guild) return null;
    const isRole = kind === 'role' || raw === String(guild.id);
    if (isRole) {
      const role = guild.roles?.cache?.get?.(raw) || (await guild.roles?.fetch?.(raw).catch(() => null));
      if (role || raw === String(guild.id)) return { id: raw, type: OverwriteType.Role };
      warn('tempVoice', `overwrite skipped: role ${raw} is not in this server`);
      return null;
    }
    const member = guild.members?.cache?.get?.(raw) || (await guild.members?.fetch?.(raw).catch(() => null));
    if (!member) {
      // An id with a type needs no cache at all, and skipping the owner's own
      // overwrite would hand them a room they cannot enter. So the overwrite is
      // still written, and the miss is only logged.
      warn('tempVoice', `overwrite written for member ${raw} without a cached member`);
    }
    return { id: raw, type: OverwriteType.Member };
  }

  async setOverwrite(channel, targetId, perms, kind = 'member') {
    if (!channel || typeof channel.permissionOverwrites?.edit !== 'function') return false;
    const target = await this.overwriteFor(channel.guild, targetId, kind);
    if (!target) return false;
    try {
      await channel.permissionOverwrites.edit(target.id, perms, { type: target.type });
      return true;
    } catch (err) {
      warn('tempVoice', `overwrite ${targetId} on ${channel.id} failed`, err);
      return false;
    }
  }

  // The same overwrite write, but it says what Discord answered instead of
  // swallowing it: the panel must never claim a room was locked when the write
  // itself was refused.
  async setOverwriteOrFail(channel, targetId, perms, action, kind = 'member') {
    if (!channel || typeof channel.permissionOverwrites?.edit !== 'function') return null;
    const target = await this.overwriteFor(channel.guild, targetId, kind);
    if (!target) return null;
    try {
      await channel.permissionOverwrites.edit(target.id, perms, { type: target.type });
      return null;
    } catch (err) {
      warn('tempVoice', `overwrite ${targetId} on ${channel.id} failed`, err);
      return diag.describe(err, action);
    }
  }

  // Lock and hide are one @everyone overwrite each. Both record the new state
  // only after Discord accepted it, and both answer with the real reason when
  // it did not.
  async applyLock(channel, rec, locked) {
    const failure = await this.setOverwriteOrFail(
      channel,
      channel.guild.id,
      { Connect: locked ? false : null },
      'privacy',
      'role',
    );
    if (failure) return failure;
    rec.locked = locked;
    this.saveRecord(rec);
    return null;
  }

  async applyVisibility(channel, rec, hidden) {
    const failure = await this.setOverwriteOrFail(
      channel,
      channel.guild.id,
      { ViewChannel: hidden ? false : null },
      'hide',
      'role',
    );
    if (failure) return failure;
    rec.hidden = hidden;
    this.saveRecord(rec);
    return null;
  }

  async applyUserLimit(channel, rec, limit) {
    try {
      await this.setUserLimit(channel, limit);
    } catch (err) {
      warn('tempVoice', 'user limit change failed', err);
      return diag.describe(err, 'limit');
    }
    rec.limit = limit;
    this.saveRecord(rec);
    return null;
  }

  async applyBitrate(channel, rec, kbps) {
    try {
      if (typeof channel.edit === 'function') await channel.edit({ bitrate: kbps * 1000 }, 'TempVoice bitrate');
      else channel.bitrate = kbps * 1000;
    } catch (err) {
      warn('tempVoice', 'bitrate change failed', err);
      return diag.describe(err, 'bitrate');
    }
    rec.bitrate = kbps;
    this.saveRecord(rec);
    return null;
  }

  // Switching a room's type applies that type's preset to the room it is in:
  // the limit, the lock, the chat mode and join-muted, plus its waiting room
  // when the preset asks for one and the room has none.
  async applyType(channel, rec, type) {
    const defaults = (type && type.defaults) || {};
    const lockFailure = await this.applyLock(channel, rec, Boolean(defaults.locked));
    if (lockFailure) return lockFailure;
    const limitFailure = await this.applyUserLimit(channel, rec, clampLimit(defaults.limit, 0));
    if (limitFailure) return limitFailure;
    rec.typeKey = type.key;
    rec.chatMode = normalizeChat(defaults.chat);
    rec.chatLocked = rec.chatMode !== 'open';
    rec.joinMuted = Boolean(defaults.joinMuted);
    this.saveRecord(rec);
    await this.applyChatMode(channel, rec).catch(() => {});
    if (defaults.waiting && !rec.waiting) await this.enableWaitingRoom(rec, channel).catch(() => {});
    return null;
  }

  // Who is waiting outside right now, so INVITE can offer the link and the
  // waiting-room pull in one press.
  async waitingMembers(guild, rec) {
    if (!rec?.waiting || !rec.waitingRoomId) return [];
    const waiting = await this.fetchChannel(guild, rec.waitingRoomId).catch(() => null);
    if (!waiting || !waiting.members?.values) return [];
    return [...waiting.members.values()].filter((member) => member && member.id);
  }

  // Both cards, after any change either of them shows: the room card lists who
  // is inside, the settings card carries the labels that flip (Lock / Unlock).
  async refreshPanels(channel, rec = null) {
    await this.refreshRoomPanel(channel, rec);
    await this.refreshControlPanel(channel, rec).catch(() => null);
    await this.refreshVoicePanel(channel, rec).catch(() => null);
  }

  // Re-renders the room card so its toggle labels and facts follow the record
  // (Lock Room becomes Unlock Room the moment the room locks).
  async refreshRoomPanel(channel, rec = null) {
    const record = rec || this.getRecord(channel && channel.id);
    if (!record || !channel || typeof channel.messages?.fetch !== 'function') return null;
    if (!record.panelMessageId) return null;
    const existing = await channel.messages.fetch(String(record.panelMessageId)).catch(() => null);
    if (!existing || typeof existing.edit !== 'function') return null;
    const payload = await this.buildPanel(record.channelId);
    delete payload.flags;
    await existing.edit(payload).catch((err) => warn('tempVoice', 'room panel refresh failed', err));
    return existing;
  }

  async renameChannel(channel, name) {
    if (typeof channel.edit === 'function') await channel.edit({ name }, 'TempVoice rename');
    else channel.name = name;
  }

  async setUserLimit(channel, limit) {
    if (typeof channel.edit === 'function') await channel.edit({ userLimit: limit }, 'TempVoice limit');
    else channel.userLimit = limit;
  }

  memberChannelId(member) {
    return member?.voice?.channelId || null;
  }

  isOwnerHere(rec, channel) {
    const members = channel?.members?.values ? [...channel.members.values()] : [];
    return members.some((m) => m.id === rec.ownerId);
  }

  // Authoritative-enough "is this member currently in this voice room?" check.
  // Prefers the member's live voice state (voice.channelId) and falls back to
  // the channel member list for stale/partial caches.
  async memberInChannel(guild, userId, channelId, memberHint = null) {
    if (!guild || !userId || !channelId) return false;
    let member = memberHint && memberHint.id === userId && memberHint.voice ? memberHint : null;
    if (!member)
      member = guild.members?.cache?.get(userId) || (memberHint && memberHint.id === userId ? memberHint : null);
    if (!member && typeof guild.members?.fetch === 'function') {
      member = await guild.members.fetch(userId).catch(() => null);
    }
    const voiceChannelId = member?.voice?.channelId || member?.voice?.channel?.id || null;
    if (voiceChannelId) return String(voiceChannelId) === String(channelId);
    const channel = guild.channels?.cache?.get?.(channelId) || null;
    if (channel?.members?.has?.(userId)) return true;
    if (channel?.members?.values) {
      for (const m of channel.members.values()) if (m?.id === userId) return true;
    }
    return false;
  }

  showModal(interaction, action, channelId) {
    const modal = new ModalBuilder()
      .setCustomId(`tvmodal:${action}:${channelId}`)
      .setTitle(`${action.toUpperCase()} — TempVoice`);
    const input = (customId, label, opts = {}) => {
      const field = new TextInputBuilder()
        .setCustomId(customId)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(opts.required !== false);
      if (opts.placeholder) field.setPlaceholder(opts.placeholder);
      if (opts.maxLength) field.setMaxLength(opts.maxLength);
      if (opts.value) field.setValue(opts.value);
      return new ActionRowBuilder().addComponents(field);
    };
    if (action === 'name') {
      modal.addComponents(
        input('value', 'Channel name', {
          maxLength: 100,
          placeholder: this.getRecord(channelId)?.name || roomNameFor(interaction.guild),
        }),
      );
    } else if (action === 'edit') {
      modal.addComponents(input('name', 'Name (blank = keep)', { required: false, maxLength: 100 }));
      modal.addComponents(
        input('limit', 'User limit 0-99 (blank = keep)', {
          required: false,
          maxLength: 2,
          placeholder: '0 = no limit',
        }),
      );
    } else if (action === 'limit') {
      modal.addComponents(input('value', 'User limit (0 = no limit)', { maxLength: 2, placeholder: '0' }));
    } else if (action === 'time') {
      modal.addComponents(
        input('value', 'Delete this room after X minutes (0 = off)', { maxLength: 5, placeholder: '60' }),
      );
    } else {
      modal.addComponents(
        input('value', 'Member (ID or @mention)', { maxLength: 64, placeholder: '123456789012345678' }),
      );
    }
    return interaction.showModal(modal);
  }

  async handleInteraction(interaction) {
    const id = String(interaction.customId || '');
    const isModal = id.startsWith('tvmodal:');
    // The select menus carry their action in the prefix (tvregion:, tvbitrate:,
    // tvpull:) and the room id in the first field; buttons carry both in
    // tv:<action>:<channelId>. Both land in the same gate below.
    const isSelect =
      id.startsWith('tvregion:') ||
      id.startsWith('tvbitrate:') ||
      id.startsWith('tvpull:') ||
      id.startsWith('tvroomtype:');
    // The room card's member menu, and the actions it opens for one member.
    const isMemberMenu = id.startsWith('tvm:');
    const isMemberAction = id.startsWith('tva:');
    // The settings card's action menu: the picked option is the action name.
    const isActionSelect = id.startsWith('tvs:');
    // Handing the room over: pick the new owner, then confirm it.
    const isOwnerPick = id.startsWith('tvu:');
    const isTransferStep = id.startsWith('tvt:');
    // The temp voice panel's own menus: the picked option is the action, and
    // the room is resolved from where the press came from.
    const isPanelSelect = id.startsWith(PANEL_SELECT_PREFIX);
    if (
      !id.startsWith('tv:') &&
      !isModal &&
      !isSelect &&
      !isMemberMenu &&
      !isMemberAction &&
      !isActionSelect &&
      !isOwnerPick &&
      !isTransferStep &&
      !isPanelSelect
    )
      return false;
    const parts = id.split(':');
    const action = isPanelSelect
      ? String(interaction.values?.[0] || '')
      : isMemberMenu
        ? 'membermenu'
        : isMemberAction
          ? parts[1]
          : isActionSelect
            ? String(interaction.values?.[0] || '')
            : isOwnerPick
              ? 'transferpick'
              : isTransferStep
                ? parts[1]
                : isSelect
                  ? parts[0].slice('tv'.length)
                  : parts[1];
    const targetId = isMemberAction ? parts[3] || null : null;
    const guild = interaction.guild;
    const userId = interaction.user?.id;
    if (!guild || !userId) return ephem(interaction, 'This panel is no longer available.');
    // The panel's menus carry no room id: the room is the one the press came
    // from, or the one the presser owns. Someone with neither has nothing to
    // press, and is told where a room comes from.
    const channelId = isPanelSelect
      ? await this.panelRoomId(guild, userId, interaction)
      : (isMemberMenu
          ? parts[1]
          : isMemberAction
            ? parts[2]
            : isSelect || isActionSelect || isOwnerPick
              ? parts[1]
              : parts[2]) ||
        interaction.channelId ||
        interaction.channel?.id;
    if (!channelId) return ephem(interaction, isPanelSelect ? PANEL_NO_ROOM : 'This panel is no longer available.');

    let rec = this.getRecord(channelId);
    if (!rec || rec.guildId !== guild.id) {
      // Lobby panels no longer carry control buttons, so this only happens
      // for a stale/old message: point the clicker at CREATE VOICE.
      if (!isSelect && !isActionSelect && !isOwnerPick && !isTransferStep && !isPanelSelect && !parts[2]) {
        return ephem(
          interaction,
          'That control belongs to a room, not the lobby. Press **CREATE VOICE** first — your room and its panel will be made for you.',
        );
      }
      return ephem(interaction, 'This temporary voice channel no longer exists.');
    }
    const channel = await this.fetchChannel(guild, channelId);
    if (!channel) return ephem(interaction, 'This temporary voice channel no longer exists.');
    const actor = interaction.member || this.memberOf(guild.id, userId);

    if (isModal) return this.handleModal(interaction, action, rec, channel);

    // Button press.
    if (action === 'claim') {
      return this.runLocked(channelId, async () => {
        // Re-read everything inside the lock: a concurrent claim, transfer or
        // delete may have changed the record after the initial lookup.
        const fresh = this.getRecord(channelId);
        if (!fresh || fresh.guildId !== guild.id)
          return ephem(interaction, 'This temporary voice channel no longer exists.');
        const liveChannel = await this.fetchChannel(guild, channelId);
        if (!liveChannel) return ephem(interaction, 'This temporary voice channel no longer exists.');
        if (fresh.ownerId === userId) return ephem(interaction, 'You already own this channel.');
        // The claimant must actually be inside the room.
        if (!(await this.memberInChannel(guild, userId, channelId, interaction.member))) {
          return ephem(interaction, 'You must be in this voice channel to claim it.');
        }
        // The owner must have left: check their live voice state (and the
        // channel member list as a fallback), not just a stale cache.
        if (await this.memberInChannel(guild, fresh.ownerId, channelId)) {
          return ephem(interaction, 'The owner is still here — claim is only available when they have left.');
        }
        const oldOwner = fresh.ownerId;
        fresh.ownerId = userId;
        const trusted = (fresh.trusted || []).filter((id) => id !== userId);
        if (oldOwner && oldOwner !== userId && !trusted.includes(oldOwner)) trusted.push(oldOwner);
        fresh.trusted = trusted;
        this.saveRecord(fresh);
        await this.refreshPanels(liveChannel, fresh);
        return ephem(interaction, 'You are now the owner of this channel.');
      });
    }

    // Only the room owner changes anything. Not admins, not staff, not the bot
    // owner: the person who owns this room, and nobody else. Claim is the one
    // exception - it is how an abandoned room gets an owner again.
    if (action !== 'claim' && rec.ownerId !== userId) {
      return ephem(interaction, 'Only the room owner can change this room.');
    }

    // The member menu's actions all pass the same gate above before they land
    // here; transfer re-checks that it is the owner's call.
    if (isMemberAction) return this.memberAction(interaction, action, rec, channel, targetId, { userId });

    // Transfer Ownership: the owner picks the new owner, then confirms. A wrong
    // transfer cannot be undone by the person who lost the room, so it takes two
    // deliberate presses.
    if (action === 'transferown') {
      const picker = new StringSelectMenuBuilder()
        .setCustomId(`tvu:${channelId}`)
        .setPlaceholder('Choose the new owner')
        .setMinValues(1)
        .setMaxValues(1);
      return interaction.reply({
        content: 'Who should own this room? They must be inside it.',
        components: [new ActionRowBuilder().addComponents(picker)],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    if (action === 'transferpick') {
      const picked = await this.targetMember(guild, interaction.values?.[0]);
      if (!picked) return ephem(interaction, 'I could not find that member.');
      if (picked.id === rec.ownerId) return ephem(interaction, 'You already own this room.');
      if (!(await this.memberInChannel(guild, picked.id, channelId, picked))) {
        return ephem(interaction, `<@${picked.id}> must be in this room to receive ownership.`);
      }
      return interaction.reply({
        content: `Hand **${rec.name || 'this room'}** to <@${picked.id}>? You lose owner controls the moment you confirm.`,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`tvt:yes:${channelId}:${picked.id}`)
              .setLabel('Confirm Transfer')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`tvt:no:${channelId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
          ),
        ],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    if (action === 'yes') {
      const targetId = parts[3] || null;
      if (!targetId) return ephem(interaction, 'That transfer is no longer valid.');
      return this.memberAction(interaction, 'transfer', rec, channel, targetId, { userId });
    }
    if (action === 'no') return ephem(interaction, 'Transfer cancelled.');

    if (MODAL_ACTIONS.has(action)) {
      await this.showModal(interaction, action, channelId);
      return true;
    }

    const roomLog = (key, detail, member = actor) =>
      this.logEvent(key, { member, roomName: rec.name, roomId: channelId, detail });

    try {
      switch (action) {
        case 'privacy': {
          const failure = await this.applyLock(channel, rec, !rec.locked);
          if (failure) return ephem(interaction, failure);
          this.rememberOwner(rec);
          await this.refreshPanels(channel, rec);
          await roomLog('lock', rec.locked ? 'Room locked' : 'Room unlocked');
          return ephem(interaction, rec.locked ? 'Channel is now **private** (locked).' : 'Channel is now **public**.');
        }
        case 'chat': {
          const next = CHAT_MODES[(CHAT_MODES.indexOf(normalizeChat(rec.chatMode)) + 1) % CHAT_MODES.length];
          rec.chatMode = next;
          rec.chatLocked = next !== 'open';
          this.saveRecord(rec);
          await this.applyChatMode(channel, rec);
          await this.refreshVoicePanel(channel, rec);
          this.rememberOwner(rec);
          await roomLog('chat', `Chat mode: ${chatLabel(next)}`);
          return ephem(interaction, `Chat mode is now **${chatLabel(next)}**.`);
        }
        case 'waiting': {
          if (rec.waiting) {
            rec.waiting = false;
            const waitingId = rec.waitingRoomId;
            rec.waitingRoomId = null;
            this.saveRecord(rec);
            if (waitingId) {
              const waiting = await this.fetchChannel(guild, waitingId);
              if (waiting && typeof waiting.delete === 'function')
                await waiting.delete('Waiting room disabled').catch(() => {});
            }
            return ephem(interaction, 'Waiting room is **off** — people join the channel directly.');
          }
          const waiting = await this.enableWaitingRoom(rec, channel);
          return ephem(
            interaction,
            `Waiting room is **on**: <#${waiting.id}>. Untrusted members wait there until you INVITE them in.`,
          );
        }
        case 'region': {
          if (isSelect) {
            const value = interaction.values?.[0];
            if (!value) return true;
            try {
              if (typeof channel.edit === 'function') await channel.edit({ rtcRegion: value }, 'TempVoice region');
              else channel.rtcRegion = value;
              return ephem(interaction, `Region set to **${value}**.`);
            } catch (err) {
              warn('tempVoice', 'region change failed', err);
              return ephem(interaction, diag.describe(err, 'region'));
            }
          }
          const select = new StringSelectMenuBuilder()
            .setCustomId(`tvregion:${channelId}`)
            .setPlaceholder('Choose a voice region')
            .addOptions(
              REGIONS.map(([label, value]) => new StringSelectMenuOptionBuilder().setLabel(label).setValue(value)),
            );
          return interaction.reply({
            components: [new ActionRowBuilder().addComponents(select)],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
          });
        }
        case 'muteall':
        case 'unmuteall': {
          const muted = action === 'muteall';
          const changed = await this.setEveryoneMuted(rec, channel, { muted });
          await this.refreshVoicePanel(channel, rec);
          await roomLog(
            'voice',
            muted ? `Muted and deafened everyone (${changed} members)` : `Unmuted everyone (${changed} members)`,
          );
          return ephem(
            interaction,
            muted
              ? `Muted and deafened **${changed}** member(s). The same button undoes it.`
              : `Unmuted and undeafened **${changed}** member(s).`,
          );
        }
        case 'speakers':
          await this.showModal(interaction, 'speakers', channelId);
          return true;
        case 'clearspeakers': {
          rec.speakers = [];
          this.saveRecord(rec);
          await this.applySpeakers(rec, channel);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('voice', 'Speaker list cleared');
          return ephem(interaction, 'The speaker list is cleared — everyone can talk.');
        }
        case 'joinmuted': {
          rec.joinMuted = !rec.joinMuted;
          this.saveRecord(rec);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('voice', rec.joinMuted ? 'Join-muted on' : 'Join-muted off');
          return ephem(
            interaction,
            rec.joinMuted
              ? 'Join-muted is **on**: everyone who joins starts muted, except exempt roles.'
              : 'Join-muted is **off**.',
          );
        }
        case 'clearchat': {
          const removed = await this.clearChat(channel, rec);
          await roomLog('chat', `Cleared ${removed} messages from the chat`);
          return ephem(interaction, `Cleared **${removed}** message(s) from the room chat.`);
        }
        case 'hide': {
          const failure = await this.applyVisibility(channel, rec, !rec.hidden);
          if (failure) return ephem(interaction, failure);
          await this.refreshPanels(channel, rec);
          await roomLog('lock', rec.hidden ? 'Room hidden' : 'Room visible');
          return ephem(
            interaction,
            rec.hidden
              ? 'The room is **hidden**: only the owner, trusted members and staff can see it.'
              : 'The room is **visible** to the server again.',
          );
        }
        case 'limitup':
        case 'limitdown': {
          const current = Number(rec.limit) || 0;
          // 0 means no limit. The first + makes the smallest room that still
          // fits a guest (2); stepping below 1 turns the limit off again.
          const next =
            action === 'limitup' ? (current === 0 ? 2 : Math.min(current + 1, 99)) : current <= 1 ? 0 : current - 1;
          const failure = await this.applyUserLimit(channel, rec, next);
          if (failure) return ephem(interaction, failure);
          this.rememberOwner(rec);
          await this.refreshPanels(channel, rec);
          await roomLog('limit', next === 0 ? 'Limit removed' : `New limit: ${next}`);
          return ephem(
            interaction,
            next === 0 ? 'The limit is off — the room has no limit now.' : `The limit is now **${next}**.`,
          );
        }
        case 'bitrate': {
          // Picked from the temp voice panel: show the quality list. The list
          // itself is the tvbitrate menu, which sets the value.
          if (isPanelSelect) {
            return interaction.reply({
              components: [this.bitrateRow(channelId, rec)],
              flags: MessageFlags.Ephemeral,
              allowedMentions: { parse: [] },
            });
          }
          const kbps = Number(interaction.values?.[0]);
          if (!Number.isFinite(kbps) || kbps <= 0) return ephem(interaction, 'That bitrate is not known.');
          const max = maxBitrate(guild);
          if (kbps * 1000 > max)
            return ephem(
              interaction,
              `The highest bitrate this server allows is **${max / 1000} kbps** — higher needs a server boost.`,
            );
          const failure = await this.applyBitrate(channel, rec, kbps);
          if (failure) return ephem(interaction, failure);
          await this.refreshPanels(channel, rec);
          await roomLog('voice', `Bitrate: ${kbps} kbps`);
          return ephem(interaction, `Bitrate is now **${kbps} kbps**.`);
        }
        case 'membermenu': {
          const picked = interaction.values?.[0];
          const target = picked ? await this.targetMember(guild, picked) : null;
          if (!target) return ephem(interaction, 'I could not find that member.');
          const actionEmoji = await this.emojiTokens(
            ['tvKick', 'voice', 'tvTransfer', 'tvTrusted', 'tvUntrust', 'tvBlock', 'tvUnblock'],
            guild,
          );
          const kickBtn = new ButtonBuilder()
            .setCustomId(`tva:kick:${channelId}:${target.id}`)
            .setLabel('Kick')
            .setStyle(ButtonStyle.Danger);
          if (actionEmoji.tvKick) kickBtn.setEmoji(actionEmoji.tvKick);
          const muteBtn = new ButtonBuilder()
            .setCustomId(`tva:mute:${channelId}:${target.id}`)
            .setLabel(target.voice?.serverMute ? 'Unmute' : 'Mute')
            .setStyle(ButtonStyle.Secondary);
          if (actionEmoji.voice) muteBtn.setEmoji(actionEmoji.voice);
          const transferBtn = new ButtonBuilder()
            .setCustomId(`tva:transfer:${channelId}:${target.id}`)
            .setLabel('Transfer')
            .setStyle(ButtonStyle.Secondary);
          if (actionEmoji.tvTransfer) transferBtn.setEmoji(actionEmoji.tvTransfer);
          const row = new ActionRowBuilder().addComponents(kickBtn, muteBtn, transferBtn);
          // Trust and block keep their place: the card stays four elements, and
          // these stay one pick away instead of gone.
          const trusted = (rec.trusted || []).includes(target.id);
          const blocked = (rec.blocked || []).includes(target.id);
          const trustBtn = new ButtonBuilder()
            .setCustomId(`tva:${trusted ? 'untrust' : 'trusted'}:${channelId}:${target.id}`)
            .setLabel(trusted ? 'Untrust' : 'Trust')
            .setStyle(ButtonStyle.Secondary);
          const trustEmoji = trusted ? actionEmoji.tvUntrust : actionEmoji.tvTrusted;
          if (trustEmoji) trustBtn.setEmoji(trustEmoji);
          const blockBtn = new ButtonBuilder()
            .setCustomId(`tva:${blocked ? 'unblock' : 'block'}:${channelId}:${target.id}`)
            .setLabel(blocked ? 'Unblock' : 'Block')
            .setStyle(ButtonStyle.Secondary);
          const blockEmoji = blocked ? actionEmoji.tvUnblock : actionEmoji.tvBlock;
          if (blockEmoji) blockBtn.setEmoji(blockEmoji);
          const flags = new ActionRowBuilder().addComponents(trustBtn, blockBtn);
          return interaction.reply({
            content: `Actions for <@${target.id}>`,
            components: [row, flags],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
          });
        }
        case 'roomtype': {
          // Owner only: the type is the room's preset, not a shared setting.
          if (rec.ownerId !== userId) return ephem(interaction, 'Only the room owner can change the type.');
          const picked = typeByKey(this.app, interaction.values?.[0]);
          if (!picked) return ephem(interaction, 'That room type is not known.');
          const failure = await this.applyType(channel, rec, picked);
          if (failure) return ephem(interaction, failure);
          this.rememberOwner(rec);
          await this.refreshPanels(channel, rec);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('lock', `Room type: ${picked.label}`);
          return ephem(
            interaction,
            `Room type is now **${picked.label}** — limit ${rec.limit || 'none'} · chat ${chatLabel(rec.chatMode)}${
              rec.locked ? ' · locked' : ''
            }.`,
          );
        }
        case 'invite': {
          // His invite: a link to the room. When the waiting room is on, the same
          // press offers the members parked there, so the private preset keeps
          // working the way it did.
          const link = `https://discord.com/channels/${guild.id}/${channelId}`;
          const lines = [`Room link: ${link}`];
          if (rec.locked)
            lines.push('The room is **locked**: a link alone will not get anyone in — trust them or unlock the room.');
          if (rec.hidden) lines.push('The room is **hidden**: members who are not trusted cannot see it in the list.');
          const waiting = await this.waitingMembers(guild, rec);
          const payload = { content: lines.join('\n'), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
          if (waiting.length) {
            const select = new StringSelectMenuBuilder()
              .setCustomId(`tvpull:${channelId}`)
              .setPlaceholder(`Pull from the waiting room (${waiting.length})`);
            for (const member of waiting.slice(0, 25)) {
              select.addOptions(
                new StringSelectMenuOptionBuilder()
                  .setLabel(String(member.displayName || member.id).slice(0, 100))
                  .setValue(member.id)
                  .setDescription('In the waiting room'),
              );
            }
            payload.components = [new ActionRowBuilder().addComponents(select)];
          }
          return interaction.reply(payload);
        }
        case 'pull': {
          const targetId = interaction.values?.[0];
          const target = targetId ? await this.targetMember(guild, targetId) : null;
          if (!target) return ephem(interaction, 'I could not find that member.');
          if (!rec.waiting || !rec.waitingRoomId || this.memberChannelId(target) !== rec.waitingRoomId)
            return ephem(interaction, `<@${target.id}> is not in the waiting room right now.`);
          try {
            if (typeof target.voice?.setChannel === 'function') await target.voice.setChannel(channel);
            else if (target.voice) target.voice.channelId = channel.id;
          } catch (err) {
            warn('tempVoice', 'waiting room pull failed', err);
            return ephem(interaction, diag.describe(err, 'pull'));
          }
          await roomLog('join', 'Pulled from the waiting room', target);
          return ephem(interaction, `<@${target.id}> is in the room now.`);
        }
        case 'delete': {
          await ephem(interaction, 'Deleting this temporary voice channel…');
          await this.deleteChannel(guild.id, channelId, `Deleted by owner ${userId} (TempVoice)`);
          return true;
        }
        case 'close': {
          const members = this.roomMembers(channel);
          for (const m of members) {
            if (m.id !== rec.ownerId && typeof m.voice?.disconnect === 'function') {
              await m.voice.disconnect('Channel closed by the owner (TempVoice)').catch(() => {});
            }
          }
          rec.locked = true;
          this.saveRecord(rec);
          await this.setOverwrite(channel, guild.id, { Connect: false }, 'role');
          await this.refreshPanels(channel, rec);
          await roomLog('lock', 'Room closed and members disconnected');
          return ephem(
            interaction,
            'Channel **closed**: everyone else was disconnected and the room is locked. Use PRIVACY to reopen.',
          );
        }
        default:
          return ephem(interaction, 'Unknown TempVoice action.');
      }
    } catch (err) {
      // Whatever Discord refused, the answer names the reason it refused for,
      // and the raw error underneath says which call and which channel.
      warn(
        'tempVoice',
        `action ${action} on ${channelId} failed [code=${err?.code ?? '-'} status=${err?.httpStatus ?? err?.status ?? '-'} raw=${err?.rawError?.message || err?.message || '-'}]`,
        err,
      );
      const raw = diag.detail(err, { target: `room (${channelId})`, action });
      return ephem(interaction, `${diag.describe(err, action)}\n${raw}`);
    }
  }

  // The actions behind the room card's member menu. They arrive after the same
  // gate every button passes (owner, trusted or staff); transfer adds its own
  // owner-only rule, exactly as the modal path does.
  // Trust and block, whether they arrive from the member menu or a typed id in
  // the settings modal. One implementation, one set of checks.
  async memberFlag(interaction, action, rec, channel, target, roomLog = () => {}) {
    if (action === 'trusted') {
      rec.trusted = [...new Set([...(rec.trusted || []), target.id])];
      // Trust overrides an earlier block; otherwise the join handler would
      // still disconnect them because blocked is checked first.
      rec.blocked = (rec.blocked || []).filter((id) => id !== target.id);
      this.saveRecord(rec);
      await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true }, 'member');
      return ephem(interaction, `<@${target.id}> is now **trusted** in this channel.`);
    }
    if (action === 'untrust') {
      rec.trusted = (rec.trusted || []).filter((id) => id !== target.id);
      this.saveRecord(rec);
      await this.setOverwrite(channel, target.id, { ViewChannel: null, Connect: null }, 'member');
      return ephem(interaction, `<@${target.id}> is no longer trusted.`);
    }
    if (action === 'block') {
      rec.blocked = [...new Set([...(rec.blocked || []), target.id])];
      rec.trusted = (rec.trusted || []).filter((id) => id !== target.id);
      this.saveRecord(rec);
      await this.setOverwrite(channel, target.id, { Connect: false }, 'member');
      if (this.memberChannelId(target) === rec.channelId && typeof target.voice?.disconnect === 'function') {
        await target.voice.disconnect('Blocked from this temporary voice channel').catch(() => {});
      }
      await roomLog('block', 'Blocked from the room', target);
      return ephem(interaction, `<@${target.id}> is now **blocked** from this channel.`);
    }
    if (action === 'unblock') {
      rec.blocked = (rec.blocked || []).filter((id) => id !== target.id);
      this.saveRecord(rec);
      await this.setOverwrite(channel, target.id, { Connect: null }, 'member');
      return ephem(interaction, `<@${target.id}> is no longer blocked.`);
    }
    return null;
  }

  async memberAction(interaction, action, rec, channel, targetId, { userId }) {
    const guild = interaction.guild;
    const channelId = rec.channelId;
    const target = targetId ? await this.targetMember(guild, targetId) : null;
    if (!target) return ephem(interaction, 'I could not find that member.');
    const roomLog = (key, detail, member = interaction.member || target) =>
      this.logEvent(key, { member, roomName: rec.name, roomId: channelId, detail });

    if (action === 'kick') {
      if (this.memberChannelId(target) !== channelId) return ephem(interaction, `<@${target.id}> is not in this room.`);
      try {
        if (typeof target.voice?.disconnect === 'function')
          await target.voice.disconnect(`Kicked by ${userId} (TempVoice)`);
      } catch (err) {
        warn('tempVoice', `could not kick ${target.id}`, err);
        return ephem(
          interaction,
          `${diag.describe(err, 'kick')}\n${diag.detail(err, { target: `member (${target.id})`, action: 'kick' })}`,
        );
      }
      await roomLog('kick', 'Kicked from the room', target);
      return ephem(interaction, `<@${target.id}> was disconnected.`);
    }

    if (action === 'mute') {
      if (this.memberChannelId(target) !== channelId) return ephem(interaction, `<@${target.id}> is not in this room.`);
      const muted = Boolean(target.voice?.serverMute);
      await this.setMemberVoice(target, { mute: !muted });
      await roomLog('voice', muted ? 'Unmuted a member' : 'Muted a member', target);
      return ephem(interaction, muted ? `<@${target.id}> can talk again.` : `<@${target.id}> is muted.`);
    }

    if (MEMBER_FLAGS.has(action)) {
      const answer = await this.memberFlag(interaction, action, rec, channel, target, roomLog);
      await this.refreshPanels(channel, this.getRecord(channelId) || rec);
      return answer;
    }

    if (action === 'transfer') {
      return this.runLocked(channelId, async () => {
        const fresh = this.getRecord(channelId);
        if (!fresh || fresh.guildId !== guild.id)
          return ephem(interaction, 'This temporary voice channel no longer exists.');
        if (fresh.ownerId !== userId) return ephem(interaction, 'Only the room owner can hand over this room.');
        if (!(await this.memberInChannel(guild, target.id, channelId, target))) {
          return ephem(interaction, `<@${target.id}> must be in this channel to receive ownership.`);
        }
        const oldOwner = fresh.ownerId;
        fresh.ownerId = target.id;
        const trusted = (fresh.trusted || []).filter((id) => id !== target.id);
        if (oldOwner !== target.id && !trusted.includes(oldOwner)) trusted.push(oldOwner);
        fresh.trusted = trusted;
        this.saveRecord(fresh);
        // The overwrites move with the room: the new owner can run it, and the
        // old owner drops to a normal member.
        await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true, Speak: true }, 'member');
        if (oldOwner && oldOwner !== target.id)
          await this.setOverwrite(channel, oldOwner, { ViewChannel: null, Connect: null, Speak: null }, 'member');
        await this.refreshPanels(channel, fresh);
        return ephem(interaction, `<@${target.id}> is now the room owner.`);
      });
    }

    return ephem(interaction, 'Unknown TempVoice action.');
  }

  async handleModal(interaction, action, rec, channel) {
    const guild = interaction.guild;
    const userId = interaction.user.id;
    const field = (name) =>
      (interaction.fields?.getTextInputValue ? interaction.fields.getTextInputValue(name) : '') || '';
    const actor = interaction.member || this.memberOf(guild.id, userId);
    if (action === 'claim') return ephem(interaction, 'Use the CLAIM button.');
    if (rec.ownerId !== userId) return ephem(interaction, 'Only the room owner can change this room.');

    const channelId = rec.channelId;
    const roomLog = (key, detail, member = actor) =>
      this.logEvent(key, { member, roomName: rec.name, roomId: channelId, detail });
    try {
      switch (action) {
        case 'name': {
          const name = field('value').trim().slice(0, 100);
          if (!name) return ephem(interaction, 'Give the channel a name.');
          await this.renameChannel(channel, name);
          rec.name = name;
          this.saveRecord(rec);
          this.rememberOwner(rec);
          await roomLog('rename', `New name: ${name}`);
          return ephem(interaction, `Channel renamed to **${name}**.`);
        }
        case 'edit': {
          const name = field('name').trim();
          const limitText = field('limit').trim();
          if (!name && !limitText) return ephem(interaction, 'Nothing to change — fill name and/or limit.');
          if (name) {
            await this.renameChannel(channel, name.slice(0, 100));
            rec.name = name.slice(0, 100);
            this.saveRecord(rec);
            await roomLog('rename', `New name: ${rec.name}`);
          }
          if (limitText) {
            const limit = Number(limitText);
            if (!Number.isInteger(limit) || limit < 0 || limit > 99)
              return ephem(interaction, 'Limit must be a number between 0 and 99.');
            await this.setUserLimit(channel, limit);
            rec.limit = limit;
            this.saveRecord(rec);
            await roomLog('limit', limit === 0 ? 'Limit removed' : `New limit: ${limit}`);
          }
          this.rememberOwner(rec);
          await this.refreshPanels(channel, rec);
          return ephem(interaction, 'Channel updated.');
        }
        case 'limit': {
          const limit = Number(field('value').trim());
          if (!Number.isInteger(limit) || limit < 0 || limit > 99)
            return ephem(interaction, 'Limit must be a number between 0 and 99 (0 = no limit).');
          await this.setUserLimit(channel, limit);
          rec.limit = limit;
          this.saveRecord(rec);
          this.rememberOwner(rec);
          await this.refreshPanels(channel, rec);
          await roomLog('limit', limit === 0 ? 'Limit removed' : `New limit: ${limit}`);
          return ephem(interaction, limit === 0 ? 'User limit removed.' : `User limit set to **${limit}**.`);
        }
        case 'time': {
          const minutes = Number(field('value').trim());
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080)
            return ephem(interaction, 'Minutes must be 0 (off) up to 10080 (7 days).');
          rec.expiresAt = minutes === 0 ? null : Date.now() + minutes * 60000;
          this.saveRecord(rec);
          this.scheduleExpiry(rec);
          return ephem(
            interaction,
            minutes === 0 ? 'Auto-delete timer is **off**.' : `This room will be deleted in **${minutes} minute(s)**.`,
          );
        }
        case 'speakers': {
          const target = await this.targetMember(guild, field('value'));
          if (!target) return ephem(interaction, 'I could not find that member. Give a user ID or @mention.');
          rec.speakers = [...new Set([...(rec.speakers || []), target.id])];
          this.saveRecord(rec);
          await this.applySpeakers(rec, channel);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('voice', 'Added to the speaker list', target);
          return ephem(
            interaction,
            `<@${target.id}> can speak now and the rest of the room is muted. **Clear Speakers** gives everyone their voice back.`,
          );
        }
        case 'trusted':
        case 'untrust':
        case 'invite':
        case 'kick':
        case 'block':
        case 'unblock':
        case 'transfer': {
          const target = await this.targetMember(guild, field('value'));
          if (!target) return ephem(interaction, 'I could not find that member. Give a user ID or @mention.');
          if (MEMBER_FLAGS.has(action)) return this.memberFlag(interaction, action, rec, channel, target, roomLog);
          if (action === 'invite') {
            if (!rec.waiting || !rec.waitingRoomId)
              return ephem(interaction, 'The waiting room is off — they can join the channel directly.');
            if (this.memberChannelId(target) !== rec.waitingRoomId)
              return ephem(interaction, `<@${target.id}> is not in the waiting room right now.`);
            if (typeof target.voice?.setChannel === 'function') await target.voice.setChannel(channel);
            return ephem(interaction, `<@${target.id}> was brought in from the waiting room.`);
          }
          if (action === 'kick') {
            if (this.memberChannelId(target) !== channelId)
              return ephem(interaction, `<@${target.id}> is not in this channel.`);
            if (typeof target.voice?.disconnect === 'function')
              await target.voice.disconnect(`Kicked by ${userId} (TempVoice)`);
            await roomLog('kick', 'Kicked from the room', target);
            return ephem(interaction, `<@${target.id}> was disconnected.`);
          }
          if (action === 'block') {
            rec.blocked = [...new Set([...(rec.blocked || []), target.id])];
            rec.trusted = (rec.trusted || []).filter((id) => id !== target.id);
            this.saveRecord(rec);
            await this.setOverwrite(channel, target.id, { Connect: false }, 'member');
            if (this.memberChannelId(target) === channelId && typeof target.voice?.disconnect === 'function') {
              await target.voice.disconnect('Blocked from this temporary voice channel').catch(() => {});
            }
            await roomLog('block', 'Blocked from the room', target);
            return ephem(interaction, `<@${target.id}> is now **blocked** from this channel.`);
          }
          if (action === 'unblock') {
            rec.blocked = (rec.blocked || []).filter((id) => id !== target.id);
            this.saveRecord(rec);
            await this.setOverwrite(channel, target.id, { Connect: null }, 'member');
            return ephem(interaction, `<@${target.id}> is no longer blocked.`);
          }
          // transfer — serialized with claim/delete and re-validated inside the lock.
          return this.runLocked(channelId, async () => {
            const fresh = this.getRecord(channelId);
            if (!fresh || fresh.guildId !== guild.id)
              return ephem(interaction, 'This temporary voice channel no longer exists.');
            if (fresh.ownerId !== userId) return ephem(interaction, 'Only the room owner can hand over this room.');
            if (!(await this.memberInChannel(guild, target.id, channelId, target))) {
              return ephem(interaction, `<@${target.id}> must be in this channel to receive ownership.`);
            }
            const oldOwner = fresh.ownerId;
            fresh.ownerId = target.id;
            const trusted = (fresh.trusted || []).filter((id) => id !== target.id);
            if (oldOwner !== target.id && !trusted.includes(oldOwner)) trusted.push(oldOwner);
            fresh.trusted = trusted;
            this.saveRecord(fresh);
            // The overwrites move with the room: the new owner can run it, and
            // the old owner drops to a normal member.
            await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true, Speak: true }, 'member');
            if (oldOwner && oldOwner !== target.id)
              await this.setOverwrite(channel, oldOwner, { ViewChannel: null, Connect: null, Speak: null }, 'member');
            await this.refreshPanels(channel, fresh);
            return ephem(interaction, `<@${target.id}> is now the room owner.`);
          });
        }
        default:
          return ephem(interaction, 'Unknown TempVoice action.');
      }
    } catch (err) {
      warn(
        'tempVoice',
        `modal ${action} on ${channelId} failed [code=${err?.code ?? '-'} status=${err?.httpStatus ?? err?.status ?? '-'} raw=${err?.rawError?.message || err?.message || '-'}]`,
        err,
      );
      const raw = diag.detail(err, { target: `room (${channelId})`, action });
      return ephem(interaction, `${diag.describe(err, action)}\n${raw}`);
    }
  }
}

module.exports = {
  TempVoice,
  ACTIONS,
  PANEL_GROUPS,
  VOICE_ACTIONS,
  ROOM_CONTROLS,
  SETTINGS_GROUPS,
  BITRATE_STEPS,
  maxBitrate,
  COLLECTION,
};
