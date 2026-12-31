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

// The room card, in his order: four groups, each control one button under its
// heading. A label is a function of the room record, so a toggle always names
// what pressing it will do (قفل الروم while the room is open, فتح الروم while
// it is locked). customIds keep the `tv:<action>:<channelId>` shape the router
// already reads.
const CONTROL_GROUPS = [
  {
    key: 'access',
    heading: 'الوصول و الخصوصية',
    rows: [
      [
        { action: 'privacy', emojiKey: 'tvPrivacy', label: (rec) => (rec?.locked ? 'فتح الروم' : 'قفل الروم') },
        { action: 'hide', emojiKey: 'tvClose', label: (rec) => (rec?.hidden ? 'إظهار الروم' : 'إخفاء الروم') },
        { action: 'invite', emojiKey: 'tvInvite', label: () => 'رابط الروم' },
      ],
    ],
  },
  {
    key: 'settings',
    heading: 'إعدادات الروم',
    select: 'bitrate',
    rows: [
      [
        { action: 'name', emojiKey: 'tvName', label: () => 'تغيير الاسم' },
        { action: 'limitup', emojiKey: 'tvLimit', label: () => 'الحد +1' },
        { action: 'limitdown', emojiKey: 'tvLimit', label: () => 'الحد -1' },
        { action: 'limit', emojiKey: 'tvLimit', label: () => 'تحديد الحد' },
      ],
    ],
  },
  {
    key: 'people',
    heading: 'الأعضاء و الوصول',
    rows: [
      [
        { action: 'trusted', emojiKey: 'tvTrusted', label: () => 'توثيق عضو' },
        { action: 'untrust', emojiKey: 'tvUntrust', label: () => 'إلغاء التوثيق' },
        { action: 'block', emojiKey: 'tvBlock', label: () => 'حظر عضو' },
        { action: 'unblock', emojiKey: 'tvUnblock', label: () => 'فك الحظر' },
      ],
    ],
  },
  {
    key: 'ownership',
    heading: 'الإدارة و الملكية',
    rows: [
      [
        { action: 'kick', emojiKey: 'tvKick', label: () => 'طرد عضو' },
        { action: 'transfer', emojiKey: 'tvTransfer', label: () => 'نقل الملكية' },
        { action: 'claim', emojiKey: 'tvClaim', label: () => 'المطالبة بالملكية' },
        { action: 'delete', emojiKey: 'tvDelete', label: () => 'حذف الروم' },
      ],
    ],
  },
];

// The room's second card: the voice controls and the room settings that are
// not part of the four groups. They keep their own message so the control card
// stays one screen — nothing he had before is dropped, and every one of them
// keeps its original owner / trusted / staff check.
const SETTINGS_GROUPS = [
  {
    key: 'voice',
    heading: 'الصوت',
    rows: [
      [
        { action: 'muteall', emojiKey: 'tvBlock', label: () => 'كتم الجميع' },
        { action: 'unmuteall', emojiKey: 'tvUnblock', label: () => 'إلغاء الكتم' },
        { action: 'joinmuted', emojiKey: 'tvWaiting', label: () => 'دخول مكتوم' },
      ],
      [
        { action: 'speakers', emojiKey: 'tvTrusted', label: () => 'المتحدثون' },
        { action: 'clearspeakers', emojiKey: 'tvUntrust', label: () => 'مسح المتحدثين' },
      ],
    ],
  },
  {
    key: 'chat',
    heading: 'الشات',
    rows: [
      [
        { action: 'chat', emojiKey: 'tvChat', label: () => 'حالة الشات' },
        { action: 'clearchat', emojiKey: 'tvDelete', label: () => 'مسح الشات' },
      ],
    ],
  },
  {
    key: 'extra',
    heading: 'إعدادات إضافية',
    rows: [
      [
        { action: 'waiting', emojiKey: 'tvWaiting', label: () => 'غرفة الانتظار' },
        { action: 'region', emojiKey: 'tvRegion', label: () => 'المنطقة' },
        { action: 'time', emojiKey: 'tvTime', label: () => 'مؤقت الحذف' },
        { action: 'edit', emojiKey: 'tvEdit', label: () => 'تعديل الاسم و الحد' },
      ],
      [{ action: 'close', emojiKey: 'tvClose', label: () => 'إغلاق الروم' }],
    ],
  },
];

// Every control on both cards, flattened: what the tests walk and what the
// panel documentation lists.
const ACTIONS = CONTROL_GROUPS.flatMap((group) => group.rows.flat());
const VOICE_ACTIONS = SETTINGS_GROUPS.flatMap((group) => group.rows.flat());

// The bitrate menu: his list, cut down to what the guild's boost tier allows
// (64 kbps for everyone, 384 kbps only at tier 3).
const BITRATE_STEPS = [64, 96, 128, 256, 384];
const TIER_BITRATE = { 0: 96000, 1: 128000, 2: 256000, 3: 384000 };

function maxBitrate(guild) {
  const tier = Number(guild?.premiumTier);
  return TIER_BITRATE[Number.isFinite(tier) ? tier : 0] || TIER_BITRATE[0];
}

const OWNER_ONLY = new Set(['delete', 'transfer', 'close']);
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
        detail: 'تم حذف الروم من ديسكورد',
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
  //   - the control card: his four groups (الوصول و الخصوصية، إعدادات الروم،
  //     الأعضاء و الوصول، الإدارة و الملكية) plus the bitrate menu,
  //   - the settings card: the voice controls and the room settings that are
  //     not in those four groups.
  // The lobby variant (posted once in the panel text channel) keeps the
  // room-type menu and CREATE VOICE; the control buttons never appear there,
  // they only work inside a real room.
  async buildPanel(channelId = null, { lobby = false } = {}) {
    if (lobby) return await this.buildLobbyPanel();
    const rec = this.getRecord(channelId) || {};
    const type = typeByKey(this.app, rec.typeKey);
    const subtitle = [`<#${channelId}>`, rec.ownerId ? `<@${rec.ownerId}>` : null, type ? type.label : null]
      .filter(Boolean)
      .join(' · ');
    // Two facts only: every toggle already names the state it will switch to,
    // and Discord caps the message at 40 components.
    const facts = [
      ['الحد', rec.limit ? String(rec.limit) : 'بلا حد'],
      ['القفل', rec.locked ? 'مقفل' : 'مفتوح'],
    ];
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const emojis = await this.emojiTokens(
      [
        ...CONTROL_GROUPS.flatMap((group) => group.rows.flat().map((def) => def.emojiKey)),
        ...types(this.app).map((t) => t.emojiKey),
      ],
      guild,
    );
    const container = card({ accent: 0x2b2d31, title: 'لوحة الروم', subtitle });
    facts.forEach((fact, index) => this.addFact(container, fact, { first: index === 0 }));
    for (const group of CONTROL_GROUPS) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${group.heading}**`));
      for (const row of group.rows) container.addActionRowComponents(this.controlRow(row, rec, channelId, emojis));
      if (group.select === 'bitrate') {
        container.addActionRowComponents(this.bitrateRow(channelId, rec));
        container.addActionRowComponents(this.roomTypeRow(channelId, rec, emojis));
      }
    }
    return { flags: MessageFlags.IsComponentsV2, components: [container], files: [] };
  }

  // The lobby card: the Glory banner, the title, and the one button that opens
  // a room. One press, the default room type, no menu in the way. The type menu
  // lives in the room.
  async buildLobbyPanel() {
    const voiceEmoji = await this.emojiToken('voice');
    const title = voiceEmoji ? `${voiceEmoji} الرومات الصوتية` : 'الرومات الصوتية';
    const container = card({ accent: 0x2b2d31, title });
    const files = [];
    if (fs.existsSync(LOBBY_BANNER_PATH)) {
      files.push(new AttachmentBuilder(LOBBY_BANNER_PATH, { name: LOBBY_BANNER_NAME }));
      container.addMediaGalleryComponents(banner(LOBBY_BANNER_NAME));
    }
    const createBtn = new ButtonBuilder()
      .setCustomId('tvcreate')
      .setLabel('CREATE VOICE')
      .setStyle(ButtonStyle.Primary);
    if (voiceEmoji) createBtn.setEmoji(voiceEmoji);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(createBtn));
    return { flags: MessageFlags.IsComponentsV2, components: [container], files };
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
      .setPlaceholder(current ? `جودة الصوت · ${current} kbps` : 'جودة الصوت');
    for (const kbps of BITRATE_STEPS) {
      if (kbps * 1000 > max) continue;
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(`${kbps} kbps`)
        .setValue(String(kbps))
        .setDescription(
          kbps === current ? 'الجودة الحالية' : kbps >= 256 ? 'أعلى نقاء' : kbps <= 64 ? 'أخف على النت' : 'متوازنة',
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
      .setPlaceholder(current ? `نوع الروم · ${current.label}` : 'نوع الروم');
    for (const type of list) {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(type.label)
        .setValue(type.key)
        .setDescription(
          `الحد ${type.defaults.limit || 'بلا'} · الشات ${chatLabel(type.defaults.chat)}${
            type.defaults.locked ? ' · مقفل' : ''
          }`.slice(0, 100),
        );
      if (type.key === (current && current.key)) option.setDescription('النوع الحالي');
      const emoji = emojis[type.emojiKey];
      if (emoji) option.setEmoji(emoji);
      select.addOptions(option);
    }
    return new ActionRowBuilder().addComponents(select);
  }

  // Second card in a room: voice and room settings. Kept on its own message so
  // the control card above keeps his four groups on one screen.
  async buildVoicePanel(channelId) {
    const rec = this.getRecord(channelId) || {};
    const speakers = (rec.speakers || []).length;
    const facts = [
      ['الجميع مكتوم', rec.allMuted ? 'نعم' : 'لا'],
      ['دخول مكتوم', rec.joinMuted ? 'نعم' : 'لا'],
      ['المتحدثون', speakers ? String(speakers) : 'الكل'],
    ];
    const guild = this.app.client.guilds.cache.get(String(rec.guildId || '')) || null;
    const emojis = await this.emojiTokens(
      SETTINGS_GROUPS.flatMap((group) => group.rows.flat().map((def) => def.emojiKey)),
      guild,
    );
    const container = card({ accent: 0x2b2d31, title: 'الصوت و الشات', subtitle: `<#${channelId}>` });
    facts.forEach((fact, index) => this.addFact(container, fact, { first: index === 0 }));
    for (const group of SETTINGS_GROUPS) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${group.heading}**`));
      for (const row of group.rows) container.addActionRowComponents(this.controlRow(row, rec, channelId, emojis));
    }
    return { flags: MessageFlags.IsComponentsV2, components: [container] };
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
      voicePanelMessageId: null,
    };
    this.saveRecord(rec);
    try {
      // Only a member who is already sitting in voice is moved in. Someone who
      // pressed the button from outside voice keeps their seat; the next press
      // is what carries them over.
      if (!member.voice?.channelId) {
        /* room waits for the press that moves them */
      } else if (typeof member.voice.setChannel === 'function') await member.voice.setChannel(channel);
      else if (member.voice) member.voice.channelId = channel.id;
    } catch (err) {
      warn('tempVoice', `could not move ${member.id} into ${channel.id}`, err);
    }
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
      detail: `النوع: ${type ? type.label : 'عام'} · الحد: ${limit || 'بلا'} · الشات: ${chatLabel(chatMode)}`,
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
      if (rec?.musicPanelMessageId) keep.add(String(rec.musicPanelMessageId));
      if (rec?.voicePanelMessageId) keep.add(String(rec.voicePanelMessageId));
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
    const creator = this.creatorId();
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
          creator
            ? `رومك <#${owned.channelId}> موجود — ادخل <#${creator}> واضغط **CREATE VOICE** تاني وهنقلك عليه.`
            : `رومك <#${owned.channelId}> موجود — ادخل قناة صوتية واضغط **CREATE VOICE** تاني وهنقلك عليه.`,
        );
      } else {
        if (member.voice.channelId === room.id) {
          return ephem(interaction, `انت في رومك <#${room.id}> بالفعل.`);
        }
        try {
          if (typeof member.voice?.setChannel === 'function') await member.voice.setChannel(room);
          else if (member.voice) member.voice.channelId = room.id;
        } catch (err) {
          warn('tempVoice', `could not move ${member.id} into ${room.id}`, err);
          return ephem(interaction, diag.describe(err, 'move'));
        }
        return ephem(interaction, `نقلتك على رومك <#${room.id}>.`);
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
      warn('tempVoice', 'CREATE VOICE failed', err);
      if (!preflight.ok) {
        warn('tempVoice', `CREATE VOICE preflight (${preflight.reason})`, new Error(preflight.line));
        return ephem(interaction, preflight.line);
      }
      return ephem(interaction, diag.describe(err, 'create', { guild, roleIds: this.staffRoleIds() }));
    }
    // Not in a voice channel yet: the room is built and waiting, and the one
    // thing left is the press that moves them. Joining a channel does nothing
    // on its own, so the reply asks for that second press.
    if (!wasInVoice) {
      return ephem(
        interaction,
        creator
          ? `رومك <#${rec.channelId}> جاهز — ادخل <#${creator}> وهنقلك عليه على طول.`
          : `رومك <#${rec.channelId}> جاهز — ادخل أي قناة صوتية وهنقلك عليه.`,
      );
    }
    return ephem(
      interaction,
      `رومك <#${rec.channelId}> (${type ? type.label : 'عام'}) جاهز وانت جوّه — افتح شات الروم للتحكم.`,
    );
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
        if (!JSON.stringify(msg.components || []).includes('tvcreate')) continue;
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
          detail: 'خرج من الروم',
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
        detail: 'دخل الروم',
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

  // Posts (or refreshes) the room's second card: voice + chat controls.
  async refreshVoicePanel(channel, rec = null) {
    const record = rec || this.getRecord(channel && channel.id);
    if (!record || !channel || typeof channel.send !== 'function') return null;
    const payload = await this.buildVoicePanel(record.channelId);
    if (record.voicePanelMessageId && typeof channel.messages?.fetch === 'function') {
      const existing = await channel.messages.fetch(String(record.voicePanelMessageId)).catch(() => null);
      if (existing && typeof existing.edit === 'function') {
        delete payload.flags; // an update must not re-set flags on a V2 message
        await existing.edit(payload).catch((err) => warn('tempVoice', 'voice panel refresh failed', err));
        return existing;
      }
    }
    const msg = await channel.send(payload).catch((err) => {
      warn('tempVoice', 'voice panel post failed', err);
      return null;
    });
    if (msg && msg.id) {
      record.voicePanelMessageId = msg.id;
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
      [rec && rec.panelMessageId, rec && rec.voicePanelMessageId, rec && rec.musicPanelMessageId]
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

  // Re-renders the room card so its toggle labels and facts follow the record
  // (قفل الروم becomes فتح الروم the moment the room locks).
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
    if (!id.startsWith('tv:') && !isModal && !isSelect) return false;
    const parts = id.split(':');
    const action = isSelect ? parts[0].slice('tv'.length) : parts[1];
    const channelId = (isSelect ? parts[1] : parts[2]) || interaction.channelId || interaction.channel?.id;
    const guild = interaction.guild;
    const userId = interaction.user?.id;
    if (!guild || !channelId || !userId) return ephem(interaction, 'This panel is no longer available.');

    let rec = this.getRecord(channelId);
    if (!rec || rec.guildId !== guild.id) {
      // Lobby panels no longer carry control buttons, so this only happens
      // for a stale/old message: point the clicker at CREATE VOICE.
      if (!isSelect && !parts[2]) {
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
    const staff = this.isStaff(actor);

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
        await this.refreshRoomPanel(liveChannel, fresh);
        return ephem(interaction, 'You are now the owner of this channel.');
      });
    }

    // Staff control any room, locked or not; everyone else needs to be the
    // owner or trusted in it.
    if (!staff && !this.canControl(rec, userId, actor)) {
      return ephem(interaction, 'Only the channel owner (or trusted members) can use these buttons.');
    }
    if (OWNER_ONLY.has(action) && rec.ownerId !== userId && !staff) {
      return ephem(interaction, 'Only the channel owner can do that.');
    }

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
          await this.refreshRoomPanel(channel, rec);
          await roomLog('lock', rec.locked ? 'قفل الروم' : 'فتح الروم');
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
          await roomLog('chat', `حالة الشات: ${chatLabel(next)}`);
          return ephem(interaction, `حالة الشات الآن: **${chatLabel(next)}**.`);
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
            muted ? `كتم وإسكات الجميع (${changed} عضو)` : `إلغاء الكتم عن الجميع (${changed} عضو)`,
          );
          return ephem(
            interaction,
            muted
              ? `تم كتم وإسكات **${changed}** عضو. نفس الزر يلغي الكتم.`
              : `تم إلغاء الكتم والإسكات عن **${changed}** عضو.`,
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
          await roomLog('voice', 'مسح قائمة المتحدثين');
          return ephem(interaction, 'تم مسح قائمة المتحدثين — الجميع يقدر يتكلم.');
        }
        case 'joinmuted': {
          rec.joinMuted = !rec.joinMuted;
          this.saveRecord(rec);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('voice', rec.joinMuted ? 'تفعيل الدخول المكتوم' : 'إيقاف الدخول المكتوم');
          return ephem(
            interaction,
            rec.joinMuted
              ? 'الدخول المكتوم **مفعل**: كل من يدخل يُكتم تلقائيًا (عدا الرتب المستثناة).'
              : 'الدخول المكتوم **متوقف**.',
          );
        }
        case 'clearchat': {
          const removed = await this.clearChat(channel, rec);
          await roomLog('chat', `مسح ${removed} رسالة من الشات`);
          return ephem(interaction, `تم مسح **${removed}** رسالة من شات الروم.`);
        }
        case 'hide': {
          const failure = await this.applyVisibility(channel, rec, !rec.hidden);
          if (failure) return ephem(interaction, failure);
          await this.refreshRoomPanel(channel, rec);
          await roomLog('lock', rec.hidden ? 'إخفاء الروم' : 'إظهار الروم');
          return ephem(
            interaction,
            rec.hidden
              ? 'الروم بقى **مخفي**: المالك والموثوقين والإدارة بس اللي شايفينه في القائمة.'
              : 'الروم بقى **ظاهر** للسيرفر.',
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
          await this.refreshRoomPanel(channel, rec);
          await roomLog('limit', next === 0 ? 'إلغاء الحد' : `الحد الجديد: ${next}`);
          return ephem(interaction, next === 0 ? 'الحد اتشال — الروم بقى بلا حد.' : `الحد بقى **${next}**.`);
        }
        case 'bitrate': {
          const kbps = Number(interaction.values?.[0]);
          if (!Number.isFinite(kbps) || kbps <= 0) return ephem(interaction, 'جودة الصوت دي مش معروفة.');
          const max = maxBitrate(guild);
          if (kbps * 1000 > max)
            return ephem(
              interaction,
              `أعلى جودة مسموحة في السيرفر ده **${max / 1000} kbps** — الجودة الأعلى محتاجة بوست للسيرفر.`,
            );
          const failure = await this.applyBitrate(channel, rec, kbps);
          if (failure) return ephem(interaction, failure);
          await this.refreshRoomPanel(channel, rec);
          await roomLog('voice', `جودة الصوت: ${kbps} kbps`);
          return ephem(interaction, `جودة الصوت بقت **${kbps} kbps**.`);
        }
        case 'roomtype': {
          // Owner only: the type is the room's preset, not a shared setting.
          if (rec.ownerId !== userId) return ephem(interaction, 'نوع الروم بيتغير من صاحب الروم بس.');
          const picked = typeByKey(this.app, interaction.values?.[0]);
          if (!picked) return ephem(interaction, 'نوع الروم ده مش معروف.');
          const failure = await this.applyType(channel, rec, picked);
          if (failure) return ephem(interaction, failure);
          this.rememberOwner(rec);
          await this.refreshRoomPanel(channel, rec);
          await this.refreshVoicePanel(channel, rec);
          await roomLog('lock', `نوع الروم: ${picked.label}`);
          return ephem(
            interaction,
            `نوع الروم بقى **${picked.label}** — الحد ${rec.limit || 'بلا'} · الشات ${chatLabel(rec.chatMode)}${
              rec.locked ? ' · مقفول' : ''
            }.`,
          );
        }
        case 'invite': {
          // His invite: a link to the room. When the waiting room is on, the same
          // press offers the members parked there, so the private preset keeps
          // working the way it did.
          const link = `https://discord.com/channels/${guild.id}/${channelId}`;
          const lines = [`رابط الروم: ${link}`];
          if (rec.locked) lines.push('الروم **مقفول**: اللي معاه الرابط لازم يكون موثوق، أو تفتح الروم.');
          if (rec.hidden) lines.push('الروم **مخفي**: اللي مش موثوق مش هيشوفه في قائمة الرومات.');
          const waiting = await this.waitingMembers(guild, rec);
          const payload = { content: lines.join('\n'), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
          if (waiting.length) {
            const select = new StringSelectMenuBuilder()
              .setCustomId(`tvpull:${channelId}`)
              .setPlaceholder(`سحب عضو من غرفة الانتظار (${waiting.length})`);
            for (const member of waiting.slice(0, 25)) {
              select.addOptions(
                new StringSelectMenuOptionBuilder()
                  .setLabel(String(member.displayName || member.id).slice(0, 100))
                  .setValue(member.id)
                  .setDescription('في غرفة الانتظار'),
              );
            }
            payload.components = [new ActionRowBuilder().addComponents(select)];
          }
          return interaction.reply(payload);
        }
        case 'pull': {
          const targetId = interaction.values?.[0];
          const target = targetId ? await this.targetMember(guild, targetId) : null;
          if (!target) return ephem(interaction, 'مش لاقي العضو ده.');
          if (!rec.waiting || !rec.waitingRoomId || this.memberChannelId(target) !== rec.waitingRoomId)
            return ephem(interaction, `<@${target.id}> مش في غرفة الانتظار دلوقتي.`);
          try {
            if (typeof target.voice?.setChannel === 'function') await target.voice.setChannel(channel);
            else if (target.voice) target.voice.channelId = channel.id;
          } catch (err) {
            warn('tempVoice', 'waiting room pull failed', err);
            return ephem(interaction, diag.describe(err, 'pull'));
          }
          await roomLog('join', 'دخل من غرفة الانتظار', target);
          return ephem(interaction, `<@${target.id}> بقى جوه الروم.`);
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
          await this.refreshRoomPanel(channel, rec);
          await roomLog('lock', 'إغلاق الروم وفصل الأعضاء');
          return ephem(
            interaction,
            'Channel **closed**: everyone else was disconnected and the room is locked. Use PRIVACY to reopen.',
          );
        }
        default:
          return ephem(interaction, 'Unknown TempVoice action.');
      }
    } catch (err) {
      // Whatever Discord refused, the answer names the reason it refused for.
      warn('tempVoice', `action ${action} on ${channelId} failed`, err);
      return ephem(interaction, diag.describe(err, action));
    }
  }

  async handleModal(interaction, action, rec, channel) {
    const guild = interaction.guild;
    const userId = interaction.user.id;
    const field = (name) =>
      (interaction.fields?.getTextInputValue ? interaction.fields.getTextInputValue(name) : '') || '';
    const actor = interaction.member || this.memberOf(guild.id, userId);
    const staff = this.isStaff(actor);
    const insufficient = () =>
      ephem(interaction, 'Only the channel owner (or trusted members) can change these settings.');
    if (action === 'claim') return ephem(interaction, 'Use the CLAIM button.');
    if (!staff && !this.canControl(rec, userId, actor)) return insufficient();
    if (OWNER_ONLY.has(action) && rec.ownerId !== userId && !staff)
      return ephem(interaction, 'Only the channel owner can do that.');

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
          await roomLog('rename', `الاسم الجديد: ${name}`);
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
            await roomLog('rename', `الاسم الجديد: ${rec.name}`);
          }
          if (limitText) {
            const limit = Number(limitText);
            if (!Number.isInteger(limit) || limit < 0 || limit > 99)
              return ephem(interaction, 'Limit must be a number between 0 and 99.');
            await this.setUserLimit(channel, limit);
            rec.limit = limit;
            this.saveRecord(rec);
            await roomLog('limit', limit === 0 ? 'إلغاء الحد' : `الحد الجديد: ${limit}`);
          }
          this.rememberOwner(rec);
          await this.refreshRoomPanel(channel, rec);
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
          await this.refreshRoomPanel(channel, rec);
          await roomLog('limit', limit === 0 ? 'إلغاء الحد' : `الحد الجديد: ${limit}`);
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
          await roomLog('voice', 'أضيف إلى قائمة المتحدثين', target);
          return ephem(
            interaction,
            `<@${target.id}> يقدر يتكلم الآن، وباقي أعضاء الروم مكتومين. **مسح المتحدثين** يرجّع الكلام للجميع.`,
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
            await roomLog('kick', 'تم طرده من الروم', target);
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
            await roomLog('block', 'تم حظره من الروم', target);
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
            if (fresh.ownerId !== userId && !staff) return ephem(interaction, 'Only the channel owner can do that.');
            if (!(await this.memberInChannel(guild, target.id, channelId, target))) {
              return ephem(interaction, `<@${target.id}> must be in this channel to receive ownership.`);
            }
            const oldOwner = fresh.ownerId;
            fresh.ownerId = target.id;
            const trusted = (fresh.trusted || []).filter((id) => id !== target.id);
            if (oldOwner !== target.id && !trusted.includes(oldOwner)) trusted.push(oldOwner);
            fresh.trusted = trusted;
            this.saveRecord(fresh);
            await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true, Speak: true }, 'member');
            await this.refreshRoomPanel(channel, fresh);
            return ephem(interaction, `<@${target.id}> is now the channel owner.`);
          });
        }
        default:
          return ephem(interaction, 'Unknown TempVoice action.');
      }
    } catch (err) {
      warn('tempVoice', `modal ${action} on ${channelId} failed`, err);
      return ephem(interaction, diag.describe(err, action));
    }
  }
}

module.exports = {
  TempVoice,
  ACTIONS,
  VOICE_ACTIONS,
  CONTROL_GROUPS,
  SETTINGS_GROUPS,
  BITRATE_STEPS,
  maxBitrate,
  COLLECTION,
};
