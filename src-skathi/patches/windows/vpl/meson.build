# Intel's oneVPL dispatcher (libvpl) as a static meson library, so FFmpeg's QSV encoder can link it
# (scripts/build-windows-libs.ps1 lays this over the pinned source as the wrap's patch_directory).
# The sources, the definitions and the include folders are libvpl/CMakeLists.txt's for Windows with
# BUILD_SHARED_LIBS off: no .def file and no version resource, which only the DLL takes. The
# dispatcher finds Intel's runtime (libmfx64-gen.dll, or the older libmfxhw64.dll) at run time; no
# Intel binary ships.
project('vpl', 'c', 'cpp', version: '2.16.0', default_options: ['cpp_std=c++17'])

cxx = meson.get_compiler('cpp')

srcs = files(
  'libvpl/src/windows/main.cpp',
  'libvpl/src/windows/mfx_critical_section.cpp',
  'libvpl/src/windows/mfx_dispatcher.cpp',
  'libvpl/src/windows/mfx_dispatcher_log.cpp',
  'libvpl/src/windows/mfx_driver_store_loader.cpp',
  'libvpl/src/windows/mfx_dxva2_device.cpp',
  'libvpl/src/windows/mfx_function_table.cpp',
  'libvpl/src/windows/mfx_library_iterator.cpp',
  'libvpl/src/windows/mfx_load_dll.cpp',
  'libvpl/src/windows/mfx_win_reg_key.cpp',
  'libvpl/src/mfx_dispatcher_vpl.cpp',
  'libvpl/src/mfx_dispatcher_vpl_loader.cpp',
  'libvpl/src/mfx_dispatcher_vpl_config.cpp',
  'libvpl/src/mfx_dispatcher_vpl_lowlatency.cpp',
  'libvpl/src/mfx_dispatcher_vpl_log.cpp',
  'libvpl/src/mfx_dispatcher_vpl_msdk.cpp',
  'libvpl/src/mfx_config_interface/mfx_config_interface.cpp',
  'libvpl/src/mfx_config_interface/mfx_config_interface_string_api.cpp',
)

system = []
foreach name : ['advapi32', 'cfgmgr32', 'ole32', 'uuid']
  system += cxx.find_library(name)
endforeach

vpl_lib = static_library('vpl', srcs,
  include_directories: include_directories('api', 'libvpl'),
  cpp_args: ['-DMFX_DEPRECATED_OFF', '-DONEVPL_EXPERIMENTAL'],
  dependencies: system,
)

# FFmpeg includes <mfxvideo.h> (configure takes pkg-config's -I…/vpl) and <vpl/mfxdefs.h>, so both
# folders are on its path.
vpl_dep = declare_dependency(
  link_with: vpl_lib,
  include_directories: include_directories('api', 'api/vpl'),
  dependencies: system,
  version: meson.project_version(),
)
meson.override_dependency('vpl', vpl_dep)
