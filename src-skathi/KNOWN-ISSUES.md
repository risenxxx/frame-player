# Known issues of version 2

Problems seen in a build of version 2, what causes them, and what is done about them. Each entry gives the
symptom as it was reported, the build it was seen in, the status, and the cause once known. Claims are labelled
**measured**, **from source**, **inferred** or **not checked**.

| # | Symptom | Seen in | Status |
|---|---|---|---|
| 1 | Volume cannot be changed; the speaker icon always shows as muted | Windows beta.1 | Explained: the beta's muted default. Not a bug in today's `v2`; to confirm on the PC |
| 2 | Moving the window stops the video and the seekbar | Windows beta.1 | Fixed in Skathi (#110), with the pin at 8a9b3acb; measured on the PC (beta.4) |
| 3 | While resizing, the video lags and flickers, as if frames jump back | Windows beta.1 | Fixed on `sklayer` (840b7c3); measured on the PC: 0 of 40 steps (beta.4). Reported again in beta.5: see 20 |
| 4 | Dropping a file onto the window does nothing | macOS `v2` | Fixed in the stub. Run on macOS through devtools' drop; not yet run on Windows or with a real Finder drag |
| 5 | `bun install --frozen-lockfile` in `app/` fails on Windows: integrity check of both Skathi tarballs | Windows beta.3 build | Two causes: xattrs on the Mac, then the gzip header's OS byte (0x0a on Windows, 0x13 on macOS). Both fixed in the packer (50289b4: byte 9 is 0xff everywhere); lock from the Mac. Retired 2026-12-09: the packages come from npm since Skathi 0.12, and the packer is gone |
| 6 | `cargo clippy` warns 8 times on Windows | Windows beta.3 build | Fixed (6141659): none on Windows. macOS: 9 warnings, none in code changed since beta.4 |
| 7 | The notices may not cover the Windows libmpv (0.42 + libplacebo, statically linked) or the MSVC runtime DLLs shipped beside it | Windows beta.3 | Not checked |
| 8 | The mouse wheel moves the volume by 2–3 instead of 5 | Windows beta.3 | Fixed in Skathi (#121): a notch is 100 px; the stub's rescale removed with the pin at 2dc47fbb. Not measured on screen (no synthetic input) |
| 9 | Resizing works only from just outside the window's edge; inside, the cursor changes but nothing happens | Windows beta.4 | Fixed in Skathi (#122, `startResizeDragging`); the host's own sizing loop removed with the pin at 2dc47fbb. Measured in process at d438b7d5 (`FPUI_GLASS_RZ_PROBE`): the strips are drawn, topmost and reach the call; a real drag was not made (no synthetic input). macOS: not reproduced in process (AppKit's ~3 pt inside band, as a plain window) |
| 10 | Segmented controls' text off-centre and jittering on hover; Russian in another font | Windows beta.3 | Off-centre and the font fixed (5dc7cf9); the jitter not reproduced |
| 11 | The playback tab's "other" field: an outline at rest, a rectangle inside it on focus | Windows beta.3 | Worked around (5dc7cf9); measured as Edge. Two draft upstream issues |
| 12 | The keys tab's "+" off-centre | Windows beta.3 | Centred across (5dc7cf9); still 2 device px low (Edge: 0.5 high) |
| 13 | Shadows weaker than in version 1 | Windows beta.3 | The logo's drop-shadow compensated (5dc7cf9): 89 % of Edge. Box shadows: Skathi's blur, draft upstream issue |
| 14 | No dimming when entering fullscreen | Windows beta.3 | Windows beta.7: no black either way by default, the video's visual animated (e101144, a9ce2aa, 886eb94; `FPUI_FS_ANIM=0` the old fade). Left: 0-3 frames at the end of leaving (27). macOS: dd6bc62 + ebff66a, then 5123b63 |
| 15 | Casting finds no television | Windows beta.3 | Discovery ported (5a1f82c), measured on a LAN. Since: Google Cast and DLNA ported whole (the session, the LAN server, the prepare, the device check), tested against receivers of the tests' own on loopback; no television yet. AirPlay (macOS) ported after, its session tested over a scripted backend and its picker's placement in the app; no receiver yet |
| 16 | The traffic lights sit too far left; in an inactive window they are nearly black | macOS beta.4 | Fixed (9134165): dark appearance, Skathi's `setTrafficLightPosition`; measured equal to version 1 |
| 17 | Small freezes during a live resize while the interface is shown | macOS beta.4 | Fixed (e9b4c0c): the bars step aside as in version 1; measured. Windows sends the same event (40f5e04) |
| 19 | Windows text against version 1: 0.8.5's rendering options | Windows beta.5 | Chosen (2a70063): DirectWrite with `font-dilation: luminance`, 1.03 of Edge's ink (measured). Left: line boxes a third of a pixel off at 150 % (draft upstream issue), the Chinese ellipsis Re-measured at Skathi 5cada8fa without the static Rubik faces (ui-port REPORT 54): ink, widths and per-surface figures equal to the old pin to three decimals; per weight 400/500/600/700 against Edge 1.04/1.04/1.02/1.02 with dilation, 0.97/0.98/0.98/0.98 without; dilation kept (every surface within 3 %, panel and title 0.94 without) |
| 20 | Live resize: the picture flickers or doubles, the window's edge jumps | Windows beta.5 | Cause in Skathi (content presented a desktop frame after DWM's new frame), measured. Mitigated (beta.6): a black backstop, so nothing behind the window shows through; the one-frame shift on left/top drags stays. Fixed upstream in argon-chat/skathi-gpui#2 (open; measured 88 → 2 strip frames, 88 → 2 shifted); the pin moves when it is merged At 5cada8fa (no #2): 89 strip frames without the backstop, 0 with it; the backstop stays (REPORT 54) |
| 21 | Double-click and the shortcut still go through black; only the green button is smooth | macOS beta.5 | Fixed (5123b63): one path for every way in; the live window grows to the screen, no black (measured) |
| 22 | Fullscreen: the picture jumps down at the end of entering; leaving shows black borders, then snaps | macOS beta.7 | Fixed (1bef79d): the fullscreen frame as the target, our own way out as bare mpv's; measured 1-4 pt |
| 23 | Sometimes a black flash just outside the window at the end of leaving fullscreen | macOS beta.8 | Not ours: macOS's own (seen by eye in a browser's native fullscreen exit too). Only the wallpaper flashes, other windows do not; invisible to screen capture. Nothing to fix on our side |
| 24 | `FPUI_PIN=0`: the video area is black | macOS beta.8 (a measurement switch) | Seen by the user while filming 23; not investigated. Not a default, no package sets it |
| 25 | The picture very dark, SDR and HDR | macOS beta.8 | Fixed (1fca180): every file went linear into 8-bit sRGB drawables, HDR without EDR. SDR now equals v1 and bare mpv, HDR equals QuickTime (measured) |
| 26 | Quitting: the window goes, the video and sound go on for a while | macOS beta.8 | Fixed (7fbfdf0): gpui never answered AppKit's quit, which ended only at Skathi's 4 s deadline. Playback stops at +1 ms, exit at +0.25 s (measured). A Dock quit still hit the deadline 1–4 times in 10 until a wake-up follows the reply (s40: 12 of 12 clean). Upstream: argon-chat/skathi#112 |
| 27 | Fullscreen: the picture stretches vertically, then squeezes back; leaving, it is too short, then stretches | Windows beta.6 | Fixed (a9ce2aa): the old swap chain is mapped picture to picture with one scale, as mpv will place it, and clipped to the box. Aspect error at most 0.24 % on every frame, no step at the chain resize (measured). The animated transition is the Windows default since beta.7 (886eb94) |
| 28 | Windows colour against the Mac's 25 (every file linear into 8-bit, too dark) | Windows beta.7 (a check) | Not the Mac's defect: the default route sends PQ into a 10-bit HDR10 chain on an HDR display (as bright as Edge and Media Player, within 1 %) and sRGB-family into an 8-bit chain on an SDR one. The 8-bit chain's forced `target-trc=srgb` lifted the shadows; it now keeps the interface's own (1df1624), as version 1. SDR on an HDR desktop follows mpv's BT.1886 (2.4), 8–12 % darker mid-tones than Windows' own players (measured); kept, as version 1 (inferred) |
| 29 | Fullscreen round trips in a row: the windowed picture settles ~70 pt shorter on the second and later exits; now and then an exit takes ~1.1 s | macOS beta.9 (seen in s40) | Explained (s42): no size drifts over 10 round trips (window, layer, drawable, page, mpv; measured); the 70 pt is the control panel over the picture in the capture. The late exits: our exit animation queued behind gpui's main-queue work, fixed (on the run loop); the rest are AppKit waiting for the window server (sampled), under display load |
| 30 | The disk image (beta.11): what updates and what does not | macOS beta.11 | Measured: copies dragged to `/Applications` and `~/Applications` update with no password, relaunch, keep the user's ownership. The first update after any install is a full download (no base package), later ones deltas. Run from the image or translocated: the update is now refused cleanly (ceb67cf; was a password prompt, from UpdateMac's strings). Not checked: the first-launch dialog, a real Finder drag, a standard user |
| 31 | Fullscreen in and out: the black bars grow in small jerks | macOS beta.12 (reported) | Not a regression: beta.8 measured the same. The window was stepped from the main thread and 35–56 % of the steps missed a display frame. Fixed (s43): the video layer is animated by Core Animation, the window set once; stutter per 100 frames 41–48 → 8–13 on the way out, 66–80 → 13–28 on the way in (1080p, SDR and HDR; measured) |
| 32 | From the second fullscreen on: in, straight back out, and a beep; on the way out, black above and below the picture until the end | macOS beta.13 (reported) | Fixed (s44): the page, hidden for the transition, lost the first responder for good, so F and Esc reached the window (no responder, a beep); now handed back. The way out takes the mask off at once and shrinks the window, the bars shrinking away (measured) |
| 34 | Quick fullscreen toggles (before a transition ends) end in the state not asked for | macOS beta.15 (checked after Windows' report) | Fixed (s46): the host queues the wanted state (fullscreen.m) and the page asks for it at once (180eafd); 24 of 24 quick sequences end as asked, no bounce, beep or failure (measured) |
| 35 | Entering fullscreen: now and then the picture stands in the top-left corner of the screen for one desktop frame | Windows beta.22 (reported) | Fixed: the compositor took the move of the window and the new place of the picture (committed in WM_WINDOWPOSCHANGED) in different frames, 8 of 75 entries at 240 Hz (measured). The move now waits for the frame of the compositor to end (fs_moving, sys.rs): 0 of 70. FPUI_FS_FLUSH=0 is the old behaviour, FPUI_FS_LOG the trace |
| 37 | Live resize: the picture lags the window, vibrates when the window shrinks, and its right side flickers when the left edge is dragged | Windows beta.25 (reported) | Fixed for the video: in a sizing loop the host places the picture from the window's own messages, after the compositor's frame (size_loop, sized in mpv.rs), and fills a box that holds the video's shape. Shrinking: 0 of 49 steps with the picture in step before, 49 to 50 of 50 after, on every edge, playing and paused (measured). The page itself still comes a frame late when the window shrinks (Skathi's; 20). FPUI_RZ_SYNC=0 is the old behaviour |
| 38 | A double-click near the top edge stretches the window to the screen's height; the shape cannot be had back, and a drag then throws the window wider than the screen and off its left side | Windows beta.26 (reported) | Fixed: the top 12 px of the client area are the top sizing border (Skathi's hit test), and a double-click there is the system's "maximize vertically", which sizes the window with no WM_SIZING (measured: 1302x731 to 1302x2169). With a shape held it is now a press like the first (sys.rs), top and bottom; without one it stays the system's. From a window that far out of shape Skathi's fit answered a corner or a top/bottom drag with 3866 px of width, 1375 of them left of the screen (measured); the fit is now kept inside the work area, shape held (held_on_screen): 0 of 64 answers past it on all eight edges, 48 of 64 before. FPUI_SHAPE_GUARD=0 is the old behaviour |
| 39 | The first time the glass bar comes up after a start it can flash dark for a moment | Windows beta.26 (reported) | Fixed: the bar's first frames are drawn over the picture Skathi holds, and before the first show that was the one handed over when the file opened, seconds old: a film's black opening. With a clip that opens black the bar was darker than the bare picture for 8 to 47 ms at the first show, 16 of 16 starts, never at the second (measured). While the bar is away a frame is now handed over every 250 ms (backdrop.rs): 0 of 14 starts. Cost with the bar away: 4 copies a second, +0.05 % of the GPU, +10 MB of GPU memory. FPUI_GLASS_KEEP=0 is the old behaviour |
| 42 | Under the glass bar: white subtitles turn pink, with dark spots inside the letters and their imprint along the bar's edge; small white details on saturated red come out as coloured specks | macOS, 2026-11-28 (reported) | Fixed in the shader (measured on macOS: holes 8-10 % of a glyph's pixels to 0, R-G on glyphs +12..+19 to 0). A lone bright blob behind a control is dimmed by a test asked of the blurred picture, which leaves text alone (`FPUI_GLASS_ISOLATE`, default `2`; `0` and `1` are the other two). Windows not run |
| 43 | The onboarding backdrop on Windows: black from the second frame on, a flat saturated red on an HDR display, and coarse in fullscreen | Windows, 2026-11-29 (found porting glass4-mac's onboarding; beta.27 reported) | Fixed. The sun's second pass was a hook on mpv's output: skipped where frames come from the frame cache, and what it wrote was taken for the target's encoding (PQ on an HDR10 chain). It is a hook on the source now, made the output's size, with mpv's colour management after it: the one-pass sun's colours on HDR and on the 8-bit target (measured), drawn per window pixel. Windows uses it again, so a 3840x2160 window is as sharp as a one-pass sun from a 3840x2160 source at a third of its render time |
| 44 | Onboarding: the sun widens through the way into fullscreen and narrows on the way out, and is out of round while an edge of the window is dragged | Windows beta.27 (reported) | Fixed. While the window changes size the swap chain keeps its own and was stretched to the box: the sun 13 % wider than tall by the end of the way in, 29 % through a 480 px drag (measured in every desktop frame). A picture that is laid out in the window is now shown at one scale about the window's middle, from a chain made wider than the window so that nothing is uncovered: 0 frames out of round or at a wrong scale in two fullscreen round trips and in drags of every edge, both sun levels. Films are as they were |
| 53 | After a start, the window blinks once at the end of the first way out of fullscreen; later round trips do not | Windows beta.33/34 (reported) | Fixed: the restored window was composed once with its picture still at the fullscreen window's place, the desktop through all of it for one desktop frame, because the first restore after a start keeps the window's thread 5 to 6 ms longer than the later ones; the picture's new place is now committed before the system applies the rect. 1 frame in 39 of 40 first ways out before, 0 in 100 after (measured) |
| 63 | After the window was out of sight (behind another window, minimised, its app hidden) and comes back, the glass shows the picture of the moment it left for an instant, then jumps to the current one | macOS, 2026-12-02 (reported, by eye) | Shortened, not removed: the picture is handed over anew as the window returns, so the old glass lasts one page frame (17-25 ms on screen) and not 33-61 ms; the one frame left is Skathi's. `FPUI_GLASS_RETURN=0` is the old behaviour |
| 64 | The window grows by 22x12 px (150 %) at every way out of the mini player; the title bar's window buttons fade into a white picture; a subtitle once inside the bar after it was forced up | Windows beta.67 | Fixed: the way back takes the frame it left (10 trips exact); each button glyph has its own outline (3.6:1 or more over white at 100 and 150 %). The subtitle: a test step's artefact, the lift lands with the bar's first frame |
| 67 | Every settings tab, every segment and row drawn as if under the pointer, at rest | macOS v2 (task 12, not released) | Skathi 0.10: a `background-image` from a custom property in a `:hover` rule is painted at rest. Avoided: the hover is a colour per rest (`--hover`, `--fill-hover`, `--card-hover`) |
| 68 | The menus' scroll fade missing (a chevron only); written in pixels, the list cut at half its height | macOS beta.67 | Skathi 0.10 draws none of a two-layer mask with `calc()` stops of registered properties; a `calc()` stop drops the layer; a px stop is read in device pixels. Fixed: one layer in percentages, written by `MenuBody` |
| 69 | A quick swipe across the home's rail swung back, or stopped 4px in with the left arrow showing | macOS beta.67 | Three of Skathi's: a cancelled wheel puts the boxes under the pointer back (undoing what the handler wrote), the momentum's vertical part moves a sideways-only box backwards, and an arrow appearing under the pointer takes the rest of the gesture. Fixed: the rail's wheel is the page's (`RailWheel`), measured |
| 70 | A choice of digits' face changed nothing on screen | macOS v2 (task 12, not released) | The page is mounted under the root and not under `body`, so a `body` font rule reached nothing; and a `unicode-range` face asked for before the stylesheets were in stayed `unloaded`. Fixed: the rule on the root, the face loaded after mount |
| 71 | The home layout preview and the layout cards: thin borders and small shapes vanish or flicker | Windows beta.68 | The preview was the 1280x800 home under `transform: scale(0.27)` (a 1px border a quarter pixel). Fixed: laid out at its own size, every length the home's times the scale in whole device pixels (at least one), cards of whole-pixel width, the plate on a whole pixel; the cards' pictures the same. Engine frames at 100/125/150/175/200 %: the column divider and the buttons' outlines whole at each (before: gone at 175 %, broken at 125 %) |
| 72 | Live resize goes by sharp jerks with a film and in onboarding | Windows beta.68 | Partly ours: `--bar-reach` on the root flipped 117/121 px several times per step of a drag (offsetTop and innerHeight from different moments), each a restyle of the whole page. Fixed: not measured during a live resize, a pixel's wobble ignored. In-process sizing loop: 0 root writes (was 215 in 2.5 s), step 33.0 -> 28.6 ms with a film, 58 -> 49 ms in onboarding (home 21). The rest is the engine's per-size work (GPU idle wait, swap chain and every offscreen target rebuilt, a paint 13-21 ms with a video layer against 7) and the host's compositor wait; a real drag not checked. **Measured again on beta.71's tree, see below**: half of a film's step is the glass bar's rule, written again at every resize event on Windows only (`glass-content.ts`); held as on macOS, 34 -> 63 visible steps a second on the screen. Not changed here (page code) |
| 73 | The seekbar knob moves in jerks during playback | Windows beta.68 | mpv reports the position once per video frame: at 240 Hz the knob stood still 10 frames and jumped 2-3 device px. Fixed: it glides on the clock a device pixel at a time (a timer per pixel, only while the bar is shown and playing), 1-px steps every ~4 frames measured |
| 74 | No desktop shortcut after installing | Windows beta.68 | The pack passed `--shortcuts StartMenuRoot` only; version 1 makes both. Fixed from beta.69: `Desktop,StartMenuRoot` |
| 75 | A resize by an edge or a pinch goes by jerks: 46 window steps a second playing, 55 paused, on a 120 Hz display | macOS v2 (c4588b2, Skathi `fcc2a198`) | Ours, two thirds: script read boxes from resize handlers and observers (each read lays the page out and draws it once more, inside the frame a window step waits for) and the stylesheets used viewport units. Fixed: no measuring during a live resize (`deferWhileResizing`), observers read their entries, `--win-w`/`--win-h` instead of the units, a film's view sized by the system in the window's step. 90-97 steps playing, 89-99 paused. The rest is Skathi's: a full restyle at every viewport change and the hovered-window query |
| 76 | The way back from the mini player: the window at its shape's minimum, or the screen's size | macOS v2 (task 13, not released) | Restoring the minimum size raced the frame's restore; the frame is now restored first, awaited, then the minimum set. Fixed in task 13 |
| 77 | A right click flashes the pointing hand for an instant as the menu opens | macOS v2 (beta, popup menu) | Skathi `fcc2a198`: the frame of the player's window drawn as the menu's level is created, before it moves to its own window, takes the cursor of the level's rows (`cursor: pointer`) at the pointer's place. Avoided: the popup levels say `default` everywhere (their window never sets a cursor of its own). See below |
| 78 | Leaving the mini player, the window shows black around a small picture for a moment (reported as "transparent first") | Windows beta.70 | The host waited for the page's frame to place the picture, and that frame comes 17-50 ms after the window's new size. Fixed: the host places the picture itself in the window's own size message, the old picture scaled until a new one is drawn. 0 bad frames in 60 ways out and 60 ways in (before: 59 and 57 of them) |
| 79 | The mini player: opened with its controls up; on a Mac left by a mini-sized window at another place, then grown, and the controls of one size drawn at the other | macOS v2 beta.71 (both systems for the controls) | The way out swapped Skathi's panel back before the frame was set, so the full window came in at the mini player's size, where AppKit may move it; the way in let the main window go at full size with the mini layout in it. Fixed: limits off, the frame in one call with the layout in the same turn, the swap once the window has it (from the menu the swap first), the controls away on the way in until the viewer does something. 0 of 20 ways in and 0 of 19 ways out with a stray frame (before: 11 and 1); controls up on entering 0 of 20 (before: 20) |
| 80 | The mini player's way in slides into its corner; its controls or a closed menu hang at the old scale on the way out | Windows v2 (beta.71) | The size was set before the position and the corner counted by the content size (the invisible border), so the edge snap glided it in; Skathi shows the last mini-sized page frame until a full-size one. Fixed: one frame change counted by the outer frame, and a topmost cover over the page until the first full-size frame |

Entries 5–34 are at the end of this file.

**The build.** Velopack beta.1, built from the private port repository's `win-ui10` on a local branch
`velopack47-win` (commit `0fc60cf`). That branch was never pushed. Its defaults are therefore read from the last
pushed state of `win-ui10` (`origin/win-ui`, `13bb153`), which the beta is assumed to share (inferred):

- sound **off** unless `FPUI_MUTE=0`;
- the `split` route unless `FPUI_ROUTE` says otherwise.

Today's `v2` reverses both: sound on (`151e67e`), and `sklayer` by default (`4b00356`).

## 1. The volume cannot be changed

**Reported.** The mouse wheel moves the volume only between 0 and 3. The slider moves, but no sound comes. The
speaker icon always shows as muted (struck through).

**Cause: the beta's muted default, nothing else** (from source).

- In the beta the host ran muted unless `FPUI_MUTE=0`. Muted meant mpv started with `ao=null`, `mute=yes` and
  `volume=0`.
- The host also rewrote the interface's calls, in `windows/mpv.rs` `Core::set_property` and `Core::command`:
  - every `set_property("volume", …)` became `0`;
  - every `mute` became `yes`;
  - every `cycle`/`add`/`set` of `mute`, `volume`, `ao-volume` or `ao` was dropped.
- So the wheel showed 0 to 3, as follows:
  - The wheel runs `nudgeVolume(steps)` → `setVolume(player.volume + steps)` (`src/lib/playback.svelte.ts`,
    `src/lib/player/commands.ts`). The popup shows the requested value. mpv's `volume` mirror stays 0.
  - So every wheel event asks for `0 + steps`, and one event carries a few steps (`PX_PER_VOLUME_UNIT` = 20 px,
    `src/lib/wheel.ts`). The popup therefore never shows more than one event's worth, 0 to 3. The exact delta
    Skathi gives a notch on Windows is inferred, not checked.
- The slider draws its own drag position, but `ao=null` plays nothing.
- The icon is `player.muted || player.volume === 0` (`playback.svelte.ts`), and both were held true.

**Today's `v2`.**

- *From source:* `FPUI_MUTE=1` is the only switch that silences. Without it, neither host touches `volume`,
  `mute` or `ao`. On macOS, `set_property` and `command` pass every property through unchanged.
- *Measured on macOS,* sound on, `sklayer`, with a silent clip, reading mpv over its IPC socket:
  - mpv starts with `volume` 100, `mute` no, `current-ao` coreaudio.
  - `volume` set to 40 reads back 40. `cycle mute` reads back yes, and again reads back no. `ao-volume` was only
    read, never written.
- *Not checked on screen:* the wheel, the slider and the icon, because no synthetic input was sent. Their only
  host-side dependency is the pass-through above.

**PC steps.**

1. Install a build from current `v2` with no `FPUI_MUTE` set, and play any file.
2. Turn the wheel over the video. The popup should climb past 3, up to 100, and the sound should follow.
3. Click the speaker icon. It should strike through. Click it again, and it should clear. Drag the slider to 0,
   and the icon should show muted.
4. Set `FPUI_MUTE=1`. The player should be silent, and the icon muted whatever is done. That is the intended test
   switch.

## 2. Moving the window stops playback

**Reported.** While the window is dragged, the video stops and the seekbar stops. Everything "unfreezes" when the
drag ends.

**Cause: Skathi runs Windows' modal move loop inside its own frame draw** (from source; Skathi pin `ce6aaca2`,
unchanged on master `3189c12b`).

1. On Windows the title bar is not a CSS drag region (`TopBar.svelte` sets it on macOS only).
2. A press calls `startDragging()` from JS (`onTitlebarMouseDown`, `src/lib/chrome.svelte.ts`), and Skathi queues
   `Op::StartDragging` (`sk-app/src/window.rs` ~2403).
3. The queue is drained by `window::pump`. That runs inside `pump_frame`, which is a gpui `on_next_frame` callback,
   so inside gpui's `draw_window`.
4. `start_dragging` then calls `SendMessageW(WM_NCLBUTTONDOWN, HTCAPTION)` (`window.rs` 646–657). That is
   synchronous: the system's whole move loop runs nested inside the draw.
5. gpui's own remedy is a `WM_ENTERSIZEMOVE` timer that paints during the loop (`gpui_windows/src/events.rs`
   363–410). Each of its paints finds a draw already in progress and is deferred (`draw_window`, `try_begin_draw`).
6. So for the whole drag:
   - nothing in the window is drawn;
   - no JS runs (timers, `requestAnimationFrame`, mpv's events to the page);
   - Skathi composites no new video frame.

What this does to mpv itself (inferred):

- On `split`, `present_shared_fenced` copies a frame and signals its release on the producer's side. The host's
  ring therefore never waits, and mpv probably keeps playing behind the frozen window.
- On `sklayer` the video is our own swap chain, so the picture may keep moving under a frozen interface.

Neither has been seen on Windows.

**macOS is not affected** (from source, and measured as far as it could be).

- The bar is an `app-region: drag` region there, so the window server moves the window and nothing nests in a
  draw.
- The render, event and control threads do not depend on the main run loop's mode.
- *Measured,* `sklayer`, playing: the main run loop was held for 2 s in `NSEventTrackingRunLoopMode`, the mode a
  modal drag or a live resize runs in.
  - mpv's `time-pos` advanced 4.37 → 6.53 s at normal speed.
  - A capture of the window every ~8 ms showed the picture changing about 30 times a second throughout.
- *Not measured:* a real title-bar drag on macOS. The synthetic drag was not delivered to the test window.

**Fix.** In Skathi: `start_dragging` should leave the draw before entering the move loop, with `PostMessageW`, or
by running the op after `draw_window` returns. An upstream issue is drafted, not
filed.

A host-side workaround exists, but it is not taken: making the bar an `app-region: drag` region on Windows too.
DefWindowProc would then own the press, which loses the bar's double-click → fullscreen (it would maximize
instead).

**PC steps (once Skathi changes, or to confirm the cause).**

1. Play a file and drag the window by the title bar for a few seconds.
2. Note whether the seekbar and the picture keep moving.
3. Release, and note whether the time jumps forward. A jump means mpv kept playing behind the frozen window,
   which confirms the inference above.
4. Repeat with `FPUI_ROUTE=split` and with the default `sklayer`.
5. Repeat once with the window dragged by `Win+←`/`Win+→` (no move loop). It should not freeze.

## 3. Resizing: the video lags and flickers

**Reported.** While the window is resized, the video layer lags behind and flickers, as if frames sometimes jump
back and then return to normal.

**Cause on `sklayer`: the host commits DirectComposition out of order** (from source; the "jump back" itself is
inferred).

1. `SkVideoLayer::place` and `attach` called `IDCompositionDevice::Commit` themselves, during Skathi's paint.
   - Skathi already commits the device right after presenting the frame that carried the placement
     (`skathi::Layer::presented`; `sk-tree/src/layer.rs`).
   - During a resize Skathi drops presents (`DXGI_PRESENT_DO_NOT_WAIT`). Our early commit then put the video's new
     box on screen while the page around it was still an older frame.
2. After `ResizeBuffers` the render thread reset the visual's stretch to 1:1 and committed **before** rendering
   and presenting the new-size frame.
   - For the length of a render plus a pacing wait, up to a refresh, the visual showed the last frame of the old
     size, unstretched.
   - That is a step of the resize going backwards, then forwards again.
3. A forced turn (the new size) also waited for the pacing point, adding up to a refresh more of 2.

This fits report 45.11: the Windows `sklayer` was one desktop frame behind in 63 of 64 grow steps.

**On `split`** (inferred). Each size step rebuilds the ring, and Skathi drops presents during the resize loop
while reporting them as drawn. An older page frame, with an older video frame in it, can stay on screen between
good ones.

**Fix (`sklayer`), committed on `v2`, compile-checked only.** The changed code was type-checked for
`x86_64-pc-windows-msvc` in a scratch crate against `windows` 0.62. The whole crate cannot be built from a Mac.

- `place`/`attach` no longer commit; Skathi's after-present commit carries them.
- After `ResizeBuffers` the old stretch stays. The stretch becomes 1:1 (`Layer::presented_size`) only after a
  frame of the new size is presented.
- A forced turn is not paced.

**macOS** (measured on current `v2`, `sklayer`, `framebufferOnly` off since `ed075d7`).

- Section 30's method: setFrame steps 480×320 → 900×600 → 480×320 pt, 42 steps each, 16 ms apart, top-right
  corner kept, with a 30 fps clip whose white bar moves 8 px per frame.
- The window was captured every ~8 ms. Two runs, 198 and 211 captures, 43 sizes each:
  - **0** captures where the picture did not fill the window's width (a stale frame of the old size);
  - **0** where the bar stepped backwards (a frame out of order);
  - **0** without the picture.
- The stretched-frame check is not possible with this clip: window and video keep one aspect, so a stretched
  frame looks right. Section 30's page-border method needs the removed `FPUI_T27` hook.

**PC steps.**

1. Build current `v2` and play a file on the default `sklayer` route. A clip with a horizontally moving bar or a
   frame counter makes jumps visible.
2. Resize from a corner, slowly and then quickly, growing and shrinking.
3. Expect no step where the picture shrinks back to an earlier size and then returns.
   - A one-frame lag of the picture behind the page edge is still possible: the swap chain's content and the
     commit are not atomic.
   - If the lag remains noticeable, the next step is an `IDCompositionSurface`/virtual surface, whose content
     changes only at `Commit`.
4. Repeat with `FPUI_ROUTE=split` for comparison. That route is unchanged.
5. With `FPUI_MPV_LOG=1`, `sk-layer: WxH` lines should appear per size, and no `present` errors.

## 4. Dropping a file does nothing

**Reported.** A file dropped onto the version 2 window is not opened. Version 1 opens it.

**Cause: nothing sent Tauri's drag-drop events** (from source).

- Version 1 listens through `getCurrentWebview().onDragDropEvent` (`src/lib/boot.ts`) and opens the `paths` of
  a `drop` with `loadFiles`. In `@tauri-apps/api` 2.12.5 that call is four listeners: `tauri://drag-enter`
  `{ paths, position }`, `tauri://drag-over` `{ position }`, `tauri://drag-drop` `{ paths, position }` and
  `tauri://drag-leave`, with `position` in physical px. Nothing else in `src/` uses the enter, over or leave
  kinds, and no element handles a drop itself.
- `tauri-stub.ts` emitted none of the four. Skathi delivers a native drop as DOM drag events instead: a page
  accepts it with `preventDefault` on `dragover`, and `appFiles.getPathForFile` gives a dropped file's path
  (Skathi's `docs/pages/guides/file-drop.md` at `ce6aaca2`). With no listener accepting, Skathi refused the
  drop (inferred; the bridge's first measured drop answered `dropEffect: copy`).

**Fix** (`app/src/sk-port/file-drop.ts`, installed by the stub). At the document, enter/over/leave in the
capture phase and the drop in the bubble phase (a component that takes a drop keeps it; text fields and file
inputs are left alone):

- a drag carrying files is accepted (`dropEffect` `copy`) and sent as Tauri's four events, one `enter` and one
  `leave` however many elements the pointer crosses;
- the drop's paths come from `appFiles.getPathForFile`, file by file, falling back to the item's entry for a
  folder's zero-length placeholder; a file without a path is skipped;
- a folder is passed on as it is, as version 1 does: `loadFiles` gives it to mpv's `loadfile`, which plays
  what is in it;
- `enter` carries no paths: Skathi makes them readable only in the drop.

The mapping and the event shapes are covered by `file-drop.test.ts`.

**macOS** (measured, a devtools build of `v2` on `FPUI_ROUTE=gl`, muted, unfocused, driven by Skathi's devtools
`drag-files`, which enters gpui's native drop path; no real drag was made):

- a clip dropped on an idle window: `tauri://drag-enter`, `drag-over`, `drag-drop` with the absolute path (a
  path with a space) and the position ×2 (the Retina scale); mpv's `path` was the clip, `pause` no, and
  `time-pos` went 9.24 → 12.16 s in ~3 s; the screenshot showed the picture;
- a folder of two clips: the folder's path arrived, mpv's `playlist-count` was 2 and the first clip played;
- enter then leave: one `drag-enter`, `drag-over`s, one `drag-leave`, and the playing file stayed.

Not checked: a real drag from Finder (the devtools path skips AppKit's dragging session).

**PC steps** (code-checked only: the bridge is the same script on both systems, and Skathi's Windows window
takes native drops through gpui's `gpui_windows` like the macOS one; not run).

1. Build current `v2`, start it with no file, and drop a video from Explorer onto the window. It should open
   and play.
2. While a file plays, drop a subtitle file (`.srt`) on it. It should be added as a track, not replace the
   video.
3. Drop a folder holding two videos. The first should play and the second should be next in the playlist.
4. Drop a file from a path with spaces and non-Latin letters, and one from a network share (`\\server\share`).
   Each should open.

## 5. The Skathi tarballs do not match `bun.lock` on Windows

**Seen.** The first Windows build of `v2` (beta.3, 2026-11-24). After `scripts/fetch-skathi.mjs`,
`bun install --frozen-lockfile` in `app/` stopped: "Integrity check failed for tarball" for both
`@skathi-native/runtime` and `@skathi-native/cli`.

**What is the same** (measured). Both tarballs come from cargo's checkout of the pinned `ce6aaca2`. They hold
496 files, as many as `git ls-files packages/runtime packages/cli`. No file has a CR. The entries are in
the same order, with no pax headers, uid/gid 0, empty owner names, and mtime 1985-10-26.

**What differed, and is fixed** (measured). Windows' bsdtar 3.8.4 records modes 0666/0777, because NTFS has
no mode bits. Git holds every file of the two packages as 100644, so a Mac records 0644/0755. The script now
rewrites the headers to those modes on Windows and redoes their checksums.

**What still differs** (not found). The hashes still did not match. These were tried, alone and together,
with no match:

- the gzip header's OS byte (0, 3, 10, 19, 255) and its XFL byte;
- compression levels 9, 6 and default, memLevel 8 and 9;
- Node 24.11.0 (the pinned one, zlib `1.3.1-470d3a2`) and 24.18.0;
- the modes as Windows wrote them.

*Inferred* cause: macOS bsdtar archives extended attributes by default, as `LIBARCHIVE.xattr.*` pax
headers. If the Mac's checkout or its copy in the temporary folder carries one, such as
`com.apple.provenance`, the Mac's tarball has headers that no other machine can produce.

**What beta.3 did.** On the user's decision, the two sha512s of this PC's tarballs went into a **working copy**
of `app/bun.lock`, and then `bun install --frozen-lockfile` passed. That change is not committed. The rest of
the lock was used as committed.

**Cause, found on the Mac** (measured, 2026-11-24). The inference was right. Every regular file in the
Mac's two tarballs carried a pax extended header: 428 in the CLI's, 163 in the runtime's, each holding
`LIBARCHIVE.xattr.com.apple.provenance` and `SCHILY.xattr.com.apple.provenance`. macOS puts that attribute on
files a sandboxed or downloaded tool writes, and bsdtar archives extended attributes by default. Windows
cannot produce those headers.

The committed lock had hidden this on the Mac too. With bun's cache in place, `bun install --frozen-lockfile`
passed against tarballs whose hashes no longer matched the lock. With an empty cache
(`BUN_INSTALL_CACHE_DIR` set to a new folder), the Mac failed exactly as Windows did (measured).

**The fix** (`scripts/fetch-skathi.mjs`).

- `tar` runs with `--no-xattrs --no-acls --no-fflags`, plus `--no-mac-metadata` on macOS, and with
  `COPYFILE_DISABLE=1`.
- Every header gets mode 0644, or 0755 for a directory, on every system, not only on Windows.
- A pax header (`x` or `g`) left in the archive stops the script with an error.

After the fix (measured on the Mac):

- two `--force` packs gave the same sha512s;
- the tarballs have no pax header;
- `bun.lock` carries the new hashes, and `bun install --frozen-lockfile` passes with an empty cache.

**Still to check on Windows.** Pack with `--force`, then run `bun install --frozen-lockfile` against the
committed lock with an empty cache. This needs Windows' bsdtar to accept `--no-acls` and `--no-fflags`
(not checked). The new lock is wrong if a Windows pack differs, and this entry stays open until that run.

**The second cause (measured on Windows, 2026-11-24).** With the xattrs gone, the two machines' *uncompressed*
tars are byte for byte the same (cli `5bc13270…`, runtime `fd91b0f2…` at 8a9b3acb). The .tgz files still
differ in one byte: the gzip header's OS field. zlib writes 0x0a on Windows and 0x13 on macOS. This PC's .tgz
with that byte set to 0x13 hashes exactly to the Mac's lock entries, at both pins. The fix is for the packer to
write one fixed byte on every system and regenerate the lock once. Until then the lock matches the machine that
last wrote it.

**Retired** (2026-12-09). Since Skathi 0.12 the two packages come from npm at the crate's version, and
`scripts/fetch-skathi.mjs` is gone with the git pin: nothing is packed on either system, and `bun.lock` holds
the registry's hashes.

## 6. `cargo clippy` warnings

**Measured.** The first Windows build of `v2`, `cargo clippy --release --all-targets`, toolchain 1.97.1:
8 warnings, no error. The build itself (`cargo build --release`) had none.

- `src/windows/mpv.rs`: 785 and 853 (`unwrap` on `self.chain` after an `is_none` check), and 659 (a
  useless `into()` of an `IDCompositionVisual`).
- `src/thumbs.rs`: 893 (a very complex type) and 1190 (items after a test module).
- `src/windows/velo.rs`: 125, 126 and 138 (`Ok(log(…))` passes a unit value).

They were left as built, so that `fp-v2` holds exactly the source of the beta.3 installer. All of them are
mechanical fixes.

**Since then** (2026-11-24, Windows, `6141659`). `cargo clippy --release --all-targets` gives none. The 7 left were
fixed or, for thumbs.rs' order after its test module, allowed with a note. macOS not checked.

## 7. The notices on Windows

**Not checked.** beta.3 ships:

- libmpv built from PR #18845 + `patches/mpv-d3d11-overlay.diff` (mpv `v0.42.0-111-ga98335f57`, its
  dependencies linked statically, libplacebo `89b04663` among them);
- next to it, Visual Studio's `msvcp140.dll`, `vcruntime140.dll` and `vcruntime140_1.dll` (14.44.35211),
  because that libmpv links the MSVC runtime dynamically.

`resources/THIRD-PARTY-NOTICES.md` is version 1's, written for version 1's libmpv. Whether it covers this
build's closure was not compared. Before a public beta, either `node scripts/gen-notices.mjs --check` covers
the Windows library set, or the runtime goes in through Velopack's `--framework vcredist143-x64` instead of
beside the exe.

Since the two generations were separated, `scripts/stage.mjs` stages version 2's own notices
(`src-skathi/THIRD-PARTY-NOTICES.md`, written by `scripts/gen-notices.mjs` from `licenses/v2.json`); until then
every build shipped the root file, which is version 1's.


## 8. The wheel moves the volume by 2–3

**Cause (measured).** Skathi makes a wheel notch 3 lines × 16 px = 48 px (`deltaY ±48`, `deltaMode 0`).
Chromium reports 100, and the player's wheel rules are written for that.

**Fix.** `tauri-stub.ts` rescaled whole-16-px deltas by 100/48 before the page saw them (c859869). Measured:
5 a notch. Skathi fixed it itself (#121, e9cac7a2): a notch reports a browser's 100 px on Windows, so with the
pin at 2dc47fbb the rescale is gone (it no longer matched any delta).

## 9. Resizing only from outside the edge

**Cause (from source, measured).** `ResizeEdges.svelte` draws 5 px strips inside the left, right and bottom
edges that call `startResizeDragging`. Skathi implements that as a warning ("not implemented"). gpui's own
resize band is inside the window only at the top; elsewhere it is the invisible frame outside.

**macOS (measured in process, ui-port REPORT section 33).** The page draws no strips there (Skathi's user agent
says Macintosh). Presses 0.5–3 pt inside an edge resize the window and 4 pt or more do not, exactly as in a plain
AppKit window: the inside band is AppKit's own. A physical pointer was not tried.

**Fix.** Skathi implements `startResizeDragging` since b4ec55c0 (#122); with the pin at 2dc47fbb the stub calls it
and the host's own version below is gone. Measured in process at d438b7d5 (`FPUI_GLASS_RZ_PROBE`, window 1280×720 at 1.5×): seven strips drawn (4.67 px along the edges, 10 px corners; the top-right corner is the window buttons' and has none), each the topmost element at its centre with its resize cursor, a press on each reaching `start_resize_dragging` once; none drawn maximized or in fullscreen; every right name returns and moves nothing with no button held, a wrong one throws `TypeError`; the window's bounds identical after a maximize and three fullscreen round trips. The system's loop under a held button was not run. **Before (b293cc5):** the stub called the host's `startResize(direction)`. The host posts `WM_SYSCOMMAND` with
`SC_SIZE | WMSZ_*`: posted, so the sizing loop runs outside Skathi's frame draw (#110). Measured: drags 2–4 px
inside the right, bottom, left and bottom-right edges resize the window; beta.4 did nothing at the same points.

## 10–13. The settings sheet against Edge

Method: the same `src/`, built for the web with the stub's fakes, in Edge 158 (Playwright, 785×499 at 1.5×),
against the payload in Skathi `a88f6683` at the same size. A tap logs every box; ink boxes and shadow profiles
are read from the pixels. Tools and captures: `beta5-2026-11-24\` in the prototype folder.

- **Text off-centre (measured, cause from source).** Skathi has no `button { text-align: center }` default:
  the labels started at the left padding ("Never": 10 px from the left; Edge 109/108). `Overrides.svelte`
  restates it as an element rule. Now within 1 device px of Edge.
- **Russian in another font (measured).** Rubik is four `unicode-range` subsets. In the sheet, Skathi left the
  Cyrillic one unloaded (`check()` false) and drew a fallback, 63 px wide against Edge's 71. A minimal page
  (a div, a button, the page's font stack, a scroll box) does load it, so the cause was not found.
  `sk-port/fonts.ts` loads Rubik's faces after mount: 71 px.
- **Hover jitter: not reproduced.** The ink box of a hovered segment is identical before and during the
  hover (measured).
- **The "other" field (measured, minimal page).** Skathi matches `:focus-within` but does not paint its rule.
  It also keeps the `:focus-visible` outline that `input:focus { outline: none }` removes. In the tab: a ring
  at rest, a rectangle inside the field on focus. `sk-port/focus-within.ts` marks the focused element's
  ancestors, and `Overrides.svelte` draws the ring on that class; the input's outline is off without a
  pseudo-class. Now as Edge.
- **"+" on the keys tab (measured).** Centred across now (the button default). Still 1.5 device px below the
  box's centre, where Edge is 0.5 above. Flex centring did not move it. Open.
- **Shadows (measured on a white strip, same CSS).**
  - `text-shadow`: equal.
  - `--ui-shadow-drop` is two drop-shadows, and Skathi drops the second (documented). The logo's shadow was
    62 % of Edge's; one wider, darker drop-shadow in `Overrides.svelte` makes it 89 %.
  - The close button's glyph keeps about 20 % (not explained).
  - `box-shadow: 0 4px 16px` is lighter at the box (224 against 204) and fades further (34 px against 23).
    That is Skathi's blur; draft upstream issue.
- **Overrides removed at 0.8.5 (measured).** The root `line-height: normal` changes nothing now. The zh
  `line-height: 1.4` overshot (a label 17.33 px against 16).

## 14. Fullscreen dimming

**Not reproduced (measured, Desktop Duplication at 240 Hz, beta.4 and today alike).** Entering:
- the window goes black 4 ms after the key (the page's veil);
- 44 ms later the window is full-screen and black;
- about 130 ms of black, then a 120 ms fade in.

Leaving: the same, the whole screen black for 36 ms first.

**What differs from version 1 (from source).** Its shutter window turns the whole monitor black at once; here
the desktop around the window shows for those 44 ms. Skathi's `fade` transition is the system's on Windows
(documented).

**Prototype.** `FPUI_FS_ANIM=1` (e101144) has no black at all: the video's visual is animated by DirectComposition
and the swap chain resized once. Numbers are in the prototype's REPORT, section 49.

**macOS prototype (dd6bc62).** The same switch on macOS: the interface and the veil away, AppKit's own animation
instead of Skathi's fade, and mpv's drawable held at its windowed size while Core Animation scales the layer
(aspect kept), with one real resize at `Did{Enter,Exit}FullScreen`. A second fix (ebff66a) waits two frames before
the request, so the hidden interface is out of AppKit's snapshot, and lets the layer's view follow the window
while the drawable is held, so the live half of AppKit's cross-fade is not the old box in a corner.

Measured (display at 60 fps, 1080p60 and 2160p24, ui-port REPORT section 33): current transition, 23–24 black
frames in and 16–24 out, and at 1080p60 30–45 frames dropped by mpv per round trip; with the switch, 0 black frames
in 9 runs, one picture growing with the window, no jump at the one real resize, 0 drops in 8 of 9 runs (30 once,
cause not found). Left: AppKit's own short cross-fade at the end of the way out. Not checked: HDR, the mini
player, a second display.

## 15. Casting finds nothing

**Cause (from source).** Nothing of version 1's casting was in version 2; the stub answered `[]`.

**Fix (5a1f82c).** Version 1's discovery files are compiled in as they are, behind `native:cast`. Measured on a
LAN: Google Cast and DLNA list the one device present by 3 s. Connecting, the LAN server and the session are not
ported. Picking a device is refused with a message.

**Since (2026-12-01): the rest of casting.** Google Cast and DLNA are in the host as version 1 has them: the
CASTV2 client and session, the LAN file server, the ffmpeg prepare (copy or E-AC-3, the HLS rendition, the tracks
copy, the cache, cancel, progress), DLNA's load with its metadata and captions, controls, status, the device
check. The page's calls reach them through `host/cast.ts`. Out: a torrent that is still downloading (AirPlay
followed, below).

- **Measured, on loopback only.** `cargo test --locked` drives the shipping functions against a Cast receiver
  (TLS) and a DLNA renderer of the tests' own, which fetch the URL they are given: the file's bytes arrive whole
  and by range, a seek is a range from the new offset, a wrong token is 404, the server is gone after the
  session. A clip made by the bundled ffmpeg is prepared (E-AC-3 5.1, video copied), cached, canceled, and cut
  into an HLS rendition.
- **Not version 1's.** A stopped server takes its open connections with it (version 1's stay open until the
  receiver closes them, answering 404), and from the moment it is stopped a request on one of them gets no
  answer: the abort lands only when the runtime next polls the server, and on a loaded CI runner a kept-alive
  connection was still answered 404 in that gap. Quitting ends a live session: the receiver is told to stop, the server and
  a running ffmpeg go. A second prepare ends the first. Forgetting a prepared file resolves the path before it
  compares it. DLNA's load withholds a hidden file's title itself.
- **Not checked.** A real television, either transport. Windows: below. The macOS
  prompt for the local network in a packaged copy. The system does not stay awake for a cast (nothing in the
  player holds it awake, in either version; from source): a Mac that sleeps takes the server with it.
- **The ffmpeg tool.** macOS: `bundle-macos.sh` puts the LGPL build's `ffmpeg` in `Contents/Helpers`. Windows:
  `ffmpeg.exe` from the SDK's `bin` goes beside the DLLs (README, step 4).

**AirPlay (macOS), since.** The session is in the host: the rules in `airplay.rs` over a backend, the system's
half in `macos/airplay.m` (an `AVPlayer` muted beside mpv, the route picker invisible over the bar's cast button,
the detector), the HLS rendition, the address past a VPN. On Windows the calls answer as version 1's do.

- **Measured, without AVFoundation.** `cargo test --locked`: the session over a scripted backend (connecting
  until the route is external, `not_started` 4 s after the list closes, the unmute once, a seek held until it
  lands or 8 s pass, the end at the last known length, a position that moves read as playing, a fresh replace
  as `loading` with the item taken away first, one session, nothing left after a disconnect) and the rendition
  cut from a clip of ffmpeg's own (two audio renditions, WebVTT segments, the master) and served flat.
- **Measured, in the app, without a receiver** (`airplay:probe`, macOS 26.5, a 2x display, the hidden desktop).
  The content view is the page's size in every case (985x739, 900x675 after a resize, 1728x1084 in fullscreen
  without a Space, 985x739 after it) and is not flipped, so a CSS px is a point of it. The picker's box is the
  cast button's (42x36 at 865,679; 780,615; 1608,1024; 865,679 again), hidden, alpha 0, with its button. A
  click on that box does not land on it at rest; made as it is while the system's list is up (not hidden), a
  click on the box lands on it and one 12 px beside or above does not. It was never pressed.
- **Not version 1's.** A disconnect releases the LAN server (version 1's leaves it up with its token). Quitting
  ends a live session. `usesExternalPlaybackWhileExternalScreenIsActive`, which the SDK marks unavailable on
  macOS and version 1 sets through its bindings, is set only where the player answers to it.
- **Not checked.** Everything a receiver decides: the system's list opening beside the button and on which
  side, in a window, in both fullscreen ways and in the mini player; the route going external; a rendition
  accepted or refused and the fallback; the tracks selected on the set; the name from the announcement; a
  session across sleep. Route detection itself was not run (it is network presence).

**Firewall (measured, read only).**
- Version 1 has Allow rules (TCP and UDP, Public) for its exe. The installed beta's `fpui.exe` has none.
- The network here is Public.
- Running a new beta exe made Windows add **Block** rules (TCP and UDP, Public) for that exe's path. They were
  left as they are.
- Discovery still works with them: replies to the player's own queries pass. The cast server needs inbound
  connections and would be blocked by such a rule (inferred): the receiver accepts the load and fetches nothing,
  which the page reports as the firewall's message.
- Neither version's installer adds a firewall rule (from source): the rules above are what Windows made when it
  asked, or did not ask.

**Windows (2026-12-01).** Built there for the first time: no error and no warning, `cargo clippy --locked
--all-targets -- -D warnings` clean, both sets of gates pass. `cargo test --locked` passed 82 of 86 at first.
Two of the four causes were the host's and two the tests' own; with them fixed, and three tests added, 89 pass.

- **A session's goodbyes did not reach the receiver (measured; fixed).** The session wrote the media's STOP, the
  receiver's STOP and the two CLOSEs and dropped the socket. The receiver answers the first of them, and a
  socket closed with an answer unread is reset by Windows instead of finished; a reset discards what the other
  end has not read yet. The tests' receiver got `media:STOP` and then an error, in both the disconnect and the
  quit: the app on a television would have stayed up with nothing to play. macOS delivered all four. Now the
  session shuts its writing half and reads until the receiver hangs up, 400 ms at most (`castv2.rs`
  `Pump::hang_up`). A real television keeps what it has read through a reset more often than the tests'
  receiver does (inferred, not measured), so this may never have shown on one.
- **ffmpeg outlived a player that did not quit (measured; fixed).** Windows ends no child with its parent. The
  quit path kills a running prepare, but a player ended from the Task Manager, by a crash or at sign-out never
  reaches it: ffmpeg then ran on to the end of the film, writing a copy the size of the film into the cache. Every
  ffmpeg is now put in a job object that ends its processes when the player's handle to it closes, which the
  system does for a process that is gone (`prepare.rs` `end_with_the_player`). The test starts a player of its
  own, has it prepare an hour of film, kills it, and waits for ffmpeg to go.
- **The tests' own.** A file named with `<` and `>` cannot be made on Windows (the name there has the `&` alone;
  the title still has all three). A port nobody listens on is refused at once on macOS and after about two
  seconds on Windows, and the DLNA test's renderer asked such a URL four times inside a SOAP call that gives up
  after eight: the URL is now one whose port takes the connection and drops it.
- **Paths (measured; nothing to fix).** `a_windows_path_is_prepared_and_served`: a film whose folder and name
  have spaces, `&`, Cyrillic, Japanese and an accented letter; one under a path of more than 300 characters, given
  without the `\\?\` prefix; the first again with the prefix; and the first through a share of the machine's
  own (`\\localhost\C$\…`). Each is prepared by ffmpeg into a cache whose own folder has Cyrillic and a space,
  found again by the cache probe, served under its name (percent-encoded UTF-8) with the bytes whole, and the
  copy is forgotten by the path the prepare gave. A rendition is cut from the long path.
- **Files in use (measured by the tests that already were).** A canceled prepare leaves nothing in the cache and
  answers within 3 s; a clear of the cache spares the file being served and takes the rest; a prepared copy is
  deleted right after its session's end; a finished copy takes the place of its `.part` by a rename.
- **No console (measured).** The ffmpeg a prepare starts owns no window, visible or hidden, from a parent that has
  no console itself (`CREATE_NO_WINDOW`; it has a console host process and nothing on screen).
- **The tool (measured).** `ffmpeg.exe` of the SDK's `bin` is 540,672 bytes, FFmpeg n8.1.3 as a shim over the
  seven DLLs the player already has (the staged copies are the SDK's, byte for byte). It runs from the staged
  folder with nothing else on `PATH` but the system's, and does not start without the DLLs beside it. Its
  licence line is the LGPL's, version 3 or later: configured `--enable-version3 --enable-shared
  --disable-static`, with `--disable-libx264 --disable-libx265 --disable-libxvid --disable-libfdk-aac` and
  neither `--enable-gpl` nor `--enable-nonfree`.
- **Firewall (measured, read only).** The network is Public. Version 1's installed exe has Allow rules (TCP and
  UDP, inbound). The installed beta's exe has none, the test executables of this crate have none, and the staged
  copy's path has none: the tests' listeners are on loopback, and running them asked nothing and added nothing.
  No rule was changed. A copy that has never been allowed will be asked about, or blocked without a question,
  the first time it serves a television (the first listener that is not on loopback).
- **The player itself (measured).** The staged copy against the tests' receivers (`FPUI_CAST_DEVICES`, the
  `cast:` steps), muted, on screen.
  - Google Cast, an MP4: connected, loaded, paused, sought to 60 s, played, handed back. The local player was
    paused under the session and went on from 60 s after it. The receiver's log ends with the four goodbyes.
  - DLNA, the same file and steps, then the window closed while it played: the renderer's last action is `Stop`,
    the player's exit is clean.
  - A four-hour MKV whose audio needs E-AC-3 (a 1.2 GB copy, about 10 s): "Preparing the file… 53%" on screen
    with its bar while the film went on playing locally, then the session; the receiver fetched the copy.
  - The same prepare ended by "continue here" after 3 s, and by closing the window after 3 s: no ffmpeg left
    within 1.5 s, nothing in the cache, a clean exit, the receiver told to stop.
  - The window closed during a Google Cast session: the four goodbyes arrive.
  - The player ended by force during a prepare: ffmpeg is gone within 1.5 s. Its `.part` stays in the cache
    (457 MB there) until the next prepare of the same film writes over it or the cache's limit prunes it.
  - No window appeared in any run but the player's own (every visible window was listed every 150 ms): no
    console, no prompt of the firewall. The firewall's rules were the same after the runs as before.
  - Seen while doing it, on the page's side and not Windows' own: ending a session during its prepare puts the
    local player back where it was when the session began (it had played on for 3 s and went back by them).
- **The package (measured).** 2.0.0-beta.60 from this branch: `ffmpeg.exe` is in it beside the DLLs, and the
  packaged copy prepared an MKV with it and cast it to the tests' receiver.
- **Not checked.** A real television, either transport. The firewall's question on a copy that has never served
  one. The installer itself was not run.
- **Version 1.** Its session ends the same way and its prepare starts ffmpeg the same way (from source); neither
  was changed here, where it has no receiver of its own to be measured against.

## 16. The traffic lights (macOS)

**Reported (beta.4).** The window buttons sit a little short of version 1's left inset, and in an inactive window
they are much darker than in version 1, nearly merging with the title bar.

**Measured** (ui-port REPORT section 33; both windows inactive over the start screen, `CGWindowListCreateImage`):

| | centres (pt) | inactive disc over the bar | AppKit's disc layer |
|---|---|---|---|
| version 1 | x 25.8 / 48.8 / 71.8, y 33.8 | +34 a channel | 0.137 grey, plus-lighter |
| beta.4 | x 18.8 / 41.8 / 64.8, y 35.8 | (0, 0, 0) | 0.863 grey, plus-darker |
| 9134165 | as version 1 | +34 a channel | as version 1 |

**Causes.** The appearance: version 1 forces `darkAqua` on its window; v2's followed the system (light), under
which AppKit draws inactive buttons for a light title bar. Skathi's `appWindow.theme` does not set it on macOS
(draft upstream issue). The inset: Skathi centres the main window's buttons at (12, 17) in a 48 pt bar.

**Fix (9134165).** The host sets `NSApp.appearance` to `darkAqua`; the stub asks Skathi for (19, 19) with
`setTrafficLightPosition`. Version 1 grows its title bar instead of placing the buttons (CLAUDE.md gotcha 15);
in v2 Skathi places them by hand on every layout whatever the app does, so its setter is the only lever.
After a fullscreen round trip, with either transition, the buttons are on the same pixels with the same
inactive look (measured). **Not checked:** a display change or an appearance change.

## 17. Freezes during a live resize (macOS)

**Reported (beta.4).** A resize is smooth with the panels hidden; with the interface shown there are small freezes.

**Cause (measured, from source).** Version 1 takes the bars and every floating surface away while the pointer
resizes the window (`chrome.resizing`, from the native `frameplayer://window-resizing`). Skathi reports no live
resize, so v2 kept them up, and the page's work for them cost the frames: in-process live resizes at 1080p60,
96–107 fps with frame p95 17–25 ms and frames over 33 ms, against 113–117 fps and 14–16 ms with the interface
hidden. Skathi's restyle and layout cost the same in both.

**Fix (e9b4c0c).** The host watches AppKit's live-resize notifications (a resize a press began, none in a
fullscreen transition) and sends `resizing`; the stub hands it on as version 1's event. Measured with the
interface pinned up: 107–116 fps, p95 13–17 ms, none over 33 ms during the drags. Windows sends the same event
from its window subclass (40f5e04). **Not checked:** a physical drag; 4K.

## 19. Windows text against version 1: 0.8.5's rendering options

**Seen (beta.5 work).** Skathi 0.8.5 made its own "skathi-mode" rasterizer the Windows default and added
`font-dilation`, `font-smoothing`, `line-metrics` / `line-leading` (the "text preset"), `font-size-adjust` and
per-character font lists. beta.5 kept `"textRendering": "optimized"` without looking at the rest.

**Measured (ui-port REPORT section 50, crops in the PC's `text-2026-11-25` folder).** Against Edge 158 drawing the
same `src/` as v1's WebView2 does (with a transparent page too: identical), 126 text elements over the title bar,
the control panel, the context menu, the settings sheet and the start screen, en/ru/zh, 1.5×:

| Candidate | Ink vs Edge | Pixel error | Note |
|---|---|---|---|
| optimized (beta.5) | 0.97 | 9.5 | grayscale in this window, as Edge's: not ClearType. Control panel 0.91 |
| **optimized + `font-dilation: luminance`** | **1.03** | **9.7** | panel 0.99, title 1.03. **beta.6** |
| optimized + `antialiased` | 0.97 | 9.5 | no change |
| optimized + `subpixel-antialiased` | 0.96 | 8.8 | ClearType fringes on 57–68 % of text pixels; Edge has none |
| text preset (`line-metrics: snapped` + dilation) | 1.03 | 9.7 | every line box a pixel taller; menu rows 3.6–5.2 px off |
| skathi-mode | 1.14 | 15.6 | heavier, unhinted; `subpixel` and dilation change nothing (as documented) |
| skathi-mode + `antialiased` | 0.90 | 15.0 | |

Text in motion (the control panel's slide, the OSD's entrance, the sheet's fade): every candidate moved text as one
piece (column profile within 0.8 %, no softening), as Edge does; the re-raster 200 ms after the OSD's scale stops
changes it by 1.1 levels in one frame.

**Done (2a70063).** `font-dilation: luminance` under `html[data-sk-windows]` (set by `tauri-stub.ts`), below the
Rubik block of `Overrides.svelte`; macOS unchanged. The wired build is pixel-identical to the measured candidate.
`font-size-adjust` is not used: v1 does not set it, so Chromium does not adjust either.

**Still open:**
- Line boxes. `line-height: normal` at 150 % is a third of a CSS pixel off Chromium's whole pixel (Rubik 12.5px
  15.33 against 15, Segoe UI 16px 20.67 against 21; a minimal page, measured). The sheet's rows drift by up to 7 px
  by the fourth group. Draft upstream issue `line-height-normal-fractional-scale.md`.
- Chinese "…" and quotes: `app.css`'s `Han Punctuation` face is `local()` only, and Skathi does not consult
  `local()` (documented), so they come from Rubik: "设置…" is 5 px narrower than in Edge.
- Workarounds kept: the drop-shadow compensation (the second drop-shadow is still dropped, the `sk-css` mapper at
  a88f6683) and `fonts.ts` (not re-tested where Cyrillic first appears inside the sheet).

**Chinese regular text looks thin beside Onest (measured 2026-12-01, Skathi 0.10, the engine's own frames with the
display off, against Edge headless drawing the same words in YaHei UI; three setting hints at 150 %, the two that were
whole in the window at 100 %).** It has Edge's ink as it is:

| Candidate | Ink vs Edge at 12.5px, 150 % | Elsewhere |
|---|---|---|
| **as it is** | **1.00, 1.01, 0.97** | 100 %: 1.01, 1.01 |
| Onest and YaHei UI named alone for `html[data-lang='zh']`, body and controls | the same | no pixel of the home, three settings tabs and a menu: the glyphs are YaHei UI already (a list with SimSun changes them) |
| `font-dilation: auto` | 0.97, 0.98, 0.94 | thinner; the property's only other value in the documentation |
| the hints, `.rcard-left`, `.hero-left` at 13px | 1.08, 1.08, 1.04, as Edge's own 13px (1.08, 1.08, 1.07) | larger, not heavier; 155 of 2346 boxes of the settings moved, 20 rows among them; at 100 % Edge's 13px has 12.5px's ink (1.00) |
| `font-smoothing: subpixel-antialiased` | 0.99, 0.99, 0.96 | fringes; `antialiased` changes nothing |

A capture of the screen has the same ink. Nothing taken: the face's Regular is this thin, and it has no weight between it and Bold.

## 20. Live resize on Windows: the picture flickers or doubles, the window's edge jumps

**Reported (beta.5).** Resizing the window still makes the picture flicker or look doubled, and the window's edge
itself jumps; 840b7c3 (entry 3) did not cure it.

**Measured (ui-port REPORT section 51).** A tool reads every desktop frame (Desktop Duplication, 240 Hz) while it
drags our window's edge through the system's sizing loop, with an orange window of its own directly under ours.
Per frame, along a row and a column through the window, it finds three things:
- DWM's 1 px border;
- the last pixel of the window's content;
- the picture's edge (mpv draws a green border around a grey picture, or the colour bars of the clip).

| Run (8 px every 16 ms unless noted) | Frames | Orange inside the frame | Content shifted | Edge back | Doubled |
|---|---|---|---|---|---|
| Right edge, `sklayer` (default) | 796 | 88 (7 px) | 0 | 0 | 0 |
| Right edge, `split` / `video` | 786 / 778 | 91 / 90 | 0 / 0 | 0 | 0 |
| Right edge, hardware decoding | 811 | 88 | 0 | 0 | 0 |
| Right edge, bars kept up (`FPUI_RESIZING=0`) | 755 | 88 | 0 | 0 | 0 |
| Right edge, a Skathi page with no mpv | 704 | 90 | 0 | 0 | 0 |
| Right edge, fast (18 px every 8 ms) | 260 | 44 (17–35 px) | 0 | 0 | 0 |
| Left edge | 804 | 88 (at the right edge) | 88 | 0 | 0 |

- In every step DWM shows the window's frame at the new size one desktop frame before the content arrives.
- The window is transparent, so the strip in between shows whatever is behind it.
- Dragging the left or top edge also draws the old-size content at the new origin for that frame: the whole page
  and picture shift by a step and come back.
- The same with no video at all: not the routes, not mpv.
- The frame itself never moved backwards (apart from the aspect hold snapping a non-16:9 window at the first step).
- No frame had two pictures. The "doubled" look is inferred to be this strip and shift.

**Cause (from source, Skathi's `gpui_windows` at a88f6683).**
- The window is `WS_EX_NOREDIRECTIONBITMAP` with a composition swap chain.
- `WM_SIZE` only resizes the buffers and marks the window dirty. Drawing waits for the next vsync-driven
  `WM_PAINT`, and presents during the sizing loop may be dropped (`DXGI_PRESENT_DO_NOT_WAIT`, a 0 ms latency wait).
- Nothing waits for DWM.
- From our window subclass, a synchronous `RedrawWindow(RDW_UPDATENOW)` plus `DwmFlush()` in `WM_SIZE` changed
  nothing (83 strip frames), so it cannot be fixed from the host. Draft upstream issue
  `windows-live-resize-content-a-frame-late.md`.

**Mitigation (beta.6, `sklayer`).** A black visual 16000 px square behind everything in Skathi's layer underlay
(`make_backstop` in `windows/mpv.rs`; `FPUI_BACKSTOP=0` leaves it out). The strip is black, the player's own edge
colour, instead of the desktop.

| | Before | After |
|---|---|---|
| Right edge: frames with the desktop inside the window | 88 of 796 | 0 of 802 |
| Bottom edge (aspect hold) | 87 | 0 |
| Left edge: desktop at the stationary edge | 88 of 804 | 0 of 808 |
| Left edge: content shifted a step for a frame | 88 | 90 (unchanged: Skathi's) |
| Fast drag | 44 of 260 | 3 of 269 |
| Start screen, no file | 90 (page without the host) | 0 |

**Not checked:** version 1 as a reference. A portable 1.49.1 registers itself as the shell handler on first start,
and its veil writes into the installed player's web view profile (REPORT 46.9); neither can be kept off the user's
data.

**Upstream fix (argon-chat/skathi-gpui#2; merged 2026-11-25 and in the pin since Skathi 0.9.0, the backstop not yet measured again without it).** Presenting in `WM_SIZE` is too late (measured: the forced frame
went out 2.2–3.4 ms after `WM_SIZE`, after DWM's composition of the new rect; 90 strip frames, unchanged). The fix
draws in `WM_WINDOWPOSCHANGING`, before the rect is applied, when no dimension shrinks. Measured with Skathi
a88f6683 + the change, our backstop off:

| | Pin | With the fix |
|---|---|---|
| Right edge: strip frames | 88 / 796 | 2 / 733 |
| Fast drag | 44 / 260 | 2 / 269 |
| Left edge: content shifted | 88 / 804 | 2 / 742 |
| A Skathi page with no video | 90 / 704 | 2 / 619 |
| Edge a step behind the cursor (16 ms / fast) | 4.9 % / 41.9 % | 15.0 % / 39.8 % |

Beta.6 keeps the pin and the backstop. When the PR is merged, the pin moves and the backstop can be measured again
for removal.

## 21. Two fullscreen transitions (macOS)

**Reported (beta.5).** The green traffic light gives a smooth transition; a double-click (title bar or picture)
and the keyboard shortcut still go through the black curtain.

**Cause (from source, measured; ui-port REPORT section 35).** beta.5 had `FPUI_FS_ANIM` off. Double-click, F, Esc,
the player's menu item and leaving the mini player go page → `toggleFullscreen`/`exitFullscreen` → the stub →
Skathi's `setFullscreen(…, { transition: 'fade' })`: black. The green button, AppKit's Window-menu item and its
shortcut call `toggleFullScreen:` on the window directly; the page never hears of them, so no fade: that was
AppKit's own snapshot animation, not the prototype.

**Fix (5123b63).** `toggleFullScreen:` with a sender (fullscreen.m) is handed to the page's own command, so every way
in takes one path. The default transition (`FPUI_FS_ANIM` unset = `custom`) grows the live window to the screen
through AppKit's custom-window hooks, with mpv drawing at its windowed size and its view following the window, and
one real resize at the end; the way back is AppKit's animation. Measured at 1080p60 and 2160p24 (60 fps display
capture, a moving bar): no black frame on any way in (the fade: 28–31 in, 15–18 out); the picture frozen 15–88 ms
in (AppKit's way in: 100–140 ms) and 43–99 ms out; no extra drops; the mini player → fullscreen and a DV/HDR10
2160p clip alike. `FPUI_FS_ANIM=0` keeps the fade.

**Left.** macOS slides the fullscreen Space in from the right while the window grows (its black background beside
the window for ~300 ms). Since 1bef79d the way out is ours too (entry 22), so AppKit's cross-fade of two copies is
gone; the ~0.9 s holds once seen with our way out, and the slow HDR run, came from the measurement's own screen grabs
(without them 10 of 10 transitions and 3 of 3 HDR ones took 552–605 ms with no extra drops).
## 22. Where the picture ends up (macOS)

**Reported (beta.7).** Entering fullscreen, the picture jumps slightly down at the very end; leaving, there are first
black borders around it, then it jumps and snaps to the window's size. Bare mpv has neither.

**Measured** (ui-port REPORT section 36; a purple test field with edge markers, its edges read along the screen's
centre lines at ~15 captures a second, 1080p60):

| | entering: top's move after Did | leaving: top / height change after Did |
|---|---|---|
| beta.7 | 17 pt down (centre 557 → 574.5) | 33 pt / 65 pt (the picture 572 pt tall in a 640 pt window, then 637) |
| 1bef79d | 1–3 pt | 1–4 pt / 2–9 pt |
| bare mpv 0.41 | none (moves steadily into place) | none (the height tracks the window) |

**Causes (from source + measured).** Entering: our animation went to the screen's frame, 1728×1117, and AppKit then
settled the window at its fullscreen frame below the notch, 1728×1084: the picture re-centred 17 pt lower. Leaving:
AppKit's way out scales a snapshot of the fullscreen window, letterbox bars and all, into the window, then the live
picture snaps; and with our own way out, the held fullscreen drawable (bars included) was fitted, not filled.

**Fix (1bef79d), as bare mpv (`video/out/mac/window.swift`).** The animation's target is the frame AppKit gives the
window when the fullscreen mask is set. The way out is ours: at once to the windowed shape fitted into the screen, then
the mask off and the live window animated to its frame, the held drawable filled (its bars cropped) rather than
fitted, the last step drawn. 2160p24, the mini player, the green button and double-click end the same way (the
2160p windowed edges are not readable by the column method; frames show no jump). `FPUI_FS_EXIT=system` keeps
AppKit's way out.

## 23. A black flash around the window when leaving fullscreen (macOS)

**Reported (beta.8).** Sometimes, at the very end of the way back to windowed mode, something black flashes for an
instant just outside the window.

**Not reproduced (measured, ui-port REPORT section 37).** Over a white window of our own, the ring 14 pt around the
windowed frame streamed by ScreenCaptureKit at up to 120 frames a second: 157 exits by F, double-click, the green
button and Esc, at 1080p60 and 2160p24, with the controls pinned and auto-hiding — no black in the ring once the
window was in place, no darkening below the window's shadow, no missing shadow. Bare mpv darkens its shadow for a
frame at the end of every exit (grey, 20 of 20); ours does not.

**Not tried:** leaving through AppKit's revealed fullscreen title bar or menu bar (the title bar is a separate window in
fullscreen, which a custom exit does not animate; needs a real pointer), a second display, a dark desktop, Reduce
motion. **To the user:** which way out (keyboard, double-click, the green button after revealing the title bar at the
top, the menu), and what is behind the window, narrows it.

**Filmed (beta.8, ui-port REPORT section 38).** A phone at 120 fps shows the whole desktop — wallpaper, Dock, menu bar
— go dark for 1–2 frames, then over-bright and reddish for 1–2, at the end of every exit (whole-frame luma 59.9 → 41.9 →
60.1 over ~25 ms). Screen capture never sees it, which explains section 37: it happens in the display pipeline. Polled in
process across round trips: the screen's EDR value stays 1.000, every Metal layer of the window is BGRA8 sRGB without EDR,
and the display link stays at 120 Hz. So the EDR hypothesis does not hold; the panel's refresh mode (direct scanout at
the video's rate in fullscreen, composited 120 Hz after) is the likeliest remaining cause (inferred). The report lists
four `open --env` launches (`FPUI_FS_EXIT=system`, `FPUI_FS_ANIM=0`, `FPUI_PIN=0`, `FPUI_SDR8=auto`) to film against
bare mpv and version 1. Also found: the `lean` feature is not a default, so no package so far has had `FPUI_SDR8=auto`.

**Closed (after beta.8).** The user then saw the same flash by eye when leaving a browser's native fullscreen: it is
macOS's behaviour, not ours. Only where the desktop wallpaper is visible does it flash; other apps' windows around
ours stay as they are, so it is the desktop layer redrawn as the Space switches back. It is invisible to screen
capture. Of the four launches: `FPUI_FS_EXIT=system` still flashed and its animation was worse (the picture
stretched vertically, then narrowed); `FPUI_FS_ANIM=0` still flashed near the menu bar and showed no picture during
the transition; `FPUI_PIN=0` still flashed, and showed a black video area (24); `FPUI_SDR8=auto` still flashed. From
source, our way out changes no collection behaviour, window level or desktop setting; it sets the frame and the
style mask, as AppKit's own does. Nothing to fix on our side; no further work.

## 24. `FPUI_PIN=0`: a black video area (macOS)

**Seen** by the user while filming 23 (beta.8, `open --env FPUI_PIN=0`): no picture at all, the interface on top as
usual. `FPUI_PIN` is a measurement switch of the `child` route's layer and no package sets it. **Not investigated.**

## 25. A very dark picture, SDR and HDR (macOS)

**Reported (beta.8).** The picture is very dark in SDR and HDR.

**Measured (ui-port REPORT section 39; numbers and crops in `color-2026-11-25/CROPS.md`).** One ScreenCaptureKit HDR
capture per window, on still frames shown by QuickTime, version 1, bare mpv and v2. beta.8's SDR mid-grey frame:
mean 0.173 against v1's 0.298 and mpv's 0.299 (QuickTime 0.322); the ramp's code 128 at 0.290 against 0.510. HDR:
headroom 1.00 (no EDR), clipped at 1.0, mean 0.127 against QuickTime's 0.200.

**Cause (from source, confirmed by the measurement).** The file-driven surfaces (`FPUI_SDR8=auto`) belonged to the
`lean` feature, which is not a default, so every package sent every file to mpv's linear output and showed it in 8-bit
sRGB drawables: a gamma applied twice, and HDR never in EDR.

**Fixed (1fca180).** SDR files: 8-bit sRGB surfaces and the page's own `target-trc` (version 1's SDR colour setting).
HDR files: mpv writes PQ, BT.2020, no tone mapping of ours, into a 10-bit layer tagged BT.2100 PQ with HDR10 EDR
metadata, and macOS maps it to the headroom — what bare mpv does with `target-colorspace-hint`. Two other HDR ways were
measured and rejected: linear EDR lifted the black (libplacebo's 1000:1 target contrast against a 3248-nit peak; dark
frame p10 0.148 against 0.018), and a half-float drawable tagged PQ crushed the shadows (dark median 0.0029 against
0.0216). After: SDR equals v1 and mpv to the third decimal; HDR equals QuickTime (dark 0.0281 / 0.0216 / 0.0178 against
0.0281 / 0.0216 / 0.0179). **Not checked:** Dolby Vision reshaping, HLG, a display without EDR, a file with HDR10
mastering metadata.

## 26. Quitting does not stop playback at once (macOS)

**Reported (beta.8).** After Cmd+Q the window disappears but the video, and probably the sound, go on for a while.

**Cause (sampled, measured).** Cmd+Q, the app menu's Quit and the Dock's Quit reach gpui's
`applicationShouldTerminate:`, which answers TerminateLater and never replies. AppKit waits inside `terminate:`, so the
app loop gpui stops cannot return; the process ended only at Skathi's 4 s teardown deadline ("the teardown passed its
4 s deadline"), and mpv, destroyed after Skathi's quit, played on hidden until then. Driven in process: the window went
at +0.27 s, the process at +4.08–4.10 s, for all three. Closing the window (the page's own close) was already prompt:
+0.08 s.

**Fixed (7fbfdf0).** The first sign of a quit hides the video layer and pauses mpv, before Skathi's quit runs; a user's
quit then gets `replyToApplicationShouldTerminate:NO` after gpui's queued quit, so the embedder ends the process as
designed (a logout, restart or shutdown keeps gpui's answer). After: paused at +1 ms (closing: +8 ms), the window
and the process gone at +0.24–0.25 s, a clean shutdown (exit code 0). The sound's end is **inferred** from the pause:
the measurement plays muted with no audio output at all. **Not checked:** a real click on the close button and a real
Cmd+Q (both driven in process here), a logout. Upstream: argon-chat/skathi#112.

**A Dock quit, again (s40).** A Dock quit (the Apple Event) still hit the deadline now and then: 1 of 6 runs with the
reply queued once, 4 of 10 with it repeated every 100 ms, so the reply was not what was lost. The event runs
`terminate:` inside `nextEventMatchingMask:`; gpui's quit stops the app loop and posts a wake-up event, which
AppKit's wait can take, and the outer `nextEventMatchingMask:` then slept on with the stop flag set (inferred). After
the reply the host now posts its own wake-up event every 100 ms until the process ends: 12 of 12 Dock quits clean,
Cmd+Q, the menu and closing 3 of 3 each, all +0.24–0.27 s (measured). In the clean runs the process was gone before the
first wake-up, so which change made the difference is not settled.

## 27. The picture stretches through fullscreen (Windows)

**Reported (beta.6).** Entering fullscreen is instant and the window no longer jumps to the top-left corner. But
when the video's shape differs from the screen's, the picture stretches vertically during the transition and
squeezes back at the end; leaving, it is too short and then stretches to its size.

**Seen (measured, ui-port REPORT section 52).** Desktop Duplication at 240 Hz, the picture's rect found at full
resolution in every desktop frame, 2.39:1 and 4:3 clips on a 16:9 screen. beta.6 as shipped (`FPUI_FS_ANIM`
unset, the page's veil): after about 140 ms of black, 9–10 desktop frames of a 2.39:1 picture drawn 3840×2160
(aspect −25.6 %) before it snapped to 3840×1608; leaving, 1975×615 (+34.5 %) for 9 frames before 1975×825. With
`FPUI_FS_ANIM=1` the picture was stretched through the whole 220 ms (67–83 frames over 1 %, worst 47 %) and
snapped by up to 276 px at the end. Entering, the windowed picture also sat in the screen's top-left corner for
3–4 frames.

**Cause (from source).** On the `sklayer` route the swap chain keeps its size while the element's box changes:
`SETTLE` (120 ms) after a new size, and through the animation. Meanwhile `SkVisual::apply` and `animate` scaled
the whole chain to the box with separate x and y scales. The chain holds mpv's picture letterboxed for the old
box's shape, so whenever the old and new boxes differ in shape, the picture (and its bars) is stretched until the
chain is resized and mpv draws the new letterbox. The corner frames: the visual's offset is in the window's
coordinates and the window moves to the screen's origin before Skathi places the layer again.

**Fix (a9ce2aa).**
- The control thread publishes mpv's placement inputs: display size after rotation, `keepaspect`,
  `video-unscaled`, `panscan`, `video-zoom`, `video-pan-*`, `video-align-*`, `video-scale-*`,
  `video-margin-ratio-*`. `PicLayout::rect` ports `video/out/aspect.c` in its integer steps.
- `SkVisual::fit` maps the picture's rect in the old chain, with one scale, onto the rect mpv will draw in a chain
  of the box's size. Without a known layout, or with `keepaspect=no`, it falls back to the stretch.
- The chain's visual is a child of a `frame` visual clipped to the box. The bars and whatever the picture leaves
  of the box are black (the chain's own bars and the backstop).
- `animate` moves scale, offset and clip on one ease-out curve, so the picture's rect is a blend of the two
  rects and keeps its shape.
- Entering, `WM_WINDOWPOSCHANGED` puts the visual back at its box on screen in the new coordinates, as the way out
  already did.

**After (measured).** Aspect error at most 0.24 % in every frame of every transition, which is mpv's own 1 px
rounding in the window. No frame over 1 % except the exit's landing. No step when the chain is resized: 0 px
between 300 and 1000 ms in all 12 recorded transitions. The same holds with 4K clips, with a window of another
shape, when paused, and when entering from the mini player (which first restores the window, as before). Live
resize: unchanged against REPORT 51 (0 frames with desktop inside the frame, the same 90 frames of Skathi's
one-step lag).

**Default (886eb94).** With the shape kept, the animated transition is the Windows default from beta.7: no black
either way, where the fade showed no picture for 22–38 desktop frames each time. `FPUI_FS_ANIM=0` brings the fade
back.

**Left.**
- Leaving, 0–3 desktop frames (up to 12 ms at 240 Hz) when the window is restored. DWM composes the window at its
  new origin before the visual's landing commit, which is issued at the right moment (logged). The picture is
  displaced by the window's origin and clipped, or off the window (then the window is black). beta.6's flag had
  0–2 over 7 runs; 0–3 over 17 runs here, so this is the same race, not a regression. Not fixed.
- The entry from the mini player: the chain is the mini player's size, so the picture is upscaled (soft) until
  the chain resize at the end. Inferred from the log; not compared by eye.
- Not checked: HDR output, a second display, the `split` route (the transition is `sklayer` only).

## 28. Windows colour, checked against the Mac's 25

**The question.** The Mac found that every packaged build sent every file to mpv as linear light
(`target-trc=linear`, `target-peak=203`) into 8-bit layers: gamma twice, SDR much too dark, HDR without the display's
range (25, 1fca180). Does the Windows host do the same?

**From source.**
- 1fca180 changed only `src/macos/`; nothing shared reached Windows.
- The Windows host also pushes `target-trc=linear`, `target-prim=bt.709`, `target-peak=203`. They are right for the
  copy routes (`element`, `video`, `split`), whose surface is half-float scRGB, so linear is the matching encoding.
- On the default `sklayer` route those options are overridden. The control thread sets the target from Skathi's
  display report:
  - HDR display: `target-trc=pq`, BT.2020, `target-peak` = the display's peak and `hdr-reference-white` = its SDR
    white, into an R10G10B10A2 chain with `DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020` (REPORT 45.9);
  - SDR display: an 8-bit B8G8R8A8 chain with `target-trc=srgb` forced.
- Version 1 (`session.ts`) sets `vo=gpu-next`, `hwdec=auto-safe` and no target option on Windows; its SDR colour
  recipe is macOS-only.

**Measured (ui-port REPORT section 53).** This PC's display is in HDR (read only: SDR white 240 nits, peak 1000).
Desktop Duplication in scRGB, patch luminance in nits; the references were Edge (playwright's temporary profile) and
Windows' Media Player, each made topmost and checked to be on top before a capture.

| | 1/11 | 4/11 | 6/11 | white | photo mean | HDR bars 1000 / 203 / 10 |
|---|---|---|---|---|---|---|
| v2 (HDR10 chain) | 0.77 | 21.4 | 55.4 | 239.6 | 13.72 | 996.5 / 202.7 / 10.01 |
| Edge | 1.24 | 26.1 | 62.7 | 239.3 | 15.00 | 1007.5 / 202.8 / 10.05 |
| Media Player | 1.94 | 25.8 | 60.3 | 238.1 | 15.53 | 1007.5 / 202.8 / 10.05 |
| v2 8-bit, `srgb` forced (beta.6/7) | 2.93 | 26.7 | 60.6 | 239.9 | 16.24 | – |
| v2 8-bit, interface's `target-trc` (1df1624) | 2.09 | 26.3 | 61.4 | 239.9 | 15.73 | – |

- HDR: v2 outputs HDR10 and is as bright as Edge and Media Player (within 1.1 %).
- SDR on the HDR desktop: white is at the desktop's SDR white, as in the references. The curve is mpv's BT.1886
  (a 2.4 power, to 1 %), where Edge uses 2.2 and Media Player sRGB: mid-tones 8–12 % darker, the photo 8.5–11.7 %.
  This is not the Mac's defect (that one was about half). Version 1 draws through the same mpv decode into its own
  HDR10 output (inferred; neither version 1 nor bare mpv was run, see the report). Kept.
- The 8-bit chain, forced on this HDR desktop with `FPUI_LAYER_SDR=1` and composed by DWM as SDR content: the forced
  `srgb` lifted the shadows.

**Fix (1df1624).** The 8-bit chain keeps the interface's own `target-trc`: mpv's `auto` (no adaptation) when the
interface sets none, which is what version 1 does on an SDR display (from source). In the emulation the ramp then
follows DWM's sRGB curve, within 7 % of Media Player in the shadows and 2 % in the mid-tones; the photo is within
1.3 %. `FPUI_SDR_TRC` sets the value for measuring.

**Not checked.**
- A real SDR display: the PC's HDR state was not changed; that path was measured only as DWM composes it on this HDR
  desktop.
- Version 1 and bare mpv side by side: version 1 is not launched with the user's data, and running a downloaded mpv
  build was not permitted in this session.
## 29. Fullscreen round trips in a row: the windowed picture comes back shorter (macOS)

**Seen (s40)** while checking the pin bump with s36's capture: six round trips through the page's own fullscreen
command (the path F takes), `edge1080p60`. Entering moves 0–4 pt after Did, as in s36. The first exit too (3–4 pt),
but on later exits the windowed picture settles ~70 pt shorter (height 634 → 561–565 pt), and once in six an exit
took ~1.1 s with a 133–152 pt move. The same at the old pin (`a88f6683`) and the new (`5cada8fa`), with the static
faces and without, so not from this round. s36 drove F as a key event and did one round trip per launch; whether
that is the difference is **not checked**. **Not investigated.**

## 30. The disk image: what updates and what does not (macOS)

**Built (beta.11, ui-port REPORT section 41).** `scripts/dmg-macos.sh`: vpk's bundle in version 1's layout, the image
signed, notarized and stapled. A quarantined copy of the image and of the app dragged out of it: `spctl` accepted,
`source=Notarized Developer ID`; `syspolicy_check distribution` passes.

**Updates (measured, from a local feed, copies under test names with their own `HOME` and data).**
- Copies in `/Applications` and `~/Applications` (owned by the user, as a drag leaves them): the update is downloaded,
  `UpdateMac` swaps the bundle and relaunches it (~2.7 s), with no password, no `osascript`, the bundle still the user's
  and its signature valid.
- The first update after the install is a **full** download (55 MB): the image leaves no package in
  `~/Library/Caches/velopack/FramePlayer2/packages`, and Velopack says "no local/base package". The full package is
  kept there, so the next update is a delta (49 KB in the test). The per-user `.pkg` install has no such folder
  either (seen on an installed beta.8), so it is the same there (inferred).
- Run from the mounted image (read-only): before `ceb67cf` the update would have gone to `UpdateMac`, which asks for an
  administrator's password when it cannot write (`osascript … with administrator privileges`, from its strings; not run).
  Now: "update not applied: … is not writable", the app keeps running, nothing else is started. A translocated copy
  (`/AppTranslocation/` in the path) is refused the same way (from source; not run: it needs the first-launch dialog).

**Not checked.** macOS's first-launch dialog for a quarantined app, and whether a copy moved by Finder runs untranslocated
(both need a person); a standard user (no account was created). From the permissions: a standard user cannot write
`/Applications` (root:admin 775), so Finder asks for an administrator to copy there; whether the bundle then belongs to
the user is not known, and if it does not, updates are refused as above and the copy stays on its version. Dragging to
`~/Applications` (which the image does not offer) or the per-user `.pkg` works without an administrator.

**Uninstall (drag to the Trash) leaves:** `~/Library/Application Support/app.frameplayer2` (the data: settings,
history, logs, imported subtitle fonts; 11 MB on this Mac), `~/Library/Caches/velopack/FramePlayer2` (the last full
package, ~55 MB, after the first update), `~/Library/Preferences/app.frameplayer2.plist`, and a system cache folder
`/private/var/folders/…/C/app.frameplayer2`. A `.pkg` install also leaves its receipt (`pkgutil --pkgs`).

**Explained and fixed (s42, ui-port REPORT section 42).** Driven through the page's own fullscreen command, logged at
every Did and 900 ms after (`FPUI_FS_LOG`: window frame, content view, layer view, drawable; plus the page's viewport
and mpv's `osd-dimensions` / `video-out-params` over IPC):
- **Nothing drifts.** Over 10 round trips (and 160 more transitions) every size comes back the same: window
  1137×640 pt, layer 1137×640, drawable 2274×1280, viewport 1137×640, mpv 1920×1080 into 2274×1280.
- **The ~70 pt** was the capture's reading: `fscap2` walks the picture's colours from the centre, and with the controls
  shown the control panel covers the bottom of the picture once the transition has given the interface back. With the
  controls hidden every exit reads 634 pt.
- **The slow exits with a jump** (1.0–1.5 s, 117–174 pt): the exit's animation was started from a main-queue block,
  which under display load ran ~1 s late, behind gpui's own main-queue work: no animation step before Did in 1–5 of
  10 exits. From the run loop instead: every exit stepped before Did, 200 of 200.
- **What remains** is AppKit's own: sampled during the stalls, the main thread waits inside AppKit for the window
  server (`NSCGSTransactionSynchronize`, in `setStyleMask:` and `doAfterEnterFullScreen`). It showed with a screen
  capture running (1–2 of 20 transitions) and once without it (8.8 s, on the build before the fix); not in 140 uncaptured
  transitions with the fix. Not ours to fix.
- s36's numbers hold: enters move 0–3 pt after Did, exits 3–4 pt.

## 31. Fullscreen in and out: the black bars grow in small jerks (macOS)

**Reported (beta.12):** the letterbox bars grow in small jerks both ways; beta.8 "looked smooth".

**Measured (ui-port REPORT section 43).** The composed picture's top and bottom edges per display frame, from a
4-pt ScreenCaptureKit column at the screen's centre (light enough not to load the window server), with the
transitions driven in process (the green button's action) in ad-hoc copies of beta.8 and beta.12. Inside 5–95 % of
the travel, "stutter" = frames where the edge holds, moves backwards, or jumps more than 2.5× the median step,
per 100 frames:

| | beta.8 | beta.12 | fixed |
|---|---|---|---|
| 1080p SDR in / out | 74.8 / 47.8 | 67.9 / 41.1 | 28.3 / 11.0 |
| 4K SDR in / out | 79.2 / 44.2 | 70.6 / 38.7 | 53.1 / 13.4 |
| 1080p HDR in / out | (not readable: beta.8 drew HDR in 8 bits) | 66.3 / 42.0 | 13.7 / 8.6 |
| 4K HDR in / out | (same) | 55.5 / 37.7 | 13.2 / 8.3 |

So it was not a regression: beta.8 was as jerky. **Cause:** the transition resized the window once per step from
the main thread; the steps (an NSTimer, then a CADisplayLink) came 10–14 ms apart and 35–56 % of them missed a
display frame, the main thread busy with AppKit's resize and Skathi's own frame. Hiding the page did not change it.
**Fix:** the window takes its end frame at once (it is transparent; the page is hidden for the transition) and the
video layer, black behind the held picture, is animated from the old box to the new one by Core Animation, in the
render server at the display's rate; the window's frame and the layer's start go in one transaction, and the way
out swaps the window to its windowed frame and the layer to its bounds in one transaction at the end. The end of
the motion is as before (largest step ≤ 10 pt in ordinary transitions). `FPUI_FS_MOVE=window` keeps the stepped
window (now on a display link). **Left:** a 1–2 frame jump of the picture at the very start of every enter, present
in beta.8 and beta.12 alike (before our animation begins); the 4K SDR enter is held back by occasional slow
transitions (~1 s). **Not checked:** a real click with the app frontmost; a second display.

## 32. beta.13's fullscreen: a bounce and a beep from the second time on; black around the picture on the way out (macOS)

**Reported (beta.13, real keys and clicks):** the first enter is fine; from the second on, the window goes fullscreen
and comes straight back, with the system's error sound. On the way out, black bars stay above and below the picture
until the end.

**Cause of the bounce (measured, ui-port REPORT section 44).** With the app active and the window key, the first
responder was `GPUIView` (the page) before the first transition and the window itself after it, for good: beta.13 hid
the page for the transition (`setHidden:`), and AppKit takes the first responder from a view it hides and does not give
it back. Every key from then on (F, Esc) reached the window instead of the page: no responder, AppKit's beep, and the
page's fullscreen state out of step with the window's. beta.12 kept `GPUIView` throughout. **Fix:** the page is still
hidden (merely transparent, it kept presenting frames and the layer's animation stalled behind them: an enter held
250 ms), and the first responder is handed straight back to it, and again when it is shown. Measured: 11 of 11 round
trips through the green button's path and 11 of 11 through the page's own call (what F and double-click end in), the
app active: no failed transition, no beep, the first responder `GPUIView` at all 66 checks.

**Cause of the bars.** beta.13 animated the video layer and kept the fullscreen mask to the end, so around the shrinking
picture was the fullscreen Space's black until the window left it (16:9: 120–151 pt above and below until ~540 ms).
With the mask taken off at the start, a layer animation is not shown at all while the Space switches (the picture held
full size, then snapped). **Fix:** the mask comes off at once and the window itself shrinks from the screen's frame
straight to the windowed one, through AppKit's own animated resize (`animationResizeTime:` the transition's), the layer
filling it with the held fullscreen picture: the picture keeps its aspect and its bars shrink away. Measured bars
above/below: 16:9 at 25/50/75 % of the way 40/28/12 pt, gone by ~430 ms; 4:3 65/30 pt, gone by 50 % (~290 ms). The
title bar is transparent meanwhile. Stutter per 100 frames (s43's measure) stays near s43: background 1080p SDR
31.5/11.6, 4K HDR 10.6/9.3, 1080p HDR 16.6/19.8, 4K SDR 41.8/22.7 (in/out); the window-moving exit is a little less
even than s43's layer exit on HDR 1080p and 4K SDR. **Not checked:** a real keypress (the paths were driven in process;
the responder is what the key goes to).

## 33. Leaving fullscreen: two windows at once, and the interface left behind (Windows); the bars come back by themselves (both)

**Reported (Windows beta.8).** Shrinking back from fullscreen there is, for a moment, the small final window and a
full-screen black behind it. The logo, the control bar and the rest are drawn at their fullscreen places during
the shrink and jump into the window at the end. And a design request for both systems: the interface should go
before a fullscreen change, either way, and not come back by itself afterwards, only on what normally raises it
(a mouse move over the window, a key that shows the controls), as after idling away.

**Seen (measured, ui-port REPORT section 55).** Desktop Duplication at 240 Hz over a flat backdrop window, so that
black, the clips' picture, the backdrop and anything else (the interface) are told apart in every frame; F and
mouse moves posted to the player's own window only. beta.8, 2.39:1 and 4:3, 1080p and 4K: black outside the box
the picture is animated in, over up to 78 % of the screen, for 39–42 desktop frames entering and 52–53 leaving.
On the way out the bars at their fullscreen places for about 40 ms (2.39:1, 69–71 frames counted over the
second, the windowed bars' return included). After the transition the bars came back by themselves both ways
(F's own poke), about 410 ms after the key.

**Cause (from source).**
- Black: the window is made full screen at the start of the way in and stays full screen until the end of the way
  out; only the video's visual is animated. The backstop (KNOWN-ISSUES 20: a black visual far larger than the
  window, behind the video) was never clipped, so the whole full-screen window was black around the moving
  picture.
- The interface: the key that starts the transition raises the bars (`pokeUi`) before the chrome's mask waits
  (the veil's two frames and 30 ms) and the stub hides the interface (`data-fs-anim`) only when it is called, so
  for those frames the bars were on screen at the old layout; and `data-fs-anim` came off 150 ms after the end
  with the bars still raised by that key.

**Fix.**
- `7bf3c07`: the backstop sits in an untransformed holder whose rectangle clip follows the box on the video
  clip's curve; entering, the clip is the old box from the window's move until the animation starts; it is
  dropped at the exit's landing and after the entry's animation. Outside the box the window is see-through, as
  the window it is becoming will be.
- `db55d20` (shared `src/`, off in version 1): `windowTransition` (a leaf module) lets a host send the bars away
  for a fullscreen change. `chrome.hushed` is a term of `idle`, set at the start of `toggleFullscreen` /
  `exitFullscreen` and cleared by the next `pokeUi` after a grace (the transition plus 300 ms: the starting key's
  own poke, and the move Windows reports when a window changes under a resting pointer, fall inside it). Where the
  setting would never hide the bars (a window, "only in fullscreen") the cursor stays.
- `8954f8c` (v2 stub, both systems): turns it on; under the animation the whole interface is off at once from the
  start (`windowTransition.begin`), and on Windows the transition waits two frames for that, as macOS did.

**After (measured, Windows).** Black outside the box: 0 frames either way (18 runs). Interface during either
transition: 0 frames. After enter and after exit: no interface until a posted mouse move (then the bars, and they
idle away as usual) or Escape; moves posted inside the transition did not raise them. Aspect ≤ 0.25 %, nothing over
1 %, settled at 244–266 ms, mpv dropped 0: as before. `FPUI_FS_ANIM=0` (the fade): the bars stay away after it too.

**Changed since: the bars come back by themselves after the way out (7591232), and in onboarding both ways.**
The rule above ("no interface until a move, after enter and after exit") now holds for the way in only. After the
way out a window stood without a title bar or controls until the pointer moved, and Escape, F and a double click
move nothing; so the way out ends as activity does, once the host has nothing running or waiting and the
transition's mask is off (`windowTransition.settled`, looked at once a frame), and the ordinary rest follows.
While the bars are the thing on show (`chrome.showcase`, onboarding's preview) the same happens on the way in.
A host without `settled` waits the grace period instead.
- Measured (macOS, in process, from the request to the bars raised; no pointer event): out of fullscreen
  +770 to +805 ms in onboarding, playing, paused and on the start screen, by F, the bar's button, a double click
  and the green button; into fullscreen in onboarding +787 to +820 ms; nothing of the bars between the host's
  `will` and `did` in any run. Into fullscreen with a file or on the start screen: still nothing until a move
  (5 s watched; with a move 3.5 s after the request, raised 11–18 ms after it).
- The way in took 3.0 s in onboarding at first (the build after 7591232; measured on the visible desktop too):
  the wait read "the host has a target" as "busy", and in fullscreen without a Space the macOS host's target is
  `true` for as long as fullscreen lasts, since the window's style mask never says it; every way in ran into
  the wait's 3 s give-up. The host now says whether a transition runs or a request waits (`fs_busy`,
  fullscreen.m `fpui_fs_busy`). The give-up stays as a net and, under a test sequence, logs the term that held it.
- Not checked: a real pointer; a fullscreen Space (`FPUI_FULLSCREEN=native`); Windows since 7591232.

**Changed again: with a film the bars stay away after the way out too.** The return was asked for where the bars are
the thing on show; applied to every way out it raised the interface over a film nobody had touched (reported on
2.0.0-beta.32, Windows). `barsReturn` (`window-transition.ts`) now allows it for onboarding in both directions and
for the start screen on the way out, and nothing else: playing or paused, the picture is bare until the viewer does
something. Unit-tested; the measurements above for playing and paused describe the build before this.

Measured on Windows (the page's `chromelog` step, in process, no pointer event before the way out and no system
input; 3840x2160 at 240 Hz; the desktop's real cursor read and left where it was, the window placed around it or
away from it):

- before (2.0.0-beta.32's payload), a film playing, out by the F key's handler: the bars rose 521 ms after the
  request, 8 ms after the transition's mask came off, and were away again at 1.95 s;
- after, a film playing and a film paused, out by the F and Escape handlers, the bar's button and the double
  click, with "hide the controls" at always, only in fullscreen and never, the real cursor inside the window's
  final box (24 runs): the bars and the title bar not raised in the 7.5 s watched, in every run. The same with
  the real cursor outside the box (5 runs) and with `FPUI_FS_ANIM=0` (6 runs). No pointer report from the
  system raised them after the grace period with the cursor at rest inside the box the window shrank to;
- then one pointer move, or a key that is not a quiet one (Space), raised them 14-21 ms later and they were away
  again at 1.41 s where the setting lets them hide. A quiet key (the volume's) leaves them away, as anywhere;
- onboarding: back by themselves 611 ms after the way in and 400 ms after the way out; the start screen: the
  title bar back by itself 757 ms after the way out (F and Escape).

With "hide the controls" at never the bars are away after the way out as well, until the viewer does something:
the setting says they do not hide while the pointer rests, and a fullscreen change still sends them away.
Not checked: a real pointer moved by hand, a touch, HDR.

That was then changed: at never, the way out gives the bars back (`barsReturn`'s `never`; unit-tested, not yet seen on
a screen).

**Left.**
- The exit's landing (KNOWN-ISSUES 27): still 1–2 desktop frames, but the window is now see-through there rather
  than black (the backstop clip is in the old coordinates for that frame). Seen once with another window behind.
  Fixed since: entry 53.
- The exit's largest desktop-frame gap: 8.2–8.4 ms (one repeated 240 Hz frame) in 3 of 4 runs of the 2.39:1 1080p
  clip, in the curve's last 40 ms (steps ≤ 16 px), against 4.4–4.6 in all of beta.8's; 4.5–4.6 in all 4:3 4K
  runs. Inferred: DWM now composes the desktop behind the window, where the opaque full-screen black covered it.
- macOS: the shared change is on there too and has not been run on a Mac.
- Not checked: a real pointer resting over the window through the transition (no system input was sent; the
  window's own move report was posted instead), HDR output, a second display.

## 34. Quick fullscreen toggles end in the state not asked for (macOS)

**Checked after the Windows report (ui-port REPORT section 46).** 24 sequences, the app active: in-out-in and
in-out-in-out with 0, 30, 60, 120, 200 and 300 ms between the requests, through the page's own toggle (F, double-click,
Esc) and through the green button. beta.15: no bounce, no beep, no failed transition, page and window always agreeing,
the interface never left showing; but **4 of 24 ended in the state not asked for** (in-out-in at 60 ms windowed,
in-out-in-out at 0 and 60 ms fullscreen, the green button's in-out-in-out at 300 ms fullscreen).

**Causes.** (1) The page asked through Skathi's `setFullscreen`, which compares with the window's style mask, and the
mask is the target's from the start of our transition: requests that came mid-transition were lost, and AppKit
refuses a toggle while one runs anyway. (2) The page re-reads its mirror from `is_fullscreen` on every resize, and
the window's mask took a request back before it was carried out. (3) The page read its state before an `await` and set
it after (shared page code, fixed for both systems in 180eafd).

**Fix.** fullscreen.m keeps the **wanted** state (`fpui_fs_want`): a request while idle toggles at once, one
mid-transition waits, and when a transition is over (Did or a failure) the latest is applied; transitions AppKit
begins itself set it from their Will. On 180eafd's contract the module answers `fsQueued()` and `fsTarget()` (the
wanted state while anything runs or waits, `null` when idle); the stub's macOS branch hands the request to
`fsWant(on)` instead of `setFullscreen`, and keeps the page's own request for the two frames before it reaches the
host. **After:** 24 of 24 as asked; no bounce, beep or failure; page and window agreeing; the interface never left
showing; the largest one-frame move of the picture 208 pt (was 345), the queued transition starting only after the
previous one's Did. beta.14's focus fix holds (11/11, the first responder at all 66 checks).

## 35. Quick fullscreen toggles: the background, the picture in a corner, the wrong final state (Windows)

**Reported (Windows beta.9).** Fullscreen in and out slowly is clean; F / double-click / Escape in quick succession,
before a transition finishes, shows a frame of the background where the picture should be, the picture jumping to
the window's top-left corner, and so on.

**Seen (measured, ui-port REPORT section 56).** Desktop Duplication at 240 Hz over the flat backdrop; F and Escape
posted to the player's own window as schedules (in-out, in-out-in, in-out-in-out, in-Escape, and out-in from
fullscreen, 0 / 30 / 60 / 120 / 200 / 300 ms apart); after each run one more F, which must change the window's state
(otherwise the page and the window disagree). beta.9, 30 runs: **14 ended wrong** (the state not asked for, or the
probe F doing nothing); in-out at 0 ms lost the picture until the window closed; 21 frames of the picture jumping
> 150 px in one frame, 12 one-frame spikes, 372 frames with its shape > 1 % off, 4 with it in the corner.

**Causes (from source).**
- The page read `chrome.fullscreen` before awaiting its veil and set it after, so a second press inside that wait
  read the old state; and it rewrote the mirror from `isFullscreen()` on every resize, which mid-transition is the
  state on screen (shared, also macOS's 34).
- The stub ran a second transition beside the first: an enter inside an exit's 220 ms had that exit's timer
  restore the window afterwards; `fs_enter` over a pending way out replaced its target with the full-screen box;
  `fs_exit` over a running way in restarted from the full box (the one-frame spike).

**Fix.**
- `180eafd` + `71faa0f` (shared): a toggle is decided against the state asked for last, set before anything waits
  (`src/lib/fullscreen-request.ts`, tested); a request overtaken during the veil sends nothing; the resize handler
  leaves the mirror alone while a request is pending; a host that queues (`windowTransition.queued`) gets the
  request in the same tick and answers `is_fullscreen` with the state it is heading to.
- `716f467` (Windows host): `FsQueue` in mpv.rs, one transition at a time; the stub carries out each step and asks
  for the next once `fs_busy` (the picture landed, the chain at the box's size) reads false; only the last request
  counts, a pair that cancels inside the first two frames moves nothing.

**After (measured, 60 runs on a6ed694).** Final state as asked and the probe F working: 60 of 60. Picture lost: 0.
Shape > 1 % off: 0 frames. Jumps 4, spikes 2, the picture in the corner 2 frames, in 2 runs: an enter that starts
right after a landing (also at 300 ms, so not a quick-toggle effect).

**Left.**
- The enter's corner frame: DWM composes the window's new rect before the commit `WM_WINDOWPOSCHANGED` makes. A
  pipe write in that handler raised it from 1 in 6 to 11 in 12 enters (measured), so it is a race that any delay
  there loses. Ideas not tried: anything that ties the window's move to a DirectComposition commit (as for 27's
  exit landing).
- The exit landing: 1–2 frames per exit, as for a slow toggle (33). Fixed since: entry 53.

## 36. Live resize: the picture doubles and the edge jumps (Windows, a corner drag)

**Reported (every Windows beta).** Resizing the window, the picture doubles and the window's edge jumps. REPORT 51's
captures never showed either: they dragged single edges.

**Seen (measured, ui-port REPORT section 57).** The sizing loop's own messages sent on the window's thread (rz.rs
`FPUI_RZ_DRIVE`; no pointer, no system input), every `WM_SIZING` logged before and after Skathi, every desktop frame
captured with the window's visible edge. A corner dragged 8, 5 px every 16 ms with "Match video aspect ratio" on:
Skathi's aspect hold changed the leading side on 162 of 180 messages; the window swung 35–75 px between a wide and a
tall fit on every step (its edge moving against the pointer 160 times, up to 177 px off it); on screen the frame's
edge stepped back in 81 frames and the picture's in 95, i.e. the picture at two sizes in alternate frames.

**Cause (from source).** gpui_windows `handle_sizing` picks the corner's leading side by comparing the pointer's rect
with the window's current size, which its own previous answer already snapped past the pointer on the other side.
Skathi's; draft `issues\windows-aspect-hold-corner-drag-swings.md`.

**Fix (`a621f2e`).** sys.rs `corner_lead`: with a shape held (the stub passes `window_shape_lock`'s ratio to the
host), the side whose fit reaches the pointer on both axes leads, and the other side of the rect is set to the
current size so Skathi's comparison picks it. `FPUI_RZ_SKATHI_LEAD=1` leaves it to Skathi.

**After.** Lead changes 162 → 0, edge against the pointer 160 → 0, on-screen step-backs 81/95 → 3/3 (the drive's
turnarounds); with ±3 px jitter 153 → 4 and 78/85 → 3/3; fast (18, 11 px every 8 ms) 138 → 0 and 92/78 → 2/2. Edges
and a corner moved along the shape: unchanged.

**Since Skathi 0.9.0: a corner could only grow the window (beta.19–24), and the fix above is gone.** Skathi's own
fix (skathi-gpui `8fa0fe27`, `fit_sizing_rect`) chooses the corner's leading side from the pointer's rect alone:
the width leads when `w >= h * aspect`. `corner_lead` still ran first and replaced the side that did not lead with
the window's *current* size, which the old comparison needed. With the new one that makes every inward step answer
with the current size: at 1280x720 (16:9) a pointer at 1264x711 became 1264x720, `1264 >= 1280` is false, the
height leads, the answer is 1280x720. Outward, 1296x729 became 1296x720, the width leads, 1296x729. Measured with
`FPUI_RZ_DRIVE=edge=all` (every edge and corner in turn, out and back): on all four corners 12 of 12 inward
messages left the size where it was, with a 16:9 and a 2.39:1 clip; single edges and a window with no shape held
were right. `corner_lead`, the host's `setAspectHold` and `FPUI_RZ_SKATHI_LEAD` are removed: `WM_SIZING` reaches
Skathi untouched. After: 0 of 12 on every corner, the window back at its start size, the opposite corner fixed.

**Left.** The content one step short at the growing edge (black, the backstop) in ~90–120 frames a run, and clipped
a step when shrinking fast: Skathi's frame a composition late (20), what argon-chat/skathi-gpui#2 addresses for
growing (merged, and in the pin since Skathi 0.9.0; the re-test on Windows is still to do). Hypotheses not holding: the
video and the page landing on different compositions (every video present composed, never on an overlay plane;
the lag is the whole content's), the 224 fps driver limiter (presents come one per sizing step, 62–125 per second).
A phone film at 240 fps is the remaining check of what the panel shows (`beta10-2026-11-25\FILMING-STEPS.md`).

## 37. Live resize: the picture lags, vibrates and flickers at the far side (Windows)

**Reported (beta.25).** With a video playing: the picture lags the window a little; shrinking by the right side it
seems to shrink and grow by a couple of pixels; dragging the left side, in or out, does the same more strongly and
parts of the picture near its right side flicker.

**Seen (measured).** The stand-in sizing loop (rz.rs `FPUI_RZ_DRIVE`: `WM_SIZING` and `SetWindowPos` on the
window's own thread, no input), 50 steps of 6 px in and 50 out, a window that holds 16:9, 240 Hz. Every desktop
frame was read along one row and one column through the window; the clip is a red ground with a green box from a
quarter to three quarters of each axis, so each frame says, from pixels alone, where the window is and where the
picture is in it.

- **Shrinking, any edge:** the window's new rect is on screen first and the picture keeps the old scale, cut by
  the window, for one to eleven desktop frames (median one) before it takes the new one. 0 of 49 steps came with
  the picture in step; 80 to 98 of about 200 frames per pass had the green box 2 to 4 px from where the window
  says it belongs. Against the window's edge the picture's features move a step out and most of it back: the
  vibration.
- **Shrinking by the left or top edge:** the same frames, with the origin moved: the old, larger picture drawn
  from the new corner. The green box's far edge went 4 to 6 px against its way 38 to 44 times in 50 steps (0 for
  the right edge): the flicker at the right.
- **Growing:** 49 to 50 of 51 to 54 steps in step. Skathi draws the page at the new size before the rect changes
  (its `WM_WINDOWPOSCHANGING`, growing only), and both usually reach one compositor frame; in 1 to 5 steps a pass
  they do not, and with the left edge that is again a jump at the right (1 to 3 per pass).
- **Slowly (1 px every 40 ms):** 44 to 51 of about 270 frames per pass with the picture's right edge a pixel or
  two short of the window, at every second size or so. That is mpv's own rect: a window that holds the shape has
  whole-pixel sides, and where the height was rounded down mpv fits the height and the width comes out a pixel
  short (1268x713: 1267). The black pixel came and went with every step.
- Playing 1080p24, playing 2160p60 and paused: the same counts. Not mpv's frames, not the swap chain (it keeps
  its size through a drag; only the visual's transform changes).

**Cause.** The picture's box was Skathi's placement of `<sk-layer>`, which is committed with the page's frame.
The page's frame of a new size comes after the window's rect when the window shrinks (Skathi presents early only
when no side shrinks: the other way it would uncover part of the old rect). So the lag is the page's, and the
picture inherited it. The one-pixel bar is mpv's layout arithmetic, copied faithfully by `fit`.

**Fix.** In a sizing loop (`WM_ENTERSIZEMOVE` to `WM_EXITSIZEMOVE`) with the video's box the whole client area,
the host owns the box: `WM_WINDOWPOSCHANGED` sets it to the new client area and commits at once (`sized`,
mpv.rs), and Skathi's placements are only remembered until the loop ends. `WM_WINDOWPOSCHANGING` first waits
for the compositor's frame to end, after Skathi has had the message (`size_moving`; the wait 35 uses for the
fullscreen move), so the rect and the box start a frame together. In such a loop `fit` puts a picture that mpv
would end within a pixel and a half of the box on the box itself. Not taken when the box is not the whole client
area or a fullscreen transition owns it. `FPUI_RZ_SYNC=0` is the old behaviour, `1` leaves the wait out,
`FPUI_RZ_FILL=0` keeps mpv's rounding.

**After (measured, the same drives).** Off frames 0 in every pass of every edge (r, l, t, b, tl, tr, bl, br),
playing 24, playing 60 and paused; steps with the picture in step 49 to 50 of 49 to 50; far-edge jumps 0; black
inside the window 0; the same with a fast drive, a 1 px drive and a jittered one. Without the wait
(`FPUI_RZ_SYNC=1`): 6 to 8 of 49 shrinking steps still a frame apart. The wait costs up to a refresh per step:
the stand-in's steps came 21 to 23 ms apart instead of 19 to 21.

**Left.** The page (the bars, when they are up; they step aside during a drag) is still a frame late when the
window shrinks: Skathi's, entry 20. What the system's own loop does under a held button, and a panel at 60 Hz
(a wait of up to 16.7 ms per step), were not driven.

## 38. A double-click near the top edge: the window at the screen's height, then wider than the screen (Windows)

**Reported (beta.26).** "Match aspect ratio" on, a video open. A double-click at the top of the window, meant
for fullscreen, stretched the window to the full height of the screen. The right shape could not be had back by
normal means; after fullscreen and back the picture stood at the screen's height and the window was wider than
the screen, its left side off it.

**Seen (measured; `FPUI_NC_DRIVE`, rz.rs: hit tests and messages from the process to its own window, no input).**
Window 1302x731 (client 1280x720) at 150 %, a 16:9 clip, the shape held.

- `WM_NCHITTEST` across each edge: the first 12 px *inside* the client area at the top answer `HTTOP`, and
  nothing outside it does: the window has no native border at the top (`WM_NCCALCSIZE` takes it), and Skathi's
  hit test stands in for it (`handle_hit_test_msg`, a hidden title bar). Left, right and bottom: the client area
  inside, 11 px of native border outside. The page's own top strip is 7 px and lies inside those 12, so a press
  there is the non-client one; the strip never sees it.
- `WM_NCLBUTTONDBLCLK` on `HTTOP`: the window becomes 1302x2169 at the screen's top (the work area's height;
  `IsWindowArranged` true, not maximized) by one `WM_WINDOWPOSCHANGED`, with no `WM_SIZING`: the system's
  "maximize vertically". The same on `HTBOTTOM`, in the native border under the window. 6 of 6 on the top,
  2 of 2 on the bottom. Without a held shape a second double-click puts the window back (the system's toggle).
- Fullscreen in and out from there (the page's own toggle): the same tall rect comes back, 5 of 5, and the window
  is no longer arranged. From a window of a snap layout's size (the left half of the screen, set with
  `SetWindowPos`) too. The round trip does not widen anything.
- A sizing loop does (the stand-in, `FPUI_RZ_DRIVE`). From the tall window a 6 px drag of the top-left corner was
  answered by Skathi with `-1375,-4,2491,2169`: 3866 px wide, 1375 of them left of the screen. The bottom
  edge: `1189,0,5055,2173`, 1200 px past the right side. Six of the eight edges (top, bottom, the corners) did
  this, 48 of 64 answers; the left and right edges gave the shape back at the window's width (1308x734).

**Cause.** Two things. The system's vertical maximize is a plain `SetWindowPos`: the held shape lives in
`WM_SIZING` (Skathi's `handle_sizing`), which only a sizing loop sends, so it is never asked. And Skathi's fit
(`fit_sizing_rect`) answers a top or bottom edge, and a corner whose rect is taller than the shape, with the width
that goes with the rect's height, grown from the side that is not dragged, and knows no screen: from a window
2158 px tall that is 3836 px of width. A press on the top edge with the pointer moving a pixel is enough to
start that loop, which is likely how it came about after the fullscreen round trip (not seen: the round trip was
driven without a pointer).

**Fix (sys.rs).**
- With a shape held, `WM_NCLBUTTONDBLCLK` on `HTTOP` or `HTBOTTOM` is handed on as `WM_NCLBUTTONDOWN`: a press
  like the first one, the system's behaviour for every other border. With no shape held it is left alone, and
  the system's vertical maximize and its toggle work as on any window. Whether a shape is held is asked of
  Skathi the way the sizing loop asks (`shape_held`: its answer to a taller rect changes the width only then);
  nothing here keeps a copy of that state.
- After Skathi's fit, the rect is kept on the screen (`held_on_screen`): it may reach as far as the work area
  (with the window's invisible border), as far as the pointer's own rect and as far as the window already does;
  past that it is scaled down, shape kept, about the side or corner the fit grows from. For a window in shape
  this changes one thing: an edge dragged until the other axis would leave the screen stops there.
- `FPUI_SHAPE_GUARD=0` is the old behaviour of both.

**After (measured).** A double-click on the top border and one on the bottom: the rect unchanged, 3 of 3 runs
each, fullscreen in and out after them as before. With the shape not held ("match aspect ratio" off): the
system's vertical maximize and its way back, 2 of 2. From the tall window, all eight edges: 0 of 64 answers
past the work area, the shape 1.778 in every one (the top-left corner: `-11,763,2491,2169`, 2502x1406; the
bottom edge: 2662x1496). From the half-screen window: the top and bottom edges and the right corners give the
work area's full size. A window in shape, 16:9 out and back and 2.39:1 in and back, all eight edges: nothing
limited, the sizes of entry 36.

**Left.** The same vertical maximize from the keyboard (Win+Shift+Up) and the snap layouts (a drag to a screen
edge, Win+arrows) reach the window the same way, by `SetWindowPos` with no `WM_SIZING`, and are left as the
system does them: a layout asked for by name, bars beside the picture, as in version 1. They were not driven
(they need the keyboard or a held button). What changed for them is the way out: a drag from such a window now
ends on the screen in the video's shape. The double-click on the top 12 px does nothing now; it does not toggle
fullscreen, which is what the press was meant for.

## 39. The glass bar's first appearance after a start flashes dark (Windows)

**Reported (beta.26).** Apparently only the first time after the player starts: when the glass bar first comes
up it can flash black for a moment.

**Seen (measured).** Every desktop frame of the part of the window the bar is in was read (`barcap`), the bar
raised in process by the page's own activity poke 6 s after the start and again 5 s later, cold starts with
fresh data.
- A clip that is one picture throughout (a red ground): nothing. The bar's cells go from the bare ground to the
  glass over it without a darker frame, at the first show as at the second (4 starts).
- The same clip with 2.5 s of black first: at the first show the bar's cells are *darker* than the bare ground
  for 8 to 47 ms (2 to 10 desktop frames at 240 Hz, the red down by 2 to 18 %), then jump to the glass's
  fade. 16 of 16 starts: 1080p24, 2160p60, a second start on the first one's data, a paused picture (one frame
  there). At the second show: never.
- The host's log of one first show: the page frame that first draws the bar, 5.6 ms after the show begins,
  composites no picture (`picture None`); the next four, over 18 ms, composite picture 4, which is the last
  one handed over while the window was settling at the start, 5 s old; the copy made for the show lands 28 ms
  in, with the bar a tenth there.

**Cause.** Skathi writes a layer's picture into the page only after a backdrop has read it in a drawn frame
(`surface/node.rs`: a picture node is visible while `read`, and `write` returns before making a tile for one
that is not). So the first bar frame has no picture, and the ones after it have the newest frame the host
handed over, until a copy made for the show has gone through its fence and Skathi's own copy. The host handed
frames over while nothing read them only when the layer moved or a paused picture was redrawn (the copies are
what the hidden bar is spared), so before the first show that frame was from the start of the file. Later shows
begin over the picture the last show left, which is seconds old too but rarely black; the first is the one that
is seen. It is not a pipeline compiled late: `effects.prewarm` is on, and the first show's first frame came as
soon as the second show's.

**Fix (backdrop.rs).** While nothing reads the picture, a frame of playback is handed over when the last
hand-over is 250 ms old (`unread_keep`). The next show starts over a picture a quarter of a second old at most.
`FPUI_GLASS_KEEP=<ms>` sets the interval, `0` is the old behaviour.

**After (measured).** The black-opening clip: no frame with the bar darker than the bare ground in 14 of 14
starts (8 cold, 2 on kept data, 2 at 2160p60, 2 paused). With the bar away, 10 s of playback: 4 copies a
second (69 to 71 in 18 s against 4 to 11), GPU 0.71 against 0.65 % at 1080p24 and 3.12 against 3.08 % at
2160p60, GPU memory +10 MB (the ring of two strips stays), no dropped frame, CPU within the run-to-run spread.
From the window's first message to the picture: 2.90 to 2.91 s with, 2.88 to 2.93 s without (the clip's own
2.5 s in it). The bar held shown, 6 s: 144 of 144 (24 fps) and 356 of 357 (60 fps) video frames with the glass in
the same refresh, as before. Shows and hides every 5 s at 2160p60: the same waits and take time-outs as with it
off (18 against 19), no dropped frame.

**Left.** The first page frame of a show still has no picture; it is drawn about 5 ms into the fade, at a
hundredth of the bar's opacity, and was not seen in any capture. A scene that changes within the quarter second
before a show is under the glass for the 20 to 30 ms the fresh copy takes.
## 40. Fullscreen from a small window: the picture at the top of the screen, and the window stretched afterwards (macOS)

Entry 37 on the glass4-mac branch, where it was written; the commit messages and the macOS host's comments that say "KNOWN-ISSUES 37" mean this one. The number was taken here.

**Reported (2.0.0-beta.41, fullscreen without a Space, the F key).** From a window near the top left of the screen,
more often at its smallest size: the picture ends up at the top with the controls, stretched, the rest of the screen
unused; on the way back the window returns to its place and size and then stretches to the screen's width.

**Seen.** The viewer's own `fullscreen.log`: 5 of 7 entries from a 766x320 window ended at `{0, 361}, {1728, 723}`
(the screen's width at the picture's 2.39:1, against the top edge), none of 9 from windows 1537 pt wide and more; where
the window stood made no difference. In process (`FPUI_FS_TEST=frame:…`, the page's own toggle) it did not happen in
64 round trips, and did in 10 of 12 once the page's request was made 20 ms late (`FPUI_GLASS_FS_LATE=20`), which is
what slower page frames do: entry at 1728x724 with the video's view still 1728x1084 (the stretch), exit back at
766x320 and then 1725x723.

**Cause (measured, and Skathi's source).** Three things meet.
1. The page reads the window's outer size (`getBounds`) and `innerWidth` a page frame apart: for 12-32 ms after the
   window has taken the screen, one is 1728x1084 and the other still the window's (`FPUI_GLASS_WINLOG=2`).
2. window-prefs `holdShape` runs 40 ms after the request and takes the difference of the two for the window's frame;
   with a window under about 813x455 the screen then has no room for the shape's smallest size, so the hold is lifted
   (`set_min_size` 480x320, `window_shape_lock` none), and put back on the way out.
3. Skathi fits the window to its limits whenever one changes (`update_constraints`), unless the window is
   fullscreen by its style mask, which fullscreen without a Space never is: the first call met the ratio still
   held and made 1728x1084 into 1728x724; the calls of the way out met a viewport still the screen's and asked
   for 1725x723, which landed after the window was back.

**Fix.** The stub's `whenWindowOwn`: the page's size limits, sizes and positions wait while fullscreen owns the
window's size (`fs_owns_size`: asked for, on its way, or there; either kind), the latest of each limit, applied
afterwards only if it differs from what the window has. Nothing of the page's reaches Skathi's fit in fullscreen.

**Two more, found by the same runs.**
- A picture whose shape changed in fullscreen (the next file) was fitted the moment the way out began, to the area
  of a window still the screen's: 766x320 became 1368x997 80 ms after it was back. `is_fullscreen` answers the state
  the window is heading to (34), so the page's fit does not stand down. A glide asked for while fullscreen owns the
  size is now not carried out; the new shape reaches the window through its hold, at the width it has (766x575), in
  one step. Version 1 keeps the area and glides: not done here.
- A window hanging over the screen's edge came back 150 pt inside it: AppKit fits every window to the screen when
  the menu bar and the Dock are asked back (as in 32's point off). fullscreen.m puts the frame back in the same turn.

**After (in process).** 72 entries of 72 fill the screen (60 of them from the smallest window at the top left, 38
with the late request, playing and paused, 1080p24, 2.39:1 and 2160p60); 66 exits of 66 back at the frame they left,
12 of 12 from a window over the left or the right edge. The earlier fixes: longest step of the way out 12-21 ms
(12 exits), no stretched or squeezed frame and the shadow through the shrink in 6 captured round trips, the title
bar's green button, a Space of its own 3 round trips, the system's options 0 after every run.

**Not checked.** By hand with the F key. Windows (the stub's wait is macOS'; `fsOwnsSize` is not there).

## 41. Resizing the window while a file plays goes in jerks (macOS)

Entry 38 on the glass4-mac branch, where it was written; the commit messages and the macOS host's comments that say "KNOWN-ISSUES 38" mean this one. The number was taken here.

**Reported (2.0.0-beta.41).** With a file playing, a resize by a trackpad pinch or by an edge goes in visible jerks;
paused it is smooth. Known from the pinch's own measurements and left there: 67 window frames a second playing
against 93 paused, and page frames of 45-100 ms.

**Seen (measured, a pinch driven in process: out to 1.4 in 3 s and back in 3 s, `FPUI_PINCH_DRIVE`; 2 runs a cell).**
| | window frames/s | intervals over 25 ms | over 33 ms | property reads waited, ms |
|---|---|---|---|---|
| 1080p24 playing | 65.2, 65.2 | 72, 69 | 56, 58 | 1842, 1907 |
| 1080p24 paused | 90.4, 98.5 | 12, 13 | 3, 3 | 2, 1 |
| 2160p60 playing | 72.4, 71.4 | 53, 59 | 19, 17 | 1227, 1125 |
| 2160p60 paused | 99.2, 92.9 | 14, 13 | 4, 2 | 1, 1 |
The long intervals sit at one frame of the file (95th percentile 41.5-43.6 ms at 24 fps, 31.5-33.0 at 60). One
interval of about 92 ms in every run, playing or paused, is the gesture's turn, where the size does not change.

**Cause (measured, and mpv's source).**
1. The main thread waits, it does not work: sampled in process (`FPUI_MAIN_SAMPLE`), a fifth of its samples are
   in `mpv_get_property` under `mp_dispatch_lock`, the page's JavaScript asking mpv for a property and waiting for
   mpv's core. `FPUI_PROP_LOG=1`: the first read of each batch waits a median 23 ms (up to 35), the rest nothing;
   the batches are the glass bar's re-reads of `osd-dimensions` (every 50 ms through a resize) and the interface's
   one-second sweep of its mirrors. In steady playback no read waits over 8 ms; paused, none over 0.1 ms.
2. The core is not answering because it is itself waiting: sampled, 71 % of the core thread's samples are in
   `mp_property_current_window_scale` -> `vo_control` -> `mp_dispatch_run`, a call into the VO thread, made from
   `mp_client_send_property_changes`. mpv's own `stats.lua` observes `current-window-scale`, and mpv works that
   property out again at every change of the size it draws at (`MP_EVENT_WIN_RESIZE`).
3. The VO thread, with a frame queued, sleeps until the frame's time and serves no call meanwhile: vo.c
   `wait_until` wakes for a call and goes back to sleep unless a live-resize event is queued, which a window
   backend sends and the render API does not. Paused there is no queued frame, so the call returns at once.
Not the cause (one run each, the same gesture, 1080p24 playing; reads waited 1800-2138 ms, 62-69 frames/s in all):
the glass's hold of the video for the page (`FPUI_GLASS_SYNC=0`), the frame source (`FPUI_FRAME_SOURCE=auto`),
the video layer's drawable count (3), the redraw at a new size (`FPUI_RESIZE_REDRAW=0`). mpv does not rebuild a
swapchain here: the drawables are ours, imported per size on the render thread (392-405 sizes a gesture).

**Fix.**
- mpv.rs: `load-stats-overlay=no` unless the options name it (a viewer's mpv.conf comes with them). The overlay
  cannot be reached in this player: mpv takes no keys and the interface has no binding for it.
- glass-content.ts: on macOS `osd-dimensions` is not re-read after the start; its events follow every size mpv
  draws at (measured, and the bar's rule is written with the same values at the same moments either way, through
  fullscreen in and out, two window sizes and a pinch).

**After (the same runs).**
| | window frames/s | intervals over 25 ms | over 33 ms | property reads waited, ms |
|---|---|---|---|---|
| 1080p24 playing | 87.7, 89.7 | 11, 16 | 4, 3 | 0, 0 |
| 2160p60 playing | 85.5, 85.5 | 9, 18 | 4, 3 | 16, 39 |
The stats script alone (the re-reads kept): 1080p24 84.7, 86.4 frames/s, 5 and 3 over 33 ms, reads 9 and 22 ms;
2160p60 75.7, 82.5, 4 and 3, reads 247 and 236 ms; paused unchanged (88.9-93.7). The re-reads alone gone, the script
kept (one run, 1080p24): 82.5 frames/s, 7 over 33 ms, the sweep's reads still waiting up to 38 ms.
Steady playback, 9 s, 2 runs a cell, before and after: 2160p60 59.9-60.1 frames/s handed over both, longest interval
29.5-33.4 against 25.8-32.6 ms; 1080p24 24.0 both, 46.5-46.8 ms both; mpv's drop, delayed and mistimed counters +0
in all eight.

**Left.** A window frame still takes a page frame, and playing stays a little under paused at 2160p60. Later, 46 steps a second playing on Skathi `fcc2a198`: entry 75. An edge
dragged by the pointer was not driven (it needs the pointer); the cause does not depend on who sets the frame (from
source). Windows draws through the same VO and loads the same script: not measured there, and not changed.
mpv itself could answer `VOCTRL_GET_UNFS_WINDOW_SIZE` for the libmpv VO without the VO thread: not done.

## 42. The glass bar: pink subtitles with dark spots, their imprint along the edge, specks on red

Entry 39 on the glass4-mac branch, where it was written; the commit messages and the macOS host's comments that say "KNOWN-ISSUES 39" mean this one. The number was taken here.

**Reported (2026-11-28, macOS).** White burned-in subtitles under the control bar turn pink; dark spots stand inside the
letters; a line crossing the bar's edge leaves a dark or light copy of itself just under the edge. Earlier: "white
specks" on saturated red.

**Causes (from source, `app/shaders/liquid-plus.slang`; each reproduced on screen before the change).**
- Pink: the dispersion step replaced red and blue with single unblurred taps while green kept the glass's 2 px blur,
  over the whole bar and not only in its rim. Every fine bright detail came out magenta with a green halo.
- Spots: a bright pixel with nothing as bright 48 and 96 device px away counted as an isolated feature and took a
  darkening of its own, down to half its lightness. "Nothing as bright" was 16 single taps, which hit or miss the
  other strokes of a line by chance, so the answer flipped between neighbouring pixels of one glyph.
- Imprint: the brightness that drives the darkening was read under the pixel, the colour where the glass refracts
  to, up to 80 device px away in the rim, so the glyphs under the rim were stencilled onto the refracted picture.
- Off-whites and greens (found with the above): lightness was cut while chroma was kept and boosted, so a warm white
  came out 2.4 times as saturated as it went in; the "gold" turn for yellows reached yellow-greens.

**Fixed.** Red and blue keep the blur and move by a limited split; the brightness is read around the refracted
sample; near-neutral colours keep their saturation; the gold window is half as wide on its green side; the
isolated-feature darkening is decided by the blurred picture (below; the table's "after" column was measured with
it off, and with it on lines of text have no holes either). Measured on macOS (window captures of the bar over test clips, sRGB codes):

| | before | after |
|---|---|---|
| glyph pixels with a hole, white text on dark, mid, red, blue | 8.3-10.3 % | 0.0-0.1 % |
| one 28 px line alone on a dark picture | 64 % of its pixels dimmed, median luma 70 | none, 171 |
| R-G on glyph pixels (neutral is 0) | +11.7..+19.1 | -0.7..+1.8 on neutral backgrounds |
| rows under the top edge over a line crossing it, darkest against the same rows beside it (mid picture) | -64 | -26 with an outline (the outline itself, refracted), -2 without |
| white, greys, black under the bar: OKLab chroma | 0.000 | 0.000, the same codes |
| warm white 255/244/229 | 108/97/81 | 102/98/92 |
| a 2 / 4 / 8 px white dot on red | 238/21/98, 241/81/219, 112/65/121 | 251/35/37, 242/86/88, 231/178/178 |
| seven film frames, the bar's interior: OKLab distance x100 from before, mean / 99th percentile | | 0.52-1.58 / 1.5-10.8 |

The 24 flat backdrops and ten greens, off-whites and skin tones land within 2.7 codes of the offline model's
prediction. Red and blue under the bar are now as soft as green already was (their mean gradient in the interior is
0.33-0.62 and 0.28-0.86 of what it was on the film frames; green 0.68-1.04). CPU, power, the system's GPU load, mpv's
drops and the page's frame pacing at 1080p24 and 2160p60 with the bar shown did not move (two runs each); the
effect's own GPU time has no counter in this build (**not checked**).

**The lone blob, and the switch.** The isolated-feature darkening exists for one case: a lone bright blob behind a
control on a dark picture. Without it a white control over a white disc of 10-40 device px measures 1.1:1 on a dark
picture and 1.7-2.0:1 on a mid one, where it was 4.7-6.0:1 (a disc of 60 px was not dimmed before either: 1.0-2.6:1). `FPUI_GLASS_ISOLATE` (the effect's last argument, `isolate`):

| | lone disc 10-40 px, dark | lines of text | a lone short word |
|---|---|---|---|
| `0`, none | 1.1:1 | clean | clean |
| `1`, as before | 4.7-6.0:1 | holes in 8-18 % of glyph pixels; one 28 px line alone dimmed in 46-64 % | holes in 36-38 % |
| unset, `2` (default), decided by the blurred picture | 4.7-6.0:1 (also a 60 px disc) | clean (0.0 %) | dimmed as a blob: evenly at 28-52 px, in soft patches at 96 px |

`2` asks the same question of the blurred picture, which changes slowly, so neighbouring pixels agree. It was
measured on test clips and seven film frames only (on those it stays within 0.02 of `0`'s mean distance from
before). It is the default since 2026-11-28, the user's call; `0` and `1` stay as switches.

**Left.** Windows: the generated HLSL was not compiled or run. HDR: one before/after pair on an HDR10 file looked and
measured as SDR does (the shader sees the strip already mapped to SDR); nothing more. A real pointer was not used.

## 43. The onboarding backdrop on Windows: a black window, then a red disc

Found on 2026-11-29 when glass4-mac's onboarding (its commits 3f77212 to 22d6f5b) first ran on Windows; nothing
of it had shipped there.

**Seen (measured; an HDR display at 240 Hz, 150 %).** Onboarding opened, its panel, bar and demo values all
there, over a black window: no sun. With `FPUI_ONBOARDING_SUN=source` (the one-pass shader) the sun was there.

**Cause 1: the second pass was skipped.** The default level draws the sun in two passes
(`onboarding-sun-detail.glsl`): a hook on MAIN saves the slow structure as `SUNBASE` and leaves the frame
alone, a hook on OUTPUT reads it and draws the picture. Both compile (shaderc, then HLSL, no error). The
renderer's trace: the first frame runs both; from the second on, "Skipping hook due to no texture named
'SUNBASE'", 95 of 96 frames, the MAIN pass having saved it a line earlier in the same frame. With
`video-sync=display-resample`, which this host starts mpv with, a frame is rendered once into libplacebo's frame
cache and the output is a second pass over the cached frame ("frame mixing (1 frame)"); a saved texture lives in
the pass that made it. With `video-sync=audio`, as on macOS, a frame and its output are one pass: 156 of 156
frames ran the second pass after the property was changed in a running demo.

**Cause 2: the second pass on an HDR target.** With the pass running the disc was a flat saturated red with
white and yellow patches. The pass "writes the picture in the output's own colour space" (its header: a
standard-range target was what it was tried on). Here the output is the HDR10 chain's: PQ in BT.2020. sRGB
values land in it as they are.

**Fix (windows/app.rs).**
- `fs_laid_out`, the page's word that the demo is up (`window_picture_laid_out`; on macOS it chooses the frame a
  fullscreen transition holds): the demo runs with `video-sync=audio` and a film gets `display-resample` back.
- `glass_env("FPUI_ONBOARDING_SUN")`, when nobody set it: `source` unless the layer's target is known to be the
  8-bit one. The page asks when it starts, before the display is known, so in practice the answer is `source`.

**After (measured).** The sun fills the window at 1650x1050 and at 3840x2160 (both levels). A film opened after
onboarding: `video-sync` display-resample, no shader, no shader options, `keepaspect` yes, one track, no audio
filter. Cost of the backdrop, HDR, 30 frames a second: one pass 2.9 % of the GPU in the window and 3.7 % in
fullscreen; two passes 3.0 % and 4.4 % (and +128 MB of GPU memory in fullscreen); a paused film 0 %.

**A second pass that does not compile** (a deliberate syntax error in a copy of the file): mpv logs shaderc's
error, the first pass still leaves the frame alone, and the window is black behind a working panel. Nothing falls
back to the one-pass level: the page cannot tell. The same holds for a shader file that cannot be opened.

**Left.**
- The two-pass level on a standard-range Windows display: not checked (the display's mode was not touched). From
  the source it should match macOS once the pass runs.
- The two-pass level on an HDR display needs the pass to encode for the target (PQ, BT.2020, the SDR white the
  host already knows); until then fullscreen on a large HDR screen shows the one-pass level's 1280x720 structure
  scaled up, which is what the two passes were written to avoid.
- Through a fullscreen change the demo's frame is stretched to the moving box for the 220 ms of the animation
  (`keepaspect=no`: the host's `fit`), where the macOS host holds a frame of the wider shape and fills. Not
  measured frame by frame here.
- `FPUI_PTR_TEST=1` on Windows (rz.rs `test_pointer`): over an empty stretch of the demo's bar the window kept the
  pointing hand it had over the seekbar, where the page's own style says the arrow; every control, the picture,
  the seekbar, the volume and fullscreen took the cursor the page asks for (15 targets).

**The second pass as a hook on the source (2026-11-29, after beta.27).** beta.27 showed the one-pass level on
Windows, and in a 3840x2160 window that is a 1280x720 picture enlarged three times: reported as poor.

Why the two-pass level was red, exactly: its second pass hooked `OUTPUT`. mpv runs a hook there after colour
management, on the image as the target takes it, and expects what the hook returns to be in that encoding. The
pass computes the same display-referred sRGB values the one-pass file does, which that file returns at `MAIN`,
in the source's colour space, for mpv to convert. On the 8-bit target the two encodings are one and the passes
agree. On the HDR10 chain the target is PQ in BT.2020: the surface's (0.91, 0.34, 0.165) read as PQ is about 4500
nits of red and 12 of green.

The pass now hooks `MAIN` as the first does, with `WIDTH OUTPUT.w` and `HEIGHT OUTPUT.h`: it replaces the
source's frame by one of the window's size, in the source's colour space, before colour management. Nothing of
its arithmetic changed. Both passes are then in the pass that renders the frame, so the saved texture is there
whatever the sync.

Measured, the same frozen frame (`sun_freeze=20`), the disc's part of a 1650x1050 window, mean colour of the
capture (8-bit, 255 = 240 nits):

| target | one pass | two passes, hook on OUTPUT | two passes, hook on MAIN |
|---|---|---|---|
| HDR10 chain (the display's own) | 179, 59, 20 | 225, 3, 1 | 179, 59, 20 |
| 8-bit sRGB chain (`FPUI_LAYER_SDR=1`, the display still in HDR) | 183, 69, 31 | 183, 69, 31 | 183, 69, 31 |

Pixel by pixel the new pass is 3.8, 2.5, 1.4 levels from the one-pass picture on average (it is sharper), where
the old one was 46, 57, 20. A display in SDR mode was not tried (its mode was not touched); the 8-bit chain is
the path such a display takes. macOS has the same file: on a standard-range target the hook's place does not
change the picture (the 8-bit row), and an HDR target there would have shown the same red. Not run on a Mac.

Levels compared (HDR, 240 Hz, 150 %; `FPUI_ONBOARDING_SUN`), each in the window onboarding opens (1650x1050 px)
and in fullscreen (3840x2160). "Fine": the mean difference, in 8-bit luma levels over a 600x450 patch of the
surface, between the capture and itself reduced three times and enlarged again, i.e. what it holds that a
1280x720 source cannot. "Limb": the steepest luma step between neighbouring pixels across the disc's left edge.
"Render": the sum of the medians of libplacebo's own per-shader timers for one frame. GPU: the process's 3D
engine share over 8 s. All at 30 frames a second with no delayed frame.

| level | fullscreen: fine | limb | render | GPU | GPU memory | window: fine (k = 1.29) | limb | render | GPU |
|---|---|---|---|---|---|---|---|---|---|
| one pass, 1280x720 (beta.27) | 1.62 | 18.7 | 0.16 ms | 4.5 % | 419 MB | 1.79 | 41.0 | 0.17 ms | 3.1 % |
| one pass, 1920x1080 | 2.39 | 28.3 | 0.33 ms | 4.4 % | 467 MB | 1.63 | 32.3 | 0.35 ms | 3.7 % |
| one pass, 2560x1440 | 2.62 | 35.0 | 0.52 ms | 5.4 % | 520 MB | 1.50 | 33.3 | 0.55 ms | 4.4 % |
| one pass, 3840x2160 | 2.77 | 40.3 | 1.20 ms | 4.9 % | 729 MB | 1.47 | 36.0 | 1.18 ms | 4.9 % |
| two passes (`detail`) | 2.76 | 40.7 | 0.41 ms | 4.7 % | 454 MB | 2.42 | 56.3 | 0.19 ms | 3.2 % |

The two-pass level is the 3840x2160 source's picture in fullscreen for a third of its render time and 275 MB
less, and the sharpest in the window, where a larger one-pass source is reduced to fit and comes out softer
than the 1280x720 one. It follows the output by itself: the second pass's size is the output's every frame, so
a change of the window's size reloads nothing (through two fullscreen round trips, every desktop frame of a
patch inside the disc: 4 frames with a trace of black with two passes, 3 with one, the transition's own). A
larger source would have to be a new `loadfile`. The disc is in the same place at every level (its left limb at
x = 654 of 3840 with two passes and with the 2560 and 3840 sources, where the geometry puts it; 210 of 1650 in
the window at every level). From mpv's start to the first frame with the sun: 2.7 to 2.8 s at every level on an
empty shader cache, 1.1 to 1.2 s of it the shaders' translation.

So Windows asks for no level of its own any more: the page's default, `detail`, is what runs. The demo keeps
`video-sync=audio`, now for what it measures: with `display-resample` mpv counted 6 and 14 delayed frames in
19 s (none on the audio clock) and the frame cache cost 128 MB more of GPU memory in fullscreen.

**The demo's cursor one event behind.** `FPUI_PTR_TEST` had shown the pointing hand over an empty stretch of
the demo's bar after the seekbar. It is not that stretch: after one pointer event off the seekbar the hand stayed
over the picture too, for as long as the pointer rested (400 ms read), and a second event at the same place
gave the arrow. Where no control is under the pointer the cursor is the shield's, which follows a class the
shield sets from the pointer's last event; the engine chooses the cursor for an event from the boxes as painted
before it and does not look again when they change. Onboarding.svelte now asks the host, two frames after the
shield's state changes, to tell the window the pointer's place once more (`window_pointer_refresh`; sys.rs
`pointer_refresh` posts the pointer's own position as a mouse move, only while the pointer is over the window).
After: the arrow 40 ms after the one event, on the picture and on the bar's empty part; all 15 targets of the
sweep take the cursor the page asks for. A real pointer sends many events and would have shown this only when
exactly one of them landed past the seekbar; that was not observed, only the fed event's.

## 44. Onboarding's sun out of shape while the window changes size (Windows)

**Reported (beta.27).** In onboarding, on the way into fullscreen the sun widens and on the way out it narrows,
and the proportions come right only at the end, as a jump. While an edge of the window is dragged the sun can be
out of proportion until the drag ends.

**Seen (measured).** Every desktop frame was read along a comb of screen rows over our own flat backdrop
(`disccap`): the box of the picture on screen, and the chords of the disc, fitted with an ellipse
(`disc.mjs`). For a box W x H the shader draws a circle of radius 0.42 min(H, 0.75 W). The sun frozen and
without its halo, so the limb is the only edge; at rest the fit reads a/b 0.999 and the scale 1.000.

| | frames | out of round by over 1 % | worst a/b | wrong scale by over 1 % | worst |
|---|---|---|---|---|---|
| fullscreen in, out, in, out; two passes | 1200 | 254 | 1.131 | 248 | 1.063 |
| the same, one pass | 1164 | 267 | 1.131 | 261 | 1.063 |
| right edge out 480 px and back; two passes | 785 | 435 | 1.290 | 410 | 1.134 |
| the same, one pass | 786 | 426 | 1.291 | 405 | 1.133 |
| bottom edge out and back | 804 | 423 | 0.766 | 411 | 0.920 |
| bottom edge in 160 px and back | 761 | 229 | 1.179 | 198 | 1.083 |
| left edge, top edge | 813, 831 | 476, 535 | 1.290, 1.159 | 447, 426 | 1.134, 0.924 |

On the way into fullscreen a/b rises with the box from 1.000 to 1.131 (3840/2160 over 1650/1050) and stays
there until the chain of the new size is in, 120 ms after the animation; on the way out the fullscreen frame is
squeezed into the window (0.883) for as long.

**Cause.** The shader takes its geometry from the size mpv renders at, in every frame; a frame rendered for the
box is always right. But this host does not render for the box while the box changes: a fullscreen change
animates the visual and resizes the swap chain once at the end, and in a sizing loop the chain is resized once
the size has settled (37, 27). In between the chain is fitted to the box. For a film that fit keeps the picture's
shape; for a picture mpv stretches over any box (`keepaspect=no`, the demo) it was a stretch of the whole chain.

**Fix (mpv.rs).** The page already says when the demo is up (`window_picture_laid_out`, the unit of its layout).
While it is:
- the chain is shown at one scale, the ratio of min(H, 0.75 W) of the box to that of the chain, middle on middle
  (`laid_fit`). The sun's place is counted from the window's middle in that same measure, so this is the
  picture a chain of the box's size draws, enlarged or reduced: round, at the box's scale, where it belongs;
- the chain is made wider than the box, so that what the scaled chain leaves of the box is never uncovered:
  the screen's shape at the box's height (1868x1050 for the 1650x1050 window, which grown to 3840x2160 is
  covered to the pixel), and a quarter wider than the box in a sizing loop; a chain that a drag has outrun is
  replaced at once instead of after the settle (`laid_chain`, `laid_covers`). At rest the box is a window on
  the chain's middle at scale 1: the pixels a chain of the box's size holds (measured against the build
  before: the picture 0.8 levels apart on average, the glass bar 0.25, the sun's grain);
- the glass bar's picture is that window's bottom strip, not the chain's (backdrop.rs).
A film is not laid out and takes none of these paths.

**After (measured, the same runs).** Out of round by over 1 %: 0 frames; wrong scale by over 1 %: 0; in two
fullscreen round trips (1214 and 1193 frames, two passes and one), and in drags of the right, left, top and
bottom edges and the bottom-right corner outwards and of the bottom edge inwards (757 to 841 frames each). The
worst a/b in any frame 0.998, the worst scale 0.997, the centre within 1.3 px of its place (18.5 px in single
frames of the top edge's drag, the window's origin a step ahead of the picture). A capture half-way through a
slowed way in: the picture covers its box. Between renders a frame is the last one scaled, so it is as sharp as
its chain: soft by the ratio until the chain of the new size arrives 120 ms after the size stops changing.

**Films (measured again).** Live resize, 1080p24 playing and paused, right, left and top-left: 0 frames with the
picture off, 49 to 50 of 50 steps in step, no reversal, the steps 25 to 28 ms apart with this build and with the
one before on the same day. Ten fullscreen toggles: no displaced frame, the window back at 1189,700,3131,1791
each time. The pinned bar's glass in the same refresh as the picture: 142 of 143 frames (24 fps), 357 of 357 (60).

**Left.** A box narrower than 4:3 has its measure in its width and no one chain covers it at every size: it gets
a chain of its own size and black at the top and bottom while it grows, until the settle (not driven). A drag
wider than the chain's margin shows black at the sides for the frames the new chain takes (the 480 px drag made
one, 2348 px wide; no such frame was caught). The system's own sizing loop under a held button was not driven:
the stand-in loop is the one of entries 36 and 37.
## 45. Onboarding: the sun at another scale than its window while an edge is dragged (macOS)

Entry 40 on the glass4-mac branch, where it was written; its commit message and the macOS host's comments that say "KNOWN-ISSUES 40" mean this one. On Windows the same report had another cause: 44.

**Reported** as the sun losing its proportions while a window edge is dragged, right again only when the resize
ends. **Measured** (a resize driven in process, `FPUI_FS_TEST=sweep:`, plain and inside AppKit's live resize; a
capture of the display at up to 120 Hz, this app's windows only; an ellipse fitted to the sun in every frame): the
sun was round, before and after, in both levels: out of round by 0.2 % at most in most runs, and the frames
that read more (up to 6 %, in four runs) are frames whose saved pictures have the pointer on the sun's edge and a
round sun (so taken for the fit's error; inferred). What was wrong is its scale:
with the picture laid out in the window, 38 to 54 of about 600 frames of a resize showed the sun 1 to 2.5 % larger
than the window on screen called for (up to 7.9 % with the steps back to back), and it came back to its size when
the resize ended.

**Cause** (measured): a placement of another size sets the layer's frame in the main thread's transaction, and
the window's new size reaches the screen 50 to 100 ms after that (the page is painted at the new size first). The
render thread draws the new size in 1 to 5 ms and presented it at once. So for most of every step the screen had
the old window with the next size's picture in it, scaled by the layer's gravity (`resizeAspectFill` while the
demo is up): the sun for a narrower window, enlarged to fill the wider one. The shader was never the stale part:
it reads `target_size`, which mpv's render API takes from the framebuffer of each call.

**Fix** (`src/macos/backdrop.m` `fp_resize_begin`, `child.rs` `sized_with_frame`), the demo's picture only: the
first drawable of a new size goes with the layer's frame. The placement waits up to 12 ms for it and presents it
in its own transaction (`presentsWithTransaction`); one that comes later, and a second one within a turn of the
run loop, is presented in a transaction of its own once the turn's has been committed; a drawable of a size the
layer has left is not shown. The layer's pool is three while the demo is up (a drawable in a transaction is in
flight until the window server shows it; with two the render thread waited for it). After: 0 to 3 frames of about
520 over 1 %, none over 2 % (one step a turn of the run loop); 10 of 469 with the steps back to back (52 of 673
before). A film is presented as it was: `sized_with_frame` is false for it.

**What remains**: the placement can wait 12 ms for nothing (17 to 27 of about 80 placements in the driven runs),
which is 12 ms of the main thread in a step that takes 35. A drag by hand was not measured (no input is
synthesised here). A film has the same order of events with the gravity `resize`, which stretches where this one
enlarged: not measured, not changed (38 is its resize).
`FPUI_RESIZE_SYNC=0` is the behaviour before.

## 46. Onboarding: black above and below the picture while a side is dragged in (Windows)

**Seen.** In onboarding, the window's width reduced quickly by a side or a corner: black strips at the top and
bottom of the window for as long as the drag went on, gone a moment after it stopped. Not with a film, and not
on macOS.

**Cause (measured, from source).** Item 44 shows the demo's chain at one scale, the ratio of the layout's measure
`min(h, 0.75 w)` for the box and for the chain, and makes the chain wider than the box so that the scaled chain
covers it. That holds while the measure is the height. Once the box is narrower than 4:3 the measure is its
width: a chain measured by its height is then shown smaller than 1 and is too short for the box. Every desktop
frame of drags of the right and left sides and of two corners inwards, 30 to 240 px a step, the window 1654x1052
to 814x1052 (3840x2160 at 240 Hz, HDR10 chain; the sky made non-black by a test copy of the shader so that black
is the box uncovered): 52-326 of 700-830 frames with strips, each up to 221 px high (the height the arithmetic
gives for that chain and width), stretches of 90-900 ms; the same with the one-pass shader (`source`). The disc
itself stayed round and at scale throughout. A film (1080p24 playing and paused, the window holding the video's
shape and not, the same drags): no frame with black beyond the film's own bars.

**Fix (measured).** mpv.rs `laid_scale`, `laid_chain`, `target_visual`:

1. the scale a laid-out chain is shown at is never less than what covers the box. Where that is more than the
   scale of the two measures, the picture is a little too large for those frames instead of black at the sides;
2. no one chain serves both kinds of box (measured by its height it is too short for a narrow one, by its width
   too narrow for a wide one), so the chain is remade at once, not after the settle time, when the box crosses
   4:3 in a sizing loop, and a narrow box's chain in a sizing loop is a quarter taller than the box, as a wide
   one's is a quarter wider, so that the next steps inwards are covered at the right scale.

The same drags after: 0 frames with strips in all twelve runs. Frames off the measures' scale by more than 1 %:
4-16 of 540-670, two to four desktop frames (8-17 ms) at each remake, the disc larger by the last step's share:
up to 3.4 % at 60 px a step (8 % with the one-pass shader), 10 % at 120, 19 % at 240 px a step (9600 px a
second). Unchanged, measured again:
fullscreen in and out twice (0 frames out of round or off scale, two-pass and `source`), each side and a corner
dragged outwards and the bottom inwards (0 of 787-821), a film's live resize (0 frames off, 49-50 of 50 steps
with the picture right), its fullscreen loop, the glass in the refresh of its video frame (144 of 144 at 24 fps,
357 of 357 at 60).

**Not covered.** A narrow box changed outside a sizing loop (fullscreen from a window narrower than 4:3): the
chain is the box's and is not remade until the change settles, so the picture is covered but larger than the
scale calls for through the animation, by up to the screen's shape over 4:3 at its end (from source, not
measured).

## 47. The top edge did not resize the window (Windows)

**Seen.** The window could not be resized by its top side, in onboarding, on the start screen or with a film:
the sizing cursor showed and a drag did nothing.

**Measured (in process, no system input).** `FPUI_NC_DRIVE`'s `grid` asks the window procedure what a pointer
gets at 204 points along the edges and at the corners: the answer to `WM_NCHITTEST`, the cursor, and what a
press starts (the press posted as the system posts it, the system's `WM_SYSCOMMAND` noted and stopped). 1280x720
at 150 %, the same in the three states:

- top, the client area's first 12 px: `HTTOP`, the vertical sizing cursor, and a press started **two** things:
  the system's sizing loop on the top edge, and the page's own request. The top border is inside the client area
  (the window has none of its own there), over the page, and Skathi gives a non-client press to the page first:
  the page's resize strip (the first 5 CSS px) asked for a sizing loop, the title strip under it for a move, and
  neither handler stops the press, so the system's loop began as well;
- left, right, bottom: outside the client area the system's loop alone; in the page's strips (5 CSS px inside)
  the page's request alone; nothing else.

`press` then lets a press run (the thread's own key state says the button is down, the press, three moves and
the release are posted). Left border, left strip, bottom: the loop enters at the press and is left at the
release. Top, 3 px in: the loop enters, the page's request arrives inside it, the capture is lost and the loop
is left, all within the press; no second loop enters. That is the dead edge: Skathi serves the page's request
by releasing the capture, which ends the system's loop, and asking for its own, which the system does not start
inside the first.

**Fix (measured).** sys.rs `border_press`: a press on the top border (`HTTOP`, `HTTOPLEFT`, `HTTOPRIGHT`)
goes to the system alone; the page does not see it. And the band's ends are corners: 10 CSS px from either side
answer `HTTOPLEFT` and `HTTOPRIGHT`, as the page's own corner strips are (the engine gave the corner only in
the border outside the client area). After, in the three states: the whole 12 px band starts the system's top
loop alone, the corners their own, and a press let run holds its loop until the release at 0, 3, 9 and 11 px,
at both corners, and with the video's shape held. Under the band the title strip still starts a move (13 px).
The other edges are as they were. Entry 38's checks again: with a shape held a double-click on the top or
bottom border leaves the rect alone (3 of 3); without one it is the system's vertical maximize and its toggle.
`FPUI_TOP_PRESS=0` is the behaviour before.

**Not measured.** A real pointer and button (none is synthesised here): the system's loop follows the real
cursor, so a posted drag does not move the edge and the resize itself was not seen.

## 48. Onboarding's start: the music before the window, and the page arriving in pieces (Windows)

**Seen.** The music starts, then the window appears and blinks several times, and only then the sun and the
rest.

**Measured.** Every desktop frame from the process's launch (`tools/startcap`, a grid of 96x54 points over our
own flat backdrop), with the host's and the page's trace on one clock (`FPUI_GLASS_START_LOG=1`) and mpv's log;
3840x2160 at 240 Hz, the glass look, ms from the launch:

| start | window on screen | what follows |
|---|---|---|
| onboarding, cold / warm | 2107 / 2219 | the audio output playing since 587 / 590; the title strip in at +120, out at +190, in again with the picture; the panel at +230; the sun's light from 3232 / 3223 |
| a film, cold / warm | 613 / 657 | black, the first frame of the film at 860 / 841 |
| the start screen, cold / warm | 766 / 675 | nothing: one step |

Where the time goes in onboarding: mpv has the demo playing at 590 ms (its audio with it; the null output here,
and the real one opens at the same call). The page's first frame comes at 1990-2110 ms, cold or warm, against
520-650 for the other starts: the first draw of the glass bar builds the glass's pipeline, 1.4 s of the
interface's thread (with the matte or the minimal look the first frame is at 550 ms). Only then is there a
layer for mpv to draw into; the sun is dark for its first 0.6 s and kindles over the next second, which is its
own opening and the same on macOS.

**Fix (measured).**

1. The sound waits for the picture (demo.svelte.ts, tauri-stub.ts `window_picture_gate` /
   `window_picture_shown`, mpv.rs `picture_presents`): the demo's gain starts at 0 and comes in over 0.6 s
   once the host has presented the demo's first frame and the start's cover has gone. After: the first step of
   the fade 40-60 ms after the page is uncovered (2528-3049 ms), full 0.6 s later; before that mpv's audio is
   silent. A host without the count (macOS) answers no and the sound starts with the source, as it did.
2. The start's cover (tauri-stub.ts): for a start that will open onboarding, a black box over the page from
   before its first frame until the page has its onboarding and the picture has been presented (two presents
   after mpv's playback-restart, two frames more), or 1.5 s after the first frame. The window comes up black,
   which is the demo's own sky, and the panel and the bars arrive in one step; the sun then kindles. The glass
   bar is kept out of sight under the box and a 4 px element with its effect is drawn in its place, so the
   pipeline is still built before the window shows. After: the title strip and the panel each change once
   (three times and once before), the window at 2056-2210 ms, the page uncovered at 2470-3013.
3. A film and the start screen have no cover and no extra element: window at 634-679 and 585-622 ms, the film's
   first frame at 839-933 (841-860 before; one run each).

`FPUI_GLASS_START_COVER=0` is the start without the cover.

**Not fixed.** A window resized by the page outside a sizing loop shows nothing at all for one desktop frame
(the desktop through the whole window, 4 ms at 240 Hz): onboarding growing its window in five steps (0-4 such
frames a start), a film's window taking the video's shape (3-5). Before and after alike. Waiting for the
compositor's frame before the size is applied and painting at once after it did not change the count (tried,
not kept). The 1.4 s of the glass's first draw is spent as before, ahead of the window.

## 49. Black squares in onboarding's sun for a moment (seen on macOS; not reproduced on Windows)

**Seen (macOS).** Rarely, somewhere in the right-hand part, black squares for a moment, then the picture is
whole again.

**From source (both shader files).** Nothing in either pass divides by, takes the root or the power of, or
normalizes a value that an ordinary frame can make zero or negative: the roots are of `max(1 - r*r, 0)` or sit
under `r < 1`, the one `pow` has a base in 0..1, `atan` is only asked in the ring outside 0.98 of the radius,
the noise is polynomial, the clock is a frame count that stays exact for 77 hours at 60 a second. Two things
are outside that: every length is divided by `sun_r * min(h, 0.75 w)` of `target_size`, so a frame drawn with
a target of no size is not a number everywhere (the whole picture, not squares); and the limb's `smoothstep`
has its edges the other way round, which GLSL leaves undefined and every implementation met so far computes as
written. What is square by construction: pass 1 is 1280x720 and pass 2 reads it interpolated, so a bad texel of
pass 1 (one that is not a number comes out black through the final `max`) is a block of two source pixels, 3-6
window pixels across; and a tile-based GPU's uncovered or unresolved tiles.

**Hunted (Windows, measured).** `tools/holecap`: every desktop frame, every second row of the window, for
black with the lit disc within 40 px on both sides. The two-pass shader: its clock stepped through 6 hours and
through 300 hours of values (600 and 450 values), at 1650x1050, 900x1200, 2700x1000 and 1280x720; and running
through three fullscreen round trips and three corner drags: 0 frames with a hole of 16 220. The one-pass
shader, 5640 frames: single pixels (1-2, once 7 in a row) at fixed places, its darkest filament dots, no block.

**For a macOS session.** The right-hand part of the disc is where onboarding's panel lies over it, and the
panel's glass draws from a copy of the picture, not from the shader: a frame of the copy that is missing or
half made would be black blocks exactly there, with the shader's own picture whole beside it (look at whether
the squares stay inside the panel's box, and capture the layer and the glass separately). Otherwise: frames
around a resize or a fullscreen change, where pass 2's size (`OUTPUT.w`) and the target's may differ for a
frame and a tile-based renderer leaves the uncovered tiles; and the frames after the demo's source restarts.

## 50. Onboarding: fullscreen from a narrow window showed a corner of a huge sun (Windows)

**Seen.** With the window narrow, going to fullscreen made the sun very large and mostly off the screen; only
a small part of it was visible.

**Measured (before).** Every desktop frame, the disc's fitted ellipse against the picture's box
(`scripts/fsn.ps1`; 3840x2160 at 240 Hz, standard range that day; the window sized in process, in by the F
key's handler and by the bar's button, out twice):

- from 480x900 and from 1000x900 CSS px (both narrower than 4:3): after the way in no disc could be fitted in
  any frame, and it stayed so in fullscreen (139 of 139 frames at rest, 2 s). A capture shows the screen black
  with an arc of the sun at its right edge. It did not come back by itself; leaving fullscreen brought the
  right picture back in the window, after 54-55 frames off through the way out (the fit up to 2.17 times the
  scale at 480, 1.20 at 1000);
- from the default window (wider than 4:3): 0 frames off, in and out.

**Cause (from source, and the host's own lines).** Two things together.

1. Entry 46 has a laid-out chain that no longer covers its box remade at once, not after the settle time. The
   narrow window's chain does not cover the screen, so the screen's chain was made in the middle of the way in.
   The animation's transform is made for the chain the change began with (the narrow one, to be shown at 5.3
   times its size to cover the screen), the new chain was put under that transform, and nothing places the
   picture again when the change is over: the screen's own chain at 5.3 times its size, for as long as the
   window stayed fullscreen.
2. Under that, the case entry 46 left open: no chain drawn the ordinary way serves a narrow box and a wide one,
   so even held to its end the narrow chain was a third too large on the screen until the settle.

**Fix (measured).**

- The at-once remake does not run through a fullscreen change (`fs_moving_picture`).
- A change between a box narrower than 4:3 and one wider gets a chain of its own before it starts (mpv.rs
  `Span`): as wide and as tall, in the layout's measure, as either box asks. The shader draws every length as
  its radius or its centre's offset in that measure, so the same picture is drawn into a chain of any shape by
  giving it `sun_r`, `sun_x` and `sun_y` scaled by the measure wanted over the chain's own; the chain is
  shown at the box's measure over its own, which is exact for every box of the way. The options and the chain
  change together: the options are set while the render thread starts no frame and after the one it was
  drawing has finished (a frame drawn into the old chain with the new options was the sun a third too large for
  17 ms, measured on the first attempt). When the change has settled the page's options and the ordinary chain
  come back the same way.
- The animation's scale and offsets are in two parts where the measure changes from the width to the height on
  the way (one curve from end to end is up to a fifth too small in the middle, from the arithmetic).

After, at 1 % and 2 % tolerance, in and out twice each: from 480x900, 600x900 and 1000x900, 0 frames off in
and out, worst centre 0.2 % of the measure, the picture at rest exact in fullscreen and within 0.6 % in the
window (1-2 frames with no disc at the landing of two ways out, as from a wide window before and after); the
one-pass shader from 480x900 the same; from 4:3 (800x600), the default and the minimum window 0 frames off.

**Still open.** A window the page resizes by itself (onboarding growing a window that is too small for its
panel: after the way out of fullscreen to the minimum window, or to 800x600) keeps its chain until the settle
and shows it larger than the scale calls for meanwhile: 26-45 frames, up to 1.5 times. Entry 46's cover in
place of black; not changed here. Fullscreen straight after a narrowing drag, while the sizing loop's chain is
still up, was not measured (the span replaces whatever chain there is, from source).

## 51. The window blinked as it appeared (Windows)

**Seen.** At a start the window could be seen to blink in its first moments; first noticed in onboarding. The
question that came with it: could a static background sit behind the video layer for such cases.

**Measured (before).** Every desktop frame from before the process to the steady picture, over a saturated
backdrop of our own, so that the desktop seen through the window, white, black and the app's dark base are four
different things (`startcap`, a grid of 96x54 points; 3840x2160 at 240 Hz, standard range that day). Three
starts, three cold runs and three warm ones each (times in ms from the launch):

| Start | The window's first frame | Frames after it in which the whole window was the desktop |
|---|---|---|
| onboarding | 1933-2020 | cold 4, 5, 1; warm 2, 1, 2 |
| the start screen (onboarding done) | 545-654 | 0 in six runs |
| a film given to the process | 605-649 | cold 3, 3, 2; warm 3, 3, 3 |

The build before this branch's merge (beta.31) the same: 4 in onboarding, 2 with a film. No white frame in any
run. With a film there was a step of colour besides: the page's dark base (`#101016`) for two desktop frames,
then the video layer's black.

**Cause (measured).** Not a gap between the layers. The black backstop under the video (entry 20's, the
host's own visual in the underlay) and the page's opaque base were both there; in the frames in question
nothing of the window was on screen at all, title bar and shadow included. The system shows a new window with an
animation of a fifth of a second (the fade seen as 2 to 24 frames of the window half through). The page changes
the window's size in that same fifth: onboarding lends it height in five steps, a film's window takes the
video's shape. Every such frame lies within a few ms of one of those size changes, and:

- a start that changes no size (the start screen) has none, in twelve runs;
- twelve size changes of the same kind four seconds after the start give none;
- the count is the same without this host's own sizing code (`FPUI_RESIZING=0`) and with the bar's glass off.

**Fix (measured).** The window is made without the system's opening animation
(`DWMWA_TRANSITIONS_FORCEDISABLED`, set before the window is shown) and comes up whole in one frame; the
animations are given back a second and a half after the window is on screen, when the page has finished with
its size (minimise and restore four seconds after the start animate as before, the same 170 ms). A start with a
file has the page's base black from its first frame (`data-start-file` on the root, set from the host's
`startedWithFile` before the first frame, on Windows only), so the window is black and then the film.
`FPUI_START_ANIM=1` keeps the system's animation, as before.

After, the same eighteen runs: 0 frames with the desktop in the window's area, 0 white, in every one. The
window's first frame is 60 to 130 ms earlier (onboarding 1819-1881, the start screen 447-503, a film 426-518).
Onboarding: black, then the panel and the picture as entry 48 has them (cover off at 2469 against 2457 before,
the sound's first step at 2506 against 2497). The start screen: the dark base from the first frame. A film:
black for 230-350 ms, then the film. The frames a classifier still counts as "through" in the first frames are
the window's shadow on the backdrop under its bottom edge, outside the window.

**The static background.** It exists and is the host's: the backstop visual, black, under the video in the
underlay, with the page's opaque base over it until a picture is there. Neither was missing in the frames
above, and no layer of ours can be on screen in a frame the compositor shows without the window. What was the
page's and wrong, the dark base before a film, is black now.

**Still open, and what Skathi would have to offer.** The switch used is the system's, on the window handle the
host already has, so nothing was needed from Skathi. A cleaner form would be the window created hidden and shown
after the page's first layout has sized it (one size, no change under the animation, and the animation kept):
that needs the window's first show to be the embedder's to time, which Skathi does not offer. Not measured: a
display in HDR, and a machine whose compositor has animations turned off in the system settings (from the
documentation the attribute is then without effect either way).

## 52. Skathi 0.10's default form styles (macOS and Windows)

**Found** moving the pin from Skathi 0.9.0 to 0.10 (2026-11-30), before any build of it left the machine.

**Cause (from source, `crates/sk-css/src/ua/forms.css`).** Since 0.10 Skathi's own stylesheet gives `button`,
`select`, `textarea` and every text-like `input` a padding (5px 9px, buttons 5px 12px), a 1px border, a 6px
radius, a fill, a text colour, `font-family: system-ui`, `font-size: 13px`, `line-height: 1.35`, fills for hover,
active and disabled, and a 2px outline on `:focus-visible`, each colour a `light-dark()` pair chosen by the page's
`color-scheme`. The page sets no `color-scheme`, so it got the light half. Until 0.10 a control was a bare box
that inherited its text, and every rule of the page (a copy of version 1's, written for a browser and then
measured on Skathi) was tuned on that.

**Measured (macOS, the same in-process scenario on the two pins, `FPUI_GLASS_SEQ` with the `forms` step).**
Without a fix 105 of 121 controls differed: every button's label in the system font (the page's
`button, input { font-family: inherit }` does not bring Rubik back, below), a menu row 31 → 33.5 px, the primary
buttons 38 → 40 px, the link field 37 → 40 px, a context menu of eleven rows 25 px longer, the close button of a
dialog with a padding of 5px 12px around its glyph, and the settings' switch with the light sheet's text colour
(`rgb(29, 30, 33)`).

**Fix.** One rule at the end of `app/src/shell/Overrides.svelte`: `:where(button)`, `:where(input)`,
`:where(select)`, `:where(textarea)` with `padding: 0`, `border: 0 none`, `border-radius: 0`,
`background-color: transparent`, `color: inherit`, `font: inherit`, `outline: none`. `:where()` has no
specificity, so any rule of the page wins over it as it won over nothing before. Skathi sorts rules by
specificity and then by order, with its own sheet first and at specificity 0 whatever the selector (from source,
`sk-css/src/lib.rs`, and its test `a_ua_state_rule_loses_to_a_plain_author_rule`), so the rule also covers the
defaults' hover, focus and disabled declarations.

**After (measured).** The 121 controls of the main scenario (onboarding, the start screen, the link dialog, the
control bar, the subtitle and audio menus, the context menu, the volume popup in a narrow window) and the 474 of
the nine settings tabs have the boxes they had under 0.9.0, to the hundredth of a pixel, in a shown window and in
one never shown (`FPUI_HIDDEN=1`, which lays out the same). Captures of the two builds, window by window id: no
pixel differs on the start screen, onboarding's panel, the audio menu, the context menu, the volume popup, the
narrow window, fullscreen and the window after it; on the nine settings tabs no pixel differs by more than 24 of
255 in a channel except where the run's own folder name is printed (the differences are the paused picture's
dither around the sheet).

**Not checked.** A pointer over a button and the keyboard's focus on one (the defaults' `:hover` and
`:focus-visible`), which the scenario does not produce; the end screen, the catalog, the room and subtitle-search
dialogs, a recent-files rail with entries; Windows.

**Windows (measured 2026-12-01; 3840x2160 at 150 %, the same in-process scenario on the two pins).** The exe
builds and links with no change under `src/windows/` (clippy clean, the 8 old warnings went with `gpui-local`).
With the rule above the controls had 0.9.0's boxes except where a control draws a glyph Rubik does not have:
`font: inherit` gives a control the page's first family and not the rest of its list, so Chinese on a button, a
tab or a field fell to the default sheet's `system-ui` (Microsoft YaHei) where the page's list has Microsoft
YaHei UI, whose line is shorter. With the interface in English that was one row, the language choice (29.33 px
against 28.67 px, everything under it 0.67 px lower); in Chinese 261 of 390 controls (a tab 33.33 px against
32 px). A second rule in `Overrides.svelte`, for `html[data-sk-windows]` only, names the page's list on the four
controls again. After it: 686 of 686 controls the same in English (the control bar, the nine settings tabs, the
context menu, and the settings with the host's pointer over a button and with the keyboard's focus on one), 390
of 390 in Chinese, the start screen (28, with hover and focus), onboarding's three steps (52) and the link
dialog with its field focused and filled (103, twelve of them 0.02 px apart in a bar caught moving). Captures of
the two builds, 1280x720: no pixel differs on the start screen with the pointer over the primary button and with
the focus on it, on onboarding's panel under the pointer, and on a seekbar hover; at most a mean of 0.4 of 255
in a channel on the General tab, the context menu, its File submenu and the link dialog (the picture behind).
Not driven: the subtitle and audio menus, the end screen, the catalog, the room and subtitle-search dialogs.

Seen on both pins while doing this, and not from the move: Skathi drops `html:lang(zh) body` ("the pseudo-class
`:lang()`: rules using it can never match"), so the Chinese interface never gets the `Han Punctuation` list of
`app.css` on Skathi.

**Two things that are Skathi's.**
- `font-family: inherit` (and `unset`, `initial`) on a control does not undo the default `system-ui`: measured,
  the primary button is 134 px wide with it and 131 px, as under 0.9.0, with `font-family: Rubik` or with
  `font: inherit`. From source: the longhand arrives from the CSS parser as a family named `inherit`, which is
  no font, so it sets nothing, and never reaches the code that resets a property; the shorthand does. A draft
  for upstream exists and is not filed. Until it is fixed, `app.css`'s `button, input { font-family: inherit }`
  does nothing here, as it did nothing under 0.9.0, and the rule above is what keeps Rubik.
- `getComputedStyle(button).fontSize` answers the default sheet's `13px` for a button that inherits its size,
  while the text is drawn at the inherited one (the captures above). Nothing in the page reads a control's
  computed font size.

**The first of the two is fixed in Skathi `1b22a3a3` (argon-chat/skathi#198; measured on macOS, 2026-12-01).** A
button under a parent in Courier New, with `font-family: system-ui` from one rule and `font-family: inherit` from a
later one, is 169 px wide, as a button that names Courier New, and 147 px in the system font; at `6fad6815` the
same page gave the system font. `app.css`'s `button, input { font-family: inherit }` therefore does something
again: a control gets the page's whole list, not its first family. On macOS that moved three things in the
comparison of the two pins (KNOWN-ISSUES 58); on Windows it is what the second rule of `Overrides.svelte` was
written to do by hand, and that rule can probably go: to be measured there. The rule in `Overrides.svelte` was not
changed.

**Also new in 0.10's cascade, and without effect in what was compared:** `initial`, `unset` and `inherit` now
reset what an earlier rule set (they were dropped), and a state inside `:is()` or `:where()` no longer drops the
rule. The page has sixteen such declarations (`color: inherit` in several files, `border-radius: inherit` in two,
`font-size: inherit`, `flex-direction: inherit`, `font-family: inherit`) and no state inside `:is()` or `:where()`.

## 53. The window blinked once at the end of the first way out of fullscreen (Windows)

**Reported (2.0.0-beta.33 or 34, 2026-12-01).** After a start: into fullscreen, out of it; when the way back to the
window is over, the window blinks once. Later round trips in the same session do not; a restart brings it back.
A film was playing and the desktop behind had an animated wallpaper.

**Seen (measured).** Every desktop frame of whole runs, from before the process to after the third round trip,
over a backdrop window of our own in a colour no film or page has (`startcap`, 64x36 points of the screen;
3840x2160 at 240 Hz, standard range), the host's `FPUI_FS_LOG` and the page's `chromelog` on the same clock;
fullscreen driven in process, the first way in 1, 3 or 10 s after the start, 2 s in fullscreen, 3 s between
trips; muted, isolated data, no system input. The host's diagnostics went to the null device, as in an installed
copy (see below). Counted: desktop frames, after the window has its rect back, in which the whole of the
window's box is the backdrop.

| Build, as installed | The first way out | The second and third |
|---|---|---|
| 26432a1 (beta.34), a film playing, the start screen | 1 frame, 4.3-4.8 ms, in 10 of 10 starts | 0 in 20 of 20 |
| c2e4190, a film playing, paused, onboarding, the start screen | 1 frame, 4.3-5.1 ms, in 19 of 20 | 0 in 40 of 40 |
| c2e4190, a film playing over a backdrop repainted in every compositor frame | 1 frame, 4.6-5.1 ms, in 10 of 10 | 0 in 20 of 20 |

The frame comes 4 to 9 ms after the window's restore begins, about 235 ms after the request (the picture's own
way back has ended by then), and the picture is back in the next frame. Nothing else differs between the first way out and the later ones in any frame:
no black, no white, nothing outside the box, no change of the bars (not raised in any run), no call of the page's
that sizes the window within half a second of it.

**Cause (measured).** The exit's landing of entries 27, 33 and 35. On the way out the window stays full screen
while the picture shrinks to its box; then Skathi restores the window, and the picture, whose place is in the
window's coordinates, has to be given its place in the restored window in the same compositor frame. That commit
was made in `WM_WINDOWPOSCHANGED` (`fs_landed`). The compositor has the window's new rect as soon as
`WM_WINDOWPOSCHANGING` returns, and a frame of its own begins within a millisecond or two of that (the host
waits for the frame boundary there, `fs_moving`); `WM_WINDOWPOSCHANGED` comes about 1.5 ms after the rect on every
way out but the first, in time for that frame, and **6 to 7 ms after it on the first way out after a start**:
the window's thread is kept between `WM_NCPAINT` and `WM_ERASEBKGND` of the restore for 5.5 and 6.2 ms there
against 0.8 (two starts with every message of the window logged; from the first message to the last the
restore took 10.4 ms at the first way out and 5.5 at the later ones, medians of all runs, the wait included). So the first restored window was composed once with its picture still
at the fullscreen window's coordinates, out of its box: the desktop through all of it. What keeps the thread
there the first time was not looked into (the system's first drawing of the restored window's frame, or Skathi's
handling of it: not checked); the fix does not depend on it.

Separated by switches, a film playing, five starts each on beta.34's code:
- not the opening animation's switch of entry 51: with `FPUI_START_ANIM=1` the same (1 frame in 5 of 5 first ways
  out, 0 in 10 later ones), and the same with the first way in 1, 3 and 10 s after the start, long after that
  switch has given the animations back;
- not the page's work on the window after the first way out: the frame is the same in beta.34's code and after
  c2e4190's changes to the fit and the shape hold, and none of the page's sizing calls falls near it;
- not the swap chain's change of size (it comes 120 ms later), nor the bar's glass (the classic bar the same);
- not a repainting desktop behind: the same count over a still backdrop and over one repainted in every frame;
- `FPUI_FS_ANIM=0` (the fade through black) has no such frame: there is no landing;
- `FPUI_FS_FLUSH=0` (no wait for the frame boundary): 1 frame at the first way out in 3 of 3, 0 later.

A test run that keeps the host's stderr in a file sees more than an installed copy does: the line `fs_landed`
printed before its commit took about 2 ms there, and with it the later ways out had one such frame too (42 of 60)
and the first one to three (4.5-13 ms, 29 of 30 starts; two or more frames in 26). The line is now printed after the commit.

**Fix (measured).** The picture's place in the restored window is committed before the system applies the rect:
at the end of `WM_WINDOWPOSCHANGING`, right after the wait for the frame boundary (`fs_landing`, mpv.rs). The
client area's corner is foretold from the way in (the window goes back where it was, so its client area is as
far from the window's corner as it was then, and the message carries the corner); `fs_landed` still runs after
the move and corrects a place foretold wrong, as before. `FPUI_FS_LAND=late` commits in `WM_WINDOWPOSCHANGED`
only, as before.

After, the same runs on the fixed host:

| | The first way out | The second and third |
|---|---|---|
| a film playing (first way in at 1, 3, 10 s; classic and glass bars) | 0 in 30 of 30 starts | 0 in 60 of 60 |
| a film paused, onboarding, the start screen | 0 in 20 of 20 each | 0 in 40 of 40 each |
| a film playing over the repainted backdrop | 0 in 10 of 10 | 0 in 20 of 20 |
| `FPUI_FS_LAND=late` | 1 frame in 3 of 5 | 0 in 10 of 10 |

No frame with the picture out of place inside the fullscreen window either: nothing outside the box in any
run, and with a film nothing unlike the steady frame (in onboarding and on the start screen the frames that
differ from it are the last of the picture's own way back, before and after alike). Unchanged: the start (entry 51: 0 frames with the window missing in
nine starts), the bars after a way out (not raised in 50 runs with a film), the system's minimise and restore
animations after a round trip (41 and 58 changing frames over about 180 and 245 ms).

**Not checked.** The owner's animated wallpaper itself (the test's backdrop covers the desktop; a window of our
own repainting in every frame stood in for it); HDR output; a second display; a way out to a maximized or
snapped window (the corner is foretold from the message, and `fs_landed` corrects it a frame later if wrong);
the way in, whose landing has the same race in the other direction (entry 35: the wait alone, measured then).

## 54. The end screen's cards at half width, and no countdown: two traps of Skathi 0.10 (macOS)

**Seen** 2026-12-01, macOS, a display at 2x: the previous and next cards 110 px wide instead of 220, replay 110 px
left of the window's middle, no countdown line at all, and in a 480x320 window "stay here" and "hide" under the bar.

**A px grid track is divided by the display's scale (measured; source read).** Columns `220px 96px 220px` came out
110 / 48 / 110 at 2x; `fr`, `auto`, `%` tracks and `gap` are right. In the pinned gpui's `taffy.rs`,
`to_track_size_min/max` hand `Px` to the layout as it is, while every other length is multiplied by the scale. At 1x
it looks right; 150 % would give two thirds (from source, not run). Upstream: argon-chat/skathi#210.

**A percentage width in a keyframe is not interpolated (measured; a test of Skathi's says so).** `width: 100%` to `0`
is 0 from the first frame, whatever the duration; px endpoints and transforms animate.

**Fix.** The end screen is two equal flex sides about the replay button, its sizes come from `end-layout.ts` and the
room between the two bars, and the line is `transform: scaleX(1)` to `scaleX(0)`. The other two px tracks of the page:
the picture sliders (`ContextMenu.svelte`, `96px 1fr 30px`) are a flex row with two widths, the catalog's posters
(`CatalogDialog.svelte`, `auto-fill, minmax(140px, 150px)`) are `fr` tracks, five to two by the window's width, under
a max-width that keeps a poster at 150 px. A search for px in `grid-template-*` and `grid-auto-*` finds no other.

**Seen after (macOS, 2x).** Replay's centre is the window's at 480x320, 640x400, 960x401, 960x600, 1280x800, in
fullscreen and in the mini player, with two cards, one and none; the actions end above the bar in each. The slider
rows in three languages; the catalog's grid by its loading skeletons (the host has no catalog) at four widths. Over a
white frame the label is 5.5:1 and the name 8.1:1 (pixels of captures, three themes).

**Also Skathi's, met on the way.** An inline element beside text in a clamped or nowrap line is a box of its own: the
text after it starts a new line and `line-clamp` counts that text alone. A card's name is therefore one text.

**Not checked.** Windows, 1x and 150 %; a television, a room.

**Fixed in Skathi `1b22a3a3` (argon-chat/skathi#210, gpui `a701a6ee`; measured on macOS at 2x, 2026-12-01).** A
grid of `220px 96px 220px` put into the page by a test build is 110 / 48 / 110 at `6fad6815` and 220 / 96 / 220 at
`1b22a3a3`. The page has no px track left, and the rewritten layouts stay as they are. Not run at 1x or 150 %.

## 55. No shade under the title bar and the minimal control bar: a gradient on a pseudo-element (Windows)

**Seen** 2026-12-01, Windows at 150 %, 2.0.0-beta.59 (and beta.35): over a white frame the title and the window's
buttons were white on white, and the minimal bar could not be read or used. Over a dark frame nothing looks wrong.

**Cause (measured, on the running page).** Skathi 0.10 paints a colour on `::before` and paints no gradient there
(`background` or `background-image`, with `transparent` or `rgba(…, 0)`); the same gradient on an element is drawn.
The two shades of the page were `.topbar::before` and `.osc::before`; a search finds no other gradient on one.

**Fix.** They are elements, `.topscrim` (not in the page without a file) and `.oscscrim` (away under the glass and the
matte bar, as the pseudo-element was). Seen after on a white and a dark frame, in the three looks, at 960x540 and
480x320, and in the mini player.

**Also.** `font: inherit` followed by `font-size: 12px` in one rule draws the key's badge (`kbd`) at the inherited size,
on the empty home, in the home's head and on the end screen: `font-family: inherit` instead.

**Not checked.** macOS, where the same two rules stood.

**macOS, and Skathi `1b22a3a3` (measured, 2026-12-01, a display at 2x).** The same on macOS, and not fixed by the
move: a test build's `::before` with `background: linear-gradient(to bottom, rgba(255, 0, 0, 1), transparent)`, and
one with `background-image` and `rgba(255, 0, 0, 0)`, paint nothing at `6fad6815` and nothing at `1b22a3a3`; the
same gradient on an element beside them is drawn at both. The two elements stay. Not filed upstream.

## 56. The home head's buttons short of the edge after a change of language (Windows; reproduced on macOS)

**Seen** 2026-12-01: the interface switched from Russian to Chinese on the home, and the buttons of its head ended some
28px before the right edge; a fresh start was right.

**Cause (measured, macOS, 1100px; `boxes:` of `FPUI_GLASS_SEQ`).** `.home-head` was a flex row of the name, `flex: 1 1
220px`, and the buttons, a flex row of their own. When the buttons' words change, the buttons' box gets its new width and
the grown name keeps the width it had: 521px after ru to zh, the buttons ending at 981 instead of 1070 (en to zh: 1042);
from en to ru, where the words grow, the buttons went to a second line. The same with any flex basis (`0px`, `auto`),
without wrapping on either row, and with a block name. The rows of the settings, of the section headings and of the large
card, which also have grown items, were right after a switch. Nothing is known of the engine's side of it.

**Fix.** Nothing in the head grows: `justify-content: space-between`. Every box of the home (167 at 1100px, 146 at 480px)
is after each of the six switches where a fresh start puts it, to 0.1px.

**Windows (2026-12-01, 150 %, `boxes:` and captures of the screen).** Five states, ru to zh to ru, en, ru,
and a fresh start in each of the three: the head's buttons end at 946.7 of 960 every time.

**At Skathi `1b22a3a3` (2026-12-01): not reproduced, on either pin.** A test build with `HomeHead.svelte` as it was
before the fix (the name `flex: 1 1 220px`, the buttons a wrapping row), a home with one film, 1100px, the language
switched ru, zh, en, ru through the page's own `setLocale` (`lang:` of `FPUI_GLASS_SEQ`), in a window never shown
and in one on screen: after every switch the name and the buttons are where a fresh start in that language puts
them (the buttons end at 1070), at `6fad6815` as at `1b22a3a3`. So this run does not say whether the move changes
it; the switch that showed it was made from the settings, which this run did not open. The fix stays.

## 57. Onboarding's window grew in view after it was shown; a remembered geometry did not come back (Windows)

**Seen** 2026-12-01, Windows at 150 %, the page that opens the window at onboarding's height (1c7d0eb): ten cold
starts of ten came up at the default 1100x660 and grew to 724 in eight steps, 0.4 to 0.6 s after the window appeared.
Apart from onboarding, in every build before: a window with "remember size and position" on opened at the default
place and size, and the remembered ones were then written over with those.

**Cause (measured, window rectangles every 1 to 3 ms from the process's start, `FPUI_FS_LOG`; source read).** The page's
size reaches the hidden window (1115 physical px high at 0.42 s). To show a window made hidden, Skathi applies the
placement it was made with (`initial_placement`, `SetWindowPlacement`), and the rect is the default again at 1.86 s,
0.15 s before the window is visible. The page had already measured itself as tall enough. Upstream: to be filed; a
size or a place set before the first show should be the one shown.

**Fix.** The host's subclass: while the window has never been visible, a whole change back to exactly the rect it was
made with keeps the rect the page gave (sys.rs `hold_hidden_rect`). `restoreGeometry` takes the invisible border off
the remembered outer size before it sets the content's (the window would have grown by 22x11 physical px a start, now
that the geometry comes back). `openTall` rounds up (at 225 % a window 1 px short grew by 3 in view).

**After.** Ten of ten cold starts visible at 1650x1095 (1100x730 CSS), centred to half a pixel, never sized again; one or two each at
100, 125, 175, 200, 225, 250 and 300 % (`GPUI_SCALE_FACTOR`) the same. In a work area 720 CSS px high (300 %) the window is
the area and the look step scrolls by 15 px, at 540 (400 %) it fills the screen. A remembered 1522x911 at 300,300 opens
1106 high about the same middle, inside the work area, gets 911 back at the end, and is 1522x911 in three starts after.
A film's and the start screen's starts: unchanged but for the geometry.

**The panel (measured, CSS px; ru, en, zh in the glass, matte and minimal themes, four steps each: no difference).**
100 % 548.0, 125 % 548.0, 150 % 545.3, 175 % 551.4, 200 % 552.0, 225 % 548.4, 250 % 550.0, 300 % 551.0; top 49.6 to 50,
the tallest bar's reach 119 to 122, every step's body without a scrollbar. `GPUI_SCALE_FACTOR` is the engine's one scale
(layout, text and the work area), so the layout is that of a display at that scale; the window's invisible border
stays the real display's.

**Not checked.** The composed desktop (the display was off): the cover and the blink of entries 48 and 51 are known only
from the page's and the host's trace (the cover goes with the picture, as before). A second monitor, a real change of scale.

## 58. Skathi master `1b22a3a3`: the move from `6fad6815` (macOS)

**Done** 2026-12-01, sixty-seven upstream commits; macOS 26, an M3 Max, one display at 2x and 120 Hz. Every number
is of one run per build unless it says otherwise, the two builds from the same sources but the pin.

**What had to change to build.**
- The `skathi` crate does not compile as a dependency at this commit (`E0432`, `sk_app::tray`): the desktop
  services became Cargo features of `sk-app`, the facade forwards none and re-exports the tray's module without its
  feature. `Cargo.toml` depends on `sk-app` directly for nine of them (README, "Skathi"); `--sk-host-info` of the
  two exes differs by exactly those nine names, `edition` and `stdModules` (measured). A draft for upstream exists
  and is not filed.
- `host/window.ts` carried a `@ts-expect-error` over `appWindow.setProgressBar`, which exists now. The directive
  went; the call throws `NotSupportedError` in this build (no `badge`), where it threw a `TypeError`.
- `skathi-taffy` to 0.16.1, with Skathi's submodule. No other locked crate had to move; fifty-six left the lock.

**The same (measured).** `sk check`: the same 64 warnings, line for line. The page's gates, 1032 tests; the host's
clippy with `-D warnings` and its 108 tests; the root gates. The main scenario (onboarding, the home, the link
dialog, a film, the menus, a narrow window, fullscreen, a driven resize) with the window at the same size in both
(58): the same 55 host functions called, three of them a few times more or fewer with the number of resize steps,
and no `state`, `geo`, `fgeo`, `bgeo`, `vgeo` or `room` line different but for clock values; its 140 controls with
the same box, colours and fonts. 436 controls of nine settings tabs: 430 the same to the hundredth of a pixel. Captures by window id: no
pixel differs on the home in Russian, English and Chinese in the three themes, on onboarding's first step, in a
560x400 window with the volume popup, in fullscreen and in the window after it; none by more than 20 of 255 in a
channel on a paused film, the context menu and the settings in the three languages and themes, apart from what is
listed below (the differences are the paused picture's dither), one pixel at the window's corner in the minimal
theme (32) and nine pixels of the title bar's row in one pair of captures taken as it faded.

| | `6fad6815` | `1b22a3a3` |
|---|---|---|
| Start with a film to the first placement of the page's layer, fresh data, then three with the data kept | 462; 409, 439, 430 ms | 443; 423, 439, 410 ms |
| The second page frame, on the host's clock | 601 to 636 ms | 626 to 636 ms |
| A 2160p60 film playing under the held glass bar, 12 s: CPU of the process | 28.5 % (peak 37.3) | 27.8 % (peak 34.8) |
| …footprint, and its peak | 940 MB, 962 MB | 939 MB, 947 MB |
| …mpv's counters after 20 s: dropped, delayed | 20, 0 | 16, 0 |
| …the host's frames: rendered, presented, no drawable | 1196, 1196, 0 | 1204, 1204, 0 |
| …page frames a second at rest, and the longest gap between two | 60 to 61; 23.9 ms | 60 to 63; 25.0 ms |
| …page frames that carry the film's frame (the glass in step) | 1630 of 1674 | 1384 of 1425 |
| The home at rest, 6 s: CPU; footprint | 7.7 %; 811 MB | 7.8 %; 824 MB |
| Fullscreen without a Space: the longest gap between page frames on the way in; on the way out | 341 ms; 250 ms | 319 ms; 259 ms |
| A resize driven in steps to 900x520: the content and the video at the end | 900x520, 900x520 | 900x520, 900x520 |
| The exe | 114,599,944 bytes | 114,821,400 bytes |

The page's frames went above the film's 60 a second in a few seconds of each run (to 118 at `6fad6815`, to 108 at
`1b22a3a3`) at different moments, which is the whole of the difference between 1674 and 1425; what drove them was
not found (the screen was shared, and a pointer over the window does it). GPU time was not measured (it needs
`powermetrics`, which needs a password).

**What changed on screen (measured; the cause from upstream's source).** `font-family: inherit` works on a control
since this pin (52), so `app.css`'s `button, input { font-family: inherit }` hands a control the page's whole list
of fonts where it had the first family, and a glyph Onest lacks comes from another face:
- a key's badge of symbols (`⌘L` on the empty home): the sign thinner and the badge a pixel narrower;
- a segment of symbols in the settings (`⌃⇧`, beside `Off` and `⌥`): 49 px for 48, its two neighbours 1 px to
  the left;
- the placeholder of the settings' search field in Chinese: the same words, 518 pixels of their edges different.
Nothing else differed. Whether the old or the new glyph is the wanted one is the redesign's to say.

**Also at this pin.** A macOS window's position is in global coordinates (README, "Skathi's own APIs"): no change
on one display (measured), a second display not run. `[shell]` lines for `SK_SHELL=record`: not measured.

**Windows (measured 2026-12-02; Windows 11, 3840x2160 at 150 % and 240 Hz, SDR; the two pins built on the same
machine from 5fd5ff6 and from this branch, runs alternated old, new, new, old).** No file of `src/windows/` had to
change. `cargo build --release --locked`, `cargo clippy --locked --all-targets -- -D warnings` with no warning,
`cargo test --locked` (105), the page's gates (1045 tests) and the root gates (777); `--sk-host-info` lists the
nine features and no `badge`; `fetch-skathi.mjs` and the build leave `git status` clean (`bun.lock` untouched);
rustc's features for the build's flags are `sse`, `sse2`, `sse3`, `cmpxchg16b`, `fxsr` and no AVX (no
`target-cpu` in any cargo configuration the build reads).

| | `6fad6815` | `1b22a3a3` |
|---|---|---|
| Start with a film, the window first on screen: fresh data (2 starts); data kept (6) | 524, 552; 454 to 523 ms | 545, 558; 524 to 566 ms |
| …the film's first picture on screen (every desktop frame read), the same starts | 849, 898; 774 to 868 ms | 896, 925; 839 to 883 ms |
| …the layer's first present after mpv's playback-restart, on the host's clock | 838, 894; 548 to 660 ms | 892, 921; 619 to 828 ms |
| Onboarding's first frame; the home's (2 starts each) | 1957, 1970; 528, 541 ms | 1998, 2013; 530, 541 ms |
| A start: frames with the desktop through the whole window (film, onboarding, home; 2 each) | 0 | 0 |
| A 1080p24 film, the bar away, 10 s: GPU 3D of the process; of the compositor; GPU memory | 0.71, 0.71 %; 1.27, 1.28 %; 265 MB | 0.71, 0.72 %; 1.28, 1.29 %; 265 MB |
| …CPU of one core from 45 to 55 s after the start (the storyboard done); private memory | 0 to 1.2 %; 807, 816 MB | 0 to 2.5 %; 820, 823 MB |
| A 2160p60 film under the held glass bar, 10 s: GPU 3D; the compositor; GPU memory; private | 6.21, 6.25 %; 3.26, 3.27 %; 671 MB; 980, 984 MB | 6.24, 6.27 %; 3.21, 3.28 %; 671 MB; 981, 986 MB |
| …CPU of one core (noisy: two runs each) | 28.1, 44.1 % | 19.1, 32.5 % |
| A driven live resize, 240 steps, a film playing: the step's median; 95 % | 29.9, 30.3 ms; 32.9, 33.5 | 29.7, 30.0 ms; 33.1, 33.1 |
| The glass bar's picture against the film's frame, 144 frame changes in 6 s: late | 0, 0 (one early once) | 0, 0 |
| Out of fullscreen (film, paused, home; 14 ways out a pin): landed after the request; frames with the desktop in the window's box | 115 to 124 ms; 0 | 115 to 124 ms; 0 |

Driven in process on both pins with the same result, line for line where a log says it: a live resize by each of
the eight edges and corners with the shape held (59 of 60 steps fitted to the shape, width over height 1.780 to
1.782, the window back where it began) and not held; the top border's double click with the shape held (the
window stays) and not held (the system's vertical maximize); a press let run on the left, top and bottom borders
and the top corners (the system's loop entered and left); a drag of the title bar through Skathi's stand-in for
the move loop (`SK_WINDOW_MOVE=fake`: the loop's enter and exit reach `windows/sys.rs`'s subclass beside Skathi's
own, the window does not move, the page goes on); a double click on the title bar and on the picture (fullscreen
in, out, in, out); minimize and restore twice (the same rect back, the film going on); `-f` (3840x2160, then a
window on the way out); the seekbar's drag fed by the host's pointer (inside; out of the window to the right,
where it stays at the end, and to the left, at the start; back inside; released inside and released outside,
after which a move seeks nothing). The `forms` step over the control bar, the nine settings tabs and the context
menu, in Chinese and in English: 574 of 574 controls the same on the two pins.

The starts with the data kept are some 30 ms later to the first picture at the median (815 and 845 ms), and the
two rounds of one pin differ by more than that (the old pin's 774 to 800 and 830 to 868); the layer's first
present is later by more in four of the six. Nothing here says the shared shaders made a start faster.

**The Windows font list of `Overrides.svelte` is no longer needed (measured; removed 2026-12-02 after the same 1732 controls
and 2858 boxes of the home's three layouts, the onboarding panel, the eleven settings tabs, a track menu and the context menu,
in Chinese and in English, came out equal with and without it).** A test payload of
this pin without the rule for `html[data-sk-windows]`: 574 of 574 controls the same as with it, in Chinese and in
English, the computed family among the fields. `font-family: inherit` of `app.css` now does what the rule did.

**Not changed by the move: the cost of opening windows of one's own.** The popup-window prototype rebuilt on this
pin, 120 menu windows 250 ms apart and then 120 track windows, a film playing: 818 % of a core and 2.66 GB of
private memory through the menus (820 % and 2.63 GB at `6fad6815`), up to 1430 % and 4.65 GB through the track
windows (1474 % and 4.48 GB), back under 10 % and to 0.9 GB some 15 s after the last one, on both; an opening's
second page frame a median of 36.9 ms for a menu and 57.0 ms for a track window on both. Sharing the D3D11 shaders
per device (argon-chat/skathi#183) is therefore not what that cost was.

**Not checked on Windows.** What gpui's new input does with a real press: a first click on an inactive window
(delivered to the page and the window activated on release, from source), a held button cancelled when another
thread's window takes the capture, the drag threshold. The system sends `WM_MOUSEACTIVATE` and moves the capture
for real input only, and no run here uses synthetic input. The taskbar button itself (the taskbar is hidden on
this desktop): `setProgressBar` is called 7 or 8 times in a start with a film and the host has no `badge`. A
display in HDR, a second display, a touch screen, a CPU without AVX2, the installed package and its update.

**Not checked on macOS.** A display at 1x; two displays; native fullscreen in a Space
(it takes the screen); a film with subtitles; casting; the installed package and its update; the room; the end
screen and the catalog.

## 59. The window fitted to a film ended a few pixels short of its size, now and then (macOS; fixed)

**Seen** 2026-12-01 comparing the two pins of 58: a 2.39:1 film opened in a 1100x661 window should leave it at
1318x552, and some starts leave it at 1317x552, 1316x552, 1315x551, 1311x549 or, once, 1298x544.

**Measured.** 4 of 28 starts at `6fad6815` and 11 of 28 at `1b22a3a3` (8 single runs, then two series of ten with
the builds alternating; the second series ran while a compiler loaded the machine: 3 of 10 and 6 of 10, against
1 of 10 and 2 of 10 without). So it is in both pins, more often under load, and these runs do not show the pin
to be the cause.

**Cause (measured: 40 starts traced with `FPUI_GLASS_WINLOG=1` beside the window's own `resize` lines, 12 of
them short).** The fit is Skathi's animated `setBounds`, asked to take 240 ms. The host layer's glide answered the
page from a timer of those 240 ms, and Skathi's last step lands 250 to 275 ms after the call. So the page's
`set_min_size` and `window_shape_lock`, which follow the glide's answer, reached the window 241 to 261 ms after
the call in every one of the 40 starts, and in none of them was the window at its size yet (1308 to 1317 wide of
1318). Skathi fits the window to the new ratio at the width it has at that moment, and the animation's last step
sets the size asked for: two writers within some 15 ms. Where the fit to the ratio came first the window ended
at 1318x552 (28 starts); where it came last, at the stale width (12). The size it ends at is within a pixel of
the picture's ratio; the window is smaller than asked.

**Fix.** The glide answers when the window has really arrived (`app/src/host/window.ts` `glideLanded`, the rule
in `host/glide-end.ts`, tested): from the end of the duration the window is read every 8 ms until it has the size
asked for, to half a point; a window that rests elsewhere for 80 ms, one that keeps moving for 500 ms, and
fullscreen taking the window each end the wait, and the page goes on as it always did after a glide. Nothing of
the page's order changed (`adoptShape`: the fit, then the hold), and nothing of fullscreen's (a fit owed in
fullscreen is made after the way out, as before). `FPUI_GLASS_GLIDE_END=timer` is the old answer.

**Found on the way, and fixed with it.** A film of another shape opened over one whose shape was held: the old
hold was let go only when a look between the two files happened to find no picture, and otherwise the window
moved to the new shape while held to the old. From a 4:3 picture to a 2.39:1 one it grew to 1318x989 and fell to
1318x552 when the new hold landed (measured, with the old glide too: 1317x988, then 1304x547, then 1318x552).
`fitToShape` now lets the hold go before the window moves, as it already lowered the minimum: the window goes
straight there (985x739 to 1318x552 in 23 steps, none taller than the one before).

**After (measured, macOS, pin `1b22a3a3`, one payload, the two answers alternating; half of the starts beside
eight busy loops).**

| | the glide's real end | `FPUI_GLASS_GLIDE_END=timer` |
|---|---|---|
| 20 starts, the machine quiet | 0 short | 7 short |
| 22 starts beside the busy loops | 0 short | 7 short |
| the same before the hold's release was added: 20 and 22 | 0 and 0 | 6 and 6 |

Every one of the 84 fixed glides ended at the size asked for, 251 to 315 ms after its call (median 267 to 272),
which is how much later the hold now lands. The same in both answers, one run each: 2.39:1, then 4:3 (985x739, the
area kept), then 2.39:1 again (1318x552); fullscreen in and out twice, back to 1318x552; a live resize driven in
process to 900 wide; a start with `-f` and the way out 5 s later (1318x552, the fit owed in fullscreen); the
setting off (no glide, no hold, the window stays 1100x661). The main scenario of 58 on the fixed payload against
the unfixed: 140 of 140 controls the same, the narrow window and the volume popup among them, and no line of the
log different but for clock values.

**Windows (measured 2026-12-02, 150 %, the same payloads and the old pin's build of 5fd5ff6).** The short end
was not seen there in any build: a 2.39:1 film opened in the default window ended at a 1975x827 client in 40 of
40 starts of this branch (20 of them beside eight busy loops), in 20 of 20 with `FPUI_GLASS_GLIDE_END=timer` and
in 20 of 20 of 5fd5ff6 (half of each beside the loops). The glide's wait ends by the window's size (`there` in 40
of 40, 253 to 369 ms after the call): `getBounds()` answers what `setBounds` was given. The film of another
shape is as on macOS: at 5fd5ff6 the window went from 1498x1118 to 1997x1492 in eight steps, each taller than
the one before, and fell to 1997x838; on this branch the hold is let go first (`window_shape_lock` with no shape
before `window_frame_glide`) and the window goes there in twelve steps, none taller than the one before. A live
resize with the shape held is in 58.

**Not checked.** A resize by hand during a glide (no
synthetic input here); the picture's zoom, which nothing in this change reads; the mini player; a pinch.

## 60. A home card's caption kept its old width after the window crossed a size (Windows; from source on macOS)

**Seen** 2026-12-02, Windows at 150 %, `boxes:` of `FPUI_GLASS_SEQ`: after a resize that gives the cards another width
(the centred layout's 320 px cards at 720 px of window height, 200 and 176 at 700 px of width; the columns' 212 and 228; a
torrent card's width in a column), the caption's boxes stayed at the width they had: up to 120 px wider than the card,
the name running under the next card and its "…". The card's own box and the button over it were right; a change of
language laid the caption out again, which is why a run that switched the language after each size did not show it.

**Measured.** Twelve sizes in turn (1280x800 down to 480x320 and back) in each layout, the boxes after the resize
against the same after the language there and back: 8 to 52 boxes off at 10 of the 36 steps, all of them a card's
caption (`rcard-text`, `-name`, `-left`, `-title`; `tcard-text`, `-name`, `-line`). `width: 100%` on the caption
changed nothing. Nothing is known of the engine's side of it.

**Fix.** The card says its width in px to the caption as `--w` (RecentCard, TorrentCard), and the caption's boxes are
sized from it, not from the card; a card of the whole list is given its column's width (`gridCard`, home-layout.ts)
rather than a share of the grid. After: 0 boxes off at all 36 steps, and at the same steps with the whole list open.

## 61. The context menu in windows of its own: what Skathi's popups lack (macOS)

**What.** `PopupContextMenu.svelte` shows the context menu through Skathi's context-menu popups (Skathi
`1b22a3a3`; the popup and menu code is the same as at `6fad6815`), then behind a switch that was off (on by default on macOS since the merge with the settings' window, `lib/popup-menu.svelte.ts`). Each of these is
something the engine does not do, and what stands in for it here. Nothing is filed upstream yet.

| What is missing | What it meant | What is done instead |
|---|---|---|
| A popup's backdrop is fixed when its window is made; there is no call to change it (a pop-out window's `backdrop` is live) | While a picture slider is dragged the levels go see-through, and the system's material stayed: a blurred patch over the film where each level stood | The host hides the material view of every popup window and drops its shadow for the drag (`popupMaterial`, `src/macos/quit.m` `fpui_popup_material`). Measured in an active app: the levels clear to the one row, and come back |
| A level cannot be opened at a point: `open()` takes an element or a mouse event | The page keeps a right click's point, not its event | `host/popup-menu.ts` hands over an object shaped like the event |
| Inherited text style does not reach what a window of its own draws | The system's face instead of the page's, every row 1 px lower (measured) | The font is named on each level's root |
| The arrows know only `role="menuitem"` rows, and the left arrow always leaves a submenu | A slider's row could not be reached, nor its value changed | Every row carries the role in the popup (`ContextRows`, `roles`); a side arrow on a slider's row is taken before the engine's handler (a capture on `window`) and changes the value by 1, by 10 with Shift |
| Space and Enter are the menu's while it is open, whatever row is active | Space does not pause under an open menu, as it does with the menu inside the window (from source; other keys reach the page: F toggled fullscreen, measured) | Nothing |
| No preferred side "above" for a menu hung from an element | Not needed by this menu; the bar's menus would need it | |
| The corner, the rim and the shadow are the system's and cannot be set | The corner is a little larger than the 13 px of the menu inside the window (the curve takes 17 pt against 11); the user accepted it | The plate has no corner, rim or shadow of its own |
| A menu taller than the screen | Not tried: the engine caps a popup's window to the work area, and the level has no scroll of its own | Nothing |

**Measured** (macOS 26, one display at 2x, 120 Hz; a playing film, runs at the back of the desktop, the menu
inside the window against the menu in its own windows, two runs each, 120 openings 250 ms apart):

| | inside the window | windows of its own |
|---|---|---|
| To the page's second frame after the opening, median | 16.8 / 16.7 ms | 32.5 / 27.4 ms |
| The same, 90th percentile and worst | 24.9 / 18.4, 37 / 32 ms | 42.9 / 36.0, 93 / 51 ms |
| mpv's dropped, delayed and decoder-dropped frames over the 120 | none | none |
| The process's footprint, start to after the 120 | 739 → 806, 732 → 793 MB | 737 → 820, 733 → 774 MB |
| CPU with the menu open (a film playing; 17-28 % closed in the same runs) | 20-37 % | 21-35 % |

The frame's pacing itself (presented times) was not measured, only mpv's counters.

**Behaviour, measured in process** (`FPUI_GLASS_MENU_SEQ`): opens at the point and, from the picture panel's key,
with its submenu out and the first row active; a second opening while it is up moves it; at the screen's corner the
level goes up and to the left and the submenu to the other side; Escape closes one level, the left arrow a submenu;
a press on the player, the window's blur, a change of theme, of fullscreen and of the mini player close it (a change of file too, from the code: not run);
the language changes under an open menu; a pointer move over a level counts as activity for the bars, as inside the
window; over the control bar, the title bar, onboarding, in fullscreen without a Space, in the mini player and with
"always on top" it opens at the player's window level. Unlike the menu inside the window it does not take the
page's focus.

**Windows (measured 2026-12-02, Windows 11, one 3840x2160 display at 150 %, 240 Hz, SDR; pin `1b22a3a3`;
`FPUI_GLASS_MENU=popup`, driven in process, a film playing).** The menu was **off by default** there for
the cost below until the pin `fcc2a198`; since then it is on (`DEFAULT_ON = true`), see "Windows again" after
the table.

| | Windows |
|---|---|
| Opens at the point; a second opening moves it; past the player's edges | yes |
| At the screen's edge | the level is held inside the screen (its window ended at the screen's right and bottom edges); the submenu goes to the other side |
| The arrows | walk every row: the upscaler's cells, the scope's cells, each slider; right and left change a slider by 1, with Shift by 10; Escape closes one level |
| A press on the player (a press posted to its own window), a change of theme, fullscreen, the mini player | close it |
| Language, accent | change under the open menu (`--accent`, `--accent-hi`, `--control-on` of a level follow) |
| Over the title bar, the control bar, a fullscreen player | opens over them |
| **An always-on-top player, the mini player (topmost on Windows)** | **the popup opened under the player** (an owned window without the topmost style: the part over the player was not seen), as in the prototype. The menu inside the window was used there until the pin `fcc2a198`, where a popup of a topmost owner is topmost too (argon-chat/skathi#214): the exception is gone |
| A picture slider held | the levels went see-through and the acrylic stayed, a blurred grey patch where each level stood. The host now sets `DWMSBT_NONE` on the popups for the drag and gives back what each had (`windows/sys.rs` `popup_material`): measured, the film shows through but for the live row; the system's shadow and rim stay |
| Material | glass: acrylic (`DWMSBT_TRANSIENTWINDOW`) under the 90 % plate; matte and minimal: none, the solid plate. Corner `DWMWCP_ROUND` (8 px), the system's shadow. Over white, dark and a busy window of another program the rows read the same |
| To the page's second frame after an opening, 120 openings 250 ms apart | 40.7 ms median (p90 46.1, max 53.5), inside the window 8.3 (12.5, 19.8). mpv's dropped and decoder-dropped frames: none either way; delayed +8 inside the window, unchanged in popups |
| **Cost of openings** | 120 openings 250 ms apart: about 800 % of a core and 2.2-2.4 GB private during them and for some 30 s after, then 685 MB (inside the window: 13-16 %, 661-687 MB). 30 openings a second apart: 170-200 % and up to 1.1 GB while they go on, 670 MB after. Skathi's #183 (shaders shared per device) is in the pin; each popup is still a window with a renderer of its own (`DirectXRenderPipelines::new` per renderer, from source): the cause is inferred, not traced |
| Another program taking the foreground | not checked: Windows refuses the foreground to a window of the test from outside the player, and nothing in process hands it over on this branch. The settings' window taking the keyboard leaves the menu open, as on macOS |

**Windows again (2026-12-03, the same display; pin `fcc2a198`, which has argon-chat/skathi#227: a closed menu
window is kept about 2 s and reused when the owner, the monitor and the DPI match, and the D3D12 pipelines are
shared per device; a release build, a 1080p 24 fps film playing, the player never activated).** To the page's
second frame after an opening, median / p90 (in the window in brackets); CPU and private bytes of the process,
sampled each second:

| | popup | inside the window |
|---|---|---|
| 120 openings 250 ms apart (the window reused) | 23.2 / 26.9 ms | (9.8 / 12.7) |
| CPU during them, median / peak; private, peak | 29 / 54 %, 754 MB | 31 / 63 %, 747 MB |
| 30 s after: CPU median, private at the end | 14 %, 677 MB | 22 %, 671 MB |
| 30 openings a second apart | 16.2 / 18.4 ms; 11 / 26 %, 721 MB | (12.6 / 14.3; 6 / 23 %, 724 MB) |
| 12 openings 6 s apart (the window made anew each time) | 41.1 / 42.9 ms; 15 / 51 %, 705 MB | (12.6 / 13.7; 6 / 65 %, 703 MB) |

The 800 % and 2.4 GB are gone. A menu made anew still takes about 41 ms to its second frame (macOS ships at
27-33). mpv dropped no frame; its delayed-frame count rose by 0 to 80 over a popup run and by 0 to 20 over an
in-window run, from run to run, so the picture was filmed from the screen at 240 Hz around 12 openings made
anew: the intervals between its changes were the same as in the in-window film, with no gap the clip does not
have. On screen: over an always-on-top player and over the mini player both levels are topmost and show over
the player, a submenu included; the levels hang past the window's edges and flip at the screen's corner; glass
and matte read as before; the arrows, Escape, a press on the player and the window's blur close or walk it as
listed above. The menu is now on by default on Windows, and `popupMenuOver` (the menu inside the window over a
floating player) is removed.

**Not measured**: a real pointer (the hover that opens a submenu and the travel to it, a slider's drag across a
level's edge, the wheel over a level), real keys, native fullscreen and Spaces, a second display, minimising with
the menu open (`appWindow.minimize()` did nothing while a level was up, twice; the yellow button was not tried),
the start screen with onboarding finished, a screen reader, Windows.

## 62. A window of the page's own beside the player's: four things Skathi leaves to the app (macOS)

**Seen** 2026-12-02 making the settings a window of their own (`SkWindow`, `taskbar={false}`, the system's title
bar; README, "The settings in a window of their own"). Skathi `1b22a3a3`. Nothing is filed.

**1. The mini player toggled with the window open: the window left the screen (measured, then read in the
source).** The prototype before this had seen it and not found the cause. A player that floats and shows on every
Space (`alwaysOnTop` with `visibleOnAllWorkspaces`, which the mini player sets) is not the same system window:
gpui_macos `sync_panel` makes a nonactivating panel (`GPUIWorkspacePanel`), moves the page's view into it and
orders the first window out, and does the reverse on the way back. A `taskbar={false}` window is a child of the
window it was attached to, a child goes off the screen with its parent, and nothing hands it to the new one:
`popout_mac::attach` is asked again from later frames and refuses a window that is not visible. AppKit listed
the settings' window with `visible 0` and the parked window as its parent for as long as the mini player lasted.
**Fix (ours):** `fpui_own_window(2)` in `fullscreen.m` removes the child from its parent and adds it to the
window the player has now (`host/settings-window.ts` `windowRehang`, called when `mini.on` changes), and the
page puts the window back where it stood, because it had been dragged along with the player to the corner.
Measured after: shown, a child of the panel at level 3 in the mini player, a child of the window at level 0
after it, in a background run and with the window key.
*Superseded by 103: the window is no longer a child, and `fpui_own_window(2)` now only puts it in front.*

**2. The same swap changes which window is "the player's" for our own code.** `quit.m` stops mpv when a
`GPUIWindow` closes; a second `GPUIWindow` (any `SkWindow`) closing stopped the film and hid the player. It now
counts only the first one made (the lowest window number). The panel of the mini player is another class and was
never counted (from source, not run): closing the mini player's window does not halt mpv before the process
ends, as before this change.

**3. A window is opened with its frame's corner at `bounds`, and moved live with its content there.** Asked
y 340: the frame came up at 340 and the content at 372, 32 lower, with its foot under the Dock; the same y sent
as a live change put the content at 339. `openingBounds` takes the title bar's height off at opening, and
`SettingsHost` looks once after the first show and corrects what is off by more than 2px.

**4. No call brings a window to the front, and hiding and showing it is not a substitute.** `activate` is read
at each show, so `visible` false then true does give it the keyboard, but its picture was then up to 2 s behind
what it held (measured: a dialog raised inside it at 6.7 s was not in a capture at 7.6 s and was in one at 9.7 s;
without the hide and show the same change was painted within 0.35 s). The macOS host calls
`makeKeyAndOrderFront:` itself (`fpui_own_window(1)`); Windows still hides and shows.

**Windows (measured 2026-12-02, 150 %, pin `1b22a3a3`).** The window is an ordinary one (`taskbar` left on): the system's caption with the title and the icon, minimise, maximise and close, a taskbar
style (`WS_EX_APPWINDOW`, no owner), a solid plate, Onest. It opens beside the player with its *client* area at
`bounds` (asked 330,433, the content there: no title-bar correction is needed on Windows). One fault, fixed: the
rectangle `__sk_window_popouts` reports is the window's with the invisible sizing border (7.3 CSS px at the left,
the right and the bottom at 150 %), so a window moved by the viewer was kept that much left and lower and opened
there next time (moved to a client at 207,230, reopened at 200,237). `contentOf` (`host/settings-window.ts`)
takes the border off; after it two reopenings came back at the very place. Also measured: Escape clears the search,
then closes; Alt+F4 (the system's close command posted to the window) closes the settings only; a typed field keeps
F from the player; the shortcut recorder takes a key and Escape cancels the recording only; Ctrl+comma with the
player in front brings the window forward with the keyboard (hidden and shown: its mean colour did not change in
230 desktop frames, so no blink); "always on top" and the mini player make it topmost with the player, above it,
and it drops that with them; the mini player toggled both ways leaves it where it was, nothing to re-attach;
a minimised player leaves it on screen (it is not owned); quitting with it open is clean (exit 0); fullscreen and
a large player give the sheet, and the sheet stays when the player is then made small. The audit at 150 % with the
client at the sizes measured on macOS: clean at 1000x660, 828x600, 828x490, 580x490; cut at 572x490 (5 px) and
820x482. So 580x490 holds. Not checked: a second display or another scale, a hidden player (`FPUI_HIDDEN`) with the
window open, real keys and an input method, the taskbar itself.

Also met: `SkWindow` reports its size and never its position and has no event for a move (read twice a second
from `__sk_window_popouts`, whose rectangle is left, top, right, bottom); `window.innerWidth` and `matchMedia()`
answer for the player inside it (documented); inherited text style does not reach its root (the family, the
colour and `user-select` are named again on it); `document.activeElement` keeps a node of a closed window.

**The keyboard after the swap, and a walk of a pixel (measured, fixed).** With the settings' window key, a toggle
of the mini player left the application with no key window at all until a click: the swap hands the keyboard to
the player's new window only when the old one had it. `fpui_own_window(2)` now gives it to the settings' window
when nobody has it after the re-attach (17 of 17 states key in each of 8 runs, 128 toggles). And a place asked of
the window comes back a pixel off, so reading it back as "where it stood" walked the window 8px over 16 toggles:
`SettingsHost` treats a reading within 2px of what it asked as what it asked.

**Two stalls seen once each, and the soak that did not find them (2026-12-02).** While the feature was written,
two runs stopped running the page's timers with no error in the log: one at the very start (12 lines of log, the
window never shown, the run ended after 9 s), one 300 ms after leaving the mini player with the settings' window
key. A watchdog outside the process (`tools/soak.py` of the session's notes: a step of the page's own test
sequence every 250 ms, the arrival of its lines timed from outside, a `sample` of the process when one is more
than 2 s late) then ran:

| | runs | a heartbeat more than 2 s late |
|---|---|---|
| starts, this branch, a background window | 60 | 0 (longest gap 1.12 s) |
| starts, this branch, a window never shown | 60 | 0 (0.33 s) |
| starts, `skathi-next` without these changes, a background window | 60 | 0 (1.18 s) |
| mini player in and out, 16 toggles a run, settings' window open, background | 8 (128 toggles) | 0 (0.33 s) |
| the same on `skathi-next`, the settings as the sheet | 8 (128 toggles) | 0 (1.30 s) |
| the same with the application active and the settings' window key at every toggle | 8 (128 toggles) | 0 (1.13 s) |
| 90 s of playing with nothing asked, a background window; a window never shown | 1; 1 | 0 (0.29 s; 0.37 s) |

So neither stall was reproduced, on this branch or on the branch under it, and the old pin was not tried because
there was nothing to compare. What the soak does show: (1) the first start of a newly linked executable is slow
before the page exists, 2.7 to 2.9 s to the first heartbeat against 1.0 s for the next starts in 5 relinks of 5,
and 5.9 s once on the freshly built `skathi-next` (the system's first look at a new binary, inferred; the page's
own clock was not late in it). The stall at the start was the first run of a newly linked executable, ended after
9 s; whether it was this delay grown long is not known. (2) Timers of a background or never-shown window were not
throttled: nothing like App Nap showed in runs of 6 to 90 s, so the stalls were not that. (3) A single gap of
1.0 to 1.3 s, some 0.8 s of the page held once, in about one run in ten, on both branches: not looked into.

## 63. The glass shows an old picture for a moment after the window was out of sight (macOS; Windows from source)

**Reported** 2026-12-02, by eye: with the glass panel, after going to another window and coming back, the picture
in the glass is the one from the moment of leaving, then it jumps to the current one. Seen in onboarding (the
sun). Skathi `1b22a3a3`.

**Measured (macOS, M3 Max, 120 Hz; a 1000x600 window kept over the other apps' windows by `win:top`, covered by a
helper's opaque window, hidden and minimised in process; `FPUI_GLASS_LOG=1 FPUI_PAGE_LOG=1`, the lines
`[fpui window]`, `[fpui backdrop]`, `[page]` on one clock).** "Old" is a page frame that composited a picture
handed over before the window came back; the time is from the occlusion notice to the submit of the first page
frame with a picture handed over after it.

| | out of sight for | page frames with the old picture | glass current after |
|---|---|---|---|
| a 24 fps film, bar up, covered | 4.2 s, 2.6 s, 4.2 s | 2, 1, 2 | 61 ms, 33 ms, 28 ms |
| the same, minimised and restored | 2.0 s | 5 | 54 ms |
| the same, the app hidden and shown | 2.6 s | 0 | 17 ms (the layer was placed again and its first present handed over: the case that showed the cure) |
| onboarding (the sun, 30 fps), covered | 3.6 s, 4.7 s | 1, 1 | 27 ms, 20 ms |
| a paused film, any of the three | | the kept picture is the one on screen | nothing to see |
| the start screen | | no glass over a picture | nothing to see |
| another app active, the player in full view (3 s, film and onboarding) | never out of sight | 0: 117-139 page frames, none a picture behind | not reproduced |

On screen (a recording of the window's rectangle, a clip whose hue turns 45 degrees a second, so glass and video
of different moments are different colours): after 4 s behind the cover the bar was blue over a yellow picture for
the first two recorded frames, 42 ms. The pointer over the bars changes nothing in this: the bar was held up
throughout.

**Cause.**
- *Measured:* while the window cannot be seen the page submits no frame (0 page frames in every covered span),
  and mpv goes on presenting (100 presents in 4.2 s of a 24 fps film). The picture is not read then, so playing
  frames are not handed over (`on_present`'s unread branch, by design: no copies for nobody) and the kept one
  stays the frame of the moment the window left.
- *From source:* gpui's macOS window detaches its frame source when `NSWindow.occlusionState` loses `Visible`
  (`gpui_macos/src/window.rs` `occlusion_changed`, `draws`), unless `set_draws_while_occluded`, which only
  `SK_WINDOW_FOCUS=never` sets (`sk-app/src/quiet.rs`). **So a run made the usual quiet way cannot show this at
  all**: the page draws on behind other windows there. The page's layer keeps its last frame, glass and all, and
  that is what the window server shows the moment the window is uncovered, over the video's own layer, which is
  current.
- *Measured:* back in sight, the page's first frame comes 10-19 ms after the notice and composites the kept
  picture; reading it makes the picture `visible` again; the next video frame (up to 42 ms away at 24 fps) is
  handed over, copied, and taken by a page frame 8-10 ms later. Not throttling, not a cache of Skathi's that
  nothing invalidated: the sample is ours, kept because nothing replaced it.

**Fix (ours, `backdrop.rs` `fp_backdrop_window_seen`, the observer in `backdrop.m`).** When the occlusion state
gains `Visible` and the picture holds a frame, mpv is asked for one redraw of the frame on screen and that present
is handed over although nobody reads the picture yet; the picture's first read after it asks for one present more,
which wakes the page should its first frame have come before the copy. Nothing runs while the window is out of
sight, and nothing while it is in sight: two presents of the frame already on screen, once per return.
`FPUI_GLASS_RETURN=0` is the behaviour before.

**After (measured the same way).** The hand-over comes 0.4-5 ms after the notice; the glass is current from the
page's first frame (+10 to +19 ms: film covered twice, onboarding twice, paused twice) or its second (+17 to
+23 ms: one covered run, the app shown again twice). On screen: the old glass in one recorded frame (17 and 25 ms
in two recordings) against two. CPU of the process over 3-5 s, a 24 fps film with the bar up: 28.2 % of a core in
sight and 16.9 % covered, against 27.0 and 17.3 with `FPUI_GLASS_RETURN=0`. Fullscreen in and out: no occlusion notice, nothing
asked; page frames 9-13 ms behind their picture as elsewhere. At a start the notice comes before the first
picture and nothing is asked.

**What is left, and whose it is.** One page frame of old glass: the layer's kept contents, shown from the moment
the window is uncovered until the page's first new frame is on screen. Nothing in the host can replace a frame the
page has already submitted. What would: Skathi drawing one last frame as the window goes out of sight (the page
could then take the picture out of its glass and stand as a plain tint until it is back), or a way to keep a
window drawing while covered that an app can ask for at a low rate (`set_draws_while_occluded` is gpui's and not
reachable from an embedder; at the display's rate it would cost the page's whole frame, glass included, for
nobody). Neither is asked for: nothing is filed.

**Also seen, not changed here.** Onboarding's demo is not parked while its window is covered: 141 presents in 4.7 s
behind the cover with another app active, where a minimised window parks it (`onboarding.svelte.ts` `unseen`:
the window is not minimised, `isVisible` is true, and the document is not hidden for a covered window on macOS).
The sun is drawn for nobody there, as the comment over `parkDemo` says it should not be.

**Windows (measured 2026-12-02, 240 Hz, the hue clip, the bar held, `FPUI_GLASS_LOG=1`).** Covered by a
window for 4 s twice, and minimised and restored: in every desktop frame after the uncover and the restore the
bar's hue was the picture's (0.0 degrees apart; a picture 250 ms old would have been 11). While covered the
producer went on handing a frame over every 250 ms unread (61 `unread render handed over` lines), so the kept
picture is fresh when the window comes back. Nothing to fix; `FPUI_GLASS_RETURN` stays macOS'. Another virtual
desktop and back: not checked (no way to switch desktops without input).

**Windows (from source only, before the run above).** The same shape with two differences. The producer hands a playing frame
over every 250 ms while unread (`FPUI_GLASS_KEEP`, `src/windows/backdrop.rs` `unread_keep`), so the kept picture
is at most a quarter of a second old instead of as old as the absence, if the render thread goes on while the
window is covered (not known). And Skathi counts a covered window as a hidden page there by its own walk
(`sk-app/src/occlusion.rs`): the pump is declined and asked again every 100 ms (`CLOAKED_INTERVAL`), with the
answer cached for up to 200 ms (`RECHECK`) unless a window event is heard, so the page's first frame after an
uncover may come later than on macOS, and until it does DirectComposition shows the page's last frame. Expected:
old glass for longer than here, of a picture less old. For a Windows session, in this order:
1. `FPUI_GLASS_LOG=1` (the `[frameplayer backdrop]` and `[frameplayer glass-sync]` lines), a 24 fps film with the
   bar held (`hold` of `FPUI_GLASS_SEQ`); cover the player with another window for 4 s, uncover; then minimise
   and restore; then another desktop and back. A run made with `SK_WINDOW_FOCUS=never` does not count
   (`SK_OCCLUSION` is off there).
2. Read: whether `unread render handed over (... due true)` goes on every 250 ms while covered; the time from the
   uncover to the first `picture read`, and to the first copy taken after it.
3. A recording of the window with a clip whose colour changes over time (`color=c=red:s=1280x720:r=24,hue=h=45*t`
   of lavfi): frames in which the bar's colour is not the picture's.
4. Only if the old glass lasts more than a frame or two: the cure's counterpart is a hand-over at the first
   `picture read` after hidden time, or at `WM_ACTIVATEAPP`/uncloak; `SK_OCCLUSION=0` tells Skathi's part from
   ours.

**Not checked (macOS).** Another Space and back, Mission Control, native fullscreen (the same occlusion notice is
expected; no run without the pointer). A second display. A 60 Hz display, where the frame that is left is 17 ms
and not 8. HDR. The matte and minimal bars (no picture in them). A window covered only in part (it stays
`Visible`; the page draws on).

## 64. The window grew at every way out of the mini player; the title bar's buttons faded into a white picture (Windows)

**Seen** 2026-12-02, beta.67 at 150 %: the window 1920x1080, 1942x1092, 1964x1105 after leaving the mini player
by its toggle and by a queue change (which leaves it, `exitMini`); the minimise, maximise and close glyphs nearly
gone over a bright picture (the matte theme over a white grid). And once, a subtitle inside the control bar over
the play button right after the bar was forced up on a paused frame, until the next poke.

**The window (measured, the page's own steps only: `mini`, `in`/`out`, `cmd:loadfile`, `cmd:playlist-play-index`
of `FPUI_GLASS_SEQ`, no window placed or sized from outside, isolated data).** Reproduced on b300e53 from the
default window: 1150.67x646.67 CSS px, then 1165.33x654.67, 1180x662.67, 1194.67x671.33 (+22x12 physical a trip).
Cause: `toggleMini` remembered the frame (`outerSize`) and put it back with `setSize`, which is the content's; on
Windows the frame is larger by the invisible resize border, the same 22x11 as entry 57. The content's size is no
exact way back either: it is read in whole CSS pixels, and a window a fit had left at 1316.67 came back 1 px
narrower. **Fix:** the way back takes the window to the frame it left with `windowFrameGlide` at 0 ms, the call
every fit makes; the content's size only where no frame can be set (the unit test runs both, at 150 % with a
22x12 border, ten trips each). **After:** 10 mini trips, 10 fullscreen trips and 4 exits by a queue change: the
frame 1150.67x646.67 at 704.67,400.67 every time; a 4:3, a 2.39:1 and a 4:3 film again, three mini and two
fullscreen trips each: the same frame within each (998.67x745.33, 1331.33x558.67; the second 4:3 fit lands at
999.33x746 by the fit's own area); "remember size and position" over a 2.39:1 film, four starts: 1331.33x558.67.
Fullscreen and the restored geometry were exact before as well.

**The buttons (measured on screen, captures of our window, white / a light grid / a fractal / near black, the
three themes, 150 % and `GPUI_SCALE_FACTOR=1`; WCAG ratio of the glyph's core to the shade around it).** The
`drop-shadow` they had is not drawn by Skathi on them (no darkening at all next to a stroke). Before: over white
3.38 to 3.63 at 150 %, and the minimise line 2.0 at 100 %, where at y=5 it straddled two pixel rows at half
strength; the anti-aliased edges of the thin strokes lower still. The shade under them is 0.4 to 0.57 black there.
**Fix:** each glyph draws its own dark outline under it (`.halo`, 0.62 black, 3 units wide; the hover takes it
off), and the minimise line sits on a whole row (y=5.5). The shade (`.topscrim`) is unchanged, so the macOS title
is too. **After:** over white the glyph to its outline 5.85 / 9.66 / 3.80 at 150 % and 3.69 / 6.33 / 3.86 at
100 %, to the shade 3.58 everywhere; a light grid 4.5 to 10.5, the fractal 7.2 to 12.2; the same in the three
themes (the title bar is not themed). The top of a near-black picture: mean luminance of the strip under the bar
0.0124 before and after (0.4135 over white, both).

**The subtitle (investigated; nothing to fix).** In that capture the page had the bars idle (`fgeo ... idle 1`)
while the test step `hold` drew the bar by an attribute; the lift follows the page's idle state, so it stood
down. In normal use, an in-page pointer move after the bars had gone idle (`sublog` of `FPUI_GLASS_SEQ`, once a
frame): five times paused and twice playing, `sub-pos` was at the lifted value 8 to 16 ms after the move, with
the control bar at opacity 0.01 to 0.02, its first frame or second of the fade.

**Not checked.** macOS (no Mac here: its way back takes the same frame call the fits make there), a second
monitor, a change of scale while in the mini player, 125/175/200 %.

## 65. A slider dragged with the button held sprang back at the release (macOS)

**Seen** 2026-12-02 by the owner in beta.67: the volume slider (over onboarding and over a film), the accent's own hue
and level. A click on the track and a trackpad's drag gesture kept the value; a drag with the button held went back to
the value the slider had at the press.

**Cause.** AppKit gives a mouse-up after a drag a click count of 0. Skathi's gpui takes a mouse-up with a count of 0
for a cancelled press (its Windows platform sends one when the window loses the capture, `vn_press_cancelled`), and a
cancelled press undoes what it started: a range input is put back to its value at the press with an `input` and no
`change` (sk-tree `range.rs`, `restore`), the release hits nothing, and a pointer that held the press gets a
`pointercancel` instead of a `pointerup`. **Measured** with the in-process pointer (`hptr:` of `FPUI_GLASS_SEQ`,
`FPUI_PTR_TEST=1`; `dragup` is a release with the count AppKit gives): the volume 15, 38, 62, 85 during the drag and 0
after the release, over a film and over onboarding alike; the hue 200 → 304 and back to 200. Every `type="range"` of
the page has it (the volume, the accent's two, the settings' mpv and video sliders, the context menu's picture
adjustments); the seekbar and the volume's popup are the page's own pointer code and ended their drags on the
`pointercancel`.

**Fix** in the host, `src/macos/clicks.m`: a local event monitor gives such a mouse-up a count of 1, the press's,
as Windows has it. **After:** 85 kept, a `change` at the release, the hue 304 kept. `FPUI_DRAGUP=raw` leaves the
events alone, for measuring against. Reported upstream as skathi#228.

**Fixed upstream** in Skathi 06671c4e (#244 keeps the press's count on a drag's release). Measured on that pin
with the monitor off: the volume 85 and the hue 304 kept, with a `change` and a `pointerup`. `clicks.m` and
`FPUI_DRAGUP` are gone; `hptr:dragup` still sends the release as AppKit does, for checking a later pin.

**Windows** never had it (2026-12-02, beta.68 at 150 %, the host's pointer fed in process, `hptr:` with
`FPUI_PTR_TEST=1`, press, six moves with the button held, release): the volume over a film 9 → 91 and 91 → 34, over
onboarding 0 → 91, the hue 200 → 292, the level 80 → 81 at the release, each with its `change` and `pointerup`.
Windows' release carries the press's count; the feed's `dragup` is that same release there.

## 66. The seekbar's knob moved by jerks while dragged (macOS; the cause is both systems')

**Seen** 2026-12-02 by the owner in beta.67: the knob jerky under the pointer, where version 1's was smooth.

**Measured** with `kdrag` of `FPUI_GLASS_SEQ` (`dev/seek-drag.ts`: the host's pointer pressed on the seekbar, moved
across 40 % of it in 1.5 s, a move every 8 ms, released; every painted frame, the page's handlers, `callTime` of
`host/calls.ts`), a 1080p H.264 and a 2160p HEVC film at 1280x800, 120 Hz. **Before:** a frame of the page every
8.3 ms in the median but 31 to 36 ms at the 95th percentile and up to 64 and 116 ms; the knob's step per frame up to
1.7 and 3.1 % of the bar; the pointer's handler 23 to 29 ms at the 95th percentile. 91 to 96 `mpv.command` calls in
the drag held the page's thread 523 to 548 ms in all, up to 54 ms at once, and mpv finished 1 of the 18 seeks it began.

**Cause.** The drag's previews are one seek in flight, as in version 1, and "in flight" ended when the command
returned. Version 1's command went over IPC and returned on another thread; version 2's host runs it on the page's
own thread (`mpv_command`), and mpv's core takes it only between two steps of its work: a seek sent while the last
one still decoded held the page until then, and since the command returned there, the next move sent the next seek
at once. A second, smaller cause: the 1 s resync of the mirrors, 34 reads each waiting for the same core, held the
page 22 to 77 ms once a second during the drag.

**Fix** (page, `seek.svelte.ts`, `boot.ts`): a preview is in flight until its frame is there (`playback-restart`,
or 250 ms), for the drag and the wheel's scrub; the resync waits while a seek gesture runs. The flags are as before
(`wantExact`, the release's exact seek). **After:** frames 8.2 / 8.8 ms median, 12.2 / 14.5 ms p95, 15.9 / 17.1 ms
at most; the knob's step at most 0.4 / 0.5 %; the handler 0.2 ms p95; 16 / 17 commands holding the page 12 / 0.6 ms
in all; mpv finished 15 of 16 and 17 of 17 seeks (a new frame every 96 to 129 ms in the median). A command that waits
on the page's thread is the host's way for every call; making the seek asynchronous in the host (`mpv_command_async`)
would take this away for good and is not done here.

**Windows** (2026-12-02, beta.68, `kdrag:0.2:0.6:1500:120`, 150 %, a 240 Hz display, paused): a 1080p H.264 and a
2160p HEVC film, frames 4.2 ms median, 5.9 to 6.7 ms p95, at most 7.8 to 56 ms (one long frame in the H.264 runs);
the knob's step 0.4 % p95, at most 1.5 %; the handler 0.1 to 0.2 ms p95; 29 to 31 and 11 to 12 seeks, every one
finished (a frame every 44 to 49 and 150 to 161 ms in the median); the release lands where it was let go. Lifted
60 px (the precise seek) the same, the travel scaled (0.2 → 0.6 ends at 12.7 s of 120 rather than 18).

Before this, on a Mac the release of the drag came as a `pointercancel` (entry 65), so the release's exact seek was
never sent and the frame stayed where the last preview left it.

## 67. Rows drawn as if hovered at rest: an image from a custom property in a `:hover` rule (macOS)

**Seen** 2026-12-02 while making the hover a white veil over what a control rests on («Детали 2», 15): every tab of
the settings' menu, every segment of a segmented control, at rest, was filled as if under the pointer.

**Measured** (`hptr:move` of `FPUI_GLASS_SEQ` with `FPUI_PTR_TEST=1`, pixels of the captures): with
`--veil-hover: linear-gradient(rgba(255,255,255,.1), rgba(255,255,255,.1))` and `.set-tab:hover { background-image:
var(--veil-hover) }`, a tab at rest was 47 against the menu's 24 (the veil's own value), the same with the pointer
on it; only the hover's colour of the text changed. The `:hover` rule's other declarations applied only under the
pointer.

**Avoided**, not reported upstream yet: the veil is written as the colour it makes with each rest (`--hover`,
`--press` over nothing; `--fill-hover`, `--card-hover` and their presses over a fill and a card, per theme, app.css).
After: a tab 24 at rest and 48 under the pointer, a segment 59 and 79, the close button 18 and 42.

## 68. The menus' ends: no fade, then the list cut at half its height (macOS)

**Seen** in beta.67 by the owner: in the subtitle and audio menus only an arrow at the edge, no fade.

**Cause, measured** with captures of the chapter menu (40 chapters): `MenuBody`'s mask (two layers, the list's and
the scrollbar's, stops in `calc()` of two `@property` lengths, transitioned) drew nothing. One layer with a stop
`calc(100% - 42px)` drew nothing either (the whole layer dropped). One layer in plain pixels drew, but at half the
length at 2x: a stop in px is read in device pixels, so the list faded out 190 px from the top of a 400 px list.

**Fixed** in `MenuBody`: one layer, its stops percentages of the list's height written at every measure, and the
height watched for the panel's first 30 frames (it grows as the panel opens and its rows arrive). The scrollbar
fades with the rows now, and an end comes at once rather than over 140 ms. Reported upstream as skathi#228.

## 69. The home's rail swung back, or stopped, under a quick swipe (macOS)

**Seen** in beta.67 by the owner: a quick sideways scroll over the upper part of the leftmost card sometimes swung
the rail back to the left (the left arrow appeared and went).

**Measured** with a trackpad's swipe fed in process (`hptr:swipe*` of `FPUI_GLASS_SEQ`, `ptrtest.m`
`fp_wheel_feed`: continuous scroll events at 120 a second with the fingers' and the momentum's phases, given to the
view's own `scrollWheel:`) and the rail's `scrollLeft` at every frame (`rlog`), three layouts, several runs each.
Three things of Skathi's, from its source (`sk-elements` `scrollbar.rs`, `sk-tree` `render.rs`) and the runs:
- A cancelled `wheel` makes Skathi put every scroll box under the pointer back where that event found it
  (`undo_wheel_scroll`), after the page's handler: a `scrollLeft` written by the handler is undone. The page's own
  vertical-to-sideways mapping therefore never moved anything (a vertical swipe over the rail: 0 px), and a
  handler that cancelled every event left the rail at 0 through a whole swipe.
- In a swipe across, events whose sideways part has died while the vertical one has not (a swipe not quite level)
  move a box that scrolls only sideways backwards: the rail went to 366 and back to 344.
- The rail's left arrow appears under the pointer at the first scroll in the `columns` and `classic` layouts (the
  card's upper part at its left end): the rest of the swipe went to the arrow, which is not in the box that
  scrolls, and the rail stopped at 4 px (before: `0x37 4x192` frames).

**Fixed** (`Rail.svelte`, `RailWheel` in `lib/wheel.ts`, tested): the wheel is handled on the rail, arrows
included, every event cancelled, the gesture's direction decided once (a clear event, or 40 px of travel) and held,
and what it moves written a frame later, after the engine's putting back. After: every swipe 0 → 473 (or 0 → 366)
with no step back, in all three layouts, the arrow's place included; a vertical swipe moves the page, or the rail
where the page does not scroll. The swing of the report was not reproduced as such in process; the two causes above
that produce it are gone. Reported upstream as skathi#228.

## 70. The digits' face changed nothing (macOS)

**Seen** 2026-12-02 while adding the choice of digits (Settings, Appearance; «Детали 2», 17): Inter, Golos Text and
Rubik drew Onest's digits, pixel for pixel.

**Measured** (`fonts` and `css:` of `FPUI_GLASS_SEQ`, pixel differences of 2x captures): the faces declared with
`unicode-range: U+0030-0039` stayed `unloaded` when asked for before the page's stylesheets were in (the first
paint, `shell/look.ts`), as Onest's own did before `shell/fonts.ts`; loaded, they were still not drawn by a rule on
`html[data-digits] body`, and were by the same family set on `.osc` or on the root: the page is mounted under the
root, not under `body`, so nothing inherits from `body`.

**Fixed**: the face is loaded again after mount (`main.ts`, `loadDigits`), and the stacks are on the root (and on
the windows of the page's own, `.set-win`, `.popmenu`). After: the four differ (the times' "0:11" 42, 44, 50 and 45
device px wide; the baseline the same in all four, the digits' height the same but Inter's, one device px taller).

**Windows** (2026-12-02, beta.68 at 150 %, on-screen captures): the four differ, as chosen. With Inter, Golos Text or
Rubik the whole readout, Onest's colon with it, is drawn 2 device px lower than with Onest, in the same box
(`boxes:.time` 533.3..550.0 in all four): letters and digits keep one baseline, the line drops. The subsets'
vertical metrics do not explain it (ascent 0.969 / 0.980 / 0.935 of the em against Onest's 0.970, descents
smaller). Not fixed: the engine's, to be looked at.


**After task 13** (macOS): the digits' files carry Onest's vertical metrics now (hhea, typo and win
ascent and descent, `scripts/make-faces.py`), where they had their own (win ascent 1.108 / 0.980 / 1.066
against Onest's 1.212). On a Mac nothing moved (the line boxes were the same before). On Windows the 2 px
drop may have been those metrics: not checked there.

**Task 16** (macOS; reported on both systems at beta.73: no face applied). A face chosen while its file
was not loaded yet was laid out with the next family of the stack, Onest, and stayed so until another
change: measured on the time readout (2x captures, matched against renders of each woff2), the first
explicit digits face of a run drew Onest's digits pixel for pixel, and so did Rubik's after Golos'; with
the four files loaded beforehand every choice drew its own. **Fixed** (`face.svelte.ts`): the variables
are written once the chosen files have loaded (1.5 s at most), each write in the other quote so Skathi
sees a changed declaration; after mount `loadChosenFaces` does the same for a stored choice. After: two
fresh runs, every text and digits choice drawn in its face on the readout and in the settings.
Guards: `face.test.ts` (each woff2 names the family its `@font-face` and the setting use), the
`facecheck` and `faceplate` steps of `FPUI_GLASS_SEQ`. Windows: not checked.

## 76. The way back from the mini player: the window at its shape's minimum, or the screen's size (macOS)

**Seen** in task 13's runs (the owner reported sizes not coming back). With "match the picture's shape"
on and a 2.39:1 film, the window left at 1100x460 came back at 767x320 (the minimum of that shape) now
and then; after the change below that went wrong at first, every time.

**Cause (measured, `FPUI_GLASS_WINLOG=1`).** On the way out the window's minimum went back to 480x320
before the frame: Skathi fits a window to a limit that changes, with the shape held over it, at the size
it has then, and the mini player's 487x204 grew to 767x320, racing the frame. Set right after the frame,
the bounds read at that moment were still the mini player's (the frame is the window's a moment after
the call), and the race was lost every time. Entered from fullscreen, the frame kept was read while the
way out was running, the screen's. The frame was kept in physical pixels, which a display of another
scale reads as another place and size.

**Fixed** (`window-prefs.svelte.ts`, `lib/mini-geometry.ts`, tested): the frame is set, the window
waited for until it has it (up to 20 frames), and only then the minimum; the way in waits for the way
out of fullscreen to be over (`transitionSettled`, then the window no longer fullscreen) before it reads
the frame; the frame is kept in CSS px. The mini player opens at the area it was left at, at the
picture's shape, never more than half the work area either way, never under 240x135.
**After**: six round trips with the shape held, 1320x552 every time; fullscreen, mini, back: 1100x460
at 313,202 as before fullscreen. The desktop through the window on the way back (the owner's report):
not reproduced, 0 frames in 5 runs and 20 ways back captured at 120 Hz (the app's windows only on a
grey ground; playing, paused, glass and matte, the shape held or not, the key and the corner button).

**Not checked**: a second display (the unit test covers the scale's change), Windows.

**Windows** (beta.70 at 150 %, by the page's own steps): the window's frame comes back exactly, from a
window, from fullscreen (to the frame before it) and from maximized (maximized again, then restored to the
frame before). The mini player itself grew 14x8 px at every round trip: its size was kept from the outer
size, which on Windows has the invisible border, and opened as the content's. Fixed: the content's size is
kept. The desktop through the window on the way back: not checked on Windows (the display was off).

## 75. A live resize goes by jerks (macOS)

**Seen (c4588b2, Skathi `fcc2a198`; measured, a pinch driven in process as entry 41: out to 1.4 in 3 s and back in 3 s,
`FPUI_PINCH_DRIVE`, 1080p24 testsrc, M-series 120 Hz display).** Window steps a second 45.4 and 46.4 playing, 54.4 and
55.4 paused (95th percentile interval 32-34 ms playing, 27 paused), where entry 41 had 88-90 on Nov 28. The Nov 30 build
on Skathi `6fad6815`, run the same way: 65.7 playing, 71.7 paused. The video is not what is late: a frame at a step's
new size comes 3-4 ms after the page's placement of it. The main thread, sampled (`FPUI_MAIN_SAMPLE=2:6500:5000`):
playing 41 % in a box read from script (Skathi's `geometry_js` → `sync_layout_by`, a layout and a draw of the page
inside the current frame; 52 % of samples in JavaScript), 22 % committing layers, 11-25 % gpui's query of the window
under the pointer (`windowNumberAtPoint`, every frame: skathi#229), 9 % idle; paused the same within a few points.

**Cause.** A window step on a Mac waits for the page's frame (Skathi's view presents with its transaction), so whatever
the page does per step comes off the step rate. Per step the page ran resize handlers and `ResizeObserver` callbacks
that read boxes: the control bar's fit (`Controls.svelte`), the seekbar's track, the title bar's sides
(`chrome.svelte.ts`), the bar's reach (`bars.svelte.ts`), Svelte's `bind:offsetHeight` (its observer reads
`offsetHeight`), the menus' and dialogs' fades; all of them for bars that are away for the whole resize
(`chrome.unsteady`). And 25 viewport units in the stylesheets, which Skathi recompiles at every viewport change
(skathi#230).

**Fix.**
1. Nothing measured from script during a live resize: `deferWhileResizing` (chrome.svelte.ts) puts a measurement off and
   runs it once when the resize ends, before the bars come back; where an observer still measures, it reads its entry
   (`observedSize`), and `borderHeight` (lib/dom.ts) replaces `bind:offsetHeight`. The bar's own reach keeps the
   Windows fix of entry 72 (not measured while resizing). After: 99.2, 99.3 playing; 98.2, 98.8 paused; p95 18 ms;
   no box read left in the samples (0 %), JavaScript 2 %.
2. No viewport units: `var(--win-w)` / `var(--win-h)` (lib/window-size.ts), written at each resize event but once, at
   the release, for a live resize; the settings' own window writes its own (Skathi resolved the units against the
   player's window in every window). `viewport-units.test.ts` keeps them out. The boxes of the link, catalog and
   settings sheets, the audio menu and the title at 480x320 and 1500x950: the same to the pixel before and after.
   Steps after (with the Windows merge of the same hour): 90.3, 95.2 playing; 89.2, 97.2 paused. The full restyle
   stays at 21-25 % of the main thread: Skathi restyles the whole page at every change of the viewport whatever the
   sheets use (`set_env` marks the tree dirty, `FullReason::Env`); only the recompile of the units is gone.
3. Through a live resize (an edge or a pinch) a film that fills the window is sized by the system: the video's view
   gets an autoresizing mask (as `freeze` gives it for fullscreen) and the drawable is asked for at the view's size
   from its frame-change notification, in the window's own step (child.rs `live_follow`); Skathi's placement, a page
   frame later, keeps the layer's other properties only. The mini player (the page says so, `windowPictureFollows`)
   and onboarding's laid-out picture keep the placement. `FPUI_LIVE_FOLLOW=0` is the old path. After: 84-96 steps
   playing (9 runs), 89, 97 paused; a frame of a step's size 4.5-5.2 ms after the step against 6.7-7.4 ms (counted
   from the window's step, not the placement). 55 window captures during a pinch with it and 54 without: no
   see-through pixel inside the window's edge in either; after the release the picture is the window's size and shape.

**Since** (entry 97): the drawable is no longer asked for at every step, only once the view is 1 % off it, and at
the view's exact size when the steps stop and at the release; the view itself still follows the window at every step.

**Left.** Skathi's: the full restyle per viewport change (above), the hovered-window query (skathi#229), and a window
step that waits for the page's frame. A frame of the step's own size does not always come before the next step at
~95 steps a second (38-70 % of steps go with the previous size's frame, stretched by under 1 %). One run of 18 with
the follow path stopped presenting, page and video, 240 ms after the release, until the run was ended; not seen again
in 17 runs (8 of them sampling the main thread after the release). The seekbar's knob during playback with the bar up:
69 moves for 37 position reports in 1.5 s, steps of 1 device px (entry 73's glide). Not checked: an edge dragged by
the pointer (no synthetic input), Windows.

## 77. A right click flashes the pointing hand as the menu opens (macOS)

**Reported.** On a right click the cursor turns for an instant into the pointing hand, as over something
clickable, and back to the arrow while the context menu appears.

**Measured** (in process: the pointer fed with `hptr:move` of `FPUI_GLASS_SEQ` and `FPUI_PTR_TEST=1`, the menu
opened with `ctx:0.5:0.5` at the same point, a scratch build of the pinned Skathi whose gpui printed every cursor
it resolved and the window it chose). Every run with the menu in windows of its own:

```
[glass] seq ctx:0.5:0.5 t=3806.6
[gpui-cursor] window WindowId(1v1) active true resolves PointingHand at Point { x: 550px, y: 230px }
[gpui-cursor] style PointingHand hovered #<menu panel> nonactivating false key #-1 main #<player>
[gpui-cursor] window WindowId(1v1) active true resolves Arrow at Point { x: 550px, y: 230px }   (~5 ms later)
[ptr] rects t=3859.2 GPUIPanel#<menu panel> cursor arrow
```

The hand is resolved by the player's window, once, in the frame drawn as the level is created, before the level
is shown in its own window; the page's own hit test at that point finds only the picture (`auto`). The level's
rows say `cursor: pointer` (`.menu-item`), and in that one frame Skathi lays the level out in the player's window
and takes its rows' cursor where the pointer is (the engine asks every painted box, entry on the modal cursor in
app.css). The menu's own window never resolves a cursor at all (it is a `GPUIPanel`, not the nonactivating kind
gpui's hovered-window branch looks for), so a row's hand was never shown inside it either.

**Fixed.** `PopupContextMenu.svelte`: `.popmenu` and everything in it say `default`. Nothing changes inside the
menu (its window takes no cursor of its own); the frame in the player's window has nothing to take. Before: the
hand in 3 runs of 3 (the menu inside the window, `FPUI_GLASS_MENU=window`: 0 of 2, it opens with its plain corner
at the pointer). After: 0 of 3, and 0 over the start screen.

**Not checked.** A real right click and the system cursor on screen (no synthetic input); the order of AppKit's
own cursor update against these frames; Windows, where the menu stays inside the window.

## 78. The way out of the mini player: the picture in its corner, black around it (Windows)

**Seen** on beta.70 at 3840x2160, 240 Hz, 150 % (recorded from the screen). The owner reported that the window
"shows transparent first". At every way out of the mini player the window took its full size in one desktop
frame, and the picture stayed at the mini player's size in the top-left corner, with the black backstop around
it. This lasted 42-50 ms by the corner button, 13-30 ms by `P`, and up to 92 ms from a maximized window. The
way in had the opposite fault for 12-21 ms: a picture of the old size, cut by the smaller window. The desktop
never showed through.

**Cause** (**measured**, `FPUI_FS_LOG`). The window's size changes in one step (`setBounds`, then
`SetWindowPos`). The video's box followed the window only through Skathi's placement, which comes with the page's
frame laid out at the new size. That placement reached the host 7-8 ms after the window's size changed, on every
way out. The host does not commit it on Skathi's UI thread: Skathi commits it once it has presented that page
frame (KNOWN-ISSUES 3), and that took 17-50 ms. The button is slower than the key because the pointer is over
the window. The first page frame at the new size then has the controls in it, and the mini player's own
controls from the previous frame stay up until it is presented.

**Fixed** (`windows/mpv.rs` `size_jump`/`jump_to`, `windows/sys.rs`). A one-step size change outside a sizing
loop is handled like a step of a live resize (`size_loop`). This covers the mini player's way in and out, a
maximize or restore, and a fit. When the video's box is the whole client area, the host waits for the
compositor's frame in WM_WINDOWPOSCHANGING. Then, in WM_WINDOWPOSCHANGED, it makes the box the new client area
and commits it together with the window's rect. The swap chain keeps its size until the box has kept its own
for `SETTLE`, and until then the picture it has is scaled to where mpv will draw it (`fit`). A placement of
Skathi's of another size is put aside until it agrees, or for three page frames or 400 ms (`jump_settled`).
None of this applies while a fullscreen change, a laid-out picture or a minimized window has the box.
`FPUI_SIZE_JUMP=0` restores the old path.

**After** (recorded from the screen, the same matrix: matte and glass, playing and paused, from a normal
window, and two runs from a maximized one; 10 round trips each, half by the corner button and half by `P`).
Before: 59 of 60 ways out and 57 of 60 ways in had frames like these. After: 0 of 60 and 0 of 60. A frame
counts when the box is at least 5 % black, the first colour bar is off a sixth of the box by more than 12 %,
or the backdrop shows through. The picture is a little soft until the chain's first frame at the new size,
120 ms later.

**Left.** By the corner button, the mini player's controls from the page's last frame stay at mini scale in the
window's top-left corner for 41-55 ms, the same before and after. That is Skathi presenting the page's first
frame at the new size, and the full-size picture is now under them (fixed since: entry 80). **Not checked**: macOS. The Mac host has
no such hook: `live_follow` covers a live resize only and is off for the mini player. Entry 76 counted no
desktop there, but did not look for a picture of the old size.

**macOS** (checked 2026-12-03 on b5f020f, a 120 Hz display; nothing to fix). The Mac has no
one-step resize here: Skathi makes an always-on-top window a panel of its own (`GPUIWorkspacePanel`), and the
page's content view, the video's view with it, moves between the two windows (`attach #n` in the layer's log).
The main window is resized while it is ordered out and comes back already at its size. **Measured**: the app's
windows recorded at 120 Hz on an orange ground (ScreenCaptureKit, the app's windows only), a SMPTE-bars film,
the same counting as above (5 % black on a band through the picture, the first bar off a sixth of the box by
more than 12 %, or the ground through the window). Nine runs: glass and matte, playing and paused, from a
normal and from a zoomed window, half the ways out by the corner button (`hptr`, in process) and half by `P`.
54 ways out and 52 ways in: **0 frames** with a mini-sized picture in the full window, an old picture cut by
the mini player, black, or the desktop. The first frame of the full window has the picture at its size. The
page, not the picture: on the way in the main window's closing animation shows the mini player's controls
laid out at the full size for 42-67 ms (13 of 17 ways in that were measured for it, rarely from a zoomed
window). On the way out, they were laid out at the full size once in 18, for 25 ms (paused, by the key). They
never stayed at mini scale in a corner. Not checked: a second display, the hidden desktop (there is one
desktop on the test Mac, so the runs were on the visible one), a real pointer.

## 80. The mini player's way in slides into its corner; its controls or a closed menu hang at the old scale on the way out (Windows)

**Seen** by the owner on beta.71 (3840x2160, 240 Hz, 150 %), and recorded from the screen. **Way in**: the mini
player appeared a little right of and below its corner, then slid into it. Every way in, 159-237 ms. **Way out**:
the mini player's own controls (by the corner button), or the context menu that had just been closed (by its
"Mini player" row), stayed at mini scale in the top-left corner of the full window for 25-91 ms, 28 of 40 ways
out from a window, 14 of 20 to a maximized one. By the key, with the controls already hidden, nothing showed.

**Cause, way in** (measured, `FPUI_GLASS_WINLOG`). Two changes and a glide: `setSize` left the mini player at
the old window's top-left corner for a frame or more, `setPosition` put it at the corner counted by its content
size, and the frame's invisible resize border (11 px each side at 150 %) put it 22x11 px off the place the edge
snap rests a window at, counted by the frame. The move started the snap, whose 190 ms glide was the slide.
**Cause, way out.** Skathi's swap chain holds the page's last frame, laid out at the old size, until it presents
one at the new size, and the compositor shows it from the window's corner over the full-size picture. A menu
closed by its row is gone from the page but not yet from that frame.

**Fixed.** Way in (`window-prefs.svelte.ts`, Windows only; tested): the frame in one change
(`windowFrameGlide` at `ms: 0`), by its outer size, at the snap's resting place; the snap then has nothing to do.
Way out and any one-step change of a third or more in area (`windows/mpv.rs`, `Cover`): from the change's own
commit until Skathi presents the page at the new size, a second, topmost composition target on the window, from
Skathi's own device, shows the picture on the backstop's black over the page, i.e. the window as the page shows
it with nothing drawn. The placement of that first full-size frame takes it away, so Skathi's commit after the
present ends it in the same composition frame; otherwise the hold of entry 78 (three page frames or 400 ms).
Glide steps are smaller and keep the page. `FPUI_JUMP_COVER=0` leaves it out.

**After** (the same recording, 12 runs: matte and glass, playing and paused, from a window and to a maximized
one, 10 round trips each; in by `P` and by the menu, out by the button, `P` and the menu): ways in at a wrong
place or sliding 60 of 60 before, 0 of 60 after. Ways out with the old page at mini scale 42 of 60 before, 1
of 60 after: one desktop frame (9 ms) of the closed menu, to a maximized window. No black and no desktop
through the window after (before, the closed menu's frame read as 5 % black or more on 12 ways out). **Left**: that frame; the mini player's controls still come up by
themselves after the way in (the page's to change). **Not checked**: macOS (the cover is the Windows host's),
a second display.
## 79. The mini player's way in and out: controls up on entering, a mini-sized window at another place on the way out (macOS; the controls on both systems)

**Seen** (the owner, beta.71). (A) The mini player opened with its controls up: on a Mac at once, from
the click or key that opened it; on Windows the picture first and the controls a moment later, without
the pointer over it. (B) On a Mac, leaving by the corner button, the window jumped at the mini player's
size to another place and then grew to its full size; by the menu it went to the same wrong place at
once at full size; either way the window did not come back where and as large as it was. (C) On Windows
the mini player first landed a little right and down of its place and slid into it.

**Cause** (measured: the app's windows at 120 Hz on an orange ground, ScreenCaptureKit, a flat-colour film,
in-process steps; `FPUI_GLASS_WINLOG`). On a Mac an always-on-top window over other apps' Spaces is a
panel of Skathi's, and switching to it or back moves the page into the other window, which takes the frame
the first one has at that moment. The way out swapped first (`floatOverFullscreen(false)` before the frame),
so the full window was ordered in at the mini player's size and place, where AppKit is free to move it
(captured: a mini player partly off the screen's edge came back on it, 28 px to the left, for 50 ms, then
grew), and only then got its frame. The way in swapped at the full size, and the main window went with
the mini player's controls laid out over the whole of it for 25-83 ms (11 of 20 ways in). Every limit
change (the shape's hold, the minimum) is fitted by Skathi to the window as it is at that moment, and the
way in set the size and the position as two calls, with a pixel of the shape's rounding that the edge
snap then corrected with a glide. The controls: nothing sent them away on the way in, and the click or
key that opened the mini player had raised them for the hide delay. A snap of the mini player could run
during the way out and take the full window for it (not seen in a run, closed anyway).

**Fixed** (`window-prefs.svelte.ts` `toggleMini`, `chrome.svelte.ts` `miniUi`, `host/popup-menu.ts`
`popupClosedAgo`; tests in `window-prefs.test.ts`). Both ways are one order: the shape's hold let go and
(on the way in) the minimum lowered, at the size the window has; the frame in one call
(`windowFrameGlide`, no animation) with the mode's layout (`mini.on`) in the same turn; the level and the
Spaces only once the page's viewport has the new size (the window's bounds answer the size asked for at
once, before the window has it); then the window's minimum, and the shape held again after the way has
ended (`leaving`). The mini player opens at the picture's shape exactly when that is held, so holding it
again fits nothing. From the context menu the order is the other way round: a menu's window that has
just closed holds the window it belonged to, which then showed no change of its own frame for 400 ms
(measured, with the frame long since set), while a window ordered in shows at once. No snap runs while
a way runs, and a second press during one is the same press. The controls go away instantly as the way
in begins and come with the next thing the viewer does over the mini player (a pointer move, a key), not
with the focus or pointer reports the window's change makes (400 ms after it ends); a viewer who set
them never to hide keeps them. The way out shows the full window's controls from its first frame, and
the mini player's go with its layout; nothing fades across the change (`--chrome-fade` 0 for it).

**After**, the same four runs before and after (all ways glass and playing, the mini player moved to five
places and left by each way on matte, made larger past the screen's edge, all ways paused; ways in by the
key and the menu, ways out by the corner button, the menu and the key): ways in 20 and 20, a stray frame
(the mini layout over the full window) 11 before, 0 after; ways out 19 and 19, a window at an interim
place or size 1 before (off the edge), 0 after; the frame restored to the pixel in all; controls up in the
mini player's first second 20 of 20 before, 0 of 20 after. In development runs a 58 ms shadow of the old
frame was seen once in about 25 ways out (glass, from the top edge, by the menu), not in the final runs.

**Not checked**: a real pointer (the corner button is pressed through the host's pointer path), another
Space and a second display, Windows (the page's part is shared: the order of the calls, one `setBounds`
on the way in instead of `setSize` and `setPosition`, the controls).

## 72. A live resize on Windows: where a step goes (measured again after beta.71)

**Seen** (the owner, beta.71): the jerks are smaller than before and the resize still looks poor.

**Method.** 3840x2160 at 150 %, 240 Hz; a 1600x900 window; the host's stand-in sizing loop (`FPUI_RZ_DRIVE`, a step
every 8 ms, nothing else on the machine building) with `FPUI_RZ_LOG`, the engine's own counters (`SK_PERF`) and,
for the engine's part, timers in a local Skathi build; then the same loop recorded from the screen at 240 Hz (the
window over an orange ground; a step is visible when the window's box changes size). The bars are away for the
whole drag (`resizing`).

**Where a film's step goes** (playing, 30 ms a step, 33 a second): the page's frame at the new size 21 ms (one to
three frames a step), `WM_WINDOWPOSCHANGING` 5 ms (our compositor wait 2.5-3, the engine's growth frame), the
size messages 2.6. Of the page's frame, the engine's drawing (record, present) is 0.3 ms; the rest is the
script and the restyle. Swap chain: `ResizeBuffers` 2.5 ms a step, its GPU wait 0.04 ms. Paused: the same.

**The cause on our side: the glass bar's rule** (`shell/glass-content.ts`). On Windows it is written again at every
resize event (`QUIET_MS` is 0 there, 100 on macOS), and every stylesheet written makes Skathi compile all of
them again. Held during the resize as on macOS (one line, measured locally, not changed here: the page is not
this host's): film playing 30.7 -> 14.6 ms a step, paused 28.6 -> 15.6, settings open 45 -> 26. On the screen:
34 -> 63 visible steps a second playing (interval p90 41 -> 25 ms), 35 -> 64 paused (38 -> 21), 22 -> 38 with
the settings open. The film's picture followed the window in every step in every run (0 of 80 steps with a
picture of another size or a band: the host places it from the window's own messages, `size_loop`).

**The engine's part** (Skathi `fcc2a198`, prototypes in a local build, all off by default):

| Step, ms (visible steps a second on the screen) | as shipped | rule held | + no full restyle on a size change + spare swap chain |
|---|---|---|---|
| film, playing | 30.7 (34) | 14.6 (63) | 8.5 (98) |
| home | 23.8 (40-45) | the same | 12.3 (75) |
| onboarding | 50 (20) | 47 (22) | 33 (33) |
| settings open over a film | 45 (22) | 26 (38) | - |

Skathi marks the whole tree for a cascade at every change of the window's environment, its size included
(`sk_tree::set_env`): about 1000 nodes and 9-14 ms a step on the home screen. A spare swap chain (the monitor's
size through the loop, `SetSourceSize` per step) removes the 2.5 ms of `ResizeBuffers`. Onboarding also makes 7
offscreen targets again at every step (2.3 ms).

**Tried in the host and not kept**: page paints at most every 16 or 33 ms during the drag (36-37 a second on the
screen, the steps uneven), the compositor wait left out after an engine frame (the desktop through the window in
1-4 frames a run), the glass's picture not handed over during the loop (no difference).

**Seen again** (the owner, beta.74): after a drag of the mini player's top-left corner, the mini player's resize
and then the full window's were both very jerky, and better after the player was started again. **Not
reproduced** in process (task 17, the display asleep, so the host's numbers only): the stand-in loop on the
top-left corner (`edge=tl`, a step every 4 ms) before the mini player, in it, and after leaving it, in one run;
again after the context menu opened and closed, and after eight ways in and out. Every drive after
the first took 16.4-21 ms a step (p50) with 2.1-2.4 video presents a step, in the mini player and after it
alike; private memory stayed 710-835 MB and the handles 1310-1324. The morph's flags (`BUSY`, `WITHHELD`,
`GIVEN_UP`) are cleared at the end of every way and `resizing` is said false on every `WM_EXITSIZEMOVE`. **Not
checked**: a drag by the real pointer through the page's corner strip (`startResizeDragging`), what reaches the
screen.

## 81. The context menu's end rows rounder than its corner (Windows)

**Reported** on beta.72 (the menu in windows of its own since 7211c87): the rows at the menu's top and bottom
are rounder than the menu's corner; on macOS they are concentric.

**Measured** at 3840x2160, 150 % (desktop captures of our own windows, `FPUI_GLASS_MENU_SEQ`; the radius from the
area each corner cuts from the window's rectangle against the plate and the background next to it): a level's
window has DWM's round corner (`DWMWA_WINDOW_CORNER_PREFERENCE` reads 2, Skathi's `corner` default "round"),
12.04, 12.18, 12.41 and 12.54 device px on the top level's four corners and 12.13 on a submenu's (the other
three over the parent, low contrast, 12.8-13.4), so 8 CSS px: the system's 8px, scaled. The rows stand 5px in
(7 device px), and the end rows took the macOS corner's 16px less that, 11px.

**Fixed.** `.popmenu.win { --menu-r: 8px }` (app.css, the class from `PopupContextMenu.svelte` on Windows): the
ends take 3px, the floor the rule already had. The rows between keep the rows' own radius, as on macOS (task 13).
The menu inside the window (`.ctxmenu`, the fallback) draws its own corner and was concentric already.

**Revised** (the owner, beta.74: end rows of 3px beside middle rows of 8px read as two shapes). A level's corner
large enough for every row to keep 8px (13 CSS px, 19.5 device px at 150 %) is not available on Windows: DWM's
corner preference has round (8px), small (4px) and none, nothing larger. A shape of our own would be a window
region, whose edge is not antialiased and for which DWM draws neither its round corner nor its shadow, or a
transparent window with our own plate, behind which the acrylic still fills the whole rectangle (glass) and
whose shadow would need room the level does not have. So on Windows every row of a level and of a submenu takes
the ends' 3px on all four corners (`html:root .popmenu.win :is(.menu-item, .adj-row)`, app.css); macOS keeps
the concentric ends. **Not checked**: captures of the result (the display was asleep through the task).

## 82. A submenu stays at the old row while the pointer rests on the next one (both systems)

**Reported** on beta.72: with "Frame" open, the pointer on the near edge of "File" lights "File" but "Frame"'s
submenu stays; it switches only when the pointer goes on to about the row's middle.

**Cause** (Skathi fcc2a198, `crates/sk-tree/src/context_menu/aim.rs`, the same on master): while a submenu is out,
a move onto another row is first asked whether it is on the way to the submenu: a wedge from where the pointer
crossed the trigger row (its leftmost point within 32px) to the submenu's near edge, its top and bottom 4px
outside the submenu's plus 3px. Inside it the row is lit by the page's `:hover` but not made the active one, and
the submenu stays. The wedge has no time in it: a pointer that stops inside it holds the old submenu for as long
as it rests. Near the submenu's side the wedge reaches about 12px above the trigger row (a third of a row) and to
the submenu's bottom below it, so a short step onto a neighbour, the usual way, lands in it.

**Measured** (in process: `hover`/`glide` of `FPUI_GLASS_MENU_SEQ` give the engine its mouseover and mousemove at
points of the rows, the state logged with `levels`). Frame's submenu out, the pointer from 60 % to 95 % of Frame's
width, then up onto File at 90 % of its height: with the change off (`FPUI_MENU_AIM=nodwell`) Frame's stayed for
the whole 2.5 s of rest, and went to File only after a move up to 75 % of File's height; with it on, Frame's
120 ms after the step, File's 290 ms after. A diagonal across Playback to the submenu's side that then leaves the
level kept Frame's in both. A straight vertical step switches at once either way (the wedge excludes its apex's x).

**Fixed on our side.** `PopupContextMenu.svelte`: a pointer that rests on another row of the top level for 200 ms
(`popupAim.dwell`, host/popup-menu.ts) takes the submenu there: that row's submenu opens, or for a plain row the
submenu closes and the engine gets the same move again to mark the row. A move restarts the wait; leaving the level
for the submenu's window drops it. The menu inside the window opens a submenu on entering its row and has no wedge.

**Not checked.** A real pointer (no synthetic input), and macOS on screen (the code is the same there).

**Replaced** by the aim of 87: the rest is no longer needed for a step onto a neighbour.

## 83. The mini player's way in and out by stages, past the screen's edge; the fit to a film's shape by jerks (macOS; the page's part on both systems)

**Seen** by the owner on beta.72 with a real pointer. (1) The mini player landed with three quarters of it past
the screen's right edge, and went to its corner only after a drag. (2) Every way out went by stages: the picture
squeezed in the mini player, then a window of the wrong shape (upright, for a 2.39:1 series) with a mini-sized
picture and black above and below, then the picture stretched, then the right frame. (3) Crop Auto in the mini
player re-formed it from its top-left corner (on Windows past the screen's edge), and the first way out after it
came back with bars and then fitted the shape over 240 ms. (4) Opening a film from the start screen, the window's
glide to the film's shape went by jerks.

**Not reproduced in process** (1, 2): in-process steps, test windows that never take focus, isolated data; four
runs at 120 Hz of the app's windows on an orange ground (a 2.39:1 film; a window moved and resized; the mini
player moved and past the edge; Crop Auto; ways by the key, the corner button through the host's pointer path and
the menu) showed none of it on beta.72. What the old way left room for: the frame asked for was worked out from
the page's screen, scale and viewport (`window.innerWidth` is the page's painted root, which lags a change of
size, and the frame's "chrome" was read as outer minus that), set through Skathi's queue, and the page was laid
out at the other mode in the same turn while the panel swapped around it. (3) and (4) reproduced: the mini player
kept its top-left corner (212x124 to 212x93, out of its corner), the way out came back at 16:9 with bars and then
glided; the fit glide stepped 14-44 times a second with holds up to 129 ms, and the window was black meanwhile.

**Changed** (`morph.{m,rs}`, `child.rs` `window`; `host/window.ts` `windowMorph`; `window-prefs.svelte.ts`;
`mini-geometry.ts` `insideArea`, `miniAtShape`, tested). On a Mac the way in and out, the mini player's change of
shape and the fit to a picture's shape are one animated change of the frame by the host: a CADisplayLink steps
`setFrame:` once per display frame (220 ms in and out, 180 ms a change of shape, 240 ms a fit; cubic ease in and
out; at once under reduced motion), with mpv's last drawable held and scaled with the window (`freeze`: filling
on the way in and for a change of shape, so the bars of the window it leaves are cropped and never the picture;
fitting on the way out, mpv drawing at the end size from the start) and the page's views hidden and kept at
their size until the end (sized with each step, they laid the page out at every step and held the steps 10-65 ms
apart). The target is clamped in AppKit's own coordinates into the visible frame of its screen, and the mini
player's corner is found from the visible frame of the screen the window is on. The page flips the mode once the
picture is held, so the layout of the other mode is first seen at the end; a swap of Skathi's panel that lands
during a way is followed to the window it moved to, and a way from the menu waits two page frames for the swap.
On both systems: no frame read as outer minus the viewport on a Mac; the way in ends with the mini player moved
whole into the work area (`keepMiniInside`, the path without the host's way); a new shape in the mini player is one
frame at the same area in the corner it is in, inside the work area (`reformMini`), the old hold let go first; the
way out after a shape changed goes to the frame the fit would give (`backAtShape`) and is marked fitted.

**After** (the same runs on the same build): every frame of every way in and out, change of shape and fit had the
picture at 2.39:1 within 1 % (the picture's box measured per captured frame), no window at an interim shape or
place, no black; the mini player stayed in its corner through Crop Auto, and the way out after it went straight to
the 2.39:1 frame. Steps 8-9 ms apart with a few of 15-29 ms (was 10-65 ms with the page sized per step). Captures:
redesign-build shots `t15-mini-mac2/`. **Left**: removing a crop in a full window showed the picture 4-7 % off its
shape for two frames at the start of the fit (the drawable of the crop before, stretched until the hold).
**Not checked**: a real pointer and a focused window, a second display, another Space; Windows (since: entry 84) (`windowMorph`
answers null there and the page takes the old path with the guards above).

**Windows needs, for the same** (a host function `miniMorph(x, y, w, h, corner, pad, ms, grow)` and
`miniMorphBusy()` in CSS px of the virtual screen, which `host/window.ts` already calls when present): steps of
`SetWindowPos` (frame and size in one call, `SWP_NOZORDER | SWP_NOACTIVATE`, no `SWP_NOCOPYBITS` games) once per
vsync from the host's own timer (`DwmFlush` or the compositor's clock), eased by the time each step is presented,
outside any sizing loop; for each step the video's box made the client area and committed with the window's rect
as `size_jump` does (entry 78), with the swap chain kept at its size and its picture scaled to the box (`fit`),
filling on the way in and for a change of shape, fitting on the way out; the page's composition target hidden or
covered for the length of it (entry 80's `Cover`) and Skathi's placements put aside until the end, then one
placement and one present at the end size; the target clamped into the work area of the monitor it lands on
(by the outer frame, invisible border included, as the snap counts it). To check: steps per second against the
display's rate, the picture's aspect per frame, no page frame at an interim size, no frame of the old mini layout.

## 84. The mini player's way in and out, its change of shape and the fit to a film's shape, animated by the Windows host

**Seen**: entry 83 made these one animated change of the frame on a Mac and left Windows on the old path: the way in
and out a jump of the frame in one step (entries 78 and 80 made that step clean, not smooth), and the fit to a new
film's shape Skathi's glide from the page's own frames. **Measured before** (beta.72, 3840x2160, 240 Hz, 150 %, the
app's windows recorded at 240 Hz over an orange ground of ours, a blue 2.39:1 film with a moving square, in-process
steps): the way in and out 1-2 desktop frames; the fit 54-64 steps a second, with frames of the whole box black
and the page's controls drawn in 19-23 frames of each glide.

**Changed** (`windows/morph.rs`, `mpv.rs` `morph_begin`/`morph_end`, `sys.rs`, `app.rs` `mini_morph`). The host now
answers `miniMorph`/`miniMorphBusy`, so the page's `windowMorph` takes the same path as on a Mac (way in 220 ms, out
220, the mini player's change of shape 180, a fit 240; cubic ease in and out). A thread of ours waits for the
compositor's frame (`DwmFlush`) and sends one `SetWindowPos` (frame and size in one call), eased by the time the step
will be shown. In WM_WINDOWPOSCHANGED the video's box is made the new client area and committed with the window's rect
(entry 78's `jump_to`), and the chain's picture is placed where mpv will draw it in that box (`fit`), so it keeps its
shape every frame. Entry 80's cover is up over the page from the start of a way to the page's first frame at the end
size; Skathi's placements are put aside meanwhile. The engine's WM_SIZE is kept from it until the end (`WITHHELD`),
so the page is laid out once, at the frame it is for, and not at every step. The way out first makes the chain at the
end size (9-32 ms, measured), before the first step: made while the steps ran, it stopped them for 29-50 ms. The
target is the outer frame, kept whole inside the work area of its monitor (`corner`: the work area's bottom right,
`pad` in). A size change that is not a step of ours (the page's, the system's) gives the way up where it is, and the
engine hears of it. Not taken (the page's old path): a route other than the video layer, a box that is not the whole
client area, a fullscreen change, a laid-out picture, a minimized or maximized window, `FPUI_MORPH=0`.

Page, both systems (`window-prefs.svelte.ts` `reformMini`): the mini player's new shape is the content's, the frame
gets the invisible border back. Worked out on the frame, the content came out 2-3 px off the shape on Windows, and
the shape's hold then trimmed the window and the snap moved it after the way had landed.

**After** (the same recording, one build): 4 runs (matte and glass, playing and paused), 22 ways in and out by the
key, the corner button (the host's pointer path) and the popup menu (`menu-drive.ts`): the picture at 2.39:1 within
1.2 % in every frame, no frame with black, the desktop, or the page's controls, no frame of the old mini layout;
140-212 steps a second on screen (was one step), the stepping thread's own steps 4.2 ms apart with a few of 8-13.
The fit: 122-168 steps a second, no black frame beyond the new film's bars before the way, no controls. Crop Auto in
the mini player: one 180 ms change in its corner, the picture at its shape every frame, nothing moved after it; the
first way out after it straight to a 2.39:1 frame. Steps waiting in WM_WINDOWPOSCHANGING instead
(`FPUI_MORPH_SYNC=handler`): 98-145 a second, the window's thread being busy with the page's frames when a step came. **Left**: the
first 20 ms or so of a way move by less than a pixel a frame (the curve's start), and on the way out by the button the
controls go 30-50 ms before the window moves (the chain at the end size). **Not checked**: a real pointer and a
focused window, a second display or another DPI on the way, the way while the taskbar is shown over the corner (here
the work area is the whole screen and the taskbar draws over a window that is not on top).

## 85. Leaving the mini player by its button or the menu: an upright window at the menu's place, then past the edge; the jump before the way in; the steps; the resize cursor (macOS)

**Seen** by the owner on beta.73 with a real pointer, by the corner button or the menu, never the key. (1) Leaving: the
window jumped to an upright rectangle near the screen's right edge and then grew to the right, past the edge. (2)
Entering by the menu from a window partly past an edge: a jump onto the screen first. (3) Less smooth than on Windows.
(4) The resize cursor at the mini player's edges only once it had been clicked.

**Found** with clicks posted to the application's own queue (`hptr:pdown|pup[:popup:]`, ptrtest.m `fp_post`: the way
a real click takes after the window server, through `-[NSApplication sendEvent:]` and the window's `sendEvent:`) and
every frame change logged with its caller (`FPUI_FRAMELOG=1`). (1) Not the button: the way IN by the menu. The click
on the menu's row is handled in the menu window's commit, and Skathi's `appWindow.getBounds()` is a snapshot of the
window being committed (`window_app.rs` `refresh`, `window.rs` `snapshot`; on Windows it is `GetWindowRect` of the
main window, so not there). `enterMini` read it in that turn and kept the menu's frame as the one to go back to:
`window_morph {"x":1838,"y":912,"width":512,"height":790}` on the way out, the menu's `919,266 256x395` points; the
shape's fit then grew it. Every way out after a way in by the menu went there, by the button, the menu or the key.
(2) `sync_panel` orders Skathi's panel in, and AppKit constrains it: `CONSTRAIN {{1400, 265}, {1318, 552}} -> {{410,
265}, ...} via _overrideDefeatingConstrainFrameRect < _reallyDoOrderWindow < sync_panel`. (3) A step costs 1-2 ms;
the holds are the main thread elsewhere (`FPUI_STALLDUMP=1`): the page's restyle of the whole tree after its mode
flips (`restyle_all`, 45 and 25 ms), a stylesheet set mid-way; with the clock alone each hold was followed by a jump.
After a click on the menu's row the way in stood still 520-558 ms and landed in one step (4 runs of 5). (4) AppKit's
resize cursor is the frame view's tracking areas, `NSTrackingActiveInActiveApp` (options 0x4042): an inactive
application's panel shows none.

**Changed.** (1) `host/window.ts` `ownBounds`: on a Mac the page's `outerSize`/`outerPosition` (and the glide's chrome)
read the frame of the window the picture is in from the host (`windowFrame`, morph.m `fpui_window_frame`). (2) morph.m
`fp_constrain`: Skathi's panel takes the frame it is ordered in at (the mini player keeps itself inside the work area).
(3) morph.m: the first step waits for three display link frames on time (150 ms at most), so the restyle lands
while the window stands; a late step moves the curve one frame on and the clock back (120 ms at most).
`FPUI_MORPH_SETTLE=0`, `FPUI_MORPH_STRETCH=0` measure against. (4) edges.m: an always-active tracking area on the
panel's frame view asks AppKit's own `_isInResizeRegion:` and sets the edge's or corner's cursor while the application
is inactive, keeping GPUI's arrow from replacing it there.

**After**: the way out after a way in by the menu goes to the frame kept (`{206, 309} 1318x552`), by the button and the
menu, the picture at 2.39:1 in every captured frame that moves; the way in by the menu from `x 1400` starts there.
Steps: 25-29 a way (one per frame at 120 Hz) against 14-25, none of the 5 ways in by a posted menu click since stood still; the window holds
45-150 ms before the first step. The edge probe (`hptr:edge:at=`) answers AppKit's band, 3 pt out to 2-3 pt in, corners
18 pt. **Left**: on screen 15-28 distinct boxes a way (the window server shows fewer than the steps); each step leaves
another resize tracking area on the frame view (about 20 a way, AppKit's); a posted press on the panel activated the
application (given back at once in the tests). **Not checked**: the cursor seen on screen (no real pointer), a second
display, Windows (unchanged: `windowFrame` absent there).

## 86. After leaving the mini player the keys go to another application (macOS); the chapter title in the mini player's held preview cut short (both systems)

**Seen** by the owner on beta.74 with a real pointer. (1) The mini player entered, another application's window
focused, the mini player clicked, then the key that leaves it: the window had no focus afterwards, and the next
keys went to the other application. (2) Dragging the mini player's seekbar, the chapter's title in the preview
ended in an ellipsis long before the line had to.

**Cause.** (1) The mini player is Skathi's panel, which is nonactivating: a click on it gives it the keyboard
without making the application the active one. Skathi's swap back to the player's own window (gpui_macos
`sync_panel`) calls `makeKeyWindow` on an ordinary window of an application that is not active, which gets no
keys from the window server. Measured in process (`FPUI_FS_TEST` `panelkey`, the panel made key as such a click
leaves it, then `pkey:35`, P posted to the application's queue): after the way out no key window and the
application not active, and the next P went nowhere; the same after the way out by the corner button and by the
menu (clicks posted to the application's queue after `yield`, another application active). (2) Not the hidden
duration: the preview's box stood at `left: x`, and an absolute box is at most as wide as its container is to
the right of `x`, so the title was cut at half the bar in the middle and to nothing near the right end; the
position's clamp reads the cut width and let it stay there.

**Fixed.** (1) `fullscreen.m` `fpui_player_keys` (`playerKeys`, `host/window.ts` `windowPlayerKeys`, called from
`toggleMini`): as a way begins, whether the application is active, whether a window of ours is key, and whether
the viewer pressed a key or a button in a window of ours in the last second (a local event monitor); once the
way's swap has landed, the window the player is in now is made key, and when the application was active or that
press started the way it is ordered front and the application activated again. A way started by anything else
while another application is active (a media key that ends the last file, the file closing) takes nothing from
it. A settings window that has the keyboard keeps it. `FPUI_PLAYER_KEYS=0` leaves it out; a test run
(`SK_WINDOW_FOCUS=never`) has it only with `FPUI_PLAYER_KEYS=1`. (2) `SeekBar.svelte`: in the mini player the
preview's box is the bar's whole width, moved by the pointer's offset from the middle, and the held line is the
bar's width less 6 px at each end.

**After.** (1) Our application active at the start, 8 ways (in by the key and the menu, out by the key, the
corner button and the menu): the player's window key and the application active after every one, the next P
reached the page every time (also before the fix: the bug needs the other application). Another application
active and the mini player pressed: out by the key, the button and the menu, before no key window and the next
P lost (3 of 3), after the player's window key, the application active, the next P reached the page (3 of 3);
a way out not started by a press left the application in the background. (2) The title's width while held,
before and after, 240x135 (16:9, the smallest) at the middle 58 -> 165 px, near the end 0 -> 167; 864x362
(2.39:1, the largest) near the end 3.5 -> 374 px, the whole title; the hover preview with frames unchanged.
**Left**: the posted press is not the window server's (a click posted to the queue activates the application,
and `panelkey`'s makeKeyWindow reported it active too), so the inactive-and-key state of a real click is
emulated, not reproduced; Skathi's swap INTO the panel activated the application by itself once when it was in
the background (not ours, and no way in starts without a press of the viewer's). **Not checked**: a real pointer
and keyboard, Windows (the page's part of (2) is shared; there is no panel swap).

## 87. The submenu: an edge slower than a middle, the open row lit after the pointer left it, and lag under a quick sweep (macOS; the aim on both systems)

**Reported** on beta.74 with a real pointer: with a submenu out, the edge of a neighbouring row switched it later than
the row's middle (on Windows faster, but with a small delay too); the row of the open submenu stayed lit after the
pointer left it; and on a Mac a quick sweep up and down over the menu made everything lag, submenus opening late and
the mark trailing the pointer.

**Measured** (in process, `FPUI_GLASS_MENU_SEQ` `glide`/`sweep` with `FPUI_GLASS_MENU_TRACE=1`, Skathi's popup steps
timed in a local build of the pin; macOS 26, 120 Hz, a paused film). The pointer comes onto Frame moving right, its
submenu opens, then a step of 33 px in 96 ms onto a neighbour; ms from entering the neighbour to the old submenu
going and the new one shown (then its window's first frame):

| step | before (the engine's wedge, the 200 ms rest of 82) | after |
|---|---|---|
| down onto the edge / the middle | 218 / 258 (258 / 284) | 0.3 / 0.7 (22 / 40) |
| up onto the edge / the middle | 217 / 18 (244 / 42) | 0.8 / 0.2 (46 / 23) |
| the same with 3 % drift left, down / up | 225 / 226 | 0.8 / 0.3 |
| a diagonal to the submenu that stops on Playback | 258 | 134 (held while it moves, 75 ms after its last move) |
| a diagonal to the submenu that goes into it | Frame's kept | Frame's kept |

The wedge is fixed in space and has no time in it (Skathi `context_menu/aim.rs`): downwards it reaches the submenu's
bottom, so both the edge and the middle of the row below were held until the rest; upwards it ends a third of a row
above, so only the edge was. On a Mac each switch is a window taken away and another made: `open_window` 8-14 ms,
the new window's first frame 20-45 ms after the switch. A sweep with a submenu out made a window per row crossed, and
the page stopped: in 3 s of moves due every 8 ms only 15-30 ran, late by a median of 0.2-1.7 s; no window drew for
500 ms stretches or for good until the run ended, the main thread idle in its run loop (`sample`), the window
server at 35-58 % CPU. With Skathi's closed-window reuse (#213, Windows only) ported to macOS in a local build, the
same sweep ran 244-302 moves, 76-208 switches, no stall; a switch then costs 20-30 ms of the page's thread.

**Fixed on our side** (`PopupContextMenu.svelte`, `lib/menu-aim.ts`, `host/popup-menu.ts` `popupAimHook`). The
engine's question "is this move on its way to the submenu?" is answered by the pointer's motion over the last 40 ms:
heading into the submenu's near edge faster than 120 px/s holds it; anything else gives the row under the pointer the
mark and its submenu at once. A held pointer that stops gives it after 75 ms; a pass over the rows faster than 900
px/s opens nothing until it stops (24 ms without a move) or stays 60 ms on one row: with the submenu out, a sweep at
24 and 14 ms a row made 11-50 and 14-59 switches instead of 127 and 208. The row of the open submenu has a lighter
fill (`--card`) while the pointer is elsewhere (`data-hot`), the full one under the pointer or the keyboard.
`FPUI_GLASS_MENU_AIM=engine` gives the judgement back to the wedge. The side the submenu goes to is worked out from
the screen's work area, as Skathi places it (it does not say).

**Left to Skathi** (drafts outside the repository): a closed menu window kept and reused on macOS too, revealed only
once it has drawn at its new size (the local port showed a frame of old content at the wrong scale and an empty
strip); the stall itself; every open popup is drawn again at each frame of its owner; a submenu is placed beside its
row, not its level, so it covers the level's 5 px inset (7 device px at 150 %); an aim by motion in the engine.
Of these, the reused macOS panel shown at its old size (#247) and the placement against the level's outer edge (#249,
argon-chat/skathi#243) are **fixed upstream in `44b05b55`**, the pin now; checked on screen on 2026-12-04: a submenu
stands border to border against its level's outer edge, tops level, on the right and, near the screen's right edge, on
the left, and nine glides of the aim (steps onto a neighbour, diagonals towards the submenu) end as they did on
`06671c4e`, each switch within 25 ms of its time there. The page's model of
where the submenu stands (`aimTarget` in `PopupContextMenu.svelte`) follows the new placement: its near edge is the
level's, not the row's. The aim in the engine is argon-chat/skathi#252.

**In the engine since the pin `9d8757e3`** (2026-12-04). The aim above is Skathi's `motion` policy now
(argon-chat/skathi#252, `SkContextMenu`'s `aim`; the engine's default stays the wedge): `host/popup-menu.ts` asks for it
when a level opens, and `lib/menu-aim.ts`, the hook on `__sk_context_menu_pointer` and the page's own rest timer are
gone (their test cases are Skathi's, `context_menu/aim.rs`). The row under the pointer still has its lighter fill here
(`data-hot`). `FPUI_GLASS_MENU_AIM=engine` (and `nodwell`) asks for the wedge. Measured in process against the page's
aim on the same pin: the nine glides above end as before (steps onto a neighbour 0.2-0.9 ms, a stop on Playback
42.9 ms, a diagonal that stops there 133.8 ms, a diagonal into the submenu keeps Frame's); 1,183 frames of recorded
switches with a submenu in each and none stretched or cut; sweeps with a submenu out ran 347-357 of their moves
against 295-335, the page's frame 95th percentile 9.9-10.9 ms against 12.3-17.0.

**Left: a flick off a resting trigger** (Skathi's, drafted, not filed). The engine holds the submenu for the first
move after a rest, which has no motion to judge (1b562f7f, from our 757ef716): a quick diagonal off a trigger the
pointer rested on would otherwise lose it at the row's border. In the app it never holds: a move onto a new row reaches
the menu twice at the same point, `mouseover` and then `mousemove` (`pointer.rs` `hover_moved`), and the second sample
makes a motion of length 0, which reads as a pointer that stopped and gives the row its submenu at once (measured: 2.1,
0.7 and 1.0 ms for a flick that goes on into the submenu, one that stops, and a straight step; the page's own aim with
757ef716 on the same pin: 5-6 ms, the same). The fix is Skathi's: a sample at the same point as the last is not a move.

**Not checked.** A real pointer (no synthetic input; moves arrive as the drivers send them, which deliver `mouseover`
and `mousemove` as the engine does), Windows (the aim is shared code).

## 88. A live resize goes unevenly on a fast display: steps 12.5, 16.7 and 20.8 ms apart, mixed (Windows)

**Seen** (the owner, beta.74): the resize jerky, the mini player's and the window's alike. **Measured before**
(3840x2160 at 150 %, 240 Hz, a 1080p film playing; the stand-in sizing loop on the top-left corner, a place every 4 ms
as a 240 Hz mouse gives them, and every 16 ms; the window filmed at 240 Hz over an orange ground of ours, a step
visible when the box changes). A step costs 12-15 ms (p50 ~13: the engine's growth frame ~2, the rest of
`SetWindowPos` ~2, the page's paint 8-10), and its only tie to the display was one compositor wait in
`WM_WINDOWPOSCHANGING`: it went out on whichever refresh came first after its work. At 60 Hz that is the next one.
At 240 Hz it is any of the next four or five: on the screen the mini player's steps came 3, 4 or 5 refreshes apart
(12.5/16.7/20.8 ms), 21 of 61 intervals not 4 at a place every 4 ms, 34 of 58 at every 16 ms; the window's 14 of
57 and 10 of 55, up to 29 ms. Task 17's "42-49 steps a second, runs at 33 ms" was the analysis, not the screen:
it halved the picture before finding the box, and a 1-2 px step was lost in half the changes (at full size the
same films have 59-60 a second). Its stand-in also queued every 4 ms place and applied each in turn, which the
system's loop does not do (its mouse move is one message that carries the pointer's place when it is read).

**Changed** (`windows/pace.rs`, `sys.rs`). In a sizing loop the wait goes on to the refresh that opens the step's
slot: `n` refreshes after the one the last step went out on, `n` the fewest that hold what a step has cost lately
(the 75th of the last 24 costs and 0.3 ms to grow; it shrinks when the 90th fits the smaller slot with a
millisecond to spare; no slot before 8 costs are known). A step that overruns goes out on the next refresh and the
slots count on from there. The cost leaves out the time the loop sat waiting for the pointer (from the window's
last message to the step's `WM_SIZING`), so a slow drag does not grow the slot. The step's paint is made part of
it (`RedrawWindow` with `RDW_UPDATENOW` after the default `WM_WINDOWPOSCHANGED`, so the engine has had `WM_SIZE`),
not left to the loop's message order. At 240 Hz the slot is 4 refreshes (60 steps a second); at 60 Hz it is 1,
the single wait as before. The stand-in (`FPUI_RZ_DRIVE`) now takes the pointer's latest place and skips the ones
between, as the system's loop does (`coalesce=0`: the old queue). `FPUI_RZ_PACE=0`: the single wait.

**After** (the same build with `FPUI_RZ_PACE=0` and without; the window filmed through a 640x400 crop at the dragged
corner, since a full-window 240 Hz lossless grab itself delays some frames by 1-2 refreshes):

| Intervals not 4 refreshes (visible steps a second, max ms) | place every 4 ms, before | after | every 16 ms, before | after |
|---|---|---|---|---|
| mini player | 21/61 (65, 21) | 1/57 (61, 20) | 34/58 (64, 25) | 0/57 (61, 17) |
| window | 14/57 (60, 25) | 0/58 (61, 17); another run 22/51 (55, 29), the slot at 5 for 15 steps | 10/55 (59, 29) | 8/55 (59, 29) |

On the host's side every step went out 16.2-17.6 ms after the last (p10-p90; before 8.7-20.7). **Left**: the
window's step costs 14 ms (p50) with a film, near the 16.7 ms a slot of 4 has; in a run where a quarter of its
steps cost more the slot grows to 5 (48 a second, even) for part of a drag, and single dearer steps are a
refresh late (the window's 8/55 at 16 ms). Faster than 60 steps a second needs a cheaper step (the engine's paint;
entry 72). **Not checked**: the system's own loop with a real pointer (no synthetic input); it sends the same
`WM_SIZING` and `SetWindowPos` through the same handlers, and the stand-in now coalesces as it does.

**Revised** on Skathi `06671c4e` (the swap chain kept and offscreen targets reused through a resize, no full restyle
on an unchanged size). The same runs against beta.75 (the old pin): a step costs less (p50 10.5 against 12.3 ms in
the mini player, 11.4 against 13.8 in the window; the engine's growth frame 1.1 against 2.0, the paint 6.5 against
9), close to the 12.5 ms of a slot of 3 at 240 Hz. There the slot went 3, 4, 3, … within a drag: in a slot of 3 the
steps cost 3 and 15 ms by turns and grew it back, in a slot of 4 they cost 10 and shrank it. On the screen the mini
player's intervals not 4 refreshes were 12/58 to 43/66 (beta.75: 1/57 to 12/56); the window's 2-6/56 (1-5). **Changed**
(`windows/pace.rs`): the first slot holds the 90th cost, not the 75th, and once a slot has grown in a loop it does not
shrink again before the loop ends (`settle`). **After**: the mini player 5-11/57, playing and paused, a place every 4
and 16 ms; the window 2/56 at 16 ms and 9-12/55 at 4 ms (a slot of 5 for 3-7 steps, the case left above), 58-62
visible steps a second throughout. Onboarding's step: 41 ms (22 a second) against 49 (20).

## 89. Onboarding's live resize at 17-28 window steps a second against a film's 115 (macOS; the page's part on both systems)

**Seen** (Skathi `06671c4e`, M3 Max, 120 Hz; `FPUI_FS_TEST` `sweep:1000->1400 wide in 3 s`, in process): onboarding
16-21 steps a second (median step 47-68 ms), a film 111-115.

**Causes, one at a time** (the same sweep, two runs of two sweeps each, `SK_PERF` and the main thread sampled):
1. **The test step was not a drag for the page.** The host reports a live resize only when the press that began it
   is the current event (`live_resize.rs`); the in-process `live` sweep has none, so `chrome.resizing` stayed false
   and the bar's fit (Controls.svelte) and reach (`bars.svelte.ts`) read boxes at every step: 57 % of the main
   thread in Skathi's `geometry_js` (a layout and a draw inside the step). A film hid it, its bars being away while
   idle. New `sweep:…:drag`: `live`, and the host takes it for a drag of an edge. With it: **28** steps a second,
   no box read during the drag (a probe wrapping every geometry read, not committed).
2. **A container query in the page turns Skathi's resize shortcut off for every screen.** Since #244 a size-only
   change skips the full restyle unless a sheet depends on the size (`Engine::resize_preserves_styles`); one
   `container-type` anywhere is enough (`uses_containers`), and AudioScreen.svelte had one, mounted or not. So every
   step restyled the whole tree: a film's ~210 nodes (2.5 ms), onboarding's ~1,380 (5.3 ms a pass, 2-3 passes a
   step with the seekbar's position writes). AudioScreen asks the window instead (its box is the window):
   `@media` for the widths and heights, `var(--win-w)` / `var(--win-h)` for the cover (held through a live resize
   by hand, so the cover keeps its size until the release), a class from `bars.windowW` for "taller than wide"
   (Skathi's `@media` takes no `aspect-ratio`). Its pictures at five sizes are the same as before but for the
   moving knob. Alone: **42-56**. `viewport-units.test.ts` now keeps container queries out of the stylesheets.
3. **Onboarding's measuring copies.** Every other step is laid out hidden in `.onb-ghosts` to measure the panel's
   tallest step: 219 of onboarding's 411 elements, restyled with the rest at each step. They are not mounted while
   the window is resized by hand (the panel's width is fixed, `heights` keeps what they measured) and come back
   at the release. Alone: **32-33**.

**After** (2 and 3, with 1's driver): **52-66** steps a second (median 15-19 ms), the panel the same during and
after a drag; a film 97-115, as before.

**Left**: Skathi still restyles the whole tree at a resize step whenever any sheet depends on the size, mounted
or not (argon-chat/skathi#230 is open for finer invalidation); onboarding's tree is still about six times a film's.
**Not checked**: a drag by a real pointer, Windows (the page change is shared), an audio file's cover art (the
build showed none, before or after).

**The container query is back** (2026-12-04, the pin `9d8757e3`, which keeps the size-only shortcut with container
rules loaded: c83fdfb5, #253). AudioScreen's `container-type` and `@container` rules are as before 2. Measured the same
way, three runs each of the scratch build with the query against the build without: onboarding 49.0-52.0 / 52.8-60.9
steps a second against 45.8-47.3 / 53.9-56.0, the audio screen and the home screen at the display's rate in both
(93.5-118.4); the audio screen's pictures at 1000x562, 520x760 and 900x330 pixel for pixel the same.
`viewport-units.test.ts` now names the one file that may have a container query; a new one is measured first.

## 90. A window capture shows mpv's picture black during a resize while the window is covered (macOS; not on the screen)

**Seen** in the Skathi `06671c4e` check: onboarding's sun captured black in the middle of a live resize while the
glass bar, which copies the same picture, showed it. **Cause**: the capture, not the player. Every black capture in a
run that logged the window's state (`FPUI_GLASS_LOG`: one run of that check, two here) fell in a span where the
window was fully covered by other windows (`[fpui window] … seen 0`); with a borderless window of another process
put over it on purpose, both pins captured it black (old pin 2 and 2 of 12 marks, new pin 5 and 4 of 12); in 9
runs never covered, 0 of 108 marks on either pin. Core Animation does not bring a covered window's video layer up to a new size, and nobody can see it.
**For a harness**: run with `FPUI_GLASS_LOG=1` and throw away a capture taken while `seen 0`.

## 91. The mini player's time readout blinked near an end of the seekbar under a hover or a drag (both systems)

**Seen** by the owner on beta.76: in the mini player, hovering near either end of the timeline or dragging there,
the time over that end of the bar went off and on as the pointer moved.

**Cause.** The readout steps aside where the preview's text comes within 4 px of it (`previewCovers`), and the
text's width changes with its digits: proportional ones, 81 to 89 px for "m:ss Opening" in the mini player. Near
an end the preview's middle stands still (clamped by half the frame), so its edge moved only by that change of
width, back and forth across the threshold. Measured in process (`tiplog` of `FPUI_GLASS_SEQ`, the text's box and
both readouts at every page frame; the host's pointer stepped to 0.20 ... 0.0 ... 0.05 of the bar, 1100x661 then
the mini player, a 1:30:00 file with chapters): in the first chapter the left readout changed 5 times in 17
moves, aside at a width of 88 px and back at 83-87, the preview's middle the same at every one. Nothing changed between two moves: no frame drew a state undone the
next frame, so the blink is the threshold, not the drawing.

**Fixed** (page, `SeekBar.svelte`, `seek-segments.ts` `readoutAside`): a readout that is aside comes back only
when the preview is clear of it by 6 px more than the gap that put it there (`ASIDE_HOLD_PX`, more than half the
digits' range). **After**, the same run: one change in each sweep and drag, at each end, with and without chapters;
a readout comes back as before once the pointer is away from the end. Shared by both systems and every bar place
(the panel's places use the same rule). **Not checked**: a real pointer, Windows.

## 92. A live resize on Windows showed the page magnified and cut by the window's edge (Skathi `06671c4e`)

**Seen** by the owner on beta.76: while the window was resized by hand in onboarding (the Appearance step over the
sun), the panel stayed where it was or was drawn several times too big, cut by the edge, the bar gone, and all of
it snapped back at the release. beta.75 did not do it.

**Bisected** (stand-in sizing loop `FPUI_RZ_DRIVE=edge=br,steps=40,ms=16,dx=12,dy=8,first=in`, the window from
1500x1000, filmed at 240 Hz with an orange window behind; per frame, the panel's Next button against the window's
right edge): beta.75 32 of 554 frames off its place (the ordinary one step behind the edge), the current tree on the
old pin `fcc2a198` 43 of 582, on the new pin `06671c4e` **166 of 556**, and with onboarding's own change of entry 89
taken out again still 181 of 566. So it is the pin, not the page. The home screen did the same (title and buttons
magnified and cut); a film shows no page during a drag.

**Cause** (Skathi's GPUI, `directx12/renderer.rs` `resize`, from argon-chat/skathi#244): through a live resize the
D3D12 renderer keeps swap-chain capacity (sides rounded up to 128, kept while the window shrinks) and narrows the
visible part with `SetSourceSize`. Our window is transparent, so its swap chain is a composition one, and a
composition swap chain stretches its source rectangle over the whole back buffer: every frame appeared magnified by
buffer / size, 1536/1080 = 1.42 in the capture against a measured 1.39-1.43. An HWND swap chain stretches the source
over the client area instead, which is why Skathi's own tests did not see it. With the capacity turned off (one line,
in a local checkout) the same run gave 50 of 552.

**Fixed in Skathi** (not here; a host-side change cannot reach the swap chain): the inverse scale goes on with the
source size (`IDXGISwapChain2::SetMatrixTransform`), an exact `ResizeBuffers` sets the identity again. Our player
built against that checkout: 41 of 548, onboarding and the home screen at their size through the drag. Skathi's
D3D12 tests 42 of 42 with the live-resize test extended to read the transform (it fails without the fix). A pull
request is prepared (ROADMAP-v2, "the composition swap chain's scale"); the pin moves when it is merged.
**Fixed upstream in `44b05b55`** (argon-chat/skathi-gpui#11, through Skathi's #251 and its gpui `d717e4a1`), which is
the pin now; to be checked on screen: the onboarding drag above, run again on the Windows PC.
**Not checked**: a drag with a real pointer, a window that grows from a reserved buffer by more than one rounding.

## 93. A submenu drawn stretched, or blinking, as the pointer moves between two rows that open submenus (macOS)

**Seen** by the owner on beta.76 (pin `06671c4e`), the context menu in windows of its own: going from one submenu's
row to its neighbour's, the new submenu showed for a moment stretched, or the place blinked between the two.

**Cause** (Skathi's, from upstream's change): a reused menu panel drew its new menu once at the previous size between
being shown and being prepared, and AppKit could show that frame scaled to the new place; and a sibling replacing a
submenu ordered the old panel out at once while the replacement waited for its first Metal frame.

**Fixed upstream in `44b05b55`** (#247: the content goes in after the panel is prepared; a replaced level stays on
screen until its sibling is revealed, or 250 ms; two idle panels kept so the pair alternates), which is the pin now.
To be checked on screen with a real pointer; nothing of ours changed for it.

**Checked on screen** (2026-12-04, in process: `hover` of `FPUI_GLASS_MENU_SEQ` on the rows of File, Frame,
Playback, Geometry and Picture, the app's windows recorded at 120 fps and every frame compared with that submenu's
settled look): 13 switches 500 ms apart and 40 hovers 60-200 ms apart, 1,366 frames, every one with a submenu and none
stretched or cut; the new submenu is there in the frame the old one goes (Frame -> File, Playback -> Frame, Frame ->
Geometry and back). A sweep with a submenu out (`sweep` of 87, three speeds, two runs): the page's frame 95th percentile
12.3-18.3 ms, the longest 44 ms, where the pin `06671c4e` had stalls of a second. Not checked: a real pointer.

**An empty submenu, only its rim** (the owner, pin `2bd4c632`: now and then, switching between submenus, a submenu
with nothing in it but its border). Looked for on the pin `2bd4c632` (2026-12-04, in process, glass and matte, a film
playing): a build of Skathi that logs every frame a menu panel presents, with the panel's alpha, its quads and glyphs
and their colours' alpha, and every reveal, hand-over and hide; the pointer on a submenu's row, then on a sibling's
trigger 0-220 ms later, rests of 16 ms to 3 s (a pause past the pool's 2 s gives a new panel). 355 switches, 369
reveals, 5,919 panel frames: no frame without its rows or its plate on a panel at alpha 1, the frame each panel shows
at its reveal complete in every case, no hand-over ended by the 250 ms timeout. A panel on its way out redrawn on
purpose shows its menu (the page's removed level is still in the tree). Not reproduced, so not explained; what the
driver cannot do is a real pointer (the panels' own native mouse events and the pool's exit on a hidden panel).

**Reproduced and explained** (2026-12-05, pin `2bd4c632`, in process): the pointer moved over the top level as gpui
mouse moves dispatched to that level's own window (steps of 3-70 pt, 0-40 ms apart, reversals, 300 bursts each
ending at rest), the app's windows captured at every rest. Three runs, 3,100 sibling swaps: 9 of 900 rests showed a
submenu panel at its place, revealed at alpha 1, whose menu had been drawn and finished on the GPU before the reveal,
with nothing of the menu on screen (the material only; the owner saw not even that). The frame a panel waits for
before its reveal is presented with a Core Animation transaction, and now and then that frame does not reach the
screen; nothing repaints a static menu, so the panel stays empty until it closes. Skathi's (the menu panels'
reveal), fixed on the fork branch `fix/macos-menu-redraw-after-reveal` (one ordinary frame after the reveal):
0 of 600 rests over 2,121 swaps, the same drives.

**Fixed upstream in `6f14643a`** (#260, that branch: a menu panel is drawn once more after its reveal), which is the
pin now; nothing of ours changed for it. Not checked: a real pointer.

## 94. A frame step pressed just after a seek did nothing, mpv went on playing, and the next presses were lost (both systems)

**Seen** (an in-process regression run, 2026-12-04, macOS): once in four runs a step forward right after a seekbar drag
moved nothing. **Reproduced** in process (`FPUI_GLASS_SEQ` `seek:` and `key:ArrowRight`, then `key:Period`, the
position read before and after; a paused 1080p24 film): 19 of 50 steps moved nothing in five runs. The cause, from
the step's own trace: the step went out while mpv was still `seeking` (a seek here takes 250-600 ms to land). mpv's
`frame-step` unpauses for one frame and the running seek swallows it: the picture stayed, mpv was left **playing**,
and the step's wait for a new position held the keys for up to 4 s, so the presses after it were dropped.

**Fixed on our side** (`lib/frame-step.svelte.ts` `seekLanded`): a step, either way, first waits for a running seek's
`playback-restart` (the waiter goes in before `seeking` is read). After, the same five runs: every press one frame,
none dropped, mpv never left playing; a step pressed during a slow seek lands with it. `frame-step.test.ts` holds it.

**Windows** (2026-12-04, in process: presses 1 s apart, mpv's `time-pos`, `pause`, `seeking` and `playback-restart`
observed over its IPC; a paused 1080p60 H.264 file). Steps either way, playing and paused, after a page resize and
after an arrow key's seek: one frame each. One case was still lost: a step forward pressed during an arrow key's seek
that came **after steps back**. The steps back hold the decoder in software; the arrow's seek gives it back first
(`restoreHardware(false)`), counting on its own seek to replace the exact seek the change queues. On Windows that seek
runs after the arrow's has landed: the step, released by the first `playback-restart`, went out 1-3 ms into it, the
frame was swallowed, and its wait for a new position held the keys for the whole 4 s (the next three presses lost,
in every run). **Fixed** (`stepForward`): a `playback-restart` while the step waits, with the position where it was,
is such a seek, and the step goes out once more. After: that case one frame, every press after it taken
(`frame-step.test.ts` holds it).

**Not checked.** A seekbar drag by a real pointer (the owner's pointer was in use).

## 95. Onboarding's start: the control bar up, gone and back before the sun (macOS)

**Seen.** At a start into onboarding the control bar (and the title strip) appeared at once, vanished
abruptly, and came back after the sun had loaded. On Windows it appears once, after the picture.

**Cause (measured, `FPUI_GLASS_START_LOG=1`, the bar's state at every page frame).** The bar is in the page
from its first frame (266-284 ms) and nothing holds it: with no file the bars do not idle. The demo's
`loadfile` (771-888 ms) lowers the curtain over no picture (`curtain.bare`), which is `chrome.unsteady` and
takes the bars away in one frame; the lift after the demo's first picture (1362 ms) faded them back. Windows
never shows any of it: the start's cover (48) is over the page until the picture has been presented.

**Fix.** `holdBarsForStart` (curtain.svelte.ts), from boot.ts before the window is shown, on a Mac only: the
same hold from the start, taken over by the demo's own load and ended by the lift, or by `CAP_MS` if no load
comes. Three runs: away from frame 1, one fade-in from 1400-1414 ms, never away again. The panel still comes
at the page's second frame (305-310 ms), before the sun, as before.

## 96. A slider's thumb took the plain arrow, and the transport at the left poked past the seekbar (both systems)

**Seen** (the owner, beta notes, 2026-12-04): over the volume slider's thumb the cursor was the arrow, the pointing hand
only over its line; and with the transport at the left and one file, play/pause stood left of the seekbar's end.

**The slider.** Skathi's window cursor and hover come from the input's own box, and the range skin made that box the
line, 4px tall (8 for the accent's); the thumb (12-18px) overhangs it and is no part of it. The page's own
`elementFromPoint` does count the thumb, which is why a page-side check shows nothing wrong. Measured in process
(`hptr:move`, the window's cursor 120 ms after each 1px step through the thumb): the hand on 4 of 25 rows on the bar's
volume, 4 on a picture slider, 8 on the accent's hue, the rest arrow. **Fixed**: the input is the hit band (the
bar's volume the row's 34px, the settings' 18px, the accent's 22px, each at least the hovered thumb), the line is
`::-webkit-slider-runnable-track` (Skathi centres it in any box), and negative block margins give rows the old height
(the boxes of every row unchanged, measured). After: the hand on every row through the thumb and the line; the two
stacked accent sliders' bands abut. The seekbar was right already: its wrapper is the band and holds the hovered knob
in every thickness.

**The transport.** The one-file row was placed for the play triangle (8 of 24 units into its glyph); playing, the
pause bars (6 units) stood 3.0px past the seekbar's end on both bar kinds, every size and density. **Fixed**
(`Overrides.svelte`): placed for the pause bars, the triangle drawn 8/3px left there, so both glyphs are at 0.0px
(measured in boxes and in the pixels of 2x captures). The owner's other note: the transport's glyphs stood 35-45px
apart against the volume group's 18.5-20.75, so at the left its boxes are now its glyphs and a little (17-22px apart);
the centred transport is unchanged (every box equal to before).

## 97. A late first step when a live resize begins over a playing film (macOS)

**Seen** by the owner: now and then a short freeze as a resize by an edge or a pinch begins; the guess was the bars
fading out while it starts. **Measured** (2026-12-04, pin `2bd4c632`, in process: eight resizes of 600 ms per run,
`FPUI_FS_TEST` `sweep:…:drag` for an edge and `FPUI_PINCH_DRIVE` for a pinch, the window's steps from
`FPUI_PINCH_LOG`, the intervals of each resize's first 500 ms; the bars raised 250 ms before each resize so that they
fade as it begins, or held away; 1080p24, 120 Hz display). Resizes with a step over 25 ms, playing: glass 9 of 40
fading, 3 of 32 away; matte 35 of 49 fading against 14 of 64 away in one session, and 7 of 40 fading in the next;
pinches 13 of 24 fading, 11 of 24 away. Paused 0 of 16 and 2 of 15; the home screen 0 of 32; onboarding steps at 60 a
second throughout. So the bars weigh at most sometimes, and the late step is there without them. Taking the bars off
the page after the resize's 50 ms fade instead of the viewer's 300 ms (`faded.svelte.ts`) was tried: 12 of 40 with it against
7 of 40 without, the same session; leaving the root's `unsteady` class and `--chrome-fade` alone: 9 of 41 against 14
of 64. Neither kept.

**Cause: the picture following the window** (`child.rs` `live_follow`, entry 75). Edge resizes of a playing film,
the bars away, runs with and without it in turn: with `FPUI_LIVE_FOLLOW=0` no resize with a step over 25 ms in 24
(longest 22, 95th percentile 9-11 ms); as shipped 14 of 24 (16 steps, longest 38, 95th percentile 12-18). The late steps fall at the same offsets from a resize's start within a run, a
multiple of the film's frame apart: a step that asks the render thread for a drawable at its new size while a video
frame is being drawn waits for it. Not changed: the follow is what keeps the picture from trailing the window by a
frame (entry 75), and trading that back is the owner's call. Ways to look at: asking for the new size only between
two video frames, or letting a step go without waiting for the video's drawable.

**Measured further** (2026-12-04, same harness, 8 resizes a run, bars away, a scratch build carrying each way behind
a switch, runs of every way in turn within one session; 1080p testsrc at 24p and 60p). The load of the machine changes
within a session (the same build gave 0 and 18 of 32), so only runs in turn compare. Resizes with a step over 25 ms in
their first 500 ms, and the time over 12 ms summed per resize:

- *Where the step waits* (main thread and render thread sampled, `FPUI_MAIN_SAMPLE`, `_THREAD=mpv-render`): never on
  the render thread. The step's own commit waits 10-16 ms in a message to the window server, and the page's own
  `nextDrawable` waits for a drawable of its pool (up to 45 % of the main thread through a resize when the machine is
  busy). Meanwhile the render thread waits up to 15 ms in `nextDrawable` → `CAImageQueueCommit`: a drawable of a new
  size is new IOSurfaces the server registers, and the follow asks for one at every step.
- *(b) the size asked for after the step's commit* (a run-loop observer after Core Animation's): 0 of 32 against 4 of
  32 at 60p, but 16 of 32 against 18 and 11 of 48 against 12 of 47 at 24p (20.0 against 25.3 ms). Not kept.
- *(a) the size taken with the next film frame* (a redraw only when paused): 1 of 32 against 4 at 60p, 14 of 32
  against 18 at 24p. Not kept: the drawable trails by up to a film frame.
- *The drawable not re-sized at all through the resize* (a diagnosis, the picture stretched): 4 of 48 against 12 of 47
  (12.3 against 25.3 ms), as `FPUI_LIVE_FOLLOW=0` (3 of 48, 9.6 ms). So it is the re-sizing, not the follow.
- *Re-sized only when the view is more than 1 % off the drawable* (exact again 100 ms after the last step and at the
  release): 3 of 48 (9.8 ms) and, in a second session, 0 of 48 (longest 19.1, 95th percentile 10.7, 5.2 ms) against
  5 of 48 (longest 92.9, 14.1 ms); 0.5 % gave 5 of 48. Over the rest of the matrix, against as shipped: 60p edge 0 and
  0 of 48 (a quiet session), pinch 24p 7 against 13 of 32, pinch 60p 0 against 2, paused edge 1 against 5, paused pinch
  4 against 5. The build that would have shipped, on the head of that evening, against itself with
  `FPUI_FOLLOW_QUANT=0` (every step) on a busy machine: edge 24p 8 against 16 of 40 but 30.5 against 30.3 ms, pinch
  24p 18 against 21 of 40 (21.4 against 29.5 ms). Fewer late resizes, the same time lost.
- *The picture still follows* with the 1 %: the view is the window's bounds at every step (0 of 2141 steps off, both
  ways); at each step's end the drawable on screen is 0.42 % off the window's size (95th percentile 0.88-0.94 %, at
  most 1.25 %) against 0.37 % (0.63-0.87 %, at most 1.54 %) at every step, its shape at most 0.20 % off either way.
  120 fps captures of the app's windows (a black mark moving 24 px a film frame): no strip at the edge and the picture
  within 0.4 % of the window, as shipped, (b), and `FPUI_LIVE_FOLLOW=0` alike; the film goes on (longest still one
  film frame). Through a live resize every video drawable's `presentedTime` is 0 though it is shown: a presented
  handler cannot time it there.

**Shipped, as a partial improvement** (the owner's call, 2026-12-05): the 1 % (`child.rs` `live_frame_changed`,
`slack`): the view still follows the window at every step, the drawable is asked for once the view is more than 1 %
off it in either direction, at the view's exact size 100 ms after the last step (a drag held still) and at the
release. `FPUI_FOLLOW_QUANT=<percent>`, 0 for every step as before; `FPUI_FOLLOW_LOG=1` prints each step against the
drawables presented (`[follow]`). The shipped build against itself with `FPUI_FOLLOW_QUANT=0`, in turn on one
evening's head: edge 24p playing 6 against 5 of 32 (9.6 against 9.0 ms, a quiet session: no difference), pinch 24p
playing 2 against 9 of 32 (13.9 against 21.1 ms), edge 24p paused 14 against 15 of 24 (27.5 against 37.7 ms).

Left: what remains is mostly Skathi's: on a busy machine the page's own drawables are the larger wait (its
`nextDrawable` with the timeout off, a pool of three, the drawable re-sized at every step and presented with the step's
transaction), and a pinch keeps 4-5 of 32 late resizes paused, with no film drawn. Not checked: an edge dragged by a
real pointer; Windows (`size_loop` has no such re-sizing of the video's drawable to trade).



## 98. The volume jumped and caught under a fast drag back and forth, and its tooltip went when the pointer left the slider (both systems)

**Seen** (the owner, beta.79 notes, 2026-12-04, Windows): dragged fast back and forth for a while, the volume slider
starts to jump as if it caught on certain values; and the tooltip with the live value goes as soon as the pointer
leaves the slider mid-drag.

**Measured** (Windows, in process: `vdrag` of `FPUI_GLASS_SEQ`, `dev/vol-drag.ts`, the host's pointer fed in order
with `FPUI_PTR_TEST=2`, 20-30 s back and forth across the slider in 250 ms a way, a tick every 5-20 ms with 6 moves in
it; every shown value against the engine's own reading of the pointer, every `volume` report of mpv's; the film
playing with `ao=null`). mpv's reports trail a fast drag by up to 9 units and arrive in batches. **The row's slider**
(the range input) showed the pointer's value on every frame before and after (off by at most 2 in 7104 frames, the
same with a busy core: software decoding and a blur filter): the engine's next move overwrites the stale report before
it is painted. **The popup's slider** (a narrow row) drew only mpv's reports: before, off the pointer by a median 3 and
up to 11, on 1150 of 4665 frames, stepping back at each turn; after, a median 0 and 0 frames off. **The tooltip**:
before, a press took it down for the whole drag (off in 7058 of 7058 frames); a pointer that slid off the band and
back brought it up again 450 ms later, and leaving took it away; after, up on every frame of every drag (4597 to 6759
frames), kept at a release over the slider and gone at one off it.

**Fix.** `setVolume` writes the mirror at once and a report is believed only once mpv has reported the last value
sent, or after 1 s (`player/setpoint.ts`); `unmute` clears the mirror's mute at once. A press on a range input, or on
an anchor marked `data-tip-drag` (the popup), holds its tip up until the release (`tooltip.svelte.ts`), and a tip
whose text changes is placed again at most once a frame.

**Not reproduced**: the row's slider jumping or catching. With the pointer fed in process the engine's range input
follows it exactly; a real mouse at its own rate, and mpv with a real audio output, were not tried (the players stay
silent). If it is still seen, the place to look is the engine's range drag under a real mouse
(`sk-tree/src/range.rs`, `move_to`).

## 99. The row's volume slider moved by leaps under a fast mouse: the page restyled it on every pointer move (both systems' page; measured on Windows)

**Seen** (the owner, beta.79, a real mouse): dragged fast back and forth for a while, the row's slider jumps sharply
"as if it catches on certain values". Not reproduced by entry 98's drive, whose moves came from the page's timers
(about one tick every 15 ms).

**Measured** (Windows, `hdrag` of `FPUI_GLASS_SEQ`: the host's own thread sweeps the pressed pointer across the slider
and back in 300 ms a way, a move every 1 ms (4 ms for comparison) for 30 s, `rz.rs` kind 7; every frame against where
the pointer was, from the sweep's own clock; `ao=null`). 572baeae over a 4K60 HEVC film: 682 frames in 30 s, gaps
p95 202 ms and up to 628; the bar off the pointer by up to 22 units (p99 15). The same over a 1080p film (619 frames,
up to 596 ms) and with entry 98's fix (466 frames, up to 631 ms): neither the file nor the mirror. A move every 4 ms:
gaps p95 72, up to 200 ms. The page's handler took 0.1 ms an input (0.6 s of 30) and `setProperty` 0.04 ms.
**Ruled out:** (a) the 1 s resync — its 33 reads take 0.1 ms in all, and 1 of the 170 long gaps had them; (c) a report
written back over the engine's value — 0 frames showed anything but the engine's last value; (d) a curve or a
rounding — the bar is the volume, every one of 0..100 comes back to itself (`volume-roundtrip.test.ts`).

**Cause.** Each `input` set the volume, and with it three attributes of the bar (its `--progress` style, its tooltip
and its label), which the engine restyles the bar for; at a mouse's rate the restyles leave no room for a frame.
**Fix** (`Controls.svelte`, `barInput`): the engine still moves the thumb on every move; the page takes the bar's
value once a frame. **After**, a move every 1 ms over the 4K60 film: 3919 frames, gaps p95 9.8 ms, at most 35; the
bar within 2 units of the pointer; a move every 4 ms: gaps p95 8.3, at most 31.

**Not checked:** a real mouse (the feed posts every move, which a real mouse's are not — the system folds them
together — so the feed is the harder case), macOS (the page is the same; its engine's restyle cost was not measured).

## 100. A film opened at launch: the controls late and in one step, then gone at once (Windows; the page's part on both systems)

**Seen** (the owner, beta.81, Windows; on an M3 Max hardly): a film given to the app at launch (not from the start
screen), the player seems to freeze and the controls come late, at once, with no fade; if the pointer moved before
they came, they go again at once, as in fullscreen's idle. Without a move of the pointer the picture is there much
sooner; with one, black, and the picture comes with the controls.

**Cause.** (1) The glass bar's first draw waits for its effect's pipeline, which the renderer builds on a thread of
its own from the start (`effects.prewarm`) and which on Windows is not ready until about 2 s after it: with a film
nothing draws the glass before the bar's first show, and the frame that starts the bar's fade waits in
`sync_app_effect` for the build, so the next frame has the fade over. (2) The rest that hides the bars was counted
from the poke that raised them, while they were held away by the open (`curtain.bare`, then the window's move to the
film's shape, `chrome.unsteady`) and by that frame: they came up with the delay spent. (3) The window's `focus` was a
poke too, so the order of the focus and the file's `filename` decided whether they came up with no pointer at all
(`quietUi` drops a poke before the file, not one after it): on Windows, after the fix below, the bars came up by
themselves in 2 of 6 starts with no pointer (about 930 ms in, with their fade, for the whole delay), where before
they never had, as the focus's poke had been spent while they were held.

**Measured, Windows** (beta.81, the PC, three starts each): no pointer, the first video frame at 873-941 ms and no
bar; the pointer moved at about 300 ms, the bar's first visible frame at 1912-2427 ms already at full opacity and
already idle (hidden again at 2140-2608), the page's thread held 890-1248 ms, its longest frame 856-1205 ms, inside
`sync_app_effect` waiting for liquid-plus; the same with `FPUI_SIZE_JUMP=0`; with `FPUI_GLASS=off` the bar at
950-1060 ms with its fade and no stall; a pointer moved 5 s in, a normal fade. The video kept presenting through the
stall: the black until the bar came was not reproduced, nor the focus's poke.

**Measured** (macOS, M3 Max, in process: the film given to the process, `FPUI_GLASS_START_LOG=1`, the pointer through
the host's feed, `hptr:move` of `FPUI_GLASS_SEQ` with `FPUI_PTR_TEST=1`, or the window's `focus` from the page, `focus`;
hide delay 1.2 s, 1280x720 H.264; three starts each). Before: the bars stood 851-872 ms for a pointer moved before the
page's first frame, 1016-1157 for one moved while they were held, 1011-1040 for a focus then; glass off the same
(1074-1094). No frame of 40 ms or more at the bar's first show (on a Mac the effect is built ahead, `effects.prewarm`)
and its fade whole (206-228 ms). **After**: 1208-1219 ms in every case (the delay and two frames), the fade 210-228,
the page's first frame and the curtain's lift as before (710-783 and 727-830 ms). The warm-up holds the bars two frames
(14-25 ms) after the window has settled, once in a process; with the glass off it holds nothing.

**Fix** (the page, both systems). The countdown waits for the end of a hold and starts after the bars' first frame
drawn (`hide-countdown.ts`, `hide-countdown.test.ts`): a poke while they are held leaves them up for the whole delay
once they appear, and a hold that begins under a running countdown (a live resize too) gives it back whole at its
end. The glass is drawn once ahead of the bars (`chrome.warming`, `warmupEffect`): a 4 px element with the bar's
effect, as under onboarding's start cover (48), in the frame after the window has stopped moving and the curtain has
lifted, with the bars held until the frame after it; so the bars' first frame builds nothing and their fade runs from
its start. `FPUI_GLASS_WARMUP=0` is the start without the warm-up.

**(3): a setting** (the owner): Settings, General, the controls' group, "Show the controls when a file opens",
`windowPrefs.barOnOpen`, off by default. A file opened by one of the open verbs (`loadFiles`' `beforeLoad`: a launch
with a file, a hand-off to the running copy from Finder or Explorer, the start screen, a drop, the Open dialog, a
link, a torrent) owns the bars until it is on screen (`hide-countdown.ts` `OpenQuiet`): from the open until 1 s after
its `filename`, or after the hold over the bars that follows it, a wake (the window's `focus`, the page made
visible) raises nothing; a move of the pointer or a key raises them as always and ends it. Bars that only a wake
raised before the file came (a hand-off's activation over a playing film) go at its arrival. On, the bars come up
at the arrival, once, through the countdown: after the hold, from their first frame, the whole delay. The queue
moving on (the next file at the end of one, the next and previous keys, a click in the queue) is no open and is as
before, the bars away until the viewer does something (`quietUi`): it does not pass through `loadFiles`, and a
series that played on by itself putting the bars over every episode's first seconds is not what "a file opens"
asks. A wake later than the quiet (the viewer coming back to the window) raises the bars as before.

Measured on the Mac (as above, the film at launch, three starts each unless said): off, no pointer, no bar; off, a
`focus` at 300, 900 or 1500 ms, no bar (before: a focus at 900 brought it, 1073-1097 ms); glass off with a focus at
900 (two), no bar; off, a focus at 900 and the pointer at 3500, the bar at 3527-3552 for 1205-1209 ms; off, a focus
at 4000 (two), the bar at 4016-4021 for 1207 ms. On, no pointer: the bar at 1114-1248 ms, fade 225-231, up
1208-1215; on with a focus at 900: 1110-1114, 222-225, 1205-1214; on, glass off (two): 1019-1126, 213-221,
1211-1229. The settings audit: nothing cut.

**What the fix does not remove** (from source): on Windows the warm-up's frame waits for the same build, so the
page's thread is still held until about 2 s after the start, now with the picture playing and the bars away rather
than in the frame of their show; a pointer moved during it brings the bars when it is over, with their fade and their
whole delay. Drawing it earlier, in the black before the picture, would hold the page's first frame and with it the
picture (as onboarding's start does, 48). Shorter with the shader's loops below; gone only if the build ends before
the window settles or the page could learn that it is over (Skathi tells it nothing).

**The build shortened** (`shaders/liquid-plus.slang`): its three sampling loops `[loop]` in place of `[unroll]`.
Measured on the PC (FXC, `D3DCompile` ps_5_1 O3): 1586 ms, 127 KB, 4554 slots as it was; 659 ms, 70 KB, 2614 slots
after, with no new warnings but three integer division hints. The background build starts 185 ms in and took about
1.8 s; no cache across launches. Only the HLSL changes: the Metal and WGSL that `sk build` writes are the same text
but for the source's hash, so on a Mac the effect is the same pipeline (the bar over a paused test pattern, two
captures each way: 0 pixels differ). Not measured: the per-pixel cost of the loops on D3D12.

**Not checked:** the fix on Windows; a slower Mac; the setting on Windows (the 2 of 6 starts, off; every start
with the bar, on; a hand-off to a running copy from Explorer).

## 101. The report's window: a slow scroll, the log taking the section's scroll, and a send that did not end (macOS; the page's part on both systems)

**Seen** in beta.85 by the owner: on a Mac the report's sheet scrolled with a heavy lag; on both systems a scroll of the
sheet moved the log box instead as soon as the box came under the pointer; and one viewer's Send stayed "Sending…".

**Measured** (macOS 26, one display at 2x, 120 Hz; `ylog` of `FPUI_GLASS_SEQ`, a trackpad's swipe fed through the host,
`hptr:swipeup`; a clip at mpv's `trace` level so the report has its full tails):
- The sheet's frames while it scrolls: p50 21.3 ms, p95 42.2 with the report in its box (one text node, about a quarter
  of a megabyte), 8.3 and 9.4 with the box hidden in the same run. With the verbose log on, 201 and 312 ms: the box
  holds a megabyte per log then, and the verbose switch also let Skathi's style engine log at debug — `parcel_selectors`
  writes a line for every selector tried on every element, 405 528 lines in a 30 s run, which alone kept the frames at
  44 ms (box hidden) and would have filled the log tail the report carries.
- A swipe started over the sheet: the sheet moved 44 px, then the box arrived under the still pointer and took the rest
  (670 px). Skathi gives every wheel event to the innermost box under the pointer, where a browser keeps a gesture on
  the box it started over.
- The send (from source): the host's request had a 60 s timeout and no other bound; the page waited for the host's
  answer with none at all, on the network runtime that casting and the torrent session share with two workers, and
  nothing was written to the log before the request went out, so a send that never ended left no line. Why the
  viewer's did not end is not known: no log of it reached us.

**Fixed.** The report is drawn in blocks of 40 lines (`textBlocks`, report-text.ts, tested; joined they are the text
every button acts on): p50 8.3, p95 9.5 with the box in place, as with it hidden; with the verbose log on, 8.3 and 9.4
(one long frame, 167-247 ms, at the first scroll after a collection). The verbose log keeps the style engine's crates
at warn (`NOT_VERBOSE`, logs.rs): 0 debug lines from them. The wheel is latched by the page (`WheelLatch`, wheel.ts,
tested; ReportDialog): an event that lands on the other box is cancelled and paid to the gesture's box a frame later,
as the rail's (69). After: a swipe started over the sheet takes it to its end while the box passes under the pointer
and stays at 0; one started on the box moves only the box. The send has its own thread and runtime
(`catalog_module.rs`), a 10 s connect timeout inside 45 s in all (`feedback.rs`, a loopback test against a server that
never answers), and the page gives up after 60 s with `no_answer` (`host/catalog.ts`); every outcome is a line of the
log, on both sides (`[feedback]`, `[report] send:`), with the kind and the size and never the words, the address or
the reference. The button says "Try again" after a failure.

**Upstream** (not filed): the latching — a wheel gesture over nested scroll boxes should stay on the box it started
over until the gesture ends (macOS gives the phases; with none, a pause), and the inner box should take over only for
a gesture that starts over it. The slow scroll — a scroll of an ancestor costs per frame as much as the text node it
moves, about 13 ms for a quarter of a megabyte, as if the whole run were laid out or drawn again rather than clipped.

## 102. The mini player's controls came and went while the pointer moved in the settings' window (both systems' page; measured on the Mac)

**Seen** (the owner, beta.85): in the mini player, with the settings open in their own window (`settings-place.ts`
always puts them there for the mini player), moving the pointer inside the settings brought the mini player's
controls up, and resting it let them fade; in and out for as long as the settings were used.

**Cause.** `<SkWindow>` paints a part of the page's tree in a second system window: one realm, one document. A
pointer move in that window is a `mousemove` on the element under it, and it bubbles through the page's tree like
any other, to `<main onmousemove={pokeUi}>` (`routes/+page.svelte`), which takes it for the pointer over the
player. The mini player counts as fullscreen for the "hide the controls" setting, and with the settings in a window
of their own nothing holds the bars up (`overlays.settingsApart`, on purpose), so every move raised them and every
rest let them go. In the window at the default setting the bars do not hide, which is why it showed only in the
mini player. The event's coordinates are the settings' window's, too, so `pokeUi` also set `pointerInTitlebar` and
the hover flags from a point in the player nobody pointed at. Measured with a move posted to the settings' window as
AppKit's own event (`FPUI_GLASS_SETTINGS_SEQ` `move:200:200`, the host's `__sk_window_post_mouse`): a `mousemove` on
`button.set-tab` at 200,200, and the bars from idle to up.

**Fix** (`lib/dom.ts` `inOwnWindow`, read first in `pokeUi`): a pointer report whose target is inside a window of
its own — `.sk-window-root`, the root `<SkWindow>` always renders, or `.popmenu`, a level of the context menu in its
own window — is not the pointer over the player and raises nothing. The bars then do in the mini player what they
do with the pointer away from it: they stay as they were and go on their timer. Measured after: four moves in the
settings' window, the bars idle throughout; a move on the player, up at once.

**Not checked:** Windows (the page's code is the same and the root's class is Skathi's on both, but the settings'
window there is an ordinary window and its events were not looked at); a real pointer crossing from the settings to
the mini player over their overlap (each window's own event decides, by its target); the context menu's window, to
which the host's posting call does not reach (it found no window for the level), so its part of the fix is from the
source only.

## 103. The settings' window lagged behind the pointer when dragged, and moved with the player (macOS)

**Seen** (a viewer, issue #141; beta.85 and a local `v2` build). With the settings in a window of their own, dragging
that window by its title bar was visibly jerky, and moving the player's window moved the settings' window with it.

**Measured** (the reporter: macOS 27.2, M5, 120 Hz, a film playing; the title bar dragged with real pointer events,
300 px over 1.5 s, one move every 8 ms, the frame read from CGWindowList after each, the sampler's limit near 90 reads
a second): the window as shipped took 14–16 positions a second and stood 9–19 px behind the pointer; the same payload
with `WINDOW_OWNED = false` took about 70 (the sampler's limit) and stood 0–3 px behind.

**Cause.** On macOS the window was the player's child (`taskbar={false}`, `WINDOW_OWNED = !IS_WINDOWS`). AppKit moves
a child with its parent, and drags a window that has a parent through the application's main thread rather than in
the window server, so the drag ran at whatever rate the player's busy main thread left.

**Fix** (the page and `fullscreen.m`). The window is an ordinary one on both systems, as it already was on Windows.
What the child relationship gave is done around it on macOS (`SettingsHost.svelte`, `host/settings-window.ts`):
- over a floating player it floats (`alwaysOnTop`, `NSFloatingWindowLevel`), which is the level of the mini player's
  panel too, so once the mini player's window swap has landed (`miniWay()` in `window-prefs.svelte.ts`) it is put in
  front without the keyboard (`windowRaise`, `fpui_own_window(2)`, which used to re-attach the child);
- it is hidden while the player is minimized and shown without the keyboard when it comes back (`onPlayerMinimized`,
  Skathi's `minimize` and `restore` of `appWindow`);
- fullscreen takes the settings into the sheet (`FULLSCREEN_TAKES_SETTINGS`): as they open, even over a forced
  window (`choosePlace`'s `fullscreenWins`), and from an open window as the player enters fullscreen, on the section
  it showed (`settingsAt.section`). A free window stayed on the desktop a native fullscreen Space was entered from.
  The move makes new dialogs: the search, the page's scroll and the notices' state are carried (`takeCarried`), and
  the issue report's words, email, kind, receipt and failure live outside the dialog (`report-draft.svelte.ts`,
  cleared only by `closeReport`), or the report came back empty and a report already sent could be sent again;
- the player's state is sampled as the host mounts (`playerMinimized`: the event says only what comes after it), and
  settings asked for while the player is minimized (the app menu, Cmd+comma) bring it back first (`restorePlayer`,
  Skathi's `restore`), then show and take the keyboard (`settingsAt.bringing`); a window shown alone would have
  stood beside a player in the Dock, and a sheet would have been drawn in a window nobody could see.
Lost: the window stays in its Space when the player is moved to another one, and a click on the player brings the
player in front of it where the two meet, as with any two windows (a child stayed above). The place the window
stood when the player moved is no longer skipped when it is remembered, since the window no longer moves with it.

**Measured after** (macOS, M3 Max, in process with `FPUI_GLASS_SETTINGS=window`, windows read from CGWindowList):
the player put elsewhere (`FPUI_FS_TEST` `frame:`), the settings' window did not move; the mini player toggled both
ways, the window stayed where it stood, at level 3 listed in front of the panel at level 3, then at level 0 after the
way back, with `fpui_own_window(2)` logged after each swap; fullscreen without a Space entered with the window open on
Audio: the window closed, the sheet open on Audio, still the sheet after the way out, a window again at the next
opening; the same window over a native fullscreen Space before the change to the sheet: it slid away with the desktop
(one run). **Not measured**: the drag itself (no process here may post pointer events), minimizing (neither the yellow
button nor `miniaturize:` acted in the test runs, with or without the settings), Cmd+W, Escape and the keyboard's way
back to the player when the window closes (the window never takes the keyboard under `SK_WINDOW_FOCUS=never`).
Also seen on the build before the change, and once after it (the opening after a fullscreen): the second opening
of a run can come up 32 px higher than asked, the opening-position correction of 62 not applied. Not followed here.

## 104. The control bar hid at once, with no fade, after a press on it (both systems' page; measured on the Mac)

**Seen** (the owner, beta.85, on Windows and on the Mac). After the seekbar's knob was held and dragged back and
forth, every later idle hide of the glass bar was instant, and stayed so.

**Measured** (macOS, a local `v2` build, in process: `hptr:` steps of `FPUI_GLASS_SEQ` with `FPUI_PTR_TEST=1`, the
window streamed with ScreenCaptureKit and the bar's band averaged per presented frame, beside the bar's computed
opacity sampled per page frame). Before any press a hide took 225 ms in both. After one press and release anywhere on
the bar (the seekbar, a drag of 1.5 or 15 s, or its empty padding) the computed opacity still went from 1 to 0 over
225 ms, but the bar was gone from the first presented frame of the fade (8-20 ms) while the title bar beside it was
still whole; the show that followed was a step as well. The same with the matte bar, paused or playing, with or
without the storyboard. Fifteen seconds of hovering over the seekbar without a press, or a press on the picture: no
change. A `blur()` after the press brought the fade back; leaving pointer capture out, or the `.hidden` rule without
its `transform` or its `pointer-events`, did not.

**Cause.** A press focuses `.osc`, which has `tabindex="-1"` on purpose (a press on the bar takes the focus off a
button, so Space stays play/pause: `input.svelte.ts`). The page has `:focus` rules that match it (`app.css`), so
Skathi gives it a `:focus` rung, and folds the rules after them into that rung as declared values
(`over_state_buckets` in `sk-css`), `.osc.hidden`'s `opacity: 0` and `transform` among them. While the box is
focused the rung is laid over its animated style, so the paint takes the end value at once; the computed style read
by script is the animated one, which is why the page's own traces showed a fade. Nothing on the bar takes the focus
back, so it held until a press elsewhere. Windows draws the page with the same engine and the same stylesheet.

**Fix** (the page). The bar gives its own focus back as it starts to go (`Osc.svelte`, an `$effect.pre` on
`chrome.idle || chrome.oscAway`: `blur()` when the focused element is the bar itself). A focused button inside the bar
is left alone. Measured after, on the Mac: after a press, a 15 s drag paused and playing, every hide took 216-230 ms
on screen, as before any press; during the drag the bar stayed up (`chrome.idle` false for all 15.5 s). The engine's
part (a state rung that overrides a running transition) is Skathi's and not changed here.

## 105. The cursor stayed over the picture after the bars hid on their own, until a key or a mouse move (macOS)

**Seen** (issue #166, beta.86, macOS 27.2.1). The bars faded after the delay, the page had `chrome.idle` and the
`nocursor` class, and the arrow stayed until the mouse moved or a key was pressed; Space hid it at once. The same on a
local build at the older pin `6f14643`.

**Cause (from source, at the pin `b2e5f22` and at Skathi master `9f8a642`).** `cursor: none` never hid anything in
version 2 on a Mac. `sk-css` maps the keyword to gpui's `CursorStyle::Hidden` (`mapper.rs`, `K::None => C::Hidden`),
and gpui_macos draws that as the arrow (`native_cursor` in `vendor/gpui/crates/gpui_macos/src/window.rs`:
`| CursorStyle::Hidden => arrowCursor`); `apply_cursor_style` only invalidates the view's cursor rectangles, so the
window's one rectangle is registered with the arrow again. The only path that hides the cursor is gpui's
`hide_cursor_until_mouse_moves` (`[NSCursor setHiddenUntilMouseMoves:YES]`, `gpui_macos/src/platform.rs`), taken on a
key press, which is why Space worked. Not a regression: the same mapping is in every gpui the player was pinned to
(`ef05abfe` under the first pin `5cada8fa`, `830dd237` under `1b22a3a`, `d717e4a1` under `6f14643`, `1807a844` under
`b2e5f22`), and no commit of the repository ever hid the cursor natively. The comment over `CURSOR_SETTLE_MS` came
with the page from version 1, where `cursor: none` was WebKit's and worked.

**Fix (the host).** When the page's rule hides the cursor (`chrome.cursorHidden`, after `CURSOR_SETTLE_MS`), it calls
`windowCursorRest`, and on a Mac the host does what a key press does, `setHiddenUntilMouseMoves:YES`
(`fpui_cursor_rest`, fullscreen.m), only when the application is active, the window the player is in now (the main
window or the mini player's panel) is key and on screen, and the pointer is over it with no other window above it
there. The next mouse move brings the arrow back. `FPUI_FS_LOG` prints a `[fpui cursor] rest` line per call with the
reason it was left shown; the `chromelog` step of `FPUI_GLASS_SEQ` now says what the page decided (`cursor
hidden|shown`). Windows is unchanged: `cursor: none` hides it there (gpui_windows draws `Hidden` as no cursor).

**Measured** (macOS 26.5.2, a clean `FPUI_DATA_DIR`, `FPUI_MUTE=1`, the window in front; no synthetic input: the
system refused posted events, so the window was placed around the resting real pointer (`zoom`) or away from it,
the page driven in process (`ptr:`/`hptr:`/`key:` steps), and `CGCursorIsVisible` read every 100 ms for 10 s from
the launch):

| Run | beta.86 (release) | This build |
|---|---|---|
| Rest after the file opens, then a page-level move and rest | shown throughout | hidden 0.2 s into the watch (page t≈950 ms), again after the move; to the end |
| Two presses on the picture through the host's event path | shown throughout | hidden 0.4 s in; to the end |
| Space twice (the page's handler, not gpui's key path) | shown throughout | hidden 0.4 s in; to the end |
| The window small and away from the resting pointer (2 runs) | shown throughout | shown throughout; the host: "the pointer is outside the window" |

In every run the page had `idle 1` and, in this build, `cursor hidden`. **Not checked**: a real mouse move bringing the
arrow back (AppKit's own contract for this call), a pointer over the settings' or a menu's window, native
fullscreen, the mini player, macOS 27.
