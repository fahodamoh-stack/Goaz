'use strict';
/* Renders payload JSON (from build-payloads.js) into Discord-fidelity HTML. */
const fs = require('fs');
const path = require('path');
const OUT = '/tmp/proof';
const HTML = path.join(OUT, 'html');
const FILES = path.join(OUT, 'files');
const data = JSON.parse(fs.readFileSync(path.join(OUT, 'payloads.json'), 'utf8'));

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fileUrl = (name) => `file://${path.join(FILES, name)}`;
const mediaUrl = (u) => {
  const url = String(u || '');
  if (url.startsWith('attachment://')) return fileUrl(url.slice('attachment://'.length));
  if (url.includes('/avatars/')) return fileUrl('fahd.png');
  return url;
};
const emojiUrl = (id) => {
  const local = path.join(FILES, 'emoji', `${id}.webp`);
  return fs.existsSync(local) ? `file://${local}` : `https://cdn.discordapp.com/emojis/${id}.webp?size=44&quality=lossless`;
};

function timeOf(ts) {
  const d = new Date(ts);
  return d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}
function dateLong(ts) {
  const d = new Date(ts * 1000);
  return d.toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) + ' at ' + d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}
function dateShort(ts) {
  const d = new Date(ts * 1000);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ' at ' + d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

const NAME = 'Glory';
const USERS = {
  '1093503191951347783': 'Fahd', '1551340851047702528': 'Fahd',
  '110000000000000001': 'Omar', '110000000000000002': 'Salma', '110000000000000003': 'Youssef',
  '110000000000000004': 'Nour', '110000000000000005': 'Karim', '110000000000000006': 'Mariam',
};
const ROLES = {
  '1563089554028634132': 'Support', '1576700291892384065': 'Admins', '1565446860359868508': 'Staff',
  '1539363458145853590': 'Admin', '1572861667396554773': 'Moderator', '1587890132126797955': 'Verified Female',
  '1561044845269876736': 'Partner', '1566541164138594324': 'Princes', '1564951646004453436': 'Level 50',
  '1563058044856696932': 'Level 10+', '1564951787004235858': 'MAX',
};
const CHANNELS = {
  '1539365749418762311': 'rules', '1560996836808855593': 'chat', '1560996880073363606': 'tickets',
  '1581620562998857820': 'voice-24-7', '1560996831645798441': 'roles', '1560996893499334697': 'logs',
  '1579929924712669416': 'rank', '1560996917754859633': 'stats',
};

// inline markdown
function inline(text) {
  let s = esc(text);
  // custom emoji
  s = s.replace(/&lt;(a?):([A-Za-z0-9_~]+):(\d+)&gt;/g, (m, a, name, id) => `<img class="emoji" src="${emojiUrl(id)}" alt="${name}">`);
  // timestamps
  s = s.replace(/&lt;t:(\d+):([FfRDT]?)&gt;/g, (m, ts, style) => {
    const t = Number(ts);
    if (style === 'R') return `<span class="ts">in a while</span>`;
    if (style === 'f') return `<span class="ts">${dateShort(t)}</span>`;
    if (style === 'D') return `<span class="ts">${new Date(t * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</span>`;
    return `<span class="ts">${dateLong(t)}</span>`;
  });
  // mentions
  s = s.replace(/&lt;@!?(\d+)&gt;/g, (m, id) => `<span class="mention">@${USERS[id] || 'member'}</span>`);
  s = s.replace(/&lt;@&amp;(\d+)&gt;/g, (m, id) => `<span class="mention">@${ROLES[id] || 'role'}</span>`);
  s = s.replace(/&lt;#(\d+)&gt;/g, (m, id) => `<span class="mention channel">#${CHANNELS[id] || 'channel'}</span>`);
  // code
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  // bold / italic / strike
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  // links
  s = s.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
  return s;
}

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
function dirOf(src) {
  const text = String(src || '').replace(/[*`_~>#]/g, ' ');
  const m = /[A-Za-z\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.exec(text);
  return m && RTL_RE.test(m[0]) ? 'rtl' : 'ltr';
}
function markdown(src) {
  const dir = dirOf(src);
  const lines = String(src ?? '').split('\n');
  const out = [];
  let quote = [];
  const flushQuote = () => {
    if (quote.length) {
      out.push(`<blockquote>${quote.map((l) => `<div class="qline">${inline(l)}</div>`).join('')}</blockquote>`);
      quote = [];
    }
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (line === '>' || line.startsWith('> ')) {
      quote.push(line === '>' ? '' : line.slice(2));
      continue;
    }
    flushQuote();
    if (!line.trim()) { out.push('<div class="blank"></div>'); continue; }
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      const level = m[1].length;
      out.push(`<div class="h h${level}">${inline(m[2])}</div>`);
      continue;
    }
    if ((m = /^-#\s+(.*)$/.exec(line))) { out.push(`<div class="subtext">${inline(m[1])}</div>`); continue; }
    if ((m = /^[-*]\s+(.*)$/.exec(line))) { out.push(`<div class="li">• ${inline(m[1])}</div>`); continue; }
    out.push(`<div class="line">${inline(line)}</div>`);
  }
  flushQuote();
  return `<div class="md" dir="${dir}">${out.join('')}</div>`;
}

function button(b) {
  const styles = { 1: 'primary', 2: 'secondary', 3: 'success', 4: 'danger', 5: 'link' };
  const cls = styles[b.style] || 'secondary';
  const dis = b.disabled ? ' disabled' : '';
  const emoji = b.emoji ? (b.emoji.id ? `<img class="emoji btn-emoji" src="${emojiUrl(b.emoji.id)}">` : `<span class="btn-emoji">${esc(b.emoji.name || '')}</span>`) : '';
  const arrow = b.style === 5 ? '<svg class="link-arrow" width="12" height="12" viewBox="0 0 24 24"><path fill="currentColor" d="M10 6v2h5.59L5 18.59 6.41 20 17 9.41V15h2V6z"/></svg>' : '';
  return `<button class="btn ${cls}"${dis}>${emoji}<span>${esc(b.label || '')}</span>${arrow}</button>`;
}

function select(s) {
  const head = `<div class="select-head"><span>${esc(s.placeholder || 'Make a selection')}</span><svg width="16" height="16" viewBox="0 0 24 24"><path fill="#b5bac1" d="M7 10l5 5 5-5z"/></svg></div>`;
  // An opened menu, drawn the way Discord draws one: every option listed, with
  // its emoji and the muted description under the label.
  const open = s.open
    ? `<div class="select-options">${(s.options || [])
        .map((o) => {
          const em = o.emoji && o.emoji.id ? `<img class="emoji" src="${emojiUrl(o.emoji.id)}">` : '';
          const desc = o.description ? `<div class="select-option-desc">${esc(o.description)}</div>` : '';
          return `<div class="select-option">${em}<div class="select-option-text"><div>${esc(o.label)}</div>${desc}</div></div>`;
        })
        .join('')}</div>`
    : '';
  return `<div class="select">${head}${open}</div>`;
}

function component(c) {
  switch (c.type) {
    case 1: // action row
      return `<div class="row">${c.components.map((x) => (x.type === 3 ? select(x) : button(x))).join('')}</div>`;
    case 17: { // container
      const accent = c.accent_color != null ? `#${Number(c.accent_color).toString(16).padStart(6, '0')}` : '#2b2d31';
      return `<div class="container" style="border-left-color:${accent}">${c.components.map(component).join('')}</div>`;
    }
    case 10:
      return `<div class="text-display">${markdown(c.content)}</div>`;
    case 14:
      return `<div class="separator${c.divider ? ' divider' : ''}" style="margin:${c.spacing === 2 ? 16 : 12}px 0"></div>`;
    case 9: {
      const left = (c.components || []).map(component).join('');
      let right = '';
      if (c.accessory) {
        if (c.accessory.type === 11) right = `<img class="thumb" src="${esc(mediaUrl(c.accessory.media.url))}">`;
        else if (c.accessory.type === 2) right = button(c.accessory);
      }
      return `<div class="section"><div class="section-text">${left}</div>${right}</div>`;
    }
    case 12: {
      const imgs = (c.items || []).map((it) => {
        const _url = it.media.url.startsWith('attachment://') ? fileUrl(it.media.url.slice('attachment://'.length)) : it.media.url;
        return `<img class="media" src="${esc(mediaUrl(it.media.url))}">`;
      }).join('');
      return `<div class="gallery">${imgs}</div>`;
    }
    default:
      return `<!-- unknown component ${c.type} -->`;
  }
}

function embed(e) {
  const accent = `#${Number(e.color ?? 0x2b2d31).toString(16).padStart(6, '0')}`;
  const thumb = e.thumbnail?.url ? `<img class="e-thumb" src="${esc(mediaUrl(e.thumbnail.url))}">` : '';
  const author = e.author?.name ? `<div class="e-author">${e.author.icon_url ? `<img class="e-author-icon" src="${esc(e.author.icon_url)}">` : ''}${esc(e.author.name)}</div>` : '';
  const title = e.title ? `<div class="e-title">${inline(e.title)}</div>` : '';
  const desc = e.description ? `<div class="e-desc">${markdown(e.description)}</div>` : '';
  const fields = (e.fields || []).map((f) => {
    const name = f.name && f.name.trim() ? `<div class="e-field-name">${inline(f.name)}</div>` : '';
    return `<div class="e-field">${name}<div class="e-field-value">${markdown(f.value)}</div></div>`;
  }).join('');
  const image = e.image?.url ? `<img class="e-image" src="${esc(mediaUrl(e.image.url))}">` : '';
  const footBits = [];
  if (e.footer?.text) footBits.push(`<span>${inline(e.footer.text)}</span>`);
  if (e.timestamp) footBits.push(`<span>${dateLong(Date.parse(e.timestamp) / 1000)}</span>`);
  const footer = footBits.length ? `<div class="e-footer">${footBits.join('<span class="dot">•</span>')}</div>` : '';
  return `<div class="embed" style="border-left-color:${accent}"><div class="e-main">${author}${title}${desc}${fields}</div>${thumb}</div>${image}${footer}`;
}

function message(entry) {
  const p = entry.payload;
  const _isV2 = p.components.some((c) => c.type === 17);
  const content = p.content ? `<div class="content">${markdown(p.content)}</div>` : '';
  const embeds = p.embeds.map(embed).join('');
  const comps = p.components.map(component).join('');
  return `<div class="msg">
  <img class="avatar" src="${fileUrl('fahd.png')}">
  <div class="msg-body">
    <div class="head"><span class="name">${NAME}</span><span class="bot-tag"><svg width="10" height="10" viewBox="0 0 24 24"><path fill="#fff" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>BOT</span><span class="time">Today at ${timeOf(Date.now())}</span></div>
    ${content}${embeds}${comps}
  </div>
</div>`;
}

const css = `
* { box-sizing: border-box; }
html,body { margin:0; padding:0; background:#313338; }
body { font-family: "Noto Sans", "Noto Sans Arabic", "Segoe UI", system-ui, sans-serif; color:#dbdee1; -webkit-font-smoothing: antialiased; }
.page { padding: 20px; display:flex; justify-content:flex-start; }
.msg { display:flex; gap:16px; width:100%; max-width: 560px; }
.avatar { width:40px; height:40px; border-radius:50%; flex:0 0 40px; object-fit:cover; margin-top:2px; }
.msg-body { min-width:0; flex:1; }
.head { display:flex; align-items:center; gap:6px; margin-bottom:2px; }
.name { color:#f2f3f5; font-weight:600; font-size:16px; }
.bot-tag { display:inline-flex; align-items:center; gap:3px; background:#5865f2; color:#fff; font-size:10px; font-weight:600; border-radius:3px; padding:1px 4px; }
.time { color:#949ba4; font-size:12px; margin-left:4px; }
.content { font-size:16px; line-height:1.375; white-space:normal; }
.line { min-height: 1.375em; }
.blank { height: 0.7em; }
.h { font-weight:700; color:#f2f3f5; line-height:1.25; margin: 6px 0 2px; }
.h1 { font-size:24px; } .h2 { font-size:20px; } .h3 { font-size:16px; }
.subtext { font-size:12px; color:#949ba4; }
.li { padding-left: 2px; }
.mention { background: rgba(88,101,242,.3); color:#c9cdfb; border-radius:3px; padding:0 2px; font-weight:500; unicode-bidi: isolate; direction: ltr; }
.mention.channel { background: rgba(88,101,242,.3); }
code { background:#1e1f22; border-radius:3px; padding:1px 4px; font-family:"JetBrains Mono", Consolas, monospace; font-size:14px; color:#dbdee1; unicode-bidi: isolate; }
.emoji { width:1.375em; height:1.375em; vertical-align:-0.3em; object-fit:contain; }
blockquote { margin: 2px 0; padding-left:12px; border-left:4px solid #4e5058; }
blockquote .qline { min-height:1.35em; }
a { color:#00a8fc; text-decoration:none; }
.embed { background:#2b2d31; border-left:4px solid #2b2d31; border-radius:4px; padding:12px 16px 16px; margin-top:6px; max-width:520px; display:flex; gap:16px; }
.e-main { min-width:0; flex:1; }
.e-title { font-size:16px; font-weight:700; color:#f2f3f5; margin-bottom:8px; direction:ltr; text-align:left; }
.e-desc { font-size:14px; line-height:1.4; color:#dbdee1; }
.e-field { margin-top:8px; }
.e-field-name { font-size:14px; font-weight:700; color:#f2f3f5; margin-bottom:2px; direction:ltr; text-align:left; }
.e-field-value { font-size:14px; line-height:1.4; color:#dbdee1; }
.e-field-value .line, .e-desc .line { min-height:1.4em; }
.e-thumb { width:80px; height:80px; border-radius:8px; object-fit:cover; flex:0 0 80px; }
.e-image { display:block; max-width:520px; width:100%; border-radius:4px; margin-top:8px; }
.e-footer { display:flex; align-items:center; gap:8px; font-size:12px; color:#949ba4; margin-top:8px; max-width:520px; }
.e-footer .dot { opacity:.6; }
.container { background:#2b2d31; border-left:4px solid #2b2d31; border-radius:8px; padding:12px 16px; margin-top:6px; max-width:520px; }
.text-display { font-size:16px; line-height:1.375; }
.separator { height:1px; background:#3f4147; }
.separator:not(.divider) { background:transparent; }
.section { display:flex; gap:12px; align-items:center; }
.section-text { flex:1; min-width:0; }
.thumb { width:80px; height:80px; border-radius:8px; object-fit:cover; flex:0 0 80px; }
.gallery { margin: 10px 0; }
.media { width:100%; display:block; border-radius:8px; }
.row { display:flex; flex-wrap:nowrap; gap:6px; margin-top:8px; }
.phone .row { flex-wrap:wrap; }
.btn { display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 10px; border:none; border-radius:3px; font-family:inherit; font-size:14px; font-weight:500; color:#fff; background:#4e5058; cursor:default; white-space:nowrap; flex:0 0 auto; }
.btn.primary { background:#5865f2; }
.btn.success { background:#248046; }
.btn.danger { background:#da373c; }
.btn.secondary { background:#4e5058; }
.btn.link { background:#4e5058; }
.btn[disabled] { opacity:.5; }
.btn-emoji { width:16px; height:16px; }
.link-arrow { opacity:.8; margin-left:2px; }
.select { width:100%; max-width:520px; background:#2b2d31; border:1px solid #1e1f22; border-radius:8px; padding:8px 12px; }
.select-head { display:flex; justify-content:space-between; align-items:center; color:#dbdee1; font-size:14px; }
.select-options { margin-top:6px; background:#2b2d31; border-radius:8px; padding:4px 0; }
.select-option { display:flex; align-items:flex-start; gap:8px; padding:6px 10px; color:#dbdee1; font-size:14px; }
.select-option .emoji { width:18px; height:18px; }
.select-option-text { min-width:0; }
.select-option-desc { color:#949ba4; font-size:12px; line-height:1.3; }
.select-body { margin-top:6px; }
.opt { padding:6px 0; }
.opt-main { display:flex; align-items:center; gap:8px; font-size:14px; color:#f2f3f5; }
.opt-desc { color:#b5bac1; font-size:13px; }
`;

const manifest = [];
for (const entry of data.entries) {
  for (const variant of ['desk', 'phone']) {
    const width = variant === 'desk' ? 640 : 390;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(entry.title)}</title><style>${css}</style></head>
<body class="${variant}"><div class="page" style="width:${width}px">${message(entry)}</div></body></html>`;
    const file = path.join(HTML, `${entry.id}-${variant}.html`);
    fs.writeFileSync(file, html);
    manifest.push({ id: entry.id, variant, width, html: file, png: path.join(OUT, `${entry.id}-${variant}.png`) });
  }
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('html files:', manifest.length);
