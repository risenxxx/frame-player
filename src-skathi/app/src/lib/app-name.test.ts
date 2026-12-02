import { describe, expect, it } from 'vitest';

import { isBeta } from './app-name';

describe('isBeta', () => {
  it('takes the tag from the version alone', () => {
    expect(isBeta('2.0.0-beta.1')).toBe(true);
    expect(isBeta('2.0.0')).toBe(false);
    expect(isBeta('')).toBe(false);
  });
});
