#!/bin/sh
# Lays out version 2's Windows install folder for `vpk pack` ("Build and package (Windows)", step 4 of
# the README). Git Bash.
#   src-skathi/scripts/layout-windows.sh OUT_DIR VERSION
# OUT_DIR gets:
#   FramePlayer2.exe       target/release/frameplayer.exe
#   libmpv-2.dll           with msvcp140.dll, vcruntime140.dll, vcruntime140_1.dll beside it: the
#                          patched libmpv (PR #18845 + patches/mpv-d3d11-overlay.diff) and the MSVC
#                          runtime it links dynamically, from MPV_WIN_DIR (default src-skathi/lib-win)
#   av*.dll, sw*.dll,      the FFmpeg SDK's bin (FFMPEG_DIR, default src-skathi/ffmpeg): the thumbnail
#   ffmpeg.exe             decoder's DLLs and the tool casting prepares a file with
#   app.skpk               the payload, held to VERSION
#   resources/             lua/, shaders/, the notices (scripts/stage.mjs)
# app.skpk beside the exe is what makes it an installed copy. CARGO_TARGET_DIR is honoured.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=$1; version=$2
target=${CARGO_TARGET_DIR:-$here/target}
mpvdir=${MPV_WIN_DIR:-$here/lib-win}
ff=${FFMPEG_DIR:-$here/ffmpeg}
payload=$here/app/dist/release/.sk/app.skpk

[ -f "$target/release/frameplayer.exe" ] || { echo "no $target/release/frameplayer.exe (build-windows.sh)" >&2; exit 1; }
[ -f "$payload" ] || { echo "no payload (build-windows.sh payload)" >&2; exit 1; }
[ -d "$here/resources" ] || { echo "no $here/resources (scripts/stage.mjs)" >&2; exit 1; }
for f in libmpv-2.dll msvcp140.dll vcruntime140.dll vcruntime140_1.dll; do
  [ -f "$mpvdir/$f" ] || { echo "no $mpvdir/$f (the Windows libmpv set; MPV_WIN_DIR)" >&2; exit 1; }
done
[ -f "$ff/bin/ffmpeg.exe" ] || { echo "no $ff/bin/ffmpeg.exe (the FFmpeg SDK; FFMPEG_DIR)" >&2; exit 1; }
node "$here/scripts/payload-version.mjs" check "$version" "$payload"

rm -rf "$out"
mkdir -p "$out"
cp "$target/release/frameplayer.exe" "$out/FramePlayer2.exe"
cp "$mpvdir/libmpv-2.dll" "$mpvdir/msvcp140.dll" "$mpvdir/vcruntime140.dll" "$mpvdir/vcruntime140_1.dll" "$out/"
for lib in avcodec avformat avutil swscale swresample avfilter avdevice; do
  n=$(ls "$ff/bin/$lib"-*.dll 2>/dev/null | wc -l)
  [ "$n" -eq 1 ] || { echo "expected one $lib-*.dll in $ff/bin, found $n" >&2; exit 1; }
  cp "$ff/bin/$lib"-*.dll "$out/"
done
cp "$ff/bin/ffmpeg.exe" "$out/"
cp "$payload" "$out/app.skpk"
cp -R "$here/resources" "$out/resources"
echo "laid out $out ($(ls "$out" | wc -l | tr -d ' ') entries)"
