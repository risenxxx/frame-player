# mpv patches for version 2

Version 2 draws through mpv's render API with the gpu-next renderer. Stock mpv has
neither half of that yet, so the libmpv version 2 loads is built from:

1. **mpv PR #18845** ("libmpv: use the gpu-next renderer by default in the render
   API"), the upstream pull request, not kept here. Both patches below were written
   against its head at the time: `aade20e8c` (macOS, `v0.42.0-110-gaade20e8c`) and
   `a98335f5` (Windows). Fetch it with `git fetch https://github.com/mpv-player/mpv
   pull/18845/head` and check out that commit.
2. One patch of ours per platform:

| Patch | Platform | What it adds |
|---|---|---|
| `mpv-vulkan-render-api.diff` | macOS | `MPV_RENDER_API_TYPE_VULKAN` (`include/mpv/render_vk.h`, `video/out/vulkan/libmpv_vk.c`): mpv renders with gpu-next into Vulkan images the caller owns, on MoltenVK. Adds an overlay target (subtitles and OSD apart from the picture) and `picture_layout` (the element's whole layout scaled to the picture image). 9 files |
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

The macOS build links libplacebo (7.398) and MoltenVK. `scripts/build-macos-libs.sh --v2`
(`scripts/build-macos-libs-v2.sh`) builds this libmpv and its whole closure from pinned
sources into `src-skathi/lib`, applying `mpv-vulkan-render-api.diff` to the PR head
above; a development build points `MPV_LIB_DIR` at that directory.

The Windows set is built by `scripts/build-windows-libs.ps1`, in CI by
`.github/workflows/windows-libs-v2.yml`: mpv's own Windows CI recipe at `a98335f5` with
`mpv-d3d11-overlay.diff` applied, every dependency a meson subproject, and FFmpeg built as
DLLs beside `libmpv-2.dll` with `ffmpeg.exe`. Its pins are `windows-libmpv.txt` and
`windows/libs.lock`; `windows/ffnvcodec` and `windows/vpl` are the meson files laid over
two sources that have none (NVIDIA's codec headers, Intel's libvpl dispatcher). Measurements and the
decisions behind both routes: [docs/native-frames.md](../../docs/native-frames.md).
