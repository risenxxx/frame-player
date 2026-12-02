// glass-proto (Windows measurements): a developer driver beside those `shell/start.ts` runs.
// `FPUI_GLASS_BAR` pins the bar: `shown` (as if the pointer rested on it), `hidden` (as a picture slider in
// use hides it), `cycle:<ms>` (in and out every <ms>), unset: the player's own rules.
import { mpv as nativeMpv } from '$host/native';
import { chrome } from '$lib/chrome.svelte';

export function installBarPin() {
  const mpv = nativeMpv as unknown as { glassEnv?: (name: string) => string };
  if (typeof mpv.glassEnv !== 'function') return;
  const env = mpv.glassEnv;
  const bar = env('FPUI_GLASS_BAR');
  const pin = (shown: boolean) => {
    chrome.oscHover = shown;
    chrome.tuning = !shown;
  };
  if (bar === 'shown') setInterval(() => pin(true), 250);
  else if (bar === 'hidden') setInterval(() => pin(false), 250);
  else if (bar.startsWith('cycle:')) {
    const ms = Math.max(200, Number(bar.slice(6)) || 2000);
    let shown = true;
    setInterval(() => {
      shown = !shown;
      pin(shown);
    }, ms);
  }
}
