// vdrag:<where>:<s>:<min>:<max>:<sweep>[:<leave|->[:<burst>]] of FPUI_GLASS_SEQ: the volume slider dragged by the
// host's pointer (FPUI_PTR_TEST=2: in order, no cursor read-back) back and forth for <s> seconds, a tick every <min>..<max> ms (drawn at random, as
// a hand's are uneven) with <burst> moves in it (default 1), from one end of the slider to the other and back in
// <sweep> ms each way. <where> is `bar` (the row's range input) or `pop` (the popup's slider of a narrow row). With
// `leave` the pointer goes off the slider, 60 px past its long side, after the first third of the drag, and is
// released there: the tooltip's case. With `bounce` it goes off for 150 ms at the first third and comes back, as a
// hand drifting off a thin band does.
//
// Logged while it runs, against the page's clock: every move sent (the pointer's place), every `input` the slider
// dispatched (its value is the engine's own reading of the pointer), every `volume` event from mpv, every write
// of the volume mirror, and on every painted frame what the slider shows (the range's own value, the mirror its
// fill, readout and tooltip read) and the tooltip's text. One `[glass] vdrag` summary line at the end and, with
// `FPUI_GLASS_VDRAG_RAW=1`, the records in `[glass] vdrag rec` lines for the analysis script.
import { callTime } from '$host/calls';
import { mpv } from '$host/native';
import { listenEvents } from '$host/mpv';

const KINDS = ['move', 'down', 'up', 'drag', 'exit', 'read', 'dragup'];

export function vdrag(spec: string): void {
  const [where, s, lo, hi, sweep, mode, bursts] = spec.split(':');
  const burst = Math.max(1, Number(bursts ?? 1) || 1);
  const seconds = Number(s);
  const [minMs, maxMs, sweepMs] = [Number(lo), Number(hi), Number(sweep)];
  const leave = mode === 'leave';
  const feed = (mpv as unknown as { testPointer?: (k: number, x: number, y: number, tag: string) => void }).testPointer;
  const pop = where === 'pop';
  if (pop) {
    // The popup is up while the pointer is on the button: one move there first.
    const b = document.querySelector('.controls .vol')?.getBoundingClientRect();
    if (feed && b) feed(KINDS.indexOf('move'), b.left + b.width / 2, b.top + b.height / 2, 'vdrag button');
  }
  setTimeout(() => void run(), pop ? 700 : 50);

  async function run() {
    const el = document.querySelector(pop ? '.controls .volslider' : '.controls .volumebar') as HTMLElement | null;
    const track = pop ? (document.querySelector('.controls .voltrack') as HTMLElement | null) : el;
    if (!feed || !el || !track) return console.log(`[glass] vdrag none ${where}`);
    const [{ player }, { tips }] = await Promise.all([import('$lib/player.svelte'), import('$lib/tooltip.svelte')]);
    const r = track.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    // The pointer at a share of the slider along its axis (0 = silence), on its middle or `off` px past its side.
    const point = (f: number, off: number): [number, number] =>
      pop
        ? [box.left + box.width / 2 + off, r.bottom - r.height * f]
        : [r.left + r.width * f, box.top + box.height / 2 - off];
    const t0 = performance.now();
    const at = () => +(performance.now() - t0).toFixed(1);
    const moves: [number, number, number][] = []; // t, share, off
    const inputs: [number, number][] = [];
    const events: [number, number][] = [];
    const writes: [number, number][] = [];
    const frames: [number, number, number, number, string][] = []; // t, thumb, mirror, muted, tip
    const onInput = (e: Event) => {
      if (e.target === el) inputs.push([at(), Number((e.target as HTMLInputElement).value)]);
    };
    window.addEventListener('input', onInput, true);
    const off = listenEvents((e) => {
      const p = e as unknown as { event: string; name?: string; data?: unknown };
      if (p.event === 'property-change' && p.name === 'volume') events.push([at(), Number(p.data)]);
    });
    let lastMirror = player.volume;
    let live = true;
    const frame = () => {
      const thumb = pop ? Number(el.getAttribute('aria-valuenow')) : Number((el as HTMLInputElement).value);
      if (player.volume !== lastMirror) {
        lastMirror = player.volume;
        writes.push([at(), lastMirror]);
      }
      frames.push([at(), thumb, player.volume, player.muted ? 1 : 0, tips.tooltip?.text ?? '-']);
      if (live) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const before = { ...(callTime['mpv.setProperty'] ?? { n: 0, total: 0, max: 0 }) };
    const send = (kind: string, f: number, dy: number) => {
      const [x, y] = point(f, dy);
      moves.push([at(), +f.toFixed(4), dy]);
      feed!(KINDS.indexOf(kind), x, y, `vdrag ${kind}`);
    };
    // A triangle wave between 3 % and 97 %, so both ends are reached without resting on a clamp.
    const share = (t: number) => {
      const ph = (t / sweepMs) % 2;
      return 0.03 + 0.94 * (ph < 1 ? ph : 2 - ph);
    };
    const ms = seconds * 1000;
    const offAt = (t: number) => ((leave && t > ms / 3) || (mode === 'bounce' && t > ms / 3 && t < ms / 3 + 150) ? 60 : 0);
    send('move', share(0), 0);
    setTimeout(() => {
      send('down', share(0), 0);
      const start = performance.now();
      let prevT = 0;
      const step = () => {
        const t = performance.now() - start;
        if (t < ms) {
          // A burst: the moves a fast mouse makes between two of the page's timer ticks, spread over the time since
          // the last tick (a page timer is no finer than a few ms; a mouse reports every 1 to 8).
          for (let k = 1; k < burst; k++) {
            const tk = prevT + ((t - prevT) * k) / burst;
            send('drag', share(tk), offAt(tk));
          }
          prevT = t;
          send('drag', share(t), offAt(t));
          setTimeout(step, minMs + Math.random() * (maxMs - minMs));
          return;
        }
        const end = share(t);
        send('dragup', end, offAt(t));
        const upAt = at();
        // After the release: the tooltip's fate, and the late events.
        setTimeout(() => {
          live = false;
          off();
          window.removeEventListener('input', onInput, true);
          const after = callTime['mpv.setProperty'] ?? before;
          const tipDuring = frames.filter(([ft]) => ft > 500 && ft < upAt);
          const tipGone = tipDuring.filter(([, , , , tip]) => tip === '-').length;
          const tipAfter = frames.filter(([ft]) => ft > upAt + 300).map(([, , , , tip]) => tip);
          console.log(
            `[glass] vdrag ${spec} moves ${moves.length} inputs ${inputs.length} events ${events.length} writes ${writes.length} frames ${frames.length} | ` +
              `setProperty n ${after.n - before.n} held ${(after.total - before.total).toFixed(1)} max ${after.max.toFixed(1)} | ` +
              `tip off in ${tipGone}/${tipDuring.length} drag frames, after release ${tipAfter.at(-1) ?? '?'} | up at ${upAt} final thumb ${frames.at(-1)?.[1]} mirror ${player.volume} muted ${player.muted}`,
          );
          if (mpv.glassEnv('FPUI_GLASS_VDRAG_RAW') === '1') {
            const dump = (kind: string, rows: unknown[][]) => {
              for (let i = 0; i < rows.length; i += 150)
                console.log(`[glass] vdrag rec ${kind} ${JSON.stringify(rows.slice(i, i + 150))}`);
            };
            console.log(`[glass] vdrag rec geo ${JSON.stringify({ where, track: [r.left, r.top, r.width, r.height], box: [box.left, box.top, box.width, box.height], upAt })}`);
            dump('m', moves);
            dump('i', inputs);
            dump('e', events);
            dump('w', writes);
            dump('f', frames);
          }
        }, 1500);
      };
      setTimeout(step, minMs);
    }, 150);
  }
}

// hdrag:<s>:<sweep>:<every_us> of FPUI_GLASS_SEQ: the row's volume slider pressed and swept back and forth by the
// HOST's pointer (kind 7 of `testPointer`, rz.rs `sweep`): a move every <every_us> on a thread of its own, from 3 %
// to 97 % of the slider and back in <sweep> ms a way, for <s> seconds, then released. Logged against Skathi's clock
// (the host's `[ptr] sweep start` line has the pointer's start): every painted frame (the range's value, the mirror,
// mpv.getProperty's count and time so far — the 1 s resync is 30-odd reads), every `input` and every `volume`
// report of mpv's. Records as `[glass] hdrag rec` lines; `scripts/hana.mjs` of the run folder reads them.
export function hdrag(spec: string): void {
  const [s, sweep, every] = spec.split(':').map(Number);
  const feed = (mpv as unknown as { testPointer?: (k: number, x: number, y: number, tag: string) => void }).testPointer;
  const el = document.querySelector('.controls .volumebar') as HTMLInputElement | null;
  if (!feed || !el) return console.log('[glass] hdrag none');
  void import('$lib/player.svelte').then(({ player }) => {
    const r = el.getBoundingClientRect();
    const [x0, x1, y] = [r.left + r.width * 0.03, r.left + r.width * 0.97, r.top + r.height / 2];
    const now = () => +mpv.glassMs().toFixed(2);
    const inputs: number[][] = [];
    const events: [number, number][] = [];
    const frames: number[][] = [];
    const onInput = (e: Event) => {
      if (e.target === el) inputs.push([now(), Number(el.value), -performance.now()]);
    };
    // How long the page took for the input (its own handler and anything it ran), as the third column.
    const afterInput = (e: Event) => {
      const last = inputs.at(-1);
      if (e.target === el && last && last[2] < 0) last[2] = +(performance.now() + last[2]).toFixed(3);
    };
    window.addEventListener('input', onInput, true);
    window.addEventListener('input', afterInput, false);
    const off = listenEvents((e) => {
      const p = e as unknown as { event: string; name?: string; data?: unknown };
      if (p.event === 'property-change' && p.name === 'volume') events.push([now(), Number(p.data)]);
    });
    let live = true;
    const frame = () => {
      const g = callTime['mpv.getProperty'] ?? { n: 0, total: 0 };
      const w = callTime['mpv.setProperty'] ?? { n: 0, total: 0 };
      frames.push([now(), Number(el.value), player.muted ? -1 : player.volume, g.n, +g.total.toFixed(2), w.n, +w.total.toFixed(2)]);
      if (live) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    feed(0, x0, y, 'hdrag move');
    setTimeout(() => {
      feed(1, x0, y, 'hdrag down');
      setTimeout(() => feed(7, x0, y, `${x0.toFixed(2)}:${x1.toFixed(2)}:${y.toFixed(2)}:${sweep}:${s * 1000}:${every}`), 40);
      setTimeout(() => {
        live = false;
        off();
        window.removeEventListener('input', onInput, true);
        window.removeEventListener('input', afterInput, false);
        console.log(`[glass] hdrag ${spec} inputs ${inputs.length} events ${events.length} frames ${frames.length} final ${el.value} mirror ${player.volume}`);
        console.log(`[glass] hdrag rec geo ${JSON.stringify({ x0, x1, y, sweep, left: r.left, width: r.width })}`);
        const dump = (kind: string, rows: unknown[][]) => {
          for (let i = 0; i < rows.length; i += 150) console.log(`[glass] hdrag rec ${kind} ${JSON.stringify(rows.slice(i, i + 150))}`);
        };
        dump('i', inputs);
        dump('e', events);
        dump('f', frames);
      }, s * 1000 + 2000);
    }, 150);
  });
}
