import { describe, expect, it } from 'vitest';
import {
  available,
  followed,
  follows,
  migrate,
  parsePicks,
  resolve,
  serializePicks,
  splitLayout,
  withPick,
  withoutPick,
  type Picks,
} from './appearance';

describe('following', () => {
  it('with nothing picked: glass, a glass bar, the preview above the bar', () => {
    expect(resolve({})).toEqual({
      theme: 'glass',
      bar: 'glass',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
    });
  });

  it('the minimal theme takes the bar and the preview with it', () => {
    expect(resolve({ theme: 'minimal' })).toEqual({
      theme: 'minimal',
      bar: 'minimal',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
    });
  });

  it('the matte theme takes the bar; the preview stays above it', () => {
    expect(resolve({ theme: 'matte' })).toMatchObject({ bar: 'matte', preview: 'above' });
  });

  it('the preview is above the bar on every bar', () => {
    for (const bar of ['glass', 'matte', 'minimal'] as const) {
      for (const theme of ['glass', 'matte', 'minimal'] as const) expect(resolve({ theme, bar }).preview).toBe('above');
    }
  });
});

describe('a pick', () => {
  it('stays through every change of theme', () => {
    let picks: Picks = withPick({}, 'preview', 'near');
    for (const theme of ['matte', 'glass', 'glass'] as const) {
      picks = withPick(picks, 'theme', theme);
      expect(resolve(picks).preview).toBe('near');
    }
  });

  it('of a bar stays when the theme changes', () => {
    let picks: Picks = withPick({}, 'bar', 'matte');
    picks = withPick(picks, 'theme', 'minimal');
    expect(resolve(picks)).toMatchObject({ theme: 'minimal', bar: 'matte', preview: 'above' });
  });

  it('touches no other key', () => {
    const picks = withPick(withPick({}, 'theme', 'minimal'), 'transport', 'left');
    expect(picks).toEqual({ theme: 'minimal', transport: 'left' });
  });

  it('equal to what it would follow to is still a pick', () => {
    const picks = withPick({}, 'preview', 'near');
    expect(follows(picks, 'preview')).toBe(false);
    expect(resolve(withPick(picks, 'theme', 'minimal')).preview).toBe('above'); // not available, see below
  });
});

describe('what a bar cannot show', () => {
  it('the classic bar has the preview above only', () => {
    expect(available('preview', 'near', 'minimal', { panel: true })).toBe(false);
    expect(available('preview', 'above', 'minimal', { panel: true })).toBe(true);
    expect(resolve({ theme: 'minimal', preview: 'near' }).preview).toBe('above');
  });

  it('a pick it cannot show is kept and comes back with a bar that can', () => {
    let picks: Picks = { theme: 'minimal', preview: 'overlap', density: 'compact' };
    expect(resolve(picks)).toMatchObject({ preview: 'above', density: 'compact' });
    picks = withPick(picks, 'theme', 'glass');
    expect(resolve(picks)).toMatchObject({ preview: 'above', density: 'compact' });
    expect(resolve(withPick(picks, 'density', 'regular'))).toMatchObject({ preview: 'overlap', density: 'regular' });
  });

  it('a compact bar has no room for the preview over the edge, wherever the transport is', () => {
    expect(resolve({ preview: 'overlap', density: 'compact' }).preview).toBe('above');
    expect(resolve({ preview: 'overlap', density: 'compact', transport: 'left' }).preview).toBe('above');
    expect(resolve({ preview: 'overlap', transport: 'left' }).preview).toBe('overlap');
  });

  it('the transport and the density are two choices: all four pairs, under every bar', () => {
    for (const bar of ['glass', 'matte', 'minimal'] as const) {
      for (const transport of ['centered', 'left'] as const) {
        for (const density of ['regular', 'compact'] as const) {
          expect(available('transport', transport, bar, { panel: true })).toBe(true);
          expect(available('density', density, bar, { panel: true })).toBe(true);
          expect(resolve({ bar, transport, density })).toMatchObject({ bar, transport, density });
        }
      }
    }
  });

  it('picking one of the two leaves the other following', () => {
    const picks = withPick({}, 'density', 'compact');
    expect(follows(picks, 'transport')).toBe(true);
    expect(resolve(withPick(picks, 'transport', 'left'))).toMatchObject({ transport: 'left', density: 'compact' });
    expect(resolve(withoutPick(withPick(picks, 'transport', 'left'), 'density'))).toMatchObject({
      transport: 'left',
      density: 'regular',
    });
  });

  it('a host without a panel bar has one look', () => {
    const caps = { panel: false };
    expect(resolve({}, caps)).toEqual({
      theme: 'minimal',
      bar: 'minimal',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
    });
    expect(
      resolve({ theme: 'glass', bar: 'matte', preview: 'near', transport: 'left', density: 'compact' }, caps),
    ).toEqual({ theme: 'minimal', bar: 'minimal', preview: 'above', transport: 'centered', density: 'regular' });
  });
});

describe('reset', () => {
  it('returns a choice to following', () => {
    let picks: Picks = { theme: 'minimal', preview: 'above', bar: 'glass' };
    picks = withoutPick(picks, 'bar');
    expect(follows(picks, 'bar')).toBe(true);
    expect(resolve(picks).bar).toBe('minimal');
    expect(picks.preview).toBe('above');
  });

  it('`followed` says where a reset would land', () => {
    const picks: Picks = { theme: 'minimal', preview: 'above', bar: 'glass' };
    expect(followed(picks, 'bar')).toBe('minimal');
    expect(followed(picks, 'preview')).toBe('above');
    expect(followed(picks, 'theme')).toBe('glass');
  });
});

describe('storage', () => {
  it('only picks are written', () => {
    expect(serializePicks({})).toBe('{}');
    expect(JSON.parse(serializePicks({ preview: 'above' }))).toEqual({ preview: 'above' });
  });

  it('round-trips', () => {
    const picks: Picks = { theme: 'matte', transport: 'left', density: 'compact' };
    expect(parsePicks(serializePicks(picks))).toEqual(picks);
  });

  it('an unknown value or broken text is no pick', () => {
    expect(parsePicks('{"theme":"acrylic","preview":"inline","transport":"left","density":"dense"}')).toEqual({
      transport: 'left',
    });
    expect(parsePicks('not json')).toEqual({});
    expect(parsePicks(null)).toEqual({});
    expect(parsePicks('[1]')).toEqual({});
  });
});

describe('the one layout choice of the first builds', () => {
  it('compact becomes a compact bar, the transport still following', () => {
    expect(splitLayout('compact')).toEqual({ density: 'compact' });
    const picks = parsePicks('{"theme":"matte","layout":"compact"}');
    expect(picks).toEqual({ theme: 'matte', density: 'compact' });
    expect(resolve(picks)).toMatchObject({ transport: 'centered', density: 'compact' });
  });

  it('left and centered become picks of the transport', () => {
    expect(parsePicks('{"layout":"left"}')).toEqual({ transport: 'left' });
    expect(parsePicks('{"layout":"centered"}')).toEqual({ transport: 'centered' });
    expect(resolve(parsePicks('{"layout":"left"}'))).toMatchObject({ transport: 'left', density: 'regular' });
  });

  it('is written back in the new shape, and a key of the new shape beside it wins', () => {
    expect(JSON.parse(serializePicks(parsePicks('{"layout":"compact"}')))).toEqual({ density: 'compact' });
    expect(parsePicks('{"layout":"compact","density":"regular"}')).toEqual({ density: 'regular' });
    expect(parsePicks('{"layout":"left","transport":"centered"}')).toEqual({ transport: 'centered' });
  });

  it('anything else is no pick', () => {
    expect(splitLayout('dense')).toEqual({});
    expect(splitLayout(undefined)).toEqual({});
    expect(parsePicks('{"layout":3}')).toEqual({});
  });
});

describe('migration', () => {
  it('a profile on the defaults keeps following', () => {
    expect(migrate({})).toEqual({});
    expect(migrate({ preview: 'above' })).toEqual({});
  });

  it('a value that differs from the default becomes a pick', () => {
    const picks = migrate({ preview: 'near' });
    expect(picks).toEqual({ preview: 'near' });
    // and what the viewer sees is what they had
    expect(resolve(picks).preview).toBe('near');
  });

  it('what the viewer sees does not change, whatever they had', () => {
    for (const preview of ['above', 'near', 'overlap'] as const) {
      for (const transport of ['centered', 'left'] as const) {
        for (const density of ['regular', 'compact'] as const) {
          const seen = resolve(migrate({ preview, transport, density }));
          // A compact bar has no room for `overlap`: it steps back to the default.
          const shown = preview === 'overlap' && density === 'compact' ? 'above' : preview;
          expect(seen).toMatchObject({ theme: 'glass', bar: 'glass', preview: shown, transport, density });
        }
      }
    }
  });

  it('a value that is no longer one is no pick', () => {
    expect(migrate({ preview: 'inline' })).toEqual({});
  });

  it('on a host without a panel bar nothing is picked for it', () => {
    expect(migrate({ preview: 'above' }, { panel: false })).toEqual({});
  });
});
