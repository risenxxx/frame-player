// Feature `frameStep`: the FFmpeg sidecar that decodes around the playhead for stepping backwards,
// and the probe that says how far apart a file's keyframes are. The probe is ported (`frame_step.rs`):
// the stepper reads it before it lets mpv decode backward. The sidecar is not, and will not be:
// stepping uses mpv's own, and version 1 no longer starts it either.
import { call } from './calls';
import { mpv } from './native';
import { notYet } from './unavailable';

/** The keyframe groups around a position, and how much memory this machine has. */
export interface GopProbe {
  /** The keyframe at or before the position, in seconds of the file. */
  start: number;
  /** The keyframe after it, if the file has one. */
  next: number | null;
  /** The keyframe before `start`. */
  prev: number | null;
  /** The longest of the groups measured, in seconds. */
  longest: number;
  /** Physical memory, in bytes; 0 when the system would not say. */
  ram: number;
}

export function stepPrewarm<R = void>(_arg: { path: string | null; pos: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.prewarm');
}
export function stepEnter<R>(_arg: { path: string | null; pos: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.enter');
}
export function stepMove<R>(_arg: { delta: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.move');
}
export function stepExit<R = void>(): Promise<R> {
  return notYet('frameStep', 'stepEngine.exit');
}
/**
 * Reads packets only (the index and the key flags), never a frame: milliseconds on a local file.
 * `within` is the stretch, in seconds, that has arrived on disk (a torrent still downloading):
 * nothing outside it is read, and a group that runs past it is an error, not a short answer.
 */
export function frameStepProbe(arg: { path: string; pos: number; within: [number, number] | null }): Promise<GopProbe> {
  const [from, to] = arg.within ?? [null, null];
  return call('stepEngine.probe', () => mpv.frameStepProbe(String(arg.path ?? ''), Number(arg.pos) || 0, from, to));
}
