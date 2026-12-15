'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { MessageFlags } = require('discord.js');
const { warn } = require('../utils/errors');
const { isAdmin } = require('../utils/permissions');
const settingsStore = require('./settings');
const { filterOptionsFor, presetFor } = require('./filters');
const { normalizeTrack, planQuery, truncate } = require('./search');
const { buildHelpPayload, buildPanelPayload } = require('./panel');
const { ShoukakuAdapter, FakeAdapter } = require('./adapters');
const { NativeAdapter, searchNative, resolveNative } = require('./nativeAdapter');
const { RemoteAdapter, encodeControl, decodeControl } = require('./remoteAdapter');
const { WorkerNode } = require('./workerNode');
const { VOICE_CATEGORY_ID } = require('../systems/voiceCategory');

const SESSIONS = 'musicSessions';
const PANELS = 'musicPanels';
const PLAYLISTS = 'musicPlaylists';
const FAVORITES = 'musicFavorites';
const PROGRESS_MS = 5000;
// A track normally starts within a few seconds. If Lavalink hasn't fired
// TrackStartEvent after this long, the load has failed — tell the room
// and move on instead of sitting on "Loading..." forever.
const LOAD_TIMEOUT_MS = 60000;
// The last listener left the music room: this long later the bot heads back
// to its 24/7 seat (voice247) — mode247/autoDisconnect never block it.
const HOME_RETURN_MS = 10000;

// One session per guild (a bot sits in a single voice channel per guild),
// but one panel record per voice channel. Panels in every room show the
// same session; pressing PLAY from another room moves the session there.
class MusicManager {
  constructor(app) {
    this.app = app;
    this.sessions = new Map(); // guildId -> session
    this.searches = new Map(); // token -> pending search results
    this.fake = false;
    // Grace before an empty music room sends the bot back to voice247.
    this.homeReturnMs = HOME_RETURN_MS;
    // Modes: 'local' = this process plays (native/Lavalink); 'remote' = main
    // bot owns panels/queue/search and worker bots do the audio via the
    // control channel; 'worker' = dumb audio node (no panels at all).
    this.mode = app.isMusicWorker ? 'worker' : (((app.config || {}).music || {}).mode === 'workers' ? 'remote' : 'local');
    this._workerNode = null;
    // Cached control-channel object. The name matters: an instance field
    // called `_controlChannel` would shadow the `_controlChannel()` method and
    // every command send would throw "not a function".
    this._controlChannelCache = null;
    // Worker-side control listener: dedup + REST fallback poll (see
    // _startControlPoll) so a worker hears the main bot even when the
    // Message Content Intent is off on its application.
    this._controlSeen = new Set(); // control message id -> true
    this._controlPoll = null;
    this._controlEpoch = 0; // worker start time; old lines are never replayed
    // One audio node per room: this process is the scheduler. Nodes announce
    // themselves (hello), claim rooms, and every command carries `to` so only
    // the chosen node moves — a room never fills up with bots.
    this._aliveWorkers = new Map(); // worker bot id -> last seen (ms)
    this._roomClaims = new Map(); // voice room id -> worker bot id
    this._pendingRoom = new Map(); // room -> { obj, tried } job awaiting a node
    this._roomPick = new Map(); // room -> { to, at } recent node choice
    this._workerRoom = new Map(); // worker id -> room it currently sits in (job or home seat)
    this._workerRR = 0;
    this._pingTimer = null;
    // Delivery receipts: every control line must be acknowledged by the node
    // that received it, otherwise it is re-sent (the channel is lossy under
    // load — a vanished `play` used to leave the room silent while the panel
    // reported a bogus skip).
    this._acks = new Set(); // "room:type" -> receipt seen
    this._awaiting = new Map(); // "room:type" -> token for the in-flight waiter
    // Main-bot music can be handed to worker bots (GLORY_DISABLE_MUSIC=1, or
    // config music.enabled=false). Workers are never disabled by config.
    this.envDisabled =
      (process.env.GLORY_DISABLE_MUSIC === '1' || (app.config && app.config.music && app.config.music.enabled === false)) &&
      !app.isMusicWorker;
    // Engine: 'lavalink' (only), 'native' (only), or 'auto' (Lavalink first,
    // native @discordjs/voice fallback so hosts without Java still play).
    const cfgEngine = ((app.config && app.config.lavalink) || {}).engine;
    this.engine = cfgEngine === 'native' || cfgEngine === 'lavalink' ? cfgEngine : 'auto';
    this.shoukaku = null;
    this._restored = false;
    this._uidSeq = 0;
    this._msgCache = new Map(); // messageId -> message object
    this._panelChains = new Map(); // panel channel voice id -> promise chain
    this._autostartChild = null;
    this._nodeOptions = [];
    this._ensureTimer = null;
    this._shuttingDown = false;
    this._javaMissing = false;
    const cfg = (app.config && app.config.lavalink) || {};
    this.configured = Boolean(cfg.enabled && Array.isArray(cfg.nodes) && cfg.nodes.length) && !this.envDisabled;
    if (this.configured && this.mode === 'local') this._startShoukaku(cfg);
  }

  // ----- backend lifecycle -----

  _startShoukaku(cfg) {
    try {
      const { Shoukaku, Connectors } = require('shoukaku');
      const nodes = cfg.nodes.map((n, i) => ({
        name: n.name || `Glory-${i + 1}`,
        url: n.url,
        auth: n.auth,
        secure: Boolean(n.secure),
      }));
      this._nodeOptions = nodes;
      this.shoukaku = new Shoukaku(new Connectors.DiscordJS(this.app.client), nodes, {
        resume: true,
        resumeTimeout: 60,
        resumeByLibrary: true,
        reconnectTries: 60,
        reconnectInterval: 5,
        restTimeout: 30,
        moveOnDisconnect: true,
        voiceConnectionTimeout: 15,
      });
      this.shoukaku.on('ready', (name) => {
        console.log(`[music] lavalink node ${name} ready`);
        this._restoreOnce().catch((err) => warn('music', 'session restore failed', err));
        this._resumeQueued().catch((err) => warn('music', 'queue resume failed', err));
      });
      this.shoukaku.on('error', (name, err) => {
        const message = err && err.message ? err.message : String(err);
        if (message.includes('ECONNREFUSED')) {
          // Expected while Lavalink is still booting: log once, then sparse.
          this._nodeErrorCounts = this._nodeErrorCounts || {};
          const count = (this._nodeErrorCounts[name] = (this._nodeErrorCounts[name] || 0) + 1);
          if (count === 1 || count % 12 === 0) warn('music', `node ${name} unreachable (${message})`);
          return;
        }
        warn('music', `node ${name} error`, err);
      });
      this.shoukaku.on('close', (name, code, reason) => warn('music', `node ${name} closed (code ${code}: ${reason})`));
      this.shoukaku.on('disconnect', (name, count) => {
        warn('music', `node ${name} disconnected (reconnects left: ${count})`);
        this._scheduleNodeReadd(name);
      });
      this.shoukaku.on('reconnecting', (name, left, interval) => {
        console.log(`[music] node ${name} reconnecting in ${interval}s (${left} tries left)`);
      });
    } catch (err) {
      warn('music', 'could not start the Lavalink client', err);
      this.shoukaku = null;
    }
  }

  // Shoukaku 4.3 quirk: when the first connection attempts fail (Lavalink
  // still booting via autostart) and a later attempt succeeds, the library
  // keeps the stale connectError, closes the good socket and ends in
  // DISCONNECTED with the node removed. Re-adding the node (it then
  // connects on the first try because Lavalink is up) self-heals this.
  _scheduleNodeReadd(name) {
    if (this._shuttingDown || this.fake || !this.shoukaku || this._javaMissing) return;
    const opts = this._nodeOptions.find((n) => n.name === name);
    if (!opts) return;
    const timer = setTimeout(() => {
      if (this._shuttingDown || !this.shoukaku || this.shoukaku.nodes.has(name)) return;
      console.log(`[music] re-adding lavalink node ${name}`);
      try {
        this.shoukaku.addNode({ ...opts });
      } catch (err) {
        warn('music', `re-adding node ${name} failed`, err);
      }
    }, 2000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  ensureNodes() {
    if (!this.shoukaku || this.fake || this._shuttingDown || this._javaMissing) return;
    for (const opts of this._nodeOptions) {
      if (!this.shoukaku.nodes.has(opts.name)) this._scheduleNodeReadd(opts.name);
    }
  }

  enableFake() {
    this.fake = true;
    return this;
  }

  hasBackend() {
    return this.fake || this.mode === 'remote' || this.mode === 'worker' || Boolean(this.shoukaku) || this.nativeEnabled();
  }

  nativeEnabled() {
    if (this.envDisabled) return false;
    // Workers never search (the main bot resolves tracks and sends URLs);
    // the main bot searches natively in local AND remote modes — only the
    // audio engine differs, and _ensureAdapter checks remote mode first.
    if (this.mode === 'worker') return false;
    if (this.engine === 'lavalink') return false;
    return process.env.GLORY_NATIVE_FALLBACK !== '0';
  }

  idealNode() {
    if (this.fake) return null;
    if (!this.shoukaku) return null;
    return this.shoukaku.getIdealNode() || null;
  }

  nodeConnected() {
    return this.fake || this.mode === 'remote' || Boolean(this.idealNode()) || this.nativeEnabled();
  }

  // Called from ready.js. Starts the local Lavalink jar when configured
  // (autoStart) and the port is not already serving.
  async init() {
    // Audio nodes run the native engine directly — nothing to start here,
    // but the control listener must be up: it is how the main bot drives them.
    if (this.mode === 'worker') {
      this._startControlPoll();
      this.workerNode().startHeartbeat(); // tell the main bot "I am here"
      return true;
    }
    // Main bot in workers mode: discover the audio nodes it will command.
    if (this.mode === 'remote') this._startWorkerDiscovery();
    if (!this.configured && !this.fake && !this.nativeEnabled()) {
      console.log('[music] lavalink is disabled in config — music panels will report "not set up"');
      return false;
    }
    // Remote/worker processes never run Lavalink (native engine only).
    if (this.mode === 'local' && this.engine !== 'native') {
      await this.maybeStartLavalink().catch((err) => warn('music', 'lavalink autostart failed', err));
    }
    if (this.shoukaku && !this._ensureTimer) {
      this._ensureTimer = setInterval(() => {
        try {
          this.ensureNodes();
        } catch (_) { /* next tick retries */ }
      }, 15000);
      if (typeof this._ensureTimer.unref === 'function') this._ensureTimer.unref();
      this.ensureNodes();
    }
    return true;
  }

  async _probeNode(base, auth, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/v4/info`, { headers: { Authorization: auth }, signal: ctrl.signal });
      return res.ok;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async maybeStartLavalink() {
    const cfg = this.app.config.lavalink || {};
    if (this.fake || cfg.autoStart === false) return false;
    if (process.env.GLORY_NO_LAVALINK_AUTOSTART === '1' || process.env.NODE_ENV === 'test') return false;
    const dir = path.join(this.app.rootDir, 'lavalink');
    const jar = path.join(dir, 'Lavalink.jar');
    if (!fs.existsSync(jar)) {
      // Self-install: download the server jar on first run (hosting panels
      // often have no shell access while the bot is running).
      const jarUrl = cfg.jarUrl || 'https://github.com/lavalink-devs/Lavalink/releases/download/4.3.0/Lavalink.jar';
      try {
        console.log(`[music] Lavalink.jar missing — downloading it now (about 96 MB, one time only)...`);
        const res = await fetch(jarUrl, { redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${jar}.download`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, jar);
        console.log(`[music] Lavalink.jar downloaded (${Math.round(buf.length / 1024 / 1024)} MB)`);
      } catch (err) {
        warn('music', 'could not download Lavalink.jar (run scripts/setup-lavalink.ps1 manually)', err);
        return false;
      }
    }
    const node = (cfg.nodes && cfg.nodes[0]) || { url: '127.0.0.1:2333', auth: '' };
    const base = String(node.url).startsWith('http') ? node.url : `http://${node.url}`;
    if (await this._probeNode(base, node.auth || '', 800)) {
      console.log('[music] lavalink already running');
      return false;
    }
    const javaBin = process.env.JAVA_HOME
      ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
      : 'java';
    const exe = process.env.JAVA_HOME && fs.existsSync(javaBin) ? javaBin : 'java';
    // spawn stdio needs an integer fd (a lazy WriteStream is rejected).
    let logFd = null;
    try {
      logFd = fs.openSync(path.join(dir, 'autostart.log'), 'a');
    } catch (_) { /* child output is discarded */ }
    const child = spawn(exe, ['-jar', jar], {
      cwd: dir,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd === null ? 'ignore' : logFd, logFd === null ? 'ignore' : logFd],
    });
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch (_) { /* the child owns its dup now */ }
    }
    child.on('error', (err) => {
      if (err && err.code === 'ENOENT') this._javaMissing = true;
      warn('music', `lavalink autostart spawn failed — is Java 21 installed on this host? (${err.message})`);
    });
    child.on('spawn', () => {
      console.log(`[music] lavalink autostarted (pid ${child.pid}) — logs in lavalink/autostart.log`);
    });
    if (typeof child.unref === 'function') child.unref();
    this._autostartChild = child;
    return true;
  }

  // Stops timers and persists everything (called on shutdown/tests cleanup).
  stop() {
    this._shuttingDown = true;
    if (this._ensureTimer) {
      clearInterval(this._ensureTimer);
      this._ensureTimer = null;
    }
    for (const session of this.sessions.values()) {
      this._clearIdleTimer(session);
      this._stopProgressTimer(session);
      this.persist(session);
    }
    this.searches.clear();
    this._msgCache.clear();
    if (this._autostartChild && !this._autostartChild.killed) {
      try {
        this._autostartChild.kill();
      } catch (_) { /* already gone */ }
      this._autostartChild = null;
    }
    if (this.shoukaku) {
      try {
        for (const node of this.shoukaku.nodes.values()) node.disconnect(1000, 'Glory shutdown');
      } catch (_) { /* already closed */ }
    }
  }

  // ----- settings -----

  getSettings(guildId) {
    return settingsStore.getSettings(this.app, guildId);
  }

  saveSettings(guildId, patch) {
    return settingsStore.saveSettings(this.app, guildId, patch);
  }

  // ----- panels & sessions storage -----

  panelsTable() {
    return this.app.store.collection(PANELS);
  }

  getPanelRecord(voiceChannelId) {
    if (!voiceChannelId) return null;
    return this.panelsTable().get(String(voiceChannelId)) || null;
  }

  savePanelRecord(rec) {
    this.panelsTable().set(String(rec.voiceChannelId), { ...rec });
    return rec;
  }

  getSession(guildId) {
    return this.sessions.get(String(guildId)) || null;
  }

  getOrCreateSession(guildId, voiceChannelId, textChannelId) {
    const key = String(guildId);
    let session = this.sessions.get(key);
    if (session) return session;
    const settings = this.getSettings(key);
    session = {
      guildId: key,
      voiceChannelId: voiceChannelId || null,
      textChannelId: textChannelId || null,
      queue: [],
      current: null,
      paused: false,
      loading: false,
      lastFailed: null,
      volume: settings.defaultVolume,
      loop: 'off',
      filter: 'off',
      votes: [],
      positionMs: 0,
      connected: false,
      adapter: null,
      _advancing: false,
      _stopping: false,
      _endedUid: null,
      _idleTimer: null,
      _progressTimer: null,
      _loadTimer: null,
      _startWaiters: [],
      _panelSeq: 0,
    };
    this.sessions.set(key, session);
    return session;
  }

  persist(session) {
    if (!session || !session.guildId) return;
    try {
      this.app.store.collection(SESSIONS).set(String(session.guildId), {
        guildId: session.guildId,
        voiceChannelId: session.voiceChannelId,
        textChannelId: session.textChannelId,
        queue: session.queue,
        current: session.current,
        paused: session.paused,
        volume: session.volume,
        loop: session.loop,
        filter: session.filter,
        votes: session.votes,
        savedAt: Date.now(),
      });
    } catch (err) {
      warn('music', 'session persist failed', err);
    }
  }

  makeUid() {
    this._uidSeq += 1;
    return `${Date.now().toString(36)}-${this._uidSeq.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  }

  makeToken() {
    return crypto.randomBytes(6).toString('hex');
  }

  // ----- channel resolution -----

  // A temp room is one with a local TempVoice record — or, for worker bots
  // (whose own DB never saw the room created by the main bot), any voice room
  // sitting in the VV category.
  _isTempVoiceRoom(voiceChannel) {
    if (!voiceChannel) return false;
    const tv = this.app.tempVoice;
    if (tv && typeof tv.getRecord === 'function' && tv.getRecord(voiceChannel.id)) return true;
    return String(voiceChannel.parentId || '') === VOICE_CATEGORY_ID;
  }

  // A worker's idle home seat: its env override wins, then the configured
  // voice247 channel (each worker branch pins its own room there).
  homeChannelId() {
    return (
      this.app.workerHomeChannelId ||
      (this.app.settings && this.app.settings.channel && this.app.settings.channel('voice247')) ||
      (this.app.config && this.app.config.channels && this.app.config.channels.voice247) ||
      null
    );
  }

  // Worker startup: sit idle (connected, nothing playing) in the home room.
  async seatHome(guild) {
    if (this.mode === 'worker') return this.workerNode().seatHome(guild);
    if (!this.app.isMusicWorker || this.envDisabled || !guild) return false;
    const home = this.homeChannelId();
    if (!home) return false;
    const session = this.getOrCreateSession(guild.id, home, home);
    if (session.connected && session.voiceChannelId === home) return true;
    return this.connectSession(session, home);
  }

  resolveTextChannel(guild, voiceChannel, settings) {
    const sendable = (ch) => Boolean(ch && typeof ch.send === 'function');
    // TempVoice rooms carry their panel in their own text chat.
    if (this._isTempVoiceRoom(voiceChannel)) return voiceChannel;
    if (settings.textChannelId) {
      const configured = guild.channels.cache.get(settings.textChannelId);
      if (sendable(configured)) return configured;
    }
    const named = [...guild.channels.cache.values()].find(
      (ch) => ch.type === 0 && /music|🎵|الموسيقى/i.test(ch.name || ''),
    );
    if (named) return named;
    return voiceChannel;
  }

  // Workers claim rooms: a worker never posts a panel into a voice channel
  // where another bot is already sitting (prevents two music bots in one
  // room fighting over playback).
  _channelHasOtherBot(guild, voiceChannelId) {
    if (!guild || !voiceChannelId) return false;
    const myId = this.app.client.user?.id;
    const ch = guild.channels.cache.get(voiceChannelId);
    if (ch && ch.members && typeof ch.members.values === 'function') {
      try {
        if ([...ch.members.values()].some((m) => m.user?.bot && m.id !== myId)) return true;
      } catch (_) { /* fall through to the member scan */ }
    }
    if (guild.members && guild.members.cache) {
      return [...guild.members.cache.values()].some(
        (m) => m.user?.bot && m.id !== myId && m.voice?.channelId === voiceChannelId,
      );
    }
    return false;
  }

  countHumans(guild, voiceChannelId) {
    if (!guild || !voiceChannelId) return 0;
    const ch = guild.channels.cache.get(voiceChannelId);
    if (ch && ch.members && typeof ch.members.values === 'function') {
      try {
        return [...ch.members.values()].filter((m) => !m.user?.bot).length;
      } catch (_) { /* fall through to the member scan */ }
    }
    if (guild.members && guild.members.cache) {
      return [...guild.members.cache.values()].filter(
        (m) => m.voice && m.voice.channelId === voiceChannelId && !m.user?.bot,
      ).length;
    }
    return 0;
  }

  // Strict fetch: distinguishes "message deleted" (safe to repost) from a
  // transient/API failure (must NOT repost — that would duplicate the
  // panel in the room). One panel per room, edited in place forever.
  async _fetchMessageStrict(channel, messageId) {
    if (!channel || !messageId) return { msg: null, deleted: false, error: null };
    const cached = this._msgCache.get(String(messageId));
    if (cached) return { msg: cached, deleted: false, error: null };
    if (typeof channel.messages?.fetch !== 'function') {
      return { msg: null, deleted: false, error: new Error('channel has no messages manager') };
    }
    try {
      const msg = await channel.messages.fetch(messageId);
      if (msg) this._msgCache.set(String(messageId), msg);
      return { msg: msg || null, deleted: !msg, error: null };
    } catch (err) {
      if (err && (err.code === 10008 || err.code === 10003)) return { msg: null, deleted: true, error: err };
      return { msg: null, deleted: false, error: err };
    }
  }

  async _fetchMessage(channel, messageId) {
    const result = await this._fetchMessageStrict(channel, messageId);
    return result.msg;
  }

  sessionPosition(session) {
    let pos = session.adapter && typeof session.adapter.getPosition === 'function'
      ? Number(session.adapter.getPosition()) || 0
      : Number(session.positionMs) || 0;
    if (session.current && session.current.durationMs > 0) pos = Math.min(pos, session.current.durationMs);
    if (Number.isFinite(pos) && pos > 0) session.positionMs = pos;
    return pos;
  }

  async updatePanel(panelRecord, session) {
    const s = session || this.getSession(panelRecord.guildId);
    if (!s) return false;
    const vcId = String(panelRecord.voiceChannelId);
    const previous = this._panelChains.get(vcId) || Promise.resolve();
    const run = async () => {
      const settings = this.getSettings(panelRecord.guildId);
      s.positionMs = this.sessionPosition(s);
      const payload = await buildPanelPayload(this.app, s, panelRecord, settings, {
        isFavorite: s.current ? this._trackFavoritedSomewhere(s.current) : false,
      });
      const guild = this.app.client.guilds.cache.get(panelRecord.guildId);
      const channel = guild && guild.channels.cache.get(panelRecord.textChannelId);
      if (!channel || typeof channel.send !== 'function') return false;
      const { flags, ...body } = payload; // edits to a V2 message must not re-send flags
      let msg = null;
      if (panelRecord.panelMessageId) {
        const fetched = await this._fetchMessageStrict(channel, panelRecord.panelMessageId);
        msg = fetched.msg;
        if (!msg && !fetched.deleted) {
          // Transient fetch failure: keep the stored panel id and skip
          // this update instead of posting a duplicate panel message.
          warn('music', `panel fetch failed for ${vcId} (keeping the existing panel)`, fetched.error);
          return false;
        }
      }
      if (!msg) {
        msg = await channel.send(payload);
        panelRecord.panelMessageId = msg.id;
        panelRecord.textChannelId = channel.id;
        this.savePanelRecord(panelRecord);
        this._msgCache.set(String(msg.id), msg);
        return true;
      }
      try {
        await msg.edit(body);
      } catch (err) {
        if (err && (err.code === 10008 || err.code === 10003)) {
          this._msgCache.delete(String(msg.id));
          const fresh = await channel.send(payload).catch(() => null);
          if (fresh) {
            panelRecord.panelMessageId = fresh.id;
            panelRecord.textChannelId = channel.id;
            this.savePanelRecord(panelRecord);
            this._msgCache.set(String(fresh.id), fresh);
          }
        } else {
          warn('music', `panel edit failed for ${vcId}`, err);
        }
      }
      return true;
    };
    const next = previous.then(run, run);
    this._panelChains.set(vcId, next.catch(() => {}));
    return next;
  }

  async updateGuildPanels(guildId) {
    const records = Object.values(this.panelsTable().all()).filter((r) => r && r.guildId === String(guildId));
    // Sequential edits: firing every panel edit in parallel is a request
    // burst that trips host rate limits (shared node IP).
    for (const rec of records) {
      await this.updatePanel(rec).catch(() => {});
    }
  }

  async updateSessionPanel(session) {
    if (!session) return;
    await this.updateGuildPanels(session.guildId).catch((err) => warn('music', 'panel update failed', err));
  }

  // Posts the Help message (once) and the Music Panel (edited in place
  // afterwards) for a voice channel. Safe to call on every join: existing
  // messages are found by their stored IDs, never duplicated.
  async ensurePanel(guild, voiceChannel) {
    const settings = this.getSettings(guild.id);
    let textChannel = this.resolveTextChannel(guild, voiceChannel, settings);
    let rec = this.getPanelRecord(voiceChannel.id);
    if (rec && rec.textChannelId) {
      const existing = guild.channels.cache.get(rec.textChannelId);
      if (existing && typeof existing.send === 'function') textChannel = existing;
    }
    if (!rec) {
      rec = {
        guildId: guild.id,
        voiceChannelId: voiceChannel.id,
        textChannelId: textChannel.id,
        panelMessageId: null,
        helpMessageId: null,
        createdAt: Date.now(),
      };
      this.savePanelRecord(rec);
    }
    const session = this.getOrCreateSession(guild.id, voiceChannel.id, textChannel.id);
    if (!session.textChannelId) session.textChannelId = textChannel.id;

    // TempVoice rooms keep exactly two cards in their chat: their control
    // panel + this music panel. The help card is never posted there, and an
    // old one is removed so no third card can pile up.
    const isTempRoom = this._isTempVoiceRoom(voiceChannel);
    if (isTempRoom) {
      if (rec.helpMessageId) {
        const oldHelp = await this._fetchMessageStrict(textChannel, rec.helpMessageId);
        if (oldHelp.msg && typeof oldHelp.msg.delete === 'function') await oldHelp.msg.delete().catch(() => {});
        rec.helpMessageId = null;
        this.savePanelRecord(rec);
      }
    } else {
      let helpOk = false;
      if (rec.helpMessageId) {
        const fetched = await this._fetchMessageStrict(textChannel, rec.helpMessageId);
        helpOk = Boolean(fetched.msg);
        if (!fetched.msg && !fetched.deleted) {
          warn('music', `help fetch failed in ${textChannel.id} (keeping the existing help)`, fetched.error);
          helpOk = true; // skip posting this time; retried on the next join
        }
      }
      if (!helpOk) {
        try {
          const help = await textChannel.send(await buildHelpPayload(this.app, settings, guild));
          rec.helpMessageId = help.id;
          this.savePanelRecord(rec);
          this._msgCache.set(String(help.id), help);
        } catch (err) {
          warn('music', `help post failed in ${textChannel.id}`, err);
        }
      }
    }

    let panelMsg = null;
    let panelDeleted = !rec.panelMessageId;
    if (rec.panelMessageId) {
      const fetched = await this._fetchMessageStrict(textChannel, rec.panelMessageId);
      panelMsg = fetched.msg;
      panelDeleted = fetched.deleted;
      if (!panelMsg && !panelDeleted) {
        warn('music', `panel fetch failed in ${textChannel.id} (keeping the existing panel)`, fetched.error);
      }
    }
    if (panelMsg) {
      await this.updatePanel(rec, session);
    } else if (panelDeleted) {
      try {
        const payload = await buildPanelPayload(this.app, session, rec, settings, {
          isFavorite: session.current ? this._trackFavoritedSomewhere(session.current) : false,
        });
        const msg = await textChannel.send(payload);
        rec.panelMessageId = msg.id;
        rec.textChannelId = textChannel.id;
        this.savePanelRecord(rec);
        this._msgCache.set(String(msg.id), msg);
      } catch (err) {
        warn('music', `panel post failed in ${textChannel.id}`, err);
      }
    }
    // Two-panel rule: a temp room's chat keeps only its control panel and
    // this music panel — anything else the bot posted there is swept.
    if (isTempRoom && typeof this.app.tempVoice?.enforceRoomPanels === 'function') {
      await this.app.tempVoice.enforceRoomPanels(voiceChannel).catch(() => {});
    }
    return { panelRecord: rec, session, textChannel };
  }

  async ensurePanelForVoice(guild, voiceChannelId) {
    const ch = guild.channels.cache.get(voiceChannelId) || (await guild.channels.fetch(voiceChannelId).catch(() => null));
    if (!ch) return null;
    const isVoice = ch.type === 2 || ch.isVoiceBased?.() === true || ch.createOpts?.type === 2;
    if (!isVoice) return null;
    return this.ensurePanel(guild, ch);
  }

  async refreshStoredPanels(guild) {
    if (this.envDisabled || this.mode === 'worker') return 0;
    const records = Object.values(this.panelsTable().all()).filter((r) => r && r.guildId === guild.id);
    for (const rec of records) {
      const session = this.getOrCreateSession(guild.id, rec.voiceChannelId, rec.textChannelId);
      await this.updatePanel(rec, session).catch((err) => warn('music', `panel refresh ${rec.voiceChannelId} failed`, err));
    }
    return records.length;
  }

  // ----- voice events -----

  async onVoiceState(oldState, newState) {
    if (this.envDisabled) return;
    try {
      const guild = (newState && newState.guild) || (oldState && oldState.guild);
      const member = (newState && newState.member) || (oldState && oldState.member);
      if (!guild || !member || member.user?.bot) return;
      const fromId = oldState?.channelId || null;
      const toId = newState?.channelId || null;
      if (fromId === toId) return;

      if (toId) {
        const session = this.getSession(guild.id);
        if (session && session.voiceChannelId === toId) {
          this._clearIdleTimer(session);
          this._clearHomeTimer(session); // someone is back: the bot stays
        }
        // Workers post NO panels (all panels belong to the main bot, whose
        // application emojis render everywhere); they only do audio.
        if (this.mode !== 'worker' && !(this.app.isMusicWorker && this._channelHasOtherBot(guild, toId))) {
          await this.ensurePanelForVoice(guild, toId).catch((err) => warn('music', 'panel ensure failed', err));
        }
      }
      if (fromId) {
        const session = this.getSession(guild.id);
        if (session && session.voiceChannelId === fromId && session.connected) {
          // Last listener left: after a short grace the bot returns to the
          // voice247 seat (queue kept) — even with mode247/autoDisconnect on.
          if (this.countHumans(guild, fromId) === 0) this._scheduleHomeReturn(session);
        }
      }
    } catch (err) {
      warn('music', 'voice state handler failed', err);
    }
  }

  _clearIdleTimer(session) {
    if (session._idleTimer) {
      clearTimeout(session._idleTimer);
      session._idleTimer = null;
    }
  }

  _clearHomeTimer(session) {
    if (session._homeTimer) {
      clearTimeout(session._homeTimer);
      session._homeTimer = null;
    }
  }

  // The music room emptied: after homeReturnMs (10s) the bot goes back to its
  // 24/7 seat. Rejoining the room or connecting again cancels the pending move.
  _scheduleHomeReturn(session) {
    this._clearHomeTimer(session);
    const timer = setTimeout(() => {
      session._homeTimer = null;
      this._returnHome(session).catch((err) => warn('music', 'return home failed', err));
    }, Math.max(0, Number(this.homeReturnMs) || 0));
    if (typeof timer.unref === 'function') timer.unref();
    session._homeTimer = timer;
  }

  async _returnHome(session) {
    if (!session.connected) return;
    const guild = this.app.client.guilds.cache.get(session.guildId);
    if (guild && this.countHumans(guild, session.voiceChannelId) > 0) return; // someone came back
    if (session.current) {
      session.queue.unshift(session.current);
      session.current = null;
      session.votes = [];
      session.paused = false;
    }
    // Workers don't disconnect: they glide straight back to their idle home
    // seat (and stay connected there, ready for the next room).
    if (this.app.isMusicWorker) {
      const home = this.homeChannelId();
      if (!home || home === session.voiceChannelId) return;
      session.loading = false;
      this._clearLoadTimer(session);
      await this.connectSession(session, home);
      this.persist(session);
      await this.updateSessionPanel(session).catch(() => {});
      return;
    }
    // disconnectSession releases the music hold and ticks the voice manager,
    // which rejoins the home seat (voice247 by default).
    await this.disconnectSession(session);
  }

  _scheduleIdleCheck(session) {
    this._clearIdleTimer(session);
    const settings = this.getSettings(session.guildId);
    if (settings.mode247 || !settings.autoDisconnect) return;
    const delay = Math.max(0, settings.idleSeconds * 1000);
    const timer = setTimeout(() => {
      session._idleTimer = null;
      this._idleDisconnect(session).catch((err) => warn('music', 'idle disconnect failed', err));
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    session._idleTimer = timer;
  }

  async _idleDisconnect(session) {
    if (!session.connected) return;
    const settings = this.getSettings(session.guildId);
    if (settings.mode247 || !settings.autoDisconnect) return;
    const guild = this.app.client.guilds.cache.get(session.guildId);
    if (guild && this.countHumans(guild, session.voiceChannelId) > 0) return;
    if (session.current) {
      session.queue.unshift(session.current);
      session.current = null;
      session.votes = [];
      session.paused = false;
    }
    await this.disconnectSession(session);
  }

  _startProgressTimer(session) {
    if (session._progressTimer) return;
    const timer = setInterval(() => {
      const failedRecent = session.lastFailed && Date.now() - session.lastFailed.at < 90000;
      if (!session.current && !session.loading && !failedRecent) {
        this._stopProgressTimer(session);
        // One final refresh so every room's panel clears its last state
        // (e.g. the failure line) instead of freezing on it.
        this.updateSessionPanel(session).catch(() => {});
        return;
      }
      if (!session.connected && !session.current) return;
      // Refresh EVERY room's panel, not just the playing room's — all
      // panels are the same message edited in place, never reposted.
      this.updateSessionPanel(session).catch(() => {});
    }, PROGRESS_MS);
    if (typeof timer.unref === 'function') timer.unref();
    session._progressTimer = timer;
    if (Array.isArray(this.app.timers) && !this.app.timers.includes(timer)) this.app.timers.push(timer);
  }

  _stopProgressTimer(session) {
    if (session._progressTimer) {
      clearInterval(session._progressTimer);
      session._progressTimer = null;
    }
  }

  // ----- adapters & transport -----

  _callbacksFor(session) {
    return {
      onStart: (record, track) => this._onTrackStart(session, record, track),
      onEnd: (reason, record) => this._onTrackEnd(session, reason, record),
      onException: (err, record) => this._onTrackException(session, err, record),
      onUpdate: (pos) => {
        session.positionMs = pos;
      },
      onDisconnect: () => this._onAdapterDisconnect(session),
    };
  }

  _ensureAdapter(session) {
    if (this.fake) {
      if (!(session.adapter instanceof FakeAdapter)) {
        session.adapter = new FakeAdapter(this._callbacksFor(session));
      }
      return session.adapter;
    }
    if (this.mode === 'remote') {
      if (!(session.adapter instanceof RemoteAdapter)) {
        session.adapter = new RemoteAdapter(
          this.app,
          session,
          this._callbacksFor(session),
          (obj) => this._deliver(obj), // addressed + acknowledged, one node per room
        );
      }
      return session.adapter;
    }
    if (session.adapter) {
      // Upgrade a native session to Lavalink once a node is available and
      // this session is disconnected (e.g. Lavalink finished booting).
      if (session.adapter.isNative && this.idealNode() && !session.connected && this.engine !== 'native') {
        session.adapter = null;
      } else {
        return session.adapter;
      }
    }
    if (this.idealNode()) {
      session.adapter = new ShoukakuAdapter(this.shoukaku, session.guildId, this._callbacksFor(session));
    } else if (this.nativeEnabled()) {
      console.log('[music] Lavalink unavailable — using the native fallback engine for this session');
      session.adapter = new NativeAdapter(session.guildId, this.app, this._callbacksFor(session));
    } else if (this.shoukaku) {
      session.adapter = new ShoukakuAdapter(this.shoukaku, session.guildId, this._callbacksFor(session));
    }
    return session.adapter;
  }

  async connectSession(session, voiceChannelId = session.voiceChannelId) {
    const adapter = this._ensureAdapter(session);
    if (!adapter || !voiceChannelId) return false;
    this._clearHomeTimer(session); // reconnecting cancels a pending return home
    // Tell the 24/7 watchdog to stand down while music owns the voice slot.
    if (this.app.voice && typeof this.app.voice.setMusicHold === 'function') this.app.voice.setMusicHold(true);
    await adapter.connect(voiceChannelId);
    session.voiceChannelId = voiceChannelId;
    session.connected = true;
    await adapter.setVolume(session.volume).catch(() => {});
    await adapter.setFilters(filterOptionsFor(session.filter, session.volume)).catch(() => {});
    return true;
  }

  async disconnectSession(session) {
    session._stopping = true;
    try {
      this._stopProgressTimer(session);
      this._clearIdleTimer(session);
      if (session.adapter) await session.adapter.destroy().catch(() => {});
      session.connected = false;
      this.persist(session);
      await this.updateSessionPanel(session);
    } finally {
      session._stopping = false;
    }
    if (this.app.voice && typeof this.app.voice.setMusicHold === 'function') this.app.voice.setMusicHold(false);
    if (this.app.voice && typeof this.app.voice.tick === 'function') {
      this.app.voice.tick().catch(() => {});
    }
  }

  async playNext(session, { reason = 'finished' } = {}) {
    if (session._advancing) return false;
    session._advancing = true;
    try {
      let activeReason = reason;
      let prev = session.current;
      let attempts = 0;
      // Sequentially try tracks until one actually starts (broken tracks
      // are skipped instead of wedging the queue).
      for (;;) {
        let next = null;
        if (activeReason === 'start' && prev) {
          next = prev;
        } else if (activeReason === 'finished' && session.loop === 'track' && prev) {
          next = prev;
        } else {
          if (activeReason === 'finished' && session.loop === 'queue' && prev) session.queue.push(prev);
          next = session.queue.shift() || null;
        }
        session.current = next;
        session.votes = [];
        session.positionMs = 0;
        session.paused = false;
        if (!next) {
          session.loading = false;
          this._clearLoadTimer(session);
          if (session.lastFailed && Date.now() - session.lastFailed.at < 90000) this._startProgressTimer(session);
          else this._stopProgressTimer(session);
          this.persist(session);
          await this.updateSessionPanel(session);
          this._scheduleIdleCheck(session);
          return true;
        }
        attempts += 1;
        if (attempts > 50) {
          session.loading = false;
          session.queue.unshift(next);
          session.current = null;
          this.persist(session);
          await this.updateSessionPanel(session);
          return false;
        }
        if (!this.nodeConnected()) {
          // Node briefly down: put the track back at the front, keep the queue.
          session.loading = false;
          session.queue.unshift(next);
          session.current = null;
          session.connected = false;
          this.persist(session);
          await this.updateSessionPanel(session);
          return false;
        }
        try {
          // Show "Loading..." on the panel while we connect/load the track.
          session.loading = true;
          this._armLoadTimer(session, next.uid);
          this.updateSessionPanel(session).catch(() => {});
          const adapter = this._ensureAdapter(session);
          if (!adapter) throw new Error('no music backend');
          if (!session.connected || adapter.channelId !== session.voiceChannelId) {
            await this.connectSession(session);
          }
          await adapter.play(next);
          this.persist(session);
          await this.updateSessionPanel(session);
          return true;
        } catch (err) {
          warn('music', `could not play "${next.title}"`, err);
          session._endedUid = next.uid;
          // One automatic retry for transient native extraction failures
          // (YouTube 403s come and go; a second attempt often succeeds).
          if (session.adapter?.isNative && !next._nativeRetried) {
            next._nativeRetried = true;
            session._endedUid = null;
            prev = next;
            activeReason = 'start';
            continue;
          }
          session.loading = false;
          this._clearLoadTimer(session);
          this._resolveStartWaiters(session, next.uid, false);
          this._markFailed(session, next);
          prev = next;
          activeReason = 'skip'; // a failed track never loops/replays past one retry
        }
      }
    } finally {
      session._advancing = false;
    }
  }

  _clearLoadTimer(session) {
    if (session._loadTimer) {
      clearTimeout(session._loadTimer);
      session._loadTimer = null;
    }
  }

  // Bounds every load: if TrackStartEvent never arrives, the track failed
  // to load on Lavalink's side — notify the room and advance the queue.
  _armLoadTimer(session, uid) {
    this._clearLoadTimer(session);
    if (!uid) return;
    const timer = setTimeout(() => {
      session._loadTimer = null;
      if (!session.loading || !session.current || session.current.uid !== uid) return;
      warn('music', `load timeout after ${LOAD_TIMEOUT_MS / 1000}s for "${session.current.title}"`);
      session._endedUid = uid;
      session.loading = false;
      this._resolveStartWaiters(session, uid, false);
      this._markFailed(session, session.current);
      const adapter = session.adapter;
      Promise.resolve()
        .then(() => adapter && adapter.stopTrack())
        .catch(() => {})
        .finally(() => {
          this.playNext(session, { reason: 'skip' }).catch(() => {});
          const retry = setTimeout(() => {
            if (session.current && session.current.uid === uid) {
              this.playNext(session, { reason: 'skip' }).catch(() => {});
            }
          }, 500);
          if (typeof retry.unref === 'function') retry.unref();
        });
    }, LOAD_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    session._loadTimer = timer;
  }

  // Resolves waitForStart() promises for one track uid.
  _resolveStartWaiters(session, uid, ok) {
    if (!session._startWaiters || !session._startWaiters.length || !uid) return;
    session._startWaiters = session._startWaiters.filter((w) => {
      if (w.uid !== uid) return true;
      clearTimeout(w.timer);
      w.resolve(ok);
      return false;
    });
  }

  // Waits until a track actually starts (or fails/times out). Used for the
  // ephemeral "Loading… → Now playing" confirmation so we never claim a
  // track is playing when Lavalink only accepted it.
  waitForStart(session, uid, timeoutMs = LOAD_TIMEOUT_MS) {
    if (!session || !uid) return Promise.resolve(false);
    if (session.current && session.current.uid === uid && !session.loading) return Promise.resolve(true);
    session._startWaiters = session._startWaiters || [];
    return new Promise((resolve) => {
      const waiter = { uid, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        session._startWaiters = (session._startWaiters || []).filter((w) => w !== waiter);
        resolve(false);
      }, timeoutMs);
      if (typeof waiter.timer.unref === 'function') waiter.timer.unref();
      session._startWaiters.push(waiter);
    });
  }

  // Records the failed track so the panel itself shows the failure in its
  // status line — the panel is edited in place, no extra chat messages
  // are ever posted for playback events.
  _markFailed(session, track) {
    if (!track) return;
    session.lastFailed = { title: track.title, at: Date.now() };
    // Keep the panel ticking so the failure line clears itself after 90s.
    this._startProgressTimer(session);
  }

  _onTrackStart(session, record, lavalinkTrack) {
    if (lavalinkTrack && session.current) {
      const merged = normalizeTrack(lavalinkTrack, {
        id: session.current.requestedBy,
        name: session.current.requestedByName,
      });
      if (merged) {
        const keep = {
          requestedBy: session.current.requestedBy,
          requestedByName: session.current.requestedByName,
          requestedAt: session.current.requestedAt,
          uid: session.current.uid,
        };
        Object.assign(session.current, merged, keep);
      }
    }
    session.positionMs = 0;
    session.paused = false;
    session.loading = false;
    this._clearLoadTimer(session);
    this._resolveStartWaiters(session, (record && record.uid) || (session.current && session.current.uid), true);
    this._startProgressTimer(session);
    this.persist(session);
    this.updateSessionPanel(session).catch((err) => warn('music', 'panel update on start failed', err));
    this._schedulePrefetch(session);
  }

  // ----- speed: background downloads (native engine) -----

  // A few seconds after a track starts, pull the next queued track into
  // the cache in the background so the transition is instant. Delayed
  // briefly so it never competes with the current track's first buffer.
  _schedulePrefetch(session) {
    if (!session.adapter?.isNative) return;
    if (session._prefetchTimer || session._prefetching) return;
    if (!session.queue[0]) return;
    const timer = setTimeout(() => {
      session._prefetchTimer = null;
      this._prefetchNext(session).catch(() => {});
    }, 5000);
    if (typeof timer.unref === 'function') timer.unref();
    session._prefetchTimer = timer;
  }

  async _prefetchNext(session) {
    const adapter = session.adapter;
    if (!adapter?.isNative || typeof adapter.prefetchToCache !== 'function') return;
    if (session._prefetching) return;
    const next = session.queue[0];
    if (!next?.uri) return;
    session._prefetching = true;
    try {
      await adapter.prefetchToCache(next);
    } catch (_) { /* best-effort: play() falls back to a live open */ }
    session._prefetching = false;
  }

  // The search results are on screen: start pulling the first (most
  // likely) result now so picking it starts almost immediately — the
  // extraction time hides behind the user's browsing time.
  preflight(session, record) {
    try {
      if (!record?.uri) return;
      const adapter = this._ensureAdapter(session);
      if (adapter && adapter.isNative && typeof adapter.preflight === 'function') {
        adapter.preflight(record);
      }
    } catch (_) { /* preflight is best-effort */ }
  }

  // A different result was picked — drop the speculative download.
  cancelPreflight(session) {
    try {
      const adapter = session && session.adapter;
      if (adapter && typeof adapter.cancelPreflight === 'function') adapter.cancelPreflight();
    } catch (_) { /* best-effort */ }
  }

  _onTrackEnd(session, reason, record) {
    if (reason === 'replaced') return;
    const uid = (record && record.uid) || (session.current && session.current.uid);
    if (uid && session._endedUid === uid) return;
    if (uid) session._endedUid = uid;
    if (session._stopping) return;
    session.loading = false;
    this._clearLoadTimer(session);
    this._resolveStartWaiters(session, uid, false);
    const advanceAs = reason === 'finished' ? 'finished' : 'skip';
    this.playNext(session, { reason: advanceAs }).catch((err) => warn('music', 'track advance failed', err));
  }

  _onTrackException(session, err, record) {
    warn('music', `track exception: ${err && (err.message || err)}`);
    const uid = (record && record.uid) || (session.current && session.current.uid);
    if (uid) session._endedUid = uid;
    if (session._stopping) return;
    session.loading = false;
    this._clearLoadTimer(session);
    // One automatic retry for transient native extraction failures (403s).
    if (session.adapter?.isNative && record && !record._nativeRetried) {
      record._nativeRetried = true;
      const retryTimer = setTimeout(() => {
        if (session.current && session.current.uid === uid) {
          session._endedUid = null;
          this.playNext(session, { reason: 'start' }).catch(() => {});
        }
      }, 800);
      if (typeof retryTimer.unref === 'function') retryTimer.unref();
      return;
    }
    this._resolveStartWaiters(session, uid, false);
    if (session.current) this._markFailed(session, session.current);
    this.playNext(session, { reason: 'skip' }).catch((e) => warn('music', 'advance after exception failed', e));
  }

  _onAdapterDisconnect(session) {
    if (session._stopping) return;
    session.connected = false;
    session.loading = false;
    this._clearLoadTimer(session);
    if (session.current) this._resolveStartWaiters(session, session.current.uid, false);
    this._stopProgressTimer(session);
    if (session.current) {
      const uid = session.current.uid;
      session.queue.unshift(session.current);
      session.current = null;
      session.votes = [];
      session.paused = false;
      session._endedUid = uid;
    }
    this.persist(session);
    this.updateSessionPanel(session).catch(() => {});
    if (this.app.voice && typeof this.app.voice.setMusicHold === 'function') this.app.voice.setMusicHold(false);
  }

  // ----- queue operations -----

  _withRequester(records, requester) {
    return records
      .map((raw) => {
        const rec = normalizeTrack(raw, requester) || { ...raw };
        rec.requestedBy = requester && requester.id ? requester.id : rec.requestedBy || null;
        rec.requestedByName = (requester && requester.name) || rec.requestedByName || null;
        rec.requestedAt = rec.requestedAt || Date.now();
        rec.uid = this.makeUid();
        return rec;
      })
      .filter((r) => r && r.title);
  }

  async enqueue(session, records, requester) {
    const fresh = this._withRequester(records || [], requester);
    if (!fresh.length) return { added: 0, started: false };
    const wasIdle = !session.current;
    session.queue.push(...fresh);
    this.persist(session);
    if (wasIdle) {
      await this.playNext(session, { reason: 'start' });
      return { added: fresh.length, started: Boolean(session.current), first: fresh[0] };
    }
    await this.updateSessionPanel(session);
    this._schedulePrefetch(session);
    return { added: fresh.length, started: false, first: fresh[0] };
  }

  async skipCurrent(session) {
    if (!session.current) return false;
    session._endedUid = session.current.uid;
    try {
      if (session.adapter) await session.adapter.stopTrack();
    } catch (_) { /* advancing manually below */ }
    await this.playNext(session, { reason: 'skip' });
    return true;
  }

  async stopSession(session) {
    session._stopping = true;
    if (session.current) session._endedUid = session.current.uid;
    session.queue = [];
    session.current = null;
    session.votes = [];
    session.paused = false;
    session.loading = false;
    this._clearLoadTimer(session);
    if (session.current) this._resolveStartWaiters(session, session.current.uid, false);
    session.positionMs = 0;
    this._stopProgressTimer(session);
    try {
      if (session.adapter) await session.adapter.stopTrack().catch(() => {});
    } finally {
      session._stopping = false;
    }
    this.persist(session);
    await this.updateSessionPanel(session);
    const settings = this.getSettings(session.guildId);
    if (!settings.mode247 && session.connected) await this.disconnectSession(session);
  }

  async togglePause(session) {
    if (!session.current || !session.adapter) return null;
    const next = !session.paused;
    await session.adapter.setPaused(next);
    session.paused = next;
    this.persist(session);
    await this.updateSessionPanel(session);
    return next;
  }

  async setVolume(session, percent) {
    const pct = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
    session.volume = pct;
    if (session.adapter) {
      await session.adapter.setVolume(pct).catch(() => {});
      if (session.filter !== 'off') {
        await session.adapter.setFilters(filterOptionsFor(session.filter, pct)).catch(() => {});
      }
    }
    this.persist(session);
    await this.updateSessionPanel(session);
    return pct;
  }

  async setFilter(session, key) {
    const preset = presetFor(key);
    session.filter = preset.key;
    if (session.adapter) {
      await session.adapter.setFilters(filterOptionsFor(preset.key, session.volume)).catch(() => {});
    }
    this.persist(session);
    await this.updateSessionPanel(session);
    return preset;
  }

  async cycleLoop(session) {
    session.loop = session.loop === 'off' ? 'track' : session.loop === 'track' ? 'queue' : 'off';
    this.persist(session);
    await this.updateSessionPanel(session);
    return session.loop;
  }

  shuffle(session) {
    const q = session.queue;
    for (let i = q.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [q[i], q[j]] = [q[j], q[i]];
    }
    this.persist(session);
    return q.length;
  }

  // ----- permissions -----

  isController(member, session, panelRecord) {
    if (!member) return false;
    const guild = member.guild || this.app.client.guilds.cache.get(session.guildId);
    if (guild && member.id === guild.ownerId) return true;
    try {
      if (isAdmin(member, this.app)) return true;
    } catch (_) { /* settings may be partial in tests */ }
    const settings = this.getSettings(session.guildId);
    if (settings.djRoleId && member.roles?.cache?.has(settings.djRoleId)) return true;
    if (panelRecord && this.app.tempVoice && typeof this.app.tempVoice.getRecord === 'function') {
      const tv = this.app.tempVoice.getRecord(panelRecord.voiceChannelId);
      if (tv && (tv.ownerId === member.id || (tv.trusted || []).includes(member.id))) return true;
    }
    return false;
  }

  // Skip with optional voting. Returns a small result the interaction layer
  // turns into an ephemeral message.
  async requestSkip(session, member) {
    if (!session.current) return { error: 'nothing' };
    if (this.isController(member, session, this.getPanelRecord(session.voiceChannelId))) {
      await this.skipCurrent(session);
      return { action: 'skipped' };
    }
    const settings = this.getSettings(session.guildId);
    if (!settings.voteSkip) {
      await this.skipCurrent(session);
      return { action: 'skipped' };
    }
    const guild = this.app.client.guilds.cache.get(session.guildId);
    const listeners = this.countHumans(guild, session.voiceChannelId);
    const needed = Math.max(1, Math.ceil(listeners / 2));
    if (session.votes.includes(member.id)) {
      return { error: 'alreadyVoted', votes: session.votes.length, needed };
    }
    session.votes.push(member.id);
    this.persist(session);
    if (session.votes.length >= needed) {
      await this.skipCurrent(session);
      return { action: 'skipped' };
    }
    return { action: 'voted', votes: session.votes.length, needed };
  }

  // ----- search (real + fake) -----

  _fakeTrack(seed, index, requester) {
    return this._withRequester(
      [
        {
          title: index === 0 ? String(seed) : `${seed} (version ${index + 1})`,
          author: 'Fake Artist',
          uri: `https://www.youtube.com/watch?v=fake-${index}`,
          artworkUrl: null,
          durationMs: 180000 + index * 15000,
          sourceName: 'youtube',
          identifier: `fake-${index}`,
          encoded: `fake-track-${index}`,
        },
      ],
      requester,
    )[0];
  }

  async searchTracksNative(query) {
    return searchNative(this.app, query);
  }

  async resolveIdentifierNative(identifier) {
    return resolveNative(this.app, identifier);
  }

  async resolveIdentifier(identifier) {
    if (this.fake) return [this._fakeTrack(identifier, 0, null)];
    const node = this.idealNode();
    if (!node) {
      if (this.nativeEnabled()) return this.resolveIdentifierNative(identifier);
      throw new Error('noNode');
    }
    const res = await node.rest.resolve(identifier);
    if (!res) return [];
    if (res.loadType === 'track') return [res.data];
    if (res.loadType === 'playlist') return (res.data && res.data.tracks) || [];
    if (res.loadType === 'search') return res.data || [];
    return [];
  }

  // Merged YouTube / YouTube Music / SoundCloud text search (max 10).
  async searchTracks(query) {
    if (this.fake) {
      return [0, 1, 2, 3, 4].map((i) => this._fakeTrack(query, i, null));
    }
    if (!this.idealNode() && this.nativeEnabled()) return this.searchTracksNative(query);
    const identifiers = [`ytsearch:${query}`, `ytmsearch:${query}`, `scsearch:${query}`];
    const settled = await Promise.allSettled(identifiers.map((id) => this.resolveIdentifier(id)));
    const seen = new Set();
    const merged = [];
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled') continue;
      for (const raw of outcome.value) {
        const rec = normalizeTrack(raw, null);
        if (!rec) continue;
        const key = rec.uri || rec.identifier || rec.title;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(rec);
        if (merged.length >= 10) break;
      }
      if (merged.length >= 10) break;
    }
    return merged;
  }

  // Turns modal input into either direct tracks or search results.
  // Returns { kind:'direct'|'search'|'none', tracks:[rawTrack] }
  async resolveInput(input) {
    const plan = await planQuery(this.app, input);
    if (!plan) return { kind: 'none', tracks: [] };
    if (this.fake) {
      if (plan.kind === 'search') return { kind: 'search', tracks: await this.searchTracks(plan.query) };
      return { kind: 'direct', tracks: [this._fakeTrack(plan.identifier, 0, null)] };
    }
    if (plan.kind === 'search') return { kind: 'search', tracks: await this.searchTracks(plan.query) };
    const tracks = await this.resolveIdentifier(plan.identifier);
    return { kind: 'direct', tracks };
  }

  // ----- favorites & playlists (per user, in the DB) -----

  favoritesTable() {
    return this.app.store.collection(FAVORITES);
  }

  playlistsTable() {
    return this.app.store.collection(PLAYLISTS);
  }

  getFavorites(userId) {
    const list = this.favoritesTable().get(String(userId));
    return Array.isArray(list) ? list : [];
  }

  _trackKey(track) {
    if (!track) return '';
    return track.uri || track.identifier || track.title || '';
  }

  _trackFavoritedSomewhere(track) {
    const key = this._trackKey(track);
    if (!key) return false;
    for (const list of Object.values(this.favoritesTable().all())) {
      if (Array.isArray(list) && list.some((t) => this._trackKey(t) === key)) return true;
    }
    return false;
  }

  isFavorite(userId, track) {
    const key = this._trackKey(track);
    return this.getFavorites(userId).some((t) => this._trackKey(t) === key);
  }

  toggleFavorite(userId, track) {
    const key = this._trackKey(track);
    const current = track && track.uri ? { ...track } : track;
    let list = this.getFavorites(userId);
    if (list.some((t) => this._trackKey(t) === key)) {
      list = list.filter((t) => this._trackKey(t) !== key);
      this.favoritesTable().set(String(userId), list);
      return { added: false, list };
    }
    list = [...list, current].slice(-200);
    this.favoritesTable().set(String(userId), list);
    return { added: true, list };
  }

  getPlaylists(userId) {
    const all = this.playlistsTable().get(String(userId)) || {};
    return Object.values(all)
      .filter((p) => p && p.id)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  getPlaylist(userId, playlistId) {
    const all = this.playlistsTable().get(String(userId)) || {};
    return all[String(playlistId)] || null;
  }

  createPlaylist(userId, name, track) {
    const id = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const playlist = {
      id,
      name: String(name || 'Playlist').slice(0, 80),
      tracks: track ? [{ ...track }] : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const all = this.playlistsTable().get(String(userId)) || {};
    all[id] = playlist;
    this.playlistsTable().set(String(userId), all);
    return playlist;
  }

  addToPlaylist(userId, playlistId, track) {
    const all = this.playlistsTable().get(String(userId)) || {};
    const playlist = all[String(playlistId)];
    if (!playlist) return null;
    playlist.tracks = [...(playlist.tracks || [])];
    const key = this._trackKey(track);
    if (!playlist.tracks.some((t) => this._trackKey(t) === key)) playlist.tracks.push({ ...track });
    playlist.updatedAt = Date.now();
    this.playlistsTable().set(String(userId), all);
    return playlist;
  }

  renamePlaylist(userId, playlistId, name) {
    const all = this.playlistsTable().get(String(userId)) || {};
    const playlist = all[String(playlistId)];
    if (!playlist) return null;
    playlist.name = String(name || playlist.name).slice(0, 80);
    playlist.updatedAt = Date.now();
    this.playlistsTable().set(String(userId), all);
    return playlist;
  }

  deletePlaylist(userId, playlistId) {
    const all = this.playlistsTable().get(String(userId)) || {};
    if (!all[String(playlistId)]) return false;
    delete all[String(playlistId)];
    this.playlistsTable().set(String(userId), all);
    return true;
  }

  // ----- lyrics -----

  async getLyrics(session) {
    if (!session.current) return null;
    if (this.fake) return `♪ ${session.current.title}\n(fake lyrics — test mode)`;
    const node = this.idealNode();
    if (!node || !node.sessionId) return null; // native/remote: no lyrics source
    const res = await node.rest.fetch({
      endpoint: `/v4/sessions/${node.sessionId}/players/${session.guildId}/track/lyrics`,
      options: { method: 'GET' },
    });
    if (!res) return '';
    if (typeof res.text === 'string' && res.text) return res.text;
    if (Array.isArray(res.lines)) {
      return res.lines.map((l) => (typeof l === 'string' ? l : l.text || '')).filter(Boolean).join('\n');
    }
    return '';
  }

  // ----- restore after a restart -----

  async _restoreOnce() {
    if (this._restored || this.fake) return;
    this._restored = true;
    let restored = 0;
    for (const data of Object.values(this.app.store.collection(SESSIONS).all())) {
      try {
        if (!data || !data.guildId) continue;
        const guild = this.app.client.guilds.cache.get(data.guildId);
        if (!guild) continue;
        const session = this.getOrCreateSession(data.guildId, data.voiceChannelId, data.textChannelId);
        session.queue = Array.isArray(data.queue) ? data.queue : [];
        session.current = data.current || null;
        session.volume = Number(data.volume) || session.volume;
        session.loop = ['off', 'track', 'queue'].includes(data.loop) ? data.loop : 'off';
        session.filter = presetFor(data.filter).key;
        session.votes = [];
        if (session.current) {
          session.queue.unshift(session.current);
          session.current = null;
        }
        restored += 1;
      } catch (err) {
        warn('music', 'session restore entry failed', err);
      }
    }
    if (restored) console.log(`[music] restored ${restored} session(s) from the database`);
  }

  async _resumeQueued() {
    if (this.fake) return;
    for (const session of this.sessions.values()) {
      if (session.connected || session._advancing) continue;
      if (!session.current && !session.queue.length) continue;
      if (!session.voiceChannelId) continue;
      await this.playNext(session, { reason: 'start' }).catch((err) => warn('music', 'queued session resume failed', err));
    }
  }

  // ----- remote worker link (control channel) -----

  controlChannelId() {
    return process.env.GLORY_MUSIC_CONTROL_CHANNEL_ID || ((this.app.config || {}).music || {}).controlChannelId || null;
  }

  async _controlChannel() {
    const id = this.controlChannelId();
    if (!id) return null;
    if (this._controlChannelCache && this._controlChannelCache.id === id) return this._controlChannelCache;
    const ch = this.app.client.channels.cache.get(id) || (await this.app.client.channels.fetch(id).catch(() => null));
    this._controlChannelCache = ch || null;
    return this._controlChannelCache;
  }

  async _sendControl(obj) {
    const ch = await this._controlChannel();
    if (!ch || typeof ch.send !== 'function') throw new Error('music control channel is not configured');
    return ch.send({ content: encodeControl(obj), allowedMentions: { parse: [] } });
  }

  workerNode() {
    if (!this._workerNode) {
      this._workerNode = new WorkerNode(this.app, { sendStatus: (obj) => this._sendControl(obj), fake: this.fake });
    }
    return this._workerNode;
  }

  // Worker side: a control line from the main bot. Idempotent per message:
  // the gateway event and the REST fallback below may both see one line.
  async handleRemoteCommand(message) {
    const obj = decodeControl(message && message.content);
    if (!obj) return false;
    const id = message && message.id ? String(message.id) : null;
    if (id) {
      if (this._controlSeen.has(id)) return false;
      this._controlSeen.add(id);
      if (this._controlSeen.size > 400) {
        // Set iteration is insertion order — drop the oldest line first.
        this._controlSeen.delete(this._controlSeen.values().next().value);
      }
    }
    return this.workerNode().handleCommand(obj);
  }

  // One pass over the control channel's recent lines. MESSAGE_CREATE only
  // carries message text when the Message Content Intent is enabled on the
  // receiving bot's application — without it a worker would sit deaf and the
  // music would queue forever. Reading the lines over REST returns full
  // content regardless of intents, so a worker always hears the main bot (and
  // also picks up anything sent while it was restarting).
  async _controlPollTick() {
    if (this.mode !== 'worker') return false;
    try {
      const ch = await this._controlChannel();
      if (!ch || typeof ch.messages?.fetch !== 'function') return false;
      const fetched = await ch.messages.fetch({ limit: 10 });
      const lines = [...fetched.values()]
        .filter((m) => m && m.content)
        .sort((a, b) => (Number(a.createdTimestamp) || 0) - (Number(b.createdTimestamp) || 0));
      const mainId = String(
        process.env.GLORY_MAIN_BOT_ID || (this.app.config && this.app.config.music && this.app.config.music.mainBotId) || '1570678137702977567',
      );
      let handled = false;
      for (const m of lines) {
        if (String((m.author && m.author.id) || '') !== mainId) continue;
        if (this._controlEpoch && Number(m.createdTimestamp) && Number(m.createdTimestamp) < this._controlEpoch - 5000) continue;
        if (await this.handleRemoteCommand(m)) handled = true;
      }
      return handled;
    } catch (_) {
      return false; // channel missing or rate limited — the next tick retries
    }
  }

  _startControlPoll() {
    if (this.fake || this._controlPoll) return; // test worlds drive commands directly
    this._controlEpoch = Date.now();
    const jitter = 1500 + Math.floor(Math.random() * 2500);
    const first = setTimeout(() => { this._controlPollTick().catch(() => {}); }, jitter);
    if (typeof first.unref === 'function') first.unref();
    this._controlPoll = setInterval(() => { this._controlPollTick().catch(() => {}); }, 5000);
    if (typeof this._controlPoll.unref === 'function') this._controlPoll.unref();
  }

  // Main side: delivers a control command to the node that owns the room and
  // waits for its receipt. A fire-and-forget line in a busy channel is how
  // jobs used to vanish — the room then sat silent and the panel reported a
  // bogus "skip". Every line carries a delivery id (`did`): the node echoes
  // it back the moment the message lands, and until it does the line is
  // re-sent every 2.5s (re-addressed each try, in case the room moved to
  // another node; the previous copy is deleted first so the channel never
  // shows repeats). After ~22s of silence the queue is told the truth and
  // moves on instead of waiting for the 60s load timeout.
  async _deliver(obj) {
    const room = typeof obj.room === 'string' ? obj.room : null;
    this._didSeq = (this._didSeq || 0) + 1;
    const line = { ...obj, did: `${Date.now().toString(36)}-${this._didSeq}` };
    let sent;
    try {
      const addressed = this._addressCommand(line);
      sent = await this._sendControl(addressed);
    } catch (err) {
      console.error('[music] control delivery failed:', err.message);
      return;
    }
    this._awaitAck(line, room, sent);
  }

  // Re-sends `line` until the node echoes its `did` back (or the attempts
  // run out). One waiter per delivery id — a duplicate send of the same id
  // is absorbed by the node, so retries are idempotent. The previous copy
  // is deleted before each re-send (and the delivered copy once acked), so
  // the control channel never fills with repeats of the same line.
  _awaitAck(line, room, initialSent = null) {
    const did = String(line.did || '');
    if (!did || !room) return;
    if (this._acks.has(did)) {
      this._acks.delete(did); // receipt beat registration — already delivered
      Promise.resolve(initialSent?.delete?.()).catch(() => {});
      return;
    }
    if (this._awaiting.has(did)) return;
    let tries = 0;
    let inFlight = false;
    let lastSent = initialSent || null;
    const tidy = () => {
      const m = lastSent;
      lastSent = null;
      if (m) Promise.resolve(m.delete?.()).catch(() => {});
    };
    const stop = () => {
      const w = this._awaiting.get(did);
      if (w && w.iv) clearInterval(w.iv);
      this._awaiting.delete(did);
      tidy();
    };
    const tick = async () => {
      if (inFlight) return; // a slow send must not stack overlapping retries
      inFlight = true;
      try {
        tries += 1;
        if (this._acks.has(did)) {
          this._acks.delete(did);
          stop();
          return;
        }
        if (tries >= 9) { // ~22s without a receipt: give up loudly
          stop();
          this._reportUndeliverable(line, room);
          return;
        }
        tidy(); // remove the previous copy before sending the next one
        try {
          lastSent = (await this._sendControl(this._addressCommand(line))) || null;
        } catch (_) { /* channel hiccup — the next tick retries */ }
      } finally {
        inFlight = false;
      }
    };
    const iv = setInterval(tick, 2500);
    if (typeof iv.unref === 'function') iv.unref();
    this._awaiting.set(did, { iv, cancel: stop });
  }

  // The node stood down and the job was re-handed elsewhere: stop resending
  // this delivery id (the fresh waiter for the new owner takes over).
  _cancelAck(did) {
    const w = this._awaiting.get(did);
    if (!w) return;
    if (typeof w === 'object' && w.cancel) w.cancel();
    else { clearInterval(w); this._awaiting.delete(did); }
  }

  // Nothing in the room ever heard the command: say so and, for a play that
  // never left, advance the queue exactly like the load timeout would —
  // panel failure line, start waiters resolved false, next track up.
  _reportUndeliverable(line, room) {
    warn('music', `no node acknowledged ${line.type} for room ${room} — moving on`);
    if (line.type !== 'play') return;
    const key = String(room);
    const session = [...this.sessions.values()].find(
      (s) => String(s.guildId) === key || String(s.voiceChannelId) === key,
    );
    if (!session || !session.current) return;
    const uid = session.current.uid;
    if (session._endedUid === uid) return;
    session._endedUid = uid;
    session.loading = false;
    this._clearLoadTimer(session);
    this._resolveStartWaiters(session, uid, false);
    this._markFailed(session, session.current);
    const adapter = session.adapter;
    Promise.resolve()
      .then(() => adapter && adapter.stopTrack())
      .catch(() => {})
      .finally(() => {
        this.playNext(session, { reason: 'skip' }).catch(() => {});
      });
  }

  // Main side: a status line from a worker for the remote session. Also the
  // scheduler's view of the world: who is alive, which node owns which room,
  // and who just stood down (that job goes to the next free node).
  async handleRemoteStatus(message) {
    const obj = decodeControl(message.content);
    if (!obj || obj.type !== 'status') return false;
    const by = String(obj.by || message.author?.id || '');
    if (by) {
      this._aliveWorkers.set(by, Date.now());
      // Nodes attach their current room to every status line: a node already
      // sitting in the target room (job or home seat) is the one to command.
      if (Object.prototype.hasOwnProperty.call(obj, 'at')) {
        this._workerRoom.set(by, obj.at ? String(obj.at) : null);
      }
    }
    // Discovery lines are plumbing, not chat: process the hello, then tidy
    // it out of the control channel so the room stays readable (best-effort
    // — needs Manage Messages; a failed delete just leaves the line).
    if (obj.event === 'hello') {
      const t = setTimeout(() => {
        Promise.resolve(message.delete?.()).catch(() => {
          if (!this._helloDeleteWarned) {
            this._helloDeleteWarned = true;
            warn('music', 'cannot tidy worker hello lines in the control channel (grant me Manage Messages there) — workers also clean their own previous hello');
          }
        });
      }, 300);
      if (typeof t.unref === 'function') t.unref();
    }
    const room = obj.room ? String(obj.room) : null;
    // Receipt for a line we are re-sending until confirmed.
    if (obj.event === 'ack' && obj.did) {
      this._acks.add(String(obj.did));
      if (this._acks.size > 300) this._acks.delete(this._acks.values().next().value);
      return true;
    }
    if (room && by) {
      if (obj.event === 'claimed') {
        this._roomClaims.set(room, by);
        this._workerRoom.set(by, room);
      } else if (obj.event === 'left') {
        if (this._roomClaims.get(room) === by) this._roomClaims.delete(room);
        if (this._workerRoom.get(by) === room) this._workerRoom.set(by, null);
      } else if (obj.event === 'busy') {
        if (this._roomClaims.get(room) === by) this._roomClaims.delete(room);
        // Stop hammering the node that just stood down: cancel its delivery
        // waiter, then hand the job to the next free node (fresh waiter).
        const pend0 = this._pendingRoom.get(room);
        if (pend0 && pend0.obj && pend0.obj.did) this._cancelAck(String(pend0.obj.did));
        await this._retryPending(room, by);
      }
    }
    const guildId = obj.guildId || message.guild?.id;
    const session = guildId ? this.getSession(guildId) : null;
    if (session && session.adapter && typeof session.adapter.handleStatus === 'function') {
      return session.adapter.handleStatus(obj);
    }
    return false;
  }

  // ----- scheduler: exactly one audio node per room -----

  // Keeps the roster of online nodes fresh: the first ping answers "who is
  // here" right after startup, the interval covers nodes that restart later.
  _startWorkerDiscovery() {
    if (this._pingTimer) return;
    const ping = () => this._pingWorkers().catch(() => {});
    const first = setTimeout(ping, 2000);
    if (typeof first.unref === 'function') first.unref();
    this._pingTimer = setInterval(ping, 60000);
    if (typeof this._pingTimer.unref === 'function') this._pingTimer.unref();
  }

  async _pingWorkers() {
    try {
      const sent = await this._sendControl({ type: 'ping' });
      // Tidy the ping away once the nodes had their chance to answer
      // (best-effort — needs Manage Messages in the control channel).
      const t = setTimeout(() => {
        Promise.resolve(sent?.delete?.()).catch(() => {});
      }, 2500);
      if (typeof t.unref === 'function') t.unref();
    } catch (_) { /* control channel unreachable — the next ping retries */ }
  }

  _pruneWorkers() {
    const now = Date.now();
    // Nodes answer the 60s ping (plus job status lines), so a node is only
    // pronounced gone after missing well over two cycles.
    for (const [id, at] of this._aliveWorkers) if (now - at > 150000) this._aliveWorkers.delete(id);
    for (const [room, id] of this._roomClaims) if (!this._aliveWorkers.has(id)) this._roomClaims.delete(room);
    for (const [room, pick] of this._roomPick) if (now - pick.at > 60000) this._roomPick.delete(room);
    for (const [id] of this._workerRoom) if (!this._aliveWorkers.has(id)) this._workerRoom.delete(id);
  }

  // The node that owns this room, else an idle node round-robin. Null when
  // nothing is known yet — the caller then broadcasts (the old behaviour).
  _pickWorker(room, exclude) {
    const skip = exclude instanceof Set ? exclude : new Set(exclude || []);
    const key = String(room);
    // Somebody already sitting in this room — job or idle home seat — is the
    // obvious choice: it does not have to move at all, so the room keeps
    // exactly one bot in it.
    for (const [id, at] of this._workerRoom) {
      if (at === key && this._aliveWorkers.has(id) && !skip.has(id)) return id;
    }
    const owner = this._roomClaims.get(key);
    if (owner && this._aliveWorkers.has(owner) && !skip.has(owner)) return owner;
    const busy = new Set(this._roomClaims.values());
    const free = [...this._aliveWorkers.keys()].filter((id) => !busy.has(id) && !skip.has(id));
    if (!free.length) return null;
    return free[this._workerRR++ % free.length];
  }

  // Tags every outgoing command with the single node allowed to execute it.
  // join and play for one room reuse the same pick, so the two back-to-back
  // lines never land on different bots.
  _addressCommand(obj) {
    if (!obj || typeof obj !== 'object' || !obj.room) return obj;
    this._pruneWorkers();
    const room = String(obj.room);
    const job = obj.type === 'join' || obj.type === 'play';
    if (job) {
      const recent = this._roomPick.get(room);
      let to = recent && Date.now() - recent.at < 10000 && this._aliveWorkers.has(recent.to)
        ? recent.to
        : this._pickWorker(room);
      if (to) this._roomPick.set(room, { to, at: Date.now() });
      // Keep the tried-set across re-sends of the same delivery: resetting
      // it every retry made the scheduler re-pick a node that already
      // stood down and resend to it forever.
      const prevPend = this._pendingRoom.get(room);
      const sameLine = prevPend && prevPend.obj && obj.did && prevPend.obj.did === obj.did;
      const tried = sameLine ? prevPend.tried : new Set();
      if (to) tried.add(to);
      this._pendingRoom.set(room, { obj, tried });
      return to ? { ...obj, to } : obj;
    }
    const owner = this._roomClaims.get(room);
    let to = owner && this._aliveWorkers.has(owner) ? owner : null;
    if (!to) {
      // No claim yet (e.g. volume right after join): address the node just
      // picked for this room instead of broadcasting to every worker.
      const recent = this._roomPick.get(room);
      if (recent && Date.now() - recent.at < 10000 && this._aliveWorkers.has(recent.to)) to = recent.to;
    }
    if (obj.type === 'leave' || obj.type === 'stop') {
      this._pendingRoom.delete(room);
      if (obj.type === 'leave') this._roomPick.delete(room);
    }
    return to ? { ...obj, to } : obj;
  }

  // A node stood down (busy elsewhere, or another bot already in the room):
  // hand the very same job to the next free node instead of doing nothing.
  async _retryPending(room, busyId) {
    const key = String(room);
    const pend = this._pendingRoom.get(key);
    if (!pend) return;
    pend.tried.add(String(busyId));
    if (pend.tried.size > 6) {
      this._pendingRoom.delete(key);
      return;
    }
    const next = this._pickWorker(key, pend.tried);
    if (!next) return;
    pend.tried.add(next);
    // Remember the new choice so the follow-up line (play right after join)
    // goes straight to the node that actually took the job.
    this._roomPick.set(key, { to: next, at: Date.now() });
    try {
      const sent = await this._sendControl({ ...pend.obj, to: next });
      // The standing node's waiter was cancelled on its `busy` line; arm a
      // fresh one for this re-send so it cannot vanish either.
      this._awaitAck(pend.obj, key, sent);
    } catch (_) { /* control channel unreachable — nothing more to do */ }
  }

  // ----- interactions (delegated to keep this file focused) -----

  async handleInteraction(interaction) {
    if (this.envDisabled) {
      try {
        await interaction.reply({
          content: '🎵 Music now runs on the dedicated music bots — use the panel they post in the voice room.',
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      } catch (_) { /* already acknowledged */ }
      return true;
    }
    // Lazy require: interactions.js imports panel/search, not the manager.
    const { handle } = require('./interactions');
    return handle(this, interaction);
  }
}

module.exports = { MusicManager, presetFor };
