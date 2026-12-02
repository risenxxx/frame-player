import { describe, expect, it } from 'vitest';

// Digits are proportional in version 2 (decided 2026-12-02: the even ones look bad in the face it has).
// A readout that must not move its neighbours gets a width, not a feature: `timeEm` (format.ts).
const sources = import.meta.glob(['../**/*.svelte', '../**/*.css'], { query: '?raw', import: 'default', eager: true });

describe('digits', () => {
  it('are never tabular', () => {
    const bad = Object.entries(sources as Record<string, string>)
      .filter(([, text]) => /tabular-nums|["']tnum["']|slashed-zero/.test(text))
      .map(([file]) => file);
    expect(bad).toEqual([]);
    expect(Object.keys(sources).length).toBeGreaterThan(50);
  });
});
