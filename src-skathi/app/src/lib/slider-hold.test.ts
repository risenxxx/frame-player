import { describe, expect, it, vi } from 'vitest';

import { holdUntilRelease } from './slider-hold';

describe('slider hold', () => {
  for (const type of ['pointerup', 'pointercancel', 'blur'])
    it(`ends at the window's ${type}, once`, () => {
      const win = new EventTarget();
      const done = vi.fn();
      holdUntilRelease(win, done);
      expect(done).not.toHaveBeenCalled();
      win.dispatchEvent(new Event(type));
      win.dispatchEvent(new Event('pointerup'));
      win.dispatchEvent(new Event('blur'));
      expect(done).toHaveBeenCalledTimes(1);
    });

  it('is not ended by the pointer leaving the document', () => {
    const win = new EventTarget();
    const done = vi.fn();
    holdUntilRelease(win, done);
    win.dispatchEvent(new Event('mouseleave'));
    win.dispatchEvent(new Event('pointermove'));
    expect(done).not.toHaveBeenCalled();
  });

  it('lets go by hand once, and the window no longer reaches it after', () => {
    const win = new EventTarget();
    const done = vi.fn();
    const release = holdUntilRelease(win, done);
    release();
    release();
    win.dispatchEvent(new Event('pointerup'));
    expect(done).toHaveBeenCalledTimes(1);
  });
});
