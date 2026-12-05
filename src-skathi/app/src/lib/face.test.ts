import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';

import { expect, it } from 'vitest';

import { DIGITS_CHOICES, FACES, digitsFamily, faceVars, familiesFor, parseDigits, parseFace, textFamily } from './face';

it('reads what was stored, and the defaults for anything else', () => {
  expect(parseFace('rubik')).toBe('rubik');
  expect(parseFace(null)).toBe('onest');
  expect(parseFace('comic')).toBe('onest');
  expect(parseDigits('inter')).toBe('inter');
  // Before the text face could be chosen, Onest's digits were stored as nothing: "auto" now, the same digits.
  expect(parseDigits(null)).toBe('auto');
  expect(parseDigits('auto')).toBe('auto');
  expect(parseDigits('comic')).toBe('auto');
});

it('digits of the text face need no family of their own; another face’s come first', () => {
  expect(faceVars('onest', 'auto')).toEqual({ '--face': "'Onest'", '--face-digits': "'Onest'" });
  expect(faceVars('rubik', 'auto')).toEqual({ '--face': "'FP Rubik'", '--face-digits': "'FP Rubik'" });
  expect(faceVars('rubik', 'rubik')).toEqual({ '--face': "'FP Rubik'", '--face-digits': "'FP Rubik'" });
  expect(faceVars('rubik', 'onest')).toEqual({ '--face': "'FP Rubik'", '--face-digits': "'FP Digits Onest'" });
  expect(faceVars('onest', 'golos')).toEqual({ '--face': "'Onest'", '--face-digits': "'FP Digits Golos'" });
  expect(familiesFor('inter', 'auto')).toEqual(['FP Inter']);
  expect(familiesFor('inter', 'onest')).toEqual(['FP Inter', 'FP Digits Onest']);
});

it('every family the choice can name is declared, the digits for the digits alone', () => {
  const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  const decl = (family: string) => {
    const at = css.indexOf(`font-family: '${family}';`);
    expect(at, family).toBeGreaterThan(0);
    return css.slice(at, css.indexOf('}', at));
  };
  for (const face of FACES) {
    if (face !== 'onest') expect(decl(textFamily(face))).toMatch(new RegExp(`url\\('/fonts/${face}\\.woff2'\\)`));
    expect(decl(digitsFamily(face))).toMatch(
      new RegExp(`url\\('/fonts/digits-${face}\\.woff2'\\)[\\s\\S]*unicode-range: U\\+0030-0039;`),
    );
  }
  expect(DIGITS_CHOICES[0]).toBe('auto');
});

it('every stack of the page begins with the choice’s two families', () => {
  const files = [
    '../app.css',
    '../routes/+page.svelte',
    './components/SettingsHost.svelte',
    './components/PopupContextMenu.svelte',
  ];
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    const stacks = [...src.matchAll(/font-family:\s*([^;]*'Segoe UI'[^;]*);/g)].map((m) => m[1]);
    expect(stacks.length, file).toBeGreaterThan(0);
    for (const stack of stacks) expect(stack, file).toMatch(/var\(--face-digits\), var\(--face\)/);
  }
});

/**
 * The family a WOFF2 file names itself (`name` table, nameID 1, Windows platform), read without a
 * font library: the header, the table directory, the Brotli stream, and `name` untransformed in it.
 * A face whose file says another family than its `@font-face` is matched by neither, in Skathi (the
 * suspect when the choice of face drew Onest in beta.73); `make-faces.py` writes both.
 */
function woff2Family(file: URL): string {
  const buf = readFileSync(file);
  expect(buf.toString('latin1', 0, 4)).toBe('wOF2');
  const numTables = buf.readUInt16BE(12);
  const compressed = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[at++];
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new Error('UIntBase128 too long');
  };
  let offset = 0;
  let name: { offset: number; length: number } | null = null;
  for (let i = 0; i < numTables; i++) {
    const flags = buf[at++];
    const tag = flags & 0x3f;
    if (tag === 63) at += 4;
    const length = base128();
    const version = flags >> 6;
    // glyf and loca are transformed at version 0, every other table at any version but 0.
    const transformed = tag === 10 || tag === 11 ? version === 0 : version !== 0;
    const stored = transformed ? base128() : length;
    if (tag === 5) name = { offset, length };
    offset += stored;
  }
  expect(name, 'a name table').not.toBeNull();
  const data = brotliDecompressSync(buf.subarray(at, at + compressed));
  const t = data.subarray(name!.offset, name!.offset + name!.length);
  const count = t.readUInt16BE(2);
  const strings = t.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (t.readUInt16BE(r) === 3 && t.readUInt16BE(r + 6) === 1) {
      const len = t.readUInt16BE(r + 8);
      const off = strings + t.readUInt16BE(r + 10);
      return t.subarray(off, off + len).swap16().toString('utf16le');
    }
  }
  throw new Error('no family name');
}

it('every face’s file is in the payload and names the family its @font-face and the setting name', () => {
  for (const face of FACES) {
    expect(woff2Family(new URL(`../../public/fonts/${face}.woff2`, import.meta.url)), face).toBe(textFamily(face));
    expect(woff2Family(new URL(`../../public/fonts/digits-${face}.woff2`, import.meta.url)), face).toBe(digitsFamily(face));
  }
});
