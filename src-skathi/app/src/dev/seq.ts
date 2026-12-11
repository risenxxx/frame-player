// The test sequence: steps of the page's own actions at given times, in process, each logged with
// the host's clock. The measurement scripts are written against these steps and the lines they print.
import { callWindow, calls } from '$host/calls';
import { IS_WINDOWS, appWindow, mpv } from '$host/native';

export function installSeq(): void {
  // FPUI_GLASS_SEQ=act@ms,... (glass10): in process, at those times after start: in / out
  // (fullscreen), show (the bar as a pointer move shows it), hold (shown until hide), hide (held hidden), size:WxH (the
  // window), pause; each logged with the native clock. For the seekbar's captures: seek:<s> (paused on
  // that frame), hover:<0..1> (the pointer at that fraction of the seekbar, the knob at its hover size),
  // unhover, sweep / jump (below), exact (the exact frame when the pointer rests, on), place:<above|near|overlap> (the preview's place), ab:<a>:<b> (the A-B loop's marks), buffered:<0..1>:<0..1> (a torrent's band on disk), load:<file in FPUI_GLASS_SEQ_DIR>, mini, geo (the boxes of the bar, the seekbar's parts and
  // the preview's lines, CSS px).
  const seq = mpv.glassEnv('FPUI_GLASS_SEQ');
  // `el=<selector>~<fx>:<fy>` in a `ptr:` or `hptr:` step: that point of the element's box, as
  // fractions of it (a slider's track at a level, a point outside it with a fraction past 0..1).
  const elAt = (spec: string): [number, number] | null => {
    const k = spec.lastIndexOf('~');
    if (k < 0) return null;
    const r = document.querySelector(spec.slice(0, k))?.getBoundingClientRect();
    const [fx, fy] = spec.slice(k + 1).split(':').map(Number);
    return r ? [r.left + r.width * fx, r.top + r.height * fy] : null;
  };
  if (seq) {
    /// `upscale:` steps: the render-busy lines are subscribed to once.
    let upscaleLogged = false;
    void import('$lib/chrome.svelte').then((c) => {
      for (const item of seq.split(',')) {
        const [act, at] = item.split('@');
        setTimeout(() => {
          if (act === 'in' || act === 'out') {
            void c.toggleFullscreen();
            if (mpv.glassEnv('FPUI_GLASS_WINLOG') === '2') {
              const t0 = performance.now();
              let last = '';
              const iv = setInterval(() => {
                const b = appWindow.getBounds();
                const now = `inner ${window.innerWidth}x${window.innerHeight} bounds ${b.width}x${b.height} avail ${screen.availWidth}x${screen.availHeight}`;
                if (now !== last) console.log(`[win] sample +${(performance.now() - t0).toFixed(0)} ${now}`);
                last = now;
                if (performance.now() - t0 > 900) clearInterval(iv);
              }, 2);
            }
          }
          else if (act === 'show') { c.chrome.tuning = false; c.pokeUi(); }
          // focus: the window's `focus` event, as the system sends it when the window becomes key (a launch from
          // the system), for a run whose window never takes the focus (SK_WINDOW_FOCUS=never).
          else if (act === 'focus') window.dispatchEvent(new Event('focus'));
          else if (act === 'hold') { c.chrome.tuning = false; document.documentElement.setAttribute('data-glass-shown', ''); c.pokeUi(); }
          else if (act === 'hide') { document.documentElement.removeAttribute('data-glass-shown'); c.chrome.tuning = true; }
          else if (act === 'pause') void import('$host/mpv').then((p) => p.command('set', ['pause', 'yes']));
          else if (act === 'play') void import('$host/mpv').then((p) => p.command('set', ['pause', 'no']));
          else if (act.startsWith('size:')) {
            const [w, h] = act.slice(5).split('x').map(Number);
            appWindow.setBounds({ ...appWindow.getBounds(), width: w, height: h });
          }
          // zoom / unzoom: the window maximized (zoomed on a Mac) and back, as the title bar's double-click does.
          else if (act === 'zoom') appWindow.maximize();
          else if (act === 'unzoom') appWindow.unmaximize();
          // at:<x>,<y>: the window's top-left corner there (CSS px of the screen); room: the window against what
          // onboarding's panel needs (its scrolling part's content against its box) and against the screen, and each step's height (the one shown starred).
          else if (act.startsWith('at:')) {
            const [x, y] = act.slice(3).split(',').map(Number);
            appWindow.setBounds({ ...appWindow.getBounds(), x, y });
          }
          else if (act === 'room') {
            const b = appWindow.getBounds(), body = document.querySelector('.onb-body'), panel = document.querySelector('.onb-panel')?.getBoundingClientRect();
            const sc = window.screen as Screen & { availLeft?: number; availTop?: number };
            console.log(`[glass] room t=${Math.round(Number(at))} window ${b.x},${b.y} ${b.width}x${b.height} inner ${window.innerWidth}x${window.innerHeight} avail ${sc.availLeft ?? '?'},${sc.availTop ?? '?'} ${sc.availWidth}x${sc.availHeight} body ${body ? `${body.clientHeight}/${body.scrollHeight}` : '-'} panel ${panel ? `${Math.round(panel.top)}..${Math.round(panel.bottom)}` : '-'} osc-top ${Math.round(document.querySelector('.osc')?.getBoundingClientRect().top ?? -1)} fs ${appWindow.isFullscreen()} lang ${document.documentElement.lang} steps ${[...document.querySelectorAll('.onb-step, .onb-ghost')].map((el) => `${el.classList.contains('onb-step') ? '*' : ''}${(el as HTMLElement).getBoundingClientRect().height.toFixed(1)}`).join('/')}`);
          }
          // picture:<property>:<value>: one of playback's picture properties, as the page sets them
          // (`picture:video-crop:1920x800+0+140`, `picture:video-rotate:90`).
          else if (act.startsWith('picture:')) void import('$host/mpv').then((p) => {
            const [prop, ...rest] = act.slice(8).split(':');
            return p.command('set', [prop, rest.join(':')]);
          });
          else if (act.startsWith('seek:')) void import('$host/mpv').then(async (p) => {
            await p.command('set', ['pause', 'yes']);
            await p.command('seek', [act.slice(5), 'absolute+exact']);
          });
          else if (act.startsWith('hover:')) {
            const w = document.querySelector('.seekwrap') as HTMLElement | null;
            if (w) {
              const r = w.getBoundingClientRect();
              const at = { clientX: r.left + r.width * Number(act.slice(6)), clientY: r.top + r.height / 2, bubbles: true, pointerType: 'mouse' };
              // `:hover` is the engine's own state, so the knob's hover size is asked for by name.
              document.documentElement.setAttribute('data-seek-hover', '');
              w.dispatchEvent(new PointerEvent('pointermove', at));
            }
          }
          else if (act.startsWith('sweep:') || act.startsWith('jump:')) {
            // sweep:<a>:<b>:<ms>: the pointer from fraction a to b of the seekbar in <ms>, a move per
            // painted frame. jump:<a>:<b>:<every ms>:<count>: to pseudo-random spots between them.
            const [kind, ...n] = act.split(':');
            const [a, b, ms, count] = n.map(Number);
            const move = (f: number) => {
              const w = document.querySelector('.seekwrap') as HTMLElement | null;
              if (!w) return;
              const r = w.getBoundingClientRect();
              w.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width * f, clientY: r.top + r.height / 2, bubbles: true, pointerType: 'mouse' }));
            };
            if (kind === 'sweep') {
              const t0 = performance.now();
              const step = () => {
                const k = Math.min(1, (performance.now() - t0) / ms);
                move(a + (b - a) * k);
                if (k < 1) requestAnimationFrame(step);
              };
              step();
            } else {
              let k = 0;
              const id = setInterval(() => {
                k++;
                move(a + (b - a) * (((k * 37) % 100) / 100));
                if (k >= count) clearInterval(id);
              }, ms);
            }
          }
          else if (act.startsWith('place:')) void import('$lib/seekbar.svelte').then((m) => m.setPreviewPlace(act.slice(6) as never));
          // ptext:<stacked|row>: the preview's time and chapter one over the other or side by side.
          else if (act.startsWith('ptext:')) void import('$lib/seekbar.svelte').then((m) => m.setPreviewText(act.slice(6) as never));
          // dragprev:<on|off>: the preview while the seekbar is held (Settings → Appearance).
          else if (act.startsWith('dragprev:')) void import('$lib/seekbar.svelte').then((m) => m.setDragPreview(act.slice(9) === 'on'));
          // onb:<start|finish|next|prev|preview, or a step's name>: onboarding as the settings' action, its buttons and a touch
          // of the preview's choice drive it; settings:<tab> opens the settings sheet on that tab
          // (no tab closes it); state: what is stored and shown, for checking that a demo left nothing.
          else if (act.startsWith('onb:')) void import('$lib/onboarding.svelte').then((m) => {
            const what = act.slice(4);
            if (what === 'start') void m.startOnboarding();
            else if (what === 'finish') void m.finishOnboarding();
            else if (what === 'next') m.nextStep();
            else if (what === 'prev') m.prevStep();
            else if (m.onboarding.steps.includes(what as never)) m.onboarding.index = m.onboarding.steps.indexOf(what as never);
            else if (what === 'preview') m.holdPreview(true);
            else if (what === 'unpreview') m.holdPreview(false);
            // away / back: the window lost or regained its viewer, as a blur or a focus reports it.
            else if (what === 'away') m.presence(false);
            else if (what === 'back') m.presence(true);
          });
          // win:<minimize|restore>: the window minimised or brought back, as its own button would.
          else if (act === 'win:minimize') appWindow.minimize();
          else if (act === 'win:restore') appWindow.restore();
          // win:top, win:untop: over the other apps' windows without being made active, so a run in which the
          // window must be seen (what it does when it is covered and uncovered) takes nobody's keyboard.
          else if (act === 'win:top' || act === 'win:untop') appWindow.alwaysOnTop = act === 'win:top';
          // rlog:<ms>[:<selector>]: the first rail's (or that box's) scrollLeft at every frame for so long, one line.
          else if (act.startsWith('rlog:')) {
            const [, ms, sel] = act.split(':');
            const el = document.querySelector(sel || '.rail-view') as HTMLElement | null;
            const xs: number[] = [];
            const t0 = performance.now();
            const tick = () => {
              xs.push(Math.round(el?.scrollLeft ?? -1));
              if (performance.now() - t0 < Number(ms)) requestAnimationFrame(tick);
              else {
                // Repeats folded: `473x150` is 150 frames at 473.
                const runs: string[] = [];
                for (let i = 0; i < xs.length; ) {
                  let j = i;
                  while (j < xs.length && xs[j] === xs[i]) j++;
                  runs.push(j - i > 1 ? `${xs[i]}x${j - i}` : `${xs[i]}`);
                  i = j;
                }
                console.log(`[glass] rlog t=${Math.round(Number(at))} ${xs.length} frames: ${runs.join(' ')}`);
              }
            };
            requestAnimationFrame(tick);
          }
          // ylog:<ms>:<selector>[;<selector>…]: each box's scrollTop at every frame for so long, and the frames'
          // intervals (p50, p95, max, how many over 25 ms), one line: a wheel latched to the wrong box shows
          // as one box standing still while the other moves; a slow scroll as long intervals.
          else if (act.startsWith('ylog:')) {
            const [, ms, sels] = act.split(':');
            const boxes = (sels || '.settings-body').split(';').map((q) => [q, document.querySelector(q) as HTMLElement | null] as const);
            const ys: number[][] = boxes.map(() => []);
            const gaps: number[] = [];
            const t0 = performance.now();
            let prev = t0;
            const tick = () => {
              const now = performance.now();
              gaps.push(now - prev);
              prev = now;
              boxes.forEach(([, el], i) => ys[i].push(Math.round(el?.scrollTop ?? -1)));
              if (now - t0 < Number(ms)) requestAnimationFrame(tick);
              else {
                const fold = (xs: number[]) => {
                  const runs: string[] = [];
                  for (let i = 0; i < xs.length; ) {
                    let j = i;
                    while (j < xs.length && xs[j] === xs[i]) j++;
                    runs.push(j - i > 1 ? `${xs[i]}x${j - i}` : `${xs[i]}`);
                    i = j;
                  }
                  return runs.join(' ');
                };
                const g = gaps.slice(1).sort((a, b) => a - b);
                const q = (f: number) => (g.length ? g[Math.min(g.length - 1, Math.floor(f * g.length))].toFixed(1) : '-');
                console.log(`[glass] ylog t=${Math.round(Number(at))} ${gaps.length} frames, interval p50 ${q(0.5)} p95 ${q(0.95)} max ${q(1)} over25 ${g.filter((x) => x > 25).length}`);
                boxes.forEach(([sel, el], i) => console.log(`[glass] ylog ${sel}${el ? '' : ' (none)'}: ${fold(ys[i])}`));
              }
            };
            requestAnimationFrame(tick);
          }
          // wheellog:<ms>: for so long, every wheel event the window gets (its deltas, Shift, and WebKit's
          // `webkitDirectionInvertedFromDevice` as the engine handed it: true, false or absent), then one line
          // of the volume, the position and the speed before and after, for a swipe fed by `hptr:swipe…`.
          else if (act.startsWith('wheellog:')) void import('$host/mpv').then(async (p) => {
            const ms = Number(act.slice(9));
            const props = () => Promise.all(['volume', 'time-pos', 'speed'].map((k) => p.getProperty(k, 'double').then((v) => v ?? NaN, () => NaN)));
            const before = await props();
            const seen: string[] = [];
            const on = (e: WheelEvent) => {
              const flag = (e as WheelEvent & { webkitDirectionInvertedFromDevice?: unknown }).webkitDirectionInvertedFromDevice;
              seen.push(`${e.deltaX.toFixed(0)}/${e.deltaY.toFixed(0)}${e.shiftKey ? 'S' : ''}/${flag === undefined ? '-' : flag ? 'inv' : 'raw'}`);
            };
            window.addEventListener('wheel', on, { capture: true, passive: true });
            setTimeout(async () => {
              window.removeEventListener('wheel', on, { capture: true });
              const after = await props();
              const flags = [...new Set(seen.map((s) => s.split('/')[2]))].join(',');
              console.log(`[glass] wheellog t=${Math.round(Number(at))} ${seen.length} events, flag ${flags || '-'}; volume ${before[0].toFixed(1)} -> ${after[0].toFixed(1)}, pos ${before[1].toFixed(2)} -> ${after[1].toFixed(2)}, speed ${before[2].toFixed(2)} -> ${after[2].toFixed(2)}`);
              console.log(`[glass] wheelrows ${seen.join(' ')}`);
            }, ms);
          });
          // knoblog:<ms>: per page frame for so long, the frame's interval, the seekbar knob's left edge (device
          // px) and how many `time-pos` reports came since the frame before; one summary line and one line of
          // frames (`interval/knob-step/reports`), so a knob that stands still for frames and then jumps shows.
          else if (act.startsWith('knoblog:')) void import('$lib/player.svelte').then(({ player }) => {
            const ms = Number(act.slice(8));
            const dpr = window.devicePixelRatio || 1;
            const rows: [number, number, number][] = [];
            let reports = 0, lastPos = player.timePos;
            const watch = setInterval(() => { if (player.timePos !== lastPos) { reports++; lastPos = player.timePos; } }, 1);
            const knob = () => (document.querySelector('.seekknob')?.getBoundingClientRect().left ?? NaN) * dpr;
            let t = performance.now(), x = knob();
            const t0 = t;
            const tick = (now: number) => {
              const nx = knob();
              rows.push([now - t, nx - x, reports]);
              reports = 0; t = now; x = nx;
              if (now - t0 < ms) requestAnimationFrame(tick);
              else {
                clearInterval(watch);
                const iv = rows.map((r) => r[0]).sort((a, b) => a - b);
                const q = (p: number) => iv[Math.min(iv.length - 1, Math.floor(p * iv.length))].toFixed(1);
                const still = rows.filter((r) => Math.abs(r[1]) < 0.01).length;
                const steps = rows.map((r) => Math.abs(r[1])).filter((d) => d >= 0.01).sort((a, b) => a - b);
                const sq = (p: number) => (steps.length ? steps[Math.min(steps.length - 1, Math.floor(p * steps.length))].toFixed(2) : '-');
                console.log(`[glass] knoblog t=${Math.round(Number(at))} ${rows.length} frames in ${ms} ms, interval p50 ${q(0.5)} p95 ${q(0.95)} max ${q(1)}; knob still ${still}, moved ${steps.length} (step p50 ${sq(0.5)} p95 ${sq(0.95)} max ${sq(1)} dev px); reports ${rows.reduce((s, r) => s + r[2], 0)}`);
                console.log(`[glass] knobrows ${rows.map((r) => `${r[0].toFixed(1)}/${r[1].toFixed(2)}/${r[2]}`).join(' ')}`);
              }
            };
            requestAnimationFrame(tick);
          });
          // tiplog:<ms>: per frame for so long, the seek preview's text as drawn and the two time readouts, when any
          // of them changed: `ms:text-left+width@top/frame-width [text] time:<on|aside> total:<on|aside> x=<hoverX>`
          // (CSS px of the window), so a readout or a line that blinks shows as a change undone a frame later.
          else if (act.startsWith('tiplog:')) void import('$lib/seek.svelte').then(({ seek }) => {
            const rows: string[] = [];
            const t0 = performance.now();
            let last = '';
            const tick = () => {
              const tip = document.querySelector('.osc .hovertip:not(.closed)');
              const text = tip?.querySelector('.tiptext') as HTMLElement | null;
              const r = text?.getBoundingClientRect();
              const img = tip?.querySelector('.thumbwrap');
              const iw = img ? Math.round(img.getBoundingClientRect().width) : 0;
              const [time, total] = [...document.querySelectorAll('.osc .seekrow > .time')];
              const vis = (el?: Element) => (!el ? '-' : el.classList.contains('aside') ? 'aside' : 'on');
              const now = r
                ? `${r.left.toFixed(1)}+${r.width.toFixed(1)}@${r.top.toFixed(1)}/${iw} [${text?.textContent?.trim()}] time:${vis(time)} total:${vis(total)} x=${seek.hoverX.toFixed(1)}`
                : `closed time:${vis(time)} total:${vis(total)}`;
              if (now !== last) rows.push(`${(performance.now() - t0).toFixed(0)}:${now}`);
              last = now;
              if (performance.now() - t0 < Number(act.slice(7))) requestAnimationFrame(tick);
              else console.log(`[glass] tiplog t=${Math.round(Number(at))} ${rows.length} changes: ${rows.join(' | ')}`);
            };
            requestAnimationFrame(tick);
          });
          // barlog:<ms>: per frame for so long, the control bar's box as bars.svelte.ts measures it (offsetTop,
          // offsetHeight, its offset parent's height, innerHeight) and `--bar-reach`, when any of them changed.
          else if (act.startsWith('barlog:')) {
            const el = document.querySelector('.osc') as HTMLElement | null;
            const rows: string[] = [];
            const t0 = performance.now();
            let last = '';
            const tick = () => {
              const p = el?.offsetParent as HTMLElement | null;
              const cs = el ? getComputedStyle(el) : null;
              const now = `${el?.offsetTop}/${el?.offsetHeight}/${p?.clientHeight ?? document.documentElement.clientHeight}/${window.innerHeight}/${getComputedStyle(document.documentElement).getPropertyValue('--bar-reach').trim()}/b=${cs?.bottom}/l=${cs?.left}/r=${cs?.right}/w=${el?.offsetWidth}/x=${el?.offsetLeft}`;
              if (now !== last) rows.push(`${(performance.now() - t0).toFixed(0)}:${now}`);
              last = now;
              if (performance.now() - t0 < Number(act.slice(7))) requestAnimationFrame(tick);
              else console.log(`[glass] barlog t=${Math.round(Number(at))} top/height/parent-or-root/inner/reach/... ${rows.slice(0, 60).join(' ')}`);
            };
            requestAnimationFrame(tick);
          }
          // oplog:<ms>:<selector>: for so long, that element's computed opacity at every page frame where it changed,
          // with `--chrome-fade` (the fade's length as the page wrote it): a fade measured in process.
          else if (act.startsWith('oplog:')) {
            const [ms, ...sel] = act.slice(6).split(':');
            const rows: string[] = [];
            const t0 = performance.now();
            let last = '';
            const tick = () => {
              const el = document.querySelector(sel.join(':'));
              const now = el ? Number(getComputedStyle(el).opacity).toFixed(2) : '-';
              if (now !== last) rows.push(`${(performance.now() - t0).toFixed(0)}:${now}`);
              last = now;
              if (performance.now() - t0 < Number(ms)) requestAnimationFrame(tick);
              else console.log(`[glass] oplog t=${Math.round(Number(at))} ${sel.join(':')} fade=${getComputedStyle(document.documentElement).getPropertyValue('--chrome-fade').trim() || '-'} ${rows.join(' ')}`);
            };
            requestAnimationFrame(tick);
          }
          // mutlog:<ms>: for so long, every change the page makes to the document (an attribute by element and name,
          // children added or removed), counted; the 20 commonest in one line. What restyles the page, as far as
          // script does it.
          else if (act.startsWith('mutlog:')) {
            const counts = new Map<string, number>();
            const roots: string[] = [];
            const name = (n: Node) => {
              const el = n as Element;
              const cls = (el.className || '').toString().split(' ').filter((c) => c && !c.startsWith('svelte-') && !c.startsWith('s-')).slice(0, 2).join('.');
              return `${el.tagName?.toLowerCase() ?? '#text'}${cls ? '.' + cls : ''}`;
            };
            const mo = new MutationObserver((list) => {
              for (const m of list) {
                const k = m.type === 'attributes' ? `${name(m.target)}[${m.attributeName}]` : m.type === 'childList' ? `${name(m.target)}>children` : `${name(m.target.parentNode as Node)}>text`;
                counts.set(k, (counts.get(k) ?? 0) + 1);
                if (m.target === document.documentElement && m.attributeName === 'style' && roots.length < 8) roots.push(`${m.oldValue ?? ''} -> ${document.documentElement.getAttribute('style')}`.replace(/--(accent|on-accent)[^;]*;\s*/g, ''));
              }
            });
            mo.observe(document.documentElement, { attributes: true, attributeOldValue: true, childList: true, subtree: true, characterData: true });
            setTimeout(() => {
              mo.disconnect();
              const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20);
              console.log(`[glass] mutlog t=${Math.round(Number(at))} ${[...counts.values()].reduce((s, v) => s + v, 0)} changes: ${top.map(([k, v]) => `${k} ${v}`).join(', ')}${roots.length ? ' | root: ' + roots.join(' || ') : ''}`);
            }, Number(act.slice(7)));
          }
          // rowr:<selector>: the corner the menu rows that match are given (`--row-r`, app.css) and the menu's own.
          else if (act.startsWith('rowr:')) document.querySelectorAll(act.slice(5)).forEach((el, i) => {
            if (i > 1) return;
            const cs = getComputedStyle(el);
            console.log(`[glass] rowr ${act.slice(5)} #${i} --row-r=${cs.getPropertyValue('--row-r').trim() || '-'} --menu-r=${cs.getPropertyValue('--menu-r').trim() || '-'} --menu-inset=${cs.getPropertyValue('--menu-inset').trim() || '-'} radius=${cs.borderTopLeftRadius || '-'} end=${el.getAttribute('data-end') ?? '-'}`);
          });
          // digits:<auto|onest|inter|golos|rubik>: whose digits, as the setting sets it (live).
          else if (act.startsWith('digits:')) void import('$lib/face.svelte').then((m) => m.setDigits(act.slice(7) as never));
          // font:<onest|inter|golos|rubik>: the text's face, as the setting sets it (live).
          else if (act.startsWith('font:')) void import('$lib/face.svelte').then((m) => m.setFace(act.slice(5) as never));
          // fonts: every declared face and its status, and whose digits the root asks for.
          else if (act === 'fonts') {
            const list: string[] = [];
            (document as Document & { fonts?: FontFaceSet }).fonts?.forEach((f) => list.push(`${f.family}/${f.weight}:${f.status}`));
            console.log(`[glass] fonts font=${document.documentElement.getAttribute('data-font') ?? '-'} digits=${document.documentElement.getAttribute('data-digits') ?? '-'} root=${getComputedStyle(document.documentElement).fontFamily} body=${getComputedStyle(document.body).fontFamily} ${list.join(' ')}`);
          }
          // facecheck: each of the four faces chosen in turn, as text and as digits, and the width a line of
          // text and a line of digits are laid out at under it (a probe in the page's own tree, which takes the
          // root's stack); then the choice as it was. `ok` when the four widths differ in both: a face that is
          // not drawn lays the text out at Onest's width (beta.73's report). Takes ~1 s.
          // faceplate / faceplate:digits / faceplate:off: a plate at the top left with the faces' telling glyphs at 32px in the page's own
          // stack (Inter's 1 and 4, Rubik's round 0 and 3, the Cyrillic д and л), for a capture of what the choice draws.
          else if (act.startsWith('faceplate')) {
            document.getElementById('fp-faceplate')?.remove();
            if (act !== 'faceplate:off') {
              const el = document.createElement('div');
              el.id = 'fp-faceplate';
              el.textContent = act === 'faceplate:digits' ? '0:03 1:47 1234 5689' : '0:03 1:47 1234 Шрифт дл Rag';
              el.setAttribute('style', 'position:fixed;left:0;top:0;z-index:99999;padding:10px 14px;background:#141416;color:#fff;font-size:32px;font-weight:400;line-height:44px;white-space:nowrap');
              (document.querySelector('.sk-ui') ?? document.documentElement).appendChild(el);
            }
          }
          else if (act === 'facecheck') void import('$lib/face.svelte').then(async (m) => {
            const [face0, digits0] = [m.typeface.face, m.typeface.digits];
            const host = document.querySelector('.sk-ui') ?? document.documentElement;
            const probe = (text: string) => {
              const el = document.createElement('span');
              el.textContent = text;
              el.setAttribute('style', 'position:fixed;left:0;top:0;visibility:hidden;white-space:nowrap;font-size:20px;font-weight:400');
              host.appendChild(el);
              return el;
            };
            const text = probe('Шрифт всего текста interface');
            const digits = probe('0123456789'.repeat(4));
            const frames = (n: number) => new Promise<void>((r) => { const f = (k: number) => (k ? requestAnimationFrame(() => f(k - 1)) : r()); f(n); });
            const rows: string[] = [];
            const tw = new Set<string>();
            const dw = new Set<string>();
            for (const f of ['onest', 'inter', 'golos', 'rubik'] as const) {
              m.setFace(f);
              m.setDigits('auto');
              await frames(6);
              const a = text.getBoundingClientRect().width.toFixed(1);
              m.setFace('onest');
              m.setDigits(f);
              await frames(6);
              const d = digits.getBoundingClientRect().width.toFixed(1);
              tw.add(a);
              dw.add(d);
              rows.push(`${f} text=${a} digits=${d}`);
            }
            m.setFace(face0);
            m.setDigits(digits0);
            text.remove();
            digits.remove();
            console.log(`[glass] facecheck ${tw.size === 4 && dw.size === 4 ? 'ok' : 'FAIL'} ${rows.join(' | ')}`);
          });
          // open:<link|catalog>: the link dialog or the catalog, as their buttons open them.
          else if (act === 'open:link') void import('$lib/open.svelte').then((m) => m.openLinkDialog());
          else if (act === 'open:catalog') void import('$lib/catalog.svelte').then((m) => m.openCatalog());
          // reveal:<data-set id>: that settings row scrolled to the middle of its page, as the search leads to it.
          else if (act.startsWith('reveal:')) {
            const el = document.querySelector<HTMLElement>(`[data-set="${act.slice(7)}"]`);
            el?.scrollIntoView({ block: 'center' });
            console.log(`[glass] reveal ${act.slice(7)} ${el ? 'found' : 'none'}`);
          }
          else if (act.startsWith('settings:')) void import('$lib/overlays.svelte').then((m) => {
            if (act.slice(9)) m.openSettings(act.slice(9));
            else m.closeSettings();
          });
          // room:<open|close|create|leave|join=<code>|name=<text>|type=<text>>: the panel and the room, as its buttons have
          // them (the relay is the one in storage); room:state: what the wire has and where the panel stands.
          else if (act.startsWith('room:')) void Promise.all([import('$lib/overlays.svelte'), import('$lib/sync/wire.svelte'), import('$lib/sync/apply.svelte')]).then(([o, w, y]) => {
            const what = act.slice(5);
            if (what === 'open' || what === 'close') o.overlays.room = what === 'open';
            else if (what === 'create') w.joinRoom(null);
            else if (what === 'leave') w.leaveRoom();
            else if (what.startsWith('join=')) w.joinRoom(what.slice(5));
            else if (what.startsWith('name=')) w.setDisplayName(what.slice(5));
            else if (what.startsWith('type=')) {
              const el = document.querySelector('.cells-input') as HTMLInputElement | null;
              if (el) { el.value = what.slice(5); el.dispatchEvent(new Event('input', { bubbles: true })); }
            }
            else if (what === 'state') {
              const box = (sel: string) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? `${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)}` : '-'; };
              const body = document.querySelector('.room-body');
              console.log(`[glass] room-state t=${Math.round(Number(at))} phase ${w.wire.phase} room ${w.wire.room || '-'} members ${w.wire.members.map((m) => m.name).join('|')} waiting ${w.wire.waiting.length} host ${w.wire.isHost ? 1 : 0} error ${w.wire.error ?? '-'} content ${w.wire.timeline.content?.kind ?? '-'} match ${y.sync.match} open ${o.overlays.room ? 1 : 0} covers ${o.overlays.roomCovers ? 1 : 0} panel ${box('.roompanel')} body ${body ? `${body.clientHeight}/${body.scrollHeight}` : '-'} osc ${box('.osc')} skip ${box('.skipbtn')} idle ${c.chrome.idle ? 1 : 0} inner ${innerWidth}x${innerHeight} focus ${document.activeElement?.className || '-'}`);
            }
          });
          // ptr:<move|down|up|click|dblclick|wheel|contextmenu>:<where>: that event at a point of the
          // window, sent to whatever the page's own hit test finds there (so a shield over the bar gets
          // it, as it would the pointer's). <where>: `<x>:<y>` as fractions of the window, `seek=<0..1>`
          // along the seekbar, `el=<selector>` an element's middle. Then a `[glass] ptr` line: the target,
          // the cursor the topmost element asks for, the seek preview, and what a control would have
          // changed (pause, position, volume, mute, fullscreen, menus, drags asked for).
          else if (act.startsWith('ptr:')) void (async () => {
            const [, type, ...rest] = act.split(':');
            const where = rest.join(':');
            let x = 0, y = 0;
            const mid = (el: Element | null) => {
              const r = el?.getBoundingClientRect();
              return r ? [r.left + r.width / 2, r.top + r.height / 2] : [0, 0];
            };
            if (where.startsWith('seek=')) {
              const r = document.querySelector('.seekwrap')?.getBoundingClientRect();
              if (r) { x = r.left + r.width * Number(where.slice(5)); y = r.top + r.height / 2; }
            } else if (where.startsWith('el=')) [x, y] = elAt(where.slice(3)) ?? mid(document.querySelector(where.slice(3)));
            else { const [fx, fy] = where.split(':').map(Number); x = innerWidth * fx; y = innerHeight * fy; }
            (globalThis as Record<string, unknown>).__fpDragDry = true;
            const target = document.elementFromPoint(x, y);
            const init = { clientX: x, clientY: y, bubbles: true, cancelable: true, button: type === 'contextmenu' ? 2 : 0, pointerType: 'mouse', pointerId: 1, deltaY: 120 };
            const ev = type === 'wheel' ? new WheelEvent('wheel', init)
              : type === 'click' || type === 'dblclick' || type === 'contextmenu' ? new MouseEvent(type, init)
              : new PointerEvent(`pointer${type}`, init);
            target?.dispatchEvent(ev);
            // A real pointer's move also arrives as `mousemove`.
            if (type === 'move') target?.dispatchEvent(new MouseEvent('mousemove', init));
            await new Promise((r) => setTimeout(r, 120));
            const [pl, sk, ov, ch] = await Promise.all([import('$lib/player.svelte'), import('$lib/seek.svelte'), import('$lib/overlays.svelte'), import('$lib/chrome.svelte')]);
            const tip = document.querySelector('.hovertip:not(.closed)');
            const img = tip?.querySelector('img.thumb:not(.off)') as HTMLImageElement | null;
            const txt = [...(tip?.querySelectorAll('.tiptext span') ?? [])].map((n) => n.textContent).join(' | ');
            const tr = tip?.getBoundingClientRect();
            const top = document.elementFromPoint(x, y);
            console.log(`[glass] ptr ${type} ${where} at ${Math.round(x)},${Math.round(y)} target ${target?.className || target?.tagName} cursor ${top ? getComputedStyle(top).cursor : '-'} hover ${sk.seek.hoverTime === null ? '-' : sk.seek.hoverTime.toFixed(1)} tip ${tr ? `${Math.round(tr.left)},${Math.round(tr.top)} ${Math.round(tr.width)}x${Math.round(tr.height)}` : '-'} img ${img ? `${img.naturalWidth}x${img.naturalHeight} shown ${Math.round(img.getBoundingClientRect().width)}` : '-'} text [${txt}] paused ${pl.player.paused} pos ${pl.player.timePos.toFixed(1)} seekvalue ${sk.seek.value.toFixed(1)} dragging ${sk.seek.dragging} vol ${pl.player.volume} mute ${pl.player.muted} fs ${ch.chrome.fullscreen} menus ${ov.overlays.ctxAt ? 'ctx' : ''}${document.querySelector('.menu') ? 'menu' : ''}- drags ${calls['window.startDragging'] ?? 0} prevented ${ev.defaultPrevented}`);
          })();
          // hptr:<move|down|up|drag|exit|read|rdown|rup>:<where>: that pointer event through the HOST's own event path
          // (`swipe`, `swipe2`, `swipeback`, `swipe0`, `swipe0up`, `swipetail`, `swipeup`: a trackpad's sideways swipe there, ptrtest.m `fp_wheel_feed`)
          // (FPUI_PTR_TEST=1, ptrtest.m), so the engine's hit test, hover and cursor all see it; the cursor
          // the window takes is the host's `[ptr]` line. <where> as for `ptr:`. The line here is what the
          // page says of the same point, for comparing.
          else if (act.startsWith('hptr:')) {
            const [, type, ...rest] = act.split(':');
            // `popup:` before <where>: the posted kinds go to the menu's own window, and <where> is read there.
            const popup = rest[0] === 'popup';
            const where = rest.slice(popup ? 1 : 0).join(':');
            let x = 0, y = 0;
            if (where.startsWith('at=')) {
              // at=<x>:<y> in CSS px of the window; `w-3`, `h+2` count from its far edges.
              const v = (t: string, far: number) => (t.startsWith('w') || t.startsWith('h') ? far + Number(t.slice(1)) : Number(t));
              const [ax, ay] = where.slice(3).split(':');
              x = v(ax, innerWidth); y = v(ay, innerHeight);
            } else if (where.startsWith('elt=')) {
              // elt=<selector>=<text>: the middle of the first of those elements whose text has <text> in it.
              const k = where.indexOf('=', 4);
              const el = [...document.querySelectorAll(where.slice(4, k))].find((e) => (e.textContent ?? '').includes(where.slice(k + 1)));
              const r = el?.getBoundingClientRect();
              if (r) { x = r.left + r.width / 2; y = r.top + r.height / 2; }
              console.log(`[glass] hptr elt ${where} ${r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : 'none'}`);
            } else if (where.startsWith('seek=')) {
              const r = document.querySelector('.seekwrap')?.getBoundingClientRect();
              if (r) { x = r.left + r.width * Number(where.slice(5)); y = r.top + r.height / 2; }
            } else if (where.startsWith('el=')) {
              const p = elAt(where.slice(3));
              const r = document.querySelector(where.slice(3))?.getBoundingClientRect();
              if (p) [x, y] = p;
              else if (r) { x = r.left + r.width / 2; y = r.top + r.height / 2; }
            } else { const [fx, fy] = where.split(':').map(Number); x = innerWidth * fx; y = innerHeight * fy; }
            const top = document.elementFromPoint(x, y);
            console.log(`[glass] hptr ${type} ${where} at ${x.toFixed(1)},${y.toFixed(1)} page-top ${(top?.className || top?.tagName || '-').toString().split(' ').filter((c) => !c.startsWith('svelte-') && !c.startsWith('s-')).join('.')} page-cursor ${top ? getComputedStyle(top).cursor : '-'}`);
            // `read` sends nothing: the cursor the window would take now, for a pointer that has not moved while
            // the page changed under it. The Windows host's only (the macOS feed knows the first five).
            if (type === 'read' && !IS_WINDOWS) return;
            (mpv as unknown as { testPointer?: (k: number, x: number, y: number, tag: string) => void }).testPointer?.(['move', 'down', 'up', 'drag', 'exit', 'read', 'dragup', 'swipe', 'swipe2', 'swipeback', 'swipe0', 'swipe0up', 'swipetail', 'swipeup', 'rdown', 'rup', 'pdown', 'pup', 'prdown', 'prup', 'rects', 'edge'].indexOf(type), x, y, popup ? `popup:${where}` : where);
          }
          // hsweep[:hover]: the host's pointer (as `hptr`) over the picture, the seekbar, the time readout
          // and every control of the bar in turn: a move, and unless `hover` a press and a release, 380 ms
          // apart, each tagged with the control's name, so the host's `[ptr]` lines are a table. Fullscreen
          // comes last and is pressed twice (in and out again).
          else if (act === 'hsweep' || act === 'hsweep:hover') void (async () => {
            const feed = (mpv as unknown as { testPointer?: (k: number, x: number, y: number, tag: string) => void }).testPointer;
            const pl = await import('$lib/player.svelte');
            const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
            const name = (el: Element) => (el.className || 'plain').toString().split(' ').filter((c) => !c.startsWith('svelte-') && !c.startsWith('s-')).join('.') || 'plain';
            const targets: [string, () => DOMRect | undefined][] = [
              ['picture', () => new DOMRect(innerWidth * 0.3 - 1, innerHeight * 0.4 - 1, 2, 2)],
              ['seekbar', () => document.querySelector('.osc .seekwrap')?.getBoundingClientRect()],
              ['bar-empty', () => { const c = document.querySelector('.osc .controls')?.getBoundingClientRect(), l = document.querySelector('.osc .cl-left')?.getBoundingClientRect(); return c && l ? new DOMRect(l.right + 20, c.top + c.height / 2 - 1, 2, 2) : undefined; }],
            ];
            document.querySelectorAll('.osc .seekrow button').forEach((el, i) => targets.push([`time${i}:${name(el)}`, () => el.getBoundingClientRect()]));
            if (document.querySelector('.osc .volumebar')) targets.push(['volumebar', () => document.querySelector('.osc .volumebar')?.getBoundingClientRect()]);
            const buttons = [...document.querySelectorAll('.osc .controls button')];
            buttons.filter((el) => !el.classList.contains('fs')).concat(buttons.filter((el) => el.classList.contains('fs')))
              .forEach((el) => targets.push([`btn${buttons.indexOf(el)}:${name(el)}`, () => el.getBoundingClientRect()]));
            const root = document.documentElement;
            console.log(`[glass] hsweep start theme=${root.getAttribute('data-theme')} style=${root.getAttribute('data-bar-style')} transport=${root.getAttribute('data-transport')} density=${root.getAttribute('data-density')} onboarding=${root.hasAttribute('data-onboarding') ? 1 : 0} n=${targets.length}`);
            for (const [tag, box] of targets) {
              const r = box();
              if (!r || r.width <= 0) continue;
              const x = r.left + r.width * (tag === 'seekbar' ? 0.7 : 0.5), y = r.top + r.height / 2;
              const top = document.elementFromPoint(x, y);
              const before = `pos ${pl.player.timePos.toFixed(1)} paused ${pl.player.paused ? 1 : 0} muted ${pl.player.muted ? 1 : 0} fs ${c.chrome.fullscreen ? 1 : 0}`;
              feed?.(0, x, y, tag);
              await wait(380);
              if (act === 'hsweep') {
                for (let k = 0; k < (tag.endsWith('fs') ? 2 : 1); k++) {
                  feed?.(1, x, y, tag);
                  await wait(380);
                  feed?.(2, x, y, tag);
                  await wait(tag.endsWith('fs') ? 1600 : 380);
                }
              }
              console.log(`[glass] hsweep ${tag} at ${x.toFixed(1)},${y.toFixed(1)} page-cursor ${top ? getComputedStyle(top).cursor : '-'} before ${before} after pos ${pl.player.timePos.toFixed(1)} paused ${pl.player.paused ? 1 : 0} muted ${pl.player.muted ? 1 : 0} fs ${c.chrome.fullscreen ? 1 : 0}`);
            }
            console.log('[glass] hsweep done');
          })();
          // sunstat: what mpv says of drawing the backdrop: its drop counters, the rate it estimates, and
          // the renderer's passes with their times where the renderer has timers.
          else if (act === 'sunstat') void import('$host/mpv').then(async (p) => {
            const g = (n: string) => p.getProperty(n, 'string').catch(() => '?');
            const dm = await import('$lib/demo.svelte');
            console.log(`[glass] sunstat t=${Math.round(Number(at))} sun ${JSON.stringify(dm.demo.sun)} drops ${await g('frame-drop-count')} vo-drops ${await g('vo-delayed-frame-count')} mistimed ${await g('mistimed-frame-count')} vf-fps ${await g('estimated-vf-fps')} dfps ${await g('display-fps')} size ${await g('dwidth')}x${await g('dheight')} osd ${await g('osd-width')}x${await g('osd-height')} shaders [${await g('glsl-shaders')}]`);
            for (const kind of ['fresh', 'redraw']) {
              const n = Number(await g(`vo-passes/${kind}/count`));
              for (let i = 0; i < n && i < 24; i++) console.log(`[glass] sunstat pass ${kind} ${i} ${await g(`vo-passes/${kind}/${i}/desc`)} avg ${await g(`vo-passes/${kind}/${i}/avg`)} last ${await g(`vo-passes/${kind}/${i}/last`)} peak ${await g(`vo-passes/${kind}/${i}/peak`)}`);
            }
          });
          // chromelog:<ms>: for that long, a line whenever the interface's state changes, looked at once a
          // frame: fullscreen as the page has it, the bars hushed / idle / raised, the transition's mask, and
          // the opacity the control bar and the title bar are drawn at, and whether the page hides the cursor
          // (`cursorHidden`; the system's own answer is the host's) (the native clock, as the host's lines).
          // ftlog:<ms>: for so long, every page frame that came more than 12 ms after the one before it, with its
          // offset from the step: what a change of the interface costs in frames.
          else if (act.startsWith('ftlog:')) {
            const t0 = performance.now();
            let prev = t0;
            const long: string[] = [];
            const tick = (now: number) => {
              if (now - prev > 12) long.push(`${(now - prev).toFixed(1)}@${(prev - t0).toFixed(0)}`);
              prev = now;
              if (now - t0 < Number(act.slice(6))) requestAnimationFrame(tick);
              else console.log(`[glass] ftlog t=${Math.round(Number(at))} ${long.join(' ') || 'none'}`);
            };
            requestAnimationFrame(tick);
          }
          else if (act.startsWith('chromelog:')) {
            const until = performance.now() + Number(act.slice(10));
            let last = '';
            const op = (sel: string) => { const el = document.querySelector(sel); return el ? Number(getComputedStyle(el).opacity).toFixed(2) : '-'; };
            const look = () => {
              const root = document.documentElement;
              const now = `fs ${c.chrome.fullscreen ? 1 : 0} hushed ${c.chrome.hushed ? 1 : 0} idle ${c.chrome.idle ? 1 : 0} raised ${c.chrome.uiVisible ? 1 : 0} mask ${root.hasAttribute('data-fs-anim') ? 1 : 0} osc ${op('.osc')} topbar ${op('.topbar')} inner ${innerWidth}x${innerHeight} cursor ${c.chrome.cursorHidden ? 'hidden' : 'shown'}`;
              if (now !== last) console.log(`[glass] chrome t=${mpv.glassMs().toFixed(0)} ${now}`);
              last = now;
              if (performance.now() < until) requestAnimationFrame(look);
            };
            look();
          }
          // sublog:<ms>: for that long, once a frame, the control bar's opacity, whether the page has the bars
          // idle, the subtitle lift's ceiling and mpv's `sub-pos` as it answers (asked every frame): a line
          // whenever one of them changes, with the native clock. The lift against the bar's first frame.
          else if (act.startsWith('sublog:')) void Promise.all([import('$host/mpv'), import('$lib/sub-shift.svelte')]).then(([p, s]) => {
            const until = performance.now() + Number(act.slice(7));
            let last = '';
            let pos = '?';
            const look = () => {
              void p.getProperty('sub-pos', 'double').then((v) => { pos = typeof v === 'number' ? v.toFixed(2) : String(v); });
              const el = document.querySelector('.osc');
              const now = `idle ${c.chrome.idle ? 1 : 0} osc ${el ? Number(getComputedStyle(el).opacity).toFixed(2) : '-'} ceiling ${s.subShift.ceiling === null ? '-' : s.subShift.ceiling.toFixed(2)} sub-pos ${pos}`;
              if (now !== last) console.log(`[glass] sublog t=${mpv.glassMs().toFixed(1)} ${now}`);
              last = now;
              if (performance.now() < until) requestAnimationFrame(look);
            };
            look();
          });
          // key:<code>: a key press as the page's handler takes one (`e.code`, e.g. Space, ArrowRight). On the
          // body, as a real key with nothing focused is: sent to the window itself it has no element for a
          // target, the handler's text-field test threw, and the press did nothing whatever the gate said.
          // focus: what has the keyboard, and whether it is shown as such.
          else if (act === 'focus') {
            const el = document.activeElement;
            console.log(`[glass] focus t=${Math.round(Number(at))} ${el ? `${el.tagName.toLowerCase()}.${el.className} [${(el.textContent ?? '').trim().slice(0, 30)}] visible ${el.matches(':focus-visible') ? 1 : 0}` : '-'}`);
          }
          else if (act.startsWith('key:')) document.body.dispatchEvent(new KeyboardEvent('keydown', { code: act.slice(4), key: act.slice(4), bubbles: true, cancelable: true }));
          // front: the window counts as the active one, so that a click on the picture is a command (`ActivationGate`).
          else if (act === 'front') document.hasFocus = () => true;
          // cast:<what>: casting, through the page's own functions (the cast menu's, the remote's), for a run
          // against a receiver of the test's own. `to=cast` / `to=dlna` picks the first device the host lists
          // for that transport and casts the open file to it; no search is started here, so the list is
          // empty unless the host was given one (FPUI_CAST_DEVICES, loopback devices only). `toggle` is the
          // remote's play/pause, `seek=<s>` its seekbar, `end` "continue here"; `state` prints the session's
          // mirror beside the local player's, which is paused under a session and plays again after it.
          else if (act.startsWith('cast:')) void Promise.all([import('$lib/cast.svelte'), import('$host/cast'), import('$lib/player.svelte')]).then(async ([c, host, pl]) => {
            const what = act.slice(5);
            const line = (text: string) => console.log(`[cast-seq] ${what} t=${Math.round(mpv.glassMs())} ${text}`);
            if (what.startsWith('to=')) {
              const dlna = what.slice(3) === 'dlna';
              const row = dlna ? (await host.dlnaDevices())[0] : (await host.castDevices())[0];
              if (!row) return line('no device listed');
              const device = { key: row.id, name: row.name, model: row.model, ip: row.ip, ...(dlna ? { dlna: row } : { cast: row }) } as never;
              const ok = await c.castCurrentFile(device, { forceTransport: dlna ? 'dlna' : 'cast' });
              line(`started=${ok} device=${row.name}`);
            } else if (what === 'toggle') c.castTogglePause();
            else if (what.startsWith('seek=')) c.castSeek(Number(what.slice(5)));
            else if (what === 'end') await c.disconnectCast();
            if (what === 'state' || what === 'end') {
              const m = c.cast;
              line(`active=${m.active} remote=${m.remote} transport=${m.transport} state=${m.state} paused=${m.paused} time=${m.time.toFixed(1)} duration=${m.duration.toFixed(1)} device=${m.deviceName} | local paused=${pl.player.paused} time=${pl.player.timePos.toFixed(1)}`);
            }
          });
          // airplay:probe: macOS, for a check that needs no receiver. The route picker is made and placed
          // where a session would place it (over the bar's cast button, `[data-cast-anchor]`; the window's
          // corner when there is no such button), with no player, and is never pressed; then it is taken
          // away. One line: the anchor, the picker's box in the page's coordinates, whether it is hidden,
          // its alpha, the content view's size against the page's, and whether a click would land on it at
          // rest, while the system's list would be up, and beside it. No route is detected and nothing is
          // browsed.
          else if (act === 'airplay:probe') void import('$host/cast').then(async (host) => {
            const b = document.querySelector('[data-cast-anchor]')?.getBoundingClientRect();
            const a = b && b.width > 0 ? { x: b.left, y: b.top, w: b.width, h: b.height } : { x: 90, y: 8, w: 40, h: 40 };
            const got = await host.airplayProbe(a).catch((e) => ({ error: String(e) }));
            console.log(`[airplay-seq] probe t=${Math.round(mpv.glassMs())} button=${!!(b && b.width > 0)} anchor=${JSON.stringify(a)} page=${window.innerWidth}x${window.innerHeight} picker=${JSON.stringify(got)}`);
          });
          // click:<selector>: a click on that element, as the page's own handler takes one.
          // kdrag:<a>:<b>:<ms>[:<hz>[:<lift>]]: the seekbar dragged by the host's pointer, measured (seek-drag.ts).
          else if (act.startsWith('kdrag:')) void import('./seek-drag').then((m) => m.kdrag(act.slice(6)));
          // vdrag:<bar|pop>:<s>:<min>:<max>:<sweep>[:leave]: the volume slider dragged back and forth by the host's
          // pointer, every value it shows logged against the pointer and mpv's events (vol-drag.ts).
          else if (act.startsWith('vdrag:')) void import('./vol-drag').then((m) => m.vdrag(act.slice(6)));
          // hdrag:<s>:<sweep>:<every_us>: the row's volume slider swept by the host's own pointer thread at a mouse's rate (vol-drag.ts).
          else if (act.startsWith('hdrag:')) void import('./vol-drag').then((m) => m.hdrag(act.slice(6)));
          // evlog:<selector>: from now on a line for every input, change and pointer press or release on an
          // element matching it (a slider's value as the page reads it), and the value a frame later.
          else if (act.startsWith('evlog:')) {
            const sel = act.slice(6);
            for (const type of ['input', 'change', 'pointerdown', 'pointerup', 'pointercancel'])
              window.addEventListener(type, (e) => {
                const el = (e.target as Element | null)?.closest?.(sel) as HTMLInputElement | null;
                if (!el) return;
                const now = () => el.value ?? el.getAttribute('aria-valuenow');
                const v = now();
                console.log(`[glass] evlog ${type} t=${mpv.glassMs().toFixed(1)} value ${v}`);
                requestAnimationFrame(() => console.log(`[glass] evlog ${type}+1 value ${now()}`));
              }, true);
          }
          else if (act.startsWith('click:')) (document.querySelector(act.slice(6)) as HTMLElement | null)?.click();
          // clicktext:<selector>=<text>: a click on the first of those elements whose text has <text> in it
          // (a menu's items and a dialog's links share one class and differ by their words), and a line
          // saying which was clicked, or that none was.
          else if (act.startsWith('clicktext:')) {
            const k = act.indexOf('=');
            const el = [...document.querySelectorAll(act.slice(10, k))].find((e) => (e.textContent ?? '').includes(act.slice(k + 1))) as HTMLElement | undefined;
            console.log(`[glass] clicktext ${act.slice(10)} ${el ? `clicked [${(el.textContent ?? '').trim().slice(0, 40)}] disabled ${(el as HTMLButtonElement).disabled ? 1 : 0}` : 'none'}`);
            el?.click();
          }
          else if (act === 'state') void (async () => {
            const [o, s, pl] = await Promise.all([import('$lib/onboarding.svelte'), import('$lib/start-screen.svelte'), import('$lib/player.svelte')]);
            const keys = Object.keys(localStorage).sort();
            const hit = keys.filter((k) => (localStorage.getItem(k) ?? '').includes('lavfi') || (localStorage.getItem(k) ?? '').includes('Solar.Surface'));
            const root = document.documentElement;
            console.log(`[glass] state t=${Math.round(Number(at))} onboarding ${o.onboarding.active ? 1 : 0} start-screen ${s.startScreen.showEmpty ? 1 : 0} file ${pl.player.filePath ?? '-'} title ${document.title || '-'} panel ${document.querySelector('.onb-panel') ? 1 : 0} osc ${document.querySelector('.osc') ? 1 : 0} attrs theme=${root.getAttribute('data-theme')} glass=${root.getAttribute('data-glass')} style=${root.getAttribute('data-bar-style')} bar=${root.getAttribute('data-bar')} density=${root.getAttribute('data-density')} transport=${root.getAttribute('data-transport')} place=${document.querySelector('.hovertip')?.getAttribute('data-place') ?? '-'}`);
            console.log(`[glass] state keys ${keys.join(' ')}`);
            const mp = await import('$host/mpv');
            const opt = (n: string) => mp.getProperty(n, 'string').catch(() => '?');
            console.log(`[glass] state mpv keepaspect ${await opt('keepaspect')} shaders [${await opt('glsl-shaders')}] opts [${await opt('glsl-shader-opts')}] pause ${await opt('pause')} time ${pl.player.timePos.toFixed(1)} volume ${pl.player.volume} muted ${pl.player.muted}`);
            // What a file leaves behind for whatever plays next: chapters, tracks, the A-B loop, a torrent's map, the preview.
            const [tr, th, sk2] = await Promise.all([import('$lib/torrent.svelte'), import('$lib/thumbs.svelte'), import('$lib/seek.svelte')]);
            const tipImg = document.querySelector('.hovertip:not(.closed) img.thumb:not(.off)') as HTMLImageElement | null;
            console.log(`[glass] state carried title ${pl.player.mediaTitle ?? '-'} duration ${pl.player.duration.toFixed(1)} chapters ${pl.player.chapters.length}[${pl.player.chapters.map((c) => c.title).join('|')}] audio ${pl.player.audioTracks.length} subs ${pl.player.subTracks.length} sid ${await opt('sid')} aid ${await opt('aid')} ab ${await opt('ab-loop-a')}..${await opt('ab-loop-b')} loop ${await opt('loop-file')} speed ${await opt('speed')} buffered ${JSON.stringify(tr.torrent.buffered)} torrent ${tr.torrent.info ? 1 : 0} thumbs available ${th.thumbs.available} src ${(th.thumbs.src ?? '-').slice(0, 22)} hover ${sk2.seek.hoverTime === null ? '-' : sk2.seek.hoverTime.toFixed(1)} shown ${tipImg ? `${tipImg.src.slice(0, 22)} ${tipImg.naturalWidth}x${tipImg.naturalHeight}` : '-'}`);
            console.log(`[glass] state audio ao ${await opt('current-ao')} params ${await opt('audio-params/format')}/${await opt('audio-params/samplerate')}/${await opt('audio-params/channel-count')} codec ${await opt('audio-codec-name')} apts ${await opt('audio-pts')} vpts ${await opt('time-pos')} tracks ${await opt('track-list/count')} path ${(await opt('path') ?? '').slice(0, 60)} stored-volume ${localStorage.getItem('frameplayer.volume') ?? '-'}`);
            const dm = await import('$lib/demo.svelte');
            console.log(`[glass] state sound asked ${dm.demo.audio ?? 'off'} heard ${dm.demo.heard ? 1 : 0} gain ${dm.demoGainNow().toFixed(2)} af [${await opt('af')}] pause ${await opt('pause')} focused ${appWindow.isFocused()} panel-mute ${document.querySelector('.onb-sound') ? (document.querySelector('.onb-sound.off') ? 'off' : 'on') : '-'}`);
            console.log(`[glass] state demo-in-storage ${hit.length ? hit.join(' ') : 'none'} positions ${localStorage.getItem('frameplayer.positions') ?? '-'} done ${localStorage.getItem('frameplayer.onboardingDone') ?? '-'} appearance ${localStorage.getItem('frameplayer.appearance') ?? '-'}`);
          })();
          // look:<theme|bar|preview|transport|density>=<value>: a pick, as a click on its card makes it; no value
          // returns the choice to following.
          else if (act.startsWith('look:')) void import('$lib/appearance.svelte').then((m) => {
            const [key, value] = act.slice(5).split('=');
            if (value) m.setAppearance(key as never, value as never);
            else m.resetAppearance(key as never);
            console.log(`[glass] look ${JSON.stringify(m.appearance.look)} picks ${JSON.stringify(m.appearance.picks)}`);
          });
          // accent:<id|system|own>, accent:own=<hue>/<level>, accent:system=<#rrggbb>: a choice, as a click on its
          // swatch makes it; with a colour after `system` the host's report of one comes first.
          else if (act.startsWith('accent:')) void import('$lib/accent.svelte').then((m) => {
            const [choice, value] = act.slice(7).split('=');
            if (choice === 'system' && value) m.setSystemAccent(value);
            if (choice === 'own' && value) m.setOwnAccent({ hue: Number(value.split('/')[0]), level: Number(value.split('/')[1] ?? 1) });
            else m.chooseAccent(choice as never);
            console.log(`[glass] accent ${JSON.stringify(m.accent.pick)} system ${m.accent.system ?? '-'} ${JSON.stringify(m.accent.colors)}`);
          });
          // exact: the exact frame on every file (Always); exact:auto, exact:off, exact:always: that choice.
          // exactlimit:<ms>: Auto's limit on the time to the exact frame.
          else if (act.startsWith('exactlimit:')) void import('$lib/thumbs.svelte').then((m) => m.setExactLimit(Number(act.slice(11))));
          else if (act === 'exact' || act.startsWith('exact:'))
            void import('$lib/thumbs.svelte').then((m) => m.setExactMode(act === 'exact' ? 'always' : (act.slice(6) as never)));
          // upscale:<off|video|anime|rtx|intel|apple> (`strong`: `anime`): the upscaler's mode, as the picture panel sets it (this file's
          // scope). From the first such step on, every report of a long render call and its end is an
          // `[upscale] busy` / `[upscale] done` line (render_watch.rs), the first with the call's start, the
          // second with how long the plate was up; both with the epoch clock of `Date.now()`.
          else if (act.startsWith('upscale:')) void Promise.all([import('$lib/upscale.svelte'), import('$host/mpv')]).then(([m, h]) => {
            if (!upscaleLogged) {
              upscaleLogged = true;
              let since = 0;
              h.onRenderBusy((s) => {
                if (s) console.log(`[upscale] busy since=${s} at=${Date.now()} shader=${m.upscale.given ?? '-'} plate=${m.upscale.preparingSince ? 'up' : 'down'}`);
                else console.log(`[upscale] done at=${Date.now()} ms=${since ? Date.now() - since : -1}`);
                since = s;
              });
            }
            // `strong` is what older sequences call the mode that is `anime` now.
            const asked = act.slice(8);
            m.setUpscale((asked === 'strong' ? 'anime' : asked) as never);
            console.log(`[upscale] mode ${m.upscale.mode} shader ${m.upscale.shader ?? '-'} engaged ${m.upscale.engaged} at=${Date.now()}`);
          });
          // upscalescope:<file|folder>: move the mode on screen to this file or to its playlist, as the panel's
          // scope switch does.
          else if (act.startsWith('upscalescope:')) void import('$lib/upscale.svelte').then((m) => {
            m.setUpscaleScope(act.slice(13) as never);
            console.log(`[upscale] scope ${m.upscale.scope} mode ${m.upscale.mode} at=${Date.now()}`);
          });
          // vtlog:<ms>: for so long, every second, what our VideoToolbox filter says (`vf-metadata/fpvpp`), the
          // size it hands on, and mpv's counters of dropped, delayed and mistimed frames and A/V sync: one
          // `[vtsr]` line each.
          else if (act.startsWith('vtlog:')) void import('$host/mpv').then((p) => {
            const keys = ['state', 'reason', 'path', 'frames', 'passed', 'skipped', 'errors', 'ms', 'ms-max', 'start-ms'];
            const props = ['video-params/w', 'video-params/h', 'video-out-params/w', 'video-out-params/h', 'hwdec-current',
              'frame-drop-count', 'decoder-frame-drop-count', 'vo-delayed-frame-count', 'mistimed-frame-count', 'avsync',
              'estimated-vf-fps', 'display-fps', 'speed', 'time-pos'];
            const t0 = Date.now();
            const iv = setInterval(async () => {
              const meta = await Promise.all(keys.map((k) => p.getProperty(`vf-metadata/fpvpp/${k}`, 'string').catch(() => null)));
              const vals = await Promise.all(props.map((k) => p.getProperty(k, 'string').catch(() => null)));
              console.log(`[vtsr] t=${Date.now() - t0} ${keys.map((k, i) => `${k}=${meta[i] ?? '-'}`).join(' ')} ${props.map((k, i) => `${k}=${vals[i] ?? '-'}`).join(' ')}`);
              if (Date.now() - t0 >= Number(act.slice(6))) clearInterval(iv);
            }, 1000);
          });
          // animemodel:<fast|detail>: the network the anime mode runs. rtxhdr:<on|off>: the SDR-to-HDR switch.
          else if (act.startsWith('animemodel:')) void import('$lib/upscale.svelte').then((m) => m.setAnimeModel(act.slice(11) as never));
          else if (act.startsWith('rtxhdr:')) void import('$lib/upscale.svelte').then((m) => {
            m.setRtxHdr(act.slice(7) === 'on');
            console.log(`[upscale] hdr ${m.upscale.hdr} active ${m.upscale.hdrActive} caps ${JSON.stringify(m.upscale.caps)} display ${JSON.stringify(m.upscale.display)}`);
          });
          else if (act === 'unhover') {
            document.documentElement.removeAttribute('data-seek-hover');
            document.querySelector('.seekwrap')?.dispatchEvent(new MouseEvent('mouseleave'));
          }
          else if (act.startsWith('ab:')) void import('$host/mpv').then(async (p) => {
            const [a, b] = act.slice(3).split(':');
            await p.command('set', ['ab-loop-a', a]);
            await p.command('set', ['ab-loop-b', b]);
          });
          else if (act.startsWith('load:')) void import('$host/mpv').then((p) => p.command('loadfile', [`${mpv.glassEnv('FPUI_GLASS_SEQ_DIR')}/${act.slice(5)}`]));
          // ranges:<a>-<b>;<a>-<b>;...: several bands on disk (a torrent's scattered pieces), none to
          // clear them. rng:<candidate>: the look of those bands, as FPUI_GLASS_SEEK_RANGES sets it.
          else if (act.startsWith('ranges:')) void import('$lib/torrent.svelte').then((m) => {
            m.torrent.buffered = act.slice(7).split(';').filter(Boolean).map((r) => r.split('-').map(Number) as [number, number]);
          });
          // ahead:<len>: one band from just behind the playhead to <len> of the bar ahead of it (a
          // download that follows playback).
          else if (act.startsWith('ahead:')) void Promise.all([import('$lib/torrent.svelte'), import('$lib/player.svelte')]).then(([m, pl]) => {
            const at = pl.player.duration > 0 ? pl.player.timePos / pl.player.duration : 0;
            m.torrent.buffered = [[Math.max(0, at - 0.03), Math.min(1, at + Number(act.slice(6)))]];
          });
          else if (act.startsWith('rng:')) {
            if (act.slice(4)) document.documentElement.setAttribute('data-seek-ranges', act.slice(4));
            else document.documentElement.removeAttribute('data-seek-ranges');
          }
          else if (act.startsWith('buffered:')) void import('$lib/torrent.svelte').then((m) => {
            const [a, b] = act.slice(9).split(':').map(Number);
            m.torrent.buffered = [[a, b]];
          });
          // home:drag / home:nodrag (files hanging over the window), home:torrents=<n> (that many made-up rows
          // of the torrents' list, which no host fills yet: their look is all they are for), home:posters (a
          // line saying which cards have a picture, and how large it is).
          else if (act === 'home:drag' || act === 'home:nodrag') void import('$lib/home.svelte').then((m) => (m.home.dragging = act === 'home:drag'));
          else if (act.startsWith('home:torrents=')) void import('$lib/open.svelte').then((m) => {
            m.opening.rows = Array.from({ length: Number(act.slice(14)) }, (_, i) => ({
              folder: `dev-${i}`, path: '/nowhere', size: 4.2e9 * (i + 1), name: i % 3 === 2 ? null : `A release with a name of some length, season ${i + 1}`,
              info_hash: null, magnet: i % 3 === 2 ? null : 'magnet:?xt=urn:btih:0', known: null,
            })) as never;
            m.opening.total = m.opening.rows.reduce((sum, r) => sum + r.size, 0);
          });
          else if (act === 'home:posters') console.log(`[glass] home posters ${[...document.querySelectorAll('.overlay.start .still')].map((e) => { const i = e.querySelector('img'); return i ? `${i.naturalWidth}x${i.naturalHeight}` : '-'; }).join(' ')}`);
          // link:<url>: a link submitted as the link box submits a pasted one (`submitLink`), magnets and
          // feeds included; the url may carry no comma or `@`. tlog:<ms>: every <ms>, one `[torrent-seq]`
          // line of the page's own torrent state (the resolve, the files, the host's status, the buffer
          // map) beside the player's (path, position, duration, pause, cache), until the run ends.
          // thost:<function of host/torrents.ts>|<its argument as JSON, `;` for a comma>: the call as the page
          // makes it, and one `[torrent-seq] thost` line with how long it took and what it answered.
          else if (act.startsWith('thost:')) void import('$host/torrents').then(async (h) => {
            const [name, arg] = act.slice(6).split('|');
            const t0 = performance.now();
            const f = (h as unknown as Record<string, (a?: unknown) => Promise<unknown>>)[name];
            const out = await f(arg ? JSON.parse(arg.replaceAll(';', ',')) : undefined).then((v) => `ok ${JSON.stringify(v)}`, (e) => `refused ${String(e)}`);
            console.log(`[torrent-seq] thost ${name} ${(performance.now() - t0).toFixed(0)}ms ${out.slice(0, 600)}`);
          });
          // chost:<function of host/catalog.ts>|<its argument as JSON, `;` for a comma>: thost's twin for the
          // catalog, one `[catalog-seq] chost` line. csearch:<text>: the query typed and run (`runSearch`),
          // cpick:<n>: the n-th title of the grid opened (`pickTitle`), clog: one `[catalog-seq]` line of the
          // page's catalog state (open with `open:catalog`).
          else if (act.startsWith('chost:')) void import('$host/catalog').then(async (h) => {
            const [name, arg] = act.slice(6).split('|');
            const t0 = performance.now();
            const f = (h as unknown as Record<string, (a?: unknown) => Promise<unknown>>)[name];
            const out = await f(arg ? JSON.parse(arg.replaceAll(';', ',')) : undefined).then((v) => `ok ${JSON.stringify(v)}`, (e) => `refused ${String(e)}`);
            console.log(`[catalog-seq] chost ${name} ${(performance.now() - t0).toFixed(0)}ms ${out.slice(0, 600)}`);
          });
          else if (act.startsWith('csearch:')) void import('$lib/catalog.svelte').then((m) => {
            m.catalog.query = act.slice(8);
            void m.runSearch();
          });
          else if (act.startsWith('cpick:')) void import('$lib/catalog.svelte').then((m) => {
            const grid = m.catalog.query.trim() ? m.catalog.results : m.catalog.trending;
            const item = grid[Number(act.slice(6))];
            if (item) void m.pickTitle(item);
            else console.log(`[catalog-seq] cpick: no title ${act.slice(6)} of ${grid.length}`);
          });
          else if (act === 'clog') void import('$lib/catalog.svelte').then((m) => {
            const c = m.catalog;
            const grid = c.query.trim() ? c.results : c.trending;
            const p = c.picked;
            console.log(
              `[catalog-seq] open=${c.open} phase=${c.phase} error=${c.error ?? '-'} hasMeta=${c.hasMeta} hasIndexer=${c.hasIndexer} suppressed=${c.suppressed} ` +
                `trending=${c.trending.length} query=${JSON.stringify(c.query)} results=${c.results.length} ` +
                `grid=${grid.slice(0, 4).map((i) => `${i.kind}:${i.id}:${JSON.stringify(i.title)}(${i.year ?? '-'})${i.poster ? '+poster' : ''}`).join(' ')} poster0=${m.posterUrl(grid[0]?.poster ?? null) ?? '-'} ` +
                `picked=${p ? `${p.kind}:${p.id}:${JSON.stringify(p.title)}/${JSON.stringify(p.original_title)} seasons=[${p.seasons.join(' ')}] runtime=${p.runtime ?? '-'} genres=${JSON.stringify(p.genres)} overview=${p.overview.length}ch` : '-'} ` +
                `releasePhase=${c.releasePhase} releases=${c.releases.length} ` +
                // The rows' "Tracks", in list order: phase, and the audio count or the sentence.
                `tracks=${c.sortedReleases.map((r, i) => [i, c.tracks[m.releaseKey(r)]] as const).filter(([, v]) => v).map(([i, v]) => `${i}:${v!.phase}${v!.phase === 'ready' ? `(audio ${v!.result.audio.length}, subs ${v!.result.subtitles.length})` : v!.phase === 'failed' ? `(${v!.error})` : ''}`).join(' ') || '-'}`,
            );
          });
          else if (act.startsWith('link:')) void import('$lib/open.svelte').then((m) => m.submitLink(act.slice(5)));
          // home: back to the start screen, as its button goes (`backToStart`: the poster of the file at close).
          else if (act === 'home') void import('$lib/start-screen.svelte').then(async (m) => {
            const t0 = performance.now();
            await m.backToStart();
            console.log(`[glass] home took ${(performance.now() - t0).toFixed(0)} ms`);
          });
          else if (act.startsWith('tlog:')) void Promise.all([import('$lib/torrent.svelte'), import('$lib/player.svelte'), import('$host/mpv')]).then(([m, pl, p]) => {
            const t0 = performance.now();
            setInterval(async () => {
              const st = m.torrent.status;
              const info = m.torrent.info;
              const cache = await p.getProperty('demuxer-cache-duration', 'double').catch(() => null);
              const path = await p.getProperty('path', 'string').catch(() => null);
              const kb = (n: number | undefined) => ((n ?? 0) / 1024).toFixed(0);
              console.log(
                `[torrent-seq] +${((performance.now() - t0) / 1000).toFixed(1)}s resolving=${m.torrent.resolving} files=${info?.files.length ?? '-'} name=${info?.name ?? '-'} ` +
                  `state=${st?.state ?? '-'} peers=${st?.peers ?? '-'}/${st?.peers_seen ?? '-'} down=${kb(st?.down_bps)}KB/s file=${kb(st?.file_done)}/${kb(st?.file_size)}KB ` +
                  `bands=${m.torrent.buffered?.length ?? 0} path=${path ?? '-'} pos=${pl.player.timePos?.toFixed(1)} dur=${pl.player.duration?.toFixed(1)} paused=${pl.player.paused} cache=${typeof cache === 'number' ? cache.toFixed(1) : '-'}`,
              );
            }, Number(act.slice(5)) || 1000);
          });
          else if (act === 'mini') void import('$lib/window-prefs.svelte').then((w) => w.toggleMini());
          // crop:<none|auto|2.39|1.85|4:3>: the picture's crop, as the menu sets it.
          else if (act.startsWith('crop:')) void import('$lib/crop.svelte').then((m) => m.setCrop(act.slice(5) as never));
          // cmd:<name>|<arg>|...: an mpv command as the page sends one (`|` between the parts, since a path
          // and a filter graph have colons; `;` stands for a comma, which ends an action here).
          else if (act.startsWith('cmd:')) void import('$host/mpv').then((p) => {
            const [name, ...args] = act.slice(4).replaceAll(';', ',').split('|');
            return p.command(name, args);
          });
          // What floats by the bar: up / down (the bar up as under a resting pointer on it, and let
          // go, through the page's own idle state), osd:<text>, menu:<queue|chapter|cast|audio|sub>,
          // tip:<selector> (its tooltip), ctx:<0..1>:<0..1> (the context menu at that point of the
          // window), attr:<name>=<value> (an attribute of the root, as a theme or a layout switched live
          // would set it; no value removes it), fgeo (the boxes of everything that floats, the bar's
          // variables, mpv's subtitle line).
          else if (act === 'up') { c.chrome.tuning = false; c.chrome.oscHover = true; c.pokeUi(); }
          else if (act === 'down') { c.chrome.oscHover = false; c.chrome.uiVisible = false; }
          else if (act.startsWith('osd:')) void import('$lib/osd.svelte').then((m) => m.showOsd(act.slice(4), { progress: 0.7, sticky: true }));
          else if (act.startsWith('menu:')) void import('$lib/overlays.svelte').then((m) => m.toggleMenu(act.slice(5) as never));
          else if (act.startsWith('tip:')) document.querySelector(act.slice(4))?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
          // enter:<selector> / leave:<selector>: the pointer coming onto or off that element, as its own handlers hear
          // it, at any display scale (the host's fed pointer is placed with the display's real one); into:<selector>:
          // the element scrolled into the middle of its box.
          else if (act.startsWith('enter:') || act.startsWith('leave:')) document.querySelector(act.slice(6))?.dispatchEvent(new PointerEvent(act.startsWith('enter:') ? 'pointerenter' : 'pointerleave', { pointerType: 'mouse' }));
          else if (act.startsWith('into:')) document.querySelector(act.slice(5))?.scrollIntoView({ block: 'center' });
          // textprobe: a plate of sample lines over everything (the interface's faces, sizes and colours), the same
          // markup as the web page a browser is given to draw them, for comparing the two rasterizers.
          else if (act === 'textprobe') {
            const plate = document.createElement('div');
            plate.id = 'fp-textprobe';
            plate.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;padding:12px;background:#141416;width:520px;font-family:Onest,"Segoe UI Variable","Microsoft YaHei UI",sans-serif';
            const LINES: [number, number, string, string][] = [
              [12, 400, '#a1a1aa', 'Kept on this computer only. 0123456789'],
              [12.5, 400, '#f4f4f5', 'Click on the picture: pause and fullscreen'],
              [13, 400, '#f4f4f5', 'Нажатие на картинку: пауза и полный экран'],
              [14, 500, '#f4f4f5', 'Mouse wheel · Home screen · Auto-play'],
              [16, 600, '#ffffff', 'Two columns 18:52 / 52:10'],
              [20, 700, '#ffffff', 'Frame Player 2 Habits'],
              [13, 400, '#f4f4f5', '点击画面：暂停和全屏 鼠标滚轮'],
            ];
            for (const [size, weight, color, text] of LINES) {
              const line = document.createElement('div');
              line.style.cssText = `font-size:${size}px;font-weight:${weight};color:${color};line-height:${Math.round(size * 1.6)}px;white-space:nowrap`;
              line.textContent = text;
              plate.appendChild(line);
            }
            document.body.appendChild(plate);
          }
          else if (act.startsWith('ctx:')) {
            const [fx, fy] = act.slice(4).split(':').map(Number);
            document.querySelector('.player')?.dispatchEvent(new MouseEvent('contextmenu', { clientX: window.innerWidth * fx, clientY: window.innerHeight * fy, bubbles: true, cancelable: true }));
          }
          else if (act.startsWith('attr:')) {
            const [name, value] = act.slice(5).split('=');
            if (value) document.documentElement.setAttribute(name, value);
            else document.documentElement.removeAttribute(name);
          }
          // boxes:<selector>: the box of everything that matches, one line each.
          else if (act.startsWith('boxes:')) document.querySelectorAll(act.slice(6)).forEach((el) => {
            const b = el.getBoundingClientRect();
            console.log(`[glass] box t=${Math.round(Number(at))} ${(el.getAttribute('class') ?? el.tagName).replace(/ ?s(velte)?-\S+/g, '')} ${b.left.toFixed(1)} ${b.top.toFixed(1)} ${b.right.toFixed(1)} ${b.bottom.toFixed(1)} of ${window.innerWidth}x${window.innerHeight} | ${(el.textContent ?? '').trim().slice(0, 40)}`);
          });
          else if (act === 'fgeo') void import('$host/mpv').then(async (p) => {
            const tag = `fgeo${Math.round(Number(at))}`;
            const box = (name: string, el: Element | null | undefined) => {
              const b = el?.getBoundingClientRect();
              if (b && b.width > 0) console.log(`[glass] ${tag} ${name} ${b.left.toFixed(2)} ${b.top.toFixed(2)} ${b.width.toFixed(2)} ${b.height.toFixed(2)}`);
            };
            console.log(`[glass] ${tag} window ${window.innerWidth} ${window.innerHeight} idle ${c.chrome.idle ? 1 : 0}`);
            for (const s of ['.osc', '.seekwrap', '.controls', '.skipbtn', '.osd', '.osc .menu', '.tip', '.ctxmenu', '.stepbadge', '.minibtn', '.topbar', '.torchip', '.roomchip', '.roompanel', '.endscreen', '.endbody', '.endside.prev .endcard', '.replay', '.endside:not(.prev) .endcard', '.endactions', '.handle', '.loading-overlay .panel', '.hovertip'])
              box(s.replace(/[^a-z-]+/g, '_'), document.querySelector(s));
            const root = getComputedStyle(document.documentElement);
            console.log(`[glass] ${tag} vars ${['--bar-reach', '--bar-inset-x', '--top-reach'].map((v) => `${v}=${root.getPropertyValue(v).trim() || '-'}`).join(' ')}`);
            const props = await Promise.all(['sub-pos', 'osd-dimensions/mt', 'osd-dimensions/mb', 'osd-height'].map((k) => p.getProperty(k, 'double').catch(() => -1)));
            const line = await p.getProperty('user-data/sublines/main', 'string').catch(() => '');
            console.log(`[glass] ${tag} mpv sub-pos ${props[0]} mt ${props[1]} mb ${props[2]} osd-h ${props[3]} main ${line || '-'}`);
          });
          // bgeo: the control row, box by box: every button and its glyph, the volume bar, the clusters
          // and the bar's two edges, with the cursor and the corner radii each asks for (CSS px).
          else if (act === 'bgeo') {
            const tag = `bgeo${Math.round(Number(at))}`;
            const f = (n: number) => n.toFixed(2);
            const root = document.documentElement;
            console.log(`[glass] ${tag} window ${window.innerWidth} ${window.innerHeight} theme=${root.getAttribute('data-theme')} style=${root.getAttribute('data-bar-style')} transport=${root.getAttribute('data-transport')} density=${root.getAttribute('data-density')}`);
            const row = (name: string, el: Element | null) => {
              const b = el?.getBoundingClientRect();
              if (!el || !b || b.width <= 0) return;
              const g = el.querySelector('svg')?.getBoundingClientRect();
              const cs = getComputedStyle(el);
              console.log(`[glass] ${tag} ${name} box ${f(b.left)} ${f(b.top)} ${f(b.width)} ${f(b.height)} glyph ${g ? `${f(g.left)} ${f(g.top)} ${f(g.width)} ${f(g.height)}` : '-'} cursor ${cs.cursor} radius ${cs.borderTopLeftRadius}/${cs.borderTopRightRadius}/${cs.borderBottomRightRadius}/${cs.borderBottomLeftRadius} disabled ${(el as HTMLButtonElement).disabled ? 1 : 0}`);
            };
            for (const s of ['.osc', '.seekrow', '.seekwrap', '.seektrack', '.controls', '.cl-left', '.cl-center', '.cl-right', '.volumebar'])
              row(s.replace(/[^a-z-]+/g, ''), document.querySelector(`.osc${s === '.osc' ? '' : ` ${s}`}`));
            document.querySelectorAll('.osc .seekrow .time, .osc .seekrow button').forEach((el, i) => row(`time${i}`, el));
            document.querySelectorAll('.osc .controls button').forEach((el, i) =>
              row(`btn${i}:${(el.className || 'plain').toString().split(' ').filter((c) => !c.startsWith('svelte-') && !c.startsWith('s-')).join('.') || 'plain'}`, el));
          }
          // style:<selector>=<css>: an inline style on that element (a hover state's fill, which is the
          // engine's own state and cannot be asked for by an event); no css clears it.
          else if (act.startsWith('style:')) {
            const k = act.indexOf('=');
            const el = document.querySelector(act.slice(6, k)) as HTMLElement | null;
            if (el) el.style.cssText = act.slice(k + 1).replaceAll(';', ',').replaceAll('|', ';');
          }
          // css:<rules>: a stylesheet of those rules, replacing the last one this hook added (`;` for a
          // comma, `|` for a semicolon, as in `style:`).
          else if (act.startsWith('css:')) {
            let sheet = document.getElementById('fp-hook-css');
            if (!sheet) { sheet = document.createElement('style'); sheet.id = 'fp-hook-css'; document.head.appendChild(sheet); }
            sheet.textContent = act.slice(4).replaceAll(';', ',').replaceAll('|', ';');
          }
          // lang:<ru|en|zh>: the interface's language, as the settings' choice sets it.
          // scroll:<selector>=<px>: that element scrolled to that offset (`end` for its bottom).
          else if (act.startsWith('lang:')) void import('$lib/i18n.svelte').then((m) => m.setLocale(act.slice(5) as never));
          else if (act.startsWith('scroll:')) {
            const k = act.lastIndexOf('=');
            const el = document.querySelector(act.slice(7, k)) as HTMLElement | null;
            // `x<px>`: sideways (scrollLeft).
            if (el && act[k + 1] === 'x') el.scrollLeft = Number(act.slice(k + 2));
            else if (el) el.scrollTop = act.slice(k + 1) === 'end' ? el.scrollHeight : Number(act.slice(k + 1));
            console.log(`[glass] scroll ${act.slice(7, k)} top ${el?.scrollTop} of ${el?.scrollHeight} client ${el?.clientHeight}`);
          }
          // input:<selector>=<value>: a range or text control set to that value, as a drag or typing sets it.
          else if (act.startsWith('input:')) {
            const k = act.lastIndexOf('=');
            const el = document.querySelector(act.slice(6, k)) as HTMLInputElement | null;
            if (el) { el.value = act.slice(k + 1); el.dispatchEvent(new Event('input', { bubbles: true })); }
          }
          // focus:<selector> / blur: the keyboard's focus put on that element, or taken off whatever has it.
          // keyon:<selector>=<code>: a key press on that element, as the focused one takes it.
          else if (act.startsWith('focus:')) (document.querySelector(act.slice(6)) as HTMLElement | null)?.focus();
          else if (act === 'blur') (document.activeElement as HTMLElement | null)?.blur();
          else if (act.startsWith('keyon:')) {
            const k = act.lastIndexOf('=');
            document.querySelector(act.slice(6, k))?.dispatchEvent(new KeyboardEvent('keydown', { code: act.slice(k + 1), key: act.slice(k + 1), bubbles: true, cancelable: true }));
          }
          // walk[:<selector>]: the keyboard's way through a surface (a dialog, a menu, the context menu, whichever is
          // on top; a panel by its selector): every control it stops at in order, each focused in turn, with
          // whether it took the focus, whether the ring is drawn for it and whether it is inside the window.
          else if (act === 'walk' || act.startsWith('walk:')) void (async () => {
            const named = act.slice(5);
            const tops = [...document.querySelectorAll(named || '.settings, .ctxmenu, .menu, .roompanel')];
            const top = tops[tops.length - 1];
            if (!top) return console.log('[glass] walk none');
            const inside = top.contains(document.activeElement);
            const stops = [...top.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex="0"]')]
              .filter((el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
            console.log(`[glass] walk ${(top.className || '').toString().split(' ')[0]} role ${top.getAttribute('role') ?? '-'} label [${top.getAttribute('aria-label') ?? '-'}] focus-inside ${inside ? 1 : 0} stops ${stops.length}`);
            for (const [i, el] of stops.entries()) {
              el.focus();
              await new Promise((r) => requestAnimationFrame(() => r(0)));
              const b = el.getBoundingClientRect();
              const name = el.getAttribute('aria-label') || (el.textContent ?? '').trim().replace(/\s+/g, ' ') || el.getAttribute('placeholder') || '-';
              console.log(`[glass] walk ${i} ${el.tagName.toLowerCase()} [${name.slice(0, 40)}] took ${document.activeElement === el ? 1 : 0} ring ${el.matches(':focus-visible') ? 1 : 0} seen ${b.top >= 0 && b.bottom <= innerHeight + 1 && b.left >= 0 && b.right <= innerWidth + 1 ? 1 : 0}`);
            }
            // The last stop and Tab: where a dialog's own loop puts the focus.
            stops[stops.length - 1]?.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', key: 'Tab', bubbles: true, cancelable: true }));
            console.log(`[glass] walk tab-from-last ${document.activeElement === stops[0] ? 'first' : document.activeElement === stops[stops.length - 1] ? 'last' : 'elsewhere'}`);
          })();
          // vgeo: the volume control of the bar, in the row or as its popup: the boxes, the level as the
          // control draws it and as the player has it, what the popup is doing, and everything it could
          // lie over or under.
          else if (act === 'vgeo') void import('$lib/player.svelte').then((pl) => {
            const tag = `vgeo${Math.round(Number(at))}`;
            const f = (n: number) => n.toFixed(1);
            const q = (s: string) => document.querySelector(s);
            const box = (el: Element | null) => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? `${f(b.left)} ${f(b.top)} ${f(b.width)} ${f(b.height)}` : '-'; };
            const pop = q('.osc .volpop'), slider = q('.osc .volslider'), vol = q('.osc .vol');
            const root = document.documentElement;
            const active = document.activeElement;
            console.log(`[glass] ${tag} window ${innerWidth} ${innerHeight} style=${root.getAttribute('data-bar-style')} theme=${root.getAttribute('data-theme')} transport=${root.getAttribute('data-transport')} density=${root.getAttribute('data-density')} onboarding=${root.hasAttribute('data-onboarding') ? 1 : 0} lang=${root.lang}`);
            console.log(`[glass] ${tag} control ${q('.osc .volumebar') ? 'row' : q('.osc .cl-left.vol-popped') ? 'popup' : '-'} popup ${pop ? (pop.classList.contains('closing') ? 'closing' : 'open') : 'away'} expanded ${vol?.getAttribute('aria-expanded') ?? '-'} tip-on-button ${vol?.hasAttribute('data-tip') ? 1 : 0} now ${slider?.getAttribute('aria-valuenow') ?? (q('.osc .volumebar') as HTMLInputElement | null)?.value ?? '-'} label [${slider?.getAttribute('aria-label') ?? q('.osc .volumebar')?.getAttribute('aria-label') ?? '-'}] volume ${pl.player.volume} muted ${pl.player.muted ? 1 : 0} focus ${active && active !== document.body ? (active.className || active.tagName).toString().split(' ')[0] : '-'} idle ${c.chrome.idle ? 1 : 0} osc-hover ${c.chrome.oscHover ? 1 : 0}`);
            for (const [name, s] of [['osc', '.osc'], ['row', '.osc .controls'], ['left', '.osc .cl-left'], ['centre', '.osc .cl-center'], ['right', '.osc .cl-right'], ['vol', '.osc .vol'], ['bar', '.osc .volumebar'], ['pop', '.osc .volpop'], ['plate', '.osc .volplate'], ['slider', '.osc .volslider'], ['track', '.osc .voltrack'], ['fill', '.osc .volfill'], ['knob', '.osc .volknob'], ['seek', '.osc .seekwrap'], ['time0', '.osc .seekrow .time'], ['hovertip', '.hovertip:not(.closed)'], ['tip', '.tip'], ['osd', '.osd'], ['menu', '.osc .menu'], ['skip', '.skipbtn'], ['step', '.stepbadge'], ['topbar', '.topbar'], ['panel', '.onb-panel']])
              if (q(s)) console.log(`[glass] ${tag} box ${name} ${box(q(s))}`);
            const plate = q('.osc .volplate');
            if (plate) console.log(`[glass] ${tag} plate-style opacity ${getComputedStyle(pop!).opacity} bg ${getComputedStyle(plate).backgroundColor} tip-text [${q('.tip')?.textContent ?? '-'}]`);
          });
          // forms: every form control in the document, one line each: its box and the computed values a default
          // stylesheet of the engine's can change (Skathi styles controls by default since 0.10), for comparing
          // two runs. A hidden control (no box) is listed too, by its style alone.
          else if (act === 'forms') {
            const tag = `forms${Math.round(Number(at))}`;
            const f = (n: number) => n.toFixed(2);
            const all = document.querySelectorAll('button, input, select, textarea');
            console.log(`[glass] ${tag} window ${window.innerWidth} ${window.innerHeight} controls ${all.length}`);
            all.forEach((el, i) => {
              const b = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              const cls = (el.className || '').toString().split(' ').filter((c) => c && !c.startsWith('svelte-') && !c.startsWith('s-')).join('.');
              const type = el.getAttribute('type');
              const id = `${el.tagName.toLowerCase()}${type ? `[${type}]` : ''}${cls ? `.${cls}` : ''}${(el as HTMLButtonElement).disabled ? ':disabled' : ''}`;
              console.log(
                `[glass] ${tag} ${String(i).padStart(3, '0')} ${id} box ${b.width > 0 ? `${f(b.left)} ${f(b.top)} ${f(b.width)} ${f(b.height)}` : '-'}` +
                  ` pad ${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}` +
                  ` border ${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor} radius ${cs.borderTopLeftRadius}` +
                  ` bg ${cs.backgroundColor} color ${cs.color} font ${cs.fontSize} ${cs.fontWeight} [${cs.fontFamily}] lh ${cs.lineHeight}` +
                  ` align ${cs.textAlign} sizing ${cs.boxSizing} outline ${cs.outlineWidth} ${cs.outlineStyle}`,
              );
            });
          }
          // audiolog: the audio screen and the queue as they stand: whether the screen is up, its cover's
          // size as the page decoded it (0x0 for none), the tags, and the queue's file names in order.
          else if (act === 'audiolog') void Promise.all([import('$lib/audio-screen.svelte'), import('$lib/playlist.svelte')]).then(([a, q]) => {
            const img = document.querySelector('.audio-screen img') as HTMLImageElement | null;
            const s = a.audioScreen;
            console.log(`[glass] audio on ${s.on} cover ${img?.naturalWidth ?? 0}x${img?.naturalHeight ?? 0} artist ${s.tags.artist ?? '-'} album ${s.tags.album ?? '-'} queue ${q.playlist.entries.map((e) => e.path.split('/').pop()).join(',') || '-'}`);
          });
          // calls: every command the page has sent to the host so far, with how many times (for comparing two runs).
          else if (act === 'calls') console.log(`[glass] calls ${JSON.stringify(Object.fromEntries(Object.entries(calls).sort(([a], [b]) => a.localeCompare(b))))}`);
          // ctime: how long each function held the page's thread since the last `ctime` (count, sum and
          // longest, ms), then cleared, so two of them bracket a window (`upscale:apple`, `upscale:off`).
          else if (act === 'ctime') {
            const held = Object.entries(callWindow).sort(([a], [b]) => a.localeCompare(b))
              .map(([id, c]) => `${id}=${c.n}/${c.total.toFixed(1)}/${c.max.toFixed(1)}`);
            console.log(`[glass] ctime at=${Date.now()} ${held.join(' ')}`);
            for (const id of Object.keys(callWindow)) delete callWindow[id];
          }
          else if (act === 'geo') {
            const box = (name: string, el: Element | null | undefined) => {
              const b = el?.getBoundingClientRect();
              if (b && b.width > 0) console.log(`[glass] geo ${name} ${b.left.toFixed(2)} ${b.top.toFixed(2)} ${b.width.toFixed(2)} ${b.height.toFixed(2)}`);
            };
            console.log(`[glass] geo window ${window.innerWidth} ${window.innerHeight} dpr ${window.devicePixelRatio}`);
            for (const s of ['.osc', '.seekwrap', '.seektrack', '.seekfill', '.seekknob', '.abregion', '.seekbuffered', '.hovertip', '.hovertip .thumbwrap', '.tiptext', '.tiptext > span:not(.hover-chapter)', '.hover-chapter', '.seekrow .time:first-child', '.seekrow .time-toggle'])
              box(s.replace(/[^a-z-]+/g, '_'), document.querySelector(s));
            document.querySelectorAll('.chapmark').forEach((el, i) => box(`chapmark${i}`, el));
            document.querySelectorAll('.seekpiece').forEach((el, i) => box(`seekpiece${String(i).padStart(3, '0')}`, el));
          }
          console.log(`[glass] seq ${act} t=${mpv.glassMs().toFixed(1)}`);
        }, Number(at));
      }
    });
  }
}
