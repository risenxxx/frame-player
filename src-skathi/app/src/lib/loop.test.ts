/** An endless animation is a Web Animation its teardown cancels (`loop.ts` says why). */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fadeTo, loop, spin } from './loop';

function node() {
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  return { el: { animate } as unknown as Element, animate, cancel };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loop', () => {
  it('runs forever and is cancelled on teardown', () => {
    const { el, animate, cancel } = node();
    const teardown = spin(el);
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, timing] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions];
    expect(frames).toEqual([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }]);
    expect(timing).toMatchObject({ duration: 800, iterations: Infinity, easing: 'linear', direction: 'normal' });
    expect(cancel).not.toHaveBeenCalled();
    (teardown as () => void)();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('alternates a fade with the easing on each keyframe, as a CSS rule has it', () => {
    const { el, animate } = node();
    fadeTo(0.45, 1300)(el);
    const [frames, timing] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions];
    expect(frames).toEqual([
      { opacity: 1, easing: 'ease-in-out' },
      { opacity: 0.45, easing: 'ease-in-out' },
    ]);
    expect(timing).toMatchObject({ duration: 1300, direction: 'alternate' });
  });

  it('keeps a calm animation still under reduced motion, and a spinner turning', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
    const calm = node();
    loop([{ opacity: 0 }, { opacity: 1 }], { duration: 100, calm: true })(calm.el);
    expect(calm.animate).not.toHaveBeenCalled();
    const spinner = node();
    spin(spinner.el);
    expect(spinner.animate).toHaveBeenCalledTimes(1);
  });

  it('follows the reduced-motion preference while mounted, and lets go of it on teardown', () => {
    let listener: (() => void) | null = null;
    const query = {
      matches: false,
      addEventListener: (_: string, f: () => void) => (listener = f),
      removeEventListener: vi.fn(() => (listener = null)),
    };
    vi.stubGlobal('matchMedia', () => query);
    const { el, animate, cancel } = node();
    const teardown = loop([{ opacity: 0 }, { opacity: 1 }], { duration: 100, calm: true })(el) as () => void;
    expect(animate).toHaveBeenCalledTimes(1);
    query.matches = true;
    listener!();
    expect(cancel).toHaveBeenCalledTimes(1);
    query.matches = false;
    listener!();
    expect(animate).toHaveBeenCalledTimes(2);
    teardown();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(query.removeEventListener).toHaveBeenCalled();
    expect(listener).toBeNull();
  });

  it('does nothing where there are no Web Animations', () => {
    expect(spin({} as Element)).toBeUndefined();
  });
});
