'use strict';

// Remote playback adapter: the MAIN bot keeps the panels, queue and search
// (and its application emojis); a dedicated worker bot process owns the
// actual voice connection + audio. Commands go out as JSON lines in a
// bot-only control channel; the worker answers with status lines the same way.

const CONTROL_PREFIX = 'glory-music-control ';

function encodeControl(obj) {
  return CONTROL_PREFIX + JSON.stringify(obj);
}

function decodeControl(content) {
  const text = String(content || '');
  if (!text.startsWith(CONTROL_PREFIX)) return null;
  try {
    const obj = JSON.parse(text.slice(CONTROL_PREFIX.length).trim());
    return obj && typeof obj === 'object' ? obj : null;
  } catch (_) {
    return null;
  }
}

class RemoteAdapter {
  constructor(app, session, callbacks, sendControl) {
    this.app = app;
    this.session = session;
    this.callbacks = callbacks || {};
    this.sendControl = sendControl;
    this.isRemote = true;
    this.channelId = null;
    this.current = null;
    this.connected = false;
    this.paused = false;
    this.volume = null;
    this.positionMs = 0;
  }

  _room() {
    return this.channelId || this.session.voiceChannelId;
  }

  async _send(obj) {
    if (this.sendControl) await this.sendControl(obj);
  }

  isConnected() {
    return this.connected;
  }

  async connect(channelId) {
    this.channelId = channelId;
    this.connected = true;
    await this._send({ type: 'join', room: channelId, guildId: this.session.guildId });
  }

  async play(record) {
    this.current = record;
    this.paused = false;
    this.positionMs = 0;
    await this._send({
      type: 'play',
      room: this._room(),
      guildId: this.session.guildId,
      track: {
        uri: record.uri,
        title: record.title,
        author: record.author || '',
        durationMs: record.durationMs || 0,
        isStream: Boolean(record.isStream),
        identifier: record.identifier || undefined,
      },
    });
  }

  async stopTrack() {
    const record = this.current;
    this.current = null;
    await this._send({ type: 'stop', room: this._room() });
    if (record && this.callbacks.onEnd) this.callbacks.onEnd('stopped', record);
  }

  async setPaused(paused) {
    this.paused = Boolean(paused);
    await this._send({ type: paused ? 'pause' : 'resume', room: this._room() });
  }

  async setVolume(percent) {
    this.volume = percent;
    await this._send({ type: 'volume', room: this._room(), volume: percent });
  }

  async setFilters() {
    // Workers run the native engine (no equalizer on that path).
  }

  getPosition() {
    return this.positionMs || 0;
  }

  async destroy() {
    const room = this._room();
    this.current = null;
    this.connected = false;
    this.channelId = null;
    await this._send({ type: 'leave', room });
  }

  // Worker status line: {type:'status', room, event:'started'|'ended'|'error'|'position', reason?, positionMs?, paused?, error?}
  handleStatus(msg) {
    if (!msg || msg.type !== 'status') return false;
    if (String(msg.room) !== String(this._room())) return false;
    if (Number.isFinite(Number(msg.positionMs))) this.positionMs = Number(msg.positionMs);
    if (typeof msg.paused === 'boolean') this.paused = msg.paused;
    if (msg.event === 'started' && this.current && this.callbacks.onStart) {
      this.callbacks.onStart(this.current);
    } else if (msg.event === 'ended' && this.current) {
      const record = this.current;
      this.current = null;
      if (this.callbacks.onEnd) this.callbacks.onEnd(msg.reason === 'stopped' ? 'stopped' : 'finished', record);
    } else if (msg.event === 'error' && this.current && this.callbacks.onException) {
      this.callbacks.onException(new Error(msg.error || 'remote playback failed'), this.current);
    }
    return true;
  }
}

module.exports = { RemoteAdapter, encodeControl, decodeControl, CONTROL_PREFIX };
