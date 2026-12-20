'use strict';
// Emoji audit: every emoji the bot knows about, and whether the code actually
// reaches it. Read-only — prints a report, changes nothing.
//
// An emoji counts as USED when either:
//   * its config key is referenced in src/ (config.emojis.pinkHeart, emojis?.tvKick …), or
//   * its raw snowflake id appears literally in src/.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', 'logs', 'dist'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|json|md)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const all = walk(path.join(ROOT, 'src'))
  .concat(walk(path.join(ROOT, 'tests')))
  .concat([path.join(ROOT, 'index.js'), path.join(ROOT, 'start.js')]);

// Code = src/ + entrypoints. config.json and tests do not count as "using" it.
const codeFiles = all.filter((f) => !f.includes(`${path.sep}tests${path.sep}`));
const code = codeFiles.map((f) => ({ rel: path.relative(ROOT, f).replace(/\\/g, '/'), text: fs.readFileSync(f, 'utf8') }));

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The bot reaches an emoji three ways, so all three count as "used":
//   config.emojis.tvKick            (direct)
//   config.emojis?.[def.emojiKey]   (dynamic, key lives on a spec object)
//   emojiKey: 'tvKick' / emoji: 'userGroup'  (the key as a literal)
const keyUsedIn = (key) => code
  .filter((s) => new RegExp(`emojis\\??\\.${esc(key)}\\b`).test(s.text)
    || new RegExp(`emojis\\??\\[\\s*['"\`]${esc(key)}['"\`]\\s*\\]`).test(s.text)
    || new RegExp(`emoji(?:Key)?\\s*[:=]\\s*['"\`]${esc(key)}['"\`]`).test(s.text)
    // emojiTitle(app, guild, 'moonPink', …) / resolveEmoji(app, 'check')
    || new RegExp(`emoji\\w*\\s*\\([^)]*['"\`]${esc(key)}['"\`]`).test(s.text))
  .map((s) => s.rel);
const idUsedIn = (id) => code.filter((s) => s.text.includes(String(id))).map((s) => s.rel);

const rows = [];
for (const [key, spec] of Object.entries(config.emojis || {})) {
  const id = String(spec);
  const byKey = keyUsedIn(key);
  const byId = idUsedIn(id);
  rows.push({ group: 'config.emojis', key, id, where: [...new Set([...byKey, ...byId])] });
}

// Any other snowflake sitting in config (channels/roles/sticker/…).
function scan(obj, prefix) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string' && /^\d{15,25}$/.test(v)) {
      if (key.startsWith('emojis.')) continue;
      rows.push({ group: key.split('.')[0], key, id: v, where: idUsedIn(v) });
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (typeof item === 'string' && /^\d{15,25}$/.test(item)) rows.push({ group: key, key: `${key}[${i}]`, id: item, where: idUsedIn(item) });
        else if (item && typeof item === 'object') scan(item, `${key}[${i}]`);
      });
    } else if (v && typeof v === 'object') scan(v, key);
  }
}
scan(config, '');

// <a?:name:id> written straight into the source.
const literals = new Map();
for (const s of code) {
  for (const m of s.text.matchAll(/<a?:([A-Za-z0-9_]+):(\d{15,25})>/g)) {
    const k = `${m[1]}:${m[2]}`;
    if (!literals.has(k)) literals.set(k, new Set());
    literals.get(k).add(s.rel);
  }
}

const emojiRows = rows.filter((r) => r.group === 'config.emojis');
const used = emojiRows.filter((r) => r.where.length);
const unused = emojiRows.filter((r) => !r.where.length);

console.log(`config.emojis entries : ${emojiRows.length}`);
console.log(`  used by the code    : ${used.length}`);
console.log(`  NOT used by the code: ${unused.length}`);
console.log(`other config snowflakes scanned: ${rows.length - emojiRows.length}`);
console.log(`emoji literals in source: ${literals.size}`);

if (unused.length) {
  console.log('\n=== config.emojis NEVER referenced in src/ ===');
  for (const r of unused) console.log(`  ${r.key.padEnd(20)} ${r.id}`);
}
console.log('\n=== <a?:name:id> literals in source ===');
for (const [k, v] of [...literals].sort()) console.log(`  ${k.padEnd(45)} ${[...v].join(', ')}`);
