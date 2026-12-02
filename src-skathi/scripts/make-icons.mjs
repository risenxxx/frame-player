// Renders icons/icon.svg and icons/icon-macos.svg into the three files the builds use:
//   icon.png (sk.config.json), icon.ico (the Windows exe, the shortcut), icon.icns (the bundle, the image).
//   node src-skathi/scripts/make-icons.mjs
// Both draw the same mark: amber corners, a pale cream triangle (#fff2dc; pure white was tried
// and taken back), on the dark tile.
// Needs resvg (brew install resvg) and iconutil, so it runs on macOS; its output is tracked.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const icons = join(import.meta.dirname, '..', 'icons');
const tmp = mkdtempSync(join(tmpdir(), 'fp2-icons-'));
const render = (svg, size, out) => execFileSync('resvg', [join(icons, svg), out, '-w', String(size), '-h', String(size)]);

render('icon.svg', 512, join(icons, 'icon.png'));

// A PNG per size behind a directory, the format Windows reads since Vista.
const sizes = [16, 24, 32, 48, 64, 256];
const images = sizes.map((s) => {
  const file = join(tmp, `${s}.png`);
  render('icon.svg', s, file);
  return readFileSync(file);
});
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(s % 256, e);
  head.writeUInt8(s % 256, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(images[i].length, e + 8);
  head.writeUInt32LE(at, e + 12);
  at += images[i].length;
});
writeFileSync(join(icons, 'icon.ico'), Buffer.concat([head, ...images]));

const set = join(tmp, 'icon.iconset');
mkdirSync(set);
for (const s of [16, 32, 128, 256, 512]) {
  render('icon-macos.svg', s, join(set, `icon_${s}x${s}.png`));
  render('icon-macos.svg', s * 2, join(set, `icon_${s}x${s}@2x.png`));
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', join(icons, 'icon.icns')]);
rmSync(tmp, { recursive: true });
console.log('icons: icon.png, icon.ico, icon.icns');
