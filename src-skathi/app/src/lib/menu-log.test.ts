import { afterEach, describe, expect, it, vi } from 'vitest';

import { setVerboseConsole } from './console-log';
import { describeCauses, firstMenuOfSession, menuLog, rowId } from './menu-log';
import { redact } from './redact';

afterEach(() => {
  setVerboseConsole(false);
  vi.restoreAllMocks();
});

describe('menu-log', () => {
  it('names a row by its level, place and glyph, never its label', () => {
    expect(rowId('top', 9, 'gear')).toBe('top#9:gear');
    expect(rowId('picture', 3, null)).toBe('picture#3');
  });

  it('lists the causes seen in the last second, nearest first', () => {
    const seen = new Map([
      ['blur', 900],
      ['escape', 990],
      ['press outside', -500],
    ]);
    expect(describeCauses(seen, 1000)).toBe('escape 10ms, blur 100ms');
    expect(describeCauses(new Map(), 1000)).toBe('none seen');
    // In the future (a clock that went back) or too long ago: not a cause.
    expect(describeCauses(new Map([['blur', 1200]]), 1000)).toBe('none seen');
  });

  it('writes nothing with the verbose log off', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    menuLog('level top shown in its own window');
    expect(info).not.toHaveBeenCalled();
    setVerboseConsole(true);
    menuLog('level top shown in its own window');
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\d\d:\d\d:\d\d\.\d{3} \[menu\] page level top shown in its own window$/));
  });

  it('says the session facts once', () => {
    expect(firstMenuOfSession()).toBe(true);
    expect(firstMenuOfSession()).toBe(false);
  });

  it('passes the redaction as written: its lines carry no path or name to take out', () => {
    const lines = [
      '12:00:00.000 [info] 12:00:00.000 [menu] page close: row chosen top#9:gear',
      '12:00:00.000 [info] 12:00:00.000 [menu] page close: the engine closed it (page saw: press in a level 12ms)',
      '12:00:00.000 [menu] DEBUG host press left down for menu0 at 40,120 clicks=1 (keywin=player active=1)',
      '12:00:00.000 [menu] DEBUG host app resigned active (frontmost now com.apple.finder)',
      '12:00:00.000 [menu] DEBUG host menu open (active=1 keywin=player mainwin=player player=window wlevel=0 screens=2 levels=1)',
    ].join('\n');
    expect(redact(lines).text).toBe(lines);
  });
});
