/**
 * The frame stepper's conversation with mpv. What these guard is ordering:
 * mpv's absolute seeks replace a queued one, so the direction has to turn
 * before anything else seeks, and the decoder has to come back after it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Everything sent to mpv, in order: `set name=value` or `cmd name args`. */
const sent: string[] = [];
const props: Record<string, string | number | boolean | null> = {};
let clock = 0;
/// How long the next `frame-back-step` takes, on the fake clock.
let backStepMs = 300;
/// Where `time-pos` lands after the next step backward (null: one frame back).
let nextLanding: number | null = null;

const FRAME = 1 / 60;
/// While set, every mpv command waits for it: a read stuck on the network.
let hold: Promise<void> | null = null;
/// When the next command is released, whether the position moved.
let heldMoves = true;
/// Called with every property write, as it is sent: something the viewer does
/// at that moment.
let onSet: ((name: string, value: string) => void) | null = null;
/// While set, `playback-restart` waits for it: a seek still running.
let seekGate: Promise<void> | null = null;
/// How many of the next `frame-step`s a seek of mpv's own swallows: the frame
/// is not played and the position stays (the seek's restart is `seekGate`'s).
let swallowSteps = 0;

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: unknown[] = []) => {
    sent.push(`cmd ${name} ${args.join(' ')}`.trim());
    if (hold) await hold;
    const pos = props['time-pos'] as number;
    if (name === 'frame-back-step') {
      if (!heldMoves) return;
      clock += backStepMs;
      props['time-pos'] = pos - FRAME;
    } else if (name === 'frame-step') {
      if (swallowSteps > 0) {
        swallowSteps--;
        return;
      }
      const back = props['play-direction'] === 'backward';
      props['time-pos'] = back ? (nextLanding ?? pos - FRAME) : pos + FRAME;
      nextLanding = null;
    } else if (name === 'seek') {
      props['time-pos'] = args[0] as number;
    }
  }),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async (name: string, value: string) => {
    sent.push(`set ${name}=${value}`);
    onSet?.(name, value);
    const plain = name.replace('file-local-options/', '');
    props[plain] = value;
    if (plain === 'hwdec') props['hwdec-current'] = value === 'no' ? 'no' : 'videotoolbox';
  }),
}));

const probes: Array<{ path: string; pos: number }> = [];
/// When set, the probe answers only once this settles.
let probeGate: Promise<void> | null = null;
/// What `torrent_local_path` answers for the torrent below.
let torrentFile: { path: string; complete: boolean } | null = null;
vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentLocalPath: vi.fn(async () => torrentFile),
}));
vi.mock('$host/step-engine', async (orig) => ({
  ...(await orig<typeof import('$host/step-engine')>()),
  frameStepProbe: vi.fn(async (args: { path: string; pos: number }) => {
    probes.push(args);
    if (probeGate) await probeGate;
    // Ten-second groups, except past 60 s, where one runs for a hundred, and
    // past 200 s, where the last group runs to the end of the file.
    if (args.pos > 200) return { start: 200, next: null, prev: 190, longest: 10, ram: 36 * 1024 ** 3 };
    if (args.pos > 60) return { start: 60, next: 160, prev: 50, longest: 100, ram: 36 * 1024 ** 3 };
    const start = Math.floor(args.pos / 10) * 10;
    return { start, next: start + 10, prev: start - 10, longest: 10, ram: 36 * 1024 ** 3 };
  }),
}));

const TORRENT = `http://127.0.0.1:41234/t/${'0e'.repeat(20)}/0/episode.mkv`;

const torrentState = { buffered: [] as [number, number][] };
vi.mock('./torrent.svelte', () => ({ torrent: torrentState }));

const player = {
  hasFile: true,
  duration: 3600,
  filePath: '/films/long-gop.webm' as string | null,
  timePos: 34.5,
  paused: true,
  eofReached: false,
  loopA: null as number | null,
  loopB: null as number | null,
};

vi.mock('./player.svelte', () => ({
  player,
  isNetworkSource: (p: string | null) => !!p && /^https?:/.test(p),
  waitPlaybackSettled: () => seekGate ?? Promise.resolve(),
  waitTimePosChange: async () => {},
}));

const fs = await import('./frame-step.svelte');
const osd = await import('./osd.svelte');
const { t } = await import('./i18n.svelte');
const { frameStep, frameStepBy, frameStepBeforeSeek, frameStepFileChanged, frameStepNotePause } = fs;

function open(path: string, hwdec = 'videotoolbox') {
  frameStepFileChanged();
  player.filePath = path;
  Object.assign(props, {
    'time-pos': 34.5,
    'container-fps': 60,
    'video-params/w': 1920,
    'video-params/h': 1080,
    'video-params/average-bpp': 12,
    hwdec: hwdec === 'no' ? 'no' : 'auto-safe',
    'hwdec-current': hwdec,
    'play-direction': 'forward',
    aid: '1',
    'lavfi-complex': '',
  });
  sent.length = 0;
  probes.length = 0;
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  backStepMs = 300;
  nextLanding = null;
  hold = null;
  heldMoves = true;
  seekGate = null;
  probeGate = null;
  onSet = null;
  swallowSteps = 0;
  torrentState.buffered = [];
  frameStep.enabled = true;
  player.paused = true;
  delete props.pause;
  player.loopA = player.loopB = null;
  open('/films/long-gop.webm');
});

describe('a step back', () => {
  it('takes the decoder to software before the first seek, and only once', async () => {
    await frameStepBy(-1);
    expect(sent.slice(0, 2)).toEqual(['set file-local-options/hwdec=no', 'cmd frame-back-step']);
    expect(probes).toEqual([{ path: '/films/long-gop.webm', pos: 34.5 }]);
  });

  it('decodes backward from the second press on a slow file', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    await frameStepBy(-1);
    expect(sent).toEqual([
      `set file-local-options/video-reversal-buffer=${4 * 1024 ** 3}`,
      'set file-local-options/aid=no',
      'set file-local-options/play-direction=backward',
      'cmd frame-step 1 mute',
    ]);
    expect(frameStep.reverse).toBe(true);
    sent.length = 0;
    await frameStepBy(-1);
    expect(sent).toEqual(['cmd frame-step 1 mute']);
  });

  it('stays native while steps back alternate with steps forward', async () => {
    await frameStepBy(-1);
    await frameStepBy(1);
    await frameStepBy(-1);
    await frameStepBy(1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.filter((s) => s === 'cmd frame-back-step')).toHaveLength(3);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
  });

  it('lets a later slow step overturn a fast first one', async () => {
    backStepMs = 40;
    await frameStepBy(-1);
    backStepMs = 300;
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
  });

  it('stays native on a file where a step back is cheap', async () => {
    backStepMs = 40;
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.filter((s) => s === 'cmd frame-back-step')).toHaveLength(2);
  });

  it('stays native when the viewer switched it off, and reads nothing for it', async () => {
    frameStep.enabled = false;
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(probes).toEqual([]);
  });

  it('steps natively rather than wait long for the probe, and uses it at the next press', async () => {
    let answer!: () => void;
    probeGate = new Promise((r) => (answer = r));
    await frameStepBy(-1);
    sent.length = 0;
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent).toContain('cmd frame-back-step');
    answer();
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
  });

  it('lets a seek made mid-step go once mpv is forward, with the track still saved', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const step = frameStepBy(-1);
    await new Promise((r) => setTimeout(r, 10));
    const turn = frameStepBeforeSeek();
    expect(turn).not.toBeNull();
    await turn;
    // Asked again, as `issueSeek` does: the seek goes now, it is not sent round.
    expect(frameStepBeforeSeek()).toBeNull();
    hold = null;
    release();
    await step;
  });

  it('does not correct a new file with the landing of the old one', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    nextLanding = 10; // a bad landing, which would be corrected with a seek
    const step = frameStepBy(-1);
    await new Promise((r) => setTimeout(r, 10));
    open('/films/next-episode.webm');
    // Far from the old step's target, so an unguarded step would correct it.
    props['time-pos'] = 120;
    hold = null;
    release();
    await step;
    expect(sent.filter((c) => c.startsWith('cmd seek'))).toEqual([]);
  });

  it('measures the groups again after a seek, rather than trust the first position', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    await frameStepBeforeSeek();
    props['time-pos'] = 74.5; // a seek into the long group
    sent.length = 0;
    await frameStepBy(-1);
    expect(probes.map((p) => p.pos)).toEqual([34.5, 74.5]);
    // A hundred-second group does not fit the buffer: native, not backward.
    expect(frameStep.reverse).toBe(false);
    expect(sent).toContain('cmd frame-back-step');
  });

  it('counts the last group to the end of the file', async () => {
    props['time-pos'] = 250;
    await frameStepBy(-1);
    await frameStepBy(-1);
    // 200 s to 3600 s of decoded 1080p60 does not fit: native.
    expect(frameStep.reverse).toBe(false);
  });

  it('measures the groups it walks back into, and stays backward while they fit', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    props['time-pos'] = 29.5; // walked back out of the group measured at 34.5
    sent.length = 0;
    await frameStepBy(-1);
    expect(probes.map((p) => p.pos)).toEqual([34.5, 29.5]);
    expect(frameStep.reverse).toBe(true);
    expect(sent).toEqual(['cmd frame-step 1 mute']);
  });

  it('does not turn after somebody else resumed while it waited for the probe', async () => {
    let answer!: () => void;
    probeGate = new Promise((r) => (answer = r));
    await frameStepBy(-1);
    sent.length = 0;
    const second = frameStepBy(-1);
    await new Promise((r) => setTimeout(r, 10));
    player.paused = false; // the room resumed
    props.pause = false;
    frameStepNotePause();
    answer();
    await second;
    expect(frameStep.reverse).toBe(false);
    expect(sent.some((c) => c.includes('play-direction=backward'))).toBe(false);
  });

  it('never switches the track off when a resume cancels the turn while it is being set up', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    onSet = (name) => {
      if (name === 'file-local-options/video-reversal-buffer') {
        onSet = null;
        // Play, pressed before the track is switched off: nothing to give back yet.
        void fs.frameStepBeforePlay();
        player.paused = false;
      }
    };
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.some((c) => c.includes('play-direction=backward'))).toBe(false);
    // The track is never switched off at all.
    expect(sent.filter((c) => c.startsWith('set file-local-options/aid'))).toEqual([]);
  });

  it('gives the track back when the switch goes off as the track is switched off', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    onSet = (name, value) => {
      if (name === 'file-local-options/aid' && value === 'no') {
        onSet = null;
        fs.setFastBackStep(false);
      }
    };
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.some((c) => c.includes('play-direction=backward'))).toBe(false);
    expect(sent.filter((c) => c.startsWith('set file-local-options/aid'))).toEqual([
      'set file-local-options/aid=no',
      'set file-local-options/aid=1',
    ]);
  });

  it('does not turn after somebody else resumed while the track was being switched off', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    onSet = (name, value) => {
      if (name === 'file-local-options/aid' && value === 'no') {
        onSet = null;
        player.paused = false; // the room resumed, writing pause directly
        props.pause = false;
        frameStepNotePause();
      }
    };
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.some((c) => c.includes('play-direction=backward'))).toBe(false);
    expect(sent).toContain('set file-local-options/aid=1');
  });

  it('steps natively, sound and all, when mpv refuses to turn backward', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    onSet = (name, value) => {
      if (name === 'file-local-options/play-direction' && value === 'backward') throw new Error('refused');
    };
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent).toContain('set file-local-options/aid=1');
    expect(sent).toContain('cmd frame-back-step');
    expect(sent.some((c) => c.startsWith('cmd frame-step'))).toBe(false);
  });

  it('never turns backward on a reversal buffer mpv refused', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    onSet = (name) => {
      if (name === 'file-local-options/video-reversal-buffer') throw new Error('refused');
    };
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
    expect(sent.some((c) => c.includes('play-direction'))).toBe(false);
    expect(sent.some((c) => c.startsWith('set file-local-options/aid'))).toBe(false);
    expect(sent).toContain('cmd frame-back-step');
  });

  it('does not step a new file that opened while the step turned forward', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    frameStep.enabled = false; // the next step turns forward and would go native
    let landed!: () => void;
    seekGate = new Promise((r) => (landed = r));
    const step = frameStepBy(-1);
    await new Promise((r) => setTimeout(r, 10));
    open('/films/next-episode.webm');
    seekGate = null;
    landed();
    await step;
    expect(sent).not.toContain('cmd frame-back-step');
  });

  it('keeps the session backward, and the track off, when mpv refuses the turn forward', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    onSet = (name, value) => {
      if (name === 'file-local-options/play-direction' && value === 'forward') throw new Error('refused');
    };
    // The play and the seek fail rather than run backward, once each, no loop.
    await expect(fs.frameStepBeforePlay()).rejects.toThrow();
    await expect(frameStepBeforeSeek()).rejects.toThrow();
    expect(frameStep.reverse).toBe(true);
    expect(sent).not.toContain('set file-local-options/aid=1');
    // Nor does a step forward, which would run back: nothing is sent past the turn.
    sent.length = 0;
    await frameStepBy(1);
    expect(sent).toEqual(['set file-local-options/play-direction=forward']);
    // Accepted the next time: forward, then the track.
    onSet = null;
    sent.length = 0;
    await fs.frameStepBeforePlay();
    expect(frameStep.reverse).toBe(false);
    expect(sent.indexOf('set file-local-options/play-direction=forward')).toBeLessThan(
      sent.indexOf('set file-local-options/aid=1'),
    );
  });

  it('keeps the track to give back when mpv refuses it, and gives it at the next clean-up', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(true);
    onSet = (name, value) => {
      if (name === 'file-local-options/aid' && value === '1') throw new Error('refused');
    };
    await fs.frameStepBeforePlay();
    expect(frameStep.reverse).toBe(false);
    onSet = null;
    sent.length = 0;
    // Still owed: the next seek gives it back.
    await frameStepBeforeSeek();
    expect(sent).toContain('set file-local-options/aid=1');
  });

  it('does nothing to a new file with the probe of the old one', async () => {
    let answer!: () => void;
    probeGate = new Promise((r) => (answer = r));
    await frameStepBy(-1);
    const second = frameStepBy(-1);
    await new Promise((r) => setTimeout(r, 50));
    open('/films/next-episode.webm');
    answer();
    await second;
    expect(frameStep.reverse).toBe(false);
    expect(sent).toEqual([]);
  });

  it('never probes or reverses a stream', async () => {
    open('https://example.invalid/video');
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(probes).toEqual([]);
    expect(frameStep.reverse).toBe(false);
  });

  it('takes a 4K picture to software and decodes it backward like any other', async () => {
    props['video-params/w'] = 3840;
    props['video-params/h'] = 2160;
    // A 4K group of two seconds fits; ten would not inside 4 GiB.
    await frameStepBy(-1);
    expect(sent).toContain('set file-local-options/hwdec=no');
  });

  it('decodes a torrent backward once its file has fully arrived, probing it on disk', async () => {
    torrentFile = { path: '/cache/torrents/x/episode.mkv', complete: true };
    open(TORRENT);
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(probes).toEqual([{ path: '/cache/torrents/x/episode.mkv', pos: 34.5 }]);
    expect(frameStep.reverse).toBe(true);
  });

  it('stays native on a torrent still downloading where the stretch behind has not arrived', async () => {
    torrentFile = { path: '/cache/torrents/x/episode.mkv', complete: false };
    open(TORRENT);
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(probes).toEqual([]);
    expect(frameStep.reverse).toBe(false);
    // Software decoding still applies: it needs nothing from the disk.
    expect(sent[0]).toBe('set file-local-options/hwdec=no');
  });

  it('never probes a torrent still downloading, and decodes it backward once it has arrived', async () => {
    torrentFile = { path: '/cache/torrents/x/episode.mkv', complete: false };
    open(TORRENT);
    // Even with everything behind the position there: a hole reads as zeros,
    // and the demuxer cannot be kept out of one.
    torrentState.buffered = [[0, 0.5]];
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(probes).toEqual([]);
    expect(frameStep.reverse).toBe(false);
    // The last piece arrives: asked again, not given up on.
    torrentFile = { path: '/cache/torrents/x/episode.mkv', complete: true };
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(probes).toHaveLength(1);
    expect(frameStep.reverse).toBe(true);
  });

  it('says it is waiting when a step on a downloading torrent takes over a second', async () => {
    torrentFile = { path: '/cache/torrents/x/episode.mkv', complete: false };
    open(TORRENT);
    await frameStepBy(-1); // the decoder is in software from here
    vi.useFakeTimers();
    try {
      let release!: () => void;
      hold = new Promise((r) => (release = r));
      const step = frameStepBy(-1);
      await vi.advanceTimersByTimeAsync(1100);
      expect(osd.osd()?.text).toBe(t('step.waiting_data'));
      hold = null;
      release();
      await step;
      expect(osd.osd()).toBeNull();
      // And when the data never came, it says so instead of vanishing.
      heldMoves = false;
      hold = new Promise((r) => (release = r));
      const stuck = frameStepBy(-1);
      await vi.advanceTimersByTimeAsync(1100);
      hold = null;
      release();
      await stuck;
      expect(osd.osd()?.text).toBe(t('step.no_data'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing on the first frame', async () => {
    props['time-pos'] = 0;
    await frameStepBy(-1);
    expect(sent).toEqual([]);
  });
});

describe('a bad landing', () => {
  it('turns forward, puts the picture where it belonged, and gives up on the file', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1); // enters
    const before = props['time-pos'] as number;
    nextLanding = before - 5; // the buffer overflowed
    sent.length = 0;
    await frameStepBy(-1);
    expect(sent).toEqual([
      'cmd frame-step 1 mute',
      'set file-local-options/play-direction=forward',
      `cmd seek ${before - FRAME} absolute+exact`,
    ]);
    expect(frameStep.reverse).toBe(false);
    sent.length = 0;
    await frameStepBy(-1);
    expect(sent).toEqual(['cmd frame-back-step']);
  });
});

describe('leaving a session', () => {
  it('turns forward before giving the decoder back, both before the seek', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    sent.length = 0;
    const settle = frameStepBeforeSeek();
    expect(settle).not.toBeNull();
    await settle;
    expect(sent).toEqual([
      'set file-local-options/play-direction=forward',
      'set file-local-options/aid=1',
      'set file-local-options/hwdec=auto-safe',
    ]);
    expect(frameStepBeforeSeek()).toBeNull();
  });

  it('never gives the sound back before turning forward', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    await fs.frameStepBeforePlay();
    const turn = sent.indexOf('set file-local-options/play-direction=forward');
    expect(turn).toBeGreaterThanOrEqual(0);
    expect(sent.indexOf('set file-local-options/aid=1')).toBeGreaterThan(turn);
  });

  it('does not decode backward while several audio tracks are mixed', async () => {
    props['lavfi-complex'] = '[aid1] [aid2] amix [ao]';
    await frameStepBy(-1);
    await frameStepBy(-1);
    expect(frameStep.reverse).toBe(false);
  });

  it('turns forward before a step forward', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    sent.length = 0;
    await frameStepBy(1);
    expect(sent).toEqual(['set file-local-options/play-direction=forward', 'cmd frame-step 1 mute']);
  });

  it('keeps software through playback and gives the decoder back at the next pause', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    sent.length = 0;
    clock += 1000;
    player.paused = false;
    frameStepNotePause();
    // Somebody else started playback while mpv was going backward: turned
    // forward, then the sound given back — in that order.
    await vi.waitFor(() =>
      expect(sent).toEqual(['set file-local-options/play-direction=forward', 'set file-local-options/aid=1']),
    );
    // Once the turn is in, a seek during playback does not touch the decoder:
    // a change now would feed the new decoder mid-group packets.
    await vi.waitFor(() => expect(frameStepBeforeSeek()).toBeNull());
    sent.length = 0;
    player.paused = true;
    frameStepNotePause();
    await Promise.resolve();
    expect(sent).toEqual(['set file-local-options/hwdec=auto-safe']);
  });

  it('gives the decoder back before our own play control unpauses', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    sent.length = 0;
    const before = fs.frameStepBeforePlay();
    expect(before).not.toBeNull();
    await before;
    expect(sent).toEqual([
      'set file-local-options/play-direction=forward',
      'set file-local-options/aid=1',
      'set file-local-options/hwdec=auto-safe',
    ]);
    // Nothing left for the resume itself to undo, and nothing at the pause after.
    expect(fs.frameStepBeforePlay()).toBeNull();
    sent.length = 0;
    player.paused = false;
    frameStepNotePause();
    player.paused = true;
    frameStepNotePause();
    await Promise.resolve();
    expect(sent).toEqual([]);
  });

  it('gives the decoder back with a seek made while paused', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    await frameStepBeforeSeek();
    expect(sent).toEqual(['set file-local-options/hwdec=auto-safe']);
  });

  it('does not give the decoder back at the pause its own step makes', async () => {
    await frameStepBy(-1);
    sent.length = 0;
    frameStepNotePause();
    expect(sent).toEqual([]);
  });

  it('forgets everything on a new file, where mpv has reset the options itself', async () => {
    await frameStepBy(-1);
    await frameStepBy(-1);
    open('/films/next.webm');
    expect(frameStep.reverse).toBe(false);
    expect(frameStepBeforeSeek()).toBeNull();
  });
});

describe('a step pressed while a seek is still running', () => {
  it('waits for the seek to land before it steps', async () => {
    open('/films/short-gop.mp4', 'no');
    props.seeking = true as unknown as number;
    let land!: () => void;
    seekGate = new Promise((r) => (land = r));
    const step = frameStepBy(1);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(sent).not.toContain('cmd frame-step 1 mute');
    props.seeking = false as unknown as number;
    land();
    await step;
    expect(sent).toContain('cmd frame-step 1 mute');
    expect(props['time-pos']).toBeCloseTo(34.5 + FRAME);
  });

  it('does not wait when nothing is seeking', async () => {
    open('/films/short-gop.mp4', 'no');
    props.seeking = false as unknown as number;
    seekGate = new Promise(() => {});
    await frameStepBy(1);
    expect(sent).toContain('cmd frame-step 1 mute');
  });
});

describe('a step swallowed by a seek mpv starts after the one it waited for', () => {
  const steps = () => sent.filter((s) => s === 'cmd frame-step 1 mute').length;

  it('steps once more when that seek lands with the position where it was', async () => {
    open('/films/short-gop.mp4', 'no');
    props.seeking = false as unknown as number;
    swallowSteps = 1;
    await frameStepBy(1);
    expect(steps()).toBe(2);
    expect(props['time-pos']).toBeCloseTo(34.5 + FRAME);
  });

  it('steps again only once, and gives the keys back', async () => {
    open('/films/short-gop.mp4', 'no');
    props.seeking = false as unknown as number;
    swallowSteps = 2;
    await frameStepBy(1);
    expect(steps()).toBe(2);
    await frameStepBy(1);
    expect(steps()).toBe(3);
    expect(props['time-pos']).toBeCloseTo(34.5 + FRAME);
  });

  it('does not step again when no seek landed', async () => {
    open('/films/short-gop.mp4', 'no');
    props.seeking = false as unknown as number;
    seekGate = new Promise(() => {});
    swallowSteps = 1;
    await frameStepBy(1);
    expect(steps()).toBe(1);
  });
});
