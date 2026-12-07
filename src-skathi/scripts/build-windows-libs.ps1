# Builds version 2's Windows library set into src-skathi/lib-win and src-skathi/ffmpeg (what they hold:
# patches/windows-libmpv.txt). PowerShell 7 on Windows x64, with Visual Studio's C++ tools and its
# clang component, Python, Git, NASM on PATH (or in its default folder), and meson at the version the
# recipe names (`pip install meson==<version> ninja`). .github/workflows/windows-libs-v2.yml runs it.
#
#   pwsh src-skathi/scripts/build-windows-libs.ps1 [-Work D:\fpwl] [-Resolve]
#
# -Work     the build tree (default: \fpwl on the current drive; a short path, as Windows' path limit
#           is near in shaderc's tree). Deleted and made again on every run.
# -Resolve  take the newest commit of every subproject the recipe does not pin, and write
#           patches/windows/libs.lock from what was taken. Without it the lock decides every
#           subproject and nothing else is downloaded (no WrapDB index is present).
#
# mpv's ci/build-win32.ps1 at the pinned commit is the template; what differs is said where it differs.
param(
  [string]$Work = (Join-Path ([IO.Path]::GetPathRoot((Get-Location).Path)) 'fpwl'),
  [switch]$Resolve
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-StrictMode -Version Latest

$skathi = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$patches = Join-Path $skathi 'patches'
$lockFile = Join-Path $patches 'windows/libs.lock'

# --- the recipe's pins ------------------------------------------------------------------------
$pins = @{}
foreach ($line in Get-Content (Join-Path $patches 'windows-libmpv.txt')) {
  if ($line -match '^\s*(#|$)') { continue }
  $key, $rest = $line.Trim() -split '\s+', 2
  $pins[$key] = @($rest -split '\s+')
}
function Pin([string]$key) {
  if (-not $pins.ContainsKey($key)) { throw "windows-libmpv.txt names no '$key'" }
  return $pins[$key]
}
$mpvUrl, $mpvCommit = Pin 'mpv'
$ffUrl, $ffCommit = Pin 'ffmpeg'
$plUrl, $plCommit = Pin 'libplacebo'
$nvUrl, $nvCommit = Pin 'ffnvcodec'
$vplUrl, $vplCommit = Pin 'vpl'
$amfUrl, $amfSha = Pin 'amf'
$libxml2 = @(Pin 'libxml2')[0]
$mesonWant = @(Pin 'meson')[0]
$recipeOptions = @(Pin 'options')

$mesonHave = (& meson --version).Trim()
if ($mesonHave -ne $mesonWant) { throw "meson $mesonHave; the recipe wants $mesonWant (pip install meson==$mesonWant)" }

# --- the toolchain: Visual Studio's environment, its clang, lld-link ----------------------------
if (-not $env:VSINSTALLDIR) {
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (-not $vs) { throw 'no Visual Studio with the C++ tools' }
  Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
  Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
}
# As mpv's CI: Visual Studio's own clang and CMake, not a standalone LLVM's or Strawberry's.
$env:PATH = ($env:PATH -split ';' | Where-Object {
    $_ -ne 'C:\Program Files\LLVM\bin' -and $_ -ne 'C:\Program Files\CMake\bin' -and $_ -ne 'C:\Strawberry\c\bin'
  }) -join ';'
if (Test-Path 'C:\Program Files\NASM') { $env:PATH += ';C:\Program Files\NASM' }
$env:CC = 'clang'; $env:CXX = 'clang++'
$env:CC_LD = 'lld-link'; $env:CXX_LD = 'lld-link'; $env:RUST_LD = 'lld-link'
$env:WINDRES = 'llvm-rc'
Write-Host "clang: $((& clang --version | Select-Object -First 1))"

# --- mpv at the pinned commit, with our patch -----------------------------------------------------
if (Test-Path $Work) { Remove-Item -Recurse -Force $Work }
New-Item -ItemType Directory -Path $Work | Out-Null
$src = Join-Path $Work 'mpv'
git init -q $src
git -C $src fetch -q --depth 1 $mpvUrl $mpvCommit
git -C $src checkout -q FETCH_HEAD
git -C $src apply --whitespace=nowarn (Join-Path $patches 'mpv-d3d11-overlay.diff')
# Reproducible: lld-link stamps the PE header and SPIRV-Cross its sources with this, not the clock.
$env:SOURCE_DATE_EPOCH = (git -C $src log -1 --format=%ct).Trim()

$sub = Join-Path $src 'subprojects'
New-Item -ItemType Directory -Path $sub -Force | Out-Null
$pkgFiles = Join-Path $sub 'packagefiles'
New-Item -ItemType Directory -Path $pkgFiles | Out-Null
Copy-Item -Recurse (Join-Path $patches 'windows/ffnvcodec') $pkgFiles
Copy-Item -Recurse (Join-Path $patches 'windows/vpl') $pkgFiles
foreach ($d in @('ffmpeg-meson-amf.diff', 'ffmpeg-meson-libvpl.diff', 'ffmpeg-meson-static-deps.diff')) { Copy-Item (Join-Path $patches $d) $pkgFiles }

# AMF's headers, outside subprojects/ (they are no meson project) and checked against the recipe.
$amfArchive = Join-Path $Work 'amf-headers.tar.gz'
Invoke-WebRequest -Uri $amfUrl -OutFile $amfArchive
$got = (Get-FileHash -Algorithm SHA256 $amfArchive).Hash.ToLower()
if ($got -ne $amfSha) { throw "AMF headers: SHA-256 $got, the recipe says $amfSha" }
$amf = Join-Path $Work 'amf'
New-Item -ItemType Directory -Path $amf | Out-Null
# Windows' own tar (bsdtar): Git's GNU tar reads `C:\…` as a remote host.
& "$env:SystemRoot\System32\tar.exe" -xzf $amfArchive --strip-components=1 -C $amf
$amf = $amf -replace '\\', '/'

# --- the wraps ------------------------------------------------------------------------------------
function Write-Wrap([string]$name, [string]$text) {
  Set-Content -Path (Join-Path $sub "$name.wrap") -Value $text.Trim() -NoNewline:$false
}
# The ones the recipe pins. Each git wrap clones the whole history of nothing: one commit.
Write-Wrap 'ffmpeg' @"
[wrap-git]
url = $ffUrl
revision = $ffCommit
depth = 1
clone-recursive = true
diff_files = ffmpeg-meson-amf.diff, ffmpeg-meson-libvpl.diff, ffmpeg-meson-static-deps.diff
[provide]
dependency_names = libavcodec, libavdevice, libavfilter, libavformat, libavutil, libswresample, libswscale
program_names = ffmpeg
"@
Write-Wrap 'libplacebo' @"
[wrap-git]
url = $plUrl
revision = $plCommit
depth = 1
clone-recursive = true
"@
Write-Wrap 'ffnvcodec' @"
[wrap-git]
url = $nvUrl
revision = $nvCommit
depth = 1
patch_directory = ffnvcodec
[provide]
dependency_names = ffnvcodec
"@
Write-Wrap 'vpl' @"
[wrap-git]
url = $vplUrl
revision = $vplCommit
depth = 1
patch_directory = vpl
[provide]
dependency_names = vpl
"@
# No json-c: Fontconfig asks for it unconditionally and optionally (2.18 on, for nothing a library
# needs), forcefallback then builds WrapDB's, and json-c 0.18 does not compile with this clang
# ("Unable to determine size of ssize_t"). This stands in for it and provides nothing, so the
# dependency is not found and Fontconfig goes without, as its build allows.
New-Item -ItemType Directory -Path "$sub/json-c-none" | Out-Null
Set-Content -Path "$sub/json-c-none/meson.build" -Value "project('json-c', 'c', version: '0')"
Write-Wrap 'json-c' "[wrap-file]`ndirectory = json-c-none`n[provide]`ndependency_names = json-c"
$own = @('ffmpeg', 'libplacebo', 'ffnvcodec', 'vpl', 'json-c')

$shadercUrl = 'https://github.com/google/shaderc'
if ($Resolve) {
  # mpv's: the rest at the head of their branches, and what WrapDB has.
  Write-Wrap 'libass' "[wrap-git]`nurl = https://github.com/libass/libass`nrevision = master`ndepth = 1`nclone-recursive = true"
  Write-Wrap 'dav1d' "[wrap-git]`nurl = https://code.videolan.org/videolan/dav1d`nrevision = master`ndepth = 1`nclone-recursive = true`n[provide]`ndav1d = dav1d_dep"
  Write-Wrap 'spirv-cross' "[wrap-git]`nurl = https://github.com/KhronosGroup/SPIRV-Cross`nrevision = main`ndepth = 1`nclone-recursive = true`nmethod = cmake"
  Push-Location $src
  try {
    meson wrap update-db
    foreach ($w in @('expat', 'harfbuzz', 'libpng', 'zlib', 'libxml2')) { meson wrap install $w }
  } finally { Pop-Location }
  $xml = Get-Content (Join-Path $sub 'libxml2.wrap') -Raw
  if ($xml -notmatch "wrapdb_version\s*=\s*$([regex]::Escape($libxml2))-") { throw "WrapDB's libxml2 is not $libxml2" }
  $shadercCommit = (git ls-remote $shadercUrl HEAD).Split("`t")[0]
} else {
  if (-not (Test-Path $lockFile)) { throw "no ${lockFile}: run once with -Resolve" }
  $shadercCommit = $null
  $current = $null; $body = @()
  foreach ($line in @(Get-Content $lockFile) + @('wrap <end>')) {
    if ($line -match '^\s*(#|$)') { continue }
    if ($line -match '^git shaderc_cmake (\S+) ([0-9a-f]{40})$') { $shadercUrl = $Matches[1]; $shadercCommit = $Matches[2]; continue }
    if ($line -match '^wrap (\S+)$') {
      if ($current) { Write-Wrap $current ($body -join "`n") }
      $current = $Matches[1]; $body = @()
      if ($current -eq '<end>') { break }
      if ($own -contains $current) { throw "libs.lock pins $current, which the recipe pins" }
      continue
    }
    if ($line -match '^  (.*)$' -and $current) { $body += $Matches[1]; continue }
    throw "libs.lock: cannot read '$line'"
  }
  if (-not $shadercCommit) { throw 'libs.lock pins no shaderc_cmake' }
}

# shaderc and SPIRV-Cross through meson's CMake module, as mpv's script does (its text, with the
# Vulkan loader, libjxl, aom, subrandr and VapourSynth left out). shaderc's own git-sync-deps then
# fetches glslang, SPIRV-Tools and SPIRV-Headers at the commits its DEPS file names.
$shadercCmake = Join-Path $sub 'shaderc_cmake'
git init -q $shadercCmake
git -C $shadercCmake fetch -q --depth 1 $shadercUrl $shadercCommit
git -C $shadercCmake checkout -q FETCH_HEAD
$shadercCommit = (git -C $shadercCmake rev-parse HEAD).Trim()
Set-Content -Path "$shadercCmake/p.diff" -Value @'
diff --git a/third_party/CMakeLists.txt b/third_party/CMakeLists.txt
index 9e9d8b1..fecab91 100644
--- a/third_party/CMakeLists.txt
+++ b/third_party/CMakeLists.txt
@@ -92,7 +92,11 @@ if (NOT TARGET glslang)
       # Glslang tests are off by default. Turn them on if testing Shaderc.
       set(GLSLANG_TESTS ON)
     endif()
-    set(GLSLANG_ENABLE_INSTALL $<NOT:${SKIP_GLSLANG_INSTALL}>)
+    if (SKIP_GLSLANG_INSTALL)
+      set(GLSLANG_ENABLE_INSTALL OFF)
+    else()
+      set(GLSLANG_ENABLE_INSTALL ON)
+    endif()
     set(ENABLE_HLSL "${SHADERC_ENABLE_HLSL}")
     add_subdirectory(${SHADERC_GLSLANG_DIR} glslang)
   endif()
'@
git -C $shadercCmake apply --ignore-whitespace p.diff
New-Item -ItemType Directory -Path "$sub/shaderc" | Out-Null
Set-Content -Path "$sub/shaderc/meson.build" -Value @"
project('shaderc', 'cpp', version: '2024.1')

python = find_program('python3')
run_command(python, '../shaderc_cmake/utils/git-sync-deps', check: true)

# Pre-generate build-version.inc for SPIRV-Tools. Meson's cmake module doesn't
# support CMake's OBJECT_DEPENDS source file property, so the custom command
# that generates this file is never triggered.
# https://github.com/mesonbuild/meson/issues/9062
run_command(python,
    '../shaderc_cmake/third_party/spirv-tools/utils/update_build_version.py',
    '../shaderc_cmake/third_party/spirv-tools/CHANGES',
    '../shaderc_cmake/third_party/spirv-tools/build-version.inc',
    check: true)

cmake = import('cmake')
opts = cmake.subproject_options()
opts.add_cmake_defines({
    'CMAKE_MSVC_RUNTIME_LIBRARY': 'MultiThreaded',
    'CMAKE_POLICY_DEFAULT_CMP0091': 'NEW',
    'SHADERC_SKIP_INSTALL': 'ON',
    'SHADERC_SKIP_TESTS': 'ON',
    'SHADERC_SKIP_EXAMPLES': 'ON',
    'SHADERC_SKIP_COPYRIGHT_CHECK': 'ON'
})
shaderc_proj = cmake.subproject('shaderc_cmake', options: opts)
shaderc_dep = declare_dependency(dependencies: [
    shaderc_proj.dependency('shaderc'),
    shaderc_proj.dependency('shaderc_util'),
    shaderc_proj.dependency('SPIRV-Tools-static'),
    shaderc_proj.dependency('SPIRV-Tools-opt'),
    shaderc_proj.dependency('glslang'),
])
meson.override_dependency('shaderc', shaderc_dep)
"@
New-Item -ItemType Directory -Path "$sub/spirv-cross-c-shared" | Out-Null
Set-Content -Path "$sub/spirv-cross-c-shared/meson.build" -Value @"
project('spirv-cross', 'cpp', version: '0.59.0')
cmake = import('cmake')
opts = cmake.subproject_options()
opts.add_cmake_defines({
    'CMAKE_MSVC_RUNTIME_LIBRARY': 'MultiThreaded',
    'CMAKE_POLICY_DEFAULT_CMP0091': 'NEW',
    'SPIRV_CROSS_EXCEPTIONS_TO_ASSERTIONS': 'ON',
    'SPIRV_CROSS_CLI': 'OFF',
    'SPIRV_CROSS_ENABLE_TESTS': 'OFF',
    'SPIRV_CROSS_ENABLE_MSL': 'OFF',
    'SPIRV_CROSS_ENABLE_CPP': 'OFF',
    'SPIRV_CROSS_ENABLE_REFLECT': 'OFF',
    'SPIRV_CROSS_ENABLE_UTIL': 'OFF',
})
spirv_cross_proj = cmake.subproject('spirv-cross', options: opts)
spirv_cross_c_dep = declare_dependency(dependencies: [
    spirv_cross_proj.dependency('spirv-cross-c'),
    spirv_cross_proj.dependency('spirv-cross-core'),
    spirv_cross_proj.dependency('spirv-cross-glsl'),
    spirv_cross_proj.dependency('spirv-cross-hlsl'),
])
meson.override_dependency('spirv-cross-c-shared', spirv_cross_c_dep)
"@

# --- FFmpeg's configuration -------------------------------------------------------------------------
# Every decoder, demuxer, parser, bitstream filter, protocol, hardware decoder and filter FFmpeg has
# stays: playback decides what a file needs, and mpv builds filter graphs from the page (the
# onboarding demo's sound, the track mix, a viewer's mpv.conf). What is trimmed is what writes:
$encoders = @(
  'aac', 'eac3', 'ac3',          # casting: AAC for HLS, E-AC-3 for the TV; ac3 is E-AC-3's base (and the test clips' audio)
  'movtext', 'webvtt', 'text',   # casting's subtitles (mov_text's switch is `movtext`): in MP4, beside HLS, as SubRip for DLNA
  'png',                         # mpv's screenshot to the clipboard (JPEG goes through libjpeg)
  'mpeg4', 'h263',               # the test clips the casting and thumbnail tests make (no other software video encoder is LGPL here); h263 is mpeg4's base
  'wrapped_avframe', 'pcm_s16le',  # the null muxer's defaults: `-f null -`, what the encoder check and a decode test write
  'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf'  # "Convert for the TV": the hardware H.264 encoders, best first
)
$muxers = @(
  'mp4', 'mov',                  # casting's prepared copy (mov is mp4's base)
  'hls', 'mpegts', 'webvtt',     # casting's HLS: segments in TS or fMP4, subtitles beside
  'adts', 'latm',                # mpegts' own selections for AAC
  'srt',                         # DLNA's subtitle beside the stream
  'matroska',                    # the test clips
  'spdif',                       # mpv's audio passthrough (Settings, the S/PDIF option)
  'null'                         # the encoder check writes nowhere
)
# libavdevice stays for one device: `lavfi`, the source mpv plays as `av://lavfi:…` (the onboarding
# demo's picture and sound), and casting's encoder check and test clips (`-f lavfi`).
$ff = @(
  '-Dffmpeg:default_library=shared',
  '-Dffmpeg:version3=disabled', '-Dffmpeg:nonfree=disabled',
  '-Dffmpeg:tests=disabled',
  '-Dffmpeg:programs=enabled', '-Dffmpeg:ffmpeg=enabled', '-Dffmpeg:ffplay=disabled', '-Dffmpeg:ffprobe=disabled',
  '-Dffmpeg:sdl2=disabled', '-Dffmpeg:vulkan=disabled',
  '-Dffmpeg:libdav1d=enabled', '-Dffmpeg:libxml2=enabled',
  # No liblzma: FFmpeg reads it only for LZMA-compressed TIFF, and WrapDB's xz builds its `xz` tool,
  # which does not compile here (unistd.h).
  '-Dffmpeg:lzma=disabled',
  # Off in the port by default, and with it CommandLineToArgvW: ffmpeg.exe would read its arguments
  # in the ANSI code page, and a film whose name is not in it would not open.
  '-Dffmpeg:shell32=enabled',
  # NVDEC is off in the port by default: mpv's hwdec=auto-safe tries it after d3d11va and dxva2.
  '-Dffmpeg:ffnvcodec=enabled', '-Dffmpeg:cuda=enabled', '-Dffmpeg:nvenc=enabled', '-Dffmpeg:nvdec=enabled',
  '-Dffmpeg:ff_cuda_llvm=disabled', '-Dffmpeg:ff_cuda_nvcc=disabled', '-Dffmpeg:ff_cuda_sdk=disabled',
  '-Dffmpeg:amf=enabled', '-Dffmpeg:libvpl=enabled', '-Dffmpeg:mediafoundation=enabled',
  '-Dffmpeg:avdevice=enabled', '-Dffmpeg:indevs=disabled', '-Dffmpeg:outdevs=disabled', '-Dffmpeg:lavfi_indev=enabled',
  '-Dffmpeg:encoders=disabled', '-Dffmpeg:muxers=disabled'
) + ($encoders | ForEach-Object { "-Dffmpeg:$($_)_encoder=enabled" }) + ($muxers | ForEach-Object { "-Dffmpeg:$($_)_muxer=enabled" })

# --- configure and build ----------------------------------------------------------------------------
# default_library: static for every subproject, shared for mpv itself (`:`, the top project) and for
# FFmpeg (but not FFmpeg's own subprojects: ffmpeg-meson-static-deps.diff). mpv's CI builds mpv.exe; this builds libmpv, and
# no tests.
Push-Location $src
try {
  meson setup build `
    --wrap-mode=forcefallback `
    -Ddefault_library=static `
    -D:default_library=shared `
    "-Dc_args=-I$amf" `
    -Dlibmpv=true -Dcplayer=false -Dtests=false `
    -Dbuild-date=false `
    @recipeOptions `
    @ff `
    -Dharfbuzz:freetype=enabled `
    -Dlcms2:fastfloat=true -Dlcms2:jpeg=disabled -Dlcms2:tiff=disabled `
    -Dlibass:test=disabled `
    -Dlibjpeg-turbo:tests=disabled `
    -Dlibusb:tests=false -Dlibusb:examples=false `
    -Dlibplacebo:demos=false -Dlibplacebo:lcms=enabled -Dlibplacebo:shaderc=enabled -Dlibplacebo:tests=false `
    -Dlibplacebo:vulkan=disabled -Dlibplacebo:d3d11=enabled `
    -Dlibpsl:tests=false `
    -Dxxhash:inline-all=true -Dxxhash:cli=false `
    -Dluajit:amalgam=true `
    -Damf=enabled -Dd3d11=enabled -Djavascript=enabled -Dwin32-smtc=enabled -Dlua=luajit `
    -Dvulkan=disabled -Dsubrandr=disabled -Dvapoursynth=disabled -Dlibarchive=disabled `
    -Ddrm=disabled -Drubberband=disabled -Dwayland=disabled -Dx11=disabled
  # Only what the set is made of: libmpv and ffmpeg.exe, which links the seven FFmpeg DLLs. Every
  # subproject's own programs, tests and examples are left unbuilt (curl's and zstd's tools, xz,
  # libuv's tests do not compile here and ship nowhere). -k0: every failure in one log.
  ninja -C build -k0 mpv-2.dll subprojects/ffmpeg/ffmpeg.exe
} finally { Pop-Location }

# --- the lock, when this run chose the commits ----------------------------------------------------------
if ($Resolve) {
  $out = @(
    '# Every subproject of the Windows library set that the recipe (windows-libmpv.txt) does not pin:',
    '# written by `build-windows-libs.ps1 -Resolve`, read by every other run. A git wrap is held to the',
    '# commit that run checked out, a WrapDB wrap to its archive hashes. Hashed into the set''s name.',
    "git shaderc_cmake $shadercUrl $shadercCommit"
  )
  foreach ($w in Get-ChildItem $sub -Filter '*.wrap' | Sort-Object Name) {
    $name = $w.BaseName
    if ($own -contains $name) { continue }
    $lines = Get-Content $w.FullName
    # A redirect is meson's own note that a subproject's wrap was promoted from inside another one;
    # it names a file that exists only once that other one is unpacked, so a run that starts from
    # the lock cannot hold it. The wrap it points at is pinned by the subproject that carries it.
    if ($lines -match '^\[wrap-redirect\]') { continue }
    $dir = $name
    foreach ($l in $lines) { if ($l -match '^\s*directory\s*=\s*(\S+)') { $dir = $Matches[1] } }
    $tree = Join-Path $sub $dir
    if (-not (Test-Path $tree)) { Write-Host "lock: $name was not used"; continue }
    if ($lines -match '^\[wrap-git\]') {
      $commit = (git -C $tree rev-parse HEAD).Trim()
      $lines = $lines | ForEach-Object { if ($_ -match '^\s*revision\s*=') { "revision = $commit" } else { $_ } }
    }
    $out += "wrap $name"
    $out += ($lines | Where-Object { $_.Trim() -ne '' } | ForEach-Object { "  $_" })
  }
  Set-Content -Path $lockFile -Value $out
  Write-Host "wrote $lockFile"
}

# --- the set -------------------------------------------------------------------------------------------
$build = Join-Path $src 'build'
$ffBuild = Join-Path $build 'subprojects/ffmpeg'
$ffSrc = Join-Path $sub 'ffmpeg'
$libWin = Join-Path $skathi 'lib-win'
$sdk = Join-Path $skathi 'ffmpeg'
foreach ($d in @($libWin, $sdk)) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }
New-Item -ItemType Directory -Path $libWin, "$sdk/include", "$sdk/lib" | Out-Null

$mpvDll = @(Get-ChildItem $build -Filter 'mpv-*.dll' -File)
if ($mpvDll.Count -ne 1) { throw "expected one mpv-*.dll in $build, found $($mpvDll.Count)" }
# meson names it mpv-2.dll beside an MSVC-style linker; the host loads libmpv-2.dll, as every
# libmpv build for Windows is called.
Copy-Item $mpvDll[0].FullName (Join-Path $libWin 'libmpv-2.dll')

Write-Host 'FFmpeg build tree, what was linked:'
Get-ChildItem $ffBuild -Recurse -File -Include '*.dll', '*.lib', '*.exe' | ForEach-Object { "  $($_.FullName.Substring($ffBuild.Length + 1))" }
$ffLibs = @('avcodec', 'avdevice', 'avfilter', 'avformat', 'avutil', 'swresample', 'swscale')
function One([string]$dir, [string]$filter) {
  $found = @(Get-ChildItem $dir -Filter $filter -File -Recurse)
  if ($found.Count -ne 1) { throw "expected one $filter under $dir, found $($found.Count)" }
  return $found[0].FullName
}
foreach ($l in $ffLibs) {
  Copy-Item (One $ffBuild "$l-*.dll") $libWin
  # The import library, which the thumbnail decoder's bindings link by this name (avcodec.lib).
  Copy-Item (One $ffBuild "$l.lib") "$sdk/lib/"
  # The headers: the source folder's top level (the public ones and some internal ones, which
  # nothing includes), and the two the build generates.
  $inc = New-Item -ItemType Directory -Path "$sdk/include/lib$l"
  Get-ChildItem (Join-Path $ffSrc "lib$l") -Filter '*.h' -File | Copy-Item -Destination $inc
}
# The two headers the build generates (FFmpeg's `make install` puts them beside the others). Looked
# for in the build tree, then the source tree; avconfig.h is included by the public headers.
function Generated([string]$name, [bool]$required) {
  foreach ($dir in @($ffBuild, $ffSrc)) {
    $found = @(Get-ChildItem $dir -Filter $name -File -Recurse)
    if ($found.Count -ge 1) { Copy-Item $found[0].FullName "$sdk/include/libavutil/"; return }
  }
  if ($required) { throw "no $name under $ffBuild or $ffSrc" }
  Write-Warning "no ${name}: the SDK goes without it"
}
Generated 'avconfig.h' $true
Generated 'ffversion.h' $false
Copy-Item (One $ffBuild 'ffmpeg.exe') $libWin
Copy-Item (Join-Path $ffSrc 'COPYING.LGPLv2.1') "$sdk/"

# The MSVC runtime libmpv and FFmpeg link dynamically, from Visual Studio's redistributable folder.
$crt = @(Get-ChildItem (Join-Path $env:VCToolsRedistDir 'x64') -Directory -Filter 'Microsoft.VC*.CRT')
if ($crt.Count -lt 1) { throw "no Microsoft.VC*.CRT under $env:VCToolsRedistDir\x64" }
foreach ($f in @('msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
  Copy-Item (Join-Path $crt[-1].FullName $f) $libWin
}

# --- held to what may ship ----------------------------------------------------------------------------
# Every import of every shipped file is another shipped file or a part of Windows.
$shipped = Get-ChildItem $libWin -File | ForEach-Object { $_.Name.ToLower() }
$bad = @()
foreach ($pe in Get-ChildItem $libWin -File | Where-Object { $_.Extension -in '.dll', '.exe' }) {
  $deps = & dumpbin /nologo /dependents $pe.FullName | Where-Object { $_ -match '^\s+\S+\.dll\s*$' } | ForEach-Object { $_.Trim().ToLower() }
  foreach ($d in $deps) {
    if ($shipped -contains $d) { continue }
    if ($d -like 'api-ms-win-*' -or $d -like 'ext-ms-win-*') { continue }
    if (Test-Path (Join-Path $env:SystemRoot "System32\$d")) { continue }
    $bad += "$($pe.Name) imports $d"
  }
  Write-Host "$($pe.Name): $($deps -join ', ')"
}
if ($bad) { throw "imports nothing ships:`n  $($bad -join "`n  ")" }

# FFmpeg says which license its build is under; anything but 2.1 means a GPL or version 3 part.
$license = (& (Join-Path $libWin 'ffmpeg.exe') -hide_banner -L) -join ' '
if ($license -notmatch 'Lesser General Public License' -or $license -notmatch 'version 2\.1') {
  throw "ffmpeg -L: $license"
}
Get-ChildItem $libWin, $sdk -Recurse -File | Sort-Object FullName | ForEach-Object {
  '{0,12:N0}  {1}' -f $_.Length, $_.FullName.Substring($skathi.Length + 1)
}
