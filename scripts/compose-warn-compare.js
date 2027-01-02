'use strict';

// Side-by-side previews: the old shape on the left, the rebuilt one on the
// right, with a label over each column.
const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const FONT = 'WarnCompose';
GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', FONT);
GlobalFonts.registerFromPath('/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', `${FONT} Bold`);

const BG = '#1e1f22';
const LABEL = '#f2f3f5';
const MUTED = '#949ba4';

async function compose(pairs, outDir) {
  for (const { name, before, after } of pairs) {
    const left = await loadImage(before);
    const right = await loadImage(after);
    const gap = 24;
    const head = 46;
    const width = left.width + right.width + gap * 3;
    const height = Math.max(left.height, right.height) + head + gap;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, width, height);

    ctx.font = `16px "${FONT} Bold"`;
    ctx.fillStyle = MUTED;
    ctx.fillText('BEFORE', gap, 30);
    ctx.fillStyle = LABEL;
    ctx.fillText('AFTER', left.width + gap * 2, 30);

    ctx.drawImage(left, gap, head);
    ctx.drawImage(right, left.width + gap * 2, head);
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, canvas.toBuffer('image/png'));
    console.log(file);
  }
}

const before = process.argv[2];
const after = process.argv[3];
const out = process.argv[4] || '/tmp/warn-compare';
fs.mkdirSync(out, { recursive: true });

compose(
  [
    { name: 'warn-1-confirmation', before: path.join(before, '1-confirmation.png'), after: path.join(after, '1-confirmation.png') },
    { name: 'warn-2-dm', before: path.join(before, '2-dm.png'), after: path.join(after, '2-dm.png') },
    { name: 'warn-3-panel', before: path.join(before, '3-warnings-panel.png'), after: path.join(after, '3-warnings-panel.png') },
  ],
  out,
).catch((err) => {
  console.error(err);
  process.exit(1);
});
