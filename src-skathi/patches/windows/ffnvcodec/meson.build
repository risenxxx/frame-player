# nv-codec-headers as a meson subproject (scripts/build-windows-libs.ps1 lays it over the pinned
# source as the wrap's patch_directory). The project is headers only (its own build is a Makefile
# that writes a pkg-config file), so this is the whole of it: the include folder, and the version
# FFmpeg's port checks (>= 12.0.16.0) and mpv's (>= 11.1.5.1).
project('ffnvcodec', version: '12.0.16.1')

ffnvcodec_dep = declare_dependency(
  include_directories: include_directories('include'),
  version: meson.project_version(),
)
meson.override_dependency('ffnvcodec', ffnvcodec_dep)
