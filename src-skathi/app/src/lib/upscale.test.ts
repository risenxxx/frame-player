/**
 * Which upscaler a file opens with, where a change is written, and what mpv is
 * sent. The failure worth guarding is the silent one: a season's choice that
 * one episode ignores, or a shader left running into the next film because the
 * option outlives `loadfile`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[][] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: string[]) => {
    calls.push([name, ...args]);
  }),
  getProperty: vi.fn(async (name: string) => (name === 'target-colorspace-hint' ? machine.hint : null)),
  setProperty: vi.fn(async () => undefined),
}));
/// What the host says the driver and the display have; a test sets it before `initUpscale`.
const machine = {
  caps: { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null } as SystemUpscalers,
  display: { supported: false, enabled: false },
  hint: 'auto',
  applied: { rtx: null as boolean | null, rtxHdr: null as boolean | null, rtxHdrPeak: null as number | null },
};
vi.mock('$host/system', async (orig) => ({
  ...(await orig<typeof import('$host/system')>()),
  systemUpscalers: vi.fn(async () => machine.caps),
  hdrStatus: vi.fn(async () => machine.display),
  systemUpscalersActive: vi.fn(async () => machine.applied),
}));
vi.mock('$host/window', async (orig) => ({
  ...(await orig<typeof import('$host/window')>()),
  currentMonitor: vi.fn(async () => ({ size: { width: 3840, height: 2160 } })),
}));
vi.mock('$host/paths', async (orig) => ({
  ...(await orig<typeof import('$host/paths')>()),
  join: vi.fn(async (...p: string[]) => p.join('/')),
}));

import { flushSync } from 'svelte';
import type { SystemUpscalers } from './upscale-plan';
import { t } from './i18n.svelte';
import { renderBusy } from '$host/mpv';
import { demo } from './demo.svelte';
import { history, upscaleScopes } from './history.svelte';
import { player } from './player.svelte';
import {
  initUpscale,
  initUpscaleWatch,
  refreshUpscaleApplied,
  refreshUpscaleDisplay,
  restoreUpscale,
  rtxHdrStatus,
  setAnimeModel,
  setRtxHdr,
  setUpscale,
  setUpscaleScope,
  upscale,
  upscaleNote,
  upscaleSourceChanged,
  upscaleStatus,
} from './upscale.svelte';

const A = '/Films/Show/e01.mkv';
const B = '/Films/Show/e02.mkv';
const OTHER = '/Films/Other/film.mkv';

/// Lets the sends, which await `join`, land.
const settle = () => new Promise((r) => setTimeout(r, 0));

async function open(path: string) {
  player.filePath = path;
  player.filename = path.split('/').pop() ?? null;
  restoreUpscale();
  await settle();
}

/// The shader list the last send left mpv with.
function shaders(): string[] {
  let list: string[] = [];
  for (const [name, , op, value] of calls) if (name === 'change-list') list = op === 'clr' ? [] : [...list, value];
  return list;
}

/// mpv's filter list as the sends left it, the way mpv keeps a labelled one:
/// `add` replaces the filter carrying a label in place and appends a new one,
/// `remove` drops the labels named. Null for an empty list.
function filter(): string | null {
  return filterSteps().at(-1) ?? null;
}

/// The list after each `vf` command, so a test can see every moment of it.
function filterSteps(): (string | null)[] {
  let list: string[] = [];
  const steps: (string | null)[] = [];
  const label = (f: string) => f.slice(0, f.indexOf(':'));
  for (const [name, op, value] of calls) {
    if (name !== 'vf') continue;
    const items = value.split(',');
    if (op === 'add') {
      for (const f of items) {
        const i = list.findIndex((g) => label(g) === label(f));
        list = i >= 0 ? list.map((g, j) => (j === i ? f : g)) : [...list, f];
      }
    } else list = list.filter((g) => !items.includes(label(g)));
    steps.push(list.length ? list.join(',') : null);
  }
  return steps;
}

/// A machine with an RTX card on an HDR display, with Windows HDR on.
const VSR = '@fpvpp:d3d11vpp=scale=3:scaling-mode=nvidia';
const PEAK = '@fpvppmax:format=max-luma=650';
const VSR_HDR = `@fpvpp:d3d11vpp=scale=3:scaling-mode=nvidia:nvidia-true-hdr,${PEAK}`;
const HDR_ONLY = `@fpvpp:d3d11vpp=nvidia-true-hdr,${PEAK}`;

/// …on a 4K display, playing 720p.
async function rtxMachine() {
  player.decoded = { w: 1280, h: 720, dw: 1280, dh: 720, rotate: 0 };
  machine.caps = { rtx: true, rtxHdr: true, intel: false, apple: false, appleMax: null };
  machine.display = { supported: true, enabled: true };
  initUpscale('/res/shaders');
  await settle();
  await settle();
  calls.length = 0;
}

beforeEach(async () => {
  localStorage.clear();
  history.prefs = { enabled: true, excluded: [] };
  player.filePath = null;
  player.filename = null;
  player.decoded = { w: 0, h: 0, dw: 0, dh: 0, rotate: 0 };
  player.sourceTransfer = 'bt.1886';
  player.voRotate = 0;
  machine.caps = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
  machine.display = { supported: false, enabled: false };
  machine.hint = 'auto';
  machine.applied = { rtx: null, rtxHdr: null, rtxHdrPeak: null };
  upscale.applied = { rtx: null, rtxHdr: null };
  upscale.hdrPeak = null;
  upscale.display = { hdrCapable: false, hdrOutput: false, w: 0, h: 0 };
  upscale.hdr = false;
  upscale.model = 'fast';
  initUpscale('/res/shaders');
  await settle();
  calls.length = 0;
  await open(OTHER);
});

describe('the upscaler', () => {
  it('stays with the file by default', async () => {
    await open(A);
    expect(upscale.scope).toBe('file');
    setUpscale('video');
    await settle();
    expect(shaders()).toEqual(['/res/shaders/ArtCNN_C4F16_DS.glsl']);
    await open(B);
    expect(upscale.mode).toBe('off');
    expect(shaders()).toEqual([]);
    await open(A);
    expect(upscale.mode).toBe('video');
  });

  it('covers a season once moved to the playlist', async () => {
    await open(A);
    setUpscale('anime');
    setUpscaleScope('folder');
    expect(upscaleScopes(A)).toMatchObject({ file: null, folder: 'anime' });
    await open(B);
    expect(upscale).toMatchObject({ mode: 'anime', scope: 'folder' });
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_CNN_x2_M.glsl']);
    await open(OTHER);
    expect(upscale.mode).toBe('off');
  });

  it('lets one episode opt out of its playlist', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await open(B);
    setUpscaleScope('file');
    setUpscale('off');
    expect(upscaleScopes(B)).toMatchObject({ file: 'off', folder: 'video' });
    await open(A);
    expect(upscale.mode).toBe('video');
    await open(B);
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file' });
  });

  it('replaces what the playlist held when moved there', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await open(B);
    setUpscaleScope('file');
    setUpscale('anime');
    setUpscaleScope('folder');
    expect(upscaleScopes(B)).toMatchObject({ file: null, folder: 'anime' });
    await open(A);
    expect(upscale.mode).toBe('anime');
  });

  it('sends nothing when the next file plays with the same mode', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await settle();
    calls.length = 0;
    await open(B);
    expect(calls).toEqual([]);
  });

  it('keeps nothing for a link’s missing playlist', async () => {
    const url = 'https://example.com/v.mp4';
    await open(url);
    expect(upscale.hasFolder).toBe(false);
    setUpscaleScope('folder');
    expect(upscale.scope).toBe('file');
  });

  it('waits for the size with the generative model, stands in with the light one above 720p, and re-decides', async () => {
    await open(A);
    setUpscale('anime');
    setAnimeModel('detail');
    await settle();
    // Held until the decoder says the size: nothing compiles against 0x0.
    expect(shaders()).toEqual([]);
    player.decoded = { w: 1920, h: 1080, dw: 1920, dh: 1080, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(upscale.mode).toBe('anime');
    expect(upscaleNote()).not.toBeNull();
    player.decoded = { w: 854, h: 480, dw: 854, dh: 480, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_GAN_x2_M.glsl']);
    expect(upscaleNote()).toBeNull();
  });

  it('keeps the anime model for every file, apart from the mode', async () => {
    await open(A);
    setUpscale('anime');
    setAnimeModel('detail');
    expect(localStorage.getItem('frameplayer.upscale.animeModel')).toBe('detail');
    // The record names the mode only: the model is the player's.
    expect(upscaleScopes(A).file).toBe('anime');
    player.decoded = { w: 854, h: 480, dw: 854, dh: 480, rotate: 0 };
    await open(OTHER);
    setUpscale('anime');
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_GAN_x2_M.glsl']);
  });

  it('opens a record of the old generative mode as anime', async () => {
    localStorage.setItem('frameplayer.tracks', JSON.stringify({ [A]: { upscale: 'strong', ts: 1 } }));
    expect(upscaleScopes(A).file).toBe('anime');
  });
});

describe('the driver’s own upscaler', () => {
  it('is not offered, and not sent, on a machine without one', async () => {
    await open(A);
    expect(upscale.offered).toEqual(['off', 'video', 'anime']);
    setUpscale('rtx');
    await settle();
    expect(upscale.mode).toBe('off');
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
  });

  it('is a filter in place of the shaders, and leaves with the mode', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('video');
    await settle();
    setUpscale('rtx');
    await settle();
    expect(shaders()).toEqual([]);
    expect(filter()).toBe(VSR);
    // `vf` outlives `loadfile`: the next file, which has no record, gets it taken out.
    await open(OTHER);
    expect(filter()).toBeNull();
    await open(A);
    expect(filter()).toBe(VSR);
  });

  it('plays a record made on a machine that had it with nothing here', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    upscale.caps = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
    await open(A);
    expect(upscale.chosen).toBe('rtx');
    expect(upscale.mode).toBe('off');
    expect(filter()).toBeNull();
    expect(upscaleScopes(A).file).toBe('rtx');
  });

  it('stays in reach beside shaders set in mpv.conf, which the shader modes are not', async () => {
    await rtxMachine();
    await open(A);
    upscale.userShaders = true;
    setUpscale('video');
    expect(upscale.mode).toBe('off');
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR);
    expect(shaders()).toEqual([]);
    upscale.userShaders = false;
  });
});

describe('the driver’s own upscaler and the source', () => {
  it('stays out for a source as large as the display, and for an HDR one', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR);
    player.decoded = { w: 3840, h: 2160, dw: 3840, dh: 2160, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    player.decoded = { w: 1280, h: 720, dw: 1280, dh: 720, rotate: 0 };
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscale.mode).toBe('rtx');
  });
});

describe('a driver that accepts and does nothing', () => {
  it('is told from the host’s test frame, and the panel says how to switch it on', async () => {
    await rtxMachine();
    await open(A);
    machine.applied = { rtx: false, rtxHdr: false, rtxHdrPeak: 650 };
    setUpscale('rtx');
    setRtxHdr(true);
    await settle();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_not_applied'));
    expect(rtxHdrStatus()).toBe(t('upscale.hdr_not_applied'));
    // Switched on in the NVIDIA app meanwhile: the next look (the panel opening) clears it.
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 650 };
    await refreshUpscaleApplied();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_note'));
    expect(rtxHdrStatus()).toBeNull();
  });

  it('says nothing while the host cannot tell', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_note'));
  });
});

/// A Mac whose libmpv carries `vtsuperres`, on macOS 26 (960x960 at most).
async function appleMachine() {
  machine.caps = { rtx: false, rtxHdr: false, intel: false, apple: true, appleMax: { w: 960, h: 960 } };
  initUpscale('/res/shaders');
  await settle();
  await settle();
  calls.length = 0;
}

const SIZE = (w: number, h: number) => ({ w, h, dw: w, dh: h, rotate: 0 });

describe('VideoToolbox’s scaler', () => {
  it('is our filter for a source it takes, and a season keeps it between episodes', async () => {
    await appleMachine();
    player.decoded = SIZE(854, 480);
    await open(A);
    setUpscale('apple');
    setUpscaleScope('folder');
    await settle();
    expect(filter()).toBe('@fpvpp:vtsuperres');
    expect(shaders()).toEqual([]);
    // The next episode, before its size is known: the filter is left as it is.
    calls.length = 0;
    player.decoded = SIZE(0, 0);
    await open(B);
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
    player.decoded = SIZE(854, 480);
    upscaleSourceChanged();
    await settle();
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
  });

  it('steps aside above its limit and for HDR, and says why', async () => {
    await appleMachine();
    player.decoded = SIZE(854, 480);
    await open(A);
    setUpscale('apple');
    await settle();
    expect(filter()).toBe('@fpvpp:vtsuperres');
    player.decoded = SIZE(1280, 720);
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscaleStatus(false)).toBe(t('upscale.apple_too_large', { size: '960×960' }));
    player.decoded = SIZE(854, 480);
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscaleStatus(false)).toBe(t('upscale.apple_hdr'));
  });
});

describe('SDR to HDR', () => {
  it('converts an SDR file for every file, with or without an upscaler', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    expect(upscale.hdrActive).toBe(true);
    expect(filter()).toBe(HDR_ONLY);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR_HDR);
    await open(OTHER);
    expect(filter()).toBe(HDR_ONLY);
    expect(localStorage.getItem('frameplayer.upscale.rtxHdr')).toBe('1');
  });

  it('steps aside for a file that is HDR already, and says so', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(rtxHdrStatus()).not.toBeNull();
  });

  it('follows the display: out while Windows HDR is off or the output is set to SDR', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    machine.display = { supported: true, enabled: false };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBeNull();
    expect(rtxHdrStatus()).not.toBeNull();
    machine.display = { supported: true, enabled: true };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBe(HDR_ONLY);
    machine.hint = 'no';
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBeNull();
  });

  it('cannot be switched on where the driver lacks it', async () => {
    await open(A);
    setRtxHdr(true);
    expect(upscale.hdr).toBe(false);
  });
});

describe('the converted picture’s peak', () => {
  it('is labelled with the driver’s own peak, and relabelled when the setting changes', async () => {
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 800 };
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    await settle();
    expect(upscale.hdrPeak).toBe(800);
    expect(filter()).toBe('@fpvpp:d3d11vpp=nvidia-true-hdr,@fpvppmax:format=max-luma=800');
    // The slider moved in the NVIDIA app: the next look (the panel opening) relabels.
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 600 };
    calls.length = 0;
    await refreshUpscaleApplied();
    await settle();
    expect(calls).toEqual([['vf', 'add', '@fpvpp:d3d11vpp=nvidia-true-hdr,@fpvppmax:format=max-luma=600']]);
    // The same answer again sends nothing.
    calls.length = 0;
    await refreshUpscaleApplied();
    await settle();
    expect(calls).toEqual([]);
  });

  it('leaves with the conversion, and before it, whatever stays', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(VSR_HDR);
    calls.length = 0;
    setRtxHdr(false);
    await settle();
    // Never a moment with the label and no conversion.
    expect(calls).toEqual([
      ['vf', 'remove', '@fpvppmax'],
      ['vf', 'add', VSR],
    ]);
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(VSR_HDR);
    calls.length = 0;
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(calls).toEqual([
      ['vf', 'remove', '@fpvppmax'],
      ['vf', 'remove', '@fpvpp'],
    ]);
    expect(filter()).toBeNull();
  });

  it('goes with the conversion into the next file, and is never there without it', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(HDR_ONLY);
    await open(B);
    expect(filter()).toBe(HDR_ONLY);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR_HDR);
    machine.display = { supported: true, enabled: false };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBe(VSR);
    for (const step of filterSteps()) if (step?.includes('@fpvppmax')) expect(step).toMatch(/nvidia-true-hdr,@fpvppmax:/);
  });
});

describe('the plate while a shader compiles', () => {
  let stop: () => void;
  beforeEach(() => {
    stop = initUpscaleWatch();
  });
  const done = () => {
    renderBusy.emit(0);
    stop();
  };

  it('follows the host: up for a long render with our shader in, down when it returns', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    expect(upscale.preparingSince).toBe(0);
    renderBusy.emit(12345);
    flushSync();
    expect(upscale.preparingSince).toBe(12345);
    renderBusy.emit(0);
    flushSync();
    expect(upscale.preparingSince).toBe(0);
    // A later compile (a resize, fullscreen) shows it again.
    renderBusy.emit(23456);
    expect(upscale.preparingSince).toBe(23456);
    done();
  });

  it('stays down for a long render with no shader of ours in mpv’s list', async () => {
    await open(A);
    setUpscale('off');
    await settle();
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
    done();
  });

  it('stays down for a demo’s shaders', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    demo.on = true;
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
    demo.on = false;
    expect(upscale.preparingSince).toBe(12345);
    done();
  });

  it('stops listening when the watch ends', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    stop();
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
  });
});

