import { describe, expect, it } from 'vitest';

import { clickAction, doubleInForce, doubleOffered, migrateVideoClick, readClicks } from './video-click';

describe('migrateVideoClick', () => {
  it('keeps what each old value did, except "Nothing", which now does nothing', () => {
    expect(migrateVideoClick('both')).toEqual({ one: 'pause', two: 'fullscreen' });
    expect(migrateVideoClick('pause')).toEqual({ one: 'pause', two: 'none' });
    expect(migrateVideoClick('fullscreen')).toEqual({ one: 'none', two: 'none' });
    expect(migrateVideoClick(undefined)).toEqual({ one: 'pause', two: 'fullscreen' });
    expect(migrateVideoClick('junk')).toEqual({ one: 'pause', two: 'fullscreen' });
  });
});

describe('readClicks', () => {
  it('takes the stored pair over the old value', () => {
    expect(readClicks({ clickOne: 'fullscreen', clickTwo: 'none', videoClick: 'both' })).toEqual({ one: 'fullscreen', two: 'none' });
  });
  it('moves the old value over when there is no pair', () => {
    expect(readClicks({ videoClick: 'pause' })).toEqual({ one: 'pause', two: 'none' });
    expect(readClicks({})).toEqual({ one: 'pause', two: 'fullscreen' });
  });
  it('fills a broken half from the old value', () => {
    expect(readClicks({ clickOne: 'nope', clickTwo: 'none', videoClick: 'fullscreen' })).toEqual({ one: 'none', two: 'none' });
  });
});

describe('the double click', () => {
  it('cannot be fullscreen beside a click that is', () => {
    expect(doubleOffered('fullscreen', 'fullscreen')).toBe(false);
    expect(doubleOffered('fullscreen', 'none')).toBe(true);
    expect(doubleInForce({ one: 'fullscreen', two: 'fullscreen' })).toBe('none');
    expect(doubleInForce({ one: 'pause', two: 'fullscreen' })).toBe('fullscreen');
    expect(doubleInForce({ one: 'none', two: 'fullscreen' })).toBe('fullscreen');
  });
});

describe('clickAction', () => {
  it('pauses at every click, so a double click undoes its own pause', () => {
    const c = { one: 'pause', two: 'fullscreen' } as const;
    expect(clickAction(c, 1)).toBe('pause');
    expect(clickAction(c, 2)).toBe('pause');
  });
  it('goes fullscreen once for a double click', () => {
    const c = { one: 'fullscreen', two: 'none' } as const;
    expect(clickAction(c, 1)).toBe('fullscreen');
    expect(clickAction(c, 2)).toBe('none');
  });
  it('does nothing when the click is nothing', () => {
    expect(clickAction({ one: 'none', two: 'none' }, 1)).toBe('none');
  });
});
