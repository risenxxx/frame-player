/**
 * A remembered stand-in is skipped and the site is asked instead; a real title
 * taken for a stand-in is thrown away and the bar keeps the video id.
 */

import { describe, expect, it } from 'vitest';

import { isStandInTitle } from './stand-in-title';

describe('isStandInTitle', () => {
  const name = 'watch?v=abc123';

  it('takes the file name, with this or another query, for a stand-in', () => {
    expect(isStandInTitle('watch?v=abc123', name)).toBe(true);
    expect(isStandInTitle('watch?v=abc123&si=x', name)).toBe(true);
    expect(isStandInTitle('watch#t=30', name)).toBe(true);
    expect(isStandInTitle('watch?v=abc123#t=30', name)).toBe(true);
    expect(isStandInTitle('watch', name)).toBe(true);
  });

  it('keeps a real title that begins with the file name', () => {
    expect(isStandInTitle('watch? A documentary', name)).toBe(false);
    expect(isStandInTitle('watch?Why', name)).toBe(false);
    expect(isStandInTitle('watch?', name)).toBe(false);
    expect(isStandInTitle('watch me', name)).toBe(false);
    expect(isStandInTitle('watchmen', name)).toBe(false);
    expect(isStandInTitle('A documentary', name)).toBe(false);
  });

  it('calls nothing a stand-in without a file name', () => {
    expect(isStandInTitle('watch', null)).toBe(false);
    expect(isStandInTitle('watch', '')).toBe(false);
  });

  it('answers a long run of "=" after the name at once, not by backtracking', () => {
    const started = performance.now();
    expect(isStandInTitle('clip.mkv?' + '='.repeat(50_000) + ' x', 'clip.mkv')).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
