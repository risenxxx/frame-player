// What the page cannot learn about the pointer from its own events.
import { call } from './calls';
import { mpv } from './native';

/** Whether the primary button is down right now, wherever the pointer is. */
export function primaryButtonDown(): Promise<boolean> {
  return call('input.primaryButtonDown', () => mpv.primaryButtonDown());
}

/** The system's double-click interval, ms. */
export function doubleClickTime(): Promise<number> {
  return call('input.doubleClickTime', () => mpv.doubleClickTime());
}
