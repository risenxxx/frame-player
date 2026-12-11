/**
 * The name of what is playing: the title bar's centred text, the slide that
 * carries it through a playlist step, and the window's own title (the Dock,
 * the window menu, the taskbar).
 *
 * Out of the page's script. The bar's text is driven by hand rather than
 * straight from `displayTitle`, which is why its state lives here and not in
 * `TopBar.svelte`: what changes it is the mpv bridge (`filename`,
 * `playlist-pos`) and the start screen, neither of which is the bar.
 */

import { untrack } from 'svelte';

import { mainWindow } from '$host/window';

import { APP_NAME } from './app-name';
import { demo } from './demo.svelte';
import { t } from './i18n.svelte';
import { opening } from './open.svelte';
import { player } from './player.svelte';

class Title {
  /// mpv's own title when it has one (`ownTitle`: not the file name mpv gives
  /// in its place); failing that, the name the site gave us (`resolvedTitle`),
  /// and only then the tidied file name — which for a link is a video id and
  /// tells the viewer nothing. The title bar, the window's title and the
  /// casting screen all show this one. What a television is told is not this:
  /// `receiverTitle` (cast/session.ts) is its own rule, with the private roots'.
  ///
  /// Onboarding's demo plays nobody's file: the bar says what the window is
  /// for, not the demo's made-up name.
  displayTitle = $derived(
    demo.on
      ? t('onb.window_title')
      : player.ownTitle
        ? player.displayTitle
        : (opening.resolvedTitle ?? player.displayTitle),
  );
  // The video title (centered in the title bar) is driven by hand rather than
  // straight from displayTitle — the text only changes inside the slide.
  barTitleText = $state('');
  // Slide phases: out (leaving) / prep (starting pose of the new one) / ''
  titleSlide = $state('');
  slideDir: 'next' | 'prev' = 'next';
  /// The playlist moved, so the next title change is a step through it rather
  /// than a file being opened.
  playlistStepped = false;
  /// Previous playlist position, kept because the slide direction is decided by
  /// comparing against it — and by the time this runs the mirror is already the
  /// new value.
  lastPlaylistPos = 0;
  /// Which file the bar's text was last written for: its path and mpv's
  /// `filename`, both, because the two arrive as separate events and either
  /// can be the first sign that another file is opening.
  barTitleOf: string | null = null;
}

export const title = new Title();

let slideTimer: ReturnType<typeof setTimeout> | undefined;

/// The title slide says "the playlist moved" — one name leaves in the
/// direction of travel and the next arrives from the other side. Opening a
/// file is not that: there is nothing to push out of the way, and the slide
/// both misreads as a playlist step and delays the name by a quarter second.
/// So it only runs when the playlist actually stepped and there is an old
/// name on screen to replace.
export function slideTitle() {
  clearTimeout(slideTimer);
  if (!title.playlistStepped || !title.barTitleText) {
    title.playlistStepped = false;
    title.titleSlide = '';
    writeBar();
    return;
  }
  title.playlistStepped = false;
  const dir = title.slideDir;
  title.titleSlide = dir === 'next' ? 'out-next' : 'out-prev';
  slideTimer = setTimeout(() => {
    writeBar();
    title.titleSlide = dir === 'next' ? 'prep-next' : 'prep-prev';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => (title.titleSlide = ''));
    });
  }, 260);
}

function fileKey(): string {
  return `${player.filePath ?? ''}\n${player.filename ?? ''}`;
}

function writeBar() {
  title.barTitleText = title.displayTitle;
  title.barTitleOf = fileKey();
}

/// A better name for the file already in the bar: the title yt-dlp resolved
/// for a link, which arrives seconds after the file opened, or the one the
/// site gave when it did not (`resolveTitleIfMissing`). `slideTitle` runs once
/// per file, ~120 ms in, so without this the bar kept the tidied file name —
/// "watch" for a YouTube link — while the window's title moved on.
///
/// Set in place, never slid: the slide means "the playlist moved". And only
/// for the file the bar already names. Another file opening, or a playlist
/// step on its way (`playlistStepped`), or a slide still carrying the old
/// name out, all end in `slideTitle`, which reads `displayTitle` when it
/// writes; writing here first would show the next file's name before its
/// slide, or put the new name on the one leaving.
export function followTitle() {
  if (demo.on || !title.barTitleText || title.playlistStepped) return;
  if (title.titleSlide.startsWith('out') || title.barTitleOf !== fileKey()) return;
  title.barTitleText = title.displayTitle;
}

/// The playlist position moved but the file did not: the playing entry was
/// dragged in the queue, or one before it was removed. `playlistStepped` was
/// set on the chance of a step, and nothing would clear it — `slideTitle`
/// runs only when a file opens — so the bar stopped following its title until
/// the next file. Called once the bridge has read that the entry now at the
/// new position is the file still playing, and only while the bar still names
/// that file: in a real step the bar names the file leaving.
export function playlistReordered() {
  if (!title.playlistStepped || title.barTitleOf !== fileKey()) return;
  title.playlistStepped = false;
  followTitle();
}

/// Debounced on purpose: opening a file changes the title two or three times
/// in quick succession (cleared, then the filename, then the container's own
/// title), and each one is a native title-bar relayout on the main thread
/// while it is already busy opening the file. One call after things settle is
/// all the window menu and the Dock ever needed.
///
/// This used to matter far more — every setTitle knocked the macOS traffic
/// lights back to their default spots and the correction was visible. That is
/// handled structurally now (macos_chrome.rs), so the debounce is a courtesy,
/// not a workaround.
let titleTimer: ReturnType<typeof setTimeout> | undefined;

/// The window title's standing effect. Call during a component's
/// initialization — see the `$effect` rule in docs/rules/frontend.md.
export function initWindowTitle() {
  $effect(() => {
    // Onboarding's demo: the setup's own name, which already has the
    // product's in it. The usual title comes back when the demo ends.
    const next = demo.on
      ? t('onb.window_title')
      : player.hasFile
        ? `${title.displayTitle} — ${APP_NAME}`
        : APP_NAME;
    // The bar's own copy, which follows files and not the language: the setup
    // is where the language is chosen.
    if (demo.on) title.barTitleText = next;
    // Tracks `displayTitle` (read above); the rest of what it checks is not
    // a reason to run again.
    else untrack(followTitle);
    clearTimeout(titleTimer);
    titleTimer = setTimeout(() => {
      void mainWindow.setTitle(next).catch(() => {});
    }, 250);
  });
}

/// A title write still waiting out its debounce is dropped with the page.
export function clearTitleTimer() {
  clearTimeout(titleTimer);
}
