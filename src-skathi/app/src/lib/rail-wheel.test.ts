import { expect, it } from 'vitest';

import { RAIL_GESTURE_GAP_MS, RailWheel } from './wheel';

it('a swipe across that begins with a little more up than across is across, and keeps what it travelled', () => {
  const w = new RailWheel();
  expect(w.route(0, 0, 0)).toEqual({ way: null, by: 0 });
  // The driven swipe of FPUI_GLASS_SEQ's `hptr:swipe2`: up first, then across.
  expect(w.route(-4, 6, 8)).toEqual({ way: null, by: 0 });
  expect(w.route(-12, 11, 16)).toEqual({ way: null, by: 0 });
  // A clear event: decided across, and the 44 travelled across handed over.
  expect(w.route(-28, 3, 24)).toEqual({ way: 'across', by: -44 });
  // Up-and-down later on, the momentum's tail included, moves nothing.
  expect(w.route(0, 2, 32)).toEqual({ way: 'across', by: 0 });
  expect(w.route(-1, 3, 40)).toEqual({ way: 'across', by: -1 });
});

it('a mouse wheel notch is down at once, a small one too', () => {
  expect(new RailWheel().route(0, 100, 0)).toEqual({ way: 'down', by: 100 });
  expect(new RailWheel().route(0, -4, 0)).toEqual({ way: 'down', by: -4 });
});

it('a gesture without a clear event is decided by what it travelled', () => {
  const w = new RailWheel();
  expect(w.route(-10, 8, 0).way).toBe(null);
  expect(w.route(-10, 8, 8).way).toBe(null);
  expect(w.route(-5, 3, 16)).toEqual({ way: 'across', by: -25 });
});

it('a pause longer than the gap starts another gesture', () => {
  const w = new RailWheel();
  expect(w.route(-30, 0, 0).way).toBe('across');
  expect(w.route(0, 30, RAIL_GESTURE_GAP_MS + 1)).toEqual({ way: 'down', by: 30 });
  expect(w.route(-12, 0, RAIL_GESTURE_GAP_MS + 9)).toEqual({ way: 'down', by: 0 });
});
