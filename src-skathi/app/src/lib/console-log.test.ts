/** The ResizeObserver loop note is counted, not logged; anything else uncaught is logged. */

import { describe, expect, it } from 'vitest';

import { isResizeLoop } from './console-log';

describe('isResizeLoop', () => {
  it('is exactly the engine note', () => {
    expect(isResizeLoop('ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(isResizeLoop('ResizeObserver loop limit exceeded')).toBe(false);
    expect(isResizeLoop('TypeError: x is undefined')).toBe(false);
    expect(isResizeLoop(undefined)).toBe(false);
  });
});
