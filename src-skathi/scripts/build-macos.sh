#!/bin/sh
# Builds version 2 on macOS: Skathi's JS packages (once per pin), the payload, the executable.
#   src-skathi/scripts/build-macos.sh            payload + exe (release)
#   src-skathi/scripts/build-macos.sh exe        the exe only
#   src-skathi/scripts/build-macos.sh payload    the payload only
# Needs the FFmpeg SDK at `src-skathi/ffmpeg-macos` (scripts/build-macos-libs.sh --v2 makes it);
# FFMPEG_DIR overrides where it is. CARGO_TARGET_DIR is honoured.
# FP_VERSION=2.0.0-beta.N is the version written into the payload, the one the settings show
# (payload-version.mjs); unset, it is sk.config.json's. bundle-macos.sh refuses any other number.
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
what=${1:-all}

export FFMPEG_DIR=${FFMPEG_DIR:-$here/ffmpeg-macos}
export LIBCLANG_PATH=${LIBCLANG_PATH:-/Library/Developer/CommandLineTools/usr/lib}
export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-13.0}

if [ "$what" != exe ]; then
  node "$here/scripts/fetch-skathi.mjs"
  (cd "$here/app" && bun install --frozen-lockfile)
  # bun may reinstall another checkout's copy of the packages (skathi-version.mjs): once more from
  # the tarballs, then stop rather than build a payload the host refuses to start.
  if ! node "$here/scripts/skathi-version.mjs" installed; then
    node "$here/scripts/skathi-version.mjs" drop
    (cd "$here/app" && bun install --frozen-lockfile)
    node "$here/scripts/skathi-version.mjs" installed
  fi
  (cd "$here/app" && bun run payload)
  node "$here/scripts/skathi-version.mjs" payload
fi
if [ "$what" != payload ]; then
  [ -d "$FFMPEG_DIR/include" ] || { echo "no FFmpeg SDK at $FFMPEG_DIR (scripts/build-macos-libs.sh --v2, or set FFMPEG_DIR to one)" >&2; exit 1; }
  (cd "$here" && cargo build --release)
fi
