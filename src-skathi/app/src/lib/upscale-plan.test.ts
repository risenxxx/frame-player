/**
 * When the upscaler runs, and what a file plays with. The ratio has to agree
 * with the shaders' own `//!WHEN` lines, which were measured against mpv
 * (upscale-plan.ts), or the panel says "active" over a picture nothing touched.
 */

import { describe, expect, it } from 'vitest';

import {
  appleFits,
  fileRecord,
  hdrConversionWanted,
  modeInForce,
  nextUpscale,
  NO_SYSTEM_UPSCALERS,
  offeredModes,
  resolveUpscale,
  shaderFor,
  shaderToSend,
  denoiseWanted,
  shaderFiles,
  storedMode,
  upscaleEngaged,
  upscaleRatio,
  rtxTakes,
  vfCommands,
  vppChain,
  vppFilter,
  vppPeakFilter,
  vppScale,
  type OsdBox,
} from './upscale-plan';

const RTX = { rtx: true, rtxHdr: true, intel: false, apple: false, appleMax: null };
const APPLE = { ...NO_SYSTEM_UPSCALERS, apple: true, appleMax: { w: 960, h: 960 } };

const box = (w: number, h: number, mx = 0, my = 0): OsdBox => ({ w, h, ml: mx, mr: mx, mt: my, mb: my });

describe('upscaleRatio', () => {
  it('measures the picture without its bars', () => {
    // 1080p film letterboxed into a 3456×2234 screen: 3456×1944, bars of 145.
    const r = upscaleRatio(box(3456, 2234, 0, 145), { w: 1920, h: 1080 }, 0);
    expect(r?.x).toBeCloseTo(1.8);
    expect(r?.y).toBeCloseTo(1.8);
  });

  it('clips a picture zoomed past the window to the window', () => {
    // Measured: 1280×720 at zoom 1 in 1600×900 does not engage — the window
    // part is 1600 wide, not 2560.
    const r = upscaleRatio(box(1600, 900, -480, -270), { w: 1280, h: 720 }, 0);
    expect(r).toEqual({ x: 1.25, y: 1.25 });
    expect(upscaleEngaged('video', r)).toBe(false);
  });

  it('measures a turned frame against the turned screen', () => {
    // Measured: 1280×720 turned by 90° in 1000×1800 engages.
    const r = upscaleRatio(box(1000, 1800, 0, 11), { w: 1280, h: 720 }, 90);
    expect(r?.x).toBeCloseTo(1000 / 720);
    expect(r?.y).toBeCloseTo(1778 / 1280);
    expect(upscaleEngaged('video', r)).toBe(true);
    expect(upscaleRatio(box(1000, 1800), { w: 1280, h: 720 }, 270)?.x).toBeCloseTo(1000 / 720);
  });

  it('needs both axes', () => {
    // Measured: a 1:1 override on 1280×720 in 1600×1600 does not engage.
    expect(upscaleEngaged('video', upscaleRatio(box(1600, 1600), { w: 1280, h: 720 }, 0))).toBe(false);
  });

  it('has nothing to say before a frame or a surface exists', () => {
    expect(upscaleRatio(box(0, 0), { w: 1920, h: 1080 }, 0)).toBeNull();
    expect(upscaleRatio(box(1920, 1080), { w: 0, h: 0 }, 0)).toBeNull();
    expect(upscaleEngaged('video', null)).toBe(false);
  });
});

describe('upscaleEngaged', () => {
  it('follows each shader’s own threshold', () => {
    // Measured: 1280×720 in 1600×900 (1.25) does not engage ArtCNN, 1760×990
    // (1.375) does; Anime4K asks for 1.2.
    expect(upscaleEngaged('video', { x: 1.25, y: 1.25 })).toBe(false);
    expect(upscaleEngaged('video', { x: 1.375, y: 1.375 })).toBe(true);
    expect(upscaleEngaged('anime', { x: 1.25, y: 1.25 })).toBe(true);
    expect(upscaleEngaged('animeDetail', { x: 1.25, y: 1.25 })).toBe(true);
    expect(upscaleEngaged(null, { x: 3, y: 3 })).toBe(false);
  });
});

describe('scopes', () => {
  it('lets the file beat the playlist, and is off with neither', () => {
    expect(resolveUpscale('off', 'video')).toEqual({ mode: 'off', scope: 'file', stored: true });
    expect(resolveUpscale(null, 'anime')).toEqual({ mode: 'anime', scope: 'folder', stored: true });
    expect(resolveUpscale(null, null)).toEqual({ mode: 'off', scope: 'file', stored: false });
  });

  it('keeps a file’s "off" only where the playlist would turn it on', () => {
    expect(fileRecord('off', 'video')).toBe('off');
    expect(fileRecord('off', null)).toBeNull();
    expect(fileRecord('off', 'off')).toBeNull();
    expect(fileRecord('video', 'video')).toBe('video');
  });

  it('cycles through the modes this machine offers, back to off', () => {
    const plain = offeredModes(NO_SYSTEM_UPSCALERS);
    expect(plain).toEqual(['off', 'video', 'anime']);
    expect(plain.map((m) => nextUpscale(m, plain))).toEqual(['video', 'anime', 'off']);
    const rtx = offeredModes(RTX);
    expect(rtx).toEqual(['off', 'video', 'anime', 'rtx']);
    expect(nextUpscale('anime', rtx)).toBe('rtx');
    expect(nextUpscale('rtx', rtx)).toBe('off');
    // A mode this machine does not offer steps to off, not to a neighbour.
    expect(nextUpscale('intel', rtx)).toBe('off');
  });
});

describe('what the machine has', () => {
  it('offers a system upscaler only where the driver has it', () => {
    expect(offeredModes({ ...NO_SYSTEM_UPSCALERS, intel: true })).toEqual(['off', 'video', 'anime', 'intel']);
    expect(offeredModes({ ...NO_SYSTEM_UPSCALERS, apple: true })).toEqual(['off', 'video', 'anime', 'apple']);
  });

  it('plays a record that names an upscaler this machine lacks with nothing', () => {
    expect(modeInForce('rtx', NO_SYSTEM_UPSCALERS)).toBe('off');
    expect(modeInForce('rtx', RTX)).toBe('rtx');
    expect(modeInForce('intel', RTX)).toBe('off');
    expect(modeInForce('anime', NO_SYSTEM_UPSCALERS)).toBe('anime');
  });

  it('reads the generative mode of older records as anime', () => {
    expect(storedMode('strong')).toBe('anime');
    expect(storedMode('rtx')).toBe('rtx');
    expect(storedMode(undefined)).toBeNull();
    expect(storedMode('nonsense')).toBeNull();
  });
});

describe('the video-processor filter', () => {
  const SDR = 'bt.1886';

  it('is one labelled instance for the upscaler and the conversion together', () => {
    expect(vppFilter('off', false, null, SDR)).toBeNull();
    expect(vppFilter('video', false, 2, SDR)).toBeNull();
    expect(vppFilter('rtx', false, 3, SDR)).toBe('@fpvpp:d3d11vpp=scale=3:scaling-mode=nvidia');
    expect(vppFilter('intel', false, 1.5, SDR)).toBe('@fpvpp:d3d11vpp=scale=1.5:scaling-mode=intel');
    expect(vppFilter('apple', false, null, SDR)).toBe('@fpvpp:vtsuperres');
    expect(vppFilter('apple', false, null, SDR, false)).toBeNull();
    expect(vppFilter('anime', true, null, SDR)).toBe('@fpvpp:d3d11vpp=nvidia-true-hdr');
    expect(vppFilter('rtx', true, 2, SDR)).toBe('@fpvpp:d3d11vpp=scale=2:scaling-mode=nvidia:nvidia-true-hdr');
  });

  it('leaves the upscaler out with nothing to enlarge, and for an HDR source', () => {
    expect(vppFilter('rtx', false, null, SDR)).toBeNull();
    expect(vppFilter('rtx', true, null, SDR)).toBe('@fpvpp:d3d11vpp=nvidia-true-hdr');
    expect(vppFilter('rtx', false, 2, 'pq')).toBeNull();
    expect(vppFilter('intel', false, 2, 'hlg')).toBeNull();
  });

  it('labels a converted picture with the driver’s peak, and nothing else', () => {
    const HDR = '@fpvpp:d3d11vpp=nvidia-true-hdr';
    const BOTH = '@fpvpp:d3d11vpp=scale=2:scaling-mode=nvidia:nvidia-true-hdr';
    expect(vppPeakFilter(HDR, 800)).toBe('@fpvppmax:format=max-luma=800');
    expect(vppPeakFilter(BOTH, 1000)).toBe('@fpvppmax:format=max-luma=1000');
    // Unknown, or not a brightness: the driver's default.
    expect(vppPeakFilter(HDR, null)).toBe('@fpvppmax:format=max-luma=650');
    expect(vppPeakFilter(HDR, 0)).toBe('@fpvppmax:format=max-luma=650');
    expect(vppPeakFilter(HDR, Number.NaN)).toBe('@fpvppmax:format=max-luma=650');
    expect(vppPeakFilter(HDR, 652.6)).toBe('@fpvppmax:format=max-luma=653');
    // No conversion, no label.
    expect(vppPeakFilter(null, 650)).toBeNull();
    expect(vppPeakFilter('@fpvpp:d3d11vpp=scale=2:scaling-mode=nvidia', 650)).toBeNull();
    expect(vppPeakFilter('@fpvpp:vtsuperres', 650)).toBeNull();
    expect(vppChain(HDR, vppPeakFilter(HDR, 650))).toBe(`${HDR},@fpvppmax:format=max-luma=650`);
    expect(vppChain(null, '@fpvppmax:format=max-luma=650')).toBeNull();
    expect(vppChain('@fpvpp:vtsuperres', null)).toBe('@fpvpp:vtsuperres');
  });

  it('sends a chain as one command, and takes the label out first and alone', () => {
    const VSR = '@fpvpp:d3d11vpp=scale=2:scaling-mode=nvidia';
    const HDR = '@fpvpp:d3d11vpp=nvidia-true-hdr,@fpvppmax:format=max-luma=650';
    expect(vfCommands(null, HDR)).toEqual([['add', HDR]]);
    expect(vfCommands(VSR, HDR)).toEqual([['add', HDR]]);
    expect(vfCommands(HDR, VSR)).toEqual([
      ['remove', '@fpvppmax'],
      ['add', VSR],
    ]);
    expect(vfCommands(HDR, null)).toEqual([
      ['remove', '@fpvppmax'],
      ['remove', '@fpvpp'],
    ]);
    expect(vfCommands(VSR, null)).toEqual([['remove', '@fpvpp']]);
    // Unknown (a send that failed): the label may be there.
    expect(vfCommands(undefined, VSR)).toEqual([
      ['remove', '@fpvppmax'],
      ['add', VSR],
    ]);
    expect(vfCommands(undefined, HDR)).toEqual([['add', HDR]]);
  });

  it('knows the sources RTX upscaling engages on', () => {
    expect(rtxTakes({ w: 0, h: 0 })).toBeNull();
    expect(rtxTakes({ w: 400, h: 300 })).toBe(false);
    expect(rtxTakes({ w: 854, h: 480 })).toBe(true);
    expect(rtxTakes({ w: 2560, h: 1440 })).toBe(true);
    expect(rtxTakes({ w: 3840, h: 1600 })).toBe(false);
  });

  it('fits the scale to the display, once, and never past 4K', () => {
    const uhd = { w: 3840, h: 2160 };
    // Measured table on a 4K display.
    expect(vppScale({ w: 854, h: 480 }, 0, uhd)).toBe(4.49);
    expect(vppScale({ w: 1280, h: 720 }, 0, uhd)).toBe(3);
    expect(vppScale({ w: 1920, h: 1080 }, 0, uhd)).toBe(2);
    expect(vppScale({ w: 2560, h: 1440 }, 0, uhd)).toBe(1.5);
    expect(vppScale({ w: 3840, h: 2160 }, 0, uhd)).toBeNull();
    // Below 1.25 there is nothing to gain.
    expect(vppScale({ w: 1920, h: 1080 }, 0, { w: 2240, h: 1260 })).toBeNull();
    // A larger display does not raise the output past 3840×2160.
    expect(vppScale({ w: 1920, h: 1080 }, 0, { w: 7680, h: 4320 })).toBe(2);
    // A turned frame is measured turned; nothing is known before the display or the frame is.
    expect(vppScale({ w: 1280, h: 720 }, 90, uhd)).toBe(1.68);
    expect(vppScale({ w: 0, h: 0 }, 0, uhd)).toBeNull();
    expect(vppScale({ w: 1280, h: 720 }, 0, { w: 0, h: 0 })).toBeNull();
  });

  it('converts to HDR only an SDR picture going out as HDR', () => {
    expect(hdrConversionWanted(true, RTX, true, 'bt.1886')).toBe(true);
    expect(hdrConversionWanted(false, RTX, true, 'bt.1886')).toBe(false);
    // Windows HDR off, or the viewer's HDR output set to SDR.
    expect(hdrConversionWanted(true, RTX, false, 'bt.1886')).toBe(false);
    expect(hdrConversionWanted(true, RTX, true, 'pq')).toBe(false);
    expect(hdrConversionWanted(true, RTX, true, 'hlg')).toBe(false);
    // Not before the first frame says what the source is.
    expect(hdrConversionWanted(true, RTX, true, null)).toBe(false);
    expect(hdrConversionWanted(true, NO_SYSTEM_UPSCALERS, true, 'bt.1886')).toBe(false);
  });
});

describe('shaderFor', () => {
  it('runs the generative model only on sources up to 720p', () => {
    expect(shaderFor('anime', 'detail', { w: 854, h: 480 })).toBe('animeDetail');
    expect(shaderFor('anime', 'detail', { w: 1280, h: 720 })).toBe('animeDetail');
    // Phone video, upright: the long side is the height.
    expect(shaderFor('anime', 'detail', { w: 720, h: 1280 })).toBe('animeDetail');
    expect(shaderFor('anime', 'detail', { w: 1920, h: 1080 })).toBe('anime');
    expect(shaderFor('anime', 'detail', { w: 1440, h: 720 })).toBe('anime');
  });

  it('takes the model as asked before the source is measured', () => {
    expect(shaderFor('anime', 'detail', { w: 0, h: 0 })).toBe('animeDetail');
  });

  it('sends nothing for the generative model before the source is measured, so one file compiles one network', () => {
    expect(shaderToSend('anime', 'detail', { w: 0, h: 0 })).toBeNull();
    expect(shaderToSend('anime', 'detail', { w: 854, h: 480 })).toBe('animeDetail');
    expect(shaderToSend('anime', 'detail', { w: 1920, h: 1080 })).toBe('anime');
    expect(shaderToSend('anime', 'fast', { w: 0, h: 0 })).toBe('anime');
    expect(shaderToSend('video', 'detail', { w: 0, h: 0 })).toBe('video');
    expect(shaderToSend('off', 'fast', { w: 0, h: 0 })).toBeNull();
  });

  it('puts no shader in for the other modes', () => {
    expect(shaderFor('off', 'fast', { w: 854, h: 480 })).toBeNull();
    expect(shaderFor('video', 'fast', { w: 3840, h: 2160 })).toBe('video');
    expect(shaderFor('anime', 'fast', { w: 854, h: 480 })).toBe('anime');
    expect(shaderFor('rtx', 'detail', { w: 854, h: 480 })).toBeNull();
    expect(shaderFor('intel', 'fast', { w: 854, h: 480 })).toBeNull();
  });
});

describe('VideoToolbox’s scaler', () => {
  it('takes a source up to the system’s limit, SDR only, and waits for the size', () => {
    expect(appleFits(APPLE, { w: 854, h: 480 }, 'bt.1886')).toBe(true);
    expect(appleFits(APPLE, { w: 720, h: 576 }, null)).toBe(true);
    expect(appleFits(APPLE, { w: 960, h: 960 }, 'bt.1886')).toBe(true);
    expect(appleFits(APPLE, { w: 1280, h: 720 }, 'bt.1886')).toBe(false);
    expect(appleFits(APPLE, { w: 854, h: 480 }, 'pq')).toBe(false);
    expect(appleFits(APPLE, { w: 854, h: 480 }, 'hlg')).toBe(false);
    expect(appleFits(APPLE, { w: 0, h: 0 }, null)).toBeNull();
    expect(appleFits(NO_SYSTEM_UPSCALERS, { w: 854, h: 480 }, 'bt.1886')).toBe(false);
  });
});

describe('the grain filter after a driver upscaler', () => {
  it('goes in only where a driver upscaler really enlarges the picture', () => {
    expect(denoiseWanted(true, 'rtx', 2, null)).toBe(true);
    expect(denoiseWanted(true, 'rtx', 2, true)).toBe(true);
    expect(denoiseWanted(true, 'intel', 2, null)).toBe(true);
    // Switched off in the driver: nothing sharpened the picture.
    expect(denoiseWanted(true, 'rtx', 2, false)).toBe(false);
    // The upscaler stays out of this source or this display.
    expect(denoiseWanted(true, 'rtx', null, true)).toBe(false);
    expect(denoiseWanted(true, 'video', 2, null)).toBe(false);
    expect(denoiseWanted(true, 'apple', 2, null)).toBe(false);
    expect(denoiseWanted(true, 'off', 2, null)).toBe(false);
    expect(denoiseWanted(false, 'rtx', 2, true)).toBe(false);
  });

  it('is the list by itself, and a network is the list without it', () => {
    expect(shaderFiles(null, null)).toEqual([]);
    expect(shaderFiles(null, 'yuv')).toEqual(['nlmeans.glsl']);
    // The SDR-to-HDR conversion hands over RGB, which the stock file never hooks.
    // The stock file stays beside it, for a conversion the driver refused (NV12 again).
    expect(shaderFiles(null, 'rgb')).toEqual(['nlmeans-rgb.glsl', 'nlmeans.glsl']);
    expect(shaderFiles('video', null)).toEqual(['ArtCNN_C4F16_DS.glsl']);
  });
});
