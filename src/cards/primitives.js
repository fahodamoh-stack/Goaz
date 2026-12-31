'use strict';

// Drawing kit for the level and coin cards.
//
// Everything is expressed in *reading order*: `sx` is the distance from the
// start edge, which is the left edge in English and the right edge in Arabic.
// `Card` converts to physical pixels, so an RTL card is a genuine mirror
// (avatar on the right, bar filling right to left) rather than left-aligned
// Arabic text on an English layout.
//
// Sizes are in layout points and the whole canvas is scaled once, so a 360pt
// card rendered at scale 3 is 1080px of crisp output that still reads at
// phone width.

const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { roundRectPath } = require('../utils/draw');
const { hasArabic } = require('./format');
const { alpha, lighten, darken, noise } = require('./theme');

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

class Card {
  constructor({ width, height, scale = 3, rtl = false, theme, accent }) {
    this.w = width;
    this.h = height;
    this.scale = scale;
    this.rtl = Boolean(rtl);
    this.theme = theme;
    this.accent = accent || '#5865f2';
    this.canvas = createCanvas(Math.round(width * scale), Math.round(height * scale));
    this.ctx = this.canvas.getContext('2d');
    this.ctx.scale(scale, scale);
    this.ctx.textBaseline = 'alphabetic';
    this.report = { texts: [], overflow: [] };
  }

  get t() {
    return this.theme;
  }

  // ---- geometry -----------------------------------------------------------

  // Physical left edge for a box that starts `sx` points from the start edge.
  x(sx, width) {
    return this.rtl ? this.w - sx - width : sx;
  }

  box(sx, y, width, height) {
    return { x: this.x(sx, width), y, w: width, h: height };
  }

  roundRect(box, radius, fill, stroke) {
    const { ctx } = this;
    roundRectPath(ctx, box.x, box.y, box.w, box.h, radius);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.lineWidth = stroke.width || 1;
      ctx.strokeStyle = stroke.color;
      ctx.stroke();
    }
  }

  // Rounded rect on one side only (colour spines, tab shapes).
  roundRectSide(box, radius, sides, fill) {
    const { ctx } = this;
    const r = Math.min(radius, box.w, box.h);
    ctx.beginPath();
    const tl = sides.includes('tl') ? r : 0;
    const tr = sides.includes('tr') ? r : 0;
    const br = sides.includes('br') ? r : 0;
    const bl = sides.includes('bl') ? r : 0;
    ctx.moveTo(box.x + tl, box.y);
    ctx.lineTo(box.x + box.w - tr, box.y);
    if (tr) ctx.arcTo(box.x + box.w, box.y, box.x + box.w, box.y + tr, tr);
    ctx.lineTo(box.x + box.w, box.y + box.h - br);
    if (br) ctx.arcTo(box.x + box.w, box.y + box.h, box.x + box.w - br, box.y + box.h, br);
    ctx.lineTo(box.x + bl, box.y + box.h);
    if (bl) ctx.arcTo(box.x, box.y + box.h, box.x, box.y + box.h - bl, bl);
    ctx.lineTo(box.x, box.y + tl);
    if (tl) ctx.arcTo(box.x, box.y, box.x + tl, box.y, tl);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  clip(box, radius, fn) {
    const { ctx } = this;
    ctx.save();
    roundRectPath(ctx, box.x, box.y, box.w, box.h, radius);
    ctx.clip();
    fn();
    ctx.restore();
  }

  // ---- text ---------------------------------------------------------------

  font(size, weight = 'medium') {
    return `${size}px "${this.t.fonts[weight] || this.t.fonts.medium}"`;
  }

  measure(str, { size, weight = 'medium', tracking = 0, dir = 'auto' } = {}) {
    const { ctx } = this;
    const text = String(str ?? '');
    const rtl = dir === 'auto' ? hasArabic(text) : dir === 'rtl';
    ctx.font = this.font(size, weight);
    ctx.direction = rtl ? 'rtl' : 'ltr';
    if (!tracking) return ctx.measureText(text).width;
    let width = 0;
    for (const ch of Array.from(text)) width += ctx.measureText(ch).width + tracking;
    return Math.max(0, width - tracking);
  }

  // Draws one run of text. Returns the width actually painted.
  //
  // opts.align: 'start' | 'end' | 'center' (relative to the reading edge)
  // opts.dir:   'auto' (script detection) | 'ltr' | 'rtl'
  // opts.fit:   ellipsize to this width
  // opts.lines: wrap to at most N lines within opts.fit
  text(str, sx, baseline, opts = {}) {
    const { ctx } = this;
    const {
      size = 12,
      weight = 'medium',
      color = this.t.ink,
      align = 'start',
      dir = 'auto',
      fit = 0,
      lines = 1,
      lineHeight = size * 1.25,
      tracking = 0,
    } = opts;
    const source = String(str ?? '');
    const rtl = dir === 'auto' ? hasArabic(source) : dir === 'rtl';

    const wrap = (value, maxWidth) => {
      if (!maxWidth || lines === 1) return [this.fit(value, { size, weight, tracking, maxWidth })];
      const words = value.split(/\s+/).filter(Boolean);
      const out = [];
      let current = '';
      for (let i = 0; i < words.length; i += 1) {
        const candidate = current ? `${current} ${words[i]}` : words[i];
        if (this.measure(candidate, { size, weight, tracking }) <= maxWidth) {
          current = candidate;
          continue;
        }
        if (current) out.push(current);
        current = words[i];
        if (out.length === lines - 1) {
          current = words.slice(i).join(' ');
          break;
        }
      }
      if (current) out.push(current);
      return out.slice(0, lines).map((line, i, arr) => {
        const isLast = i === arr.length - 1;
        return this.fit(line, { size, weight, tracking, maxWidth: isLast ? maxWidth : 0 });
      });
    };

    const rows = wrap(source, fit);
    let widest = 0;
    rows.forEach((row, index) => {
      const width = this.measure(row, { size, weight, tracking });
      widest = Math.max(widest, width);
      // `sx` is always a distance from the card's start edge, so the physical
      // point never depends on the alignment: only the anchor does. The anchor
      // follows the card direction (which edge the run grows from), while
      // ctx.direction follows the script of the run itself.
      const physical = this.rtl ? this.w - sx : sx;
      const anchor = align === 'center' ? 'center' : align === 'start' ? (this.rtl ? 'right' : 'left') : this.rtl ? 'left' : 'right';

      ctx.font = this.font(size, weight);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.textAlign = anchor;
      ctx.fillStyle = color;
      const y = baseline + index * lineHeight;
      if (tracking) this.trackedRun(row, physical, y, { size, weight, tracking, rtl, anchor });
      else ctx.fillText(row, physical, y);
    });
    this.report.texts.push({ size, weight, width: Math.round(widest), text: source.slice(0, 40) });
    if (fit && this.measure(source, { size, weight, tracking }) > fit) {
      this.report.overflow.push({ text: source.slice(0, 40), size, max: fit });
    }
    return widest;
  }

  trackedRun(str, x, y, { size: _size, weight: _weight, tracking, rtl: _rtl, anchor }) {
    const { ctx } = this;
    const chars = Array.from(str);
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
    let cursor = anchor === 'center' ? x - total / 2 : anchor === 'right' ? x - total : x;
    ctx.textAlign = 'left';
    for (let i = 0; i < chars.length; i += 1) {
      ctx.fillText(chars[i], cursor, y);
      cursor += widths[i] + tracking;
    }
  }

  fit(str, { size, weight, tracking = 0, maxWidth }) {
    const text = String(str ?? '');
    if (!maxWidth) return text;
    if (this.measure(text, { size, weight, tracking }) <= maxWidth) return text;
    const chars = Array.from(text);
    while (chars.length > 1 && this.measure(`${chars.join('')}…`, { size, weight, tracking }) > maxWidth) chars.pop();
    return `${chars.join('').trimEnd()}…`;
  }

  // Label + value pair used on every surface: small tracked label, value under
  // or beside it. Labels never letterspace in Arabic, where tracking breaks
  // the joins between letters.
  label(str, sx, baseline, opts = {}) {
    const arabic = hasArabic(str);
    return this.text(str, sx, baseline, {
      size: 8.5,
      weight: 'semibold',
      color: this.t.inkMuted,
      tracking: arabic ? 0 : 1.1,
      ...opts,
    });
  }

  // ---- shapes -------------------------------------------------------------

  pill({ sx, y, text, size = 9, weight = 'semibold', color, fill, padX = 8, height = 17, radius, icon }) {
    const inner = `${text}`;
    const textWidth = this.measure(inner, { size, weight });
    const iconSize = icon ? size * 1.15 : 0;
    const gap = icon ? 4 : 0;
    const width = padX * 2 + iconSize + gap + textWidth;
    const box = this.box(sx, y, width, height);
    this.roundRect(box, radius ?? height / 2, fill || this.t.panel);
    let cursor = sx + padX;
    if (icon) {
      this.icon(icon, cursor, y + (height - iconSize) / 2, iconSize);
      cursor += iconSize + gap;
    }
    this.text(inner, cursor, y + height / 2 + size * 0.36, { size, weight, color, dir: 'auto' });
    return width;
  }

  divider(sx, y, length, color) {
    const { ctx } = this;
    ctx.fillStyle = color || this.t.hairline;
    ctx.fillRect(this.x(sx, length), Math.round(y), length, 1);
  }

  // Progress bar. Variants: solid (gradient + knob), segments, glow.
  bar({ sx, y, width, height = this.t.barHeight, pct, color, track, variant = this.t.bar, knob = false, segments = 14, glow = false }) {
    const { ctx } = this;
    const p = clamp(Number(pct) || 0, 0, 100) / 100;
    const fill = color || this.accent;
    const trackColor = track || 'rgba(255,255,255,0.10)';
    const radius = height / 2;

    if (variant === 'segments') {
      const gap = 3;
      const segW = (width - gap * (segments - 1)) / segments;
      const filled = p * segments;
      for (let i = 0; i < segments; i += 1) {
        const sxSeg = sx + i * (segW + gap);
        const box = this.box(sxSeg, y, segW, height);
        const whole = i + 1 <= Math.floor(filled);
        const partial = !whole && i < filled;
        this.roundRect(box, radius, whole ? fill : partial ? alpha(fill, 0.55) : trackColor);
      }
      return;
    }

    const trackBox = this.box(sx, y, width, height);
    this.roundRect(trackBox, radius, trackColor);
    const fillW = Math.max(0, width * p);
    if (fillW <= 0.5) return;
    const fillBox = this.box(sx, y, Math.max(height, fillW), height);
    const gradient = ctx.createLinearGradient(
      this.rtl ? fillBox.x + fillBox.w : fillBox.x,
      y,
      this.rtl ? fillBox.x : fillBox.x + fillBox.w,
      y,
    );
    gradient.addColorStop(0, darken(fill, 0.08));
    gradient.addColorStop(1, lighten(fill, 0.32));
    if (glow) {
      ctx.save();
      ctx.shadowColor = alpha(fill, 0.55);
      ctx.shadowBlur = 10;
      this.roundRect(fillBox, radius, gradient);
      ctx.restore();
    } else {
      this.roundRect(fillBox, radius, gradient);
    }
    // 1pt highlight along the top of the fill: the difference between a
    // painted bar and a flat rectangle.
    ctx.save();
    roundRectPath(ctx, fillBox.x, fillBox.y, fillBox.w, fillBox.h, radius);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(fillBox.x, fillBox.y, fillBox.w, Math.max(1, height * 0.34));
    ctx.restore();

    if (knob) {
      const cx = this.rtl ? fillBox.x : fillBox.x + fillBox.w;
      const cy = y + height / 2;
      ctx.save();
      ctx.shadowColor = alpha(fill, 0.8);
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(cx, cy, height / 2 + 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }
  }

  icon(image, sx, y, size) {
    if (!image) return 0;
    const box = this.box(sx, y, size, size);
    this.ctx.drawImage(image, box.x, box.y, size, size);
    return size;
  }

  // Avatar with a designed placeholder: Discord's default avatars (coloured
  // blobs with a logo) look broken on a card, so a member without one gets a
  // tier gradient with their initial.
  avatar({ image, initials, sx, y, size, shape = 'circle', radius, ring, ringWidth = 2, glow = false, label = '' }) {
    const { ctx } = this;
    const box = this.box(sx, y, size, size);
    const r = radius ?? size / 2;
    const cx = box.x + size / 2;
    const cy = box.y + size / 2;

    if (ring) {
      const ringBox = {
        x: box.x - ringWidth - 1.5,
        y: box.y - ringWidth - 1.5,
        w: size + (ringWidth + 1.5) * 2,
        h: size + (ringWidth + 1.5) * 2,
      };
      ctx.save();
      if (glow) {
        ctx.shadowColor = alpha(ring, 0.55);
        ctx.shadowBlur = 14;
      }
      if (shape === 'circle') {
        ctx.beginPath();
        ctx.arc(cx, cy, size / 2 + ringWidth + 1.5, 0, Math.PI * 2);
        ctx.fillStyle = ring;
        ctx.fill();
      } else {
        this.roundRect(ringBox, r + ringWidth + 1.5, ring);
      }
      ctx.restore();
    }

    ctx.save();
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    } else {
      roundRectPath(ctx, box.x, box.y, size, size, r);
    }
    ctx.clip();

    if (image) {
      const scale = Math.max(size / image.width, size / image.height);
      const dw = image.width * scale;
      const dh = image.height * scale;
      ctx.drawImage(image, box.x + (size - dw) / 2, box.y + (size - dh) / 2, dw, dh);
    } else {
      const gradient = ctx.createLinearGradient(box.x, box.y, box.x + size, box.y + size);
      gradient.addColorStop(0, lighten(this.accent, 0.05));
      gradient.addColorStop(1, darken(this.accent, 0.45));
      ctx.fillStyle = gradient;
      ctx.fillRect(box.x, box.y, size, size);
      const letter = String(initials || '?').trim().charAt(0).toUpperCase();
      ctx.font = this.font(Math.round(size * 0.42), 'bold');
      ctx.direction = hasArabic(letter) ? 'rtl' : 'ltr';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(letter, cx, cy + size * 0.15);
    }
    // Inner shading so the avatar sits in the card rather than on top of it.
    const shade = ctx.createLinearGradient(box.x, box.y + size * 0.5, box.x, box.y + size);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.18)');
    ctx.fillStyle = shade;
    ctx.fillRect(box.x, box.y, size, size);
    ctx.restore();

    this.report.texts.push({ avatar: label, placeholder: !image, size });
  }

  // ---- chrome -------------------------------------------------------------

  paintBase({ radius = this.t.radius, fill = this.t.bg } = {}) {
    const { ctx: _ctx } = this;
    const box = { x: 0, y: 0, w: this.w, h: this.h };
    this.roundRect(box, radius, fill);
    return box;
  }

  glow(cx, cy, radius, color, strength = 0.34) {
    const { ctx } = this;
    ctx.save();
    roundRectPath(ctx, 0, 0, this.w, this.h, this.t.radius);
    ctx.clip();
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    gradient.addColorStop(0, alpha(color, strength));
    gradient.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.restore();
  }

  grain(strength = 0.5) {
    const { ctx } = this;
    ctx.save();
    roundRectPath(ctx, 0, 0, this.w, this.h, this.t.radius);
    ctx.clip();
    ctx.globalAlpha = 0.35 * strength;
    const tile = noise();
    for (let y = 0; y < this.h; y += 64) {
      for (let x = 0; x < this.w; x += 64) ctx.drawImage(tile, x, y);
    }
    ctx.restore();
  }

  hairlineBorder(radius = this.t.radius, color = this.t.hairline) {
    const { ctx } = this;
    ctx.save();
    roundRectPath(ctx, 0.5, 0.5, this.w - 1, this.h - 1, radius);
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
  }

  toBuffer() {
    return this.canvas.toBuffer('image/png');
  }
}

async function loadImageBuffer(buffer) {
  return loadImage(buffer);
}

module.exports = { Card, clamp, loadImageBuffer };
