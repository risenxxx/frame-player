import { describe, expect, it } from 'vitest';

import { closingCreditsStart } from './closing-credits';

describe('closingCreditsStart', () => {
  it('is null when nothing is known', () => {
    expect(closingCreditsStart([], 1400, null)).toBeNull();
  });

  it('takes a credits chapter in the second half', () => {
    const chapters = [
      { time: 0, credits: false },
      { time: 1300, credits: true },
    ];
    expect(closingCreditsStart(chapters, 1400, null)).toBe(1300);
  });

  it('ignores a credits chapter in the first half', () => {
    expect(closingCreditsStart([{ time: 60, credits: true }], 1400, null)).toBeNull();
  });

  it('takes found credits, and the earlier of the two', () => {
    expect(closingCreditsStart([], 1400, 1290)).toBe(1290);
    expect(closingCreditsStart([{ time: 1300, credits: true }], 1400, 1320)).toBe(1300);
    expect(closingCreditsStart([{ time: 1300, credits: true }], 1400, 1250)).toBe(1250);
  });
});
