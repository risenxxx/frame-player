/**
 * The remembered "convert without asking": keyed on the television and on what made the conversion
 * necessary, never on the file; a larger picture or a different kind of conversion asks again; and
 * nothing stored names a file.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  allowConversion,
  conversionAllowed,
  convertSignature,
  forgetConversions,
  loadAllowances,
  sizeClass,
} from './convert-memory';
import type { TvDevice } from './state.svelte';

const tv: TvDevice = { key: 'cast-id-1', name: 'Living room', model: 'Chromecast', ip: '192.0.2.2' };
const otherTv: TvDevice = { key: 'cast-id-2', name: 'Bedroom', model: 'Chromecast', ip: '192.0.2.3' };

const mpeg4Avi = (w = 1280, h = 720) => convertSignature('codec', 'mpeg4', 'avi', 'hls', w, h);

beforeEach(() => forgetConversions());

describe('sizeClass', () => {
  it('sorts a picture by what converting it costs, portrait as landscape', () => {
    expect(sizeClass(720, 576)).toBe('sd');
    expect(sizeClass(1024, 576)).toBe('sd');
    expect(sizeClass(1280, 720)).toBe('hd');
    expect(sizeClass(720, 1280)).toBe('hd');
    expect(sizeClass(1920, 1080)).toBe('fhd');
    expect(sizeClass(1440, 1080)).toBe('fhd');
  });

  it('draws the boundaries on the long and the short side', () => {
    expect(sizeClass(1025, 576)).toBe('hd');
    expect(sizeClass(1024, 577)).toBe('hd');
    expect(sizeClass(1281, 720)).toBe('fhd');
    expect(sizeClass(1280, 721)).toBe('fhd');
  });

  it('gives no class for a size that is not known', () => {
    expect(sizeClass(0, 0)).toBeNull();
    expect(sizeClass(1920, 0)).toBeNull();
    expect(sizeClass(NaN, 1080)).toBeNull();
  });
});

describe('convertSignature', () => {
  it('leaves the container out where only the codec was refused', () => {
    expect(mpeg4Avi().container).toBe('');
    expect(convertSignature('refused', 'MPEG4', 'AVI', 'ts', 1280, 720)).toEqual({
      why: 'refused',
      codec: 'mpeg4',
      container: 'avi',
      target: 'ts',
      size: 'hd',
    });
  });
});

describe('conversionAllowed', () => {
  it('asks until a yes is remembered, then covers the next episode of the same kind', () => {
    expect(conversionAllowed(tv, mpeg4Avi())).toBe(false);
    allowConversion(tv, mpeg4Avi());
    expect(conversionAllowed(tv, mpeg4Avi())).toBe(true);
    // A Cast refusal is about the codec: the same codec in another container is the same question.
    expect(conversionAllowed(tv, convertSignature('codec', 'mpeg4', 'mkv', 'hls', 1280, 720))).toBe(true);
  });

  it('covers a smaller picture and asks again for a larger one', () => {
    allowConversion(tv, mpeg4Avi());
    expect(conversionAllowed(tv, mpeg4Avi(720, 480))).toBe(true);
    expect(conversionAllowed(tv, mpeg4Avi(1920, 1080))).toBe(false);
  });

  it('bounds by the size class, not the resolution: a yes for 1281×721 covers 1920×1080', () => {
    allowConversion(tv, mpeg4Avi(1281, 721));
    expect(conversionAllowed(tv, mpeg4Avi(1920, 1080))).toBe(true);
  });

  it('never lets an unknown size match, even under a 1080p yes, and never remembers one', () => {
    allowConversion(tv, mpeg4Avi(1920, 1080));
    const unknown = convertSignature('codec', 'mpeg4', 'avi', 'hls', null, null);
    expect(unknown.size).toBeNull();
    expect(conversionAllowed(tv, unknown)).toBe(false);
    forgetConversions();
    allowConversion(tv, unknown);
    expect(loadAllowances()).toEqual([]);
  });

  it('asks again for another television, codec, refusal or shape', () => {
    allowConversion(tv, mpeg4Avi());
    expect(conversionAllowed(otherTv, mpeg4Avi())).toBe(false);
    expect(conversionAllowed(tv, convertSignature('codec', 'vc1', '', 'hls', 1280, 720))).toBe(false);
    expect(conversionAllowed(tv, convertSignature('refused', 'mpeg4', 'avi', 'hls', 1280, 720))).toBe(false);
    expect(conversionAllowed(tv, convertSignature('codec', 'mpeg4', '', 'ts', 1280, 720))).toBe(false);
  });

  it('takes a renderer’s refusal per container, since which part it choked on is not known', () => {
    allowConversion(tv, convertSignature('refused', 'mpeg4', 'avi', 'ts', 1280, 720));
    expect(conversionAllowed(tv, convertSignature('refused', 'mpeg4', 'avi', 'ts', 1280, 720))).toBe(true);
    expect(conversionAllowed(tv, convertSignature('refused', 'mpeg4', 'mkv', 'ts', 1280, 720))).toBe(false);
  });

  it('finds the television by name and model when its key moved', () => {
    allowConversion(tv, mpeg4Avi());
    expect(conversionAllowed({ ...tv, key: 'new-udn' }, mpeg4Avi())).toBe(true);
    expect(conversionAllowed({ ...tv, key: 'new-udn', model: 'Other' }, mpeg4Avi())).toBe(false);
  });

  it('never by a name alone: a television with no model is found only by its key', () => {
    const bare: TvDevice = { ...tv, key: 'udn-a', model: '' };
    allowConversion(bare, mpeg4Avi());
    expect(conversionAllowed(bare, mpeg4Avi())).toBe(true);
    // Another set of the same name, also with no model (the unicast sweep gives none).
    expect(conversionAllowed({ ...bare, key: 'udn-b' }, mpeg4Avi())).toBe(false);
    // …and a remembered model does not match an unknown one either way.
    forgetConversions();
    allowConversion(tv, mpeg4Avi());
    expect(conversionAllowed({ ...tv, key: 'udn-c', model: '' }, mpeg4Avi())).toBe(false);
    // A second yes for the model-less set is its own line, not a replacement of the other's.
    allowConversion({ ...tv, key: 'udn-d', model: '' }, mpeg4Avi());
    expect(loadAllowances()).toHaveLength(2);
  });
});

describe('allowConversion', () => {
  it('keeps one line per television and kind, at the larger size', () => {
    allowConversion(tv, mpeg4Avi(1920, 1080));
    allowConversion(tv, mpeg4Avi(720, 480));
    const all = loadAllowances();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ size: 'fhd' });
  });

  it('stores the television and the signature, and nothing about the file', () => {
    allowConversion(tv, convertSignature('refused', 'mpeg4', 'avi', 'ts', 1280, 720));
    const raw = localStorage.getItem('frameplayer.cast-convert-allowed') ?? '';
    expect(Object.keys(JSON.parse(raw)[0]).sort()).toEqual(
      ['codec', 'container', 'device', 'model', 'name', 'scope', 'size', 'target', 'why'].sort(),
    );
  });

  it('forgets one or all', () => {
    allowConversion(tv, mpeg4Avi());
    allowConversion(otherTv, mpeg4Avi());
    forgetConversions(0);
    expect(conversionAllowed(tv, mpeg4Avi())).toBe(false);
    expect(conversionAllowed(otherTv, mpeg4Avi())).toBe(true);
    forgetConversions();
    expect(loadAllowances()).toEqual([]);
  });

  it('reads past a damaged or foreign value', () => {
    localStorage.setItem('frameplayer.cast-convert-allowed', '{not json');
    expect(loadAllowances()).toEqual([]);
    localStorage.setItem('frameplayer.cast-convert-allowed', JSON.stringify([{ device: 1 }, 'x']));
    expect(loadAllowances()).toEqual([]);
  });
});

describe('a yes for every file on a television', () => {
  it('covers any kind and any size on that television, an unknown size included, and no other television', () => {
    allowConversion(tv, mpeg4Avi(), 'device');
    expect(conversionAllowed(tv, convertSignature('codec', 'hevc', 'mkv', 'hls', 1920, 1080))).toBe(true);
    expect(conversionAllowed(tv, convertSignature('refused', 'vc1', 'wmv', 'ts', 720, 480))).toBe(true);
    expect(conversionAllowed(tv, convertSignature('codec', 'mpeg4', 'avi', 'hls', null, null))).toBe(true);
    expect(conversionAllowed(otherTv, mpeg4Avi())).toBe(false);
  });

  it('is matched by the television\'s key alone, never by a set of the same name and model', () => {
    allowConversion(tv, mpeg4Avi(), 'device');
    const twin: TvDevice = { ...tv, key: 'cast-id-9', ip: '192.0.2.9' };
    expect(conversionAllowed(twin, convertSignature('codec', 'hevc', 'mkv', 'hls', 1920, 1080))).toBe(false);
  });

  it('takes the place of that television\'s kinds, and no kind is added beside it', () => {
    allowConversion(tv, mpeg4Avi());
    allowConversion(otherTv, mpeg4Avi());
    allowConversion(tv, mpeg4Avi(), 'device');
    allowConversion(tv, convertSignature('codec', 'hevc', 'mkv', 'hls', 1280, 720));
    const all = loadAllowances();
    expect(all).toHaveLength(2);
    expect(all.filter((entry) => entry.device === tv.key)).toEqual([{ device: tv.key, name: tv.name, model: tv.model, scope: 'device' }]);
  });

  it('a later kind for the television does not narrow it', () => {
    allowConversion(tv, mpeg4Avi(), 'device');
    allowConversion(tv, mpeg4Avi(1920, 1080), 'kind');
    expect(conversionAllowed(tv, convertSignature('codec', 'hevc', 'mkv', 'hls', 1920, 1080))).toBe(true);
  });

  it('an answer stored before scopes existed is read as a kind', () => {
    localStorage.setItem(
      'frameplayer.cast-convert-allowed',
      JSON.stringify([{ device: tv.key, name: tv.name, model: tv.model, why: 'codec', codec: 'mpeg4', container: '', target: 'hls', size: 'hd' }]),
    );
    expect(conversionAllowed(tv, mpeg4Avi())).toBe(true);
    expect(conversionAllowed(tv, mpeg4Avi(1920, 1080))).toBe(false);
  });
});
