import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// No viewport units in the page (KNOWN-ISSUES 75): Skathi parses every rule block that has one again at each
// change of the viewport and restyles the whole page for it, at every step of a live resize. The window's
// size is `var(--win-w)` / `var(--win-h)` (lib/window-size.ts), written once at a resize's release.
// The stylesheets are read from the disk: vitest hands a `.css` file to a test as an empty string.
const scripts = import.meta.glob(['../**/*.svelte', '../**/*.ts', '!../**/*.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const sheets = Object.fromEntries(
  Object.keys(import.meta.glob('../**/*.css')).map((f) => [f, readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')]),
);
const sources: Record<string, string> = { ...scripts, ...sheets };

/** The text without its comments, so a note may name the units. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const VIEWPORT_UNIT = /(?<![\w-])\d*\.?\d+(?:[sld]?v[wh]|[sld]?vmin|[sld]?vmax|v[ib])\b/;

describe('viewport units', () => {
  it('are caught in a value', () => {
    for (const v of ['100vw', 'calc(100vh - 4px)', '46vw', '0.5vmin', '100dvh', '12svw', '3vi']) expect(VIEWPORT_UNIT.test(v), v).toBe(true);
    for (const v of ['var(--win-w)', '100px', 'video', 'nvh', 'a-100vw-name', 'v1vh']) expect(VIEWPORT_UNIT.test(v), v).toBe(false);
  });

  it('are in no source of the page', () => {
    const bad = Object.entries(sources)
      .flatMap(([file, text]) =>
        code(text)
          .split('\n')
          .filter((line) => VIEWPORT_UNIT.test(line))
          .map((line) => `${file}: ${line.trim()}`),
      );
    expect(bad).toEqual([]);
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(sheets['../app.css']).toContain('--win-w');
  });
});

// No container query and no container unit but where the list below says (KNOWN-ISSUES 89): on the Skathi pin
// `06671c4e` one `container-type` or `@container` anywhere made every screen restyle the whole page at each step of a
// live resize. Since `9d8757e3` the size-only shortcut survives them (measured: onboarding's and the audio screen's
// resize no slower with AudioScreen's query back), but a new one is still measured before it joins the list.
const CONTAINER_ALLOWED = ['/components/AudioScreen.svelte'];
const CONTAINER = /@container\b|\bcontainer(?:-type|-name)?\s*:|(?<![\w-])\d*\.?\d+cq(?:w|h|i|b|min|max)\b/;

describe('container queries', () => {
  it('are caught', () => {
    for (const v of ['@container (max-width: 10px) {', 'container-type: size;', 'container: a / size;', 'width: 56cqh;', 'calc(100cqw - 4px)', '2cqmin'])
      expect(CONTAINER.test(v), v).toBe(true);
    for (const v of ['.container {', 'class="container"', 'var(--win-w)', 'containers', 'a-56cqh-name']) expect(CONTAINER.test(v), v).toBe(false);
  });

  it('are in no stylesheet of the page but the listed ones', () => {
    // The sheets: `.css` files and the `<style>` of each component (a script's `container` is a word, not a rule).
    const styles = Object.entries(sources).flatMap(([file, text]): [string, string][] =>
      file.endsWith('.css') ? [[file, text]] : file.endsWith('.svelte') ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => [file, m[1]]) : [],
    );
    expect(styles.length).toBeGreaterThan(50);
    const bad = styles.flatMap(([file, text]) =>
      CONTAINER_ALLOWED.some((f) => file.endsWith(f)) ? [] : code(text)
        .split('\n')
        .filter((line) => CONTAINER.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(bad).toEqual([]);
    // The list names files that still have one.
    for (const f of CONTAINER_ALLOWED) expect(styles.some(([file, text]) => file.endsWith(f) && CONTAINER.test(code(text))), f).toBe(true);
  });
});
