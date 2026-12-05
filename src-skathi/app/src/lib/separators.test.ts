import { describe, expect, it } from 'vitest';

import { DICTS } from './i18n.svelte';
import { parts, plainLine } from './parts';

// The separator between two facts of a line is drawn by the page (`Sep.svelte`, placed by
// `Parts.svelte`), not typed: a "·" in a string or glued on in code comes back in whatever face and
// weight is chosen, at a different height in each. What a viewer reads therefore carries none, and
// the text-only places get theirs from `plainLine` (parts.ts), the one place it is written in code.
const GLYPHS = /[·•・∙⋅]/;

// Strings that can only be text and are shown as a field's placeholder: an <input> holds no element.
const TEXT_ONLY_KEYS = new Set(['link.placeholder', 'torrent.update_placeholder']);

// Code where the character is the text-only separator itself, or a list bullet in a tooltip.
const TEXT_ONLY_FILES = ['/lib/parts.ts', '/lib/release-notes.ts'];

const sources = import.meta.glob(['../**/*.svelte', '../**/*.ts', '!../**/*.test.ts', '!../dev/**', '!../lib/i18n/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The code without its comments, which may say "·" (a formula, an example of a line) freely. */
function code(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('separators', () => {
  it('are in no string of the dictionaries', () => {
    const found = (['ru', 'en', 'zh'] as const).flatMap((lang) =>
      Object.entries(DICTS[lang])
        .filter(([key, text]) => GLYPHS.test(text) && !TEXT_ONLY_KEYS.has(key))
        .map(([key]) => `${lang} ${key}`),
    );
    expect(found).toEqual([]);
  });

  it('are in no code but the text-only places', () => {
    const found = Object.entries(sources as Record<string, string>)
      // A file beside this one is named `./x`, the rest `../dir/x`.
      .map(([file, text]) => [file.replace(/^\.\//, '../lib/'), text])
      .filter(([file]) => !TEXT_ONLY_FILES.some((f) => file.endsWith(f)))
      .filter(([, text]) => GLYPHS.test(code(text)))
      .map(([file]) => file);
    expect(found).toEqual([]);
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it('leave out a missing part with its separator', () => {
    expect(parts('2024', null, '', undefined, false, 'Drama')).toEqual(['2024', 'Drama']);
    expect(parts(0, 'x')).toEqual(['0', 'x']);
    expect(plainLine(['S01E04', null, '29:40 left'])).toBe('S01E04 · 29:40 left');
    expect(plainLine([null, 'only'])).toBe('only');
    expect(plainLine([])).toBe('');
  });
});
