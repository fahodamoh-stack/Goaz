'use strict';

// In-memory Discord world used by unit and integration tests (no network, no token).
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Collection } = require('discord.js');
const { createCanvas } = require('@napi-rs/canvas');
const { Store } = require('../../src/database/store');
const { createApp } = require('../../src/app');
const { registerEvents } = require('../../src/events');
const emojiUtil = require('../../src/utils/emoji');
const moderation = require('../../src/moderation/moderation');
const reply = require('../../src/utils/reply');

const ROOT = path.resolve(__dirname, '..', '..');
const BOT_ID = '900000000000000001';
const GUILD_ID = '800000000000000001';
let seq = 1000000000000000;
const nextId = () => String((seq += 1));

function pngBuffer(size = 64, color = '#3366cc') {
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);
  return c.toBuffer('image/png');
}

function permSet(list) {
  const set = new Set(list);
  return {
    has(p) {
      if (set.has('Administrator')) return true;
      return (Array.isArray(p) ? p : [p]).every((x) => set.has(x));
    },
    set,
  };
}

function createWorld({ small = true, memberPerms = {}, debounceMs = 5 } = {}) {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  if (small) {
    config.welcome = {
      ...config.welcome,
      width: 220,
      height: 80,
      centerX: 110,
      centerY: 40,
      avatarSize: 40,
      frames: 4,
      bounceAmplitude: 3,
    };
    config.levelUp = { ...config.levelUp, width: 200, height: 80, frames: 4 };
    config.rankCard = { ...config.rankCard, width: 500, height: 260 };
  }
  config.tickets = { ...config.tickets, deleteDelaySeconds: 0.01 };
  // The test world stands in for the bot owner's own server, so it runs on the
  // owner plan (every feature open, no licence key).
  config.licensing = { ...(config.licensing || {}), homeGuildIds: [GUILD_ID] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-test-'));
  const dbPath = path.join(dir, 'milan-db.json');
  const badwordsFile = path.join(dir, 'badwords.json');
  const store = new Store(dbPath, { debounceMs });

  const world = {
    config,
    store,
    dbPath,
    badwordsFile,
    dir,
    sent: [],
    deleted: [],
    logs: [],
    roleFail: new Set(),
    botPerms: new Set([
      'ManageRoles',
      'BanMembers',
      'KickMembers',
      'ModerateMembers',
      'ManageMessages',
      'ManageChannels',
      'ManageNicknames',
      'SendMessages',
      // Seeing and joining a category is what the temp voice preflight checks
      // before it offers to create a room.
      'ViewChannel',
      'Connect',
    ]),
    failSend: new Set(),
  };
  const client = new EventEmitter();
  client.user = {
    id: BOT_ID,
    tag: 'Glory#0001',
    setPresence(p) {
      client.presence = p;
    },
  };
  client.channels = {
    cache: new Collection(),
    async fetch(id) {
      const c = client.channels.cache.get(id);
      if (!c) {
        const e = new Error('Unknown Channel');
        e.code = 10003;
        throw e;
      }
      return c;
    },
  };
  client.users = {
    cache: new Collection(),
    async fetch(id) {
      const u = client.users.cache.get(id) || (/^\d+$/.test(id) ? makeUser(id, `user${id.slice(-4)}`) : null);
      if (!u) throw new Error('Unknown User');
      client.users.cache.set(id, u);
      return u;
    },
  };
  // Webhooks created by a member during a nuke are deleted by anti-nuke.
  world.webhooks = new Map();
  world.addWebhook = (id) => {
    const hook = {
      id,
      deleted: false,
      async delete(reason) {
        hook.deleted = true;
        hook.deleteReason = reason;
        world.webhooks.delete(id);
      },
    };
    world.webhooks.set(id, hook);
    return hook;
  };
  client.fetchWebhook = async (id) => {
    const hook = world.webhooks.get(id);
    if (!hook) {
      const e = new Error('Unknown Webhook');
      e.code = 10015;
      throw e;
    }
    return hook;
  };
  client.application = {
    emojis: {
      cache: new Collection(),
      async fetch(id) {
        if (id) return client.application.emojis.cache.get(id);
        return client.application.emojis.cache;
      },
    },
  };
  client.guilds = { cache: new Collection() };
  client.destroyed = false;
  client.destroy = async () => {
    client.destroyed = true;
  };
  world.client = client;

  // ----- roles -----
  const roles = new Collection();
  const addRole = (id, name, position, extra = {}) => {
    const role = {
      id,
      name,
      position,
      managed: false,
      color: 0,
      hoist: false,
      mentionable: false,
      permissions: { bitfield: 0n },
      permissionSets: [],
      positions: [],
      edits: [],
      deleted: false,
      async setPermissions(bits, reason) {
        role.permissions = { bitfield: BigInt(bits) };
        role.permissionSets.push([String(bits), reason]);
        return role;
      },
      async setPosition(pos, opts) {
        role.position = Number(pos);
        role.positions.push([Number(pos), opts]);
        return role;
      },
      async edit(patch) {
        Object.assign(role, patch);
        role.edits.push(patch);
        return role;
      },
      async delete(reason) {
        role.deleted = true;
        role.deleteReason = reason;
        roles.delete(id);
        return role;
      },
      ...extra,
    };
    roles.set(id, role);
    return role;
  };
  addRole(GUILD_ID, '@everyone', 0);
  const r = config.roles;
  addRole(r.admin, 'Admin', 90);
  addRole(r.support, 'Support', 60);
  addRole(r.escalation, 'Escalation', 61);
  addRole(r.levelManager, 'LevelManager', 55);
  addRole(r.levelPermanent, 'Permanent', 20);
  addRole(r.max, 'MAX', 21);
  addRole(r.status100DisplayOnly, 'StatusPurple', 22);
  for (const [lv, id] of Object.entries(config.levelSystem.levelRoles))
    addRole(id, `Level ${lv}`, 10 + Number(lv) / 10);
  Object.keys(config.reactionRoles).forEach((id, i) => addRole(id, `Color ${i + 1}`, 30 + i));
  Object.keys(config.shop.items).forEach((id, i) => addRole(id, `Shop ${i + 1}`, 40 + i));
  (config.games?.roles || []).forEach((e, i) => addRole(e.roleId, `Game ${i + 1}`, 50 + i));
  if (config.forum?.boosterRoleId) addRole(config.forum.boosterRoleId, 'Booster', 25);
  if (config.botAutoroleId) addRole(config.botAutoroleId, 'BotAuto', 36);
  if (config.allRoleId) addRole(config.allRoleId, 'AllMembers', 37);
  // Ticket roles come from config.ticketOptions / buyBotId; the real guild has
  // them, so the mock guild does too (ticket messages verify role existence).
  if (config.buyBotId) addRole(config.buyBotId, 'BuyBot', 62);
  for (const opt of Object.values(config.ticketOptions || {})) {
    if (!opt || typeof opt !== 'object') continue;
    if (opt.roleId) addRole(opt.roleId, `TicketRole-${opt.roleId.slice(-4)}`, 44);
    if (opt.mentionRoleId) addRole(opt.mentionRoleId, `TicketMention-${opt.mentionRoleId.slice(-4)}`, 43);
    if (Array.isArray(opt.roleIds)) {
      for (const [idx, id] of opt.roleIds.entries()) addRole(id, `TicketRole-${String(id).slice(-4)}-${idx}`, 45 + idx);
    }
  }
  addRole('700000000000000001', 'Managed', 5, { managed: true });
  addRole('700000000000000002', 'TooHigh', 200);
  addRole('700000000000000003', 'Mod', 70);
  addRole('700000000000000004', 'Plain', 6);
  addRole('700000000000000005', 'BotRole', 100);

  // ----- guild -----
  const guild = {
    id: GUILD_ID,
    name: 'Glory',
    ownerId: '100000000000000001',
    roles: { cache: roles, everyone: roles.get(GUILD_ID) },
    channels: {},
    members: {},
    emojis: {
      cache: new Collection(),
      async fetch() {
        return null;
      },
    },
    stickers: {
      async fetch(id) {
        if (world.stickerIds?.has(id)) return { id, name: 'stk' };
        throw new Error('nope');
      },
    },
    commands: {
      async set(defs) {
        world.slashDefs = defs;
        return defs;
      },
    },
    voiceAdapterCreator: () => ({}),
    voiceStates: { cache: new Collection() },
  };
  // AutoMod rules: the manager Discord exposes as guild.autoModerationRules.
  guild.autoModerationRules = {
    _rules: [],
    async fetch() {
      return new Collection(this._rules.map((r) => [r.id, r]));
    },
    async create(payload) {
      const rule = { id: nextId(), enabled: true, ...payload };
      this._rules.push(rule);
      world.automodCreates = [...(world.automodCreates || []), rule];
      return rule;
    },
    async edit(id, payload) {
      const rule = this._rules.find((r) => r.id === id);
      if (!rule) throw new Error('Unknown AutoModerationRule');
      Object.assign(rule, payload);
      world.automodEdits = [...(world.automodEdits || []), { id, payload }];
      return rule;
    },
    async delete(id) {
      this._rules = this._rules.filter((r) => r.id !== id);
      world.automodDeletes = [...(world.automodDeletes || []), id];
      return true;
    },
  };

  guild.roles.fetch = async () => roles;
  guild.roles.create = async (opts = {}) => {
    const rawPerms = opts.permissions;
    const bitfield = BigInt(
      typeof rawPerms === 'object' && rawPerms !== null ? (rawPerms.bitfield ?? 0) : (rawPerms ?? 0),
    );
    const created = addRole(nextId(), opts.name || 'role', Number.isFinite(opts.position) ? opts.position : 1, {
      color: opts.color ?? 0,
      hoist: Boolean(opts.hoist),
      mentionable: Boolean(opts.mentionable),
      permissions: { bitfield },
    });
    created.createOpts = opts;
    world.createdRoles = [...(world.createdRoles || []), created];
    return created;
  };
  // Invites mock: tests fill _list and bump `uses` to simulate a join through one.
  guild.invites = {
    _list: [],
    async fetch() {
      return new Collection(guild.invites._list.map((inv) => [inv.code, { ...inv }]));
    },
  };
  client.guilds.cache.set(GUILD_ID, guild);
  world.guild = guild;

  // ----- users / members -----
  function makeUser(id, username, bot = false) {
    const u = {
      id,
      username,
      bot,
      tag: `${username}#0`,
      createdTimestamp: 1600000000000,
      displayAvatarURL: () => 'https://cdn.test/avatar.png',
    };
    u.createDM = async () => {
      if (!u._dm) u._dm = makeChannel(`dm:${id}`, { name: `dm-${id.slice(-4)}` });
      return u._dm;
    };
    return u;
  }
  const members = new Collection();
  function makeMember(id, { name, roleIds = [], perms = [], bot = false } = {}) {
    const user = makeUser(id, name || `user${id.slice(-4)}`, bot);
    client.users.cache.set(id, user);
    const cache = new Collection();
    for (const rid of roleIds) cache.set(rid, roles.get(rid));
    cache.set(GUILD_ID, roles.get(GUILD_ID));
    const member = {
      id,
      user,
      guild,
      displayName: name || user.username,
      nickname: null,
      roleOps: [],
      calls: [],
      voice: { channelId: null },
      permissions: permSet(perms),
      displayAvatarURL: () => 'https://cdn.test/avatar.png',
      roles: {
        cache,
        get highest() {
          return [...cache.values()].sort((a, b) => b.position - a.position)[0];
        },
        async add(rid) {
          if (world.roleFail.has(rid)) {
            const e = new Error('Missing Permissions');
            e.code = 50013;
            throw e;
          }
          cache.set(rid, roles.get(rid));
          member.roleOps.push(['add', rid]);
        },
        async remove(rid) {
          if (world.roleFail.has(`remove:${rid}`)) {
            const e = new Error('Missing Permissions');
            e.code = 50013;
            throw e;
          }
          cache.delete(rid);
          member.roleOps.push(['remove', rid]);
        },
      },
      async setNickname(n) {
        member.nickname = n;
        member.displayName = n || user.username;
        member.calls.push(['nick', n]);
      },
      async kick(reason) {
        member.calls.push(['kick', reason]);
      },
      async timeout(ms, reason) {
        member.calls.push(['timeout', ms, reason]);
      },
      permissionsIn: () => permSet([...world.botPerms]),
    };
    members.set(id, member);
    return member;
  }
  world.makeMember = makeMember;
  world.makeUser = makeUser;
  guild.members = {
    cache: members,
    me: null,
    async fetch(arg) {
      if (arg === undefined || arg === null) return new Collection(members); // full roster, like the real API
      if (typeof arg === 'string') {
        const m = members.get(arg);
        if (!m) throw new Error('Unknown Member');
        return m;
      }
      const q = String(arg.query).toLowerCase();
      return new Collection(
        [...members].filter(([, m]) => m.user.username.toLowerCase().startsWith(q)).slice(0, arg.limit || 1),
      );
    },
    async ban(user, opts) {
      world.bans = world.bans || new Map();
      world.bans.set(user.id || user, opts);
    },
    async unban(id, reason) {
      world.bans?.delete(id);
      world.unbans = [...(world.unbans || []), [id, reason]];
    },
  };
  guild.bans = {
    async fetch() {
      return new Collection(
        [...(world.bans || new Map())].map(([id]) => [
          id,
          { user: members.get(id)?.user || makeUser(id, `banned${id.slice(-3)}`) },
        ]),
      );
    },
    async remove(id, reason) {
      world.bans?.delete(id);
      world.unbans = [...(world.unbans || []), [id, reason]];
    },
  };
  const bot = makeMember(BOT_ID, { name: 'Glory', roleIds: ['700000000000000005'], bot: true });
  bot.permissions = permSet(['ManageRoles']);
  Object.defineProperty(bot, 'permissions', { get: () => permSet([...world.botPerms]) });
  guild.members.me = bot;
  world.bot = bot;

  // ----- channels -----
  function makeChannel(id, { name, voice = false, parentId = null, type = null } = {}) {
    const messageStore = new Map();
    const ch = {
      id,
      name: name || `chan-${id.slice(-4)}`,
      guild,
      parentId,
      type: type ?? (voice ? 2 : 0),
      messageStore,
      overwriteEdits: [],
      overwriteSets: [],
      overwriteDeletes: [],
      rateLimit: null,
      permissionOverwrites: {
        cache: new Collection(),
        async edit(oid, perms) {
          ch.overwriteEdits.push({ id: oid, perms });
        },
        async set(list) {
          const arr = [...list].map((o) => ({
            id: String(o.id),
            type: o.type === 1 || o.type === 'member' ? 1 : 0,
            allow: { bitfield: BigInt(o.allow ?? 0) },
            deny: { bitfield: BigInt(o.deny ?? 0) },
          }));
          ch.overwriteSets.push(arr);
          ch.permissionOverwrites.cache.clear();
          for (const o of arr) ch.permissionOverwrites.cache.set(o.id, o);
          return ch;
        },
        async delete(oid) {
          ch.overwriteDeletes.push(String(oid));
          ch.permissionOverwrites.cache.delete(String(oid));
          return ch;
        },
      },
      isVoiceBased: () => voice,
      async setRateLimitPerUser(s) {
        ch.rateLimit = s;
      },
      async delete() {
        world.channelsDeleted = [...(world.channelsDeleted || []), id];
        guild.channels.cache.delete(id);
        client.channels.cache.delete(id);
      },
      messages: {
        async fetch(arg) {
          if (typeof arg === 'string') {
            const m = messageStore.get(arg);
            if (!m) {
              const e = new Error('Unknown Message');
              e.code = 10008;
              throw e;
            }
            return m;
          }
          const list = [...messageStore.values()]
            .filter((m) => !arg.before || BigInt(m.id) < BigInt(arg.before))
            .slice(-arg.limit);
          return new Collection(list.map((m) => [m.id, m]));
        },
      },
      async bulkDelete(coll) {
        for (const m of coll.values()) await m.delete();
        return coll;
      },
      async send(payload) {
        const p = typeof payload === 'string' ? { content: payload } : payload;
        if (world.failSend.has(id)) throw new Error('Missing Access');
        const msg = makeMessage({ channel: ch, author: bot, content: p.content, payload: p });
        msg.embeds = p.embeds || [];
        msg.components = p.components || [];
        world.sent.push({ channelId: id, payload: p, message: msg });
        return msg;
      },
    };
    guild.channels.cache.set(id, ch);
    client.channels.cache.set(id, ch);
    return ch;
  }
  guild.channels = {
    cache: new Collection(),
    async create(opts) {
      const ch = makeChannel(nextId(), { name: opts.name, parentId: opts.parent });
      ch.createOpts = opts;
      world.created = [...(world.created || []), ch];
      return ch;
    },
    async fetch(id) {
      const c = guild.channels.cache.get(id);
      if (!c) throw new Error('Unknown Channel');
      return c;
    },
  };
  world.makeChannel = makeChannel;
  for (const [k, id] of Object.entries(config.channels)) {
    if (k === 'voice247') continue;
    // Categories are modelled as real category channels (type 4) so startup
    // steps like the log-room split see what Discord would show them.
    makeChannel(id, { name: k, type: k.endsWith('Category') ? 4 : undefined });
  }
  makeChannel(config.channels.voice247, { name: 'voice247', voice: true });
  world.ch = (key) => guild.channels.cache.get(config.channels[key]);

  // ----- messages -----
  function makeMessage({
    channel,
    author,
    content = '',
    reference = null,
    attachments = [],
    stickers = [],
    embeds = [],
    payload = null,
  } = {}) {
    const id = nextId();
    const authorMember = author && author.user ? author : null;
    const msg = {
      id,
      content,
      channel,
      channelId: channel.id,
      guild,
      author: authorMember ? authorMember.user : author,
      member: authorMember,
      webhookId: null,
      system: false,
      embeds,
      components: [],
      reactionsAdded: [],
      deleted: false,
      payload,
      attachments: new Collection(attachments.map((a, i) => [String(i), a])),
      stickers: new Collection(stickers.map((s) => [s.id, s])),
      reference: reference ? { messageId: reference.id } : null,
      reactions: { cache: new Collection() },
      async fetchReference() {
        if (!reference) throw new Error('no reference');
        return reference;
      },
      async react(emoji) {
        if (world.failReact) throw new Error('Unknown Emoji');
        msg.reactionsAdded.push(emoji);
        const idm = String(emoji).match(/(\d{15,25})>?$/);
        const eid = idm ? idm[1] : emoji;
        msg.reactions.cache.set(eid, {
          emoji: { id: idm ? idm[1] : null, name: emoji },
          me: true,
          users: {
            async remove(uid) {
              msg.removedReactions = [...(msg.removedReactions || []), [eid, uid]];
            },
          },
        });
      },
      async delete() {
        msg.deleted = true;
        world.deleted.push(id);
        channel.messageStore.delete(id);
      },
      async edit(p) {
        Object.assign(msg, p);
        msg.edits = [...(msg.edits || []), p];
        return msg;
      },
    };
    msg.mentions = { members: new Collection(), channels: new Collection() };
    channel.messageStore.set(id, msg);
    return msg;
  }
  world.makeMessage = makeMessage;
  world.say = (member, channel, content, extra = {}) => makeMessage({ channel, author: member, content, ...extra });

  // ----- interactions -----
  function makeInteraction(
    kind,
    { customId, user, member, values, channel, message, commandName, options = {}, fields } = {},
  ) {
    const u = user || member.user;
    const i = {
      kind,
      customId,
      commandName,
      user: u,
      member: member || guild.members.cache.get(u.id),
      guild,
      channel: channel || message?.channel,
      channelId: (channel || message?.channel)?.id,
      message,
      values,
      responses: [],
      deferred: false,
      replied: false,
      isButton: () => kind === 'button',
      isStringSelectMenu: () => kind === 'select',
      isModalSubmit: () => kind === 'modal',
      isChatInputCommand: () => kind === 'chat',
      async reply(p) {
        if (i.replied) {
          const e = new Error('already acknowledged');
          e.code = 40060;
          throw e;
        }
        i.replied = true;
        i.responses.push({ type: 'reply', ...(typeof p === 'string' ? { content: p } : p) });
      },
      async update(p) {
        i.replied = true;
        i.responses.push({ type: 'update', ...p });
        if (message) Object.assign(message, p);
      },
      async deferUpdate(p) {
        if (i.replied) {
          const e = new Error('already acknowledged');
          e.code = 40060;
          throw e;
        }
        i.replied = true;
        i.deferred = true;
        i.responses.push({ type: 'deferUpdate', ...(typeof p === 'string' ? { content: p } : p || {}) });
      },
      async deferReply(p) {
        i.deferred = true;
        i.responses.push({ type: 'defer', ...p });
      },
      async editReply(p) {
        i.responses.push({ type: 'edit', ...p });
      },
      async followUp(p) {
        i.responses.push({ type: 'followUp', ...p });
      },
      async showModal(m) {
        i.responses.push({ type: 'modal', modal: m });
      },
      fields: { getTextInputValue: (k) => fields?.[k] },
      options: {
        getSubcommand: (req) => {
          if (options.sub) return options.sub;
          if (req === false) return null;
          throw new Error('no subcommand');
        },
        getUser: (k) => options[k],
        getRole: (k) => options[k],
        getChannel: (k) => options[k],
        getInteger: (k) => options[k],
        getBoolean: (k) => options[k],
        getString: (k) => options[k],
        getAttachment: (k) => options[k] || null,
      },
      last() {
        return i.responses[i.responses.length - 1];
      },
    };
    return i;
  }
  world.interaction = makeInteraction;

  // ----- app -----
  const voiceLib = makeVoiceLib();
  world.voiceLib = voiceLib;
  const app = createApp({
    client,
    config,
    store,
    rootDir: ROOT,
    badwordsFile,
    fetchBuffer: async () => pngBuffer(),
    voiceLib,
  });
  world.app = app;
  world.register = () => registerEvents(client, app);

  // Default people
  world.admin = makeMember('100000000000000002', { name: 'AdminUser', roleIds: [r.admin], perms: ['Administrator'] });
  world.mod = makeMember('100000000000000003', {
    name: 'ModUser',
    roleIds: ['700000000000000003'],
    perms: [
      'BanMembers',
      'KickMembers',
      'ModerateMembers',
      'ManageMessages',
      'ManageChannels',
      'ManageNicknames',
      ...(memberPerms.mod || []),
    ],
  });
  world.user = makeMember('100000000000000004', { name: 'RegularUser', roleIds: ['700000000000000004'] });
  world.user2 = makeMember('100000000000000005', { name: 'OtherUser', roleIds: ['700000000000000004'] });
  world.chat = makeChannel('600000000000000001', { name: 'general' });
  world.voiceChannel = world.ch('voice247');

  // fast timers for tests
  reply.timings.quick = 30;
  reply.timings.admin = 60;
  reply.timings.menuClose = 20;
  reply.timings.menuExpire = 60000;

  world.loadEmojis = async () => {
    const ids = [...Object.values(config.emojis), config.commandSuccessEmoji, ...Object.values(config.reactionRoles)];
    for (const id of ids) client.application.emojis.cache.set(id, { id, name: `e${id.slice(-5)}`, animated: false });
    return emojiUtil.loadApplicationEmojis(client);
  };

  world.reset = () => {
    emojiUtil._clear();
    moderation._resetRoleDedupe();
    moderation._clearBanTimers();
  };
  world.reset();
  world.cleanup = () => {
    app.voice.stop();
    app.tickets.clearTimers();
    app.tempVoice.clearTimers();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  world.sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  world.lastSent = (channelId) => [...world.sent].reverse().find((s) => s.channelId === channelId);
  world.sentTo = (channelId) => world.sent.filter((s) => s.channelId === channelId);
  return world;
}

function makeVoiceLib() {
  const status = {
    Ready: 'ready',
    Destroyed: 'destroyed',
    Disconnected: 'disconnected',
    Signalling: 'signalling',
    Connecting: 'connecting',
  };
  const connections = new Map();
  const lib = {
    VoiceConnectionStatus: status,
    joinCalls: [],
    failEnter: false,
    joinVoiceChannel(opts) {
      lib.joinCalls.push(opts);
      const conn = new EventEmitter();
      conn.joinConfig = { channelId: opts.channelId, guildId: opts.guildId };
      conn.state = { status: status.Ready };
      conn.destroy = () => {
        if (conn.state.status === status.Destroyed) return;
        conn.state = { status: status.Destroyed };
        connections.delete(opts.guildId);
        conn.emit(status.Destroyed);
      };
      connections.set(opts.guildId, conn);
      return conn;
    },
    getVoiceConnection: (gid) => connections.get(gid),
    async entersState(conn) {
      if (lib.failEnter) throw new Error('timed out');
      return conn;
    },
    connections,
  };
  return lib;
}

module.exports = { createWorld, pngBuffer, ROOT, BOT_ID, GUILD_ID, nextId };
