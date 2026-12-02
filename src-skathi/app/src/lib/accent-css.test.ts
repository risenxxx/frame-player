import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { ACCENTS, DEFAULT_ACCENT, tokens } from './accent';

it('the default accent is what the sheet has before anything runs', () => {
  const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  const root = css.slice(css.indexOf(':root {'));
  for (const [name, value] of Object.entries(tokens(ACCENTS[DEFAULT_ACCENT]))) {
    expect(root.match(new RegExp(`\\s${name}: ([^;]+);`))?.[1], name).toBe(value);
  }
});
