/**
 * The bridge between mpv's state and the interface: what happens in the rest
 * of the player when a property changes, a file finishes loading, a load is
 * about to start or playback (re)starts — the hooks `initPlayer` is given — and
 * the Windows taskbar's progress bar, which those reports drive.
 *
 * Out of the page's script, where this was "Bridge between mpv state and the
 * page". The player module knows nothing about the UI and takes these hooks
 * rather than reaching back; this is the one place that knows both, which is
 * why its import list is long. Effects are not a substitute for the `property`
 * hook — see the `$effect` rule in docs/rules/frontend.md.
 */

import { demoFileLoaded, demoLoadFailed, yieldToFile } from './onboarding.svelte';
import { mainWindow, ProgressBarStatus, windowPictureCovered } from '$host/window';
import { getProperty, setProperty } from '$host/mpv';
import { WHITE } from './accent';
import { accent } from './accent.svelte';
import { cast, castFollowing, endCast } from './cast.svelte';
import { restoreCrop } from './crop.svelte';
import { curtain, curtainFileLoaded, curtainFileStarted, raiseCurtain } from './curtain.svelte';
import { noteLanding, noteLocalPosition, onReachedEnd, resetEnd, resetSkipGuard } from './endscreen.svelte';
import {
  frameStep,
  frameStepFileChanged,
  frameStepNotePause,
  frameStepNoteRestart,
} from './frame-step.svelte';
import { flushPosition, maybeRecordPosition, rememberTitle } from './history.svelte';
import { t } from './i18n.svelte';
import {
  cancelLoadFailure,
  noteOpened,
  openTorrent,
  opening,
  reportLoadFailure,
  resolveTitleIfMissing,
} from './open.svelte';
import { restoreAdjust } from './picture-adjust.svelte';
import { IS_MAC } from './platform';
import { playback } from './playback.svelte';
import {
  isNetworkSource,
  notePlaybackRestart,
  player,
  pointAtExternalTracks,
  resetAbLoop,
  resetPicture,
  type ObservedName,
  type PlayerHooks,
} from './player.svelte';
import { dropPosters, forgetFolder, loadPlaylist, queueFolder } from './playlist.svelte';
import { applyResume, prepareResume } from './resume.svelte';
import { resetSeekProbe, seek } from './seek.svelte';
import { backBufferFor, parseTorrentUrl } from './source';
import { armVideoReady, enterStartScreen, startScreen } from './start-screen.svelte';
import { fileArrived, fileOpenFailed, fileOpening, quietUi } from './chrome.svelte';
import { cancelStep, schedulePrewarm, step, USE_STEP_ENGINE } from './step-engine.svelte';
import { syncNoteFileLoaded, syncNoteLoadFailed, syncNoteLoadStarting, syncNotePlaybackRestart } from './sync/apply.svelte';
import { noteFileOpened, notePlaying } from './skip-detect.svelte';
import { maybeStartThumbs } from './thumbs.svelte';
import { playlistReordered, slideTitle, title } from './title.svelte';
import { upNextFileLoaded } from './up-next';
import { attachTorrentSubtitles, releaseTorrent, torrent } from './torrent.svelte';
import { applyTiming, restoreTrackChoice } from './tracks.svelte';
import { restoreUpscale, upscaleSourceChanged } from './upscale.svelte';
import { exitMini, scheduleShape } from './window-prefs.svelte';
import { resetZoom } from './zoom.svelte';

/// The accent's strength at the middle of the casting screen's glow, as app.css `.cast-ground` writes it (a
/// quarter; white, which at a quarter is a grey fog, less): what the macOS cover is given to draw the same.
export const CAST_GLOW = { color: 0.26, white: 0.12 } as const;

/** The file playing before the last `filename` change; null at the start screen. */
let lastFilename: string | null = null;

/// Throttles the Windows taskbar progress bar to about once a second.
let lastTaskbarUpdate = 0;

/// How long a torrent outlives its file before it is released: the gap
/// between one file and the next is far shorter, and this is the start
/// screen's own wait (`enterStartScreen`, which releases it too).
const RELEASE_GRACE_MS = 300;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

/// Release the torrent `hash` unless, by the end of the grace, mpv is playing
/// one of its files again, another torrent has taken its place, or a newer
/// open has claimed it (a resolve under way, its picker up, or a load of it
/// under way — the keep set's own rule), whose
/// `torrent.info` this would otherwise clear. What the host keeps does not
/// depend on this (`keepTorrents` is derived from what is open); it is the
/// page's own record of the torrent it follows.
function releaseUnlessReplaced(hash: string) {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    if (torrent.info?.info_hash !== hash) return;
    if (torrent.resolving || opening.pick?.info_hash === hash) return;
    if (opening.busy && parseTorrentUrl(opening.attempting)?.infoHash === hash) return;
    const now = player.filename !== null ? player.filePath : null;
    if (now && parseTorrentUrl(now)?.infoHash === hash) return;
    void releaseTorrent();
  }, RELEASE_GRACE_MS);
}

/// What `initPlayer` is handed: the page's side of every mpv event.
export const playerHooks: PlayerHooks = {
  beforeLoad: async (path) => {
    // Whatever opens now replaces mpv's playlist: the queued folder's look
    // must not write into the new one (`filesOpened` watches again for one file).
    forgetFolder();
    // Opening another file while casting ends the session first: mpv is
    // about to start playing locally, and two playbacks at once — one
    // here, one on the TV — is never what a viewer meant. The exception
    // is the session moving itself along the queue, which opens the next
    // episode on purpose and hands it over (`castFollowing`).
    if (cast.active && !castFollowing()) {
      await endCast({ osd: t('cast.stopped'), resumeLocal: false });
    }
    cancelStep();
    fileOpening();
    opening.attempting = path;
    cancelLoadFailure();
    syncNoteLoadStarting();
    opening.busy = isNetworkSource(path);
    // Primes the knob and points mpv's `start` at the resume position,
    // which is why this hook is awaited: `start` is a load-time option and
    // has to land before `loadfile`. The curtain is awaited beside it for
    // its own reason — the picture on screen has to be dark before mpv
    // is handed the file that replaces it — and the two wait together
    // rather than in turn.
    // The external-track folders join them: `sub-file-paths` and
    // `audio-file-paths` are read when the file opens, like `start`.
    await Promise.all([prepareResume(path), raiseCurtain(), pointAtExternalTracks(path)]);
  },
  property: onPlayerProperty,
  fileLoaded: onFileLoaded,
  // Opening ONE file queues the rest of its folder; opening several is an
  // explicit selection and is left exactly as it was given.
  filesOpened: (videos) => {
    if (videos.length === 1) void queueFolder(videos[0]);
    else {
      forgetFolder();
      void loadPlaylist();
    }
  },
  // A demo that could not open with its sound plays without it, and says
  // nothing: the failure is not one of anything the viewer opened.
  loadFailed: () => {
    // Read before `fileOpenFailed`, which is the end of the attempt. A room
    // is told when what failed was its film — and when it was a file of the
    // viewer's own, the way back to the room's film is run once the failure
    // has been said (`syncNoteLoadFailed`).
    const backToRoom = syncNoteLoadFailed(opening.attempting);
    fileOpenFailed();
    if (!demoLoadFailed()) reportLoadFailure(backToRoom ?? undefined);
  },
  openTorrentFile: (path) => void openTorrent(path),
  playbackRestart: () => {
    armVideoReady();
    noteLanding();
    notePlaying();
    // Frames are being produced, which is the one thing the curtain is
    // waiting to hear and the picture's own properties may not say: a
    // file of the same shape as the last can change none of them. The
    // window looks again and reports (`settled`).
    if (curtain.on) scheduleShape();
    // Before the waiters are released: a restart nobody stepping asked
    // for is a seek that the frame stepper has to turn forward after.
    frameStepNoteRestart();
    notePlaybackRestart();
    // The one event that means frames are actually being produced, which
    // is what a room has to be told about — a file mpv has merely been
    // handed looks identical from every other angle.
    syncNotePlaybackRestart();
  },
};

/// Reactions to mpv property changes that are not the player module's own
/// business: the seekbar knob, the taskbar, the start screen, the title
/// slide. Runs after the mirror is updated, so `player.x` is already fresh.
function onPlayerProperty(name: ObservedName) {
  switch (name) {
    case 'pause':
      if (player.paused && USE_STEP_ENGINE && !step.on) schedulePrewarm();
      frameStepNotePause();
      updateTaskbarProgress();
      if (player.paused) maybeRecordPosition(true);
      break;
    case 'time-pos':
      // While a gesture owns the position, the gesture sets the knob.
      // Otherwise it jitters: mpv still reports the old position (a seek is
      // in flight) or one that landed on a keyframe, and the knob bounces
      // between the finger and the lagging value.
      if (!seek.dragging && !step.on && !seek.scrubbing && !seek.settling) seek.value = player.timePos;
      // Releases the skip button's mute and pre-decodes the next poster. In
      // the `property` hook rather than an $effect for the usual reason: both
      // must run on a position report, not whenever one of the values they
      // read happens to change.
      noteLocalPosition();
      if (performance.now() - lastTaskbarUpdate > 1000) updateTaskbarProgress();
      break;
    case 'duration':
      maybeStartThumbs();
      break;
    case 'video-params/w':
    case 'video-params/h':
    case 'video-params/gamma':
      upscaleSourceChanged();
      break;
    case 'filename': {
      clearTimeout(startScreen.emptyTimer);
      const hadFile = lastFilename !== null;
      lastFilename = player.filename;
      if (player.filename === null) {
        // mpv's first report, made as it is created by the first open: nothing
        // went away, and the open that created it is still on its way (a
        // torrent may be waiting for its file to be picked). Nothing to undo.
        if (!hadFile) break;
        updateTaskbarProgress();
        // the file is gone (switched or closed) — commit the last position
        flushPosition();
        dropPosters();
        void exitMini();
        // Nothing is playing, so nothing may still be talking to a swarm:
        // uploading to strangers after the film is closed is not something a
        // video player gets to do quietly. The pieces stay on disk, so
        // re-opening the magnet continues rather than starting over.
        //
        // Not at once, though: `filename` is also null for the moment between
        // one file's end and the next one's start, and the next one may be
        // this torrent's own — a magnet opened over a playing file or the
        // onboarding demo, the next episode of a season. Releasing there
        // pauses the swarm and clears `torrent.info` under the file that has
        // just been handed to mpv, which then opens on a stalled stream with
        // no buffer map and no readout. So the release waits as long as the
        // start screen does, and is skipped when what plays by then is a
        // file of the same torrent.
        if (torrent.info) releaseUnlessReplaced(torrent.info.info_hash);
        // Not when the picker is already up: `backToStart` raises it before
        // issuing the stop, and re-running this would rebuild the recents
        // list a second time — visible, because the cards would reshuffle
        // under the cursor as the posters arrive again.
        if (!startScreen.showEmpty) startScreen.emptyTimer = setTimeout(enterStartScreen, 300);
      } else {
        startScreen.showEmpty = false;
        if (!hadFile) quietUi();
        fileArrived();
        // the pause lets media-title update before the slide
        setTimeout(() => slideTitle(), 120);
      }
      break;
    }
    case 'eof-reached':
      // Decoding backward, the start of the file is mpv's end: the frame
      // stepper reaching the first frame is not the film being over.
      if (frameStep.reverse) break;
      if (player.eofReached) onReachedEnd();
      else resetEnd();
      break;
    case 'playlist-count':
      void loadPlaylist();
      break;
    case 'media-title':
      // Free: yt-dlp resolved it, mpv passed it on. Recording it here is what
      // keeps the recent-links list readable without asking anyone anything.
      // Only a title: with none of its own mpv answers the file name here, and
      // remembered, that name came back from `resolveTitle` as if the site had
      // said it.
      if (player.ownTitle && player.filePath) rememberTitle(player.filePath, player.ownTitle);
      break;
    case 'path':
      // The net under `raiseCurtain`: a file that reached mpv by a way that
      // does not pass through one of our verbs.
      // A real file over onboarding's demo: the file wins.
      void yieldToFile(player.filePath);
      if (player.filePath) curtainFileStarted();
      frameStepFileChanged();
      // The seek-back buffer for where this file's bytes come from — see
      // `backBufferFor`.
      void setProperty('demuxer-max-back-bytes', backBufferFor(player.filePath)).catch(() => {});
      resetSeekProbe();
      resetSkipGuard();
      maybeStartThumbs();
      break;
    case 'playlist-pos':
      if (player.playlistPos !== title.lastPlaylistPos) {
        title.slideDir = player.playlistPos > title.lastPlaylistPos ? 'next' : 'prev';
        // Consumed by the next slideTitle: mpv reports the new position
        // before the new filename, so the flag is always set in time.
        title.playlistStepped = true;
        title.lastPlaylistPos = player.playlistPos;
        void checkReorder(player.playlistPos, player.filePath);
      }
      break;
  }
}

/// A position change is a step only if another file comes with it. Asked of
/// mpv rather than the queue mirror, which reloads after the move. The path is
/// the one playing when the position moved: in a real step the entry there is
/// the next file, so the flag stays for its slide.
async function checkReorder(pos: number, path: string | null) {
  if (!path || pos < 0) return;
  const at = await getProperty(`playlist/${pos}/filename`, 'string').catch(() => null);
  if (at === path && player.filePath === path && title.lastPlaylistPos === pos) playlistReordered();
}

function onFileLoaded() {
  noteFileOpened();
  upNextFileLoaded(player.filePath);
  demoFileLoaded();
  curtainFileLoaded();
  noteOpened();
  resetZoom(true);
  // Rotation and aspect are global mpv options: a phone clip turned upright
  // would still be turned for the next episode. Loop points and track delays
  // likewise, and the subtitle frame-rate stretch.
  resetPicture();
  restoreCrop();
  restoreAdjust();
  restoreUpscale();
  resetAbLoop();
  applyTiming();
  // Subtitles the torrent itself carries. `sub-auto` finds nothing here —
  // there is no local file to look beside — so without this they sit in the
  // torrent unreachable while the viewer searches OpenSubtitles for something
  // already on their own disk.
  void attachTorrentSubtitles();
  restoreTrackChoice();
  resetEnd();
  void loadPlaylist();
  resolveTitleIfMissing();
  // Releases the knob, clears mpv's sticky `start`, and seeks only if the
  // load did not already begin at the resume point.
  applyResume();
  // Last, and deliberately: it reads the title and the duration, which are
  // what the room shows, and both are worth more once the rest has run.
  void syncNoteFileLoaded();
}

function updateTaskbarProgress() {
  // On macOS this is a bar over the Dock icon — not done there, just noise.
  if (IS_MAC) return;
  lastTaskbarUpdate = performance.now();
  const win = mainWindow;
  // **While casting the position lives on the television.** mpv sits paused
  // on the file it handed over, so reading its mirrors here pinned the bar to
  // the moment of the handoff and painted it "paused" for the whole session —
  // `player.paused` being true is what makes the handover work in the first
  // place. `playback` is the answer to that for every reader at once.
  const time = playback.position;
  const total = playback.duration;
  const paused = playback.paused;
  if (!player.hasFile || total <= 0) {
    void win.setProgressBar({ status: ProgressBarStatus.None }).catch(() => {});
    return;
  }
  void win
    .setProgressBar({
      status: paused ? ProgressBarStatus.Paused : ProgressBarStatus.Normal,
      progress: Math.min(100, Math.max(0, Math.round((time / total) * 100))),
    })
    .catch(() => {});
}

/// The seekbar follows the TV while casting. Guarded on `seek.dragging` so the
/// gesture owns the knob, exactly like the time-pos observer's guard — and
/// safe as an $effect (which the observer guard is not) because on a drag
/// release `cast.time` is already the optimistic release position, so the
/// re-run cannot yank the knob backwards. `remote`, not `active`: while the
/// prepare rung runs, local playback continues and time-pos owns the knob —
/// two writers on one seekbar is the jitter bug in a new costume.
export function initCastFollow() {
  $effect(() => {
    const time = cast.time;
    if (!cast.remote) return;
    if (!seek.dragging) seek.value = time;
    // **The taskbar has no other driver while casting.** It is refreshed from
    // mpv's property events, and with the local player parked `time-pos` never
    // arrives — so the bar was set once, at the handoff, and sat there for the
    // whole session. This poll is the only thing that knows the television
    // moved. Unthrottled on purpose: it runs at the cast poll's 2 Hz, which is
    // what the observer's 1 s throttle exists to cut a ~10 Hz local report
    // down to, and a skipped run would leave the bar the wrong colour across a
    // pause. Inside the `remote` guard for a reason that is easy to miss: the
    // update reads mpv's mirrors on the local branch, so calling it here
    // unconditionally would make this effect depend on `time-pos` and re-run
    // ten times a second all through ordinary playback. Leaving the session
    // hands the bar back to those same property events, which is where it
    // belongs — the handback's seek and unpause both fire one.
    updateTaskbarProgress();
  });
  // No frame of the local player is shown while the television plays: the one under the casting screen is
  // where the cast started, paused. The page draws the ground itself (shell/Root.svelte); this is the host's
  // half, for where the page is not drawn (a fullscreen transition on macOS). Off again with the session, as
  // the handback's seek brings the picture to where the television was.
  // The cover is the casting screen's ground (app.css `.cast-ground`), given the accent in force: a change of
  // it while the television plays is drawn there at once.
  $effect(() => {
    const colors = accent.colors;
    void windowPictureCovered({
      on: cast.remote,
      glow: colors.fill,
      strength: colors === WHITE ? CAST_GLOW.white : CAST_GLOW.color,
    }).catch(() => {});
  });
}

