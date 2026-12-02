// Feature `frameStep`: the FFmpeg sidecar that decodes around the playhead for stepping backwards,
// and the probe that says how far apart a file's keyframes are. Not ported: stepping uses mpv's own.
import { notYet } from './unavailable';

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
export function frameStepProbe<R>(_arg: { path: string; pos: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.probe');
}
