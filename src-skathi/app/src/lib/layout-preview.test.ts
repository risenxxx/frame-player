import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HIDE_MS, PreviewHover, SHOW_MS } from './layout-preview';

let seen: (string | null)[] = [];
let p: PreviewHover<string>;

beforeEach(() => {
  vi.useFakeTimers();
  seen = [];
  p = new PreviewHover<string>((v) => seen.push(v), {
    set: (f, ms) => setTimeout(f, ms) as unknown as number,
    clear: (id) => clearTimeout(id),
  });
});
afterEach(() => vi.useRealTimers());

it('a pointer passing by shows nothing; one that rests shows the picture', () => {
  p.enter('center');
  vi.advanceTimersByTime(SHOW_MS - 1);
  p.leave();
  vi.advanceTimersByTime(1000);
  expect(seen).toEqual([]);
  p.enter('columns');
  vi.advanceTimersByTime(SHOW_MS);
  expect(seen).toEqual(['columns']);
});

it('from one card to the next at once, and away after the pointer left', () => {
  p.enter('center');
  vi.advanceTimersByTime(SHOW_MS);
  p.enter('classic');
  expect(p.shown).toBe('classic');
  p.leave();
  vi.advanceTimersByTime(HIDE_MS - 1);
  expect(p.shown).toBe('classic');
  // Back on a card before it went: it stays.
  p.enter('classic');
  vi.advanceTimersByTime(HIDE_MS);
  expect(p.shown).toBe('classic');
  p.leave();
  vi.advanceTimersByTime(HIDE_MS);
  expect(seen).toEqual(['center', 'classic', null]);
});

it('the keyboard shows it at once, and Escape takes it away', () => {
  p.focus('columns');
  expect(p.shown).toBe('columns');
  expect(p.escape()).toBe(true);
  expect(p.shown).toBe(null);
  expect(p.escape()).toBe(false);
});
