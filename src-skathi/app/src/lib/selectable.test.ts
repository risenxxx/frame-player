/** Every text a component makes selectable carries `data-selectable`, which `dropStraySelection` asks. */

import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('data-selectable', () => {
  it('marks every element a rule makes `user-select: text`', () => {
    const dir = new URL('./components/', import.meta.url);
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.svelte'));
    const found: string[] = [];
    const missing: string[] = [];
    for (const f of files) {
      const src = readFileSync(new URL(f, dir), 'utf8');
      for (const m of src.matchAll(/\.([\w-]+)\s*\{[^}]*user-select:\s*text/g)) {
        found.push(m[1]);
        const marked = new RegExp(`class="[^"]*\\b${m[1]}\\b[^"]*"[^>]*data-selectable`);
        if (!marked.test(src)) missing.push(`${f}: .${m[1]}`);
      }
    }
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(missing).toEqual([]);
  });
});
