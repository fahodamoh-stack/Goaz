'use strict';

const { LOOP_MODES } = require('../config');

/**
 * Per-guild queue. Pure data structure with no Discord or audio dependency,
 * so it can be tested directly.
 */
class Queue {
  constructor({ limit = 100, loopMode = 'off' } = {}) {
    this.limit = limit;
    this.loopMode = LOOP_MODES.includes(loopMode) ? loopMode : 'off';
    this.tracks = [];
    this.current = null;
    this.history = [];
  }

  get size() {
    return this.tracks.length;
  }

  get isEmpty() {
    return this.tracks.length === 0 && this.current === null;
  }

  get upcoming() {
    return [...this.tracks];
  }

  get totalDurationMs() {
    return this.tracks.reduce((sum, track) => sum + track.durationMs, 0);
  }

  isFull() {
    return this.tracks.length >= this.limit;
  }

  contains(track) {
    const key = track.key;
    return (this.current && this.current.key === key) || this.tracks.some((item) => item.key === key);
  }

  /**
   * @returns {{ added: boolean, reason?: 'duplicate' | 'full', track?: object }}
   */
  add(track, { allowDuplicate = false } = {}) {
    if (!track) return { added: false, reason: 'invalid' };
    if (!allowDuplicate && this.contains(track)) return { added: false, reason: 'duplicate' };
    if (this.isFull()) return { added: false, reason: 'full' };
    this.tracks.push(track);
    return { added: true, track };
  }

  addMany(tracks, options) {
    const added = [];
    const skipped = [];
    for (const track of tracks) {
      const result = this.add(track, options);
      if (result.added) added.push(track);
      else skipped.push({ track, reason: result.reason });
    }
    return { added, skipped };
  }

  shift() {
    const next = this.tracks.shift() || null;
    if (this.current) {
      this.history.push(this.current);
      if (this.history.length > 50) this.history.shift();
    }
    this.current = next;
    return next;
  }

  /** Put the finished track back at the front for track loop. */
  replayCurrent() {
    return this.current;
  }

  /** Queue loop: finished track goes to the end of the line. */
  requeueCurrent() {
    if (!this.current) return;
    this.tracks.push(this.current);
  }

  setCurrent(track) {
    this.current = track;
    return track;
  }

  previous() {
    const track = this.history.pop() || null;
    if (!track) return null;
    if (this.current) this.tracks.unshift(this.current);
    this.current = track;
    return track;
  }

  hasPrevious() {
    return this.history.length > 0;
  }

  removeAt(index) {
    if (index < 0 || index >= this.tracks.length) return null;
    return this.tracks.splice(index, 1)[0];
  }

  /** Move a queued track to a new position (0-based). */
  move(from, to) {
    if (from < 0 || from >= this.tracks.length) return null;
    const target = Math.min(Math.max(to, 0), this.tracks.length - 1);
    const [track] = this.tracks.splice(from, 1);
    this.tracks.splice(target, 0, track);
    return { track, position: target };
  }

  /** Jump a queued track to the front of the queue. */
  promote(index) {
    if (index < 0 || index >= this.tracks.length) return null;
    const [track] = this.tracks.splice(index, 1);
    this.tracks.unshift(track);
    return track;
  }

  /** Jump to a queued track immediately: it becomes current, rest stays queued. */
  jumpTo(index) {
    if (index < 0 || index >= this.tracks.length) return null;
    const [track] = this.tracks.splice(index, 1);
    if (this.current) {
      this.history.push(this.current);
      if (this.history.length > 50) this.history.shift();
    }
    this.current = track;
    return track;
  }

  shuffle(random = Math.random) {
    for (let i = this.tracks.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [this.tracks[i], this.tracks[j]] = [this.tracks[j], this.tracks[i]];
    }
    return this.tracks;
  }

  clear() {
    const removed = this.tracks.length;
    this.tracks = [];
    return removed;
  }

  setLoop(mode) {
    if (!LOOP_MODES.includes(mode)) return this.loopMode;
    this.loopMode = mode;
    return this.loopMode;
  }

  cycleLoop() {
    const order = ['off', 'track', 'queue'];
    const index = order.indexOf(this.loopMode);
    return this.setLoop(order[(index + 1) % order.length]);
  }

  reset() {
    this.tracks = [];
    this.current = null;
    this.history = [];
  }
}

module.exports = { Queue };
