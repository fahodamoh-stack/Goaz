'use strict';

// Generates the four house-style sample cards (rules, error, ticket, log) as
// JSON + a self-contained HTML preview. Nothing is sent to Discord.
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/utils/config');
const { configureEmbedStyle, buildPayload, serializedEmbedSize } = require('../src/utils/embedStyle');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs');

const SAMPLES = [
  {
    key: 'rules',
    variant: 'info',
    label: 'Rules (info)',
    spec: {
      title: 'Rules',
      intro:
        'اقرأ القوانين كاملةً قبل البدء في الدردشة — العقوبة مكتوبة تحت كل قانون.\n*Read every rule before you chat — the penalty sits under each rule.*',
      sections: [
        {
          heading: 'Respect & Conduct — الاحترام المتبادل',
          text: 'يمنع منعاً باتاً التنمر أو التحرش أو خطاب الكراهية ضد أي عضو.\nBe respectful to everyone. Bullying, harassment, and hate speech will not be tolerated.\nالعقوبة: `تحذير`',
        },
        {
          heading: 'Family-Friendly Content — المحتوى اللائق',
          text: 'يمنع نشر أي محتوى غير لائق (NSFW)، ويجب أن تكون جميع النصوص والصور مناسبة للجميع.\nNo NSFW content. Keep all text, images, and profile features family-friendly.\nالعقوبة: `بان`',
        },
        {
          heading: 'Staff Authority — احترام الإدارة',
          text: 'يجب احترام قرارات الإدارة والمشرفين.\nFollow staff instructions and respect moderation decisions.\nالعقوبة: `تحذير`',
        },
      ],
    },
  },
  {
    key: 'error',
    variant: 'error',
    label: 'Error (error)',
    spec: {
      title: 'Command failed',
      intro: 'Could not run `ban` — the bot is missing a required permission.',
      sections: [
        {
          heading: 'Missing permissions',
          text: 'The bot needs **Ban Members** to do this.\nAsk an administrator to update the bot role, then try again.',
        },
        {
          heading: 'Need help?',
          text: 'Use `.help ban` to see how this command works.',
        },
      ],
    },
  },
  {
    key: 'ticket',
    variant: 'ticket',
    label: 'Ticket (ticket)',
    spec: {
      title: 'Ticket #0042',
      intro: 'يرجى كتابة مشكلتك كاملة وبدون منشن وسيتم الرد عليك في أقرب وقت.',
      sections: [
        { heading: 'Requester', text: 'Member (@member)' },
        { heading: 'Type', text: 'شراء بوت' },
        { heading: 'Status', text: 'Open' },
        { heading: 'Support Team', text: 'فريق الدعم' },
        { heading: 'Claimed By', text: 'Unclaimed' },
      ],
      footer: 'Use the buttons below to manage this ticket',
    },
  },
  {
    key: 'log',
    variant: 'log',
    label: 'Log (log)',
    spec: {
      title: 'Member Joined',
      intro: 'A new member joined the server.',
      timestamp: '2026-12-25T08:00:00.000Z',
      sections: [
        { heading: 'Member', text: 'Member (@member · 123456789012345678)' },
        { heading: 'Account created', text: '12 Jan 2023 (3 years ago)' },
        { heading: 'Invited by', text: 'Member' },
        { heading: 'Member count', text: '1,024' },
      ],
    },
  },
];

function hex(color) {
  return `#${Number(color).toString(16).padStart(6, '0')}`;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function discordMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
}

function bodyHtml(value) {
  const lines = String(value || '')
    .split('\n')
    .map((line) => {
      if (line === '>') return '';
      return line.startsWith('> ') ? line.slice(2) : line;
    });
  return lines.map(discordMarkdown).join('\n');
}

function previewHtml(data, meta) {
  const color = hex(data.color ?? 0x2b2d31);
  const parts = [];
  parts.push(`<section class="sample">`);
  parts.push(
    `<div class="meta"><span class="variant">${escapeHtml(meta.label)}</span><span>color ${color}</span><span>${meta.embeds} embed(s)</span><span>${meta.chars} chars</span></div>`,
  );
  parts.push(`<article class="card" style="border-left-color:${color}">`);
  if (data.author?.name) parts.push(`<div class="author">${escapeHtml(data.author.name)}</div>`);
  if (data.title) parts.push(`<h2 class="title">${discordMarkdown(data.title)}</h2>`);
  if (data.description) parts.push(`<div class="desc">${discordMarkdown(data.description)}</div>`);
  if (data.fields?.length) {
    for (const field of data.fields) {
      parts.push(`<div class="body">${bodyHtml(field.value)}</div>`);
    }
  }
  if (data.footer?.text || data.timestamp) {
    parts.push('<div class="footer">');
    if (data.footer?.text) parts.push(`<span>${escapeHtml(data.footer.text)}</span>`);
    if (data.timestamp)
      parts.push(
        `<span>${escapeHtml(new Date(data.timestamp).toISOString().replace('T', ' ').slice(0, 16))} UTC</span>`,
      );
    parts.push('</div>');
  }
  parts.push('</article></section>');
  return parts.join('\n');
}

function htmlPage(results, theme) {
  const cards = results
    .map((r) =>
      r.payload.embeds
        .map((data) =>
          previewHtml(data, {
            label: r.label,
            embeds: r.payload.embeds.length,
            chars: serializedEmbedSize(data),
          }),
        )
        .join('\n'),
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Glory embed samples</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 32px 20px 64px; background: #313338; color: #dbdee1; font-family: "gg sans", "Segoe UI", system-ui, sans-serif; }
  header { max-width: 680px; margin: 0 auto 28px; }
  h1 { font-size: 22px; margin: 0 0 8px; color: #fff; }
  header p { margin: 4px 0; color: #b5bac1; font-size: 14px; line-height: 1.5; }
  .sample { max-width: 680px; margin: 0 auto 34px; }
  .meta { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 12px; color: #949ba4; margin-bottom: 8px; }
  .meta .variant { color: #fff; font-weight: 600; }
  .card { background: #2b2d31; border-left: 4px solid #2b2d31; border-radius: 4px; padding: 14px 18px 12px; box-shadow: 0 1px 2px rgba(0,0,0,.25); }
  .title { font-size: 17px; line-height: 1.3; margin: 0; color: #fff; font-weight: 700; }
  .desc { margin-top: 8px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; }
  .body { margin-top: 12px; border-left: 4px solid #4e5058; padding-left: 12px; font-size: 14px; line-height: 1.5; white-space: pre-wrap; color: #dbdee1; }
  .body strong { color: #fff; font-weight: 700; }
  .card code { background: #1e1f22; border-radius: 3px; padding: 1px 5px; font-family: Consolas, "Courier New", monospace; font-size: 12.5px; color: #e3e5e8; }
  .footer { margin-top: 12px; font-size: 12px; color: #949ba4; display: flex; gap: 14px; }
  .author { font-size: 12px; color: #dbdee1; margin-bottom: 6px; }
</style>
</head>
<body>
<header>
  <h1>Glory embed samples</h1>
  <p>House style for rules, error, ticket and log cards. Generated from <code>src/utils/embedStyle.js</code> with the live <code>config.json → embedStyle</code> theme.</p>
  <p>Branding: <strong>${escapeHtml(theme.branding)}</strong> · Footer template: <code>${escapeHtml(theme.footer)}</code></p>
</header>
${cards}
</body>
</html>
`;
}

function main() {
  const config = loadConfig(ROOT);
  const theme = configureEmbedStyle(config);
  const results = SAMPLES.map((s) => {
    const payload = buildPayload(s.variant, s.spec, theme);
    return {
      key: s.key,
      label: s.label,
      variant: s.variant,
      payload: { embeds: payload.embeds.map((e) => e.toJSON()) },
    };
  });

  const jsonOut = {
    generatedBy: 'scripts/embed-samples.js',
    theme: {
      branding: theme.branding,
      footer: theme.footer,
      colors: Object.fromEntries(Object.entries(theme.colors).map(([k, v]) => [k, hex(v)])),
      emojis: theme.emojis,
    },
    samples: Object.fromEntries(results.map((r) => [r.key, { label: r.label, variant: r.variant, ...r.payload }])),
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'embed-samples.json'), `${JSON.stringify(jsonOut, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'embed-samples.html'), htmlPage(results, theme), 'utf8');

  for (const r of results) {
    for (const [i, data] of r.payload.embeds.entries()) {
      const body = data.fields?.[0]?.value || '';
      console.log(
        `\n=== ${r.label}${r.payload.embeds.length > 1 ? ` (page ${i + 1}/${r.payload.embeds.length})` : ''} ===`,
      );
      console.log(`title: ${data.title || '(none)'}`);
      if (data.description) console.log(`intro: ${data.description.replace(/\n/g, ' / ')}`);
      for (const line of body.split('\n')) console.log(line);
      console.log(
        `footer: ${data.footer?.text || '(none)'} • color: ${hex(data.color)} • ${serializedEmbedSize(data)} chars`,
      );
    }
  }
  console.log('\nwrote docs/embed-samples.json and docs/embed-samples.html');
  return results;
}

if (require.main === module) main();

module.exports = { SAMPLES, main };
