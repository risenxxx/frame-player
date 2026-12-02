import { describe, expect, it } from 'vitest';

import {
  ACCENTS,
  ACCENT_IDS,
  CARD,
  CONTROL,
  GLASS,
  DEFAULT_PICK,
  SHEET,
  SPARE_STATES,
  STATES,
  WHITE,
  accentFor,
  accentOf,
  accentOfHue,
  accentOfSystem,
  barGlyph,
  contrast,
  distance,
  isClear,
  oklch,
  parsePick,
  primaryStates,
  veiled,
  statesFor,
  systemColor,
  type Accent,
} from './accent';

const LEVELS = [0, 0.25, 0.5, 0.75, 1];
const OWN: [string, Accent][] = [];
for (let h = 0; h < 360; h++) for (const j of LEVELS) OWN.push([`${h}/${j}`, accentOfHue(h, j)]);
const SET: [string, Accent][] = ACCENT_IDS.map((id) => [id, ACCENTS[id]]);

/// Everything under its floor, named, so that a failure says which colour it is.
function under(list: [string, Accent][], least: number, of: (a: Accent) => number): string[] {
  return list.filter(([, a]) => of(a) < least).map(([name, a]) => `${name} ${of(a).toFixed(2)}`);
}

describe.each([['the set', SET], ['every hue at every level', OWN]] as const)('%s', (_, list) => {
  it('reads on its fill, at rest and under the pointer', () => {
    expect(under(list, 4.5, (a) => contrast(a.fill, a.on))).toEqual([]);
    expect(under(list, 4.5, (a) => contrast(a.hover, a.on))).toEqual([]);
  });
  it('reads as text on every surface', () => {
    expect(under(list, 4.5, (a) => Math.min(contrast(a.text, SHEET), contrast(a.text, CARD), contrast(a.text, CONTROL)))).toEqual([]);
  });
  it('is seen as a line and a glyph', () => {
    expect(under(list, 3, (a) => Math.min(contrast(a.line, SHEET), contrast(a.line, CARD)))).toEqual([]);
  });
  it('is seen as a glyph of the bar over a white picture, and is still a colour', () => {
    expect(under(list, 3, (a) => contrast(barGlyph(a), GLASS))).toEqual([]);
    expect(under(list.filter(([, a]) => a !== WHITE), 0.035, (a) => distance(barGlyph(a), '#e8e8ec'))).toEqual([]);
  });
  it('changes under the pointer', () => {
    expect(under(list, 0.03, (a) => distance(a.fill, a.hover))).toEqual([]);
  });
  it('is not taken for a state, nor a state for it', () => {
    for (const k of ['error', 'warn', 'ok'] as const) {
      // Between the yellow of the warning and its spare orange (hues 79 to 86) neither is at the full
      // distance; the farther one is, and the glyph and the word stay.
      expect(list.filter(([, a]) => !isClear(a, statesFor(a)[k], 0.78)).map(([n]) => `${n} ${k}`)).toEqual([]);
    }
  });
});

describe('the set', () => {
  it("is the rule's, but for the violet chosen by eye", () => {
    for (const id of ACCENT_IDS) {
      if (id !== 'violet') expect(accentOf(ACCENTS[id].fill), id).toEqual(ACCENTS[id]);
    }
  });
  it('keeps the id a stored orange was saved under, now the terracotta', () => {
    expect(accentFor(parsePick('{"choice":"orange","hue":150,"level":1}'), null).fill).toBe('#f97316');
  });
  it("has a fill that is seen without its text", () => {
    expect(under(SET, 3, (a) => contrast(a.fill, SHEET))).toEqual([]);
  });
  it('is told apart', () => {
    for (const a of ACCENT_IDS) {
      for (const b of ACCENT_IDS) if (a < b) expect(distance(ACCENTS[a].fill, ACCENTS[b].fill), `${a} ${b}`).toBeGreaterThan(0.06);
    }
  });
});

describe('the states', () => {
  it('are told apart from one another, spare or not', () => {
    for (const [, a] of [...SET, ...OWN]) {
      const s = statesFor(a);
      expect(Math.min(distance(s.error, s.warn), distance(s.error, s.ok), distance(s.warn, s.ok))).toBeGreaterThan(0.09);
    }
  });
  it('read as text, spare or not', () => {
    for (const c of [...Object.values(STATES), ...Object.values(SPARE_STATES)]) expect(contrast(c, CONTROL)).toBeGreaterThan(4.5);
  });
  it('change only beside an accent like them', () => {
    expect(statesFor(ACCENTS.violet)).toEqual(STATES);
    expect(statesFor(ACCENTS.red)).toEqual({ ...STATES, error: SPARE_STATES.error });
    expect(statesFor(accentOf('#ffcf0d')).warn).toBe(SPARE_STATES.warn);
    expect(statesFor(accentOf('#00c7b0')).ok).toBe(SPARE_STATES.ok);
  });
});

describe("the system's", () => {
  it('keeps its hue', () => {
    for (const c of ['#007aff', '#ffc600', '#0078d4', '#e81123', '#10893e']) {
      const off = Math.abs(oklch(accentOfSystem(c).fill)[2] - oklch(c)[2]) % 360;
      expect(Math.min(off, 360 - off), c).toBeLessThan(12);
    }
  });
  it('is white where it is grey', () => {
    for (const c of ['#8c8c8c', '#989898', '#4c4a48', '#000000', '#ffffff']) expect(accentOfSystem(c), c).toBe(WHITE);
  });
  it('is the default until it is known', () => {
    expect(accentFor({ ...DEFAULT_PICK, choice: 'system' }, null)).toBe(ACCENTS.violet);
  });
  it('is a colour or nothing', () => {
    expect(systemColor('#0A84FF')).toBe('#0A84FF');
    for (const v of [null, undefined, 7, '', '#fff', 'red', 'rgb(1,2,3)']) expect(systemColor(v)).toBeNull();
  });
});

describe('the choice', () => {
  it('is the default where nothing was chosen, or something unreadable was stored', () => {
    for (const t of [null, '', '{', '7', 'null', '{"choice":"amber"}']) expect(parsePick(t)).toEqual(DEFAULT_PICK);
  });
  it('survives being stored', () => {
    const own = { choice: 'own' as const, hue: 212, level: 0.4 };
    expect(parsePick(JSON.stringify(own))).toEqual(own);
    expect(parsePick('{"choice":"own","hue":900,"level":-1}')).toEqual({ choice: 'own', hue: 359, level: 0 });
    expect(parsePick('{"choice":"red","hue":"x"}')).toEqual({ ...DEFAULT_PICK, choice: 'red' });
  });
});

describe.each([['the set', SET], ['every hue at every level', OWN]] as const)('the primary button, %s', (_, list) => {
  it('keeps 4.5:1 with what stands on it at rest, under the pointer and pressed', () => {
    for (const k of ['rest', 'hover', 'press'] as const)
      expect(under(list, 4.5, (a) => contrast(primaryStates(a)[k], a.on)), k).toEqual([]);
  });

  it('lightens under the pointer and more when pressed, by the veils', () => {
    for (const [, a] of list) {
      const p = primaryStates(a);
      expect(p.hover).toBe(veiled(p.rest, 0.1));
      expect(p.press).toBe(veiled(p.rest, 0.16));
      expect(oklch(p.press)[0]).toBeGreaterThanOrEqual(oklch(p.hover)[0]);
      expect(oklch(p.hover)[0]).toBeGreaterThanOrEqual(oklch(p.rest)[0]);
    }
  });
});

it('the violet rests a step darker, as the owner chose', () => {
  expect(primaryStates(ACCENTS.violet).rest).toBe('#4d4ad7');
  expect(veiled('#000000', 0.1)).toBe('#1a1a1a');
});
