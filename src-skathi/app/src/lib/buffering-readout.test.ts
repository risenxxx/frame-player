import { describe, expect, it } from 'vitest';

import { stallReadout, type StallFacts } from './buffering-readout';

const stalled: StallFacts = { stalled: true, hasFile: true, opening: false, stream: true, percent: 40, speed: 2_000_000 };

describe('stallReadout', () => {
  it('reports the refill and the rate while a stream is stalled mid-film', () => {
    expect(stallReadout(stalled)).toEqual({ percent: 40, progress: 0.4, speed: 2_000_000 });
  });

  it('says nothing while playing, without a file, or under the loading overlay', () => {
    expect(stallReadout({ ...stalled, stalled: false })).toBeNull();
    expect(stallReadout({ ...stalled, hasFile: false })).toBeNull();
    expect(stallReadout({ ...stalled, opening: true })).toBeNull();
  });

  it('leaves a torrent or a local file to their own readouts', () => {
    expect(stallReadout({ ...stalled, stream: false })).toBeNull();
  });

  it('gives no figure rather than a made-up one', () => {
    expect(stallReadout({ ...stalled, percent: null })).toEqual({ percent: null, progress: null, speed: 2_000_000 });
    // 100 over a stopped picture is a moment before mpv lets go, not a fill.
    expect(stallReadout({ ...stalled, percent: 100 })?.percent).toBeNull();
    expect(stallReadout({ ...stalled, percent: 12.6 })?.percent).toBe(13);
    expect(stallReadout({ ...stalled, percent: -3 })?.percent).toBe(0);
  });

  it('drops a rate of nothing', () => {
    expect(stallReadout({ ...stalled, speed: 0 })?.speed).toBeNull();
    expect(stallReadout({ ...stalled, speed: null })?.speed).toBeNull();
  });
});
