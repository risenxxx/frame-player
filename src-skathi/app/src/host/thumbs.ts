// Frames decoded outside playback (the host's FFmpeg service): the seekbar's previews, posters,
// the black bars of a picture.
import { call, count } from './calls';
import { mpv, optional } from './native';

/** The bytes of a `Uint8Array` as an `ArrayBuffer` of their own, which is what the page decodes. */
export function arrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

/** A rectangle of the picture, in its own pixels. */
export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Whether this host has a second mpv core for the frame under a resting cursor (`previewFrame`). */
export function hasPreviewCore(): boolean {
  return typeof optional.previewFrame === 'function';
}

/**
 * The exact frame at `pos`, drawn by the host onto `<sk-layer name="preview">`: resolves with the
 * frame's time once it is there, and rejects when the host cannot show one (the caller then asks
 * `thumbGet`), or with Auto's "off" for the file's kind (`AUTO_OFF` in `$lib/exact-mode`) unless
 * `always`. `limitMs` is Auto's limit on the time to that frame. `source` is what playback opened, by
 * which Auto knows the file's kind: `path` itself, or a torrent's loopback address where `path` is its
 * file on disk.
 */
export function previewFrame(arg: { path: string; source: string; pos: number; width: number; always: boolean; limitMs: number }): Promise<number> {
  return call('thumbs.previewFrame', () => {
    const ask = optional.previewFrame;
    if (!ask) return Promise.reject(new Error('this host has no preview core'));
    // Started, and answered by the `preview` event: the host's wait (a core opening, a link's
    // network) holds none of Skathi's task workers.
    listenPreview();
    const id = ++previewJobs;
    return new Promise<number>((resolve, reject) => {
      previewWaiting.set(id, { resolve, reject });
      try {
        ask(id, String(arg.path ?? ''), String(arg.source ?? arg.path ?? ''), Number(arg.pos) || 0, Math.max(16, Math.round(Number(arg.width) || 0)), !!arg.always, Number(arg.limitMs) || 0);
      } catch (e) {
        previewWaiting.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
}

let previewJobs = 0;
let previewListening = false;
const previewWaiting = new Map<number, { resolve: (pts: number) => void; reject: (e: Error) => void }>();

function listenPreview() {
  if (previewListening) return;
  previewListening = true;
  mpv.on('preview', (answer) => {
    const asked = previewWaiting.get(answer.id);
    if (!asked) return;
    previewWaiting.delete(answer.id);
    if (answer.ok) asked.resolve(Number(answer.value));
    else asked.reject(new Error(String(answer.error ?? 'failed')));
  });
}

/**
 * Whether the hover's storyboard frames of `path` are drawn by the host on `<sk-layer name="preview">`
 * as HDR pictures (`thumbShow`), in place of the page's JPEGs (`thumbGet`): an HDR file playing as HDR,
 * where the exact frame on that layer is HDR too.
 */
export function thumbLayered(path: string): boolean {
  count('thumbs.layered');
  return optional.thumbLayered?.(String(path ?? '')) ?? false;
}

/**
 * Request `seq` for a picture on `<sk-layer name="preview">` is about to go (`thumbShow`, or `exact`:
 * `previewFrame` or `thumbShow` of an exact frame): the host keeps the page's order of requests, so a late
 * answer is never drawn over a newer one.
 */
export function previewAsked(seq: number, exact: boolean): void {
  count('thumbs.previewAsked');
  optional.previewAsked?.(Math.max(0, Math.round(Number(seq) || 0)), !!exact);
}

/**
 * The frame `thumbGet` would answer (the cell at `pos`, or the exact one), drawn by the host as an HDR
 * picture onto `<sk-layer name="preview">`: resolves with the same key once it is on its way there.
 * `seq` orders the requests; `crop` is the part of the frame the popup shows, as fractions.
 */
export function thumbShow(arg: { path: string; pos: number; exact: boolean; seq: number; crop: [number, number, number, number] }): Promise<number> {
  return call('thumbs.show', () => {
    const show = optional.thumbShow;
    if (!show) return Promise.reject(new Error('this host draws no storyboard frame'));
    return show(String(arg.path ?? ''), Number(arg.pos) || 0, !!arg.exact, Math.max(0, Math.round(Number(arg.seq) || 0)), arg.crop.map((v) => Number(v) || 0));
  });
}

export function thumbStart(arg: { path: string; duration: number }): Promise<void> {
  return call('thumbs.start', () => mpv.thumbStart(String(arg.path ?? ''), Number(arg.duration) || 0));
}

/** One preview: `[f64 key, little endian][JPEG]`, the key being the time of the frame that was decoded. */
export function thumbGet(arg: { path: string; pos: number; exact: boolean }): Promise<ArrayBuffer> {
  return call('thumbs.get', () => mpv.thumbGet(String(arg.path ?? ''), Number(arg.pos) || 0, !!arg.exact).then(arrayBuffer));
}

export function forgetThumbs(arg: { path: string }): Promise<void> {
  return call('thumbs.forget', () => mpv.forgetThumbs(String(arg.path ?? '')));
}

/** How many files' previews were dropped. */
export function forgetThumbsUnder(arg: { folder: string }): Promise<number> {
  return call('thumbs.forgetUnder', () => mpv.forgetThumbsUnder(String(arg.folder ?? '')));
}

let clears = 0;

/// How many times the caches were cleared in this run: a search that makes
/// several host calls notes it once and stops when it moves (skip-detect).
export function thumbCacheClears(): number {
  return clears;
}

export function clearThumbCache(): Promise<void> {
  clears++;
  return call('thumbs.clearCache', () => mpv.clearThumbCache());
}

/**
 * A frame of `path` near `pos`, decoded under a time and reading budget. `id`, the start screen's
 * entry, files a decoded frame as that entry's saved poster (`posterSaved` then has it at the next
 * launch) and makes the host remember a file that gives none until the file changes; without it
 * nothing is written. The host's purge count is read here, synchronously, as the request is made: the
 * filing is held to it, so a removal from the list (`forgetPoster`, also synchronous) that comes after
 * this call refuses the filing however long the decode waited in the host's queue.
 */
export function posterFrame(arg: { path: string; pos: number; id?: string }): Promise<ArrayBuffer> {
  const id = String(arg.id ?? '');
  const epoch = requestEpoch(id);
  return call('thumbs.posterFrame', () => mpv.posterFrame(String(arg.path ?? ''), Number(arg.pos) || 0, id, epoch).then(arrayBuffer));
}

/**
 * The purge count a poster request carries: read only for one that files something (`id`), and
 * counted under a name of its own, as it is a native call that `call` does not wrap (it has to
 * happen now, not inside the request's promise chain). A request without an id files nothing, and
 * the host ignores its count.
 */
function requestEpoch(id: string): number {
  if (!id) return 0;
  count('thumbs.cacheEpoch');
  return mpv.cacheEpoch();
}

/**
 * The same for the home screen's large cards: a wider frame. `width` is the card's width in device
 * pixels; the frame fits its 16:9 box (0: the widest the host makes). `id` as for `posterFrame`.
 */
export function posterFrameWide(arg: { path: string; pos: number; width?: number; id?: string }): Promise<ArrayBuffer> {
  const id = String(arg.id ?? '');
  const epoch = requestEpoch(id);
  return call('thumbs.posterFrameWide', () =>
    mpv.posterFrameWide(String(arg.path ?? ''), Number(arg.pos) || 0, devicePixels(arg.width), id, epoch).then(arrayBuffer),
  );
}

/** The poster filed for `id`, fitted to a card `width` device pixels wide (0: as filed). */
export function posterSaved(arg: { id: string; width?: number }): Promise<ArrayBuffer> {
  return call('thumbs.posterSaved', () => mpv.posterSaved(String(arg.id ?? ''), devicePixels(arg.width)).then(arrayBuffer));
}

function devicePixels(width: number | undefined): number {
  const w = Math.round(Number(width) || 0);
  return w > 0 ? w : 0;
}

/** Where mpv is to write the frame a poster is made from (frame-poster.ts); emptied first. */
export function posterFramePath(): Promise<string> {
  return call('thumbs.posterFramePath', () => mpv.posterFramePath());
}

/** Waits for the frame mpv is writing, scales it and files it under `id`; false for a degenerate one. */
export function posterFromFrame(arg: { id: string; source: string }): Promise<boolean> {
  return call('thumbs.posterFromFrame', () => mpv.posterFromFrame(String(arg.id ?? ''), String(arg.source ?? '')));
}

/** Whether mpv has finished writing the frame (waits up to 5 s). */
export function posterFrameReady(): Promise<boolean> {
  return call('thumbs.posterFrameReady', () => mpv.posterFrameReady());
}

/** Frames of captures that filed nothing, and of a run that ended mid-way. */
export function sweepPosterFrames(): Promise<void> {
  return call('thumbs.sweepPosterFrames', () => mpv.sweepPosterFrames());
}

/** The frame mpv wrote for nothing: the file changed, or the switch went off. */
export function discardPosterFrame(): Promise<void> {
  return call('thumbs.discardPosterFrame', () => mpv.discardPosterFrame());
}

export function forgetPoster(arg: { id: string }): Promise<void> {
  return call('thumbs.forgetPoster', () => mpv.forgetPoster(String(arg.id ?? '')));
}

/** Every saved poster taken from a link's picture; how many went. */
export function purgeLinkPosters(): Promise<number> {
  return call('thumbs.purgeLinkPosters', () => mpv.purgeLinkPosters());
}

/** Every saved poster whose id is not in `keep`; how many went. */
export function prunePosters(arg: { keep: string[] }): Promise<number> {
  return call('thumbs.prunePosters', () => mpv.prunePosters(arg.keep ?? []));
}

/** The picture inside its black bars, measured at these positions (the host's own when `null`). */
export function cropDetect(arg: { path: string; positions: number[] | null }): Promise<PictureRect | null> {
  return call('thumbs.cropDetect', () => mpv.cropDetect(String(arg.path ?? ''), arg.positions ?? null));
}

/**
 * A series' opening in `path`, found by the sound it shares with `neighbour` — another episode of
 * the same season — in seconds of `path`; `null` when nothing long enough is shared. Both must be
 * whole files on disk: a torrent's file still downloading reads zeros where it has holes.
 */
export function introFind(arg: { path: string; neighbour: string }): Promise<{ start: number; end: number } | null> {
  return call('thumbs.introFind', () => mpv.introFind(String(arg.path ?? ''), String(arg.neighbour ?? '')));
}

/**
 * An episode's closing credits in `path`: their song, found by the sound it shares with one of
 * `neighbours` (other episodes of the season, tried in order), and the last long run of black
 * frames, moved past the last line of dialogue in its subtitles (the embedded ones, and the external
 * files in `subtitles`). They end where the file does, or earlier when a scene follows the song;
 * `null` when none was found. Whole files on disk only.
 */
export function creditsFind(arg: {
  path: string;
  subtitles: string[];
  neighbours: string[];
}): Promise<{ start: number; end: number } | null> {
  return call('thumbs.creditsFind', () =>
    mpv.creditsFind(String(arg.path ?? ''), (arg.subtitles ?? []).map(String), (arg.neighbours ?? []).map(String)),
  );
}
