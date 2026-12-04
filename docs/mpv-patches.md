# Patching libmpv for the frame player

The changes to libmpv itself that would help the player, why each one is worth
doing, and what building and keeping our own libmpv would cost. None of it is
done yet; the order at the end is the suggested one. ROADMAP 40 points here.

**mpv's hot path is already as fast as it will get.** FFmpeg decodes, libplacebo
presents, and a fork changes neither. The time a fork can save is **interaction
latency**: a step back, an exact seek, a hover preview, giving the decoder back
to the hardware. Every item below is a workaround that already exists in our
code, where an mpv change would replace it.

## Not a fork: a patch stack

`patches/` already holds two patches against a pinned mpv release, and
`scripts/build-macos-libs.sh` applies every `patches/mpv-<version>-*.patch` in
order. Keep that shape rather than maintaining a branch of mpv:

- **One patch, one concern, written so it could go upstream.** A small patch in
  `player/`, `video/` or `command.c` rebases across a release with moderate
  conflicts. A patch upstream accepts costs nothing from then on.
- **Send upstream whatever upstream would take.** In the list below, items 2, 4,
  5, 7 and 8 are general enough. Items 1, 3 and 6 would likely stay ours, which
  makes them a cost at every mpv release.
- **The LGPL obligation is already met.** The patches are published in this
  repository, beside the build script that applies them.

### What maintaining it costs

mpv publishes about two releases a year. Moving a stack of small patches to a
new release is hours to a day of work, much of which AI can do. **The real cost
is re-verifying the behavior, not resolving the conflicts.** The frame-stepping
traps in [rules/mpv-playback.md](rules/mpv-playback.md) were each caught only
by the in-app driver, on real files, with measurements. A patch that touches
seeking, stepping or the decoder has to go through that again after every bump.
A unit test inside mpv would not have caught any of those traps.

## First, the step that needs no mpv patch

**Replace `libmpv-wrapper` with direct bindings to libmpv's C API.** The two
crash rules at the top of [architecture.md](architecture.md) are bugs in the
wrapper, not in mpv:

- `node` reads and observations corrupt the stack in the wrapper's
  deserialiser;
- a broadcast `script-message` crashes in its client-message serializer.

Rust can call `mpv_get_property`, `mpv_observe_property` and
`mpv_wait_event` directly, through `libmpv-sys` or our own bindings. The
wrapper comes in through `tauri-plugin-libmpv` (Cargo) and
`tauri-plugin-libmpv-api` (npm), so the change means forking or replacing
that plugin, and building mpv is not part of it. Two gains:

- `track-list`, `chapter-list` and friends can then be read in one `node` call
  instead of a chain of sub-property reads, which also removes the sequence
  guard `loadTracks()` needs.
- The event loop is ours. It can drain mpv's queue as fast as it fills and
  coalesce property changes itself, which is most of what "mirrors go stale on
  `queue-overflow`" is about. `resyncState()` stays as the safety net.

## The patches

Each entry names the workaround it would retire. The measurements behind them
are in [rules/mpv-playback.md](rules/mpv-playback.md) and
[rules/thumbnails.md](rules/thumbnails.md).

### 1. A cache of shown frames for stepping back

**The largest gain, and the largest patch.** A step back today is either a
native `frame-back-step`, which is an exact seek from the preceding keyframe
(made faster by moving the session to software decoding), or
`play-direction=backward` with a reversal buffer that has to hold a whole
group, up to 4 GiB at 4K, sized by `frame_step_probe` and checked by
`landedRight`.

The patch would keep a ring of the last N frames the VO presented, in GPU
memory or downscaled, plus their pts. A `frame-back-step` that lands inside the
ring is answered from it with no seek and no decode, so the first dozens of
steps back become one frame period each. Outside the ring, behavior is as
today. The open questions are memory (a budget the app sets, like
`video-reversal-buffer`), hardware frames (the ring has to hold copies, not
references into the decoder's pool) and what an `af`/`vf` chain change does to
it (drop the ring).

### 2. Queue a step instead of dropping it during an exact seek

`add_step_frame` ignores a `frame-back-step` while `hrseek_active`. In the app,
the first step of every session left the picture where it was, so the
software-decoder swap now waits for its own seek before stepping. Queuing the
step until the seek lands is a patch of a few lines, and upstream would likely
take it.

### 3. Hand the decoder back to the hardware at a keyframe

A runtime `hwdec` change re-initialises the decoder at once. During playback the
new decoder is fed the middle of a group, which a hardware AV1 or VP9 decoder
fails on, and mpv then keeps software for the rest of the file. That is why the
decoder only comes back while paused, and a resume after stepping costs up to
**1.6 s** (`frameStepBeforePlay`). A hand-over that waits for the next keyframe
packet before switching, and that does not mark hardware as attempted, would let
the decoder come back during playback with no wait. A hand-over at a keyframe
from outside mpv was tried, and it left `hwdec-current` at `no`. It has to
happen inside the decoder wrapper (`vd_lavc.c`).

### 4. Say so when the reversal buffer overflows

An overflowing `video-reversal-buffer` is silent and lands the position seconds
away (39.9 → 33.5 at 4K). Every backward step is therefore verified from
outside. A log line already exists; a property or an event (for example
`reversal-overflow`) would replace the check with a notification.

### 5. Set several properties in one frame

Two `set_property` calls let the VO redraw between them, so zoom and pan go
through `zoompan.lua` on mpv's own thread. A command like
`set-properties video-zoom=… video-pan-x=… video-pan-y=…`, applied under one
lock before the next redraw, would retire the script, and it would serve any
other pair that has to land together.

### 6. Hover previews from inside libmpv

The seekbar storyboard is decoded by the FFmpeg sidecar (`thumb_service.rs`),
which has to rebuild mpv's colour handling (`color.rs`). For Dolby Vision
profile 5 it can only approximate, since libavcodec does not apply the RPU and
libplacebo does. On a torrent the sidecar also reads the same bytes a second
time.

A second, low-priority decoder inside libmpv would reuse the demuxer cache and
render through libplacebo at preview size, with the same colour as playback by
construction. It would be exposed as a command that returns an image for a
timestamp. This is the patch that conflicts most with upstream changes. Do it
only if colour or torrent reads turn out to matter more than that cost.

### 7. The keyframe index as a property

`frame_step_probe` reads packets and key flags to learn the group length around
the position, and the seek rules depend on what an exact seek will cost. The
demuxer already knows the index for most containers. A read-only property such
as `keyframes-near/<pts>` would let seeking and stepping plan without a probe of
our own.

### 8. An event for every presented frame

A frame-step is confirmed today by re-reading `time-pos` (`waitMovedFrom`),
because the observer folds a step back and a step forward into no event. The
watch-together reconciler would also want the exact presentation time. An
opt-in event carrying the pts and the vsync time of each presented frame would
answer both. It must be opt-in, because it costs an event per frame.

## Building it

**macOS already builds libmpv from source**: `scripts/build-macos-libs.sh`,
run by the `macos-libs` workflow. It needs Xcode Command Line Tools, Homebrew,
meson, ninja, nasm, and libplacebo, libass and luajit from Homebrew. It must run
on macOS 15 because of the `minos` floor. A patch there is one more file in
`patches/`.

**Windows is the new work.** libmpv comes prebuilt today (the LGPL set from
`zhongfly/mpv-winbuild`), so a patch would reach macOS only. Patching it means
building the whole dependency tree ourselves. The usual route is a mingw-w64
cross-build on Linux with `mpv-winbuild-cmake`, covering FFmpeg (LGPL
configuration), libplacebo, shaderc and SPIRV-Cross for d3d11, libass and the
rest. It is needed for both x64 and ARM64, cached as a content-addressed
artifact the way the macOS set is.

Rough times, **estimated, not measured**: mpv alone compiles in a few minutes
on either platform. FFmpeg takes 5–10 minutes. A first Windows dependency-tree
build is one to two hours or more, and a cached rebuild is tens of minutes.
Replace these with measured numbers when the workflow exists.

## Suggested order

1. Direct libmpv bindings in place of the wrapper. No mpv build is needed, and
   it retires two crash rules.
2. The small patches meant for upstream: 2, 4, 5, 7, 8.
3. The Windows libmpv build in CI. Until it exists, every patch is macOS-only,
   and a player that behaves differently on the two platforms is worse than
   one that is uniformly slower.
4. The frame cache for stepping back (1), then the keyframe hand-over (3).
5. Previews inside libmpv (6), only if the sidecar's costs justify it.
