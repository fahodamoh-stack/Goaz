'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveVoiceCategory } = require('./voiceCategory');
const {
  CHAT_MODES,
  DEFAULT_ROOM_NAME,
  chatLabel,
  clampLimit,
  normalizeChat,
  defaultType,
  types,
  typeByKey,
  typeForCreatorChannel,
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

const ACTIONS = [
  { action: 'name', label: 'NAME', emojiKey: 'tvName' },
  { action: 'limit', label: 'LIMIT', emojiKey: 'tvLimit' },
  { action: 'privacy', label: 'PRIVACY', emojiKey: 'tvPrivacy' },
  { action: 'waiting', label: 'WAITING ROOM', emojiKey: 'tvWaiting' },
  { action: 'chat', label: 'CHAT', emojiKey: 'tvChat' },
  { action: 'trusted', label: 'TRUSTED', emojiKey: 'tvTrusted' },
  { action: 'untrust', label: 'UNTRUST', emojiKey: 'tvUntrust' },
  { action: 'invite', label: 'INVITE', emojiKey: 'tvInvite' },
  { action: 'kick', label: 'KICK', emojiKey: 'tvKick' },
  { action: 'region', label: 'REGION', emojiKey: 'tvRegion' },
  { action: 'block', label: 'BLOCK', emojiKey: 'tvBlock' },
  { action: 'unblock', label: 'UNBLOCK', emojiKey: 'tvUnblock' },
  { action: 'claim', label: 'CLAIM', emojiKey: 'tvClaim' },
  { action: 'transfer', label: 'TRANSFER', emojiKey: 'tvTransfer' },
  { action: 'delete', label: 'DELETE', emojiKey: 'tvDelete' },
  { action: 'time', label: 'TIME', emojiKey: 'tvTime' },
  { action: 'edit', label: 'EDIT', emojiKey: 'tvEdit' },
  { action: 'close', label: 'CLOSE', emojiKey: 'tvClose' },
];

// Second card in every room: the voice controls the spec asks for (mute and
// deafen everyone with one press, the same press to undo it, who may speak,
// join-muted, clear chat). Every button reuses an existing tv emoji — no new
// emojis are ever added, and the 18-button control card keeps its own mapping.
const VOICE_ACTIONS = [
  { action: 'muteall', label: 'كتم الجميع', emojiKey: 'tvBlock' },
  { action: 'unmuteall', label: 'إلغاء الكتم', emojiKey: 'tvUnblock' },
  { action: 'speakers', label: 'المتحدثون', emojiKey: 'tvTrusted' },
  { action: 'clearspeakers', label: 'مسح المتحدثين', emojiKey: 'tvUntrust' },
  { action: 'joinmuted', label: 'دخول مكتوم', emojiKey: 'tvWaiting' },
  { action: 'clearchat', label: 'مسح الشات', emojiKey: 'tvDelete' },
];

// Arabic ### headings, kept in one constant so the wording stays a one-line
// change (the panel style the owner asked for).
const PANEL_TEXT = {
  room: '### الروم',
  controls: '### التحكم',
  voice: '### الصوت',
  chat: '### الشات',
  lobby: '### الرومات',
  lobbyHow: '### طريقة الإنشاء',
};

const OWNER_ONLY = new Set(['delete', 'transfer', 'close']);
const MODAL_ACTIONS = new Set([
  'name',
  'limit',
  'time',
  'trusted',
  'untrust',
  'invite',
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
      // Ensure the voice card and the music panel exist in existing temp voice
      // rooms (best-effort): a restart never leaves a room without its controls.
      if (!rec.voicePanelMessageId || !rec.musicPanelMessageId) {
        try {
          const guild = this.app.client.guilds.cache.get(rec.guildId);
          const channel = guild ? await this.fetchChannel(guild, rec.channelId) : null;
          if (channel && !rec.voicePanelMessageId) await this.refreshVoicePanel(channel, rec);
          if (channel && !rec.musicPanelMessageId) await this.postMusicPanel(channel, null);
        } catch (err) {
          warn('tempVoice', `restore room panels failed for ${rec.channelId}`, err);
        }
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

  // The Components V2 control panel: gold title/text, a separator, then the
  // buttons.
  //   - Lobby variant (posted once in the panel text channel): nothing but
  //     CREATE VOICE plus a 3-step how-to. The 18 control buttons are NOT
  //     shown here — they only work inside a real room, so showing them in
  //     the lobby just sends members into a dead end.
  //   - Room variant (posted in the temp room's own chat): the 18 emoji
  //     buttons in rows of five stacked under each other.
  // The Components V2 control cards:
  //   - Lobby variant (posted once in the panel text channel): the room-type
  //     select menu (each type with its own creation room and defaults) plus a
  //     CREATE VOICE button and a 3-step how-to. The 18 control buttons are NOT
  //     shown here — they only work inside a real room, so showing them in the
  //     lobby just sends members into a dead end.
  //   - Room variant (posted in the temp room's own chat): the 18 emoji
  //     buttons in rows of five stacked under each other.
  // Headings are Arabic ### lines (see PANEL_TEXT).
  async buildPanel(channelId = null, { lobby = false } = {}) {
    const files = [];
    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    if (lobby) {
      const typeList = types(this.app);
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            PANEL_TEXT.lobby,
            '**كل نوع روم له قناته وافتراضاته:** الصلاحيات، الحد، الشات، والدخول المكتوم.',
            PANEL_TEXT.lobbyHow,
            '**1.** ادخل أي روم صوتي\n**2.** اختر نوع الروم من القائمة (أو اضغط **CREATE VOICE**)\n**3.** رومك يفتح بصلاحياتك ولوحة تحكمه في الشات',
          ].join('\n'),
        ),
      );
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
      if (typeList.length) {
        const select = new StringSelectMenuBuilder().setCustomId('tvtype').setPlaceholder('نوع الروم');
        for (const type of typeList) {
          const option = new StringSelectMenuOptionBuilder()
            .setLabel(type.label)
            .setValue(type.key)
            .setDescription(
              `الحد ${type.defaults.limit || 'بلا'} · الشات ${chatLabel(type.defaults.chat)}${
                type.defaults.locked ? ' · مقفل' : ''
              }`.slice(0, 100),
            );
          const emojiId = this.app.config.emojis?.[type.emojiKey];
          if (emojiId) option.setEmoji({ id: emojiId });
          select.addOptions(option);
        }
        container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
      }
      const createBtn = new ButtonBuilder()
        .setCustomId('tvcreate')
        .setLabel('CREATE VOICE')
        .setStyle(ButtonStyle.Primary);
      const voiceEmoji = this.app.config.emojis?.voice;
      if (voiceEmoji) createBtn.setEmoji({ id: voiceEmoji });
      container.addActionRowComponents(new ActionRowBuilder().addComponents(createBtn));
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(1));
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Glory'));
      return { flags: MessageFlags.IsComponentsV2, components: [container], files };
    }
    const rec = this.getRecord(channelId) || {};
    const type = typeByKey(this.app, rec.typeKey);
    const owner = rec.ownerId ? ` · <@${rec.ownerId}>` : '';
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          PANEL_TEXT.room,
          `**<#${channelId}>**${owner}`,
          `**النوع:** ${type ? type.label : 'عام'} · **الشات:** ${chatLabel(rec.chatMode)} · **الحد:** ${rec.limit || 'بلا'}`,
          PANEL_TEXT.controls,
          'المالك والأعضاء الموثوقون فقط يتحكمون بهذا الروم.',
        ].join('\n'),
      ),
    );
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    for (let i = 0; i < ACTIONS.length; i += 5) {
      const row = new ActionRowBuilder();
      for (const def of ACTIONS.slice(i, i + 5)) {
        const btn = new ButtonBuilder()
          .setCustomId(`tv:${def.action}:${channelId}`)
          .setLabel(def.label)
          .setStyle(def.action === 'delete' || def.action === 'close' ? ButtonStyle.Danger : ButtonStyle.Secondary);
        const emojiId = this.app.config.emojis?.[def.emojiKey];
        if (emojiId) btn.setEmoji({ id: emojiId });
        row.addComponents(btn);
      }
      container.addActionRowComponents(row);
    }
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(1));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Glory'));
    return { flags: MessageFlags.IsComponentsV2, components: [container], files };
  }

  // Second card in a room: voice and chat controls. Kept on its own message so
  // the control card above keeps its original 18 buttons and emoji mapping.
  buildVoicePanel(channelId) {
    const rec = this.getRecord(channelId) || {};
    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    const speakers = (rec.speakers || []).length;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          PANEL_TEXT.voice,
          `**الجميع مكتوم:** ${rec.allMuted ? 'نعم' : 'لا'} · **دخول مكتوم:** ${rec.joinMuted ? 'نعم' : 'لا'} · **المتحدثون:** ${speakers || 'الكل'}`,
          PANEL_TEXT.chat,
          `**حالة الشات:** ${chatLabel(rec.chatMode)}`,
        ].join('\n'),
      ),
    );
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    for (let i = 0; i < VOICE_ACTIONS.length; i += 5) {
      const row = new ActionRowBuilder();
      for (const def of VOICE_ACTIONS.slice(i, i + 5)) {
        const btn = new ButtonBuilder()
          .setCustomId(`tv:${def.action}:${channelId}`)
          .setLabel(def.label)
          .setStyle(ButtonStyle.Secondary);
        const emojiId = this.app.config.emojis?.[def.emojiKey];
        if (emojiId) btn.setEmoji({ id: emojiId });
        row.addComponents(btn);
      }
      container.addActionRowComponents(row);
    }
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(1));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Glory'));
    return { flags: MessageFlags.IsComponentsV2, components: [container] };
  }

  // Creates a personal room for `member`. The room type decides the defaults
  // (name, limit, lock, chat mode, join-muted, waiting room); the owner's
  // remembered choices from their previous room win over those defaults.
  async createForMember(guild, member, { typeKey = null } = {}) {
    const type = typeByKey(this.app, typeKey) || defaultType(this.app);
    const defaults = (type && type.defaults) || {};
    const memory = this.ownerMemory(member.id) || {};
    const name = String(memory.name || defaults.name || DEFAULT_ROOM_NAME).slice(0, 100);
    const limit = clampLimit(memory.limit === undefined || memory.limit === null ? defaults.limit : memory.limit, 0);
    const locked = memory.locked === undefined ? Boolean(defaults.locked) : Boolean(memory.locked);
    const chatMode = normalizeChat(memory.chat || defaults.chat);
    const overwrites = [
      {
        id: guild.id,
        allow: ['ViewChannel', 'Speak', ...(locked ? [] : ['Connect'])],
        ...(locked ? { deny: ['Connect'] } : {}),
      },
      { id: member.id, allow: ['ViewChannel', 'Connect', 'Speak', 'Stream'] },
    ];
    if (this.app.client.user?.id) {
      overwrites.push({ id: this.app.client.user.id, allow: ['ViewChannel', 'Connect', 'Speak', 'ManageChannels'] });
    }
    // Staff can always see and join a room, locked or not.
    for (const roleId of this.staffRoleIds()) {
      if (roleId === guild.id) continue;
      overwrites.push({ id: roleId, allow: ['ViewChannel', 'Connect', 'Speak', 'ManageChannels'] });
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
      if (typeof member.voice?.setChannel === 'function') await member.voice.setChannel(channel);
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
    const owned = await this.findOwnedRoom(guild, userId);
    if (owned) {
      return ephem(
        interaction,
        `You already have a room: <#${owned.channelId}>. Its buttons are posted in that channel's chat — press **DELETE** there if you want a fresh one.`,
      );
    }
    for (const rec of Object.values(this.table().all())) {
      if (!rec || rec.guildId !== guild.id || rec.ownerId !== userId) continue;
      // Stale record whose channel is gone: clean it up and let the owner make a new room.
      await this.removeWaitingRoom(rec, 'Temp voice room no longer exists');
      this.deleteRecord(rec.channelId);
    }
    if (!member?.voice?.channelId) {
      return ephem(interaction, 'Step 1 first: join any voice channel, then press **CREATE VOICE** again.');
    }
    let rec;
    try {
      rec = await this.createForMember(guild, member, { typeKey: type ? type.key : null });
    } catch (err) {
      warn('tempVoice', 'CREATE VOICE failed', err);
      return ephem(
        interaction,
        'I could not create your voice room — check my Manage Channels permission and role position.',
      );
    }
    return ephem(
      interaction,
      `Done! Your room <#${rec.channelId}> (${type ? type.label : 'عام'}) is ready and you have been moved into it — open its text chat to use the controls.`,
    );
  }

  // The lobby's room-type select menu: picking a type creates that kind of room.
  async handleTypeSelect(interaction) {
    const key = interaction.values?.[0];
    const type = typeByKey(this.app, key);
    if (!type) return ephem(interaction, 'نوع الروم غير معروف.');
    return this.handleCreate(interaction, { typeKey: type.key });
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
      [guild.id, { ViewChannel: !hidden, SendMessages: false }],
      ...(roleExists(staffRole) && staffRole !== guild.id
        ? [[staffRole, { ViewChannel: true, SendMessages: true }]]
        : []),
      ...(roleExists(adminRole) && adminRole !== guild.id && adminRole !== staffRole
        ? [[adminRole, { ViewChannel: true, SendMessages: true }]]
        : []),
      ...(this.app.client.user?.id ? [[this.app.client.user.id, { ViewChannel: true, SendMessages: true }]] : []),
    ];
    for (const [targetId, perms] of edits) {
      try {
        await channel.permissionOverwrites.edit(targetId, perms);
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

    // Entering one of the creation rooms -> spin up a personal room of that type.
    const joinType = typeForCreatorChannel(this.app, toId);
    if (joinType && fromId !== toId) {
      const owned = await this.findOwnedRoom(guild, member.id);
      if (owned) {
        // They already have a room: put them back in it instead of a second one.
        const channel = await this.fetchChannel(guild, owned.channelId).catch(() => null);
        if (channel && typeof member.voice?.setChannel === 'function') {
          await member.voice.setChannel(channel).catch(() => {});
        }
        return;
      }
      await this.createForMember(guild, member, { typeKey: joinType.key }).catch((err) =>
        warn('tempVoice', 'create failed', err),
      );
      return;
    }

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

  // The owner's remembered choices from their last room: name, limit, lock and
  // chat mode. Their next room opens the way they left the previous one.
  ownerMemory(ownerId) {
    if (!ownerId) return null;
    const memory = this.app.store.collection('tempVoiceOwners').get(String(ownerId));
    return memory && typeof memory === 'object' ? memory : null;
  }

  rememberOwner(rec) {
    if (!rec || !rec.ownerId) return null;
    const entry = {
      name: rec.name || null,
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
    await this.setOverwrite(channel, guild.id, {
      SendMessages: open ? null : false,
      AddReactions: open ? null : false,
      AttachFiles: open ? null : false,
      ReadMessageHistory: mode === 'none' ? false : null,
    });
    const keep = new Set([rec.ownerId, ...(rec.trusted || [])].filter(Boolean).map(String));
    for (const id of keep) {
      await this.setOverwrite(channel, id, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true });
    }
    for (const roleId of this.staffRoleIds()) {
      if (roleId === guild.id) continue;
      await this.setOverwrite(channel, roleId, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true });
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
    const payload = this.buildVoicePanel(record.channelId);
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

  async setOverwrite(channel, targetId, perms) {
    if (!channel || typeof channel.permissionOverwrites?.edit !== 'function') return false;
    try {
      await channel.permissionOverwrites.edit(targetId, perms);
      return true;
    } catch (err) {
      warn('tempVoice', `overwrite ${targetId} on ${channel.id} failed`, err);
      return false;
    }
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
      modal.addComponents(input('value', 'Channel name', { maxLength: 100, placeholder: 'e.g. ੭୧-𝙜֟𝗹𑄝ִ𝗼𝗿𝘆๋' }));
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
    const isRegion = id.startsWith('tvregion:');
    if (!id.startsWith('tv:') && !isModal && !isRegion) return false;
    const parts = id.split(':');
    const action = isRegion ? 'region' : parts[1];
    const channelId = parts[2] || interaction.channelId || interaction.channel?.id;
    const guild = interaction.guild;
    const userId = interaction.user?.id;
    if (!guild || !channelId || !userId) return ephem(interaction, 'This panel is no longer available.');

    let rec = this.getRecord(channelId);
    if (!rec || rec.guildId !== guild.id) {
      // Lobby panels no longer carry control buttons, so this only happens
      // for a stale/old message: point the clicker at CREATE VOICE.
      if (!parts[2] && !isRegion) {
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

    if (isRegion) {
      if (!staff && !this.canControl(rec, userId, actor))
        return ephem(interaction, 'Only the channel owner (or trusted members) can change the region.');
      const value = interaction.values?.[0];
      if (!value) return true;
      try {
        if (typeof channel.edit === 'function') await channel.edit({ rtcRegion: value }, 'TempVoice region');
        else channel.rtcRegion = value;
        return ephem(interaction, `Region set to **${value}**.`);
      } catch (err) {
        warn('tempVoice', 'region change failed', err);
        return ephem(interaction, 'That region is not available for this channel.');
      }
    }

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

    switch (action) {
      case 'privacy': {
        rec.locked = !rec.locked;
        this.saveRecord(rec);
        await this.setOverwrite(channel, guild.id, { Connect: rec.locked ? false : null });
        this.rememberOwner(rec);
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
        await roomLog('voice', muted ? `كتم وإسكات الجميع (${changed} عضو)` : `إلغاء الكتم عن الجميع (${changed} عضو)`);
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
        await this.setOverwrite(channel, guild.id, { Connect: false });
        await roomLog('lock', 'إغلاق الروم وفصل الأعضاء');
        return ephem(
          interaction,
          'Channel **closed**: everyone else was disconnected and the room is locked. Use PRIVACY to reopen.',
        );
      }
      default:
        return ephem(interaction, 'Unknown TempVoice action.');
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
            await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true });
            return ephem(interaction, `<@${target.id}> is now **trusted** in this channel.`);
          }
          if (action === 'untrust') {
            rec.trusted = (rec.trusted || []).filter((id) => id !== target.id);
            this.saveRecord(rec);
            await this.setOverwrite(channel, target.id, { ViewChannel: null, Connect: null });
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
            await this.setOverwrite(channel, target.id, { Connect: false });
            if (this.memberChannelId(target) === channelId && typeof target.voice?.disconnect === 'function') {
              await target.voice.disconnect('Blocked from this temporary voice channel').catch(() => {});
            }
            await roomLog('block', 'تم حظره من الروم', target);
            return ephem(interaction, `<@${target.id}> is now **blocked** from this channel.`);
          }
          if (action === 'unblock') {
            rec.blocked = (rec.blocked || []).filter((id) => id !== target.id);
            this.saveRecord(rec);
            await this.setOverwrite(channel, target.id, { Connect: null });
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
            await this.setOverwrite(channel, target.id, { ViewChannel: true, Connect: true, Speak: true });
            return ephem(interaction, `<@${target.id}> is now the channel owner.`);
          });
        }
        default:
          return ephem(interaction, 'Unknown TempVoice action.');
      }
    } catch (err) {
      warn('tempVoice', `modal ${action} on ${channelId} failed`, err);
      return ephem(interaction, 'Something went wrong while applying that change.');
    }
  }
}

module.exports = { TempVoice, ACTIONS, VOICE_ACTIONS, PANEL_TEXT, COLLECTION };
