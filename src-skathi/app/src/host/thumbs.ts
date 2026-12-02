// Frames decoded outside playback (the host's FFmpeg service): the seekbar's previews, posters,
// the black bars of a picture.
import { call } from './calls';
import { mpv } from './native';

/** The bytes of a `Uint8Array` as an `ArrayBuffer` of their own, which is what the page decodes. */
function arrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

/** A rectangle of the picture, in its own pixels. */
export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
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

export function clearThumbCache(): Promise<void> {
  return call('thumbs.clearCache', () => mpv.clearThumbCache());
}

export function posterFrame(arg: { path: string; pos: number }): Promise<ArrayBuffer> {
  return call('thumbs.posterFrame', () => mpv.posterFrame(String(arg.path ?? ''), Number(arg.pos) || 0).then(arrayBuffer));
}

/** The same for the home screen's large cards: a wider frame, decoded and not kept. */
export function posterFrameWide(arg: { path: string; pos: number }): Promise<ArrayBuffer> {
  return call('thumbs.posterFrameWide', () => mpv.posterFrameWide(String(arg.path ?? ''), Number(arg.pos) || 0).then(arrayBuffer));
}

export function posterSaved(arg: { id: string }): Promise<ArrayBuffer> {
  return call('thumbs.posterSaved', () => arrayBuffer(mpv.posterSaved(String(arg.id ?? ''))));
}

export function posterCapture(arg: { id: string; path: string; positions: number[] }): Promise<boolean> {
  return call('thumbs.posterCapture', () => mpv.posterCapture(String(arg.id ?? ''), String(arg.path ?? ''), arg.positions ?? []));
}

/** The picture inside its black bars, measured at these positions (the host's own when `null`). */
export function cropDetect(arg: { path: string; positions: number[] | null }): Promise<PictureRect | null> {
  return call('thumbs.cropDetect', () => mpv.cropDetect(String(arg.path ?? ''), arg.positions ?? null));
}
