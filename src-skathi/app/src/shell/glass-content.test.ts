import { describe, expect, it } from 'vitest';
import { CONTENT_ALL, GLASS_BASE, contentArgs, isolateArg, qualityArg, withIsolate } from './glass-content';

const bar = { left: 100, top: 600 };

describe('contentArgs', () => {
  it('covers the whole bar before mpv reports a size', () => {
    expect(contentArgs(null, bar, { width: 1280, height: 720 })).toBe(CONTENT_ALL);
    expect(contentArgs({ w: 0, h: 0, ml: 0, mr: 0, mt: 0, mb: 0 }, bar, { width: 1280, height: 720 })).toBe(CONTENT_ALL);
  });

  it('puts the picture in bar coordinates, scaled from device pixels to CSS px', () => {
    // A 2x display: osd 2560x1440, a 2.39:1 picture letterboxed by 184 device px top and bottom.
    const osd = { w: 2560, h: 1440, ml: 0, mr: 0, mt: 184, mb: 184 };
    expect(contentArgs(osd, bar, { width: 1280, height: 720 })).toBe('-100.0px, -508.0px, 1180.0px, 28.0px');
  });

  it('covers the whole bar while the margins are for another window shape (mid-resize)', () => {
    const osd = { w: 1600, h: 1200, ml: 0, mr: 0, mt: 150, mb: 150 };
    expect(contentArgs(osd, bar, { width: 742, height: 417 })).toBe(CONTENT_ALL);
  });

  it('takes negative margins (zoomed in past the window) as a rectangle larger than the window', () => {
    const osd = { w: 1280, h: 720, ml: -320, mr: -320, mt: -180, mb: -180 };
    expect(contentArgs(osd, { left: 0, top: 0 }, { width: 1280, height: 720 })).toBe('-320.0px, -180.0px, 1600.0px, 900.0px');
  });
});

describe('the isolate argument', () => {
  it('is 2 unless the switch says 0 or 1', () => {
    expect(['', '0', '1', '2', '3', 'on'].map(isolateArg)).toEqual(['2', '0', '1', '2', '2', '2']);
  });

  it('is given a place in an effect string written before it existed', () => {
    const old = 'liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, @content)';
    expect(withIsolate(old)).toBe(GLASS_BASE);
    const spelled = old.replace('@content', CONTENT_ALL);
    expect(withIsolate(spelled)).toBe(`${spelled.slice(0, -1)}, @isolate)`);
  });

  it('leaves a complete string and any other effect as they are', () => {
    expect(withIsolate(GLASS_BASE)).toBe(GLASS_BASE);
    expect(withIsolate('liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, @content, 2)')).toBe(
      'liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, @content, 2)',
    );
    expect(withIsolate('liquid-clear(12px)')).toBe('liquid-clear(12px)');
  });
});

describe('the quality tier', () => {
  it('is fixed for a run only by the switch, and Skathi\'s otherwise', () => {
    expect(['', 'auto', 'full', 'reduced', 'minimal', 'low'].map(qualityArg)).toEqual(['auto', 'auto', 'full', 'reduced', 'minimal', 'auto']);
  });
});
