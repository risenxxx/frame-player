// kdrag:<a>:<b>:<ms>[:<hz>[:<lift>]] of FPUI_GLASS_SEQ: the seekbar dragged by the host's pointer (FPUI_PTR_TEST=1),
// pressed at fraction a, moved to b in <ms> with a move every 1000/<hz> ms whose place is read off the clock (as a
// mouse's coalesced moves are), <lift> px above the bar's middle from the first move on, and
// released there as AppKit releases after a drag (`dragup`). Measured while it runs: every painted frame (its
// interval, the knob's place, `seek.value`), how long the page's own handlers took for each move, how long
// `mpv.command` held the page's thread (`callTime`), how many seeks were sent and mpv's `seek` and
// `playback-restart` events. One `[glass] kdrag` summary line at the end, and with `FPUI_GLASS_KDRAG_FRAMES=1` a line a frame.
// Since V2-15 a lift is a precise drag only where precise seeking is on: the window's switch is off by default (its
// data directory needs `frameplayer.preciseSeek.window = '1'`), and then the precise part begins past the threshold,
// counted from the top of `.seekwrap`, not the bar's middle. kdrag numbers with a lift from before V2-15 do not compare.
import { callTime, calls } from '$host/calls';
import { mpv } from '$host/native';
import { listenEvents } from '$host/mpv';

const KINDS = ['move', 'down', 'up', 'drag', 'exit', 'read', 'dragup'];

function stats(xs: number[]): string {
  if (!xs.length) return 'n 0';
  const s = [...xs].sort((p, q) => p - q);
  const at = (k: number) => s[Math.min(s.length - 1, Math.floor(k * s.length))];
  return `n ${s.length} med ${at(0.5).toFixed(1)} p95 ${at(0.95).toFixed(1)} max ${s[s.length - 1].toFixed(1)}`;
}

export function kdrag(spec: string): void {
  const [a, b, ms, hz = 120, lift = 0] = spec.split(':').map(Number);
  const feed = (mpv as unknown as { testPointer?: (k: number, x: number, y: number, tag: string) => void }).testPointer;
  const wrap = document.querySelector('.seekwrap');
  if (!feed || !wrap) return console.log('[glass] kdrag none');
  void import('$lib/seek.svelte').then(({ seek }) => {
    const r = wrap.getBoundingClientRect();
    const point = (f: number, dy: number): [number, number] => [r.left + r.width * f, r.top + r.height / 2 - dy];
    const send = (kind: string, f: number, dy: number) => {
      const [x, y] = point(f, dy);
      feed(KINDS.indexOf(kind), x, y, `kdrag ${kind}`);
    };
    const frames: [number, number, number][] = [];
    const handler: number[] = [];
    const events: [string, number][] = [];
    let moveAt = 0;
    const pre = (e: Event) => {
      if (e.type === 'pointermove') moveAt = performance.now();
    };
    const post = (e: Event) => {
      if (e.type === 'pointermove' && moveAt) handler.push(performance.now() - moveAt);
    };
    window.addEventListener('pointermove', pre, true);
    window.addEventListener('pointermove', post, false);
    const off = listenEvents((e) => {
      if (e.event === 'seek' || e.event === 'playback-restart') events.push([e.event, performance.now()]);
    });
    const knob = document.querySelector('.seekknob') as HTMLElement | null;
    let live = true;
    const frame = (t: number) => {
      frames.push([t, parseFloat(knob?.style.left ?? '0'), seek.value]);
      if (live) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const before = { ...(callTime['mpv.command'] ?? { n: 0, total: 0, max: 0 }) };
    const sentBefore = calls['mpv.command'] ?? 0;
    send('move', a, 0);
    setTimeout(() => {
      send('down', a, 0);
      const t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / ms);
        send('drag', a + (b - a) * k, lift);
        if (k < 1) setTimeout(step, 1000 / hz);
        else
          setTimeout(() => {
            const dragEnd = performance.now();
            send('dragup', b, lift);
            setTimeout(() => {
              live = false;
              off();
              window.removeEventListener('pointermove', pre, true);
              window.removeEventListener('pointermove', post, false);
              const during = frames.filter(([t]) => t >= t0 && t <= dragEnd);
              const gaps = during.slice(1).map(([t], i) => t - during[i][0]);
              const steps = during.slice(1).map(([, k], i) => Math.abs(k - during[i][1]));
              const still = steps.filter((d) => d === 0).length;
              const after = callTime['mpv.command'] ?? before;
              const seeks = events.filter(([n]) => n === 'seek' && true);
              const restarts = events.filter(([n]) => n === 'playback-restart').map(([, t]) => t);
              const restartGaps = restarts.slice(1).map((t, i) => t - restarts[i]);
              if (mpv.glassEnv('FPUI_GLASS_KDRAG_FRAMES') === '1')
                for (const [t, k, v] of frames) console.log(`[glass] kdrag frame t=${(t - t0).toFixed(1)} knob ${k.toFixed(3)} value ${v.toFixed(2)}`);
              console.log(
                `[glass] kdrag ${spec} frames ${stats(gaps)} | knob steps (%) ${stats(steps)} still ${still} | handler ${stats(handler)} | ` +
                  `command sent ${(calls['mpv.command'] ?? 0) - sentBefore} held total ${(after.total - before.total).toFixed(1)} max ${after.max.toFixed(1)} | ` +
                  `mpv seek ${seeks.length} restart ${restarts.length} restart gaps ${stats(restartGaps)} | final value ${seek.value.toFixed(2)}`,
              );
            }, 900);
          }, 1000 / hz);
      };
      setTimeout(step, 1000 / hz);
    }, 150);
  });
}
