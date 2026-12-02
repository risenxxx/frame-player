import { describe, expect, it } from 'vitest';
import { SUN_DEFAULT, SUN_LEVELS, sunArg, sunPicture } from './demo-sun';

describe("the backdrop's level", () => {
  it('is the default when the switch is unset or not understood', () => {
    const base = sunArg('');
    expect(sunArg(undefined)).toEqual(base);
    expect(sunArg('sharpest')).toEqual(base);
    expect(base).toMatchObject({ width: 1280, height: 720, fps: 30, opts: '', ...SUN_LEVELS[SUN_DEFAULT] });
  });

  it('takes a level by name', () => {
    expect(sunArg('source').shader).toBe('onboarding-sun.glsl');
    expect(sunArg(' Detail ').shader).toBe('onboarding-sun-detail.glsl');
    expect(sunArg('1080')).toMatchObject({ width: 1920, height: 1080, shader: 'onboarding-sun.glsl' });
  });

  it('takes a size, a rate, a shader and shader options after it', () => {
    const sun = sunArg('source,size=2560x1440,fps=60,sun_freeze=20,sun_glow=0.5');
    expect(sun).toMatchObject({ width: 2560, height: 1440, fps: 60, opts: 'sun_freeze=20,sun_glow=0.5' });
    expect(sunArg('shader=/tmp/x.glsl').shader).toBe('/tmp/x.glsl');
  });

  it('ignores what could break the source or the option list', () => {
    const sun = sunArg('size=0x0,fps=1000,sun_x=1;rm,other=3,sun_glow=abc');
    expect(sun).toMatchObject({ width: 1280, height: 720, fps: 30, opts: '' });
  });

  it('names an endless black picture of that size and rate', () => {
    expect(sunPicture(sunArg('1080,fps=60'))).toBe('color=c=black:s=1920x1080:r=60');
  });
});
