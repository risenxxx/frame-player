/**
 * Onboarding: one panel shown over the player at its first start, with the
 * player itself as the preview of what is being chosen on it.
 *
 * **The steps are a list** (`onboarding-steps.ts`), walked back and forth; a
 * new step is a new entry there and a branch in `Onboarding.svelte`. Which of
 * them a run has is decided as it opens: the look always, the import only
 * where the host found something to import.
 *
 * While it is up the interface is in its demo state (`demo.svelte.ts`): a sun
 * drawn by mpv under the page where a film would be, the control bar held
 * shown with made-up values, nothing of it recorded anywhere. Leaving, by the
 * panel's button or by skipping, keeps what was chosen (each pick was
 * stored as it was made), stops the sun and brings the start screen back.
 *
 * It starts by itself only where there is nothing to interrupt: at a start
 * with no file, when it has never been finished. A start with a file plays
 * the file, and onboarding waits for the next start without one.
 */

import { mainWindow } from '$host/window';
import { getProperty } from '$host/mpv';
import { IS_MAC } from '$host/platform';

import { showOsd } from './osd.svelte';
import { showTime } from './playback.svelte';
import { appearance } from './appearance.svelte';
import {
  DEMO,
  demo,
  demoChapterAt,
  demoFailed,
  demoGain,
  demoLoaded,
  demoSeek,
  isDemoSource,
  parkDemo,
  pauseDemo,
  restoreShaders,
  startDemo,
  stopDemo,
} from './demo.svelte';
import { AMBIENCE_FILE } from './demo-audio';
import { DEMO_FRAME } from './demo-frame';
import { locale, t } from './i18n.svelte';
import { importV1, lookForVersion1, runImport, unwatchVersion1 } from './import-v1.svelte';
import { onboardingHeight } from './onboarding-size';
import { moveStep, stepsFor, type OnboardingStep, ALL_STEPS } from './onboarding-steps';
import { canSetDefault, defaultApp, makeDefault } from './default-app.svelte';
import { overlays } from './overlays.svelte';
import { loadChapters, player, resyncState, startPlayer } from './player.svelte';
import { onSeekHover, seek } from './seek.svelte';
import { backToStart, enterStartScreen } from './start-screen.svelte';
import { maybeStartThumbs, stageThumbs, thumbs, unstageThumbs } from './thumbs.svelte';
import { torrent } from './torrent.svelte';
import { restoreUpscale, shaderFile, upscaleForget } from './upscale.svelte';
import { growWindow, ungrowWindow } from './window-prefs.svelte';

const DONE_KEY = 'frameplayer.onboardingDone';
/// The step to open at after the restart an import ends with.
const RESUME_KEY = 'frameplayer.onboardingResume';
/// How strong the halo around the sun is (the shader's `sun_glow`): the one
/// number to turn for a warmer or a darker room. 0 is the thin corona alone.
const SUN_GLOW = 1.4;
/// Where the sun stands, from the window's middle, in the unit its radius is
/// in (the window's height, or three quarters of its width in a window
/// narrower than 4:3): left of the middle and low, so the panel at the top
/// right covers sky and the control bar lies across the disc's lower limb,
/// which is what shows the glass bending the picture. In the default window
/// that is where 0.40 of the width and 0.47 of the height were.
const SUN = `sun_x=-0.166,sun_y=-0.03,sun_r=0.42,sun_detail=1.1,sun_glow=${SUN_GLOW}`;

class Onboarding {
  active = $state(false);
  /// The testing switch (the host's `FPUI_ONBOARDING=always`, or a build made
  /// with it): every start without a file opens it, finished or not.
  always = $state(false);
  /// This run's steps, in order (decided by `startOnboarding`).
  steps = $state<OnboardingStep[]>(stepsFor({ canImport: false, looks: true }));
  index = $state(0);
  /// The seek preview held open over the bar, so a choice of its place can
  /// be seen without a pointer on the seekbar.
  previewHeld = $state(false);
  /// A right click while onboarding is up: where the menu that says the real one comes later stands
  /// (Onboarding.svelte), or nothing.
  menuAt = $state<{ x: number; y: number } | null>(null);
  /// macOS, the last step's switch: the player takes its video types when the last step's button
  /// is pressed (`nextStep`), never earlier and never by skipping.
  takeVideos = $state(true);

  get step(): OnboardingStep {
    return this.steps[this.index];
  }
  get first(): boolean {
    return this.index === 0;
  }
  get last(): boolean {
    return this.index === this.steps.length - 1;
  }
}

export const onboarding = new Onboarding();

function isDone(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === '1';
  } catch {
    // Storage that cannot be read cannot be written: asking at every start
    // would be worse than never asking.
    return true;
  }
}

function markDone() {
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    // it will be offered again
  }
}

/// Whether there is an onboarding to show at all: it is built around a look
/// the host has to be able to draw.
export function onboardingOffered(): boolean {
  return appearance.host.panel && appearance.caps.panel;
}

/**
 * Whether a start should open it: never over a file, and once it has been
 * finished only under the testing switch.
 */
export function onboardingDue(hasFile: boolean): boolean {
  if (hasFile || !onboardingOffered()) return false;
  // A set-up that an import restarted in the middle goes on, done before or not.
  return onboarding.always || !isDone() || resumeWaits();
}

/// The mirrors a demo answers for (see `holdsMirror`), and the band a torrent
/// would have on disk.
function dressBar() {
  player.duration = DEMO.duration;
  player.mediaTitle = DEMO.title;
  player.chapters = DEMO.chapters.map((c) => ({ ...c }));
  player.chapterIndex = 2;
  torrent.buffered = DEMO.buffered.map((b) => [b[0], b[1]] as [number, number]);
}

function undressBar() {
  player.duration = 0;
  player.mediaTitle = null;
  player.chapters = [];
  player.chapterIndex = -1;
  torrent.buffered = [];
}

let holdTimer: ReturnType<typeof setTimeout> | undefined;
/// Where along the seekbar the held preview stands: left of the panel, in a
/// chapter of its own.
const HOLD_AT = 0.46;
/// The pointer is over the demo's seekbar (the shield says so).
let hovering = false;

/// The preview's frame: one still of the backdrop for every position, since
/// the thumbnail service has nothing to decode from a synthetic source. The
/// demo owns the preview whole (`stageThumbs`): no request reaches the service
/// while it is up, and one sent for the film that was playing before it is
/// dropped when it answers.
function dressPreview() {
  if (thumbs.available && thumbs.src === DEMO_FRAME && thumbs.base === DEMO_FRAME) return;
  stageThumbs(DEMO_FRAME);
}

/// The preview at a place along the bar, through the seekbar's own hover: its
/// size, its clamping at the ends, the time and the chapter are the real ones.
function previewAt(clientX: number) {
  const wrap = seek.wrapEl;
  if (!wrap) return;
  dressPreview();
  onSeekHover({ currentTarget: wrap, clientX } as unknown as MouseEvent);
}

function placeHeld() {
  const rect = seek.wrapEl?.getBoundingClientRect();
  if (rect) previewAt(rect.left + rect.width * HOLD_AT);
}

/**
 * Hold the seek preview open at a fixed place over the bar, or let it go, so
 * a choice of its place can be seen without a pointer on the seekbar. A
 * pointer that is on it keeps the preview where the pointer is.
 */
export function holdPreview(on: boolean, forMs = 0) {
  clearTimeout(holdTimer);
  if (!onboarding.active) return;
  onboarding.previewHeld = on;
  if (!on) {
    if (!hovering) seek.hoverTime = null;
    return;
  }
  if (!hovering) placeHeld();
  if (forMs > 0) holdTimer = setTimeout(() => holdPreview(false), forMs);
}

/**
 * The pointer over the demo's seekbar, as the shield reports it: the preview
 * follows it, as over a film's. Nothing else of a hover happens: the bar
 * itself never sees the pointer, so nothing can be pressed. `pressed`: the
 * shield holds a press on the bar (`scrubDemo`), which is a drag to the
 * preview as a film's press is (`seek.held`), so the switch for the preview
 * while dragging does here what it does over a film; the next move without a
 * press clears it, as there.
 */
export function hoverPreview(clientX: number, pressed = false) {
  if (!onboarding.active) return;
  hovering = true;
  document.documentElement.setAttribute('data-seek-hover', '');
  previewAt(clientX);
  if (pressed) seek.held = true;
}

/// The pointer left the seekbar: the preview goes, or goes back to where a
/// touched choice is holding it.
export function leavePreview() {
  if (!hovering) return;
  hovering = false;
  document.documentElement.removeAttribute('data-seek-hover');
  if (onboarding.active && onboarding.previewHeld) placeHeld();
  else seek.hoverTime = null;
}

/**
 * A press or a drag on the demo's seekbar: the playhead goes there, with the
 * played part, the time and the chapter, as a film's would. Only the bar's
 * made-up values move: the backdrop has no timeline, and mpv is asked nothing.
 */
export function scrubDemo(clientX: number) {
  const rect = seek.wrapEl?.getBoundingClientRect();
  if (!onboarding.active || !demo.on || !rect || rect.width <= 0) return;
  const at = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  player.timePos = demoSeek(at * DEMO.duration);
  player.chapterIndex = demoChapterAt(player.timePos);
}

/// The Habits step is up: the picture behind the panel obeys the click and the wheel as chosen there,
/// so they can be tried at once (Onboarding.svelte, `onDemoWheel`).
export function tryingHabits(): boolean {
  return onboarding.active && demo.on && onboarding.step === 'habits';
}

/// A pause tried on the Habits step does not outlive it: called whenever the step changes, by any
/// way (Onboarding.svelte's effect; the buttons, the keys and the test driver alike).
export function leftHabits() {
  if (onboarding.step !== 'habits') void pauseDemo(false);
}

/// A click tried on the picture that pauses: the demo's own pause, and the OSD a film's would show.
export function tryPause() {
  if (!tryingHabits()) return;
  const on = !demo.paused;
  void pauseDemo(on);
  showOsd(t(on ? 'osd.paused' : 'osd.playing'));
}

/// A wheel tried on the picture that seeks: the demo's playhead moves by so much, as the seekbar's
/// drag moves it (`scrubDemo`), and the OSD says where it is, as over a film (`showTime`).
export function tryScrub(by: number) {
  if (!tryingHabits()) return;
  player.timePos = demoSeek(player.timePos + by);
  player.chapterIndex = demoChapterAt(player.timePos);
  showTime();
}

function dropPreview() {
  clearTimeout(holdTimer);
  hovering = false;
  document.documentElement.removeAttribute('data-seek-hover');
  onboarding.previewHeld = false;
  seek.hoverTime = null;
  seek.held = false;
  unstageThumbs();
}

// ---- The sound steps back while nobody is looking -------------------------
//
// The ambience belongs to a window somebody is in front of. Behind another
// app, minimised or hidden, it is a sound with no visible source, and the one
// thing that could turn it off is out of reach. So after a moment away it
// fades out, by the demo's own gain and never by the volume or the mute; a
// window that cannot be seen at all also stops the demo's clock (the sun is a
// quarter of a core); coming back undoes both, with a short fade.

/// How long away before the sound goes: a glance at another window is not
/// leaving.
const AWAY_MS = 1500;
const FADE_OUT_MS = 600;
const FADE_BACK_MS = 800;

let presenceOff: (() => void) | undefined;
let awayTimer: ReturnType<typeof setTimeout> | undefined;
let away = false;

async function unseen(): Promise<boolean> {
  const win = mainWindow;
  const [minimized, visible] = await Promise.all([
    win.isMinimized().catch(() => false),
    win.isVisible().catch(() => true),
  ]);
  return minimized || !visible || document.visibilityState === 'hidden';
}

/** The window lost or regained its viewer. Exported for the tests. */
export function presence(here: boolean) {
  clearTimeout(awayTimer);
  if (!onboarding.active) return;
  if (here) {
    if (!away) return;
    away = false;
    void parkDemo(false).then(() => demoGain(1, FADE_BACK_MS));
    return;
  }
  if (away) return;
  awayTimer = setTimeout(() => {
    away = true;
    demoGain(0, FADE_OUT_MS);
    // Once it is silent, and only if there is nothing to see either.
    awayTimer = setTimeout(() => {
      void unseen().then((gone) => {
        if (gone && away && onboarding.active) void parkDemo(true);
      });
    }, FADE_OUT_MS + 300);
  }, AWAY_MS);
}

async function watchPresence() {
  unwatchPresence();
  const win = mainWindow;
  let off: (() => void) | undefined;
  let dropped = false;
  presenceOff = () => {
    dropped = true;
    off?.();
  };
  try {
    off = win.onFocusChanged((focused) => presence(focused));
    if (dropped) return off();
    // A window that opened behind something else starts as away.
    if (!(await win.isFocused())) presence(false);
  } catch {
    // no such events here: the sound simply stays
  }
}

function unwatchPresence() {
  clearTimeout(awayTimer);
  presenceOff?.();
  presenceOff = undefined;
  away = false;
}

/**
 * The panel is `by` CSS pixels short of showing its choices whole: the window
 * is asked to be that much taller for as long as onboarding is up
 * (`growWindow`: within the screen, never in fullscreen, given back at the
 * end unless the viewer has sized the window meanwhile). The number is the
 * panel's own measure of itself, since its height is its language's.
 */
export async function makeRoom(by: number): Promise<boolean> {
  if (!onboarding.active || by <= 0) return false;
  return growWindow(by);
}

/// mpv loaded a file while the demo is up: the demo's own source, if it is
/// (a real one is `yieldToFile`'s).
export function demoFileLoaded() {
  if (demo.on) void demoLoaded();
}

/// mpv failed to open something while the demo is up. Answers whether that
/// was the demo's to deal with: the viewer is told nothing then.
export function demoLoadFailed(): boolean {
  return demoFailed();
}

/**
 * Open it. Whatever is playing is closed first, so that what the bar shows
 * is the demo and nothing of the file's.
 */
export async function startOnboarding(only?: 'import'): Promise<boolean> {
  if (onboarding.active) return true;
  if (!onboardingOffered()) return false;
  // The backdrop is something mpv plays, so mpv is created for it if nothing
  // was opened yet (`startPlayer`); its set-up also says where the shaders are.
  if (!(await startPlayer())) return false;
  const sun = demo.sun;
  // An absolute path on either system (the measuring switch's `shader=`): a drive letter is one too.
  const shader = /^(?:\/|[a-z]:[\\/])/i.test(sun.shader) ? sun.shader : await shaderFile(sun.shader);
  if (!shader) return false;
  if (player.hasFile) {
    await backToStart();
    // mpv's word that the file is gone comes after the command's answer: waited for, or the file
    // just closed would be taken below for one opened meanwhile.
    for (let i = 0; i < 50 && player.hasFile; i++) await new Promise((done) => setTimeout(done, 30));
  }
  // Version 1 is looked for at every opening: the step is there while it has something this player
  // has not, so after an import it is gone by itself. The settings' own way in (`only`) shows the
  // step whatever was found, and says what was not.
  const canImport = await lookForVersion1().catch(() => false);
  // A file opened while version 1 was looked at: the demo would replace it.
  if (player.hasFile) {
    unwatchVersion1();
    return false;
  }
  onboarding.steps = only ? [only] : stepsFor({ canImport, looks: appearance.caps.panel });
  onboarding.index = only ? 0 : Math.max(0, onboarding.steps.indexOf(resumeStep() as OnboardingStep));
  dressBar();
  try {
    await startDemo(shader, `${SUN},sun_fps=${sun.fps}${sun.opts ? `,${sun.opts}` : ''}`, await shaderFile(AMBIENCE_FILE));
  } catch (e) {
    console.warn('onboarding: the backdrop did not start:', e);
    unwatchVersion1();
    undressBar();
    return false;
  }
  // mpv's reports from before the demo may have landed in between.
  dressBar();
  dressPreview();
  // Opened over a window already on screen (the settings' action): its height at once, and the panel
  // after it. Gliding, the panel and its buttons travelled with the window's edges. At a start the
  // window has it already (boot.ts).
  await growWindow(onboardingHeight(IS_MAC ? 'macos' : 'windows', locale(), window.devicePixelRatio) - window.innerHeight, false);
  // A file that arrived meanwhile took the demo down (`yieldToFile`).
  if (!demo.on) return true;
  onboarding.active = true;
  // Up: the step it came back at is not for the next opening. Not before, or a backdrop that did
  // not start would leave nothing to come back to.
  takeResume();
  overlays.onboarding = true;
  void watchPresence();
  return true;
}

/** Leave it, by the last step or by skipping: what was picked is kept. */
export async function finishOnboarding() {
  if (!onboarding.active) return;
  markDone();
  unwatchPresence();
  unwatchVersion1();
  onboarding.active = false;
  onboarding.menuAt = null;
  overlays.onboarding = false;
  dropPreview();
  // The window back to the height it had, on its way to the start screen.
  void ungrowWindow();
  // The start screen at once, not after mpv has answered the stop.
  enterStartScreen();
  await stopDemo();
  undressBar();
  upscaleForget();
}

function goTo(index: number) {
  // An import under way ends in a restart: the step is not left for another one meanwhile.
  if (index === onboarding.index || importV1.busy) return;
  onboarding.index = index;
  // Held for a choice of the step that is gone.
  if (onboarding.previewHeld) holdPreview(false);
}

/** The last step offers the switch: macOS, an installed copy, and a video type still not the player's. */
export function offersDefaultApp(): boolean {
  return canSetDefault() && !defaultApp.state?.allVideo;
}

/// The step an import's restart comes back to, read once.
function resumeWaits(): boolean {
  try {
    return (ALL_STEPS as readonly string[]).includes(localStorage.getItem(RESUME_KEY) ?? '');
  } catch {
    return false;
  }
}

/** The step to come back at, left where it is: it goes once the screen is up (`takeResume`). */
function resumeStep(): string | null {
  try {
    return localStorage.getItem(RESUME_KEY);
  } catch {
    return null;
  }
}

function takeResume(): string | null {
  try {
    const step = localStorage.getItem(RESUME_KEY);
    localStorage.removeItem(RESUME_KEY);
    return step;
  } catch {
    return null;
  }
}

/**
 * The import step's primary button: what was picked is kept for the next start and the player
 * restarts into it (`import-v1.svelte.ts`). Onboarding comes back at the step after this one; opened
 * for the import alone (the settings' way in), it does not come back.
 */
async function importAndRestart() {
  const next = onboarding.steps[onboarding.index + 1];
  try {
    if (next) localStorage.setItem(RESUME_KEY, next);
  } catch {
    // Onboarding starts at its first step again: longer, not wrong.
  }
  if ((await runImport()) === 'restarting') return;
  // No restart is coming, so nothing is to be resumed: the steps go on from here.
  takeResume();
}

/** Whether the import step's primary button imports (something is picked) rather than moves on. */
export function importReady(): boolean {
  return onboarding.active && onboarding.step === 'import' && importV1.ready;
}

export function nextStep() {
  if (onboarding.last) {
    // Asked on the last step of the whole set-up, where its switch is: not by an import opened alone.
    if (onboarding.step === 'done' && onboarding.takeVideos && offersDefaultApp()) void makeDefault(false);
    void finishOnboarding();
  } else goTo(moveStep(onboarding.steps, onboarding.index, 1));
}

export function prevStep() {
  goTo(moveStep(onboarding.steps, onboarding.index, -1));
}

/** The panel's primary button and Enter: the next step, and at the end the start screen. */
export function primaryStep() {
  // Nor while version 1's store is read: what the step offers is not known yet.
  if (!onboarding.active || importV1.busy || (onboarding.step === 'import' && importV1.reading)) return;
  if (importReady()) void importAndRestart();
  else nextStep();
}

/**
 * A real file arrived while the demo was up (dropped on the window, opened
 * with the player from outside). The file wins: the demo's shader and its
 * made-up values go, mpv's own are read back, and onboarding is not marked
 * finished, so it is offered again at the next start without a file.
 */
export async function yieldToFile(path: string | null) {
  if (!demo.on || !path || isDemoSource(path)) return;
  demo.on = false;
  demo.heard = false;
  unwatchPresence();
  unwatchVersion1();
  onboarding.active = false;
  onboarding.menuAt = null;
  overlays.onboarding = false;
  dropPreview();
  // The made-up film goes from the mirrors now, not when mpv reports the real
  // one: `resyncState` below keeps a mirror whose property is unavailable, and
  // a file from the network (a torrent, a link) has neither a duration nor a
  // position for seconds. Left standing, the demo's numbers were the new
  // file's to the position recorder, which saved 18:42 of 52:10 against a
  // 15-minute torrent — and the resume then opened it at its end.
  undressBar();
  player.timePos = 0;
  // At once, before the film's own fit looks at the window (40 ms from now):
  // it keeps the area it finds, and that must not be the panel's.
  await ungrowWindow(false);
  await restoreShaders();
  player.mediaTitle = await getProperty('media-title', 'string').catch(() => null);
  await resyncState();
  void loadChapters();
  // The file may have been taken up by the thumbnails before the demo let go
  // of the preview, and letting go has just cut that off.
  maybeStartThumbs();
  upscaleForget();
  restoreUpscale();
}
