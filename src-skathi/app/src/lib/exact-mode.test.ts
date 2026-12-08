import { describe, expect, it } from 'vitest';

import { AUTO_OFF, EXACT_MODE_DEFAULT, isAutoOff, parseExactLimit, parseExactPrefs } from './exact-mode';

describe('parseExactPrefs', () => {
  it('migrates the old switch: on becomes Always, off or nothing the default, Off', () => {
    expect(EXACT_MODE_DEFAULT).toBe('off');
    expect(parseExactPrefs(JSON.stringify({ exact: true }))).toBe('always');
    expect(parseExactPrefs(JSON.stringify({ exact: false }))).toBe('off');
    expect(parseExactPrefs(null)).toBe('off');
    expect(parseExactPrefs('')).toBe('off');
  });

  it('keeps a stored Auto: only a choice or a tuned limit ever wrote one', () => {
    expect(parseExactPrefs(JSON.stringify({ mode: 'auto', limitMs: 200 }))).toBe('auto');
  });

  it('reads the three-way choice, which wins over a leftover switch', () => {
    expect(parseExactPrefs(JSON.stringify({ mode: 'off' }))).toBe('off');
    expect(parseExactPrefs(JSON.stringify({ mode: 'always' }))).toBe('always');
    expect(parseExactPrefs(JSON.stringify({ mode: 'auto', exact: true }))).toBe('auto');
  });

  it('takes anything unreadable for the default', () => {
    expect(parseExactPrefs('{"mode":')).toBe('off');
    expect(parseExactPrefs(JSON.stringify({ mode: 'sometimes' }))).toBe('off');
    expect(parseExactPrefs('null')).toBe('off');
    expect(parseExactPrefs(JSON.stringify({ exact: 'yes' }))).toBe('off');
  });
});

describe('isAutoOff', () => {
  it("tells Auto's verdict from a failure", () => {
    expect(isAutoOff(new Error(AUTO_OFF))).toBe(true);
    expect(isAutoOff(`thumbs.previewFrame: ${AUTO_OFF}`)).toBe(true);
    expect(isAutoOff(new Error('the preview core opens local files only'))).toBe(false);
  });
});

describe('parseExactLimit', () => {
  it('defaults to 200 ms and holds a stored value to the range and the step', () => {
    expect(parseExactLimit(null)).toBe(200);
    expect(parseExactLimit(JSON.stringify({ mode: 'auto' }))).toBe(200);
    expect(parseExactLimit(JSON.stringify({ limitMs: 400 }))).toBe(400);
    expect(parseExactLimit(JSON.stringify({ limitMs: 20 }))).toBe(100);
    expect(parseExactLimit(JSON.stringify({ limitMs: 9000 }))).toBe(1000);
    expect(parseExactLimit(JSON.stringify({ limitMs: 260 }))).toBe(250);
    expect(parseExactLimit(JSON.stringify({ limitMs: 'fast' }))).toBe(200);
    expect(parseExactLimit('{"limitMs":')).toBe(200);
  });
});
