/**
 * Seekbar hover thumbnails.
 *
 * Rust owns the decoding and the disk cache (thumb_service.rs); this side only
 * asks for a position and keeps the blob URLs alive.
 *
 * Two kinds of request, for the same reason the seekbar drag has two kinds of
 * seek. While the cursor moves, frames come from the storyboard grid: instant,
 * but quantised to the grid step (10 s on anything longer than 40 minutes).
 * When it comes to rest, that position IS the moment being aimed at, so the
 * exact frame is fetched and replaces the grid one — the same trade
 * `scheduleDragSettle()` makes with the video itself.
 */

import { hasPreviewCore, previewAsked, previewFrame, thumbGet, thumbLayered, thumbShow, thumbStart } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';

import { crop } from './crop.svelte';
import { parseRect } from './crop-geometry';
import { isDemoSource } from './demo.svelte';
import { EXACT_LIMIT_DEFAULT, EXACT_LIMIT_MAX, EXACT_MODE_DEFAULT, EXACT_LIMIT_MIN, isAutoOff, isTransient, parseExactLimit, parseExactPrefs, type ExactMode } from './exact-mode';
import { isNetworkSource, player } from './player.svelte';
import { parseTorrentUrl } from './source';
import { positionBuffered } from './torrent.svelte';

class Thumbs {
  /// Previews come one at a time from a file that is still downloading: there
  /// is no grid, so nothing appears until the cursor rests, and only over a
  /// stretch that has arrived.
  partial = $state(false);
  /// The source is a link (ROADMAP-v2 V2-12, step 4): no storyboard and no
  /// frame service at all — either would pull the stream a second time — and
  /// the one preview there is comes from the host's preview core, which opens
  /// the link itself and answers a resting cursor with one seek, one request.
  /// The setting is not asked: Off would leave a link with no preview at all,
  /// while it exists to choose between two pictures a file has. Nothing under a
  /// moving cursor, as for a file still downloading.
  stream = $state(false);
  /// A storyboard is running and the hover popup is worth showing a frame in.
  /// **Not** the same as "the source is local": a torrent turns this on only
  /// once its file is complete, which happens some way into playback.
  available = $state(false);
  src = $state<string | null>(null);
  /// `src` while it is fading in over the frame it replaces (`base`, which
  /// stays underneath for the length of the fade). Null otherwise.
  fading = $state<string | null>(null);
  /// The last frame known to have its picture, kept as an element of its own
  /// under `src` until `src` has one too (`thumbLoaded`). An <img> paints
  /// nothing until its source has decoded, and for that frame what is behind
  /// the popup showed through the picture: measured in Skathi, one fully
  /// transparent frame on every swap while the cursor moved. The frame as the
  /// <img>'s `background-image` did not cover it, since a background has to
  /// decode as well; an element that has already painted the frame does.
  /// Null after a file change, so no frame of another file is ever shown.
  base = $state<string | null>(null);
  /// The frames shown lately, oldest first: each keeps its element, hidden.
  /// Skathi gives a source back the moment no element shows it, and in the
  /// frame it does so the pictures still on screen were measured blank: so
  /// frames are given back when the popup closes (`thumbsClosed`), and while
  /// it is open only past `KEPT_OPEN`. A frame the cursor returns to is also
  /// already decoded.
  kept = $state<string[]>([]);
  /// The loader: raised only once a grid request has taken `LOADER_DELAY_MS`
  /// (a JS timer rather than a CSS `transition-delay`, which not every engine
  /// honours), and dropped the moment a frame lands.
  loading = $state(false);
  /// The viewer's choice: whether to replace the storyboard frame with the
  /// exact one when the cursor rests (`exact-mode.ts`). Off, the preview never
  /// changes under a still cursor — at the price of showing the nearest grid
  /// frame (up to 5 s away on a long film) rather than the one a click would
  /// land on. That change of picture after the cursor stops is what some
  /// viewers read as a glitch, and neither answer is wrong, so it is theirs to
  /// make. Off is the default; Auto leaves it to the host's measurements: on
  /// where this machine answers a kind of file quickly and playback keeps its
  /// frames.
  mode = $state<ExactMode>(EXACT_MODE_DEFAULT);
  /// Auto's limit on the time to the exact frame, ms: the viewer's own answer
  /// to how long a wait for the switch is too long (`exact-mode.ts`).
  limitMs = $state(EXACT_LIMIT_DEFAULT);
  /// The position whose exact frame the host's preview core has drawn on its
  /// own layer under the page (`<sk-layer name="preview">`), or null: the
  /// popup then shows that layer instead of a picture of the page's. The core
  /// is playback's own decoder and renderer a second time, so the frame is
  /// the one a click lands on, in playback's colours, HDR included. Null
  /// again the moment the cursor moves on.
  live = $state<number | null>(null);
  /// Where that layer goes: the inside of the popup's outline, in CSS px of
  /// the window, measured by the seekbar and laid out by `PreviewLayer`.
  liveBox = $state<{ x: number; y: number; w: number; h: number; r: number } | null>(null);
  /// The storyboard cell the host has drawn on that same layer, by its grid
  /// key, or null. Only for an HDR file playing as HDR (`thumbLayered`):
  /// there the page's JPEGs are tone-mapped SDR, the exact frame on the layer
  /// is HDR, and the two differed in brightness at every rest. So the cells
  /// are HDR pictures on the layer too, and the popup shows the layer from
  /// the first frame of a hover to its end. Null for an SDR file, whose
  /// frames are the page's as before.
  cell = $state<number | null>(null);
  /// The popup shows the host's layer rather than a picture of the page's.
  get layered(): boolean {
    return this.live !== null || this.cell !== null;
  }
}

export const thumbs = new Thumbs();

const PREFS_KEY = 'frameplayer.thumbs';

export function loadThumbPrefs() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(PREFS_KEY);
  } catch {
    // no storage: the default stays
  }
  thumbs.mode = parseExactPrefs(raw);
  thumbs.limitMs = parseExactLimit(raw);
}

function saveThumbPrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: thumbs.mode, limitMs: thumbs.limitMs }));
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

export function setExactLimit(ms: number) {
  thumbs.limitMs = Math.min(EXACT_LIMIT_MAX, Math.max(EXACT_LIMIT_MIN, ms));
  // The host judges its kept time against the new limit: a file it had turned off is asked again.
  autoOff = null;
  saveThumbPrefs();
}

export function setExactMode(mode: ExactMode) {
  thumbs.mode = mode;
  if (mode === 'off') clearTimeout(settleTimer);
  // A file Auto turned off is the host's verdict, which Always overrides: asked again from the next rest.
  autoOff = null;
  saveThumbPrefs();
}

/// A file whose kind the host's Auto turned the exact frame off for: not asked again while it is open.
let autoOff: string | null = null;

/// Whether a resting cursor asks for the exact frame. A file still downloading
/// has no grid, so there the exact frame is the only preview there is and the
/// setting does not get a say.
function exactWanted(): boolean {
  if (thumbs.partial || thumbs.stream) return true;
  if (thumbs.mode === 'auto') return autoOff === null || autoOff !== thumbPath;
  return thumbs.mode === 'always';
}

/// Grid cells, keyed by cell index. Exact frames are keyed by PTS and the two
/// spaces overlap numerically (cell 12 vs 12.0 s), hence two maps rather than
/// one — a collision would show a frame from elsewhere in the film.
const cache = new Map<number, string>();
const exactCache = new Map<number, string>();
/// Exact frames accumulate one per rest; the grid map is bounded by the file's
/// cell count, this one is not.
const EXACT_CACHE_MAX = 48;
let trailing: ReturnType<typeof setTimeout> | undefined;
let throttledAt = 0;
let reqSeq = 0;
let startedFor: string | null = null;
/// How long the cursor must sit still before the exact frame is fetched.
///
/// Shorter than scheduleDragSettle()'s 120 ms, deliberately: that timer gates a
/// seek of the video itself, this one only a 320px thumbnail. Pointer moves
/// arrive every 8–17 ms, so 70 ms of silence is already four frames of genuinely
/// not moving, and every millisecond here is paid in full before the user sees
/// the corrected frame.
const SETTLE_MS = 70;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let exactShownAt: number | null = null;
let exactShownSrc: string | null = null;
/// One exact request in flight at a time, as pumpScrubSeek does with seeks: each
/// one costs a GOP of software decode (measured 120 ms on 1080p, up to 1.9 s on
/// 4K60 VP9), so a slow sweep across the bar could otherwise queue several
/// seconds of decoding whose results are all stale on arrival.
let exactInFlight = false;
let exactPending = false;
/// The page's current hover position. Kept so a queued request can re-read where
/// the cursor is NOW rather than replay where it was when the request was made.
let hoverAt: (() => number | null) | null = null;
/// How long the replaced frame stays under one that is fading in. It has to
/// outlast `.thumb.fadein`'s animation in SeekBar.svelte: a frame part of the
/// way in, with nothing under it, shows what is behind the popup.
const FADE_HOLD_MS = 260;
let fadeTimer: ReturnType<typeof setTimeout> | undefined;
/// Longer than a storyboard cell's usual round trip, so a moving cursor never
/// sees the loader; short enough that a slow decode still says it is working.
const LOADER_DELAY_MS = 200;
let loaderTimer: ReturnType<typeof setTimeout> | undefined;
function loaderOff() {
  clearTimeout(loaderTimer);
  thumbs.loading = false;
}

/**
 * Starts the background storyboard once both the path and the duration are
 * known — mpv's event order between the two is not guaranteed, so this is
 * called from both.
 */
/// While a television owns playback, the storyboard is a prefetch for a gesture
/// nobody is making. It decodes the **whole** file in software — three threads
/// on a duty cycle, which on a 4K release is the better part of two cores for
/// minutes — to make hovering instant, and during a cast the viewer is looking
/// at the television. Hovering still works meanwhile: a cell with no cached
/// frame is decoded on demand, one seek per hover instead of none.
///
/// Set by the cast session rather than read from it, so this module keeps
/// depending on nothing.
let suspended = false;

export function suspendThumbs(on: boolean) {
  suspended = on;
  // Ending a session is exactly when the prefetch becomes worth doing again,
  // and `startedFor` is only set once something actually started, so this
  // resumes rather than restarts.
  if (!on) maybeStartThumbs();
}

export function maybeStartThumbs() {
  const src = player.filePath;
  if (suspended || !src || player.duration <= 0 || startedFor === src) return;
  // Onboarding's demo has no frames to decode; its preview is dressed by hand.
  if (isDemoSource(src)) return;

  // Never a storyboard for a stream. It decodes the WHOLE file in the
  // background to fill the hover previews — over a network source that means
  // pulling the entire thing a second time, in an order unrelated to playback,
  // while the player is trying to buffer the next thirty seconds of it. A link
  // gets the preview core's frame under a resting cursor instead (`startStream`).
  //
  // **A torrent is the exception, once the file has arrived.** Then it is an
  // ordinary file on this disk and decoding it costs nothing, so the reason for
  // the gate is gone. `torrent_local_path` answers only for a *complete* file
  // and that is load-bearing: the files are sparse, so a stretch that has not
  // arrived reads back as zeros rather than failing, and a storyboard built over
  // one would be black frames and mush with nothing to say it went wrong.
  if (isNetworkSource(src)) {
    const ref = parseTorrentUrl(src);
    if (!ref) {
      startStream(src);
      return;
    }
    // `startedFor` is set only once something actually starts, so this stays
    // retryable: a torrent's file completes some way *into* playback, and the
    // status poll calls back here when it does. The in-flight guard is what
    // keeps a once-a-second poll from stacking lookups.
    if (lookingUp === src) return;
    lookingUp = src;
    void (async () => {
      const local = await torrentLocalPath<{ path: string; complete: boolean } | null>({ infoHash: ref.infoHash, index: ref.index },
      ).catch(() => null);
      lookingUp = null;
      // Still the same video? This awaited a round trip, and a torrent file
      // completes long after it starts playing — by which time the viewer may
      // be two episodes on.
      if (!local || player.filePath !== src) return;

      if (local.complete) {
        startedFor = src;
        partialPath = null;
        resetThumbCache();
        startStoryboard(local.path, player.duration);
        return;
      }

      // Not finished, so the background grid pass must not run — it walks the
      // file start to end and would decode straight through a hole, producing
      // black frames with nothing to say they are wrong. Single frames are fine
      // where the data is, which is what `positionBuffered` decides.
      if (partialPath !== local.path) {
        partialPath = local.path;
        thumbPath = local.path;
        thumbs.available = true;
        thumbs.partial = true;
      }
    })();
    return;
  }

  startedFor = src;
  partialPath = null;
  resetThumbCache();
  startStoryboard(src, player.duration);
}

/// What the thumbnail service is working on, which is **not** `player.filePath`
/// for a torrent: there it is the file on disk behind the loopback URL.
let thumbPath: string | null = null;
/// A `torrent_local_path` round trip is in flight for this source.
let lookingUp: string | null = null;
/// The on-disk file of a torrent that is still downloading. Single frames may
/// be decoded from it; a storyboard may not.
let partialPath: string | null = null;

/// A link: previews only from the preview core, only on a resting cursor
/// (`thumbs.stream`). Not where this host has no core, and not for a live
/// stream, which has no duration to place a cursor on.
function startStream(src: string) {
  if (!hasPreviewCore()) return;
  startedFor = src;
  resetThumbCache();
  thumbPath = src;
  thumbs.available = true;
  thumbs.stream = true;
}

function startStoryboard(path: string, duration: number) {
  thumbPath = path;
  thumbs.available = true;
  thumbs.partial = false;
  void thumbStart({ path, duration }).catch((e) => {
    thumbs.available = false;
    console.warn('thumb_start failed:', e);
  });
}

export function requestThumb(pos: number, hoverTime: () => number | null) {
  if (!thumbPath) return;
  hoverAt = hoverTime;
  // Armed from the pointer move, NOT from every request: the throttle below
  // re-enters up to 85 ms later, and re-arming there pushed the exact frame a
  // further 85 ms out for nothing the user did.
  clearTimeout(settleTimer);
  if (thumbs.live !== null && Math.abs(thumbs.live - pos) > 1e-6) {
    // Where the host draws the cells too, its layer keeps the exact frame until the next cell is
    // there, so the popup goes on showing the layer (`HELD`): taking its element away and giving it
    // back in one go can leave the layer hidden under an outline with nothing in it (measured).
    if (thumbPath && !thumbs.partial && thumbLayered(thumbPath)) thumbs.cell ??= HELD;
    thumbs.live = null;
  }
  if (exactWanted()) settleTimer = setTimeout(fireExactThumb, SETTLE_MS);
  // No grid exists for a file that is still downloading or for a link — there
  // is no storyboard behind either — so the moving-cursor request would only
  // ever miss.
  if (!thumbs.partial && !thumbs.stream) pumpGridThumb(pos, hoverTime);
}

/// Grid frames while the cursor moves: throttled with a trailing call, because
/// the last cursor position always has to reach a request — otherwise the
/// preview sticks on the second-to-last frame.
function pumpGridThumb(pos: number, hoverTime: () => number | null) {
  const since = performance.now() - throttledAt;
  if (since < 80) {
    clearTimeout(trailing);
    trailing = setTimeout(() => {
      const t = hoverTime();
      if (t !== null) pumpGridThumb(t, hoverTime);
    }, 85 - since);
    return;
  }
  throttledAt = performance.now();
  void issueThumb(pos, false);
}

/// The cursor stopped — fetch the frame at exactly where it rests.
function fireExactThumb() {
  const t = hoverAt?.() ?? null;
  if (t === null) return;
  // Already showing this exact frame: re-resting on the same spot must not
  // re-decode a GOP. It has to be the frame ON SCREEN, not merely one fetched
  // for this position before — hover positions are pixel-quantised, so leaving
  // and returning to the same pixel is common, and by then the grid frame is
  // what is displayed.
  if (exactShownAt !== null && Math.abs(exactShownAt - t) < 1e-6 && thumbs.src === exactShownSrc)
    return;
  if (thumbs.live !== null && Math.abs(thumbs.live - t) < 1e-6) return;
  if (exactInFlight) {
    exactPending = true;
    return;
  }
  // The pending grid request is for this same resting position and is strictly
  // worse than what is now on its way. Dropping it also removes the only way it
  // could land last and overwrite the exact frame.
  clearTimeout(trailing);
  exactInFlight = true;
  void issueExact(t).finally(() => {
    exactInFlight = false;
    if (exactPending) {
      exactPending = false;
      fireExactThumb();
    }
  });
}

/// The device px the preview core draws at: the popup's picture at its widest
/// (184 CSS px less the outline), so a narrower popup scales one frame down.
const LIVE_W = 180;

/// A file the preview core refused (a link's local copy it cannot open, no
/// device to share): asked once, then left to the frame service. A failure of
/// one rest (`isTransient`: a newer hover, a picture that could not go up)
/// leaves the file to the core.
let liveRefused: string | null = null;

/// The frame under a resting cursor: from the host's preview core where there
/// is one, and from the frame service where there is not or it cannot. Not
/// for a file still downloading (the core would decode the holes). A cropped
/// picture is the core's to follow: it is made with playback's own crop and
/// aspect, so its frame has the shape of the popup's box.
///
/// In Auto the frame service is not asked in the core's place: its exact frame
/// is software decoding nobody measured on this machine (up to 1.9 s on 4K60
/// VP9), which is what Auto exists to keep off a resting cursor. The popup
/// then keeps the storyboard's frame. Always asks the service as it did.
async function issueExact(pos: number) {
  const path = thumbPath;
  const fallback = () => (thumbs.mode === 'always' || thumbs.partial ? issueThumb(pos, true) : undefined);
  if (!path || thumbs.partial) return issueThumb(pos, true);
  if (!hasPreviewCore() || liveRefused === path) return fallback();
  const seq = ++reqSeq;
  // A link has no grid frame on screen while its first frame comes over the
  // network, so it says it is working, as a grid request does.
  if (thumbs.stream) {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  previewAsked(seq, true);
  try {
    // `source` is what playback opened, by which the host knows the file's kind: a torrent's
    // loopback address where `path` is its file on disk.
    await previewFrame({
      path,
      source: player.filePath ?? path,
      pos,
      width: LIVE_W * Math.max(1, window.devicePixelRatio || 1),
      always: thumbs.mode === 'always' || thumbs.stream,
      limitMs: thumbs.limitMs,
    });
  } catch (e) {
    if (thumbPath !== path) return;
    if (seq === reqSeq) loaderOff();
    if (thumbs.stream) {
      // No other preview to fall back on: a link the core cannot open gets no
      // popup frame at all, rather than an empty box at every rest.
      if (isTransient(e)) console.warn('preview core, this rest:', e);
      else {
        liveRefused = path;
        thumbs.available = false;
        console.warn('preview core, link:', e);
      }
      return;
    }
    if (isAutoOff(e)) autoOff = path;
    else if (isTransient(e)) console.warn('preview core, this rest:', e);
    else {
      liveRefused = path;
      console.warn('preview core:', e);
    }
    if (thumbs.mode === 'always') return fallback();
    // Auto asks the service for no exact frame, so the rest keeps the storyboard's. This request
    // took the place of the cell still on its way for the same rest (`reqSeq`), which is then
    // dropped when it lands: ask for it again, or the first rest on a file shows nothing at all.
    if (seq === reqSeq && hoverAt?.() === pos) return issueThumb(pos, false);
    return;
  }
  // The cursor has moved on, or the file has changed: the layer keeps this
  // frame unseen, and the next rest asks again.
  if (seq !== reqSeq || thumbPath !== path) return;
  loaderOff();
  if (hoverAt?.() !== pos) return;
  thumbs.live = pos;
}

async function issueThumb(pos: number, exact: boolean) {
  // A link is never decoded by the frame service: that would be the stream
  // pulled a second time (`thumbs.stream`).
  if (!thumbPath || thumbs.stream) return;
  // Decoding outside a downloaded stretch reads zeros out of the sparse file and
  // yields a black frame that looks like a real one. The gate is here rather
  // than at the call site so no future caller can skip it.
  if (thumbs.partial && !positionBuffered(pos / Math.max(1e-9, player.duration))) {
    thumbs.src = null;
    return;
  }
  if (!thumbs.partial && thumbLayered(thumbPath)) return issueCell(thumbPath, pos, exact);
  thumbs.cell = null;
  return issueJpeg(pos, exact);
}

/// `thumbs.cell` while the host's layer still shows the exact frame the cursor
/// has just left, until the next cell replaces it.
const HELD = -1;

/// The part of the full frame the popup's box shows, as fractions of it: the
/// picture inside a crop, which the page's JPEGs get from `object-position`.
function cropFraction(): [number, number, number, number] {
  const r = parseRect(player.videoCrop);
  const f = crop.full;
  if (!r || !f || f.w <= 0 || f.h <= 0) return [0, 0, 1, 1];
  return [r.x / f.w, r.y / f.h, r.w / f.w, r.h / f.h];
}

/// The frame `issueJpeg` would show, drawn by the host as an HDR picture on
/// its preview layer (an HDR file playing as HDR): the cell under a moving
/// cursor, or the service's exact frame where the preview core does not
/// answer. The host keeps the newest request's picture (`seq`), so an answer
/// that comes late is never drawn over a newer one. A failure falls back to
/// the JPEG, which is SDR but is a frame.
async function issueCell(path: string, pos: number, exact: boolean) {
  const seq = ++reqSeq;
  if (!exact) {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  previewAsked(seq, exact);
  try {
    const key = await thumbShow({ path, pos, exact, seq, crop: cropFraction() });
    if (seq !== reqSeq || thumbPath !== path) return;
    loaderOff();
    if (exact) thumbs.live = pos;
    else thumbs.cell = key;
  } catch (e) {
    if (seq !== reqSeq || thumbPath !== path) return;
    loaderOff();
    console.warn('thumb_show failed:', e);
    thumbs.cell = null;
    return issueJpeg(pos, exact);
  }
}

async function issueJpeg(pos: number, exact: boolean) {
  if (!thumbPath) return;
  const seq = ++reqSeq;
  // Only the grid request may raise the spinner. An exact request always has a
  // grid frame already on screen, and flashing a spinner over it every time the
  // cursor stops is noise, not feedback.
  if (!exact) {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  try {
    const buf = await thumbGet({ path: thumbPath, pos, exact });
    // Past this guard the request is the newest one, so nothing else is coming
    // to lower the spinner — every exit below has to lower it itself, whether
    // or not this particular request was the one that raised it.
    if (seq !== reqSeq) return;
    if (buf.byteLength <= 8) {
      loaderOff();
      return;
    }
    // Cell index for a grid frame, PTS for an exact one — separate key spaces.
    const key = new DataView(buf).getFloat64(0, true);
    const store = exact ? exactCache : cache;
    let url = store.get(key);
    if (url) {
      // Move to the end. Pruning drops the oldest entry, and a hit means the
      // frame about to be shown is an old one — leaving it at the front would
      // let a later insert revoke the URL out from under the <img>.
      if (exact) {
        store.delete(key);
        store.set(key, url);
      }
    } else {
      url = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
      store.set(key, url);
      if (exact) pruneExactCache();
    }
    // A refined frame replaces one the user has already been reading, and in
    // ~40 % of hovers it is a different scene — hard-cutting it in reads as a
    // glitch, so it fades in over the frame it replaces, which stays
    // underneath as the floor until the fade is over. (It used to be the
    // other way round, the outgoing frame fading out on top in an element
    // made for the fade: an <img> held its previous content until a new
    // source decoded, and the incoming frame on top would have shown that.
    // Every frame is an element of its own now, so there is no previous
    // content; and the made-for-the-fade element was a source handed back
    // when it went, which is the blank frame `kept` exists to prevent.)
    // Without a floor there is nothing to fade over. Grid frames get no fade
    // at all — those track a moving cursor and have to be instant.
    clearTimeout(fadeTimer);
    if (exact && thumbs.src && thumbs.src !== url && thumbs.base) {
      thumbs.fading = url;
      fadeTimer = setTimeout(() => {
        thumbs.fading = null;
        if (loaded === thumbs.src) thumbs.base = loaded;
      }, FADE_HOLD_MS);
    } else {
      thumbs.fading = null;
    }
    thumbs.src = url;
    if (!thumbs.kept.includes(url)) thumbs.kept.push(url);
    trim(KEPT_OPEN);
    loaderOff();
    if (exact) {
      exactShownAt = pos;
      exactShownSrc = url;
    }
  } catch (e) {
    if (seq === reqSeq) loaderOff();
    // no thumbnail — the tooltip shows only the time
    console.warn('thumb_get failed:', e);
  }
}

/// A 320px frame each, decoded (about 230 KB): what stays between two hovers,
/// and the most one hover may gather before it has to give frames back while
/// it is open.
const KEPT_CLOSED = 24;
const KEPT_OPEN = 120;
/// `load` says the source can be read, not that it has been painted: the
/// decode follows it (within two painted frames, measured in Skathi). The
/// frame underneath stays this many painted frames past `load`; holding it
/// longer costs nothing, the newer one paints over it as soon as it can.
const FLOOR_FRAMES = 4;

/// The newest frame whose <img> has loaded.
let loaded: string | null = null;

function trim(max: number) {
  for (let i = 0; thumbs.kept.length > max && i < thumbs.kept.length; ) {
    const old = thumbs.kept[i];
    if (old === thumbs.src || old === thumbs.base) i++;
    else thumbs.kept.splice(i, 1);
  }
}

/// The preview's <img> for `url` has loaded. Only the newest frame takes the
/// floor: one that loaded after the cursor had moved on is not what `src` will
/// cover, and the floor under it is already a frame that painted.
export function thumbLoaded(url: string) {
  loaded = url;
  let frames = 0;
  const held = () => {
    if (frames++ < FLOOR_FRAMES) return void requestAnimationFrame(held);
    // A frame that is fading in takes the floor when its fade ends.
    if (url === thumbs.src && url !== thumbs.fading) thumbs.base = url;
  };
  held();
}

/// The popup closed: the time to give frames back, with none of them on
/// screen.
export function thumbsClosed() {
  // A request still on its way raises nothing over the next hover.
  loaderOff();
  thumbs.live = null;
  thumbs.cell = null;
  trim(KEPT_CLOSED);
}

/// Oldest first: Map preserves insertion order, and an entry the preview is
/// currently showing was inserted last, so it cannot be the one dropped.
function pruneExactCache() {
  while (exactCache.size > EXACT_CACHE_MAX) {
    const oldest = exactCache.keys().next();
    if (oldest.done) return;
    URL.revokeObjectURL(exactCache.get(oldest.value)!);
    exactCache.delete(oldest.value);
  }
}

/**
 * The preview handed to somebody who draws it themselves: one still for every
 * position (onboarding's demo, whose source has nothing to decode).
 *
 * **The service is cut off whole, not just left unasked.** `thumbPath` is what
 * a hover asks the service about, and it outlives the file it was set for:
 * nothing clears it when a file is closed, because the next file's start
 * replaces it. A demo started over a film therefore kept the film's path, and
 * a pointer resting on the demo's seekbar fetched the film's frame at that
 * position, which arrived a moment later over the demo's still. So: the path
 * and both caches go, the request counter moves on (an answer still on its
 * way from the service is nobody's and is dropped by `issueThumb`'s own
 * guard), and `startedFor` is forgotten, so the same film opened again
 * afterwards gets its storyboard back instead of being taken for running.
 */
export function stageThumbs(frame: string) {
  cutThumbService();
  thumbs.kept = [frame];
  thumbs.src = frame;
  thumbs.base = frame;
  thumbs.available = true;
}

/** The staged preview is over: nothing to show until a file starts its own. */
export function unstageThumbs() {
  cutThumbService();
}

function cutThumbService() {
  resetThumbCache();
  reqSeq++;
  startedFor = null;
  lookingUp = null;
  hoverAt = null;
}

export function resetThumbCache() {
  // A new file has no storyboard until one is started for it. Left set, the
  // popup would reserve its 180px frame over a torrent whose data has not
  // arrived — the "preview that broke rather than one that was never coming"
  // this already learned to avoid for streams.
  thumbs.available = false;
  thumbs.partial = false;
  thumbs.stream = false;
  thumbPath = null;
  partialPath = null;
  clearTimeout(settleTimer);
  clearTimeout(trailing);
  clearTimeout(fadeTimer);
  thumbs.fading = null;
  loaded = null;
  thumbs.base = null;
  thumbs.kept = [];
  loaderOff();
  for (const url of cache.values()) URL.revokeObjectURL(url);
  for (const url of exactCache.values()) URL.revokeObjectURL(url);
  cache.clear();
  exactCache.clear();
  exactShownAt = null;
  exactShownSrc = null;
  exactPending = false;
  thumbs.src = null;
  thumbs.live = null;
  thumbs.cell = null;
  liveRefused = null;
  autoOff = null;
}
