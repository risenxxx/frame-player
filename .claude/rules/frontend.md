---
paths:
  - "src/routes/**"
  - "src/lib/keys.svelte.ts"
  - "src/lib/i18n.svelte.ts"
  - "src/lib/i18n/**"
  - "src/lib/input.svelte.ts"
  - "src/lib/wheel.ts"
  - "src/lib/latest.ts"
  - "src/lib/dom.ts"
  - "src/lib/format.ts"
  - "src/lib/platform.ts"
  - "src/lib/units.ts"
  - "src/**/*.test.ts"
  - "src/lib/test-setup.ts"
  - "vitest.config.ts"
  - "scripts/check-*.mjs"
  - "scripts/css-orphans.mjs"
  - "src-skathi/app/src/routes/**"
  - "src-skathi/app/src/lib/keys.svelte.ts"
  - "src-skathi/app/src/lib/i18n.svelte.ts"
  - "src-skathi/app/src/lib/i18n/**"
  - "src-skathi/app/src/lib/input.svelte.ts"
  - "src-skathi/app/src/lib/wheel.ts"
  - "src-skathi/app/src/lib/latest.ts"
  - "src-skathi/app/src/lib/dom.ts"
  - "src-skathi/app/src/lib/format.ts"
  - "src-skathi/app/src/lib/platform.ts"
  - "src-skathi/app/src/lib/units.ts"
  - "src-skathi/app/src/**/*.test.ts"
  - "src-skathi/app/src/lib/test-setup.ts"
  - "src-skathi/app/vitest.config.ts"
  - "src-skathi/app/tsconfig.json"
---

# frontend — the short form

The short form of [`docs/rules/frontend.md`](../../docs/rules/frontend.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** State, the dependency direction, hotkeys and localisation hold for both pages. Each page has its own dictionaries and its own tests: a key added to version 2 goes into `src-skathi/app/src/lib/i18n/`, and the landing page's mocks are held to version 1's. The gates are two runs — `bun run gates` at the root (version 1) and in `src-skathi/app` (version 2). Version 2's tests mock the host layer where version 1's mock Tauri: `vi.mock('$host/mpv', async (orig) => ({ ...(await orig()), command: … }))`, one module of `src-skathi/app/src/host` at a time, and its `vitest.config.ts` resolves the host's native modules to `host/native-absent.ts`, so an unmocked call answers what a host with nothing on disk would. The paths in the tables below are version 1's; version 2's file has the same name under `src-skathi/app/src/`. A change made in one page is not made in the other by itself (`CLAUDE.md`, "Two generations").

**Version 2, the wheel: the same rules, two inputs of Skathi's own.** The wheel's direction and the viewer's per-axis reverse and sensitivity are version 1's (`wheel.ts`, `seekSteps.wheelPrefs`; sensitivity leaves the notch seek to its own step, and a Shift-held vertical wheel takes the vertical settings). Two things differ under Skathi. **It passes WebKit's `webkitDirectionInvertedFromDevice` through on macOS since the pin `44b05b55`** ([argon-chat/skathi#231](https://github.com/argon-chat/skathi/issues/231)): an own property of each dispatched `wheel`, momentum included, absent on Windows; `systemInverted` reads it and falls back to `IS_MAC` only for an event without it (one the page makes, or a pin before it), so a Mac's wheel follows the hand with natural scrolling on or off, a mouse and a trackpad each by its own flag, and the macOS reverse hint names only a utility that reverses the deltas. Not seen on screen yet (no synthetic input). A pinch's synthesized Ctrl+wheel reports `false`; the zoom reads no flag. Version 1 measured the field on a MacBook's built-in trackpad under macOS 26: without a scroll utility it agrees with the deltas on both axes, natural scrolling on and off; Scroll Reverser reverses the deltas and leaves the flag as the system set it, which only the reverse switches can answer. **On Windows it hands Shift+wheel over sideways** — `deltaX`, `deltaY` 0, with the vertical sign (gpui's `handle_mouse_wheel_msg` swaps the axes when Shift is down) — where Chromium keeps `deltaY`; `unshiftSideways` puts it back before `WheelGesture` sees it, so Shift+wheel is still "the other one" (a notch seek, or the volume in seek mode) rather than a scrub. A tilt wheel or a touchpad's sideways swipe with Shift held there is taken as Shift+wheel too: Shift turns every wheel event sideways, so the event cannot tell them apart. A Mac's sideways Shift is the system's and stays a scrub, as in version 1.

**Version 2, localisation: a short text breaks where a reader would.** In the short texts of the interface (titles, subtitles and hints of onboarding, the home screen in its empty, first-run and history-off states, the drop hint, the badge, the room's entry, the end screen, notes, and settings hints of one or two lines) a second sentence that would leave one or two of its words on the line above starts a line of its own, and no line ends a paragraph with one or two lone words of a sentence. Skathi has no `text-wrap: balance` (the sk-css catalog does not have it), so it is said in the dictionary, with two tools only: a line break (`\n`) between two sentences, drawn by an element with `white-space: pre-line` and by no other (a break inside a sentence is not used), and a no-break space (`\u00a0`) between the words that must not part where an orphan would form at the widths that occur — the last two or three words of a sentence, and a path like «{settings}» → «{tab}», which is one unit. Chinese is broken by characters, so there a shorter wording is the tool. Each language is looked at in captures at the sizes the text is drawn at. `lib/line-breaks.test.ts` holds the keys it was applied to: no word alone after a break, a break only after a sentence, a break only in a string listed with its `pre-line` element.

## Modules

| Path | What lives there |
|---|---|
| `src/routes/+page.svelte` | The shell, and nothing else: the `<main>` root with its classes and event handlers, the standing effects started in the order that matters (each an `initX()` call where its effect used to be declared — `initVideoReady` first, `onMount(boot)`, then `initWindowTitle` and the rest), and the components it composes. Start-up and teardown are `boot.ts` (`boot`/`shutdown`, the old `onMount`/`onDestroy` bodies in their original order); the mpv → UI bridge is `bridge.svelte.ts`; the start screen and the title are `start-screen.svelte.ts` and `title.svelte.ts`; the dialog stack, the control bar and two window controls are `Dialogs`, `Osc`, `ResizeEdges` and `MiniButton` |
| `src/lib/input.svelte.ts`, `overlays.svelte.ts` | Everything the viewer does with a key, a wheel or a pointer, and what is on top of the video. `input` decides *which* thing was asked for; who answers it is `playback`'s (see the row below), which is why this file no longer spells the casting rule out — the one branch it keeps is the click, where the two transports want genuinely different gestures rather than the same gesture aimed elsewhere. `overlays` is the surface stack: at most one OSC menu, and Escape unwinding innermost first. Its existence is what lets `input` take **no hooks from the page at all** — everything that reacts to an overlay was reaching for a different variable before |
| `src/lib/thumbs.svelte.ts`, `zoom.svelte.ts`, `zoom-step.ts`, `screenshot.ts`, `osd.svelte.ts`, `format.ts`, `platform.ts` | Hover thumbnails; zoom/pan maths, and how far one Ctrl+wheel event zooms (a pinch by what the fingers did, a notch by a step — pure, tested); frame export; the OSD popup; pure formatting helpers; `IS_MAC` |
| `src/lib/latest.ts` | "Only the newest attempt may write." A counter behind `latest()` → `begin()` → `run.stale`, guarding the six places where a read outlives what it was about — the track and chapter lists, the queue read, the recents rail, the UPnP probe and the torrent poll. **Clearing a timer does nothing about this**: a promise already in flight resolves regardless, and a slower earlier attempt then lands last and overwrites the newer answer, permanently, since nothing is left to correct it. It had been hand-written in all six, and what a copy loses is never the counter — it is a check after the *second* await, which is why the shape makes each check one word |
| `src/lib/i18n.svelte.ts`, `src/lib/i18n/{ru,en,zh}.ts` | `t()`, `joinList()`, `locale()`/`setLocale()`, and the dictionaries one module per language beside it; `ru.ts` defines the key set and `en`/`zh` are `satisfies Record<MessageKey, string>`, so a missing English or Chinese string is a type error. TypeScript rather than JSON for exactly that. The site reads them as text (`site/src/i18n/app.ts`), one file per language. The Chinese follows [docs/zh-glossary.md](../../docs/zh-glossary.md) |
| `src/lib/keys.svelte.ts` | The hotkey table: `ACTIONS` (61 rows, per-platform defaults, `noRepeat`/`quiet`), chord normalization and labels, the localStorage overrides, and `hint()`/`hintPair()` that every tooltip and menu row reads |

## Rules

- **The player's wheel gestures stop at the edge of any floating surface.** Vertical is volume and horizontal is a scrub — or, with the wheel set to seek, vertical is a seek of the viewer's seconds per notch and Shift+wheel the volume (casting ignores the setting: the TV gets volume only); the decision is the pure `WheelGesture` in `wheel.ts`, tested — and **a mouse has no horizontal axis, so Shift+wheel is remapped to one**, because neither engine delivers it as one: both report Shift+wheel as `deltaY` with `shiftKey` set and do the swap further down their own scrolling code, which never runs over the video since nothing there scrolls. The direction is the browsers' own (down becomes right, hence forward) and therefore needs no platform branch, unlike a real `deltaX`, whose sign macOS has already flipped; the remap is skipped whenever the event brings a horizontal delta of its own, since a tilt wheel, a Windows precision touchpad and a mac trackpad are all already right and Shift gets held over those too. Pressing or releasing Shift mid-gesture re-decides the locked axis at once rather than waiting out `WHEEL_AXIS_RESET_MS`, dropping both accumulators so a part-collected second of scrub does not land as volume. **Over a control the wheel means that control, whatever the setting**: over the seekbar (`.seekwrap`, the hover preview with it) it seeks, over the volume slider it is the volume — `wheelModeAt` in `onWheel` picks the mode by target, and the gesture re-decides its channel when the mode changes under it, as it does for Shift, so a wheel that started over the video and reached the bar does not stay volume for the rest of the gesture. **The wheel is the playback speed over the bar's speed control, or anywhere with the modifier the viewer chose** (`seekSteps.speedMod`: off, Alt, Ctrl+Shift; Alt by default) — checked in `onWheel` *before* the Ctrl branch, since Ctrl+Shift would otherwise be the zoom, one rung of `SPEED_LADDER` per notch through `SpeedWheel` (wheel.ts, tested), reading the larger axis because a Shift-held mouse wheel arrives sideways on macOS. A wheel over the video is right and over a list wrong — scrolling the queue was changing the volume. The rule lives once in `onWheel` (`WHEEL_SURFACES`, matched with `closest`), not as a `stopPropagation` per surface: that list is invisible until the one surface missing from it is found by hand, which is how the queue, the chapter list and the context menu all ended up missing. Ctrl+wheel still calls `preventDefault` everywhere, surface or not — without it the webview zooms the whole UI and there is no way back.
- **A `$derived` re-evaluates the moment it is read again, not at the end of the tick.** So an event handler must read the derived object it is acting on *once*, before it touches anything that derived depends on. → [frontend](../../docs/rules/frontend.md)
- **State lives in `.svelte.ts` modules, not in a store library.** Runes work outside components, so a module exporting a class instance with `$state` fields *is* the store — with per-field reactivity a subscription-based store … → [frontend](../../docs/rules/frontend.md)
- **Splitting further.** The page went from 11 727 lines to ~500 across twenty-four components and twenty-two `.svelte.ts` modules, and four silent traps came out of it: a CSS rule whose markup moved, scoped `@keyframes`, a state written as an ancestor, and the cascade order changing with the file. → [frontend](../../docs/rules/frontend.md)
- **A hotkey is a row in a table, and three things move with it.** `ACTIONS` in [keys.svelte.ts](../../src/lib/keys.svelte.ts) is the only place a default binding is written; `onKeydown` normalizes the event to a chord … → [frontend](../../docs/rules/frontend.md)
- **Tests cover the pure end of the codebase, and the choice of what to cover is the point.** `vitest.config.ts` is separate from the app's Vite config because `sveltekit()` brings routing and the `$app/*` virtuals with it; the … → [frontend](../../docs/rules/frontend.md)
- **A key that is not bound to anything does not raise the controls.** Only a bound action that is not `quiet`, and Escape (whose closing something is told by the bar coming back), call `pokeUi` from `onKeydown`; a modifier on its own and every unbound key used to, so Ctrl, Alt or Shift pressed on the way to a chord put the bars over the picture for nothing.

