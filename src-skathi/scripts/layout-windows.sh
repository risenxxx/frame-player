#!/bin/sh
# Lays out version 2's Windows install folder for `vpk pack` ("Build and package (Windows)", step 4 of
# the README). Git Bash.
#   src-skathi/scripts/layout-windows.sh OUT_DIR VERSION
# OUT_DIR gets:
#   FramePlayer2.exe       target/release/frameplayer.exe
#   everything in the      the Windows library set (patches/windows-libmpv.txt), from MPV_WIN_DIR (default
#   library set's lib-win  src-skathi/lib-win): libmpv-2.dll (PR #18845 + patches/mpv-d3d11-overlay.diff);
#                          the seven FFmpeg DLLs it, the thumbnail decoder and ffmpeg.exe share; ffmpeg.exe,
#                          the tool casting prepares a file with; the MSVC runtime they link dynamically
#   app.skpk               the payload, held to VERSION
#   resources/             lua/, shaders/, the notices (scripts/stage.mjs)
# app.skpk beside the exe is what makes it an installed copy. CARGO_TARGET_DIR is honoured.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=$1; version=$2
target=${CARGO_TARGET_DIR:-$here/target}
mpvdir=${MPV_WIN_DIR:-$here/lib-win}
payload=$here/app/dist/release/.sk/app.skpk

[ -f "$target/release/frameplayer.exe" ] || { echo "no $target/release/frameplayer.exe (build-windows.sh)" >&2; exit 1; }
[ -f "$payload" ] || { echo "no payload (build-windows.sh payload)" >&2; exit 1; }
[ -d "$here/resources" ] || { echo "no $here/resources (scripts/stage.mjs)" >&2; exit 1; }
for f in libmpv-2.dll ffmpeg.exe msvcp140.dll vcruntime140.dll vcruntime140_1.dll; do
  [ -f "$mpvdir/$f" ] || { echo "no $mpvdir/$f (the Windows library set; MPV_WIN_DIR)" >&2; exit 1; }
done
for lib in avcodec avformat avutil swscale swresample avfilter avdevice; do
  n=$(ls "$mpvdir/$lib"-*.dll 2>/dev/null | wc -l)
  [ "$n" -eq 1 ] || { echo "expected one $lib-*.dll in $mpvdir, found $n" >&2; exit 1; }
done
node "$here/scripts/payload-version.mjs" check "$version" "$payload"

rm -rf "$out"
mkdir -p "$out"
cp "$target/release/frameplayer.exe" "$out/FramePlayer2.exe"
cp "$mpvdir"/*.dll "$mpvdir/ffmpeg.exe" "$out/"
cp "$payload" "$out/app.skpk"
cp -R "$here/resources" "$out/resources"
echo "laid out $out ($(ls "$out" | wc -l | tr -d ' ') entries)"
