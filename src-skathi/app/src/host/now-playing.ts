// The system's Now Playing: what is on, and the commands that come back from it (media keys,
// Control Center, headphones).
import { call } from './calls';
import { signal } from './events';
import { mpv } from './native';

export interface RemoteCommand {
  command: 'pause' | 'play' | 'toggle' | 'next' | 'previous' | 'seek';
  position?: number;
}

/** The host feeds it (`connectHostEvents`). */
export const remoteCommands = signal<RemoteCommand>();

/** The handlers, once; commands then arrive through `onRemoteCommand`. */
export function nowPlayingStart(): Promise<void> {
  return call('nowPlaying.start', () => mpv.nowPlayingStart());
}

/** The listing; its shape is the page's (now-playing.svelte.ts), read by the host field by field. */
export function nowPlayingSet(arg: { info: unknown }): Promise<void> {
  return call('nowPlaying.set', () => mpv.nowPlayingSet(arg.info));
}

export function onRemoteCommand(handler: (command: RemoteCommand) => void): () => void {
  return remoteCommands.on(handler);
}
