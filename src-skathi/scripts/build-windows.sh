#!/bin/sh
# Builds version 2 on Windows (Git Bash): Skathi's JS packages (once per pin), the payload, the executable.
#   src-skathi/scripts/build-windows.sh            payload + exe (release)
#   src-skathi/scripts/build-windows.sh exe        the exe only
#   src-skathi/scripts/build-windows.sh payload    the payload only
# The payload is held to the Skathi crate's version (check-payload.mjs) before anything uses it.
# FP_VERSION=2.0.0-beta.N is the version written into the payload, the one the settings show
# (payload-version.mjs); unset, it is sk.config.json's. The same number then goes to `vpk pack -v`.
# Needs the FFmpeg SDK in `src-skathi/ffmpeg` and libclang.dll in `src-skathi/tools` (.cargo/config.toml
# points cargo at them), or FFMPEG_DIR and LIBCLANG_PATH naming where they are: an SDK fetched for
# version 1 (`bun run fetch-libs` at the repository root) is in `src-tauri/ffmpeg` and `src-tauri/tools`,
# and is used only when those two variables say so. CARGO_TARGET_DIR is honoured.
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
what=${1:-all}

if [ "$what" != exe ]; then
  node "$here/scripts/fetch-skathi.mjs"
  (cd "$here/app" && bun install --frozen-lockfile && bun run payload)
  node "$here/scripts/check-payload.mjs"
fi
if [ "$what" != payload ]; then
  # Checked here because the build fails late and unclearly without them (ffmpeg-sys's bindings).
  ff=${FFMPEG_DIR:-$here/ffmpeg}
  clang=${LIBCLANG_PATH:-$here/tools}
  if [ ! -d "$ff/include" ] || [ ! -f "$clang/libclang.dll" ]; then
    echo "build-windows.sh: no FFmpeg SDK at $ff, or no libclang.dll in $clang." >&2
    echo "  Version 2 looks in src-skathi/ffmpeg and src-skathi/tools unless FFMPEG_DIR and LIBCLANG_PATH are set." >&2
    echo "  With the SDK version 1 fetched (bun run fetch-libs), either copy src-tauri/ffmpeg and src-tauri/tools" >&2
    echo "  to src-skathi/, or set FFMPEG_DIR=<repository>/src-tauri/ffmpeg and LIBCLANG_PATH=<repository>/src-tauri/tools." >&2
    exit 1
  fi
  (cd "$here" && cargo build --release --locked)
fi
