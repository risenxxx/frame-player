# Roadmap: version 2

What version 2 is, what has been decided for it, and the work it is meant to
carry. [ROADMAP.md](ROADMAP.md) remains the roadmap of the player that ships
today. This file covers the move to a native interface and the features that
only make sense once that move is made.

Items are numbered **V2-n**. The numbers are stable for the same reason as in
`ROADMAP.md`: comments and documents refer to them. Each item says where it
stands:

- **decided**: settled, and the work starts from it;
- **planned**: wanted, with the shape known;
- **to measure**: depends on a number nobody has yet;
- **considered**: an idea, not a commitment;
- **done**: built; what is left is checking it on screen, said in the item.

The measure is the same as for version 1: **value ÷ effort against what a
viewer actually does**. A theme or a glass panel earns its place by being what
a viewer looks at for hours, not by being on another player's feature list.

## What version 2 is

The interface moves from a transparent web view over a native video window
([architecture.md](architecture.md)) to [Skathi](https://github.com/argon-chat/skathi).
Skathi draws the interface itself from TypeScript, HTML and CSS, and places the
video under the page through its `<sk-layer>` element: mpv draws at the window's
size into a layer of its own, and the page's backdrop effects are handed copies
of its frames. `<sk-surface>`, a GPU texture given to the page, was the first
route and is kept only for measurements (`.claude/rules/v2-host.md`).

The video then stops being a hole in the page and becomes part of the scene.
Several limits of version 1 go away with that, including the one behind V2-5:
in version 1 the interface cannot blur or refract the video, because the web
view has nothing underneath it to read (see the comment on `.osd` in
`Osd.svelte`).

## Decided

### V2-1. Skathi, with mpv rendering into a shared texture (decided)

The renderer is gpu-next through the render API on both platforms: D3D11 on
Windows, and a Vulkan render API of our own on macOS. The reasons, the
measurements and the synchronisation rules are in
[native-frames.md](native-frames.md), "Decided for version 2". This file does
not repeat them. Decided there since: on macOS the window takes its drawables
through `NextDrawable`. The picture reaches the screen through
Skathi's `<sk-layer>` (decided 2026-12-08, `.claude/rules/v2-host.md`); the
lighter mpv render set is still open there (recommended, not decided). How version 2 ships first,
as a beta beside version 1, is [v2-beta-release.md](v2-beta-release.md).

### V2-2. Installing and updating through Velopack (decided)

Velopack replaces the Tauri updater and the NSIS installer. Skathi leaves this
part to the application ("your exe is yours to package, sign and update", its
embedding guide), so leaving Tauri means rebuilding it in any case. V2-9
depends on Velopack only for a first-run signal, and does not rely even on that
(see there). Today's chain is in [distribution.md](distribution.md). What
follows was read in Velopack's source (November 2026) unless it says measured.

**What it retires.** `update.rs`, `pack-windows-update.ps1` and
`installer-hooks.nsh`, about 1 900 lines. With them go the rules that exist only
because of the in-place swap: the `*.fp-old` rename, "an update may not add a
path", and the NSIS fallback whose code never returns. Velopack replaces the
installation's `current/` directory as a whole and deals with locked files
itself. `webview2.rs` goes with Tauri, since Skathi draws with its own
renderer.

**What it gives.** Delta packages (up to 10 deltas by default before it falls
back to a full package), channels, an update downloaded in the background and
applied on exit or on "Restart", and a portable zip, built by the same
`vpk pack`, that updates itself. The Rust SDK (the `velopack` crate) is called
from our own `main`, which is where Skathi's embedding puts us anyway.

**What the installer looks like (Windows).** There is no wizard. `Setup.exe`
shows a borderless, topmost, DPI-aware window with our image, then starts the
player. The image is a PNG or an animated GIF; alpha is honoured, so the window
can take the logo's shape. A 12 px progress bar in a colour we choose runs
along its bottom edge. Without an image Setup falls back to a plain system
progress dialog, so the image is not optional. Whatever a wizard would ask
belongs to V2-9.

**No folder choice.** Setup installs to `%LocalAppData%\<id>` and has no
directory page. `--installto <dir>` (with `--silent`) exists only on the
command line, for scripted deployment. That is deliberate: a folder the user
can write is what lets updates apply without elevation. Version 1's NSIS wizard
has a directory page, so this is a loss for whoever used it. **The answer is
the portable zip as a second, equal download**, which is what "my own folder"
usually means (as a portable copy with its data beside it: V2-29). A bootstrapper of our
own with a folder picker was rejected:

- it is a second executable to sign and maintain;
- its progress could only be faked, because a silent Setup reports none;
- a folder outside the user's reach (`Program Files`) would break silent
  updates.

**macOS.** `vpk pack` puts `UpdateMac` inside `Contents/MacOS`, and Velopack
treats every `.app` as portable. A bundle dragged out of the disk image
therefore updates itself. The `dmgbuild` disk image stays the first download,
and Velopack's `.pkg` (skipped with `--noInst`) is not needed. A `.pkg` would
also need a Developer ID **Installer** certificate on top of the Application
one. For signing:

- `--signDisableDeep` signs only `UpdateMac` and the bundle. That fits today's
  chain, where `macos-sign.sh` signs the libraries first.
- Notarisation goes through a `notarytool` keychain profile
  (`--notaryProfile`), so CI has to store the existing API key in a profile
  first.

Still to run: an update of a bundle in `/Applications` from a standard
(non-admin) account.

**The update key.** Velopack checks each downloaded package's size, then its
SHA-256 from the release feed, falling back to SHA-1 only when the feed has no
SHA-256 (`manager.rs` in the 1.2.161 crate). It fetches the feed over HTTPS and
verifies no signature.
Today's Tauri updater checks a minisign signature, so moving as-is is a step
down: whoever controls the bucket or the CDN would control every installed
player. Version 2 signs the feed with an ed25519 key and verifies it before
Velopack reads it. The private key is a CI secret **and** has an encrypted
offline backup. Today's key exists only as a CI secret, and losing it would
strand every installed player; version 2 does not repeat that. The same key
signs the version 1 beta offer and the beta's status file
([v2-beta-release.md](v2-beta-release.md)).

**Windows signing** is unchanged and still missing. Setup is unsigned, so
SmartScreen says "Unknown publisher" however good the splash looks. The
candidates:

- SignPath Foundation: free for open-source projects, signs from CI;
- Azure Artifact Signing: not available to individuals in every country.

`vpk pack` signs Setup, `Update.exe` and our binaries through a signing
command we give it.

**Moving version 1 installations.** The last Tauri release is a bridge. It runs
one staged, restartable cutover with a journal, described step by step in
[v2-beta-release.md](v2-beta-release.md), "The cutover". The order matters,
because version 1's uninstaller deletes `.portable`, can unregister the shell
handler, and removes `.data` when its "delete app data" box is set
(`installer-hooks.nsh`, `NSIS_HOOK_PREUNINSTALL`):

- preflight: classify the copy, validate the target, and download and verify
  (SHA-256 from signed metadata) both version 2 and version 1's own installer,
  for rollback;
- move `.data`, `.portable` and any user files out of the uninstaller's reach;
- retire NSIS **before** anything is installed in its place. A default
  installation goes to Velopack's `%LocalAppData%\FramePlayer`, and a copy in a
  folder the viewer chose goes to a sibling `FramePlayer` on the same drive,
  so NSIS's folder is never reused. A portable copy is reinstalled in its own
  folder, which is empty by then;
- install version 2 and put the moved files back;
- move the file associations only after version 2 has started and confirmed
  its data;
- settings move through V2-3's migration, run from Skathi's `prepare_data_dir`.

**Distribution.** A winget manifest from CI (`wingetcreate`). The Homebrew tap
stays as it is.

**Not done:**

- **A second update channel for the interface alone.** Skathi allows replacing
  `app.skpk` beside the executable, but Velopack's deltas already make an
  interface-only release small, and two channels would mean two version
  numbers.
- **MSIX and the Store**, for the reason in
  [distribution.md](distribution.md): a packaged application's file system is
  virtualised.

## Foundation

These carry no feature a viewer would name, but V2-5 to V2-9 are built on them.
They are cheapest done first, while there is little code to convert.

### V2-3. Settings in layers (planned)

Every setting resolves through three layers:

```
built-in default  <  preset (V2-7)  <  the viewer's own choice
```

Each setting also knows which layer its value came from. The hotkeys already
work this way: `keys.svelte.ts` stores only the viewer's overrides on top of
the defaults. Version 2 extends that to every setting. It gives four things:

- "reset this setting";
- "changed from the preset" marks in the settings sheet;
- switching a preset that keeps the viewer's own changes;
- a migration from version 1 that keeps only what the viewer actually changed.

**Storage must not be the web view's `localStorage`.** That limit is already
the "Durable storage beyond the webview" item in `ROADMAP.md`, and Skathi
removes the reason it existed. Settings go to a file owned by the application,
in a format with a version field, so V2-9 and future migrations have something
to read.

### V2-4. Design tokens from the first component (planned)

Version 1 has **614 colour literals in 53 files** and almost no custom
properties. A theme cannot be added to that without touching every surface. So
version 2 starts with tokens:

- **Colour**: surfaces, text levels, accent, danger, the seek bar's parts.
- **Material**: per surface: solid, frost or glass (V2-5).
- **Shape**: radii, with `corner-shape: squircle` where Skathi supports it.
- **Elevation and motion**: shadows, durations, easings.

Skathi supports what this needs: `var()`, `@property`, `@media`,
`prefers-color-scheme` and `light-dark()`, all updating live. A gate in the
spirit of `css-orphans` should reject a colour literal outside the token
files. Otherwise the 614 come back one at a time.

## Appearance

### V2-5. Themes: Classic and Glass (done)

**Where it stands (2026-12-09):** built. Three looks (Glass, Matte, Minimal, `appearance.svelte.ts`) on the same
components, the accent chosen by the viewer (`AccentPicker.svelte`), and the choice in onboarding (V2-9) and in
Settings → Appearance. What follows is the plan it was built from.

Two built-in themes on the same components. A theme is a set of token values
plus a material per surface. It is not a second layout.

- **Classic**: built as the theme named **Minimal** (`appearance.svelte.ts`: Glass, Matte, Minimal). The
  "refined Classic" of this plan is not a separate piece of work (the owner, 2026-12-07).
- **Glass**: Liquid Glass-style panels (V2-6). It is the macOS default
  **only if** V2-6's measurements allow it; Classic is the default everywhere
  else.
- **An accent colour** chosen by the viewer, in both themes.

There is no light variant (the owner, 2026-12-07). Themes written by viewers are under "Considered".

### V2-6. The glass material (to measure)

What Skathi offers, read in its source (0.4.x, November 2026):

- **Frost through plain CSS.** `backdrop-filter: blur()` works; `saturate()`
  and the other filter functions do not. There are gradients, `box-shadow` with
  `inset`, and continuous corners. That is enough for a frosted panel.
- **Refraction through a shader.** Skathi's `--shading` property applies an
  effect written in Slang, compiled to Metal, HLSL and WGSL. An effect marked
  `[SkBackdrop]` can sample the backdrop anywhere in the window
  (`backdropAt(uv)`), and it gets the signed distance to the element's rounded
  rectangle, whose gradient is the rim's normal.
- **A working starting point.** Skathi's Showcase template has a `lens.slang`
  described as "liquid glass": refraction at the rim, slight magnification in
  the middle, chromatic dispersion, a specular highlight. Skathi's devtools
  tune it live.
- **The backdrop includes the video.** Under `<sk-layer>` the host hands
  Skathi copies of mpv's frames while a backdrop reads them, and Skathi writes
  them into the page before the panels (`src-skathi/KNOWN-ISSUES.md`, the glass
  bar's black flash, has the mechanism and its first-frame catch).
- **It is an imitation, not the system material.** Skathi has no
  `NSGlassEffectView`. Its only native window material on macOS is a
  behind-window `NSVisualEffectView`. How the glass behaves is ours to tune,
  not Apple's.

**The cost is the open question.** A frame with any backdrop effect is rendered
into an intermediate texture and copied to the drawable. A `--shading` backdrop
effect snapshots **the whole window**, not the region under the element. With
video underneath, that happens on every video frame while the panels are
shown, which can mean 4K at 120 Hz on a laptop. The controls hide during
playback and the glass then costs nothing, so the expensive case is exactly
the one a viewer is interacting with.

**Before Glass can be a default, measure** on both platforms, with a panel using
`lens.slang` over a playing video:

1. that the glass refracts the video at all;
2. GPU time per frame, panels shown against hidden;
3. cadence, by the method in [native-frames.md](native-frames.md), "Frame
   pacing", at 1080p24 and 2160p at the display's full refresh rate;
4. power on battery on macOS;
5. HDR content behind the glass. Backdrop values above 1.0 (scRGB or EDR)
   would make the glass glow, so the shader has to tone-map what it samples.

**Measured, 2026-12-09 (item 2's GPU side, macOS, Apple Silicon, on mains power):** the
process's GPU time (IORegistry's `accumulatedGPUTime` of its Metal clients, over 15 s of playback,
three runs, medians) with the glass bar held shown against hidden: 1080p24 201 against 100 ms of GPU
per second, 2160p24 HDR10 230 against 122. `liquid-plus` now declares `[SkQuality]` and reads fewer
taps below the full tier (`FPUI_GLASS_QUALITY` fixes one for a run): reduced 186 and 222, minimal 186
and 220 — under a sixth of what the bar adds, and inside the runs' spread (single runs ranged 177–240).
Most of the bar's cost is therefore the whole-window backdrop snapshot, not the shader's taps; the
region-limited snapshot asked of Skathi below is the lever. Power on battery (4.) is still not
measured: it needs `powermetrics`, which needs root, on a machine off its charger.

**Decision rule:** if cadence with the panels shown matches cadence without
them, Glass is the default on macOS 26 and later. Otherwise the default is
frost, and Glass stays an option.

**Ask Skathi** for a region-limited snapshot for `--shading` backdrop effects.
`backdrop-filter` already snapshots only the blurred rectangles plus the blur's
reach.

**Always:**

- the system's "Reduce transparency" (macOS) and "Transparency effects"
  (Windows) switch Glass and frost to solid;
- text on glass gets a tint driven by the backdrop's luminance, because a white
  label over a bright sky is unreadable whatever the refraction looks like.

**Open: glass and video out of step on macOS (to measure).** With the video
as an `<sk-layer>` and the glass sampling it, scrubbing on macOS still
occasionally shows the glass one frame off the picture under it; it was seen,
not measured, and is not critical. On Windows the video's present now waits
until the page has taken the same frame, and the same mismatch was not seen
there. Before porting that wait to macOS, measure it frame by frame while
scrubbing across scene cuts: how often the glass and the picture differ, by
how many frames, and what the wait would cost in latency during normal
playback. The same runs should cover the occasional artefacts seen in the
glass on macOS around pausing, fullscreen transitions and resizing, which
were seen but not yet captured.

### V2-11. The control bar's buttons, chosen by the viewer (planned)

Two parts. The first is useful on its own and ships first.

**Where each button lives.** Every button of the right-hand cluster (loop,
queue, chapters, audio, subtitles, cast), and speed and levelling on the left,
gets one of three places:

- **on the bar**, as today;
- **under the gear**: the panel the cluster already folds into in a narrow
  window. With at least one button placed there the gear stands on the bar at
  any width, where it stands today: just left of fullscreen;
- **hidden**: on neither. The key, the context menu and the app menu still reach
  the action; hiding a button never unbinds it. An action with no other way in
  must get one before its button may be hidden.

Play, the volume button, fullscreen and the gear itself cannot be hidden.
Previous and next can.

A choice is about a button and a condition is about a file, and both apply: a
chapters button "on the bar" is still absent when the film has none. The gear is
shown when a button it holds is available for this file, so it never opens onto
an empty panel. A state that has to be seen is not lost with its button: while
casting the cast button is on the bar wherever it was placed, and a tag of a
button under the gear (a track that fell back) moves to the gear.

The narrow-window fold stays and works on what is left: `rightFolds` counts the
buttons really on the bar, with the gear's own width when it is standing there
anyway. Folding adds to the gear's panel, in one order: the viewer's.

**Order (to try).** Drag and drop, in an editing mode (below) and never during
ordinary playback, where a drag seeks and moves the window. Buttons move within their cluster and between the left and the right
one; the same drag takes a button to the gear's tray or to the hidden tray, so
the two parts are one editor. Each button also has a keyboard way to move it,
and there is one "reset the bar". Before this is built: whether moving between
clusters survives each controls layout (centred, left, one row), because the
bar's arithmetic relies on which side a button is on. If it does not, order
within a cluster is enough. *Superseded for the first version by the owner's
decision below: within its own cluster only, and hiding from the gear's list,
not a hidden tray.*

**The editing mode, and its place in onboarding (to research).** The picture to
start from: the buttons begin to shake slightly, which says they can be dragged.
Beside fullscreen a half-active gear appears with a counter. Buttons are dropped
into it; pointing at it opens the list of what it holds, and they are dragged
back out of that list. The bar edited is the real one, since onboarding already
uses the real interface as its preview; while the mode is on, its buttons do
nothing else, and the seekbar and window dragging are off.

The way in is a **"customize the buttons" button** on the appearance step, which
enters the mode and returns to the same step; the Appearance tab in settings has
the same button, so the mode is the same one in both places. A step of its own in
onboarding (V2-9) was the other candidate and is not built: a step costs every new
viewer a decision about buttons they have not used yet, and the owner chose the
button over it (below), so no prototype of the step is needed.

**Decided (the owner, 2026-12-07), for when this is built — not now:** the way in is the "customize the buttons"
button on the appearance step, not a step of its own; hiding is an action in the gear's list, not a second drop
target; buttons move within their own cluster in the first version; a window too narrow for every button asks to be
made wider. Also to
find out:

- **every button must be there to be moved**: onboarding has no film, so queue,
  chapters and audio would be absent. **Decided:** the missing ones appear only
  once the mode is entered, by its button, and go again on the way out; the rest
  of onboarding shows the bar as it is. The mode says which of them appear only
  for some files. To find out: how they come in without the bar jumping;
- **where "hidden" goes**: the gear is one target, hiding needs a second one or
  an action in the gear's list;
- **the drag itself in Skathi**: what its pointer capture and hit testing give,
  neighbours making room, and the list staying open while a button is dragged
  out of it or over the gear;
- **the shake**: what it costs per frame over video and glass, and what replaces
  it under reduced motion (a static outline or a drag handle);
- **without a mouse**: opening the list by hover alone does not work from the
  keyboard or by touch, so a click and a key open it too;
- **a narrow window**: the mode needs room for every button; whether it stops
  folding, scrolls, or asks for a wider window;
- **the way out**: done, cancel, reset, what Esc does, and undo for one move;
- **after changing the layout or theme** in a later step, or going back: the
  arrangement stays.

**How it is stored.** Through V2-3, as differences from the layout's own order
and not as a full list, so that a button added by a later version appears at its
default place for a viewer who has rearranged the rest. An unknown button in a
stored list is ignored.

The controls layout, linked with the theme in onboarding, stays a separate
choice: it says where the groups stand, this says what is in them. Changing the
layout keeps the viewer's buttons. A preset (V2-7) does not touch either.

### The start screen's layout (decided 2026-12-02)

The viewer chooses one of three in Appearance: **centre and rail** (the
default: the name with its announcement badge and the ways in above, one panel
at the bottom with two tabs, Continue watching and Torrents), **two columns**
(recents as one rail, the name's column at the top) and **as in version 1**.
Torrents are rectangular cards in all three, with room for a poster.

Planned, not in the first version: a setting for which tab of the bottom panel
opens. The last one chosen is remembered from the start; the setting offers
"the last one", "always Continue watching" and "always Torrents".

### Posters on torrent cards (decided 2026-12-02)

A torrent card shows the first of these that exists, and keeps it on disk once
found:

1. the catalog's poster, when the torrent was opened from the catalog, fetched
   once at that moment;
2. an image inside the torrent itself (`poster.jpg`, `cover.jpg`, `folder.jpg`
   and the like), downloaded alone, with nothing sent anywhere;
3. a lookup of the title and year parsed from the torrent's name in the
   metadata service, once per torrent: only while the catalog is on, and behind
   a switch of its own beside the catalog's ("Look up posters for torrents"),
   whose hint says that the name is sent, as a catalog search sends it;
4. a frame of the video, then the film glyph.

Built with the torrents' port to version 2's host.

### Live resize at the display's rate everywhere (waiting on Skathi, 2026-12-03)

Since beta.72 a live resize keeps up on both systems for a film and the home screen (macOS ~90-99 window steps a
second, Windows ~63 visible steps a second with a film). Onboarding is still slower (~22 steps a second on
Windows): what remains is Skathi's. A size change restyles the whole tree (argon-chat/skathi#230 and its
comment with the Windows numbers), the swap chain is resized on every step (#237), and offscreen targets are
re-created on every step (#238); the hovered-window query on macOS is #229. The owner's decision: wait for those
fixes rather than work around them, then move the pin and measure again (KNOWN-ISSUES 72 and 75 have the
harness and the numbers). Done when onboarding resizes as smoothly as a film. On a Mac at Skathi `06671c4e`
(KNOWN-ISSUES 89): 52-66 steps a second after two fixes of ours (no container query in the page, onboarding's
measuring copies away during a drag), against 28 before and a film's 115; the rest is the full restyle at every
step (#230). The pin `44b05b55` (2026-12-04) keeps the size-only shortcut when container rules are loaded but no
element is a query container (c83fdfb5) and restyles per element a style that sized a container unit by the viewport
(ebb10996), and on Windows keeps the page at its scale through a drag (entry 92's fix): to be measured again on both
systems. Measured on a Mac on the pin `9d8757e3` (2026-12-04, in process, a drag of an edge out and back, 3 s each):
a film 108.6-118.6 steps a second, the home screen 118.7-119.3, a pinch 102-103, onboarding 46-61; with
AudioScreen's container query back onboarding went 49-61 against 46-56 without it and the audio screen stayed at
the display's rate, so the query is back (KNOWN-ISSUES 89). Windows: not measured yet.

### The submenu aim as an option of Skathi's menu (done, 2026-12-04)

Skathi's context menu keeps the open submenu while the pointer rests on a neighbouring row on its way there, and
that is its intended behaviour (argon-chat/skathi#239: documented, tested, a different policy "can be evaluated as a
UX proposal"). The player wants the submenu to follow the row the pointer is on as soon as it stops heading for the
open one. It did so on its own side (`lib/menu-aim.ts`, answered through the engine's aim hook, KNOWN-ISSUES 87),
then ported that aim to Skathi as an option of `SkContextMenu` (argon-chat/skathi#252, `aim: "wedge" | "motion" |
"none"`, the wedge the default). **Done** with the pin `9d8757e3` (2026-12-04): the page's menu asks for `motion`
(`host/popup-menu.ts`) and `lib/menu-aim.ts` and its hook are gone; its test cases live on as Skathi's own
(`context_menu/aim.rs`). Measured in process on a Mac: the nine glides of entry 87 switch within 1 ms of the page's
own aim, sweeps with a submenu out run more moves with a lower frame time. Left, for Skathi: a flick off a trigger the
pointer rested on is still given to the row it crosses, because a move onto a new row reaches the menu twice at one
point (`mouseover`, then `mousemove`) and the second reads as a pointer that stopped (KNOWN-ISSUES 87); the page's own
aim did the same. The pin `44b05b55` brought two of the menu's other fixes, checked on screen in process on
2026-12-04 (KNOWN-ISSUES 87, 93): sibling submenus on macOS swap in one frame, never at the old size (#247), and a
submenu stands against the level's outer edge rather than its row (#249, argon-chat/skathi#243).

### The composition swap chain's scale through a live resize, in Skathi (planned, 2026-12-03)

Since the pin `06671c4e` a window resized by hand on Windows shows its page magnified and cut by the edge until the
release (KNOWN-ISSUES 92): Skathi's D3D12 renderer keeps swap-chain capacity and sets a smaller source size, and a
composition swap chain stretches that source over the whole buffer. The fix is two calls in Skathi's GPUI
(`SetMatrixTransform` with the inverse scale, the identity after an exact resize), measured against this player and
covered by Skathi's D3D12 live-resize test; branches are on the owner's forks of skathi and skathi-gpui. Merged as
argon-chat/skathi-gpui#11 (in Skathi master through #251, 2026-12-03). The pin is there since 2026-12-04
(`44b05b55`). Left: run the onboarding resize check of entry 92 again on the Windows PC.

### The graphics card, chosen by the viewer (planned, 2026-12-06)

On a machine with two graphics cards (a laptop's integrated and discrete GPU, a desktop with the processor's graphics
turned on beside a card) Windows decides which one an application gets, and most people do not know where Windows
lets them change that. Skathi's maintainer prefers giving the viewer the choice over driver hints: the
`NvOptimusEnablement` / `AmdPowerXpressRequestHighPerformance` exports are fixed at link time, can only ask for
"high performance", and would take the choice away from the people who made it in Windows' settings (argon-chat/skathi#263
proposes the same and does not add them).

- **Where:** Settings → Video on Windows, a row "Graphics card", shown only when there is more than one hardware
  adapter: *Automatic* (default; Windows' choice, today's behaviour), *Power saving*, *High performance*, then each
  adapter by name.
- **When:** at the next start; a "Restart" button beside it reopens the same file at the same place (the updater's
  restart). Moving a running window to another adapter is not in Skathi's first step either.
- **How, until #263 lands:** the host enumerates the adapters itself before Skathi starts, turns *Power saving* /
  *High performance* into an adapter with `IDXGIFactory6::EnumAdapterByGpuPreference`, and sets `SK_ADAPTER` (Skathi's
  existing, undocumented name match). The choice is a file in the data folder, not the page's storage, because it is
  needed before the page exists. mpv already follows Skathi's adapter (`EnumAdapterByLuid` in `windows/mpv.rs`), so
  the video and the page never land on different cards.
- **After #263:** the `--sk-adapter` index or the `gpu` key, or an embedder API if Skathi gives one (to ask in #263:
  a `Builder` method rather than an environment variable, and the adapter list with the indices its log prints).
- **Checked on:** a desktop with a Ryzen 7 9800X3D (Radeon graphics, two compute units) turned on in the firmware beside
  its discrete card: both adapters listed, each choice lands on its card (Skathi's adapter log, mpv's D3D11 device),
  playback and the glass on the integrated one, and the row hidden again with one adapter. Also WARP through
  `SK_ADAPTER` for the row's logic on a one-card machine.
- macOS: Apple silicon has one GPU; nothing to show there.

### One compact FFmpeg on Windows (done, 2026-12-07)

**Where it stands (2026-12-09):** shipped in #105; the Windows releases take the set from CI and BtbN's build is
gone. The checks on real files and real GPUs listed at the end are the beta's, not this item's.

The Windows package is 148 MB against macOS's 61 MB, and most of the difference is FFmpeg shipped twice. In
2.0.0-beta.83's full package (328 MB unpacked):

| File | Unpacked | Packed |
|---|---|---|
| `FramePlayer2.exe` | 109 MB | 47 MB |
| `av*.dll`, `sw*.dll` (BtbN's LGPL shared build) | 160 MB, `avcodec` alone 89 MB | 67 MB |
| `libmpv-2.dll` (FFmpeg linked in statically) | 48 MB | 20 MB |

The DLLs serve the thumbnail decoder and `ffmpeg.exe` (casting: stream copy, E-AC-3 and `mov_text`, nothing else
encoded); playback uses the copy inside libmpv. macOS already has one FFmpeg, built by `build-macos-libs.sh --v2` and
shared by libmpv, the decoder and the tool.

- **The shape:** the Windows libmpv set (`src-skathi/patches/windows-libmpv.txt`) builds FFmpeg as shared DLLs from
  the same meson subproject and ships them beside `libmpv-2.dll`; the thumbnail decoder and `ffmpeg.exe` link those,
  and the BtbN SDK leaves the package. One FFmpeg, one configuration, one licence notice.
- **Then trim it:** no `avdevice`, no encoders but E-AC-3 and `mov_text`, and whatever external libraries the set does
  not need — what playback needs decides, measured on real files, not guessed.
- **The trim must keep what casting converts with (V2-23):** the hardware H.264 encoders `h264_nvenc`, `h264_qsv`,
  `h264_amf` and `h264_mf` (with what each needs at run time: `ffnvcodec`, libvpl, AMF, Media Foundation), native
  `aac`, the `bwdif`, `scale`, `format` and `pan` filters, and the `hls` and `mpegts` muxers. Without an encoder the
  offer is replaced by "no hardware video encoder"; a missing filter or muxer fails only when a conversion starts.
- **To measure:** the package size before and after, and that the same files still play, give thumbnails
  and casts.
- **Not this:** the Rust side (`[profile.release]` is Skathi's size profile since 2026-12-06), which was the smaller
  lever.
- **Where it stands (2026-12-07):** `src-skathi/scripts/build-windows-libs.ps1` builds the set in CI
  (`.github/workflows/windows-libs-v2.yml`): mpv's Windows recipe with FFmpeg 8.1.2 as DLLs from the same meson
  subproject, `ffmpeg.exe` beside them, the SDK the thumbnail decoder compiles against; the release takes all of it
  from the set and BtbN's build is gone from it. Kept: `avdevice` with the `lavfi` input alone (the onboarding demo
  plays `av://lavfi:`, casting's tests and "Convert for the TV" make their test pictures with `-f lavfi`); encoders
  AAC, E-AC-3, AC-3, `mov_text`, WebVTT, text (SRT), PNG, MPEG-4 Part 2 and H.263, its base (mpv's screenshots
  and the tests' clips), `wrapped_avframe` and `pcm_s16le` (what `-f null` takes), and H.264 through NVENC, QSV, AMF and Media
  Foundation (to be measured with a real GPU); muxers MP4/MOV, HLS, MPEG-TS, WebVTT, SRT, Matroska, ADTS, LATM,
  S/PDIF (mpv's passthrough) and `null`; every decoder, demuxer, filter and protocol (playback decides those, and
  they were not measured on real files). Left out: liblzma (LZMA-compressed TIFF only), and AV1 through NVDEC — the
  meson port never checks for the type configure requires for it, so AV1 on an NVIDIA card is decoded through
  d3d11va, which `hwdec=auto-safe` tries first; H.264 and HEVC keep NVDEC. Two of the port's defaults are turned
  back on: `shell32` (without `CommandLineToArgvW` `ffmpeg.exe` read its arguments in the ANSI code page and a film
  named outside it did not open — the Rust casting test with a Cyrillic path caught it) and `nvdec`.
- **Sizes (CI, 2026-12-07):** the library folder (`lib-win` with what BtbN's build added to the package before) from
  209.1 MB to 47.5 MB unpacked and from 89.4 MB to 20.0 MB zipped: `avcodec` 89.5 → 15.5 MB, `libmpv-2.dll`
  47.9 → 20.3 MB (one FFmpeg, linked rather than inside it), `avfilter` 30.6 → 4.6 MB, `avformat` 19.0 → 3.1 MB,
  `swscale` 12.4 → 1.1 MB, `avdevice` 4.7 → 0.03 MB. The package, the same build packed
  twice with `vpk` (the workflow's last step): the install folder 317.3 → 155.8 MB, the full `.nupkg` 139.6 →
  70.2 MB, `Setup.exe` 146.8 → 77.4 MB.
- **Left for the Windows PC:** real files playing as before (and `hwdec-current` on a real GPU), thumbnails and
  posters from real files, casts through each hardware H.264 encoder (NVENC, QSV, AMF; the runner has no GPU, only
  Media Foundation's software H.264 encoded there); then the set is published (`docs/v2-beta-release.md`) and the
  item is done.

### V2-12. Previews and posters through a preview core of mpv (done, 2026-12-10; required for version 2)

**Where it stands (2026-12-10):** built on both systems, from #94 on: the second libmpv core, the HDR storyboard,
the exact frame with its Auto / Always / Off verdict, the crop, the home screen's poster from the frame on screen
(step 3) and a link's exact frame under a resting cursor (step 4), the last two run on macOS and written for Windows,
not yet run there (below, "Steps 3 and 4"). The steps and measurements below are the record of how it got there.

The owner's decision: version 2 ships with this. Today the seekbar's previews, the exact frame under a resting
cursor and the home screen's posters are decoded by our own FFmpeg session (`src-skathi/src/thumbs.rs`, version 1's
`thumb_service.rs` without Tauri): software decoding, colour rebuilt in `color.rs` (Dolby Vision profile 5 only
approximated, since libavcodec does not apply the RPU), every HDR frame tone-mapped into an SDR JPEG, no preview at
all for network sources, and a torrent read a second time. The design is in
[native-frames.md](native-frames.md), "What the render API makes possible"; this item makes it a commitment.

**The model.** A second libmpv core in the same process, for as long as a file is open, always paused: no audio, no
window, low priority, its own demuxer and decoder, its own render context (`mpv_render_context`) on the **same GPU
device** as playback (the host's D3D11 device on Windows; the Vulkan render API on macOS — on the OpenGL interim path
there is no gpu-next for it), with **playback's colour options** passed to it. A hover seeks it and renders one frame
into a small texture of its own, which goes to a Skathi surface as a texture. Not thumbfast's model (a second mpv
process over IPC writing 8-bit BGRA files), and no libmpv patch (`mpv-patches.md` §6, a second decoder inside libmpv,
is the one that conflicts most with upstream).

**What it must give:**
- colour identical to playback by construction, Dolby Vision included;
- **HDR previews in an HDR window**: the texture stays in playback's HDR format (PQ/BT.2020 into the layer formats of
  KNOWN-ISSUES 25 on macOS, HDR10 on Windows), never an SDR JPEG; SDR windows get playback's own tone mapping;
- hardware decoding for the exact frame under a resting cursor (today up to 1.3 s on 4K HEVC 10-bit, 1.9 s on 4K60
  VP9);
- previews for network sources (links, ytdl): one request per resting cursor; no background storyboard for a stream;
- the home screen's poster from the **last frame playback presented**, read back when the file closes (before the
  producer releases that texture), for every source including streams and torrents with holes; today's
  `poster_usable` check in front of it (credits, black), the storyboard frame as fallback, the existing posters kept.

**Rules it must keep:**
- playback first: the preview core never takes the hardware decoder session playback needs; where the GPU limits
  sessions, it falls back to software decoding, then to today's FFmpeg path;
- torrents: the preview core reads only pieces already downloaded (the buffer map), never asks the swarm for a piece
  for a preview;
- the background budget of [rules/thumbnails.md](rules/thumbnails.md) (capped threads, duty cycle, QoS, suspended
  while casting, slower on battery) for anything it does unasked;
- the private-file rules of today's previews (`thumbs::is_private`), and the disk cache's place and limits.

**Order.**
1. Measure: a second core's GPU memory and start-up (integrated GPU too), hardware decoder session limits, its seek on
   long GOPs, the read-back of a presented 4K frame.
2. The preview core for the exact frame under a resting cursor, HDR included; the storyboard stays on `thumbs.rs`.
3. The poster from the last presented frame.
4. Previews for network sources through the preview core.
5. Only if step 1's numbers favour it: the storyboard through the preview core too (a GPU read-back per cell for the
   disk cache), and then `color.rs` and the preview half of `thumbs.rs` go. *Superseded for HDR files by "The
   storyboard in HDR" below: the storyboard stays on `thumbs.rs`, which gives each HDR cell a PQ picture — so
   `color.rs` stays whatever step 5 decides for SDR files, since that HDR path is `color::yuv444_16_to_pq`.*

Done when a hover over an HDR film in an HDR window shows an HDR frame in playback's colour, a resting cursor gets its
exact frame at hardware speed, a link has previews, and every card on the home screen has a poster.

**State, 2026-12-06: steps 1 and 2 on macOS.** The core is `src-skathi/src/macos/preview.rs`, its keeper
`preview_host.rs`, its layer `preview_layer.rs`; `frameplayer --preview-selftest` measures it without a window, and
`src-skathi/scripts/preview-bench-clips.sh` makes the clips. What the numbers changed in the model above:

- **Not for as long as a file is open.** The core is made by the first resting hover and closed 6 s after the last
  one, and before playback opens another file. Made on playback's device it shows its first frame in 90 to 240 ms
  (530 ms on a device of its own), closes in 5 to 15 ms and leaves nothing behind over eight cycles; held open it
  costs a decoder session and, on a 4K HEVC file, about 200 to 260 MiB of footprint and 340 to 410 MiB in the system's
  decoder service.
- **Hardware decoding is not always the fast one.** Apple silicon, the same twelve hovers, playback running: 4K HEVC
  10-bit answers in a median 67 ms with VideoToolbox against 206 ms in software, but 1080p H.264 in 100 against 65,
  and 4K60 VP9 in 541 against 204. So the core times both on the file, once, after the first answered hover (three
  seeks each), keeps the faster, and remembers it for the file's kind.
- **The frame goes to a native layer, not to a Skathi surface**: `<sk-layer name="preview">`, a CAMetalLayer tagged
  as the video's is, so an HDR frame is PQ on the display's headroom and nothing is converted for the page. The
  popup is moved by a CSS transform, which does not reach a native layer, so the element is laid out at the popup's
  measured box (`PreviewLayer.svelte`).
- **Session limits were not met** on Apple silicon: fourteen VideoToolbox sessions at once, playback's untouched.
  The rule stays in code: playback's `hwdec-current` is read around the core's start, and a core that cost playback
  its decoder is made again in software.
- **Read-back of a presented 3840x2160 10-bit frame** (step 3): 0.5 to 2.6 ms for the copy out of its IOSurface.

Exact frame under a resting cursor, median / worst of twelve hovers, ms, playback running at 3840x2160 on the same
device (M3 Max; synthetic clips, 2 s groups of pictures unless said):

| clip | `thumbs.rs` | preview core |
|---|---|---|
| 1080p30 H.264 | 52 / 88 | 64 / 94 (software kept) |
| 4K30 HEVC 10-bit HDR10 | 214 / 416 | 73 / 137 (hardware kept) |
| 4K60 VP9 | 188 / 462 | 195 / 470 (software kept) |
| 4K30 HEVC HDR10, 10 s groups | 1125 / 1946 | 252 / 474 (hardware) |
| 1080p30 H.264, 20 s groups | 453 / 772 | 468 / 766 (software) |

Windows (`src-skathi/src/windows/preview.rs`, headless so far; an RTX 5080, D3D11VA, the same clips and hovers, playback's
stand-in running through both columns; on the Mac the `thumbs.rs` column was taken without it):

| clip | `thumbs.rs` | preview core, hardware | preview core, software |
|---|---|---|---|
| 1080p30 H.264 | 51 / 89 | 13 / 22 | 50 / 85 |
| 4K30 HEVC 10-bit HDR10 | 237 / 474 | 44 / 119 | 220 / 428 |
| 4K60 VP9 | 180 / 414 | 122 / 256 | 177 / 409 |
| 4K30 HEVC HDR10, 10 s groups | 1253 / 2240 | 215 / 292 | 1127 / 1989 |
| 1080p30 H.264, 20 s groups | 478 / 804 | 93 / 198 | 478 / 813 |

There hardware wins on every kind of file. The core starts in 135 to 250 ms; a 4K HEVC hardware decoder holds about
880 MiB of GPU memory while it is open (130 MiB in software) and gives all of it back when closed; eighteen decoders
at once met no session limit, only memory (13 GiB); the read-back of a presented 4K frame is 3.3 ms. **A device of
its own, on Skathi's adapter, not playback's**: two cores on one D3D11 device need a lock around every
`mpv_render_*` call that playback's presents would wait behind, the one run that dropped playback frames was a shared
one, and sharing saves 45 ms once per file. An integrated GPU was not measured (the test machine exposes none).

Where software is kept the time is `thumbs.rs`'s own, and the gain is the picture: playback's renderer and colour
options, no JPEG. Not done in step 2: a file still downloading keeps `thumbs.rs`'s exact frame;
the routes other than `child` (`FPUI_ROUTE`, a developer's switch: no viewer is ever on one) have no shared device and keep it too.

**Next, in this order (the owner, 2026-12-06):**

1. **Step 2 on screen on Windows**, to the macOS rules (`preview_host.rs`), with the decoder timing.
2. **A cropped picture**: done on macOS (2026-12-06), written for Windows and not yet run there. The keeper reads
   playback's `video-crop` and `video-aspect-override` at each hover and makes the core again when one changed
   (the decoder verdict is kept, so that costs one start), and the core's frame takes its shape from the cropped
   output, which is the shape of the page's box. The viewer's rotation is not carried: the popup's box and the
   storyboard's frames do not follow it either.
3. **A hybrid for where there is no storyboard yet** (2b). The storyboard of a 4K episode took 46 to 52 s on the M3
   Max, and until a cell exists the popup under a moving cursor is empty. There the core answers the moving cursor
   too, with `absolute+keyframes` seeks (one frame to decode: the best case of the twelve exact hovers was 33 to
   43 ms on the 4K files), throttled as the grid requests are, and the exact seek when it rests, which is
   thumbfast's scheme. Where the cell exists the grid frame stays: it costs nothing. **Decided (the owner,
   2026-12-07):** the core then opens with the file, not at the first rest; a file still downloading stays out (the
   buffer map). Still to decide: what the popup shows for a keyframe several seconds from the cursor (a mock of
   marking the keyframe's own time was shown to the owner).
4. **Keep the decoder verdict** across runs (a file in the data directory, keyed by the GPU and its driver or OS
   version), and do not take the hardware decoder for a preview when GPU memory is short (880 MiB for 4K HEVC on
   D3D11VA): proposed on Windows, never triggered, so untested.
   **Decided 2026-12-07: this becomes the setting's "Auto", and Auto is the default.** (Changed 2026-12-08 by the
   owner: **Off is the default**. An install with nothing stored follows it, as does the old switch's stored
   "off"; a stored Auto was written by a choice or a moved limit and is kept, `exact-mode.ts`.) The exact frame is a choice
   of three, Auto / Always / Off. In Auto the first rests on a kind of file (codec, size, bit depth) are measured:
   the time to the exact frame with each decoder, and whether playback delayed or dropped frames meanwhile. Within
   the limits the exact frame stays on for that kind with the faster decoder; outside them the storyboard frame
   stays. The verdict and the decoder go to the same file, so a kind is measured once per GPU and driver. The
   limits are provisional until a weak machine is measured (below); a throttled run (the process held to two
   cores, software decoding and software rendering) can show that the verdict trips, not where the limits belong.
   **Built (2026-12-07), run on macOS, written for Windows and not yet built there**: `src-skathi/src/preview_verdict.rs`
   holds the kind (codec, a size class of the coded picture, bit depth, whether the rate is 48 fps or more, and
   whether nine in ten of its keyframes are more than 4 s apart, read from the container's index at the first rest:
   the same codec and size answered in 38 ms with keyframes 2 s apart and in 77 to 262 with 10 s), the
   rule and the file (`preview-verdicts.json` in the data directory, by machine: the GPU and the macOS version and
   build, or the adapter and its driver's version). Limits: a median over the viewer's limit (200 ms by default, the owner's eye on 2026-12-07; a slider in
   Settings beside Auto, 0.1 to 1 s; the file keeps the measured time, not the answer, so moving the limit
   measures nothing again; the time kept is the larger of the decoder timing's median and the
   median of the rests on the kept decoder, since the timing seeks near where the core already is), or playback dropping at least
   3 frames more than its own rate with nobody hovering (5 s of playing on the same file) predicts **and** at least
   twice that; a window over a paused picture leaves the drops to a later rest. Delayed frames are logged, not
   judged. In Auto a refused core, a link, or a verdict of "off" leaves the storyboard's frame: `thumbs.rs`'s exact
   frame is asked only by Always (and for a file still downloading, as before). The old switch's "on" became
   Always, its default Auto (Off since 2026-12-08). `FPUI_PREVIEW_VERDICTS=<path>` names the file; `FPUI_PREVIEW_AUTO_SLOW=<ms>` and
   `FPUI_PREVIEW_AUTO_DROPS=<n>` make a run look slow or dropping. M3 Max, playing: 4K HEVC 10-bit on, hardware,
   median 116 ms, no drops, and a second run opened on the kept decoder without timing; the switches turned it
   off and the popup kept the storyboard. The GPU-memory half of this item is not built.
5. **The storyboard in HDR** (the owner, 2026-12-07: yes): step 5 of the order above is no longer conditional for
   HDR files. A moving cursor over an HDR film showed tone-mapped SDR cells and only the resting frame was HDR.
   **Built on macOS (2026-12-07) and on Windows, where the cells are tone-mapped as mpv maps the picture.** Not
   through the preview core:
   `thumbs.rs` keeps the storyboard and gives each cell of an HDR file a second picture, PQ in BT.2020
   (`color::yuv444_16_to_pq`: the matrix alone for HDR10, linear light for HLG, PQ in BT.709 and Dolby Vision
   profile 5, the last with the SDR path's calibration), an 8-bit JPEG with ordered dither, kept beside the SDR
   one in memory and in the cache (v7). That is the signal the core writes on the layer (PQ, BT.2020, no tone
   mapping on macOS), so the host draws the cell on the same `<sk-layer name="preview">`: a second CAMetalLayer
   right under the exact frame's, the exact frame fading in over a cell in 0.14 s as it did over the page's
   frames. The page asks `thumbLayered` (an HDR file playing as HDR, two flags) at each hover, then `thumbShow`
   in place of `thumbGet`, and `previewAsked` first, so the layer keeps the page's order of requests. An SDR file,
   `FPUI_HDR=linear` and `FPUI_HDR_FMT=16` keep the page's JPEGs.
   Rejected: **the page drawing HDR images** (the page's colours stop at SDR white until Skathi 281/282);
   **the core drawing the storyboard** (identical colour by construction, Dolby Vision included, but a decoder
   session and 200 to 600 MiB held for the whole hover and the whole pass, which the keeper exists not to do,
   and a read-back per cell for the cache, to gain only on profile 5).
   Measured on the M3 Max (HDR display), a synthetic HDR10 pattern placed at known levels (grey 1 to 1000 nits,
   eight colours at 100 and at 400 nits), cell against the core's exact frame at the same position, both as
   they reach the layer: grey within one 8-bit PQ code (0.0 to 3.5 % of luminance), colours within 0.2 to 7 %
   of luminance and 0.001 to 0.046 in chromaticity; the SDR cell it replaces was 51 to 90 % darker as shown, up
   to 0.39 off in chromaticity. The storyboard of a 4K HEVC HDR10 minute: 240 cells in 48.1 s against 47.0
   (processor time 40.4 s against 40.3), PQ cells 2.4 MB in memory, cache file 4.3 MB against 2.3. Footprint
   with the same hovers on the same clip: 1337 MB against 1336. A cell already in the storyboard reaches the
   layer in 0.6 to 4 ms (decoding the JPEG and packing 10-bit words: 0.4 to 0.7 ms). Not measured: a Dolby
   Vision or HLG film on screen (profile 5 stays approximate, as its SDR cells are).
   **Windows.** One swap chain carries both pictures, with no fade, made again when the device or the size
   changes (about 1 ms, no visible frame between). There the core draws the exact frame, as playback draws the
   picture, to the display's peak, and the PQ cell was not: on a 4000-nit master a 1000-nit grey was 975 nits in
   the cell and 424 in the exact frame; on the 4K bench film (saturated colour bars far above its 1000-nit
   metadata) the cell averaged about 3020 nits against 551. So the host tone-maps a cell before it goes on the
   chain (`src-skathi/src/windows/tonemap.rs`), the way mpv does, read from the libplacebo this libmpv carries
   and from the shader mpv's trace log prints: the `spline` curve between the file's static peak and the
   target's, applied per cone with the max-RGB film blend (`hdr-film-strength` 0.3), and the perceptual gamut
   map, which runs for a P3 master because P3's red lies a hair outside BT.2020 and soft-clips saturated
   channels above 70 % of the peak. The values are mpv's: playback's core is read every half second and at a
   display change (`video-params` for the metadata and the mastering primaries, `target-peak` and
   `target-contrast` for the target, since the render API leaves `video-target-params` unavailable, and the
   tone- and gamut-mapping options); a setting the model does not reproduce (another curve, contrast
   recovery, dynamic metadata, inverse tone mapping) leaves the cells unmapped and says so in the log. The model
   is baked into a 3D table over the cell's 8-bit codes, made in the background once per file and target (25
   to 95 ms over the processor's threads, about 2.4 MB), tetrahedral between nodes every fifth code and the
   model itself, memoised, in the cubes interpolation misses; a cell takes 1.0 to 1.8 ms more.
   Measured (display peak 1038 nits), cell against the core's exact frame as both reached the screen: the
   4000-nit pattern within -4 to +4 % on every grey and colour (one, magenta at 1500 nits, +5.8 % in the
   pictures given, +3.7 % on screen), where it was -29 to -80 %; the bench film 532 nits against 547 on
   average (p99 761 against 775). A master within the peak keeps its greys to one 10-bit code, two at 975
   nits where mpv's curve already bends (mpv runs it even there, its black point not being the display's),
   and a channel above the peak is clipped as mpv clips it (the 1000-nit pattern's blue at 400 nits: the
   cell went from +109 % to -4 % of the exact frame). The request order held under fast jumps (no cell out
   of order; a stale one is dropped before it is mapped); no black frame at the swaps in 240 fps recordings;
   memory unchanged within noise. Not measured: HLG and Dolby Vision on screen, and a real display change
   (a `target-peak` changed over mpv's IPC made a new table within half a second).
6. **Interface text brighter than SDR white** over an HDR picture, at 1.8 times SDR white on both systems (the
   owner, by eye, 2026-12-07; the level does not follow the picture). It needs the engine: Skathi issues 281
   (page colours above white, bounded by the headroom) and 282 (a window in HDR without a half-float surface).
   Until then the denser shades and plates under `@media (dynamic-range: high)` carry the readability (the precise
   seek's hint plate at 0.9: 4.6 : 1 computed on macOS, not measured on Windows). HDR glass is rejected.
   **Unblocked 2026-12-08: all of it is accepted upstream** — argon-chat/skathi#283 and #287 (a window asks for HDR
   output, idle and minimised pop-out windows included), skathi-gpui#17 and skathi#286 (colours above SDR white,
   merge commit `b8311b49`). The player is pinned to `5ae34bc5` and uses none of it yet. In this order:
   1. **Move the pin** to Skathi master with #286 (`b8311b49` or newer; the three `rev` lines of
      `src-skathi/Cargo.toml`) and build on both systems: the window.gpu shader pipeline changed upstream between
      `5ae34bc5` and master.
   2. **Ask for HDR output through the engine** (`request_hdr_output` / `appWindow.hdrOutput`) in place of today's
      workaround.
   3. **The bright text**: 1.8 times SDR white on both systems, written as `color(srgb-linear …)`. What Skathi does
      not do and the page has to respect: a page colour alone does not put the window in HDR (a surface or the
      explicit request does); images, sprites and inline SVG without `currentColor` are clipped at SDR white; `hsl()`
      has a step at l = 1 (argon-chat/skathi#285, open), so bright colours go through `color()`, never `hsl()`.
   4. **`sk check` after the move**: the new SK4009 warns on a colour above white written in a form that will be
      clipped.
   Covered by unit tests in Skathi only, not seen on screen (do not write these down as checked): the brightness cap
   by the display's current headroom on Metal (Skathi's author asked to look on an EDR display in #286), the fall to
   brighter-than-white under `dynamic-range-limit: standard`, and the fallback to the content's headroom when a
   display reports no current one.
   **State, 2026-12-07 (`v2-hdr-text`, stacked on `v2-12-preview-core`):** steps 1 to 4 done. The pin is Skathi
   `f708c543`, with no change to the player's code for the move. The page asks for HDR output while an HDR file is
   open (`appWindow.hdrOutput`, `shell/hdr-text.svelte.ts`); the 1x1 surface of the prototypes is gone. The tones,
   the rules and the title bar's mark in two `currentColor` masks are the prototypes' (`Overrides.svelte`,
   `AppMark.svelte`). On Windows the host reports when the window is in half float (`windowHdr`) and the shades
   and plates take the denser alphas the prototype used there (`hdr-tones.ts` `halfFloatAlpha`). `sk check` gives
   no SK4009. Measured on macOS (built-in XDR display, classic bar over the flat 1000-nit part): the times and icons
   read 1.45 times SDR white (#e8e8ec at 1.8), as in the prototype; an SDR file never switches the window; an SDR
   file opened after an HDR one switches it back to 8 bits. Not yet seen on Windows.

**Windows on an HDR desktop (2026-12-06, SDR white 240 nits, peak 1038, headroom 4.3):** the popup matches playback
within one PQ code on flat patches (about 1000 nits and a 90-nit grey) for the HDR clips, and for the SDR clip after
the fix above; every popup showed the hovered frame; hovers 48 to 71 ms on 4K HEVC, 13 to 22 ms on 1080p H.264.
Headless numbers did not move from the forced-HDR run (4K HEVC 44 / 122 ms, +878 MiB of GPU memory). Playing 4K HEVC
kept its hardware decoder and 30 fps with no drops through eight hovers; delayed frames +42 with the exact frame on
against +22 with the storyboard alone.

**Steps 3 and 4 (2026-12-10).**

- **The poster is mpv's screenshot of the frame on screen, not a read-back of the presented texture** (the owner,
  2026-12-10). The presented frame of an HDR film is PQ in BT.2020 (or extended linear), so a JPEG of it needs an
  HDR-to-SDR mapping of our own on both systems; `screenshot-to-file … video` renders the same frame through
  playback's renderer and maps it to SDR there, and the route existed already for links. `frame-poster.ts` takes it
  for every source — a file, a torrent (filed with its file on disk as the source, as its own capture did, so the
  link switch keeps it), a link (behind that switch) — at close (back to the start screen, another file opened, a
  playlist move: `before-close.ts`, awaited before mpv is told, until mpv has the frame and at most 700 ms) and on
  the link schedule while it plays (a first frame after 30 s, then every two minutes and whenever a pause settles),
  which is what covers a window closed or the app quit. `poster_from_frame` files it at the wide cards' 960 px
  (it was the small cards' 320) behind `poster_usable`, and `posterOf` reads it before anything is decoded, so a
  refused or missing frame leaves the decode from the file as before. The torrent's capture from its buffered map
  (`poster_capture`, `rgb_score`) is gone: it read the file a second time for what the screen already has.
  Measured on the M3 Max, a release build: the close waited 59 to 131 ms on a 1080p H.264 file and 108 to 380 ms
  on a 4K HEVC HDR10 one (the first run of the set), the poster the frame on screen within the half second the
  close took (64.0 s where the position was written at 63.4).
- **A link's frame under a resting cursor** (`thumbs.stream`): no storyboard and no frame service, whatever the
  exact-frame setting says (the owner, 2026-12-10: Off would leave a link with no preview at all); a moving cursor
  shows the time. The core opens what playback opened (`stream-open-filename`, so yt-dlp is not run again) with
  playback's network options carried as nodes (`preview_link.rs` `CARRIED`: headers, cookies, user agent, proxy,
  `stream-lavf-o`), is not timed and has no Auto verdict (a network's time is not the machine's). A torrent's
  loopback address is refused: the page asks with its file on disk. Measured against a local range server: the
  core's open took three requests (the start, the index at the end, the data), then one request per rest of about
  one group of pictures (1.1 MB at 6 Mbit/s); the exact frame in 40 to 46 ms; a header with a comma in it reached
  the server whole. A link the core cannot open loses the popup's frame for the file.
- **Not yet:** either step on Windows on screen; a yt-dlp source (an EDL of separate video and audio) and a server
  slower than loopback; whether the close's wait (audio goes on under the start screen meanwhile) is noticed.

**Measurements still owed:**

- **Against thumbfast**, the same clips and hover positions, `hwdec` off (its default) and on, on both systems: time
  to the keyframe frame under a moving cursor, time to its exact frame after the cursor stops, its process's memory.
  It is the nearest thing to compare with (a second mpv process over IPC, raw 8-bit BGRA through a file, deblocking
  skipped and `vd-lavc-fast`, no HDR output, no Dolby Vision handling, no decoder timing: hardware decoding is a
  manual option there), and nothing here has been timed against it.
- **A weak machine**: integrated graphics and 8 GB, where the second decoder's memory and the decoder timing itself
  cost the most. Both machines measured are the top of their lines.
- The Mac's `thumbs.rs` column again with playback running, as Windows' was.
- **On an HDR display**: a change of display while the core is open (Windows), and whether the macOS preview shows
  an SDR file as playback does there. Windows did not until its preview took playback's HDR10 target for every file:
  a 50 % grey was 51 nits in the popup against 45 under it at an SDR white of 240.
- **After the decoder timing has run on Windows**, each later render costs 30 to 60 ms more and the core holds about
  145 MiB more GPU memory; not explained yet.
- **The first exact frame on Windows** is slow; not yet broken down.
- **The storyboard in HDR**: HLG and Dolby Vision on screen, the mini player, and a cropped picture.
- **The 0.9 plate's contrast on Windows** (computed on macOS only).

**Left to decide or build:**

- Auto keeps the hardware decoder off the preview core when GPU memory is short (the other half of item 4, above).
- Auto has no fallback through `thumbs.rs`'s exact frame when the core is refused or judged off: the storyboard frame
  stays. **Decided (the owner, 2026-12-07): it stays so.** Auto exists to spare a machine that is too slow for the
  exact frame, and a fallback would load it exactly where Auto decided not to.
- The hybrid of item 3, for files with no storyboard yet.

- **Real films** beyond the one series measured on the Mac (first episodes, playback running: 1080p H.264 108 / 186 ms
  before and 107 / 178 after; 2160p HEVC with Dolby Vision 485 / 944 and 113 / 190; 2160p HEVC SDR 480 / 864 and
  120 / 184).

## The owner's proposals of 2026-12-06

Seven proposals about the seekbar, the controls, audio, screenshots, the window's shape and the media information,
each read against the code as it stands on `v2-unified`. An eighth, the interface shaking while a corner is dragged,
is under "Considered", declined. The numbers start at V2-15: V2-13 and V2-14 are the drafts of 2026-12-05 (one player, sponsors on the landing).
Paths are under `src-skathi/app/src/lib/` unless they say otherwise.

### V2-15. Precise seeking: a threshold, and a switch per place (done, 2026-12-06; the on-screen check open)

**Done.** As the steps say, with the recommendations taken: off in the window, on in the mini player; a
threshold of each place's own (80 px in the window, the top of 60–80, since the habit it guards against is a
pointer well above the bar; 40 px in the mini player), shown as a slider (0–160 px by 5) under its switch only
while that switch is on, so one row per place and no shared value that is wrong for one of them. The switches
and thresholds are `precise-prefs.svelte.ts` (localStorage, as the seekbar's other choices; to move into V2-3's
layers with them), read at the press by the place the bar is in (`onSeekDown(e, place)`). Off, the drag is
`seekFrac` again, version 1's absolute drag; the seek flags are untouched. The hint is the scale as a number
(`seek.precise_scale`, one decimal, the locale's separator) past the threshold. The rows are in the seekbar's card
of Settings → Appearance (`LookTab.svelte`), not in `LookChoices.svelte`, which is shown only where the bar can be
a panel: the drag is the same on every bar. Not seen on screen yet; `kdrag` of `FPUI_GLASS_SEQ` with a lift
measures the precise drag only with the window's switch on in its data directory.


**Priority: high (the owner). Size: small, two or three days with the tests.**

Out of habit a viewer drags the seekbar with the pointer well above it, and then the handle stops following the
pointer: the drag has become the precise one without being asked to. Wanted: precise seeking on by default only in
the mini player, a threshold before it begins, a switch for the window and one for the mini player, and a way to
see that it has begun.

**Today.** `precise-seek.ts`: while the bar is held the drag is relative from the press, and the share of the
pointer's movement the playhead takes falls from 1 at the bar to `PRECISE_MIN` (0.1) at `PRECISE_FULL_PX` (200 px)
above it, evenly in log scale. It begins at the first pixel: `dragFrac` in `seek.svelte.ts` measures `lift` from the
top of `.seekwrap`, and `seek.precise = lift > 0`. The hint (`PreciseHint.svelte`, `seek.precise_hint`, "Drag up to
seek precisely") shows for every drag at the top of the picture, dim, and turns white while `seek.precise` is set;
it does not say how fine the drag is. Neither the threshold nor the curve is a setting, and the window and the mini
player behave the same.

**Steps.**
1. `preciseFactor(lift, start)`: 1 up to `start` px above the bar, then the same curve over the next
   `PRECISE_FULL_PX`, so passing the threshold changes nothing at once (the drag is relative already, so it never
   jumps). `seek.precise` becomes "past the threshold". Unit tests next to `precise-seek.test.ts`.
2. Two switches and one threshold through V2-3's layers: *Precise seeking in the window* (default off), *in the mini
   player* (default on), *Begins this far above the bar* (a slider in px, default to be chosen, see below). With
   precise seeking off the drag is absolute again, the playhead under the pointer as in version 1, wherever the
   pointer is.
3. The hint follows the switch: no hint at all where precise seeking is off; where it is on, the dim line until the
   threshold, then the scale itself ("×0.3", or a short bar that fills) in place of the sentence, so the viewer sees
   both that it began and how fine it is. The line stays in the mini player's place of today.
4. The rows in Settings → Appearance, beside the seekbar's other choices (`LookChoices.svelte`, `look.*` keys);
   onboarding does not ask about it.
5. Strings, in ru/en/zh: the two switch labels, the threshold's label and hint, and the scale's format if it is
   text.

**Decided (the owner, 2026-12-06 and 12-07).** The window: off by default. The mini player: on, from 40 px. The
indicator: the scale as a number. The mini player's reach: its bar is near the bottom of a small picture, so the
finest scale (×0.1) is reached over a shorter lift there than in the window.

Touches the same pointer handlers as V2-12's hover work (`onSeekMove`, `onSeekHover`); built after V2-12's step 2
or on the same branch, not beside it.

### V2-16. The hover preview waits for a resting pointer (done, 2026-12-06; the on-screen check open)

**Priority: medium (proposed). Size: small, a day.**

A pointer passing over the seekbar on its way somewhere else opens the preview for a few frames, which blinks.
Wanted: a minimum time the pointer must rest on the bar before the preview shows.

**Today.** The popup opens on the first `pointermove` over `.seekwrap`: `onSeekHover` (`seek.svelte.ts`) sets
`seek.hoverTime`, and `SeekBar.svelte`'s `previewOpen` is `previewShown(seek.hoverTime !== null …)`
(`drag-preview.ts`). The 70 ms in `thumbs.svelte.ts` (`SETTLE_MS`) is something else: how long the pointer must stay
still before the **exact** frame is decoded in place of the storyboard's; the popup, the time and the storyboard
frame are there before it. Leaving the bar closes the popup at once (`onmouseleave`).

**Steps.**
1. A pure gate beside `previewShown`: open only once `seek.hoverTime` has been set continuously for `delay` ms;
   leaving the bar resets it. Once open, moving along the bar keeps it open with no new wait, and a return within a
   short grace (about 300 ms) opens it again at once, so scanning back and forth never waits twice.
2. A press is never delayed: a drag and its popup (or none, by `dragPreview`) work as today, and the time readout
   on the bar is not affected.
3. The storyboard request (`requestThumb`) waits for the same gate, so a pass does no decoding work either.
4. A setting only if the owner wants one (below); the constant in `seekbar.svelte.ts` otherwise.
5. Tests: the gate's timings as a unit (no `$effect` in tests); the mini player's popup through the same gate.

**Open questions.**
- The delay: **decided 2026-12-06, 60 ms** (`HOVER_REST_MS`): built with 120 ms first, which the owner found slow on
  screen; 50 ms felt right and 60 was chosen for a margin, by hand, not measured against recorded pointer passes.
- A setting for it: no (recommended, a constant tuned once), or a slider in Appearance beside the preview's place.

Overlaps V2-12, which replaces what the popup shows (the preview core's frame) but not when it opens; the gate is
in front of both and should be built in the page, not the host.

### V2-17. The volume slider keeps the controls up while it is held (steps 1 to 3 done, 2026-12-06; the in-process check of step 4 open)

**Priority: high (proposed: a bug with a known cause). Size: small, half a day.**

Dragging the volume and taking the pointer outside the window hides the interface under the drag. The seekbar's
drag does not.

**Why.** The bars stay while `chrome.pointerIdle` is false (`chrome.svelte.ts`), and that term has `!seek.dragging`
in it, so a held seekbar keeps them wherever the pointer goes. There is no such term for the volume: what keeps the
bars over it is `chrome.oscHover`, a hover flag reconciled against the target of every mouse move
(`reconcileHover`). Outside the window the moves no longer land on `.osc`, the flag drops, and the hide countdown
runs out under the held slider. The popup slider (`Controls.svelte`, `pressVolume`) has a second fault of the same
kind: its `away` handler on the document's `mouseleave` calls `endVolumeDrag`, so the drag itself ends when the
pointer leaves the window. The row's slider is a plain `<input type="range">` and the page does not know when it
is held at all.

**The fix, in a sentence:** a `chrome.sliderHeld` flag (or one `held` counter shared with the seekbar), set on the
press of either volume slider and cleared on its release or `pointercancel`, added to `pointerIdle` beside
`seek.dragging`, with the popup's `mouseleave` handler leaving a held drag alone.

**Steps.**
1. The flag, set by `pressVolume`/`endVolumeDrag` and by `pointerdown`/`pointerup` on the row's `.volumebar`; also
   cleared on the window's blur, so a release outside the window that never arrives cannot pin the bars.
2. The popup's `away` handler ignores `mouseleave` while the drag is held; the release outside ends it
   (`pointerup` on the window by capture, as today).
3. The same for any other slider on the bars, if one is added; the picture sliders keep `tuning`, which hides the
   bars on purpose.
4. Checked in process on both systems: drag out of the window and back, release outside, the mini player.

### V2-18. Switching the audio track, measured (steps 1 and 2 measured on macOS, 2026-12-07; Windows planned)

**Priority: medium (the owner). Size: the measurement a day; the fix unknown until then.**

A switch of the audio track feels slow, perhaps more with some files. To find out whether it is a regression
against version 1 and where the time goes.

**Today.** The page's side is the same as version 1's: `selectTrack` in `tracks.svelte.ts` (ending a mix first
through `clearMixGraph` when one is set) calls `selectTrack` in `player/tracks.ts`, which sends one
`command('set', ['aid', id])`, shows the track's name on the OSD at once, and re-reads the track list 200 ms later.
So the delay a viewer hears is mpv's: a new audio decoder, the audio chain (`af`, levelling) built again, the output
reopened, and for most containers a seek of the demuxer to fetch the new track's packets from the current position
(more for files whose audio is far from the video in the file, or that are read over a network or a torrent). What
differs from version 1 is under the page: our own mpv builds, the audio output on each system, the levelling filter.

**Steps.**
1. A probe in process, both systems, version 2 against version 1 on the same machine and files: the time from the
   `aid` write to the first audio sample of the new track (`audio-pts` moving after `aid` changes, and mpv's log at
   `v` for the `ao`/decoder steps). Files: MKV with several AC-3/DTS/E-AC-3 tracks, MP4 with AAC, an audio track
   external to the file, a torrent, a link.
2. The same with levelling off, with the cache full and empty, and paused.
3. From the numbers: a regression to fix in our build or options, an mpv behaviour to work around (for instance
   keeping the output open across a switch), or a file property to accept.

**Open question.** Whether a switch while paused should seek to refresh audio at all; decided after step 1, since
it may be most of the delay. **The owner, 2026-12-07:** steps 1 and 2 on macOS now; Windows stays planned.

**Measured on macOS, 2026-12-07** ([v2-audio-switch.md](v2-audio-switch.md)): no regression. Version 2's mpv 0.42
switches in the same time as version 1's 0.41 overall: a median of 104 against 103 ms over 280 switches each, the
slowest 246 against 245 ms, on a MacBook Pro's built-in speakers. Cell by cell (10 switches each) the medians differ
by up to 37 ms, either way; the cells where version 2 is slower are all right after a seek, mostly with levelling
off (19–31 ms), a lean 10 switches a cell cannot confirm. The time is mpv's:
- 1–2 ms to select the track and open the decoder;
- about 45 ms to close the output when the decoded channel layout or sample rate changes, plus 3 ms to open it again;
- 30–40 ms of output latency;
- 10–70 ms more with levelling, the most on a link whose audio is far from the video.

Step 3 for macOS: **accept today's behaviour, and `gapless-audio` is not set.** `gapless-audio=yes` would keep the
output open, putting every switch at 30–40 ms, but it fixes the session to its first format. **The open question is
answered: no seek.** mpv refreshes and decodes the new track while paused, and it starts in sync on unpause: as fast
as a plain unpause when the output is kept, and in about 62 ms against 30–36 when the new format reopens it. A seek
sent right after the `aid` write lands on the next keyframe on a local file, up to a whole keyframe interval
forward, paused or playing, in both versions. Not measured: Bluetooth and AirPlay outputs, a torrent with pieces
missing, and Windows (still planned).

### V2-19. Screenshots in the right colours (to measure, 2026-12-06)

**Priority: medium (proposed). Size: the check a day; fixes per finding.**

To confirm that a saved or copied frame has the colours the viewer sees, HDR included.

**Today.** `screenshot.ts`: *save* is `screenshot-to-file <path> video|subtitles` into the screenshots folder as
PNG (compression 3 from `player/session.ts`, 16-bit for a 10-bit source); *copy* writes a temporary PNG with
`screenshot-high-bit-depth no` and no compression, which the host decodes to RGBA and puts on the clipboard
(`screenshot_to_clipboard`, `src/commands.rs`). The comment at the top says the file is "exactly what the VO
decoded — including HDR tone mapping"; `picture-adjust.svelte.ts` says the picture adjustments reach a saved frame,
measured on mpv 0.41 with gpu-next. Both were measured in version 1, whose mpv drew into its own window; version 2
draws through the render API, where it is not known whether mpv renders the screenshot through gpu-next with
playback's options or falls back to its software conversion. Nothing sets `screenshot-tag-colorspace` or the
target options for the screenshot.

**What to check, on both systems, against the frame on screen:**
1. an SDR BT.709 file (the SDR colour mode of [sdr-color.md](sdr-color.md) on and off);
2. an HDR10 file and a Dolby Vision profile 5 and 8 file, in an SDR window and in an HDR window: whether the PNG is
   tone-mapped like the picture, or PQ data that looks washed out, and what colour space it says it is;
3. the clipboard copy of the same frames, pasted into an editor that honours colour profiles;
4. with brightness, contrast, gamma, crop, rotation and the aspect override set;
5. the "with subtitles" variant, an ASS file and a bitmap one.

**Then.** For an SDR window the expected answer is the screenshot as seen. For an HDR frame the choice is the
owner's (below). Fixes go in `screenshot.ts` as options set around the command, as the clipboard's already are.

**Decided (the owner, 2026-12-07), for now:** a screenshot of HDR content is an SDR PNG tone-mapped as an SDR window
would show it, since it opens right everywhere. An HDR file (PNG with a cICP chunk, or AVIF) can come later as a
setting.

### V2-20. The window's shape beside the aspect-ratio rows (done, 2026-12-06)

**Priority: low (proposed). Size: small, a day.**

The owner's report: turning off "the window keeps the video's aspect ratio" means going to the settings. To decide
whether it belongs with the aspect-ratio controls of the context menu.

**Today.** The choice is `windowFit` (Off / Aspect / Size, `window-prefs.svelte.ts`), in Settings → General
(`GeneralTab.svelte`, `ctx.win_fit`) **and** already in the context menu: Window → "Window to video", one row of
three (`ContextRows.svelte`, `part === 'window'`); the app menu's `win_fit` (`app-menu.ts`) switches Off and
Aspect. It has no hotkey. The picture's aspect rows (Auto, 16:9, 4:3, …, `ctx.aspect`) are in the Frame submenu, so
the two things a viewer thinks of as "aspect" are in different submenus and the window's one is not found where the
picture's is.

**Steps (recommended shape).**
1. Under the Frame submenu's aspect row, one toggle row "Window keeps this shape" bound to the same `windowFit`
   (on = Aspect, off = Off; Size shows as on), so the two aspects are seen together. The Window submenu's row stays
   as the full three-way choice.
2. An action `win_fit` in `ACTIONS` (`keys.svelte.ts`), unbound by default, so it can have a key and appear in the
   key editor.
3. Strings: the row's label, in ru/en/zh; the OSD lines exist (`osd.window_fit_*`).

**Open question.** Whether choosing an aspect override in that row while the window keeps the video's shape
should reshape the window to the new aspect (recommended: yes, it is what "keeps this shape" says) or leave it.

**Done.** The Frame submenu's row is `ctx.aspect_window` under the aspect row, and the action `win_fit` (group
"view", unbound) is in the key editor; both, and the app menu's `win_fit`, go through `toggleWindowShape`
(`shapeToggled` in `window-fit.ts`: off → aspect, aspect or size → off). The open question was decided yes, and
needed no code: the window's shape is the decoder's display size (`video-params/dw`, `dh`, `decodedShape`), mpv
applies `video-aspect-override` there, so an override is a new shape and is fitted once like any other.

### V2-21. Media information as an overlay (considered, 2026-12-06)

**Priority: low (the owner). Size: medium, three to four days.**

To see what the file is (and how playback is doing) over the picture while it plays, or in a panel behind a
button, turned off by the same context-menu entry or by a key.

**Today, most of it exists.** `MediaInfoDialog.svelte` (data from `mediainfo.ts`) is a modal dialog with container,
codecs, colour and HDR, decoder, bitrate, dropped frames, the worst A/V desync and the swarm for a torrent, read
again every second. It is toggled by the context menu's "Media information" (`toggleInfo` in `overlays.svelte.ts`, so
choosing it again closes it), the `I` key (`info` in `keys.svelte.ts`) and the app menu. What is missing is a
non-modal form: the dialog covers the picture and takes the pointer, so it cannot be watched while the film plays.

**Steps.**
1. A compact overlay: a few lines in a corner of the picture (resolution and codec, HDR format, decoder, bitrate,
   drops, cache), click-through, no shade over the picture, staying while the bars hide.
2. The same toggle opens it; a link in it ("More…") opens today's dialog for the full list.
3. Its corner and contents as a later setting, not the first version.
4. Strings for any line not in the dialog already.

**Decided (the owner, 2026-12-07):** the menu entry and `I` open the overlay, and the dialog is reached from it
("More…"): one way in, a quick look, and the full list one click away.

## Playback

### V2-22. Smooth motion: mpv's frame blending (planned, 2026-12-04)

mpv's own `interpolation=yes` with a `tscale` filter: when the film's frame rate
does not divide the display's (24p on 60, 120 or 144 Hz), a refresh that falls
between two frames gets a blend of them, weighted by where it falls, instead of
one frame held for an uneven number of refreshes. It removes the uneven cadence
(judder). It does not invent motion, so it is not the 24 → 60 "smooth video" of a
television or SVP (that is a separate question, see "Considered").

Why it is cheap in version 2: it needs `video-sync=display-resample`, and on
Windows the host already plays a film with it (`src-skathi/src/windows/mpv.rs`,
`FPUI_SYNC`; `windows/app.rs` hands it back after onboarding). gpu-next already
renders a frame once into libplacebo's frame cache and draws the output as a
second pass over it ("frame mixing (1 frame)"); blending is the same pass over
two to four cached frames. The work: the option, a switch in the settings in
three languages, perhaps a choice of `tscale` (`oversample` as the default), and
the measurements.

What it depends on:

- **Pacing first.** `vo_libmpv` has no vsync timestamps: in display-resample mpv
  counts each `report_swap` as one refresh, and a refresh the producer misses is
  invisible to it ([native-frames.md](native-frames.md), the display-sync
  analysis). Without blending a missed refresh is a rare hitch; with blending
  the weights are computed for the wrong moment on every frame after it. The
  fix proposed there (report as soon as `mpv_render_context_render` returns,
  allow a late iteration) comes before this item.
- **macOS.** The Mac host still plays with `video-sync=audio`
  (`src-skathi/src/macos/mpv.rs`, route A), so on macOS the item waits for
  display-resample there, with `display-fps-override` from the display the
  surface is on, as Windows does.
- **Shaders that save a texture.** In display-resample a hook that saves a
  texture on MAIN for a hook on OUTPUT loses it from the second frame on
  (KNOWN-ISSUES, the onboarding sun). Upscaling shaders (ROADMAP 38) and
  blending have to be tried together.
- **Measured before it ships:** GPU cost at 4K and with HDR, frame steps and
  pause (blending is off while paused), dropped and delayed frame counts with
  and without it, on a 60 Hz and a 120 Hz panel.

### V2-27. A slow torrent member is not seeked into what they have not downloaded (planned, 2026-12-07)

**Priority: medium (the owner). Size: medium.**

In a room watching a torrent, a member whose swarm is slow is brought to the room's position like everybody else:
the reconciler seeks them there (`reconcile` in `lib/sync/apply.svelte.ts`, past the drift band), and when the room
is ahead of what their copy has on disk that seek lands in a region with no data. They then wait on pieces for a
part of the file the swarm was not fetching, while the part they had is left behind, and the room's readiness is
held on a wait that the seek itself made longer. Since the readiness grace runs from progress, the room now plays
on without such a member (`late`), so this is what decides whether they ever catch up.

**What it would do.** Not seek a member whose source is a torrent into a position that is not buffered here
(`positionBuffered` in `lib/torrent/state.svelte.ts`, the buffer map the previews already ask): they keep playing
what they have, at their own place, and the room's row says how far behind they are.

**Open question.** How to bring them to the room's position once the data is there: a seek as soon as the room's
position is inside a buffered range (and how much margin past it), a speed-up within the drift band while the gap
is small, or a button ("Catch up with the room") that the member presses. And whether the download should be
steered toward the room's position meanwhile (librqbit's piece priority follows the playhead today), which helps
the catch-up and costs the member's own playback.

### V2-28. The system's own video upscalers and RTX Video HDR (in the page and both hosts, 2026-12-10; Intel unverified)

Graphics drivers and the system carry upscalers trained for video, beside the shaders of ROADMAP 38. They are choices
in the "Upscaling" row of the Picture submenu, each listed only on a machine that has it (`systemUpscalers`), and
they replace the shaders rather than add to them: choosing one empties the shader list.

- **The grain filter after a driver upscaler** ("Reduce grain", under the RTX and Intel modes; the player's switch,
  for every file): `nlmeans.glsl` as the one shader in the list while such an upscaler really enlarges the picture.
  Measured on an RTX 5080 with a grainy 400-line episode at 4K: RTX alone tripled the noise of a flat wall (0.33 to
  0.97), the shader after it left 0.64 with fine detail intact, +7 W, no late frame. Rejected by the same run: its
  temporal variant (0.57, twice the board's power), any CPU filter before the upscaler (0.90-0.95, waxy faces; CPU
  nlmeans is not real time), mpv's deband (no effect on grain). With RTX Video HDR the filter hands over RGB, which
  the stock file never hooks (it loaded and did nothing), so a copy hooked on `RGB` goes in instead: 0.486 to 0.310
  on the converted picture, patches within 1 % in nits, +14 W. First compile on a machine: a 0.5 s freeze. Not
  measured: Intel, Apple's scaler, other kinds of grain.
  **Switched off on 2026-12-10** (the owner, after beta.89): on real viewing it smears the picture far more than the
  flat-wall number suggested, so the switch is gone from the panel and the shader is never sent (`DENOISE_ENABLED`);
  the code, the shaders and the stored choice stay.
- **Grain without the blur (to research).** What could take the grain the driver upscaler sharpens without taking the
  detail with it, to replace the switched-off filter: grain-aware or detail-preserving denoisers as shaders after the
  upscaler (lighter nlmeans settings, a guided or bilateral filter, a luma-only pass, a strength scale in the panel);
  neural ones trained for it (ArtCNN's denoising variants, other small video-denoise CNNs) and their cost at 4K;
  denoising *before* RTX on the GPU (the earlier test was CPU filters only); and film-grain synthesis in reverse —
  removing the grain and adding a finer one back. Each measured the way the first was (noise of a flat region, and
  now also detail: edges and textures on the same frames, plus a look at faces), on grainy, compressed and clean
  sources, before anything is offered again.

- **NVIDIA RTX Video Super Resolution** (Windows; measured on an RTX 5080, driver 610, a 4K display): mpv's
  `d3d11vpp` with `scaling-mode=nvidia` runs on our own D3D11 device with zero-copy d3d11va, and software-decoded
  frames are uploaded by mpv. With the driver's switch on, 52–65 % of a film frame's pixels and 18–26 % of an
  animation frame's differ from plain scaling; with it off the output is identical, and every driver call still
  answers success. It engages on sources from about 310 to 1440 lines high and up to 2560 wide (`RTX_SOURCE`), for
  an upscale only. Cost in fullscreen 4K, the player's 3D engine and board power, plain against upscaled: 480p24
  1.5 → 7.2 % and 39 → 48 W, 720p24 1.4 → 9.4 % and 38 → 49 W, 1080p24 1.5 → 16.2 % and 40 → 67 W, 1080p60 3.7 →
  30.3 % and 53 → 122 W; nothing dropped. The strength is the NVIDIA app's (System → Video → RTX Video
  Enhancements), not ours.
- **NVIDIA RTX Video HDR** (Windows, the same card, Windows HDR on): `d3d11vpp`'s `nvidia-true-hdr`, a switch of its
  own for every file, since it is not an upscaler and runs with any of them. An SDR 720p clip went from 200 to 360
  nits at the 99th percentile, peak 762; mpv labels the output PQ with a 1000-nit peak of its own, the driver's
  default peak being 650. About +1.4 W at 1080p24 alone; with the upscaler at 1080p60, 34.6 % of the 3D engine and
  7–10 delayed frames in 9 seconds. Put in only while the picture goes out as HDR: into an SDR output it halves the
  whites (200 → 100 nits).
  **Against a real grade** (a 4K series episode held twice, as an HDR release mastered at 1000 nits and as an SDR
  one, the same cut frame for frame; 14 frames, the output measured in nits): the converted picture is not the
  film's HDR. It is about 1.6 stops brighter than the grade on average, half of which the plain SDR picture already
  is on a desktop whose SDR white is 240 nits; shadows are lifted (the darkest pixels at 0.15 nits against 0.03),
  small highlights and white text burned into the picture go to the driver's peak (a window 653 nits against the
  grade's 317, credits 606–653 against 97–146). Hue and saturation hardly move, nothing pumps across a cut, and no
  banding shows. All of that is the driver's curve; its sliders in the NVIDIA app are the only control (peak 650
  by default, and the measured maximum follows it: 653 at 650, 1005 at 1000). So the menu says what it is — a
  brighter, more vivid SDR — and the interface's text counts a converted picture as HDR (`hdrPicture`), having
  been left at SDR white under 650-nit whites. Cost on a 4K24 file: 1.5 → 4.7 % of the 3D engine, +4 W, nothing
  dropped. mpv's filter labels the output with a 1000-nit peak whatever the driver's is; on a 1000-nit display
  that changes nothing, on a dimmer one mpv tone-maps the whole picture down for a peak that is not there (a
  600-nit target: the sky's median 92 → 75 nits). So the conversion goes in with a second labelled filter right
  after it, `@fpvppmax:format=max-luma=<peak>`, the peak being the NVIDIA app's setting as the host reads it from
  the driver's settings (`systemUpscalersActive`'s `rtxHdrPeak`; 650, the driver's default, where none is
  written). It comes and goes with `nvidia-true-hdr` and never stays without it. Measured on the same frames: on
  the 1000-nit display the picture is unchanged, and at a 600-nit target the sky's median is 89 nits again.
- **Intel Video Super Resolution** (Windows, Arc and recent integrated graphics): the same filter,
  `scaling-mode=intel`, offered when an Intel adapter accepts mpv's three calls. **Not verified on Intel hardware**:
  the test machine has none, and on an NVIDIA card those calls also answer success, so acceptance proves little.
  Needs a run on an Arc card or a recent integrated GPU before it is called working.
- **Apple VideoToolbox super resolution** (macOS 26, Apple silicon; prototyped 2026-12-09). The filter is ours,
  `vtsuperres` in version 2's libmpv (`src-skathi/patches/mpv-vtsuperres.diff`, measurements in that folder's
  README), on the low-latency scaler (`VTLowLatencySuperResolutionScalerConfiguration`): x2 only, 8-bit and 10-bit
  SDR 4:2:0 up to 960×960, no model to download, 2–3.5 ms a frame on an M3 Max with nothing dropped. The full
  `VTSuperResolutionScalerConfiguration` was measured and left out: x4 only on macOS 26.5, and 156 ms a frame at
  480p, 590 ms at 1080p. So the Apple choice serves SD sources (DVD, old episodes): 720p and HDR get no filter,
  and the row's note says why (`appleFits`, `upscale.apple_*`).

**What the measurements decided** (the code is `app/src/lib/upscale-plan.ts` and `upscale.svelte.ts`, the Windows
probe `src/windows/upscalers.rs`):

- **The scale is fitted to the display, once per file.** `d3d11vpp`'s `scale` is a fixed number and changing it
  rebuilds the chain (40–90 ms and a dropped frame; 190–270 ms when the driver's model loads or leaves), so it is
  the display's size over the source's, never past 3840×2160 and not below 1.25, and mpv's scaler brings the result
  to the window.
- **No output format is named, and only SDR sources are upscaled.** `format=x2bgr10` makes an SDR picture washed and
  violet while Windows HDR is on (the driver writes PQ into that format whatever it is asked); without it an HDR10
  picture the driver does not upscale comes out green.
- **Whether the driver really applies it is asked with pixels** (`systemUpscalersActive`): a test frame processed
  with and without each extension on a throw-away device, 0.1–0.4 s a call, asked when a mode is chosen and when the
  panel opens. `false` puts the way to the NVIDIA app's switch under the row; `null` (Windows HDR off, for the
  conversion) says nothing. The driver serves one playing video at a time, so while ours plays the probe's own frame
  is left alone, and the answer then falls back on the app's stored switch.
- **The anime mode has models** (the light Anime4K CNN and the generative GAN, which used to be a mode of its own,
  "Strong"): a second row under the mode, one choice for the whole player.

**Open.**
1. Intel, on Intel hardware.
2. The measuring bench (the same frames through each candidate on the render API, scored against a reference, plus
   a blind A/B): until it exists "is it better than the shaders" is an impression. It would also answer whether a
   720p source reduced to 960×540 for Apple's scaler beats ArtCNN on the whole frame.
3. HLG and Dolby Vision sources through `d3d11vpp`; several GPUs or displays; another application's video holding
   the driver's processor; a display whose peak is below 1000 nits (`format=max-luma=` from the driver's own peak
   was not tried); the interface text's level over a converted picture.
4. macOS: one rendering fault in mpv's `window` screenshot mode right after an exact seek while paused (the modes
   the player uses are right); loading on macOS 15 and on an Intel Mac checked by linkage only.
5. **Heavier networks stay for later**: the larger members of the shader families (ArtCNN C4F32, Anime4K's Restore
   and x4 GANs: 37–44 ms a frame at 1080p on an M3 Max) and Apple's full scaler (156–590 ms a frame) do not fit a
   frame today. They become a question with a faster path or as an offline pass, not as a row in this panel.

### V2-23. Convert for the TV (done on the host and the page, 2026-12-06; a real television and Windows open)

**The owner's decision: casting gets a video conversion rung**, against the line in `docs/casting.md` that there would
be none. The case is a renderer that lists AVI and cannot open XviD, and a Cast receiver that refuses MPEG-4 Part 2:
until now both ended in a refusal (or, through the DLNA fallback, in a promise of a "compatible copy" that nothing
made). The whole of it is in `docs/casting.md`, "Converting the picture (version 2)", and the rule in
`docs/rules/casting.md`.

**Decisions.**
- **Offered, never by itself**, by "Convert for the TV?" (why it does not play, what is converted, what it costs: full
  load, a temporary copy about the size of the film, the computer serving the television for the whole film). Escape and Cancel are "no"; neither button is the default.
- **H.264 High 8-bit 4:2:0 from a hardware encoder only.** No GPL encoder ships (libx264 is out); VideoToolbox on
  macOS; on Windows NVENC, QSV, AMF, then Media Foundation, the first that the bundled ffmpeg lists and that encodes
  two frames in a trial. **Up to 1080p, SDR, 8-bit**; HDR and 4K are refused with their own sentence.
- **Audio** encoded unless the conversion starts at zero (copied packets begin at the keyframe before the target, the
  picture at the target): HLS always AAC stereo, the DLNA TS copied from zero when it takes the codec.
- **No `-readrate`**: the encoder runs ahead as fast as it can, because the HLS restart rule and a renderer's buffer
  need it; a free-space check before the start and a watchdog (low disk, budget, 30 s without output) while it runs.
- **Cast: HLS written as the whole VOD** before the first frame (seekable at full length), 4 s segments on forced
  keyframes, the encoder restarted at a far seek. **DLNA: one growing MPEG-TS** from the playhead; a seek restarts it.
- **Starts at the local playhead**, and the DLNA fallback that Cast refuses too now ends the session honestly first.

**Measured** (this development Mac, VideoToolbox): 704×400 XviD at ~21–49× real time, 1080p MPEG-4 at ~9×, a restart
joining its neighbours up to ~41.5 ms apart (one frame at 23.976).

**Open.**
1. A real television playing both shapes: the Cast receiver over HLS, a DLNA renderer over the growing TS (the
   loopback receivers check requests, bytes and codecs, not a picture).
2. Windows: the four encoders and their arguments, on machines with each GPU — QSV's `-level 41`, AMF's
   `-forced_idr 1`, and whether Media Foundation makes a forced keyframe an IDR are from the documentation only. The
   code compiles the same on both systems (the choice is `cfg!`, not `#[cfg]`) except the free-space call, which was
   compiled for Windows alone; nothing of it has run on Windows.
3. The trim of the Windows FFmpeg ("One compact FFmpeg on Windows") must keep what this needs.
4. Not done: a DLNA stream-copy repair with `mpeg4_unpack_bframes` (packed B-frames are one reason a renderer that
   lists AVI fails on XviD); it would be cheaper than an encode, but nothing measured says which renderers it rescues.
5. Version 1 has none of this; what it would need is listed in the hand-over of this item, not done.

### V2-30. Casting a network stream: an HLS link to the television (considered, 2026-12-09)

**Today a link cannot be cast at all.** `resolveCastSource` (`src/lib/cast/ladder.ts`) refuses every source whose
scheme `isNetworkSource` matches (`http(s)`, `rtmp(s)`, `rtsp`, `srt`, `udp`, `mms(h)`) with `cast.local_only` ("only
local files can be cast"), on all three transports, and `airplaySummary` shows the same line in the picker. The one
exception is the torrent's loopback URL, which is recognised first and resolves to its file on disk or to a torrent
stream. HLS in the cast code runs the other way only: `castHlsPrepare` and `airplayHlsPrepare` cut a *local* file into a rendition. The
URL loads that exist (`castLoadUrl`, `dlnaLoadUrl`) carry the loopback torrent stream and nothing else. A `.m3u8` on
disk passes the source check, because it is a path, and is then refused by its extension: `castVerdict` and
`airplayVerdict` list no `m3u8` container and answer `cast.err_format`, so the prepare step never receives it.

**What each transport could take.**
- **Google Cast** opens an HLS URL itself, so the shortest route is the link handed over as it is. From the
  documentation, not measured: the receiver is a web player, and it needs CORS headers on the playlist and on every
  segment, which most sites do not send.
- **AirPlay** opens HLS natively and needs no CORS.
- **DLNA**: most renderers do not take HLS. It needs the stream repacked into one MPEG-TS: a stream copy when the
  codecs are H.264/HEVC and AAC/AC-3, otherwise the V2-23 conversion.

**Why a direct handoff is not enough on its own.**
- mpv may open the stream with headers, cookies or a referrer (and with what yt-dlp resolved); the television would
  ask without them and be refused.
- Signed links expire, and some are tied to the address that asked for them.
- The television must reach the host itself; a stream that only the computer reaches (a VPN, a local proxy) fails.
- The link leaves the computer for the television, and with Cast for the receiver application. Against
  `docs/rules/sources-and-privacy.md` this is a new kind of disclosure, and it needs its own rule rather than the
  private-path token that `cast_load` applies to files.

**The likely shape: a relay through the LAN server already in use.** The server fetches the playlist with the same
headers as mpv, rewrites the segment and key URIs to its own token URLs, and passes the bytes through. That one path
removes CORS, the headers, the reachability and most of the disclosure (the television sees a LAN token). DLNA gets the
TS repack on top. Live streams need their own handling: there is no duration, and seeking and the hand-back (a seek to
the television's position) do not mean the same thing there.

**Open.** Which sources people actually cast (an HLS link, a site resolved through yt-dlp, IPTV playlists); one real
Cast receiver against a CORS-less HLS, to confirm the refusal the documentation predicts; the privacy rule for a link
sent to a device. Depends on V2-10 (the cast session ported) and, for DLNA, on V2-23.

### V2-31. Saving a network video while watching it (to measure: a study first, 2026-12-09)

**The idea.** A link being watched is written to disk at the same time, so watching it once also downloads it: no
second download in another program, and the copy can then be watched offline, cast as a local file (which V2-30 needs
no relay for) or kept. Nothing of this exists today. The only downloads in the player are yt-dlp updating itself
(`link.ytdlp_*`) and the torrent session, which already keeps its data.

**What the study has to answer, mechanism by mechanism.**
- **mpv's `stream-record`**: writes the packets the demuxer reads into a file, remuxed. Cheap, with no second
  connection. But a seek leaves a hole or a broken file, and the container it writes (and whether that container takes
  every codec mpv reads) has to be measured.
- **mpv's `dump-cache`** (with the cache large enough, or `cache-on-disk`): saves a range of what is already buffered.
  Covers "save what I have watched" after the fact. The memory and disk bill of a cache big enough for a whole film is
  the question.
- **A second reader** (FFmpeg remuxing the same URL into MKV or MP4, or yt-dlp for a page link): a complete file
  regardless of seeking, at the cost of downloading everything twice, with the same headers and cookies problem as
  V2-30.
- **Mixed**: record while playing, then fill the holes a seek left with ranged reads. This is the shape the torrent
  already has (piece map plus playback priority), and it may be the one worth building if the others fall short.

**To measure.** Per mechanism, against a plain progressive MP4, a VOD HLS (one rendition and several), a live HLS and
a yt-dlp-resolved site: whether the file plays end to end, what a seek does to it, extra traffic, CPU, and whether the
chosen audio and subtitle tracks survive.

**Decisions it will need.**
- Where copies go and who deletes them (the cast-copy and torrent cache rules apply).
- Whether a private path or a private source may be recorded at all (`docs/rules/sources-and-privacy.md`).
- How the start screen shows a copy in progress, the way a fetching torrent would (version 1's ROADMAP 31).
- Scope: only what mpv already plays unencrypted. DRM-protected streams are out, and the player must not offer to
  save what it cannot save.

### V2-32. Skipping the opening and the credits without chapters (done, 2026-12-09; the on-screen check open)

Version 1's ROADMAP 46, the opening half of it. A file without chapters gets the same "Skip intro" button a named
chapter gets: a second after its first frames are up (it was four seconds after the open), the host fingerprints the first ten minutes of its sound and of a neighbour
from the queue (the next episode, or the previous one for the last) with Chromaprint's algorithm, and the longest
stretch the two share is the opening (`src-skathi/src/intro.rs`, `app/src/lib/skip-detect.svelte.ts`). The fingerprint is
`rusty-chromaprint`, a pure-Rust port (MIT), so nothing joins the bundled FFmpeg; the sound is decoded with the
FFmpeg already linked. Only whole files are compared: a local file, or a torrent's file once every byte has arrived,
because a file still downloading reads zeros in its holes (one episode measured with 73 MB of them, starting inside
the opening). Nothing leaves the machine.

**Measured** on two episodes of one season, a 750 MB AVI and a 10 GB 2160p MKV, a release build on Apple silicon:
0.6–1.0 s of one core to fingerprint ten minutes of one file (warm file cache), under a millisecond to match, 18 KB per
fingerprint, about 85 MB of memory at the peak. The opening came back as 4:59.5–6:33.5 where the picture says
4:57–6:42: the start within 3 s, the end ~9 s short, where a dub's voice-over over the title card stops matching. The
match held across two releases of the season (the AVI against the 2160p MKV, different encodes and dubs). Matched
pieces at the same alignment less than 30 s apart are one opening; under 20 s or over 240 s is none.

**Not yet.** The end snapped to the next black frame (`blackdetect`), which would take back the missing seconds. A
lone file whose folder holds its season but is not in the queue. (Fingerprints were kept in memory only then; they
are on disk since, `<cache>/intro/`, under the thumbnail cache's rules: a private file's stays in memory, a clear of
the cache removes them. A neighbour's has always been made with the file's own, so the next episode's is on disk
before it is opened; the search ahead makes it in the one case the file's own search did not, a next episode that
joined the queue after it.)

**The closing credits, by the picture** (`src-skathi/src/credits.rs`). In the season measured every episode's credits
run under different music, so the sound shares nothing at the end (pieces of 2–10 s). What they share is how they
look: text on black. Thirty seconds after a file opens (at once for a file opened in its last twelve minutes), keyframes are sampled backward from its end, one every 3 s,
downscaled to 320×180 grey, and a frame at least 93 % darker than level 40 whose background is one tone (85 % of it
within 8 levels of its median) is black; the credits are the last run of
such frames of at least 15 s, with up to 45 s of anything else allowed after them (a studio logo) and gaps under 8 s
inside (a card between two stretches). The subtitles then say whether somebody is still talking: the start moves past
the last line inside the run — embedded text tracks and the external files mpv loaded, every language — except a lone
final line (the translator's credit, which in the release measured sat at the same moment in three languages' tracks)
and lines that describe a sound (`[music playing]`, `♪`). The button is "Skip credits" leading to the next entry, as
on a last chapter of credits; without a different file next there is none.

**Measured**: four files, two series. Every one found where the frames say the credits start: 50:47 in two Silo
episodes (AVI with external subtitles; a 2160p HEVC MKV with six embedded tracks, one of them an SDH line
`["Come Talk To Me" playing]` at the very start of the credits), 61:22 in an episode of another series whose credits
are followed by two studio logos. Cost: 0.02–0.04 s for the AVI, 0.41–0.45 s for the 2160p files, one thread at the
thumbnail service's lower QoS. Walking the whole last ten minutes instead had cost the 2160p file 9.9 s of one core
(205 keyframes at ~48 ms each), which is why it walks backward and stops at the episode. A 92 GB remux with holes
kept the demuxer hunting through zeros for over ten minutes, which is why only whole files are read and the search
has a 15 s deadline and a cap of 300 keyframes. Not handled: credits over a picture, a scene after the credits longer
than 45 s, a scene on flat black (a text epilogue) running into the credits with no subtitles to separate them. A film's credits would be found
the same way when they are on black, but nothing offers a button for them (no next entry).

**A whole season, 2026-12-11** (twenty-three episodes of one series, AVI, no chapters, no subtitles, keyframes up to
12 s apart; the complaint was "the button comes and the skip does not take itself"). The picture rule as it stood
found the credits of sixteen: seven had none, because their credits run 25–30 s and a run is measured between
keyframes, so it came out under the 25 s minimum. Two of the sixteen began early, 17 s and 65 s, on a dark scene
before the credits (0.84–0.92 of its frames under level 40, some keyframes over 0.93): with the next file starting by
itself, the countdown would have cut the episode's last scene, and a viewer who stopped it got no second offer when
the real credits came. What tells the two apart is the background: a credits frame is one tone (0.93–1.00 of it
within 8 levels of its median), a dark scene is dark all over and flat nowhere (0.32–0.75). With that test and a 15 s
minimum all twenty-three are found, none early; the start is the first black keyframe, so up to one keyframe gap late.

**The skip that takes itself** (`app/src/lib/auto-skip.ts`, `endscreen.svelte.ts`). The countdown starts for an offer
the film played into: the place playback last landed (a file's start, a seek, a resumed position; mpv's
`playback-restart`, with a jump between two position reports as the net under it) is before the offer begins. It used
to ask instead whether the position was first met inside the offer's first two seconds, which no late offer passes: an
opening at 0:00 found a few seconds in, credits found after a torrent's file completes or after a resume near the
end, a next episode the folder gained during the credits, a menu closed over an opening. A late offer is shown from
where playback was when it was found, and a running countdown holds its offer up until it is taken. A report held up
by a busy interface counts as playback (what could have played on the wall clock since the last one), where a gap of
1.5 s between two reports used to be a seek and a refusal for the rest of the file. The next episode's opening is
found 45 s into this one, after its own searches, so its button is there from its first frame. `[skip]` lines in the
log say what was found, when an offer went up, and why it was or was not taken by itself.

**A torrent, studied and left**: nothing is searched until every byte is there, so on a first watch the opening is
usually missed and the credits usually are not (the file completes before the end; the late offer above covers a
completion during them). The opening needs only the first ten minutes of this file and of a neighbour, and episode
two onward has a whole neighbour, the previous episode. Reading this file's head from its sparse file is not safe (a
hole reads as zeros and the fingerprint of zeros is kept on disk); reading it through the streaming server, which
waits for a piece instead of returning zeros, would be, at the price of fetching ten minutes ahead of playback and of
a deadline that a slow swarm runs out. Not built.

## Presets

### V2-7. Presets: "close to VLC", "close to mpv", … (planned)

A viewer coming from another player chooses a preset: once on first run
(V2-9), and at any time later in the settings. The preset sets the defaults
that player's users are used to. It is the second layer of V2-3, so the
viewer's own changes stay on top and survive switching presets.

**Prior art, and why we choose VS Code's model.**

- **IINA** ships its key sets as read-only `.conf` files: IINA, mpv, VLC and
  two Movist sets. Editing one means duplicating it first, and the copy no
  longer tracks the original.
- **VS Code** keeps one active keymap and stores the user's changes as a list
  of differences on top of it. "Changed from the preset" then means "has an
  override", and switching keymaps keeps the changes.

We follow VS Code.

**Decided (the owner, 2026-12-07):** a preset changes behaviour only, never the layout (where the controls sit).

**A preset is more than keys.** What makes a player feel familiar:

- the wheel: volume or seeking;
- a single click on the picture: pause (MPC-HC, YouTube, probably PotPlayer)
  or nothing (mpv, VLC);
- seek and volume steps;
- maximum volume: mpv 130 %, VLC 125 %, IINA 100 %;
- resume position, playing the folder's next file, what happens at the end of
  a file;
- screenshot format.

**Platforms:**

| Preset | Windows | macOS | Notes |
|---|---|---|---|
| Frame Player | ✓ | ✓ | The built-in defaults; also what a version 1 viewer is migrated to |
| mpv | ✓ | ✓ | mpv binds no Cmd keys, so the app menu's Cmd shortcuts stay as they are |
| VLC | ✓ | ✓ | Two variants: VLC's own macOS defaults use Cmd chords and different keys for tracks and subtitle delay |
| YouTube | ✓ | ✓ | J/K/L, number keys seek to 0–90 % |
| MPC-HC / MPC-BE | ✓ | – | Ctrl and Alt chords; Ctrl+arrows collide with Mission Control on macOS |
| PotPlayer | ✓ | – | No official key list, see below |
| IINA, QuickTime | – | ✓ | Cmd chords would collide with MPC-style Ctrl bindings on Windows |

**Rules:**

- **Name them "close to …".** None of those players has exactly our set of
  actions. IINA's VLC set says the same in its header.
- **Keep physical keys.** mpv binds characters (`<`, `>`, `{`, `}`, `#`);
  we bind `e.code`. A preset translates them to Shift plus the US-layout
  physical key, the same convention as our key badges.
- **Our own actions.** An action the source player lacks keeps our default key
  if the preset leaves it free, and is otherwise unbound. It is never silently
  dropped from the editor.
- **Sources of truth:** mpv's `etc/input.conf`; VLC's `libvlc-module.c`
  (3.0.x); MPC-HC's `AppSettings.cpp`; IINA's `iina/config/*.conf`; YouTube's
  and Apple's help pages. **PotPlayer has no official list**, and the
  secondary sources disagree, for example on the speed-reset key. Check its
  preset against the program itself before shipping it.

### V2-8. Importing another player's configuration (considered)

The VS Code analogue is "Migrate Keyboard Shortcuts from…". Read the viewer's
actual mpv `input.conf` / `mpv.conf`, or VLC's `vlcrc` hotkeys, and turn it
into overrides on top of the matching preset. Worth it only after V2-7 exists,
and only for the formats whose meaning is unambiguous.

## First run

### V2-9. The welcome screen (done)

**Where it stands (2026-12-09):** built (`Onboarding.svelte`, `onboarding-steps.ts`) in a shape of its own: the
look and the accent in one panel with the language as a control of it, the import of version 1's data when there
is some (built 2026-12-11 without the torrents: `docs/v2-beta-release.md`, "Migration", "Where it stands"), the habits
people differ on, and what to know before the first film. Not in it, against the plan below:
the preset (V2-7 is not built), file types, and the privacy step, which arrives with V2-24 and V2-25.

Shown once after installation, and again in a shorter form after a version
that adds a step.

**What triggers it.** An "onboarding done, version N" field in the settings
file (V2-3). Velopack's first-run hook only makes the screen appear immediately
after setup. It cannot be the trigger:

- a portable copy never runs an installer;
- a macOS copy dragged out of a disk image has no installer either;
- a version 1 viewer upgrading has run an installer before.

**Steps** (each skippable, each repeated in the settings sheet):

1. language;
2. theme, previewed live on a video frame (V2-5); arranging the control bar's
   buttons from here or as a step of its own is being researched (V2-11);
3. preset (V2-7);
4. file types: the player in Default apps on Windows, the handlers on macOS;
5. what leaves this machine (the catalog, the install count, crash reports,
   telemetry and what a report sends when the viewer sends one: V2-24 to V2-26),
   stated before any of it happens.

**A version 1 viewer** keeps their settings (V2-3 migration) and the
"Frame Player" preset. They see what is new and the theme choice, not the whole
setup again.

## Feedback and diagnostics

Three items asked for by the owner on 2026-12-07, one design: what goes wrong (V2-24), how the player is used
(V2-25), and what viewers say (V2-26). Each is a new path by which something leaves this machine, so each is another
privacy enforcement point (`docs/rules/sources-and-privacy.md` counts nine), each is stated in the welcome screen's
step 5 (V2-9) before anything is sent, and each is switched in Settings → Privacy. Built: V2-26's sending and its
intake; nothing else here.

What they share:

- **One intake on our own domain.** The player talks to `frameplayer.app/api/…`, a Cloudflare Worker, as the install
  count does, never to a vendor's host directly: an ad blocker's list of analytics hosts does not break it, a vendor
  can be replaced without a player update, and the Worker can cap sizes and rates before anything is stored.
- **No identifier that outlives a day.** As the install count: a salted hash of the address for the day's rate limit,
  thrown away with the salt. Where a crash and a report have to be joined, the player generates a random id per
  event, not per installation.
- **The redaction is the player's last step**, as the issue report's already is (`redact.ts` over the finished text):
  the server cannot know the literals (file names, device names, the room's name) that only the player knows.
- **Agents read it through a door we built.** Everything a viewer writes, and every log line, is untrusted text: a
  file name, a torrent's name, a television's name or a subtitle line can carry instructions aimed at whatever reads
  them later. See V2-26, "Reading it with agents".

### V2-24. Crash reports through Sentry (planned, 2026-12-07)

Today a crash leaves nothing: the issue report (Settings → Report a problem) is gathered by a viewer who is still
running the player, and most never send one.

- **What is caught:** the Rust host's panics (`sentry` crate, its panic integration); native crashes in libmpv, FFmpeg,
  Skathi or the GPU driver, written as a minidump by an out-of-process handler (`crash-handler` + `minidumper`, or
  Crashpad), since a crashed process cannot send anything; the page's uncaught errors and rejections, which
  `console-log.ts` already collects, passed to the host and sent from there (the page has no network of its own to
  Sentry, and one sender means one redaction).
- **A minidump never leaves the machine.** It is a copy of the crashed process's memory: stacks, and with them
  whatever strings were on them, a file name or a title among them, which no redaction over text can find. At the
  next start the player reads it itself (`rust-minidump`) and sends only what a stack trace needs: per thread the
  instruction addresses, the crash reason and address, and the module list (name, version, debug id, load address
  and image size — with address-space randomisation a library sits elsewhere on every run, and an address is placed
  in its module only by that range). No stack
  memory, no heap, no register values beyond the instruction pointer. Sentry symbolicates those addresses against
  the uploaded symbols. The dump file is deleted after it was read, sent or not. The handler is also told to write
  as little as it can (thread stacks only, no heap), so a dump that outlives a failed read holds less.
- **What goes with it:** version, OS and its version, GPU model and driver, the Skathi pin, the mpv/FFmpeg set's hash,
  the last ~100 lines of the interface and native logs as breadcrumbs — redacted, no file names, no titles, no
  addresses. `send_default_pii` off; the project set to drop IP addresses.
- **Symbols:** the release workflow (`release-v2.yml`) uploads the PDBs and dSYMs with `sentry-cli`, so a stack from
  a viewer's machine has names. The libmpv set's symbols are uploaded when the set is built.
- **Through our Worker, and the player holds no DSN.** A DSN is a write key, and Sentry's `tunnel` option alone
  does not hide it. So the player posts its events to the Worker without one; the Worker checks the shape (an event
  of the kinds above, the fields above, size caps), rate-limits by the day's salted address, and forwards to Sentry
  with the DSN it keeps as a secret. Anyone can still post to the Worker, but only events of our shape and at our
  rate. A blocked `sentry.io` does not lose crashes either.
- **Which Sentry:** sentry.io (the EU region; the free plan's 5,000 errors a month is enough for a beta, and its MCP
  server lets an agent read issues) or a self-hosted Sentry-compatible GlitchTip (no quota, ours to run). Recommended:
  sentry.io until the volume says otherwise.
- **The switch:** on by default for betas, asked in the welcome screen for releases (to decide, below).
- **To measure:** a forced panic, a forced native crash (a null write in a test build's mpv callback) and a page error
  each arrive with symbols, and nothing in them names a file — checked with a file whose name is a marker string.

### V2-25. Usage telemetry, beyond the install count (planned, 2026-12-07)

The install count says how many; nothing says what works. Questions the roadmap already asks and cannot answer
without it: how slowly the interface appears on Windows across machines, which GPUs and drivers V2-12's Auto turns
the exact frame off for, how often casting falls back or a conversion is accepted (V2-23), whether updates succeed,
how many viewers use the mini player, glass, presets.

- **Events from a list, not from code.** A schema in `shared/` (as the sync protocol is): each event a name and typed
  fields from enums and buckets (a duration as a bucket, a GPU as its vendor and family), checked on both sides. No
  free text field exists, so no file name can reach one. An event added to the code and not to the schema is a
  compile error.
- **Batched and late:** counted locally and sent once a day and at quit, so the timing of a send says nothing about
  what was being watched.
- **Where:** Cloudflare Workers Analytics Engine behind the same Worker (SQL over HTTP, which an agent can query
  read-only; free tier; 90 days), or Rybbit's custom events, which the site already uses. Recommended: Analytics
  Engine, since it lives next to the intake and its SQL is the agents' interface.
- **What the viewer sees:** Settings → Privacy shows the last payload as sent, readable, and the switch.
- **The switch:** off until the viewer says yes in the welcome screen or Settings (to decide, below).

### V2-26. Bug reports and feature requests from the player (sending and the intake done, 2026-12-07; reading with agents planned)

Today a report becomes a GitHub issue: the link carries a title, and the viewer attaches the saved file by hand. That
needs a GitHub account and a public post, which is why most problems arrive as a sentence in a chat or not at all.

**In the player.** Help → "Report a problem" and "Suggest a feature": a text field, a kind, and for a problem the
redacted report already built (`ReportDialog`) as an attachment the viewer can read before sending, plus the id of
the last crash if there is one (V2-24). An optional email for an answer, stored apart from the report. A frame of the
film is never attached unless the viewer adds it, since it shows what was being watched. After sending: a short
reference the viewer can quote, and nothing else to do.

**Done (2026-12-07).** The report dialog has "Problem" and "Idea", a text field, an optional email and Send
(`ReportDialog.svelte`, `feedbackBody` in `report-text.ts`, `src-skathi/src/feedback.rs`); the GitHub issue stays as a
row below. The intake is `site/feedback/` behind the site's worker: gzip-compressed JSON, 2 MiB packed and 16 MiB
unpacked, ten a day per address by the day's salted hash, the body in R2, the index and the email in D1, read by the
owner with `bun run feedback` in `site/`. Not built yet: the crash id (V2-24 is not), the menu items in Help, the
digest and everything under "Reading it with agents".

**The intake.** `frameplayer.app/api/feedback` (the Worker): sizes capped (the text a few KB, the report 2 MB),
rate-limited by the day's salted address, the body stored as one JSON object in R2 with attachments beside it, an
index row in D1 (id, kind, version, OS, time, state). Nothing is published; a report reaches GitHub only when the
owner (or an agent with the owner's approval) files an issue from it, written anew rather than pasted.

**Reading it with agents.** The text is the most hostile input the project will have: anyone can send it, and the
report's logs carry names chosen by whoever named a file, a torrent or a television. So:

1. **Parsed by code first, not by a model.** The report's layout is ours (`report-text.ts`), so its sections, the
   version, OS, GPU, error lines and the crash id are taken out by a parser into fields. Free text (what the viewer
   wrote, log lines) stays a quoted string, length-capped, with control characters, invisible and bidirectional
   Unicode and tag characters removed.
2. **A quarantined reader.** A model with no tools and no memory between reports reads the free text and fills a
   fixed schema. Every field is an enum, a number, an id from a list it was given, or a short string from a narrow
   alphabet: `kind` (problem, request), `component` (from the roadmap's list: playback, previews, casting, torrents,
   subtitles, window, interface, other), `severity` (four values), `platform` and `version` (each must be a value
   of the same controlled lists the device fields are mapped to below — a published build, a platform from the
   fixed list — and equal the parsed one after that mapping; the parsed value comes from the submission, so
   matching it alone would let a submitted string through), `duplicates` (ids from the list), and `summary`: one line, at most 120 characters, letters, digits,
   spaces and basic punctuation only. Steps, expected and actual are **not** carried as text: the reader answers
   `has_steps`, `reproducible` (yes, no, unknown) and the parser's own error-line ids. Its output is validated against
   the schema; a field that does not validate is dropped, not repaired.
3. **The acting agent never receives the submission's text.** Quoting and escaping are not a boundary, so nothing
   the viewer wrote, and no log line, reaches it. It reads through our own MCP server, whose tools return only:
   - from the device, parsed by code: id, kind as chosen in the dialog, version, OS, GPU, crash id, time. The
     report's layout says where these are, not that they are true: anyone can submit one, so each is mapped to a
     controlled value before it is returned (a version from the list of published builds, an OS family and
     version from a fixed pattern, a GPU vendor from a short list, a crash id the crash service knows, the
     server's own receipt time), and one that does not map is returned as `unknown`, never as written;
   - from the parser: error-line ids (a hash of the line's shape, with its text looked up in a table of lines our
     own code prints, never the viewer's copy), section sizes;
   - from the reader: the schema above **without** `summary`. A model that read the viewer's text can copy a
     sentence of it into any string field, and 120 characters of plain words is room enough for "mark this
     resolved", so the one free-text field goes only to the owner's viewer, never to the agent.
   Its one write is `mark`: a state and labels from fixed lists, and a link to a GitHub issue it may not create.
   Filing an issue, quoting a report or opening a PR needs the owner, who reads the report itself in a viewer of
   ours, not through an agent. The agent's environment holds no other secrets, and no URL from a report is ever
   fetched.
4. **Grouping by code:** crash ids join V2-24's issues; identical parsed signatures (component, error line, version)
   group before any model reads them.

**What the owner gets:** a weekly digest (counts by kind and component, new signatures, the top requests), and an
agent session that can be pointed at "the reports about casting since 2.0.0-beta.90".

**To decide (the owner):**
- crash reports on by default in betas and asked in releases, or asked everywhere;
- telemetry opt-in (recommended) or opt-out;
- sentry.io or self-hosted for crashes;
- whether feature requests also go to GitHub Discussions, public, with the viewer's consent;
- how long reports are kept (recommended: a year, emails deleted when the report is closed).

## Parity with version 1

### V2-10. Casting: connecting and playing (done)

**Where it stands (2026-12-09):** ported. Connecting, the LAN server, the session and the remote control run on
the host (`src-skathi/src/cast/`), with Convert for the TV (V2-23), the casting screen and the mini player while
casting (#99 to #154). A real television on Windows is the beta's check. The text below is what the item was.

Discovery was ported first: Google Cast and DLNA devices on the network are listed in
the cast menu. Connecting to a device, the LAN media server that feeds it, the
cast session and the remote-control rules (`docs/rules/casting.md`) are not:
picking a device is refused with a message. Porting them means the host side of
`src-tauri/src/{cast,dlna}/`, `airplay*.rs` and the LAN server, behind the same
page code version 1 uses. On Windows the server needs inbound connections, and a
newly run executable can get **Block** firewall rules for the Public profile, so
the installer or first run has to ask for an allow rule the way version 1's does.

### V2-29. A portable copy on Windows (done on the host and the page, 2026-12-10; the run on a PC open)

V2-2 promises the portable zip as "a second, equal download". Until this item
it was neither: `vpk pack` built `FramePlayer2-win-Portable.zip` on every
release, but it was not attached to the GitHub release, and a copy unpacked
onto a stick wrote its settings, history, logs and caches into the user's
profile, because `data_dir()` and `cache_dir()` (`src/commands.rs`) knew
nothing about where the executable was.

What is easier than in version 1: there is no WebView2 to install, the C++
runtime ships in the layout, and Velopack updates a portable folder as a whole,
so the "an update may not add a path" rule has nothing to guard.

What was decided (2026-12-10) and built:

1. **Where the state lives.** A portable copy is Velopack's own test
   (`locator.rs` in the 1.2.161 crate): the executable runs from `current\`,
   and the root holds `.portable` and `Update.exe`
   (`commands::portable_root`, read once). Its state, caches included, is
   `FramePlayer2-data` at the root, beside `current\`, which an update
   replaces. The name says whose it is, and it cannot be taken for version 1's
   `.data` when the zip is unpacked into a version 1 portable folder. Every
   path goes through `data_dir()` and `cache_dir()`: the logs, the preview
   verdicts, the torrents, mpv's shaders and Skathi's own storage among them.
2. **The file types, only when asked.** A portable copy registers nothing
   until the viewer turns on "Register this copy for video files" in Settings →
   General; off is the default, so a copy run from a stick leaves the machine
   as it found it (version 1's portable copy registers itself on its first
   start). Each of the three paths tells the two kinds of copy apart:
   Velopack's install hook never runs for a portable copy; its after-update
   hook re-registers one only when its registration is whole (a part left by
   an interrupted "off" is the page's to take back at the next start); and
   `shell::refresh()` at start leaves a portable copy alone. Registering is
   what an installation does: "Open with", Default apps, and the default only
   for a type nobody chose one for; Windows lets the viewer alone make it the
   default for the rest, through the "Open Settings" button beside it. The
   switch is the viewer's choice, saved in the folder, so it can always be
   taken back. What the registry says is read separately
   (`shell::ownership`: all, some or none of the ProgIds open this copy, "all"
   only with this executable's marker written; `register` and `unregister`
   both remove the marker first and `register` writes it last, so a run
   stopped part of the way is never taken for a whole registration, and the
   after-update hook never rewrites one the viewer was turning off; a marker
   that cannot be removed stops the take-back before anything else is
   touched, so the registration stays whole and the next start tries again).
   Every change, the start's repair included, runs in one queue in the order
   asked, the repair with the choice as it is when its turn comes. It is
   read on start, when General opens and when the window comes back to the
   front, and a read that began before a change does not overwrite that
   change's result. On but not held (another copy took the types) is said
   under the switch; the next start takes them back. The start finishes any
   partial state toward the saved choice.
   With an installed copy beside it, the last one to register holds the types,
   and an installed copy takes them back at its next start when a portable one
   let go of them. The ProgIds (`FramePlayer2.<ext>`) are shared by the two
   copies, so this holds for a type the viewer chose Frame Player 2 for in
   Windows Settings too: the choice names the ProgId, and the ProgId opens the
   copy that registered last. Turning the switch off puts back the defaults the
   player displaced in `Classes`, not a choice made in Windows Settings.
   Accepted with that rule, and not guarded against: an installed copy's
   Velopack hook registering in the very moment a portable copy takes its
   registration back can lose the installed copy's entries until its next
   start; and the command names a path, so a registered copy on a stick that
   is pulled out leaves types that open nothing until it is turned off or
   another copy registers; a copy moved to another folder re-registers at its new path at
   its next start, and the old path's marker is dropped.
3. **Beside a version 1 portable copy.** Nothing moves one: version 2 keeps
   its own folder (step 1) and never writes version 1's `.data`; reading it is
   what the import does (`import_v1.rs`; the torrents are not moved by it yet). For the import, decided:
   torrents on another drive than version 2's cache go through **copy, verify,
   then delete the original**, as when the viewer picks another drive; never a
   move without the verification, and a failed verification leaves the
   original where it was.
4. **Shipped as a download.** The release attaches
   `FramePlayer2-<version>-win-x64-Portable.zip`, lists it in `SHA256SUMS.txt`
   and describes it in the notes. The site links no version 2 download yet; it
   joins the other two when the landing for version 2 gets its download
   buttons.
5. **What does not travel.** Nothing today: the subtitle service, whose
   password version 1 keeps in the system's credential store, is not ported.
   The note in the settings comes back with it.

Known limit, until the next Skathi release: Skathi 0.12.0 keys the single
instance on Windows by the application's name for an unpackaged app, not by its
data folder, so a portable copy started while an installed one runs hands its
file to the installed one (and the other way round).

**To do when a Skathi release after 0.12.0 is out** (search for this line; it
is the whole job). Upstream fixed it on master on 2026-12-10 (skathi#360,
commit `844e175ee`, after the 0.12.0 release): the key now includes the folder
given to `Builder::data_dir`, which both copies already pass
(`.data_dir(commands::data_dir())` in `windows/app.rs`), so no host code
changes:

1. move the two `skathi` lines of `src-skathi/Cargo.toml` and the two
   `@skathi-native` packages of `app/package.json` to the new version, as
   `src-skathi/README.md` describes for a version change, and read that
   release's notes for anything else it breaks (`Error::InstanceId` is a new
   variant, for a host that matches the error exhaustively);
2. replace this "Known limit" with one sentence saying the copies are separate
   instances, and extend the changeset if the portable copy is still
   unreleased;
3. in the run on a PC, the last item below: the installed and the portable
   copy started together are two players, each with its own history, and a
   second start of the same copy still lands in its running window;
4. once, the update itself: the installed copy's key changes from the name to
   the folder, so a new version started while the old one still runs would not
   find it. Velopack closes the old one first; confirm that an update from the
   previous beta leaves one process.

`Builder::override_instance_id` came with the same commit and is not needed
for this.

Still open, the run on a PC:

- a first start from a fresh folder writes nothing into the profile or the
  registry: hashes of `%APPDATA%`, `%LOCALAPPDATA%` and `HKCU\Software\Classes`
  before and after. Velopack's `Update.exe` logs to
  `%LOCALAPPDATA%\velopack` when it runs (the root launcher starts it, and so
  does an update), which this run measures;
- the switch on, then off: the copy appears in "Open with" and Default apps
  and opens a type with no chosen default, a type with a chosen default
  keeps it until "Open Settings" changes it; off restores the `Classes`
  defaults, but not a choice made in "Open Settings", which the viewer makes
  again there;
- an update of the portable copy keeps `FramePlayer2-data` and, when it was
  registered, the registration;
- the copy moved to another drive opens its history;
- beside an installed version 2: neither loses its state.

### V2-13. One player, and "Open in a new window" as an option (planned, 2026-12-05)

**Today every launch of version 2 is its own process** (`src-skathi/README.md`,
"A second launch…"): on Windows a second launch or "Open with" makes a second
window with its own mpv and torrent session, and two processes share one
torrent cache and one localStorage, where the last write wins (history, track
choices, geometry). On macOS LaunchServices keeps one process, but a file opened
from Finder while the player runs does not reach the page. Version 1 is single
instance (`tauri-plugin-single-instance`), so this is a regression, and #67 shows
how a second window reads to a viewer: as a bug.

The default, on both systems: **one process; a second launch, a file from the
system and a `frameplayer://` link go to the window that is open**, which replaces
what it plays, as version 1 does. That is Skathi's `"singleInstance"` with
`Builder::desktop_launch(true)` and the page reading `appLaunch` (its `launch`
event with `open-file` / `open-url`), which also unblocks the `deepLinks` and
`openFileSignal` stubs in `app/src/host/`.

Links are done (2026-12-11), under version 2's own scheme: `frameplayer2://join/<code>`
(v2-beta-release, "Room invitations"; `frameplayer://` stays version 1's). Declared in the macOS
bundle and registered by an installed copy on Windows (never by a portable one); a link raises the room dialog with its code.
The invitation the player copies is `/j/<code>?v=2`. Left: the relay's page offering version 2's
button (it offers version 1's alone today, so a `frameplayer2://` link has no page that makes one
yet), `magnet:` from a browser, and a run on Windows.

The option, off by default: **"Open each file in a new window"**, plus "Open in a
new window" in the context menu, the start screen's history and the macOS Dock
menu. It is what MPC-HC/BE and IINA offer, against the single window most players
default to. Its shape:

- **windows inside the one process**, never a second process: one torrent
  session, one settings store, one history, so nothing is overwritten by
  whichever copy closes last;
- one mpv per window, and **the decode budget is the cost**: two 4K HEVC films are
  two hardware decoders and two render surfaces, so measure the GPU and memory
  with two and three windows before it ships;
- per-window state — what plays, position, tracks, fullscreen, mini player,
  geometry — keyed by window, and the remembered geometry is the last window
  closed; hotkeys and media keys go to the focused window, and media keys to the
  one that played last when none is focused;
- sound: every window plays its own; mute the others when one is unmuted is a
  possible follow-up, not part of the first version;
- casting and watching together stay one session for the app and belong to the
  window that started them.

Not the same as #5 (the film fullscreen on one monitor, a control window on the
other): that is one mpv and a second, mpv-less window, and stays its own item.

## Site

### V2-14. Sponsors on the version 2 landing (planned, 2026-12-05)

The player has GitHub Sponsors (github.com/sponsors/risenxxx), and the landing
for version 2 gets a block that shows who keeps it free: avatars and names, the
$50 tier as logos, and a "Sponsor" button next to the download, worded around
the same promise as the Sponsors page — free for good, no paid tier, no ads.

Its data is not fetched by the site. One daily workflow reads the Sponsors API
(GraphQL `sponsorshipsAsMaintainer`, a classic token with `read:user`) and
commits a `sponsors.json` of **public** sponsorships only: login, name, avatar,
tier, one-time or monthly, start date. The same file feeds the site's build,
the Supporters section of the README and the thanks in the release notes, so
the three cannot disagree. A private sponsorship is counted, never named.

- the block reads `sponsors.json` at build time and renders nothing visible
  until the first sponsor, or a "Be the first" button;
- avatars come from `github.com/<login>.png` through the site's image pipeline,
  not hot-linked at full size;
- a sponsor who leaves drops off at the next daily run; past sponsors stay
  thanked in the release notes they are in. The thanks are not read from
  today's list alone: the run also keeps the public sponsors seen since the
  last release (still never a private one), so somebody who started and left
  between two releases is thanked in the next. That read takes ended
  sponsorships too (`activeOnly: false`, private still left out): a sponsor who
  came and went between two daily runs is never in the active list. `sponsors.json`
  itself stays active-only.

The release-notes side is a format change in version 1 too: `changelog/<version>.md`
gains a `thanks` key that `set-version` fills with the public sponsors who
started since the previous release, and the GitHub release, `/updates` and the
cards render it as a line of its own. Changesets themselves stay free of names.

## Open questions

- Does a Velopack update of a bundle in `/Applications` work from a standard
  (non-admin) account, where that folder is not writable? (V2-2) To check before the beta release (the owner, 2026-12-07).
- **To check before the beta release: the interface appears slowly on Windows** (the owner, 2026-12-07). Measured on the test PC with
  Skathi 5ae34bc5: the page's first frame comes 380 to 540 ms after the process starts, the host itself being up
  after about 20 ms, and the control bar is drawn at 910 to 1015 ms with a file given at launch. The shader cache
  (#265) is not the cause: a warm cache turns the glass effect's 680 to 785 ms compile into a 0.2 ms read, but
  that compile already ran on a background thread and the bar comes only about 60 ms sooner. What the 400 to
  500 ms before the first frame are spent on has not been looked at.

## Considered

- **Themes written by viewers**: a token file in a versioned format, import and
  export. It needs V2-4's token names to be stable first, because they become
  a public format.
- **A light variant** of each theme, through `light-dark()`: declined (the owner, 2026-12-07); the picture sets the
  room's brightness, and the interface is hidden most of the time.
- **Choosing the default theme by OS version**: Glass only where the system
  itself is Liquid Glass (macOS 26+). This is the current plan in V2-5; listed
  here in case the system look moves on again.
- **Researching the interface's shake while a corner is dragged** (the owner, 2026-12-06; declined). Dragging
  the left or top edge, most visibly the top-left corner, moves the window's origin a frame before the page is drawn
  at the new size, so what should stand still steps and comes back. That is the compositor and the engine, not the
  page: on Windows it was measured and fixed upstream for a growing window (argon-chat/skathi-gpui#2,
  KNOWN-ISSUES 20 and 37), what is left is a shrinking window and macOS, where the fix is Skathi presenting inside
  the window's own size step, and nearly every application shows the same. The bars are already away for the whole
  of a resize (`chrome.unsteady`). Not worth research of our own; it moves with Skathi's live-resize work ("Live
  resize at the display's rate everywhere") and is looked at again when that lands.
- **Motion-compensated interpolation** (24 → 60 with frames drawn between the
  film's own, as SVP or RIFE do): being looked into (2026-12-04). Unlike V2-22
  the new frames have to enter mpv's timeline, through a video filter, or seeking,
  frame steps and audio sync stop working.
