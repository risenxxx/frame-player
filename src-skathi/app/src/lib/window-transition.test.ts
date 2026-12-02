import { describe, expect, it } from 'vitest';
import { barsReturn } from './window-transition';

const film = { showcase: false, startScreen: false, never: false };

describe('barsReturn', () => {
  it('leaves a film bare in both directions', () => {
    expect(barsReturn(false, film)).toBe(false);
    expect(barsReturn(true, film)).toBe(false);
  });

  it('gives them back on the way out to a viewer who set them never to hide', () => {
    expect(barsReturn(true, { ...film, never: true })).toBe(true);
    expect(barsReturn(false, { ...film, never: true })).toBe(false);
  });

  it('brings the start screen its title bar back on the way out only', () => {
    expect(barsReturn(true, { ...film, startScreen: true })).toBe(true);
    expect(barsReturn(false, { ...film, startScreen: true })).toBe(false);
  });

  it('brings them back both ways while they are the thing on show', () => {
    expect(barsReturn(false, { ...film, showcase: true })).toBe(true);
    expect(barsReturn(true, { ...film, showcase: true })).toBe(true);
  });
});
