import { describe, expect, it } from 'vitest';
import {
  AMBIENCE_SAMPLES,
  DEMO_AUDIO,
  FADE_S,
  LOOP_S,
  demoAudioArg,
  demoAudioGraph,
  demoFileGraph,
  graphPath,
} from './demo-audio';

describe('the switch', () => {
  it('is the shipped loop unless it says otherwise', () => {
    expect(demoAudioArg('')).toBe('file');
    expect(demoAudioArg(undefined)).toBe('file');
    expect(demoAudioArg('1')).toBe('file');
    expect(demoAudioArg('padd')).toBe('file');
  });

  it('turns the sound off', () => {
    for (const v of ['off', ' OFF ', '0', 'none', 'no']) expect(demoAudioArg(v)).toBeNull();
  });

  it('names a synthetic candidate', () => {
    expect(demoAudioArg('pad')).toBe('pad');
    expect(demoAudioArg(' Drone ')).toBe('drone');
  });
});

describe('the shipped loop', () => {
  it('is decoded once and repeated as samples, to the pad it was asked for', () => {
    const graph = demoFileGraph('/res/shaders/onboarding-ambience.ogg');
    expect(graph.startsWith('amovie=/res/shaders/onboarding-ambience.ogg,')).toBe(true);
    expect(graph).toContain(`aloop=loop=-1:size=${AMBIENCE_SAMPLES}`);
    expect(graph).not.toContain('loop=0');
    expect(graph).toContain(`afade=t=in:d=${FADE_S}`);
    expect(graph.endsWith('[out1]')).toBe(true);
    expect(demoFileGraph('/a.ogg', 'x').endsWith('[x]')).toBe(true);
    // The fade after the loop: before it, every pass would arrive by one.
    expect(graph.indexOf('afade')).toBeGreaterThan(graph.indexOf('aloop'));
  });

  it('holds 96 s at 48 kHz', () => {
    expect(AMBIENCE_SAMPLES).toBe(96 * 48000);
  });

  it('escapes a path for both parsers that read it', () => {
    expect(graphPath('/plain/path.ogg')).toBe('/plain/path.ogg');
    expect(graphPath('/Applications/Frame Player 2.app/x.ogg')).toBe('/Applications/Frame Player 2.app/x.ogg');
    // The option's separator is escaped once for the option parser, and that
    // backslash once more for the graph parser.
    expect(graphPath('C:\\a\\b.ogg')).toBe('C\\\\:\\\\\\\\a\\\\\\\\b.ogg');
    expect(graphPath("it's")).toBe("it\\\\\\'s");
    expect(graphPath('a,b;c[d]')).toBe('a\\,b\\;c\\[d\\]');
  });
});

describe.each(DEMO_AUDIO)('the graph of %s', (name) => {
  const graph = demoAudioGraph(name);

  it('ends in the pad it was asked for, stereo, and nowhere else', () => {
    expect(graph.endsWith('[out1]')).toBe(true);
    expect(graph.match(/\[out1\]/g)).toHaveLength(1);
    expect(demoAudioGraph(name, 'a').endsWith('[a]')).toBe(true);
    expect(graph).toContain('amerge=inputs=2');
    expect(graph).toContain('channel_layouts=stereo');
  });

  it('arrives by a fade, unless it is to loop', () => {
    expect(graph).toContain(`afade=t=in:d=${FADE_S}`);
    expect(demoAudioGraph(name, 'out1', { fade: false })).not.toContain('afade');
  });

  it('uses every label it defines exactly once as an input', () => {
    const defined = [...graph.matchAll(/\[([a-z0-9]+)\](?=;|$)/g)].map((m) => m[1]);
    for (const label of defined.filter((l) => l !== 'out1')) {
      expect(graph.split(`[${label}]`).length - 1, label).toBe(2);
    }
  });

  it('repeats every LOOP_S seconds: whole cycles of every tone and of every movement', () => {
    for (const m of graph.matchAll(/sine=f=([0-9.]+)/g)) {
      const cycles = Number(m[1]) * LOOP_S;
      expect(Math.abs(cycles - Math.round(cycles)), m[0]).toBeLessThan(1e-6);
    }
    for (const m of graph.matchAll(/t\/([0-9.]+)/g)) {
      const turns = LOOP_S / Number(m[1]);
      expect(Math.abs(turns - Math.round(turns)), m[0]).toBeLessThan(1e-9);
    }
  });

  it('has no comma that would end a filter inside an expression', () => {
    for (const m of graph.matchAll(/volume='([^']*)'/g)) expect(m[1]).not.toMatch(/(?<!\\),/);
  });
});
