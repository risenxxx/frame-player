---
paths:
  - "src/lib/thumbs.svelte.ts"
  - "src-tauri/src/thumb_service.rs"
  - "src-tauri/src/color.rs"
  - "src-tauri/src/step_engine.rs"
  - "src-tauri/src/crop.rs"
  - "src-skathi/app/src/lib/thumbs.svelte.ts"
  - "src-skathi/src/thumbs.rs"
  - "src-skathi/src/color.rs"
  - "src-skathi/src/crop.rs"
---

# thumbnails — the short form

The short form of [`docs/rules/thumbnails.md`](../../docs/rules/thumbnails.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** The page side (`thumbs.svelte.ts`) holds for both. Version 1 decodes in a sidecar process (`thumb_service.rs`, `step_engine.rs`); version 2's service is `src-skathi/src/thumbs.rs`, the same code with Tauri taken out, beside its own copies of `color.rs` and `crop.rs` (`src-skathi/src/`). The rules for the decode, the colour path and the crop hold for both; a fix to one of those files is made in both generations, each in its own copy. The paths in the tables below are version 1's; version 2's file has the same name under `src-skathi/app/src/`. A change made in one page is not made in the other by itself (`CLAUDE.md`, "Two generations").

## Modules

| Path | What lives there |
|---|---|
| `src-tauri/src/thumb_service.rs` | Seekbar thumbnails: seek to keyframe → decode forward to the exact grid position *only when the keyframe would duplicate the neighbouring cell* (files whose GOP is longer than the grid step used to show one frame for seconds of seekbar) → JPEG, background storyboard, disk cache (`app_cache_dir/thumbs`, magic-versioned, LRU-pruned to 256 MB on every save). A hover maps to the **nearest** cell, and a *resting* cursor gets the frame at its exact position instead of the cell's (`exact` flag on `thumb_get`) — see "The preview must show the frame you land on" below |
| `src-tauri/src/color.rs` | Turning a decoded frame into something a person can look at: the PQ and HLG transfer functions, the IPT inverse Dolby Vision profile 5 needs, the exposure anchors and BT.2020 → BT.709. Pure arithmetic and unit-tested, because every one of its errors is a *plausible* picture in the wrong colour — see "A preview is a decoded frame, and a decoded frame has a colour space" below |

## Rules

- **Whether the sidecar shares mpv's FFmpeg depends on the platform, and the prefix on a log line tells you who is talking.** On macOS `src-tauri/ffmpeg-macos/lib/*.dylib` are **symlinks into `src-tauri/lib/`** (verified with … → [thumbnails](../../docs/rules/thumbnails.md)
- **Background decoding competes with playback — budget it explicitly.** The thumbnail storyboard decodes in *software*, so it degrades the player identically whether mpv's hwdec is on or off; that symmetry is the tell. → [thumbnails](../../docs/rules/thumbnails.md)
- **A preview is a decoded frame, and a decoded frame has a colour space — which the thumbnail service used to ignore entirely.** `scaling::Context::get` was given the two pixel formats and nothing else, so swscale fell back to its … → [thumbnails](../../docs/rules/thumbnails.md)
- **The preview must show the frame you land on, and both halves of that were wrong.** The hover thumbnail comes from a grid whose step is `clamp(duration/240, 0.25, 10)` — 10 s for anything longer than 40 minutes. → [thumbnails](../../docs/rules/thumbnails.md)
- **No storyboard means no space for one.** With thumbnails gated for streams the hover popup was still reserving its 180px frame and filling it gray, which reads as a preview that broke rather than one that was never coming. → [thumbnails](../../docs/rules/thumbnails.md)

## Version 2 only

A rule of version 2's page (`src-skathi/app/src/lib/thumbs.svelte.ts`) and of Skathi's image handling; version 1's popup is one element.

- **Every frame of the preview is an element of its own, and the picture behind the popup must never show through one.** An `<img>` paints nothing until its source decodes, `load` comes before that, and Skathi hands a source back the moment no element shows it — so the last painted frame stays under the newest (`thumbs.base`), shown frames stay as hidden elements until the popup closes (`thumbs.kept`), and the popup stays in the document between hovers. → [thumbnails](../../docs/rules/thumbnails.md)
- **Background reading is lowered on both systems, and what it makes is kept on disk under the thumbnail cache's rules.** `background_qos` is UTILITY on macOS and the thread's background mode on Windows (disk and memory priority too); a job on a Skathi worker takes `background_qos_scoped`, which puts the thread back. The storyboard's `.ktb` is saved at 15 s, 30 s, then every minute while it is made, and on moving to another file; the opening's fingerprints (`intro.rs` `disk`) are kept in `<cache>/intro`, never for a private file, cleared, forgotten and purged with the thumbnails. → [thumbnails](../../docs/rules/thumbnails.md)
- **Every read outside playback has a budget, and the start screen keeps what it decoded.** Each session is opened with an interrupt callback (`ReadGuard`) that stops reads once `STALL_BYTES` (a poster: `POSTER_STALL_BYTES`) go by without a packet — a hole of an incomplete download made Matroska resync through 10.7 GiB of zeros for 22 s — and a poster also has `POSTER_DEADLINE`; the start screen files what it decodes as the entry's `.fpp` and remembers a file that gives none (`.fpx`, by size and mtime), under the posters' purge rules. → [thumbnails](../../docs/rules/thumbnails.md)

## Commands

Sidecar smoke tests (both engines: stepping + thumbnails). Generate the fixture with the bundled ffmpeg:

```bash
src-tauri/ffmpeg/bin/ffmpeg.exe -f lavfi -i testsrc2=duration=60:size=1280x720:rate=30 -c:v mpeg4 -q:v 5 test.mp4
cd src-tauri && FP_TEST_VIDEO=<abs path to test.mp4> cargo test --lib -- --nocapture
```

(The LGPL ffmpeg build has **no GPL encoders** — use `mpeg4`, not libx264.)

A colour change cannot be checked by an assertion — a thumbnail of the right size in the wrong hue passes every one that can be written — so `thumb_smoke` takes the positions and writes the JPEGs out for looking at:

```bash
cd src-tauri && FP_TEST_VIDEO=<abs path> FP_TEST_POS=600,1200,2100 FP_TEST_DUMP=/tmp/thumbs \
  cargo test --lib thumb_smoke -- --nocapture
```

**Version 2, the exact frame under a resting cursor** comes from a second libmpv core where the host has one
(`src-skathi/src/macos/preview*.rs`, ROADMAP-v2 V2-12), and from this service where it has not or the core refuses:
a link, a file still downloading. The core is made with playback's crop and aspect, so its frame has the shape of the popup's box. It writes nothing to disk and works only when a viewer
rests on the seekbar, so the private-file rules and the background budget hold for it by construction; the
storyboard, the posters and everything unasked stay here.

**Version 2, the storyboard of an HDR file playing as HDR** is drawn on that same layer, not by the page:
each cell of an HDR file has a second picture, PQ in BT.2020 (`color::yuv444_16_to_pq`, cache v7), which
is the signal the preview core writes there, so the cell and the exact frame meet in the same light. The
page asks `thumbLayered` at each hover and then `thumbShow` instead of `thumbGet`, and tells the layer the
order of its requests first (`previewAsked`), so a late answer never covers a newer one. An SDR file, or
any file the host does not show as HDR, keeps the page's JPEGs.

**On Windows the cell is tone-mapped as mpv maps the picture** before it goes on the layer
(`src-skathi/src/windows/tonemap.rs`): there the core, like playback, draws to the display's peak, so an
unmapped cell of a master above that peak was up to four times brighter than the exact frame replacing it.
The model is libplacebo's colour map transcribed (spline curve per cone with the max-RGB film blend, and the
perceptual gamut map, which runs for every P3 master), with every value read from playback's mpv
(`read_params`), never assumed; it is baked into a 3D table per file and target. A change of mpv's
tone-mapping options, of the target or of the libmpv build changes what the cell must match: a setting the
model does not reproduce leaves the cells unmapped (logged), and a new libplacebo means checking the shader
again (`msg-level=all=trace` through `FPUI_PREVIEW_EXTRA` prints it) and the pattern numbers in ROADMAP-v2
V2-12 step 5. macOS needs none of it: its core writes PQ without tone mapping.
