# mpv patches for version 2

Version 2 draws through mpv's render API with the gpu-next renderer. Stock mpv has
neither half of that yet, so the libmpv version 2 loads is built from:

1. **mpv PR #18845** ("libmpv: use the gpu-next renderer by default in the render
   API"), the upstream pull request, not kept here. Both patches below were written
   against its head at the time: `aade20e8c` (macOS, `v0.42.0-110-gaade20e8c`) and
   `a98335f5` (Windows). Fetch it with `git fetch https://github.com/mpv-player/mpv
   pull/18845/head` and check out that commit.
2. One patch of ours per platform, and on macOS a second, applied after it:

| Patch | Platform | What it adds |
|---|---|---|
| `mpv-vulkan-render-api.diff` | macOS | `MPV_RENDER_API_TYPE_VULKAN` (`include/mpv/render_vk.h`, `video/out/vulkan/libmpv_vk.c`): mpv renders with gpu-next into Vulkan images the caller owns, on MoltenVK. Adds an overlay target (subtitles and OSD apart from the picture) and `picture_layout` (the element's whole layout scaled to the picture image). 9 files |
| `mpv-vtsuperres.diff` | macOS | The `vtsuperres` video filter (`video/filter/vf_vtsuperres.m`): VideoToolbox's low-latency super resolution (macOS 26, Apple silicon), x2, for 8-bit and 10-bit SDR 4:2:0 sources up to 960×960; VideoToolbox frames out, which the renderer maps without a copy. A frame it cannot take passes through, the reason in `vf-metadata/<label>`. Exports `mpv_fp_vtsuperres_support` for the host. Tells the user filters where an hr-seek is going and where playback ends (`MP_FILTER_COMMAND_SET_START_PTS`, from `player/playloop.c`), so that the frames the player will drop are not enlarged, while the last frame before an `end`, `length` or A–B mark that a seek past it shows still is. A session starts on a queue of its own, in a reference-counted state, so removing the filter never waits for it. Built only with the macOS 26 SDK; the library loads on macOS 15, where the filter passes everything through. 9 files |
| `mpv-d3d11-overlay.diff` | Windows | `MPV_RENDER_PARAM_D3D11_OVERLAY_FBO` (`render_d3d11.h`): subtitles and OSD drawn for a size the caller names into a second texture, left out of the picture. 7 files |

And three patches to a dependency of the Windows build, applied in this order:

| Patch | Platform | What it adds |
|---|---|---|
| `ffmpeg-meson-amf.diff` | Windows | To the same port: its AMF check stores 1 or 0, as every other check does, instead of a boolean, which the checks after it took for "not found": a requested AMF stopped the configuration |
| `ffmpeg-meson-libvpl.diff` | Windows | To the GStreamer meson port of FFmpeg (8.1): sets `libmfx` when libvpl is found, as FFmpeg's own `configure` does. Without it the port builds no QSV encoder at all |
| `ffmpeg-meson-static-deps.diff` | Windows | To the same port: a library FFmpeg's build takes from a subproject (dav1d, libxml2, zlib, bzip2) is built static, to be linked into FFmpeg's DLLs; given a shared FFmpeg meson built each as a DLL of its own |

Without the patch a route still runs: macOS `FPUI_ROUTE=gl` uses version 1's
libmpv; on Windows the host sees that the overlay target is missing and draws
subtitles into the picture.

And one patch to libplacebo, on macOS, applied right after its checkout:

| Patch | Platform | What it changes |
|---|---|---|
| `libplacebo-import-driver-props.diff` | macOS | `pl_vulkan_import` reads the device's `VkPhysicalDeviceDriverProperties` into `vk->driver_props`, as `pl_vulkan_create` does. 1 file: `src/vulkan/context.c` |

### `libplacebo-import-driver-props.diff`, why

mpv's Vulkan render API gives libplacebo the host's VkDevice through `pl_vulkan_import`,
which never filled `vk->driver_props`, so `driverID` was 0 on an imported device and every
workaround keyed on the driver was off. The one that matters here is MoltenVK's: libplacebo
waits on a VkFence per command rather than on the queue's timeline semaphore, because
MoltenVK reports timeline values reached too early (KhronosGroup/MoltenVK#2697, libplacebo
33b5dfa). Without it a pass's command looked finished while the GPU had not run it yet; the
pass's one-shot vertex buffer (`pl_pass_run_vbo`) was freed, and the next pass of the same
frame (each pass is submitted on its own) wrote its vertices into the same memory. The
earlier pass was then drawn with another pass's vertices: for one frame, triangles along
the diagonals of the picture and of its quarters, stairs of 64×32-source-pixel blocks, a
sheared grey or green copy of the frame. Fullscreen made it frequent, a window rare: the
upscaling chain behind a 3× enlargement is many more passes.

Measured on an M5 (MoltenVK 1.4.2, libplacebo at the pin), with an offscreen harness that
drives libmpv's Vulkan render API into 5120×2880 IOSurfaces at 30 fps and inspects every
frame: 24 corrupted frames in 18,000 without the patch, none with it; and in the app,
fullscreen, 5 in 10 minutes without it and none in 40 minutes with it.

Drop it when libplacebo reads the driver properties on import itself (not in its master
at the time of writing).

The macOS build links libplacebo (7.398) and MoltenVK. `scripts/build-macos-libs.sh --v2`
(`scripts/build-macos-libs-v2.sh`) builds this libmpv and its whole closure from pinned
sources into `src-skathi/lib`, applying `mpv-vulkan-render-api.diff` to the PR head
above and `mpv-vtsuperres.diff` after it, and `libplacebo-import-driver-props.diff` to
libplacebo; a development build points `MPV_LIB_DIR` at that directory.

The Windows set is built by `scripts/build-windows-libs.ps1`, in CI by
`.github/workflows/windows-libs-v2.yml`: mpv's own Windows CI recipe at `a98335f5` with
`mpv-d3d11-overlay.diff` applied, every dependency a meson subproject, and FFmpeg built as
DLLs beside `libmpv-2.dll` with `ffmpeg.exe`. Its pins are `windows-libmpv.txt` and
`windows/libs.lock`; `windows/ffnvcodec` and `windows/vpl` are the meson files laid over
two sources that have none (NVIDIA's codec headers, Intel's libvpl dispatcher). Measurements and the
decisions behind both routes: [docs/native-frames.md](../../docs/native-frames.md).

### `vtsuperres`, measured

M3 Max, macOS 26.5, a 3400×2000 window, hardware decoding. The processor takes
only x2 on macOS 26.5 (`supportedScaleFactorsForFrameWidth:frameHeight:` answers
nothing for 1280×720 and above), only `'420v'`, and a size the class bounds by
`maximumDimensions` (960×960) and `minimumDimensions` (96×96). The first session in
a process takes about 0.5 s (the model is loaded; up to 1.5 s seen in a probe), later
ones 20–65 ms; frames pass through meanwhile. `vf remove` during that start used to wait
for its end on the caller's thread, the page's: 252 ms measured on a cold start, and
549–573 ms with the start held at 800 ms on purpose; it no longer waits (0.4–23 ms, the
chain's rebuild, in the same runs). Per frame: 2.1–3.5 ms on average, 5.7 ms at
most outside a start, for 480p, 576p and 540p at 24 and 60 fps, with no dropped,
delayed or mistimed frame. A frame-back-step costs 31–33 ms with the filter against
22 ms without (215 ms before the filter learned where an hr-seek goes). The full
`VTSuperResolutionScaler` was measured too and left out: x4 only, 156 ms a frame at
480p and 590 ms at 1080p.

Open: mpv's `window` screenshot mode, taken in the first seconds after an exact seek
while paused, drew the top rows of the picture black with a band of noise in 5 runs of
5 with the frame-skipping on and 0 of 3 with it off. The screen showed the right
picture each time (captured by the system), and the `video` and `subtitles` modes,
the two the player uses, were right.
