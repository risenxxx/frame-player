import { describe, expect, it } from 'vitest';
import { seekRangesArg } from './seek-ranges';

describe('the seekbar ranges switch', () => {
  it('is fill unless the switch names another candidate', () => {
    expect(['', 'fill', 'fill-always', 'edge', 'line', 'thin', '1'].map(seekRangesArg)).toEqual([
      'fill',
      'fill',
      'fill-always',
      'edge',
      'line',
      'fill',
      'fill',
    ]);
  });
});
