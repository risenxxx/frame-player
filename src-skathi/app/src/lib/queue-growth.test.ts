import { describe, expect, it } from 'vitest';

import { queueInserts } from './queue-growth';

const fresh = (...paths: string[]) => (p: string) => paths.includes(p);

describe('queueInserts', () => {
  it('appends episodes that arrive after the last one queued', () => {
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3', '/s/e4'], ['/s/e1', '/s/e2'], fresh('/s/e3', '/s/e4'))).toEqual([
      { path: '/s/e3', at: null },
      { path: '/s/e4', at: null },
    ]);
  });

  it('puts one that sorts between queued entries in its place', () => {
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3'], ['/s/e1', '/s/e3'], fresh('/s/e2'))).toEqual([
      { path: '/s/e2', at: 1 },
    ]);
  });

  it('counts the inserts before each one', () => {
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3', '/s/e4'], ['/s/e3', '/s/e4'], fresh('/s/e1', '/s/e2'))).toEqual([
      { path: '/s/e1', at: 0 },
      { path: '/s/e2', at: 1 },
    ]);
  });

  it('leaves out a file that was there before and is not queued', () => {
    // e2 was removed from the queue by the viewer; only e4 is new.
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3', '/s/e4'], ['/s/e1', '/s/e3'], fresh('/s/e4'))).toEqual([
      { path: '/s/e4', at: null },
    ]);
  });

  it('does not queue a file twice, whatever its separators', () => {
    expect(queueInserts(['E:\\s\\e1', 'E:\\s\\e2'], ['E:/s/e1', 'E:/s/e2'], fresh('E:\\s\\e2'))).toEqual([]);
  });

  it('places by the folder order, not the queue order', () => {
    // The viewer moved e3 to the front; e4 still goes in front of the first
    // queued entry after it in the folder, which is none: the end.
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3', '/s/e4'], ['/s/e3', '/s/e1', '/s/e2'], fresh('/s/e4'))).toEqual([
      { path: '/s/e4', at: null },
    ]);
  });

  it('plans no more than the queue has room for', () => {
    expect(queueInserts(['/s/e1', '/s/e2', '/s/e3'], ['/s/e1'], fresh('/s/e2', '/s/e3'), 1)).toEqual([
      { path: '/s/e2', at: null },
    ]);
    expect(queueInserts(['/s/e1', '/s/e2'], ['/s/e1'], fresh('/s/e2'), 0)).toEqual([]);
  });
});
