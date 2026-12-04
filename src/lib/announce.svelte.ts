/**
 * The announcement feed in the interface: what the three surfaces and the post
 * show, and when (shared/announce/README.md is the contract).
 *
 * The Rust side fetches, verifies and selects (`announce.rs`); this module
 * reads its answer into entries (`announce/feed.ts`), decides which surface
 * shows which entry from what the player is doing (`announce/pick.ts`), and
 * remembers on this device what was shown and dismissed. Nothing it remembers
 * leaves the device.
 *
 * Three rules shape it:
 *
 * - **"News and invitations" off means no request.** The switch is read before
 *   the first fetch is scheduled, and turning it off cancels the timers and
 *   forgets the entries; `announce_fetch` is the only path to the network.
 * - **The start screen is complete in its first frame.** `loadAnnouncements`
 *   reads the verified cache before the window is shown, and a fresher feed
 *   changes the badge the next time the start screen is entered, never on it.
 * - **An announcement never interrupts.** No surface on the very first start,
 *   in fullscreen or the mini player, while casting or in a room; the
 *   automatic one only over the start screen with nothing else open.
 */
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';

import { readEntries, localise, type Action, type Entry } from './announce/feed';
import { forAuto, forStart, forTitlebar, launchTriggers, type Memory, type Moment, type Trigger } from './announce/pick';
import { cast } from './cast.svelte';
import { chrome } from './chrome.svelte';
import { locale } from './i18n.svelte';
import { opening } from './open.svelte';
import { overlays } from './overlays.svelte';
import { startScreen } from './start-screen.svelte';
import { wire } from './sync/wire.svelte';
import { mini } from './window-prefs.svelte';

const STORE_KEY = 'frameplayer.announce';
/// A few seconds after the start, like the update check, and every six hours.
const FIRST_FETCH_MS = 5000;
const FETCH_EVERY_MS = 6 * 3600 * 1000;
/// One more read after a refused pair: publishing writes the signature and
/// then the feed, so a read in between is refused for a few seconds.
const RETRY_REFUSED_MS = 5 * 60 * 1000;

interface Stored extends Memory {
  enabled: boolean;
  lastVersion: string | null;
}

/** What `announce_cached` / `announce_fetch` answer. */
interface Answer {
  serial: number;
  base: string;
  entries: unknown[];
  devOrigin: string | null;
  refused?: boolean;
}

/** A surface open on screen, and how long before it closes itself (0 = never). */
export interface Shown {
  entry: Entry;
  autoClose: number;
  /// Bumped on every opening, so the countdown restarts on the same entry.
  seq: number;
}

class Announce {
  /// "News and invitations". On by default.
  enabled = $state(true);
  /// The entries for this player, from the last verified feed.
  entries = $state<Entry[]>([]);
  /// What the start screen shows, frozen while it is on screen.
  startEntries = $state<Entry[]>([]);
  /// Media of a debug build pointed at a local server; null otherwise.
  devOrigin = $state<string | null>(null);
  memory = $state<Memory>({ shown: {}, dismissed: [] });
  firstStart = $state(false);
  /// This launch has asked the host once (whatever it answered). The cache is
  /// enough for the button and the badge, never for the automatic surface: an
  /// entry taken down since would show itself once more and count a showing.
  checked = $state(false);
  toast = $state<Shown | null>(null);
  post = $state<Shown | null>(null);
}

export const announce = new Announce();

let lastVersion: string | null = null;
let version = '';
let seq = 0;
/// Shown in this launch already (the automatic surface, at most once each).
const shownThisLaunch: string[] = [];
let triggers: Trigger[] = [];
let launchAnswered = false;

function loadStored() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Stored> | null;
    if (!raw) return;
    announce.enabled = raw.enabled !== false;
    announce.memory = {
      shown: typeof raw.shown === 'object' && raw.shown ? raw.shown : {},
      dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.filter((d) => typeof d === 'string') : [],
    };
    lastVersion = typeof raw.lastVersion === 'string' ? raw.lastVersion : null;
  } catch {
    /* a broken record is an empty one */
  }
}

function save() {
  const stored: Stored = { enabled: announce.enabled, ...$state.snapshot(announce.memory), lastVersion: version || lastVersion };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(stored));
  } catch {
    /* nothing to do: the worst case is a notification shown once more */
  }
}

function take(answer: Answer | null) {
  if (!answer) return;
  announce.devOrigin = answer.devOrigin;
  announce.entries = readEntries(answer.entries ?? [], { base: answer.base, devOrigin: answer.devOrigin });
}

/**
 * Before the window is shown: the switch, the memory, and the verified cache,
 * so the start screen's badge is there in its first frame. No request.
 */
export async function loadAnnouncements() {
  loadStored();
  version = await getVersion().catch(() => '');
  triggers = launchTriggers(lastVersion, version);
  announce.firstStart = await invoke<boolean>('announce_first_start').catch(() => false);
  if (announce.enabled) take(await invoke<Answer>('announce_cached').catch(() => null));
  announce.startEntries = announce.entries;
  save();
}

let retry: ReturnType<typeof setTimeout> | undefined;

async function fetchNow(again = true) {
  if (!announce.enabled) return;
  const answer = await invoke<Answer>('announce_fetch').catch(() => null);
  // Turned off while the request was out: forget what came back.
  if (!announce.enabled) return;
  take(answer);
  announce.checked = true;
  clearTimeout(retry);
  if (answer?.refused && again) retry = setTimeout(() => void fetchNow(false), RETRY_REFUSED_MS);
  // Not on screen: the start screen takes the fresh list when it is entered
  // next (see `initAnnounce`), never while somebody is looking at it.
  if (!startScreen.showEmpty) announce.startEntries = announce.entries;
}

export function setNewsEnabled(on: boolean) {
  announce.enabled = on;
  if (!on) {
    announce.entries = [];
    announce.startEntries = [];
    announce.toast = null;
    closePost();
  }
  save();
}

/** What the player is doing, for the rules in pick.ts. */
function moment(): Moment {
  return {
    firstStart: announce.firstStart,
    fullscreen: chrome.fullscreen,
    mini: mini.on,
    casting: cast.active,
    inRoom: wire.on,
    startScreen: startScreen.showEmpty,
    covered: overlays.any || opening.linkOpen,
  };
}

export const titlebarEntry = (): Entry | null => (announce.enabled ? forTitlebar(announce.entries, moment()) : null);
export const startEntry = (): Entry | null =>
  announce.enabled ? forStart(announce.startEntries, announce.memory, moment()) : null;

export function openPost(entry: Entry, autoClose = 0) {
  announce.toast = null;
  announce.post = { entry, autoClose, seq: ++seq };
  overlays.announcing = true;
}

export function closePost() {
  announce.post = null;
  overlays.announcing = false;
}

export function closeToast() {
  announce.toast = null;
}

/** Closed for good: the badge and the automatic surface go; the title-bar
 *  button stays as the quiet way back. */
export function dismiss(entry: Entry) {
  if (!announce.memory.dismissed.includes(entry.id)) announce.memory.dismissed.push(entry.id);
  if (announce.toast?.entry.id === entry.id) announce.toast = null;
  if (announce.post?.entry.id === entry.id) closePost();
  save();
}

/** An action pressed in the post. `open` goes to the browser — the player
 *  never downloads or runs what a feed names. */
export function runAction(entry: Entry, action: Action) {
  if (action.kind === 'dismiss') {
    dismiss(entry);
    return;
  }
  void openUrl(localise(action.url, locale())).catch(() => {});
}

function showAuto(entry: Entry) {
  const a = entry.show.auto!;
  shownThisLaunch.push(entry.id);
  announce.memory.shown[entry.id] = (announce.memory.shown[entry.id] ?? 0) + 1;
  save();
  if (a.as === 'post') openPost(entry, a.autoClose);
  else announce.toast = { entry, autoClose: a.autoClose, seq: ++seq };
}

// ---- media ------------------------------------------------------------------

const media = new Map<string, Promise<string | null>>();

/**
 * An image, a poster or a subtitle file as a blob URL, fetched by the host
 * (allowed hosts only, checksum when the feed gives one). One fetch per
 * address for the life of the window.
 */
export function mediaUrl(src: string, sha256: string | null, type: string): Promise<string | null> {
  const key = `${src}#${sha256 ?? ''}`;
  let p = media.get(key);
  if (!p) {
    p = invoke<ArrayBuffer>('announce_media', { url: src, sha256 })
      .then((buf) => URL.createObjectURL(new Blob([buf], { type })))
      .catch((e) => {
        console.info('announcement media not loaded:', e);
        media.delete(key);
        return null;
      });
    media.set(key, p);
  }
  return p;
}

// ---- standing effects --------------------------------------------------------

/**
 * The fetch schedule while the switch is on, the start screen's snapshot, and
 * the automatic surface. **Must be called from a component's initialization**
 * (see `initChrome`).
 */
export function initAnnounce() {
  // The network: nothing at all while the switch is off.
  $effect(() => {
    if (!announce.enabled) return;
    const first = setTimeout(() => void fetchNow(), FIRST_FETCH_MS);
    const every = setInterval(() => void fetchNow(), FETCH_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      clearTimeout(retry);
    };
  });

  // Entering the start screen takes the freshest list; while it is up the
  // badge does not change under the viewer.
  $effect(() => {
    if (startScreen.showEmpty) announce.startEntries = $state.snapshot(announce.entries) as Entry[];
  });

  // A notification over the start screen goes when the start screen does.
  $effect(() => {
    if (!startScreen.showEmpty || fullscreenOrMini()) announce.toast = null;
  });

  // The automatic surface. `launch`/`after-update` are answered at the first
  // start screen of this launch (a launch with a file defers them there);
  // `start-screen` at any. The delay is waited out and the rules asked again.
  $effect(() => {
    if (!announce.enabled || !announce.checked || announce.toast || announce.post) return;
    const now = launchAnswered ? (['start-screen'] as Trigger[]) : triggers;
    const entry = forAuto(announce.entries, announce.memory, moment(), now, shownThisLaunch);
    if (!entry) return;
    const timer = setTimeout(
      () => {
        launchAnswered = true;
        const still = forAuto(announce.entries, announce.memory, moment(), now, shownThisLaunch);
        if (still?.id === entry.id) showAuto(entry);
      },
      (entry.show.auto?.delay ?? 0) * 1000,
    );
    return () => clearTimeout(timer);
  });
}

function fullscreenOrMini() {
  return chrome.fullscreen || mini.on;
}
