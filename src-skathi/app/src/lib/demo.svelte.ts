/**
 * The demo state: the interface shown as if a film were playing, over a
 * picture that is nobody's file. Onboarding uses it as its live preview.
 *
 * Underneath, mpv plays a synthetic source (a black picture that never ends)
 * with a shader that draws over it, so the backdrop goes down the path of a
 * real video: the same layer, the same glass over it. What the control bar
 * says meanwhile is made up here, since that source has no length, no title
 * and no chapters worth showing.
 *
 * **Nothing of it may be remembered.** To the rest of the player a demo is a
 * file like any other, and a file is recorded: its position, its title, the
 * system's Now Playing, the window's title. Each of those asks `demo.on` or
 * `isDemoSource` first. The mirrors hold the made-up values against mpv's own
 * reports (`holdsMirror`), so nothing downstream needs to know which is which.
 *
 * A leaf: it imports mpv's commands and nothing of the player's.
 */

import { windowPictureGate, windowPictureLaidOut, windowPictureShown } from '$host/window';
import { command, getProperty } from '$host/mpv';

import { demoAudioGraph, demoFileGraph, type DemoSound } from './demo-audio';
import { sunArg, sunPicture, type Sun } from './demo-sun';

/// The source: libavfilter's `color`, an endless black picture whose size
/// and frame rate are the backdrop's level (`demo-sun.ts`); the frame rate is
/// the shader's clock. Its shape is not the picture's: the demo stretches it
/// over the window (`keepaspect=no`) and the shader lays the picture out in
/// the window's own pixels, so there is no letterbox in a window of any shape.
const PREFIX = 'av://lavfi:';
function picture(sun: Sun): string {
  return `${PREFIX}${sunPicture(sun)}`;
}

/// The source with a sound under the picture: the same graph with a second
/// output, the ambience (`demo-audio.ts`): the shipped loop read from `file`,
/// or a synthetic candidate. One source, so the picture and the sound start,
/// pause and stop together, and stopping the demo is still one `stop`. The
/// shipped loop without its file is a silent demo.
function demoSource(sun: Sun, audio: DemoSound, file: string | null): string {
  const bare = picture(sun);
  if (audio === 'file') return file ? `${bare}[out0];${demoFileGraph(file, 'out1')}` : bare;
  return audio ? `${bare}[out0];${demoAudioGraph(audio, 'out1')}` : bare;
}

/// Whether a path is the demo's. By prefix, so a stored value or a late event
/// is recognised whatever the size in it was.
export function isDemoSource(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

/// What the bar shows. An invented name in the shape of a release's, a place
/// a third of the way in, chapters, and a band of "downloaded" ahead of the
/// playhead, so every part of the seekbar has something to draw.
export const DEMO = {
  title: 'Solar.Surface.Close-Up.2160p.HDR10.mkv',
  position: 18 * 60 + 42,
  duration: 52 * 60 + 10,
  chapters: [
    { index: 0, time: 0, title: 'Limb' },
    { index: 1, time: 7 * 60 + 5, title: 'Filaments' },
    { index: 2, time: 16 * 60 + 30, title: 'Active regions' },
    { index: 3, time: 29 * 60 + 48, title: 'Prominences' },
    { index: 4, time: 41 * 60 + 12, title: 'Corona' },
  ],
  buffered: [[0.3, 0.52]] as [number, number][],
} as const;

class Demo {
  on = $state(false);
  /// The ambience a demo plays: the shipped loop unless the host's
  /// `FPUI_ONBOARDING_AUDIO` says otherwise (`off`, or a synthetic candidate's
  /// name to compare it with). It is only the source's graph: nothing here
  /// touches the volume or the mute, which stay the viewer's own. The sound
  /// arrives by the graph's own fade and is as loud as the viewer's volume
  /// makes a quiet recording.
  audio = $state<DemoSound>('file');
  /// mpv has the demo's sound: its track is selected. Not the same as having
  /// asked for one. A file that is missing, a build of FFmpeg without one of
  /// the graph's filters, an output device that would not open: each leaves a
  /// silent demo, and none of them is the viewer's to be told about.
  heard = $state(false);
  /// How finely the backdrop is drawn (`demo-sun.ts`): the default level
  /// unless the host's `FPUI_ONBOARDING_SUN` says otherwise.
  sun = $state<Sun>(sunArg(''));

  /// Whether a demo with a sound is up. Then the volume is worth having: the
  /// slider, the mute button, the wheel and the volume keys act as they do
  /// over a film, on the viewer's real volume, which is kept afterwards like
  /// any other change of it. Without one they are as inert as the rest.
  get sound(): boolean {
    return this.on && this.heard;
  }
  /// Paused by the viewer trying a click on the Habits step (`pauseDemo`), apart from the park.
  paused = $state(false);
}

export const demo = new Demo();

/// The mirrors a demo answers for itself. `time-pos` is not held but moved:
/// the playhead creeps on from the made-up position, as a film's would.
const HELD = new Set(['duration', 'media-title', 'chapter', 'chapter-list/count']);

/// Whether mpv's report of this property stays out of its mirror.
export function holdsMirror(name: string): boolean {
  return demo.on && HELD.has(name);
}

/// The made-up position the source's zero stands for. It moves when the
/// viewer drags the demo's playhead (`demoSeek`); mpv is never asked to seek,
/// the source has nowhere to go.
let origin: number = DEMO.position;
/// mpv's last report of its own position.
let mpvAt = 0;

/// A demo's position for mpv's: the source counts from zero.
export function demoPosition(mpvPos: number): number {
  mpvAt = mpvPos;
  return Math.max(0, Math.min(DEMO.duration - 1, origin + mpvPos));
}

/// Put the demo's playhead at a time of its made-up film. It creeps on from
/// there. Answers the position the bar should show.
export function demoSeek(to: number): number {
  origin = Math.max(0, Math.min(DEMO.duration - 1, to)) - mpvAt;
  return demoPosition(mpvAt);
}

/// The chapter a time of the made-up film lies in.
export function demoChapterAt(time: number): number {
  let at = 0;
  for (const c of DEMO.chapters) if (c.time <= time) at = c.index;
  return at;
}

/// The unit the backdrop is laid out in: the window's height, or this much of
/// its width where that is less (the shader's own `min(h, 0.75 w)`).
const LAYOUT_UNIT = 0.75;

/// Tell the host that the picture is laid out in the window, from its middle,
/// in that unit, or that it no longer is. A fullscreen transition holds one
/// frame and scales it; for a film that is fitted into the changing box, and
/// for this picture it has to be scaled about the middle by the unit's ratio
/// instead, or the last held frame and the first new one differ and the
/// transition ends on a jump. Not every host has the call.
function laidOut(on: boolean) {
  void windowPictureLaidOut({ unit: on ? LAYOUT_UNIT : 0 }).catch(() => {});
}

/// The shader list, its options and `keepaspect` as they were before the
/// demo: a viewer's own, from their mpv.conf, come back when it ends.
let saved: { shaders: string; opts: string; keepaspect: string } | null = null;

/// Whether the source now loading was asked for with a sound: what a failure
/// to open it is answered by.
let withSound = false;

/// The demo's own gain, an audio filter of its own beside whatever the viewer
/// has: what lets the sound step back while the player is not being looked at
/// (`demoGain`) without the volume or the mute being touched. Named, so that
/// it can be told a level and taken out again.
const GAIN = 'fpdemo';
let gain = 1;
/// The sound waits for its picture: a host that can say when the demo's first
/// frame is on screen (`window_picture_gate`) has the demo start silent, and
/// the sound comes in when that frame is there (`window_picture_shown`). mpv
/// starts the audio when the first frame is queued, and the frame is drawn
/// after that: by the time of a shader's first compile, and behind a window
/// that is not up yet at a start, the music played to nothing for a second or
/// two. A host without the call answers nothing and the sound starts with the
/// source, as it did.
let held = false;
/// The level asked for meanwhile (`demoGain`), given when the wait ends.
let wanted = 1;
/// How long the sound takes to come in once its picture is there.
const SOUND_IN_MS = 600;
let gainTimer: ReturnType<typeof setInterval> | undefined;
/// The demo was paused from here (a window nobody can see), not by anybody's
/// choice: the one pause that is undone from here.
let parked = false;

/**
 * Take the demo's sound to a level (0..1 of itself) over `ms`, in steps too
 * small to be heard as steps: 25 ms apart, so a fade of half a second is
 * twenty of them, each a twentieth of a sound whose peaks are under a quarter
 * of full scale. The level reaches mpv's filter chain, which runs a fifth of
 * a second ahead of the output: the fade is heard that much later, whole.
 */
export function demoGain(to: number, ms: number) {
  clearInterval(gainTimer);
  gainTimer = undefined;
  if (!demo.on) return;
  if (held) {
    wanted = to;
    return;
  }
  const from = gain;
  const steps = Math.max(1, Math.round(ms / 25));
  let k = 0;
  const step = () => {
    k += 1;
    gain = from + ((to - from) * k) / steps;
    void command('af-command', [GAIN, 'volume', gain.toFixed(4)]).catch(() => {});
    if (k >= steps) {
      clearInterval(gainTimer);
      gainTimer = undefined;
    }
  };
  if (steps === 1) step();
  else gainTimer = setInterval(step, 25);
}

/// The level the demo's sound is at, or on its way through.
export function demoGainNow(): number {
  return gain;
}

/**
 * Stop the demo's clock while its window cannot be seen, or start it again.
 * The sun costs a quarter of a core to draw, for nobody. Only a pause made
 * here is undone here.
 */
export async function parkDemo(on: boolean) {
  if (!demo.on || parked === on) return;
  parked = on;
  await command('set', ['pause', on || demo.paused ? 'yes' : 'no']).catch(() => {});
}

/**
 * The viewer's pause of the demo, from a click tried on the Habits step: the sun and its sound stop
 * where they are (mpv's pause of the source, as a film's), and go on when it is undone. Undone on every
 * way out of that step (Onboarding.svelte's step change, `finishOnboarding`, `yieldToFile`); a park
 * while it holds leaves it paused on the way back.
 */
export async function pauseDemo(on: boolean) {
  if (!demo.on || demo.paused === on) return;
  demo.paused = on;
  await command('set', ['pause', on || parked ? 'yes' : 'no']).catch(() => {});
}

async function dropGain() {
  clearInterval(gainTimer);
  gainTimer = undefined;
  gain = 1;
  held = false;
  await command('af', ['remove', `@${GAIN}`]).catch(() => {});
}

/**
 * mpv loaded the demo's source. Whether it has a sound is read, not assumed:
 * the track is there and selected, or the demo is a silent one. Read again a
 * moment later, because an output device that will not open drops the track
 * after the file has loaded.
 */
export async function demoLoaded() {
  const read = async () => {
    if (!demo.on) return;
    const aid = withSound ? await getProperty('aid', 'string').catch(() => 'no') : 'no';
    if (demo.on) demo.heard = !!aid && aid !== 'no' && aid !== 'auto';
  };
  await read();
  setTimeout(() => void read(), 1500);
}

/**
 * mpv could not open the demo's source. With a sound in it, the sound is the
 * likeliest reason (the file is gone, this FFmpeg lacks a filter the graph
 * names): the picture is asked for again alone, and nothing is said. Answers
 * whether the failure was taken care of.
 */
export function demoFailed(): boolean {
  if (!demo.on || !withSound) return false;
  withSound = false;
  demo.heard = false;
  console.warn('demo: the source with its sound did not open; playing the picture alone');
  void dropGain();
  void command('loadfile', [picture(demo.sun)]).catch(() => {});
  return true;
}

/**
 * Start the backdrop. The shader goes in before the file, so the first frame
 * mpv shows is already drawn by it. The list is replaced, not added to:
 * `glsl-shaders` is an option, it outlives the file that set it, and an
 * upscaler left from the last film would run over the sun.
 */
export async function startDemo(shader: string, opts = '', audioFile: string | null = null) {
  demo.on = true;
  demo.heard = false;
  parked = false;
  demo.paused = false;
  origin = DEMO.position;
  mpvAt = 0;
  try {
    saved = {
      shaders: (await getProperty('glsl-shaders', 'string').catch(() => '')) ?? '',
      opts: (await getProperty('glsl-shader-opts', 'string').catch(() => '')) ?? '',
      keepaspect: (await getProperty('keepaspect', 'string').catch(() => '')) || 'yes',
    };
    await command('change-list', ['glsl-shaders', 'clr', '']);
    await command('change-list', ['glsl-shaders', 'append', shader]);
    await command('set', ['glsl-shader-opts', opts]);
    await command('set', ['keepaspect', 'no']);
    laidOut(true);
    await command('set', ['pause', 'no']);
    const source = demoSource(demo.sun, demo.audio, audioFile);
    withSound = source !== picture(demo.sun);
    if (withSound) {
      // Before the file, so that the chain is built once, with it in place.
      held = (await windowPictureGate().catch(() => false)) === true;
      wanted = 1;
      gain = held ? 0 : 1;
      await command('af', ['remove', `@${GAIN}`]).catch(() => {});
      await command('af', ['add', `@${GAIN}:lavfi=[volume=${held ? '0.0' : '1.0'}]`]).catch(() => {});
    }
    await command('loadfile', [source]);
    if (held) {
      void windowPictureShown()
        .catch(() => {})
        .then(() => {
          if (!held) return;
          held = false;
          demoGain(wanted, SOUND_IN_MS);
        });
    }
  } catch (e) {
    await restoreShaders();
    demo.on = false;
    throw e;
  }
}

/// mpv's shader list and the picture's shape back to what they were. `set`
/// takes the list in the form the property was read in. Called before a real
/// file is shown: a film stretched to the window would be the demo's option
/// outliving it.
export async function restoreShaders() {
  const was = saved ?? { shaders: '', opts: '', keepaspect: 'yes' };
  saved = null;
  laidOut(false);
  await command('set', ['keepaspect', was.keepaspect]).catch(() => {});
  await command('set', ['glsl-shaders', was.shaders]).catch(() => {});
  await command('set', ['glsl-shader-opts', was.opts]).catch(() => {});
  // The demo's gain and its own pause go the same way, for the same reason.
  await dropGain();
  if (parked || demo.paused) {
    parked = false;
    demo.paused = false;
    await command('set', ['pause', 'no']).catch(() => {});
  }
  withSound = false;
}

/// Stop it and leave mpv as it was found: its shaders back, nothing loaded.
/// The flag goes last, after mpv has let go of the source, so the reports of
/// its going are still a demo's.
export async function stopDemo() {
  if (!demo.on) return;
  await command('stop').catch(() => {});
  await restoreShaders();
  demo.on = false;
  demo.heard = false;
}
