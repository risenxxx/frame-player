import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { findNotices, parseNotices } from './notices';

const all = parseNotices(readFileSync(new URL('../../../THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8'));
const by = (name: string) => all.find((n) => n.name === name);

describe('the notices, as entries', () => {
  it('gives every component of the table its own text', () => {
    const components = all.filter((n) => n.kind === 'component');
    expect(components.length).toBeGreaterThan(40);
    expect(components.filter((n) => !n.text).map((n) => n.name)).toEqual([]);
    expect(by('mpv')?.license).toBe('LGPL-2.1-or-later');
    expect(by('mpv')?.text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
  });

  it('gives a package the texts its license names', () => {
    expect(by('svelte')?.text).toContain('MIT');
    const packages = all.filter((n) => n.kind === 'package');
    expect(packages.length).toBeGreaterThan(500);
    expect(packages.filter((n) => !n.text).map((n) => `${n.name} ${n.license}`)).toEqual([]);
  });

  it('keeps the chapters whole, the license of the player itself among them', () => {
    expect(by("Frame Player's own license")?.text.length).toBeGreaterThan(20000);
    expect(by('Windows')?.text).toContain('libmpv-2.dll');
    expect(all[0].text).not.toContain('```');
  });

  it('has an id for each', () => {
    expect(new Set(all.map((n) => n.id)).size).toBe(all.length);
  });

  it('does not take a heading inside a fenced text for a section', () => {
    const made = parseNotices('# T\n\n## Contents\n\n## License texts\n\n### a\n\n```\n## not one\n```\n');
    expect(made.some((n) => n.name === 'not one')).toBe(false);
  });

  it('finds by name first, then by license', () => {
    expect(findNotices(all, '  MPV ', 20)[0].name).toBe('mpv');
    expect(findNotices(all, 'ISC', 20).some((n) => n.name === 'libass')).toBe(true);
    expect(findNotices(all, 'zzzz', 20)).toEqual([]);
    expect(findNotices(all, 'a', 12)).toHaveLength(12);
    expect(findNotices(all, '', 12).some((n) => n.name === 'anyhow')).toBe(false);
  });
});
