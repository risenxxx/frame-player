import { describe, expect, it } from 'vitest';

import { ROW_BREATH, centerDrift, rightFolds, sliderFolds, type RowFit } from './bar-fit';

/// The panel bar's row as measured: 42px buttons, a 46px play, the slider's
/// 104px (90 of bar, 8 of margins, one 6px gap), a speed button.
const PANEL = { center: 142, left: 194, slider: 104, folded: 94 };

const fit = (avail: number, over: Partial<RowFit> = {}): RowFit => ({
  avail,
  center: PANEL.center,
  left: PANEL.left,
  right: PANEL.folded,
  transport: 'center',
  lead: 0,
  ...over,
});

describe('centerDrift', () => {
  it('is nothing while both sides fit their half', () => {
    expect(centerDrift(748, 142, 194, 302)).toBe(0);
    expect(centerDrift(530, 142, 194, 94)).toBe(0);
  });

  it('is the measured 6.5px to the right in a 569px window', () => {
    expect(centerDrift(517, 142, 194, 94)).toBe(6.5);
  });

  it('is the measured 49px to the left under an unfolded right cluster', () => {
    expect(centerDrift(648, 142, 194, 302)).toBe(-49);
  });

  it('grows by half of every pixel the row loses', () => {
    expect(centerDrift(428, 142, 194, 94)).toBe(51);
  });
});

describe('rightFolds', () => {
  it('folds exactly where the full cluster would move the transport', () => {
    expect(rightFolds(746, 142, 302)).toBe(false);
    expect(rightFolds(745, 142, 302)).toBe(true);
    expect(centerDrift(746, 142, 194, 302)).toBe(0);
    expect(centerDrift(745, 142, 194, 302)).toBeLessThan(0);
  });

  it('says nothing before the row is measured', () => {
    expect(rightFolds(0, 0, 0)).toBe(false);
    expect(rightFolds(600, 142, 0)).toBe(false);
  });
});

describe('sliderFolds, transport in the middle', () => {
  it('switches exactly where the left cluster would move the transport', () => {
    expect(sliderFolds(fit(530))).toBe(false);
    expect(sliderFolds(fit(529))).toBe(true);
    expect(centerDrift(530, PANEL.center, PANEL.left, PANEL.folded)).toBe(0);
    expect(centerDrift(529, PANEL.center, PANEL.left, PANEL.folded)).toBeGreaterThan(0);
  });

  it('leaves the transport centred once the slider is out of the row', () => {
    for (let avail = 529; avail >= 428; avail--) {
      expect(sliderFolds(fit(avail))).toBe(true);
      expect(centerDrift(avail, PANEL.center, PANEL.left - PANEL.slider, PANEL.folded)).toBe(0);
    }
  });

  it('does not depend on the right cluster: that side has its own fold', () => {
    expect(sliderFolds(fit(600, { right: 302 }))).toBe(false);
    expect(sliderFolds(fit(529, { right: 0 }))).toBe(true);
  });

  it('follows a wider left cluster: a longer speed readout, the leveling mark', () => {
    expect(sliderFolds(fit(540, { left: 194 }))).toBe(false);
    expect(sliderFolds(fit(540, { left: 194 + 12 }))).toBe(true);
    expect(sliderFolds(fit(590, { left: 194 + 34 }))).toBe(true);
  });

  it('gives one answer for one width, whichever state it is asked in', () => {
    // `left` is the cluster with the slider in it either way, so the answer
    // cannot flip back once it has acted.
    const widths = [400, 480, 529, 530, 531, 600, 800];
    expect(widths.map((w) => sliderFolds(fit(w)))).toEqual(widths.map((w) => sliderFolds(fit(w))));
    expect(widths.map((w) => sliderFolds(fit(w)))).toEqual([true, true, true, false, false, false, false]);
  });

  it('says nothing before the row is measured', () => {
    expect(sliderFolds(fit(0))).toBe(false);
    expect(sliderFolds(fit(400, { left: 0 }))).toBe(false);
  });
});

describe('sliderFolds, transport first', () => {
  const first = (avail: number, over: Partial<RowFit> = {}) => fit(avail, { transport: 'left', lead: 14, ...over });

  it('keeps the slider while the left cluster clears the right one', () => {
    const need = PANEL.center + 14 + PANEL.left + ROW_BREATH + PANEL.folded;
    expect(need).toBe(458);
    expect(sliderFolds(first(458))).toBe(false);
    expect(sliderFolds(first(457))).toBe(true);
  });

  it('keeps it far longer than a centred transport does', () => {
    expect(sliderFolds(fit(500))).toBe(true);
    expect(sliderFolds(first(500))).toBe(false);
  });

  it('counts the right cluster as drawn', () => {
    expect(sliderFolds(first(600, { right: 302 }))).toBe(true);
    expect(sliderFolds(first(666, { right: 302 }))).toBe(false);
  });
});
