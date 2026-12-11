#!/bin/sh
# Lays out version 2's app bundle from a release build, for `vpk pack` to sign and package.
#   src-skathi/scripts/bundle-macos.sh OUT_DIR VERSION
# makes OUT_DIR/Frame Player 2.app:
#   Contents/MacOS/FramePlayer2           target/release/frameplayer, debug info stripped, its run
#                                         path @executable_path/../Frameworks only
#   Contents/Frameworks/                  src-skathi/lib (scripts/build-macos-libs.sh --v2): libmpv,
#                                         its closure, FFmpeg, the Vulkan loader, MoltenVK
#   Contents/Helpers/ffmpeg               src-skathi/ffmpeg-macos/bin/ffmpeg, the same script's: the
#                                         FFmpeg command-line tool casting prepares a file with (a
#                                         shim over the FFmpeg libraries in Frameworks, its run path
#                                         @executable_path/../Frameworks only)
#   Contents/Info.plist                   with the file types of file-types.json (scripts/file-types.mjs)
#   Contents/Resources/                   lua/, shaders/, the notices, app.skpk, icon.icns
#                                         (src-skathi/icons), vulkan/icd.d/MoltenVK_icd.json
# The executable is `FramePlayer2`, on both systems: what a process list shows, and vpk's main executable.
# Nothing is signed for distribution here (vpk signs); edited Mach-O files get an ad-hoc signature.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=$1; version=$2
target=${CARGO_TARGET_DIR:-$here/target}
app="$out/Frame Player 2.app"
c="$app/Contents"

[ -f "$here/lib/libmpv.dylib" ] || { echo "no $here/lib (scripts/build-macos-libs.sh --v2)" >&2; exit 1; }
[ -x "$here/ffmpeg-macos/bin/ffmpeg" ] || { echo "no $here/ffmpeg-macos/bin/ffmpeg (scripts/build-macos-libs.sh --v2)" >&2; exit 1; }
[ -f "$here/app/dist/release/.sk/app.skpk" ] || { echo "no payload (scripts/build-macos.sh)" >&2; exit 1; }
# A payload from another sk than the crate's makes an app that does not start (skathi-version.mjs).
node "$here/scripts/skathi-version.mjs" payload
# The settings show the payload's version, the package carries this one: they are one number.
node "$here/scripts/payload-version.mjs" check "$version"
rm -rf "$app"
mkdir -p "$c/MacOS" "$c/Frameworks" "$c/Helpers" "$c/Resources/vulkan/icd.d"

cp "$target/release/frameplayer" "$c/MacOS/FramePlayer2"
strip -S "$c/MacOS/FramePlayer2"
otool -l "$c/MacOS/FramePlayer2" | awk '/cmd LC_RPATH/{getline;getline;print $2}' | while read -r rp; do
  case "$rp" in /usr/lib/*) ;; *) install_name_tool -delete_rpath "$rp" "$c/MacOS/FramePlayer2" ;; esac
done
install_name_tool -add_rpath @executable_path/../Frameworks "$c/MacOS/FramePlayer2"
codesign --force --sign - "$c/MacOS/FramePlayer2" 2>/dev/null

cp "$here"/lib/*.dylib "$c/Frameworks/"

# The FFmpeg command-line tool (src/cast/prepare.rs `ffmpeg_bin`). The library build gives it the run
# path of a development tree (@executable_path/lib); here its libraries are in Frameworks.
cp "$here/ffmpeg-macos/bin/ffmpeg" "$c/Helpers/ffmpeg"
chmod 755 "$c/Helpers/ffmpeg"
otool -l "$c/Helpers/ffmpeg" | awk '/cmd LC_RPATH/{getline;getline;print $2}' | while read -r rp; do
  install_name_tool -delete_rpath "$rp" "$c/Helpers/ffmpeg"
done
install_name_tool -add_rpath @executable_path/../Frameworks "$c/Helpers/ffmpeg"
codesign --force --sign - "$c/Helpers/ffmpeg" 2>/dev/null
# It runs from the bundle with the bundle's libraries, and it is the LGPL build the notices describe.
ff_version=$("$c/Helpers/ffmpeg" -hide_banner -version)
case "$ff_version" in
  *--enable-gpl*|*--enable-nonfree*|*--enable-version3*) echo "the bundled ffmpeg is not the LGPL build" >&2; exit 1 ;;
esac
case "$ff_version" in *--disable-gpl*) ;; *) echo "the bundled ffmpeg does not say how it was configured" >&2; exit 1 ;; esac
# The ICD file names MoltenVK relative to itself.
sed 's#"library_path": *"[^"]*"#"library_path": "../../../Frameworks/libMoltenVK.dylib"#' \
  "$here/lib/MoltenVK_icd.json" > "$c/Resources/vulkan/icd.d/MoltenVK_icd.json"
grep -q '"../../../Frameworks/libMoltenVK.dylib"' "$c/Resources/vulkan/icd.d/MoltenVK_icd.json"

cp -R "$here/resources/lua" "$here/resources/shaders" "$c/Resources/"
# Onboarding's backdrop and its music travel in shaders/: a bundle without them has a silent or no setup.
test -f "$c/Resources/shaders/onboarding-sun.glsl"
test -f "$c/Resources/shaders/onboarding-sun-detail.glsl"
test -f "$c/Resources/shaders/onboarding-ambience.ogg"
cp "$here/resources/LICENSE" "$here/resources/THIRD-PARTY-NOTICES.md" "$c/Resources/"
cp "$here/app/dist/release/.sk/app.skpk" "$c/Resources/"
cp "$here/icons/icon.icns" "$c/Resources/icon.icns"

# The file types the player opens and the type declarations they need (file-types.json, one list
# with the default-app commands and the Windows registration).
doc_types=$(node "$here/scripts/file-types.mjs" plist)
# LSEnvironment: MallocLargeCache=0 stops the allocator keeping freed large blocks (decoded
# frames, pictures; a 4K frame is ~12 MB) as cached memory the process is still charged for. Measured
# on an M-series Mac: the start screen ~265 -> ~185 MB, 1080p ~840 -> ~720 MB, 4K with seeking
# ~1000 -> ~830 MB, with no measurable CPU cost and no dropped frames. The allocator reads it
# before main(), so it has to come from the launch; LaunchServices applies it to Finder, Dock and
# `open` launches, Velopack's restart included (it relaunches through /usr/bin/open). A copy run
# from a terminal does not get it and behaves as before. Undocumented: a macOS that drops the
# variable just keeps the cache again.
cat > "$c/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>app.frameplayer2</string>
  <key>CFBundleName</key><string>Frame Player 2</string>
  <key>CFBundleDisplayName</key><string>Frame Player 2</string>
  <key>CFBundleExecutable</key><string>FramePlayer2</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.entertainment</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>app.frameplayer2</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>frameplayer2</string>
      </array>
    </dict>
  </array>
  <key>LSEnvironment</key>
  <dict>
    <key>MallocLargeCache</key><string>0</string>
  </dict>
  <key>NSLocalNetworkUsageDescription</key><string>Frame Player 2 looks for televisions and media receivers on your network so it can play videos on them.</string>
  <key>NSBonjourServices</key>
  <array>
    <string>_googlecast._tcp</string>
    <string>_airplay._tcp</string>
  </array>
$doc_types
</dict>
</plist>
PLIST
plutil -lint -s "$c/Info.plist"

# Nothing outside the bundle and the system: every non-system reference is @rpath or @loader_path.
for f in "$c/MacOS/FramePlayer2" "$c/Helpers/ffmpeg" "$c"/Frameworks/*.dylib; do
  if otool -L "$f" | tail -n +2 | awk '{print $1}' | grep -vE '^(/usr/lib/|/System/|@rpath/|@loader_path/)'; then
    echo "$f links something outside the bundle" >&2; exit 1
  fi
done
du -sh "$app"
