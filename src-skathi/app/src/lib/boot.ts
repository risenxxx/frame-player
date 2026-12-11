/**
 * The page's start-up and teardown: everything that used to be its `onMount`
 * and `onDestroy`, in the same order — the order is the point. What has to
 * happen before the window is shown (the files it was opened with, the
 * restored geometry, a complete start screen) comes first; mpv is armed next
 * (and created at once only when there is something to play), then the
 * listeners. See the comments along the way for why each step sits
 * where it does.
 *
 * Out of the page's script. A plain module: it reads and writes the runes
 * modules' state but declares none of its own.
 */

import { onboardingHeight } from './onboarding-size';
import { onboardingDue, startOnboarding } from './onboarding.svelte';
import { onMenuAction } from '$host/app';
import { onOpenFile, openFileReady, takeFullscreenRequest, takePendingFiles } from '$host/files';
import { onYtdlpProgress, setMenuLocale } from '$host/system';
import { join, resourceDir } from '$host/paths';
import { mainWindow, onScrollPhase, onWindowResizing } from '$host/window';
import { command, destroy } from '$host/mpv';
import { runMenuAction, syncAppMenu } from './app-menu';
import { playerHooks } from './bridge.svelte';
import { chrome, enterFullscreen, fullscreenPending, pokeUi, scheduleVeilRelease, setResizing } from './chrome.svelte';
import { holdBarsForStart } from './curtain.svelte';
import { home } from './home.svelte';
import { flushPosition, loadHistoryPrefs, loadRecent, maybeRecordPosition } from './history.svelte';
import { initFramePosters, tickFramePoster } from './frame-poster';
import { locale, onLocale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { appliedAtStart, excludedAtStart } from './import-v1/pending';
import { forgetThumbsUnder } from '$host/thumbs';
import { refreshLeveling } from './leveling.svelte';
import { refreshAudioOutput } from './audio-output.svelte';
import {
  armClickSuppression,
  clearClickSuppression,
  initInput,
  loadDoubleClickInterval,
  onKeydown,
  resetWheelGesture,
} from './input.svelte';
import { opening, openResumeSnapshot, refreshTorrents } from './open.svelte';
import { menuLog, menuLogOn, noteMenuCause } from './menu-log';
import { dismissMenus, dismissOnOutsideClick, overlays } from './overlays.svelte';
import { IS_MAC } from './platform';
import { initPlayer, loadFiles, player, resyncState, startPlayer } from './player.svelte';
import { loadPlaylistPrefs } from './playlist.svelte';
import { initPortable } from './portable.svelte';
import { initWhatsNew } from './whats-new.svelte';
import { syncDebugLog } from './report.svelte';
import { primeResumeKnob, setPendingResume } from './resume.svelte';
import { loadSeekSteps } from './seek-steps.svelte';
import { initSeek, scheduleScrubEnd, seek } from './seek.svelte';
import { startScreen } from './start-screen.svelte';
import {
  cancelStep,
  flushStepThenCancel,
  schedulePrewarm,
  step,
  USE_STEP_ENGINE,
} from './step-engine.svelte';
import { initDeepLinks } from './sync/link.svelte';
import { refreshDefaultApp } from './default-app.svelte';
import { loadThumbPrefs } from './thumbs.svelte';
import { clearTitleTimer } from './title.svelte';
import { settingsHaveKey } from './settings-place.svelte';
import { hideTooltip, initTooltips } from './tooltip.svelte';
import { loadTorrentPrefs } from './torrent.svelte';
import { secondSub } from './tracks.svelte';
import { checkForUpdate, watchConnection } from './updater.svelte';
import { initUpscale } from './upscale.svelte';
import {
  applyAlwaysOnTop,
  loadWindowPrefs,
  openTall,
  restoreGeometry,
  scheduleGeometrySave,
  scheduleMiniSnap,
  miniLiveResize,
  syncMenuChecks,
} from './window-prefs.svelte';
import { markZoomLuaLoaded, reclampPan } from './zoom.svelte';
import { loadAnnouncements } from './announce.svelte';

/// Everything that has to be torn down with the page.
const unlisteners: Array<() => void> = [];

/// Drains the "Open with" files buffered in Rust and opens them. Called from
/// several places (the signal, window focus), hence the re-entry guard: two
/// drains at once would split the list between them.
let drainingFiles = false;
async function drainPendingFiles() {
  if (drainingFiles) return;
  drainingFiles = true;
  try {
    const paths = await takePendingFiles().catch(() => []);
    if (paths.length) await loadFiles(paths);
  } finally {
    drainingFiles = false;
  }
}

/**
 * What the page sets up on a running mpv, once it is up (`startPlayer` runs it
 * before the first file is handed over): its scripts, the upscaler's shaders,
 * and the timers that read it. None of it is started before: on the start
 * screen there is no mpv to read, and a timer that polls nothing still wakes
 * the process.
 */
async function mpvStarted() {
  void refreshLeveling();
  // The device mpv.conf names, now that mpv can say which one it opened
  // (audio-output.svelte.ts): before, the system's default stood in.
  void refreshAudioOutput();

  // Atomic zoom+pan: load-script at runtime (unlike the init option it
  // returns an error if the build has no Lua or the path is wrong)
  try {
    const luaPath = await join(await resourceDir(), 'lua', 'zoompan.lua');
    await command('load-script', [luaPath]);
    markZoomLuaLoaded();
  } catch (e) {
    console.warn('zoompan.lua not loaded, zoom falls back:', e);
  }
  // The second subtitle's drawer (second-line.ts). No fallback: mpv's own
  // drawing of the line could only pin it to the frame's edge, and a build
  // without Lua has already lost the zoom above.
  try {
    await command('load-script', [await join(await resourceDir(), 'lua', 'sublines.lua')]);
    secondSub.drawer = true;
  } catch (e) {
    console.warn('sublines.lua not loaded, no second subtitle:', e);
  }
  initUpscale(await join(await resourceDir(), 'shaders'));

  // Position bookkeeping rides the same timer as the resync: it needs fresh
  // mirrors, and one interval is easier to reason about than two.
  const resyncTimer = setInterval(() => {
    // Not while a seek gesture runs: its 34 reads each wait for mpv's core on
    // the page's thread, and a core busy with the gesture's seeks held the page
    // 22 to 77 ms at once, a hitch of the knob a second (KNOWN-ISSUES 66). The
    // gesture owns the position meanwhile; the next tick after it resyncs.
    if (seek.dragging || seek.scrubbing) return;
    void resyncState().then(() => {
      maybeRecordPosition();
      tickFramePoster();
    });
  }, 1000);
  unlisteners.push(() => clearInterval(resyncTimer));
}

export async function boot() {
  // The frame-stepper lives here, so the seek module reaches it through
  // hooks: a seek has to cancel a step in progress, and this keeps
  // seek.svelte.ts from knowing the FFmpeg sidecar exists.
  initSeek({
    stepMode: () => step.on,
    cancelStep,
    flushStepThenCancel,
    schedulePrewarm,
    useStepEngine: USE_STEP_ENGINE,
  });

  // The system's own double-click interval, used by the cast click path. Not
  // awaited and not on the critical path: the module's 500 ms default is right
  // on both platforms if the call is slow or fails.
  void loadDoubleClickInterval();
  // When the window was activated, for the click that did it (see
  // `activation` in input.svelte.ts).
  unlisteners.push(initInput());
  // Invitations to a shared viewing. Not awaited, for the same reason: a link
  // that opened the player is picked up by `getCurrent` inside, and the
  // dialog it raises is a decision the viewer has to make anyway — nothing
  // before the first frame depends on it.
  void initDeepLinks();
  // Whether the verbose log is on: `FP_CAST_DEBUG` may have turned it on
  // before the window existed, and the console ring follows it.
  void syncDebugLog();
  // macOS: whether the player is the default for its video types yet (the context menu's item).
  void refreshDefaultApp();
  // "Open with" file and the post-update resume: both are learned BEFORE the
  // window is shown — if a file is on its way, the start screen must not
  // flash in front of the video (a black background holds until it loads).
  const initial = await takePendingFiles().catch(() => []);
  const resumeRaw = localStorage.getItem('frameplayer.resume');
  localStorage.removeItem('frameplayer.resume');
  if (initial.length || resumeRaw) {
    startScreen.showEmpty = false;
    // The OSC is on screen from here on, so prime it before mpv even starts.
    if (initial.length) primeResumeKnob(initial[0]);
    // safety net: the file may be gone or fail to open — bring the picker back.
    // Not while something is still being opened: a torrent restored after an
    // update has to start its session and re-add itself first, which routinely
    // takes longer than this, and the picker flashed in front of a video that
    // was on its way. Re-checked instead, until the attempt settles.
    const safetyNet = () => {
      if (player.filename !== null) return;
      if (opening.busy) {
        setTimeout(safetyNet, 1000);
        return;
      }
      startScreen.showEmpty = true;
      void loadRecent();
    };
    setTimeout(safetyNet, 5000);
  }
  // Onboarding, at a start with nothing to play. Decided here for the same
  // reason as the file above: the start screen must not flash in front of it.
  const onboard = !initial.length && !resumeRaw && onboardingDue(false);
  if (onboard) startScreen.showEmpty = false;
  // On a Mac the bars wait for the demo's picture, before the window is shown (the cover does it on Windows).
  if (onboard && IS_MAC) holdBarsForStart();

  // Geometry strictly before show(): restoring an already visible window
  // reads as a jump. Anything off-screen is caught by window_guard.
  loadHistoryPrefs();
  loadPlaylistPrefs();
  loadSeekSteps();
  loadThumbPrefs();
  loadTorrentPrefs();
  // **Awaited**, unlike everything else started here, and both are cheap: the
  // recents list settles after one batched `stat` (its posters keep filling in
  // afterwards on their own) and the torrent list is one directory read. What
  // it buys is the start screen being *complete* in its first frame. Started
  // un-awaited, the window appeared holding only the panel and the buttons and
  // then grew a rail and a torrent list under them a moment later — a reflow
  // on every launch, and the one moment where the player has nothing else to
  // do but be ready.
  // The announcement's badge belongs to that first frame too: the verified copy on disk, no request
  // (the request waits for `initAnnounce`'s schedule).
  await loadAnnouncements(onboard);
  if (startScreen.showEmpty) await Promise.all([loadRecent(), refreshTorrents()]);
  loadWindowPrefs();
  await restoreGeometry();
  // Onboarding opens at its own height, for the same reason.
  if (onboard) await openTall(onboardingHeight(IS_MAC ? 'macos' : 'windows', locale(), window.devicePixelRatio));
  void applyAlwaysOnTop();
  // The native menu is built in English and only learns the real language
  // here. The check marks are synced after that on purpose: a rebuild
  // replaces the items, so syncing first would leave them all unchecked.
  // Both commands hop to the main thread through the same queue, so they run
  // in the order they were sent.
  if (IS_MAC) {
    void setMenuLocale({ locale: locale() })
      .catch(() => {})
      .finally(() => syncMenuChecks());
  }

  // The window was created hidden (visible: false in tauri.conf.json) — show
  // it only now that the webview has painted a black background: no white
  // flash, no position jump, no see-through window.
  // ...and take focus straight away: after an update restart the new process
  // comes up behind whatever app the user switched to meanwhile, and the
  // player had to be dug out by hand.
  void mainWindow
    .show()
    .then(() => mainWindow.setFocus())
    .catch(() => {});

  unlisteners.push(
    onYtdlpProgress((percent) => {
      if (opening.ytdlpBusy) opening.ytdlpPct = percent;
    }),
  );

  // mpv is armed here and created on the first open (`startPlayer`): on the
  // start screen it would only cost wakeups. The module owns the option surface
  // and the mirrors, and hands back everything that has to be torn down.
  unlisteners.push(...initPlayer(playerHooks, mpvStarted));
  // Launched with something to play (a file, the resume after an update, the
  // onboarding's demo): mpv is created here, where it always was, so the first
  // frame comes no later than it did — the open below waits on this same start.
  if (initial.length || resumeRaw || onboard) void startPlayer();

  initFramePosters();

  unlisteners.push(
    mainWindow.onDragDrop((event) => {
      // What the home screen says over itself while files hang over it.
      if (event.type === 'enter') {
        home.dragging = true;
        // Something is about to be dropped: mpv is created while it is carried
        // in (`pickAndLoadFiles` says why).
        void startPlayer();
      }
      else if (event.type !== 'over') home.dragging = false;
      if (event.type === 'drop' && event.paths.length > 0) {
        void loadFiles(event.paths);
      }
    }),
  );

  // Which kind of copy this is, and — for a portable one — taking the shell
  // registration it has no installer to do for it. Not awaited: nothing on
  // screen waits for either answer.
  void initPortable();
  void initWhatsNew();

  // update check: shortly after start and every 6 hours
  setTimeout(() => void checkForUpdate(), 3000);
  const updTimer = setInterval(() => void checkForUpdate(), 6 * 3600 * 1000);
  unlisteners.push(() => clearInterval(updTimer), watchConnection());

  const win = mainWindow;
  chrome.isMaximized = await win.isMaximized().catch(() => false);
  unlisteners.push(
    win.onResized(() => {
      void win
        .isMaximized()
        .then((m) => (chrome.isMaximized = m))
        .catch(() => {});
      // fullscreen can also change from outside — keep the mirror honest
      void win
        .isFullscreen()
        .then((f) => {
          // Not while a request of the page's own is on its way: mid-transition the
          // window answers the state on screen, not the one asked for.
          if (!fullscreenPending()) chrome.fullscreen = f;
        })
        .catch(() => {});
      // adaptive veil release: a little after the last resize event
      // (~2 frames, which is what mpv's child window needs to catch up)
      if (chrome.fsTransition) scheduleVeilRelease(60);
      // resizing the window changes the pan bounds
      reclampPan();
    }),
  );

  window.addEventListener('keydown', onKeydown);
  unlisteners.push(() => window.removeEventListener('keydown', onKeydown));

  // After a mouse click, do not leave focus on the button: a stray Enter
  // would "press" it again. Keyboard focus (Tab) is left alone — pointerup
  // only comes from a mouse or touch.
  const blurOnPointerUp = (e: PointerEvent) => {
    const btn = (e.target as HTMLElement | null)?.closest('button');
    if (btn) btn.blur();
  };
  window.addEventListener('pointerup', blurOnPointerUp);
  unlisteners.push(() => window.removeEventListener('pointerup', blurOnPointerUp));

  // Custom tooltips instead of native title — see tooltip.svelte.ts.
  unlisteners.push(initTooltips());

  // Playback position on window close (plus the periodic 5 s write)
  const saveOnUnload = () => flushPosition();
  window.addEventListener('beforeunload', saveOnUnload);
  unlisteners.push(() => window.removeEventListener('beforeunload', saveOnUnload));

  // Closing with a video open (Alt+F4, taskbar): the libmpv plugin
  // intercepts CloseRequested and destroys mpv FIRST, with the window still
  // on screen — the transparent window showed the desktop for the whole
  // fade-out. This listener races it: the API wrapper calls destroy() as
  // soon as the handler returns without preventDefault, and destroying the
  // window is milliseconds while the mpv teardown is tens of them — the
  // window gets cloaked while the last frame is still composed, so the
  // close animation keeps the video frame. mpv itself is reclaimed by the
  // process exit that follows Destroyed (lib.rs). The ✕ button does not
  // even get here — closeWindow() destroys directly, no race at all.
  unlisteners.push(
    mainWindow.onCloseRequested(() => {
      // destroy() skips beforeunload — flush the position by hand
      flushPosition();
    }),
  );

  pokeUi();

  // "Open with" files. The event is only a "look in the buffer" signal; the
  // list itself is fetched by a command (see deliver_files in lib.rs).
  unlisteners.push(
    onOpenFile(() => {
      void drainPendingFiles();
    }),
  );
  // A second, independent trigger: opening a file from Finder or Explorer
  // always activates the app, and activation gives the webview focus. If the
  // signal failed to arrive for any reason, the file is still picked up here
  // — a single delivery channel is exactly why opening a second file in an
  // already running player silently did nothing.
  const onWindowFocus = () => void drainPendingFiles();
  window.addEventListener('focus', onWindowFocus);
  unlisteners.push(() => window.removeEventListener('focus', onWindowFocus));

  unlisteners.push(
    onMenuAction((action) => runMenuAction(action)),
  );
  // macOS: "Settings…" in the app's menu, in the page's language, from now on.
  syncAppMenu(locale());
  unlisteners.push(onLocale((next) => syncAppMenu(next)));

  // Geometry persistence. onMoved/onResized fire for every pixel of a drag,
  // so the localStorage write is debounced.
  unlisteners.push(
    mainWindow.onMoved(() => {
      scheduleGeometrySave();
      scheduleMiniSnap();
    }),
  );
  unlisteners.push(mainWindow.onResized(() => scheduleGeometrySave()));
  // The command line's `-f`. Here and not at show(): the resize handler above
  // is what keeps the mirror and the geometry right through the transition, and
  // before the files, so a film opens into the size it is watched at. Not waited
  // for: the mirror that keeps the window's fits away is set in this same tick,
  // and a file held back until the transition has landed leaves mpv without a
  // name for long enough to raise the start screen. Taken in any case and
  // dropped for onboarding, which is laid out for a window.
  const fullscreenAsked = await takeFullscreenRequest().catch(() => false);
  if (fullscreenAsked && !onboard) {
    void enterFullscreen().catch((e) => console.warn('fullscreen request failed:', e));
  }
  void openFileReady().catch(() => {});
  // An import from version 1 was merged in before this page read its stores (`shell/import-first.ts`).
  if (appliedAtStart()) showOsd(t('osd.imported'));
  // A folder it excluded: the frames cached under it go, as they do when one is excluded in Settings.
  for (const folder of excludedAtStart()) {
    void forgetThumbsUnder({ folder }).catch((e) => console.warn('purging cached thumbnails failed:', e));
  }
  // Restore after an update restart: same file, same position with the
  // offset. An explicit file from the arguments takes priority.
  // (initial/resumeRaw were fetched at the top of onMount, before show.)
  if (onboard) {
    void startOnboarding().then((up) => {
      // Not up because a file was opened meanwhile: the start screen is not for over a film.
      if (up || player.hasFile) return;
      startScreen.showEmpty = true;
      void loadRecent();
    });
  }
  if (initial.length) {
    void loadFiles(initial);
  } else if (resumeRaw) {
    try {
      const r = JSON.parse(resumeRaw) as { path: string; pos: number; paused: boolean };
      setPendingResume(r.pos, r.paused);
      // A rejection is mpv failing to start (it is created by this open).
      void openResumeSnapshot(r.path).catch(() => false).then((opened) => {
        if (!opened) {
          startScreen.showEmpty = true;
          void loadRecent();
        }
      });
    } catch {
      // corrupt entry — ignore
    }
  }

  // Menus close on a click anywhere outside them: capture phase, because
  // clicks on OSC/title-bar buttons are swallowed by their stopPropagation.
  const closeMenusOnOutsideClick = (e: PointerEvent) => {
    hideTooltip(e.target);
    // The earliest event of a gesture (capture on window), which is why the
    // previous flag is cleared here: a native drag loop may have swallowed
    // the click, and without a reset the suppression would leak into the next
    // press.
    clearClickSuppression();
    if (overlays.ctxAt && menuLogOn()) {
      noteMenuCause((e.target as Element | null)?.closest?.('.popmenu, .ctxmenu') ? 'press in a level' : 'press outside');
    }
    // This handler runs in the pointerdown capture phase, i.e. before the
    // click on the video. Without the flag, onVideoClick would see an already
    // closed menu, fail to recognize a "closing" click and toggle pause.
    if (dismissOnOutsideClick(e.target as HTMLElement | null)) armClickSuppression();
  };
  // Trackpad scroll gesture phase (macOS only, see macos_chrome.rs).
  unlisteners.push(
    onWindowResizing((on) => {
      // The measurements put off for the resize run here, before the bars come back.
      setResizing(on);
      // The mini player's snap waits for the end of it (a pinch holds no button), and looks then.
      miniLiveResize(on);
      // Letting go of the edge counts as a mouse move, which the web view did
      // not see one of for the whole of the drag: the bars come back, and
      // from there the "hide the controls" setting has them again — its
      // timer runs from now, not from before the resize.
      if (!on) pokeUi();
    }),
  );
  unlisteners.push(
    onScrollPhase((fingersDown) => {
      seek.fingersDown = fingersDown;
      if (!seek.fingersDown) {
        // Fingers lifted — the gesture is now allowed to end.
        scheduleScrubEnd();
        // ...and the axis may be picked afresh without waiting for the timeout.
        resetWheelGesture();
      }
    }),
  );

  window.addEventListener('pointerdown', closeMenusOnOutsideClick, true);
  unlisteners.push(() => window.removeEventListener('pointerdown', closeMenusOnOutsideClick, true));

  // A click outside the window — the desktop, another app — is outside the
  // menus too, and the pointerdown above never sees it. The window's own
  // `blur`, not an element's: no capture, so a focus moving between controls
  // inside the page does not reach it. The system file dialog takes the focus
  // as well, and that one is ours: "Add file…" leaves its menu open so the new
  // track shows up in the list.
  // The settings' own window taking the keyboard is not the player being left:
  // it is the player's settings being used (`settings-place.svelte.ts`).
  const closeMenusOnBlur = () => {
    // The verbose log's line (menu-log.ts, issue #140): a blur while the context menu is up, and what kept it.
    if (overlays.ctxAt && menuLogOn()) {
      noteMenuCause('blur');
      menuLog(`window blur (file dialog ${chrome.fileDialogOpen ? 'open: kept' : 'no'}, settings key ${settingsHaveKey() ? 'yes: kept' : 'no'}, hasFocus ${document.hasFocus()})`);
    }
    if (chrome.fileDialogOpen || settingsHaveKey()) return;
    hideTooltip();
    dismissMenus('window blur');
  };
  window.addEventListener('blur', closeMenusOnBlur);
  unlisteners.push(() => window.removeEventListener('blur', closeMenusOnBlur));
}

export function shutdown() {
  for (const un of unlisteners) un();
  clearTitleTimer();
  if (player.ready) void destroy();
}
