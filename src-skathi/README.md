# Version 2: the interface on Skathi

Version 2 is the player's interface drawn by
[Skathi](https://github.com/argon-chat/skathi) instead of a web view, with mpv rendering
through its render API into the page instead of into a native window behind it. Why and
how: [docs/ROADMAP-v2.md](../docs/ROADMAP-v2.md) and [docs/native-frames.md](../docs/native-frames.md).
Problems seen in builds of version 2, and their causes: [KNOWN-ISSUES.md](KNOWN-ISSUES.md).

This folder is all of version 2. Its page (`app/src/{lib,routes}`, `app.css`) began as a copy
of version 1's `../src` and is its own since, and so are the Rust modules, the mpv scripts, the
shaders, the icons and the disk image's background that began as version 1's (`src/`, `lua/`,
`shaders/`, `icons/`, `dmg/`): no file is shared between the two, a change made in one is not made
in the other by itself, and a fix both need is made in both. `../src-tauri` and `../src` are
version 1's; nothing here is built, staged or packaged from them, and `bun run check-separation`
in `app/` (`scripts/check-separation.mjs`, one of the gates) holds the code, the scripts and the
configuration to that.

What the build takes from outside this folder is at the repository root and common to both
versions: `../static` (the payload's public directory: the fonts and `tmdb.svg`) and `../LICENSE`
(`scripts/stage.mjs`), `../shared/path-under.txt` (`src/thumbs.rs` and a page test) and
`../shared/sync-protocol.txt` (a page test), `../licenses` with `../scripts/gen-notices.mjs` (which
writes `THIRD-PARTY-NOTICES.md` here, the file that is staged), the three page checks and the macOS
library build under `../scripts`, `../scripts/dmg-settings.py`, and `../.prototools`.

| Path | What |
|---|---|
| `app/` | The Skathi app root, its own bun project. `vite.config.ts` (the Skathi build's) and `tsconfig.json` point `$lib` at `app/src/lib`; `$host` at `app/src/host`; `src/main.ts` runs `src/shell/start.ts` and mounts `src/routes`. `bun run gates` there is the page's checks: svelte-check, the repository's `check-runes`, `check-imports` and `css-orphans` over this tree, `check-host` (`scripts/check-host-boundary.mjs`: the page's imports held to the host layer, `skathi:*` to `src/host`, and nobody reading the user agent), `check-separation` and vitest (`vitest.config.ts`) |
| `app/src/{lib,routes}/`, `app/src/app.css` | The page: components, state modules, the three dictionaries, the tests beside the code |
| `app/src/host/` | The layer the page reaches the host through, one typed function per call: `mpv.ts` (libmpv), `window.ts` and `fullscreen.ts` (Skathi's `appWindow` in the page's physical pixels, the fullscreen transition), a module per area for the rest, all over `native.ts`, the one file that imports the `native:mpv`, `native:cast`, `native:torrents`, `native:catalog`, `native:subtitles`, `native:ytdlp` and `native:importv1` modules and Skathi's own objects (`skathi:app`, `skathi:runtime`), and `platform.ts`, which system this is (`skathi:os`). `unavailable.ts` is the table of what the host does not do yet (the frame-step engine, the default audio device, …): a call into one of those answers a neutral value through `notYet`. `window.__fpHostCalls` counts every call by function (`mpv.command`, `window.setSize`); the `calls` step of `FPUI_GLASS_SEQ` prints it, and `ctime` how long each function held the page's thread since the last `ctime` |
| `app/src/shell/start.ts`, `app/src/dev/` | What runs before the page: the host's events connected, the look's first attributes (`shell/look.ts`), the window's wiring, and between them the developer drivers behind the `FPUI_GLASS_*` switches of the table below, one file per family in `dev/` (`seq.ts` is `FPUI_GLASS_SEQ`) |
| `src/main.rs` | The crate root: shared modules, then the platform's |
| `file-types.json`, `src/file_types.rs`, `scripts/file-types.mjs` | The file types the player opens, one list: the bundle's `CFBundleDocumentTypes` and `UTImportedTypeDeclarations` (`file-types.mjs plist`, written by `bundle-macos.sh`), the macOS default-app calls (`src/macos/default_app.{rs,m}`: how many of the types are the player's, take them, give them back to the applications recorded in `default-handlers.json` of the data folder; the page's side is `host/default-apps.ts`) and the Windows registration (`src/windows/shell.rs`: per user, `FramePlayer2.<ext>` ProgIds, "Frame Player 2" in Default apps, written by the installer's hooks and at the start of an installed copy whose registration is missing or older, taken back on uninstall; a video extension's default only where the viewer chose none). `file_types.rs` also holds the registry's layout and the record's rules as data, for the tests |
| `src/{commands,thumbs,subtitle_fonts}.rs` | Version 1's commands, thumbnail service and subtitle fonts with Tauri taken out |
| `src/{color,crop,power,frame_step}.rs` | The thumbnail service's colour path, the black-bar measurement, the battery check and the frame stepper's keyframe-group probe: copies of version 1's files of the same names, this crate's own since (each header says so) |
| `src/{cast,dlna}/`, `src/lan_sweep.rs`, `src/cast_module.rs`, `src/logs.rs`, `src/net_runtime.rs` | `native:cast`: casting to a television, Google Cast and DLNA. `cast/` is the device list (`discovery.rs`), the CASTV2 client and session (`castv2.rs`), the LAN file server (`server.rs`), the ffmpeg prepare (`prepare.rs`), the commands and the cache (`mod.rs`); `dlna/` is the search and the description (`discovery.rs`, `description.rs`, `xml.rs`), SOAP (`control.rs`, `avtransport.rs`), the metadata (`metadata.rs`), the subtitle beside the stream (`caption.rs`), the commands and the device check (`mod.rs`). All of them began as version 1's files of the same names and are this crate's own; everything runs on `net_runtime.rs`, one tokio runtime, where version 1's run on Tauri's. A call that waits on a television or on ffmpeg is started and answered with the module's `done` event, so neither the page's thread nor one of Skathi's four task workers is held (`cast_module.rs` says which call is which). `cast/fake.rs` and `dlna/fake.rs` are the tests' receivers, on loopback. A torrent that is still downloading is served through the torrent session (`cast::serve_torrent`, below). Not here: version 1's headless drivers |
| `src/airplay.rs`, `src/airplay/tests.rs`, `src/airplay_hls.rs`, `src/macos/airplay.{m,rs}`, `src/net_route.rs` (`lan_ip`) | AirPlay, the Mac's, behind the same `native:cast`. `airplay.rs` is the session's rules over a `Backend` (and the calls, which on Windows answer as version 1's do there); `macos/airplay.m` the `AVPlayer`, the invisible `AVRoutePickerView` and the route detector, `macos/airplay.rs` its Rust side and the browse that names a receiver; `airplay_hls.rs` the HLS rendition (one ffmpeg run, WebVTT cut on the video's segments, the master); `net_route.rs`'s `lan_ip` the address the server binds to, on the way out past a VPN. **The picker is a subview of the window's content view**, which the page covers whole, so the page's anchor in CSS px is a point of that view with the vertical axis turned over; it is hidden until a session presses it and hidden again when the system's list closes. Frameworks: AVFoundation, AVKit, CoreMedia, SystemConfiguration (`build.rs`); no entitlement and no `Info.plist` key beyond the two casting already has (`_airplay._tcp` is in `NSBonjourServices`) |
| `src/torrent/`, `src/torrent_storage.rs`, `src/feed.rs`, `src/upnp.rs`, `src/net_route.rs`, `src/torrent_module.rs` | `native:torrents`: the torrent session and the release feeds, as version 1 has them (`.claude/rules/torrents-*.md`, which hold for both). `torrent/` is the lazy librqbit session and its preferences (`session.rs`), adding a magnet, a `.torrent` file or URL (`add.rs`), the loopback server mpv opens at `/t/<infohash>/<index>/<name>` (`http.rs`), status and the buffer map (`status.rs`), the roots and the metadata cache (`dirs.rs`), the list and deleting (`storage.rs`), the commands (`commands.rs`, over `torrent::service()`, the process's one); `torrent_storage.rs` opens a torrent's files lazily under a descriptor budget; `feed.rs` reads RSS/Atom; `upnp.rs` asks the router about the port; `net_route.rs` is which interface the swarm leaves by (both systems). librqbit is built with the repository's vendored crates (`../vendor/`, `[patch.crates-io]`). **Every call is started and answered with the module's `done` event** on `net_runtime.rs`, disk walks on its blocking pool, so nothing waits on the page's thread or a Skathi worker, and a call that panics is answered as an error (`torrent_module.rs`). The data is `torrents` in the cache folder (`commands::cache_dir`: `~/Library/Caches/app.frameplayer2` on macOS, which no backup takes; `%LOCALAPPDATA%\app.frameplayer2\cache` on Windows, out of the roaming profile; thumbnails, posters and cast copies live there too, moved from the data folder's `cache/` once by `commands::move_old_caches`); `torrent_module::raise_fd_limit` is the first thing `main` does after Velopack's hooks. `FP_TEST_MAGNET=1 cargo test --locked sintel_smoke -- --nocapture` streams from a real swarm; `link:<url>` and `tlog:<ms>` of `FPUI_GLASS_SEQ` drive the page's own path |
| `src/catalog.rs`, `src/catalog_module.rs` | `native:catalog`: the catalog, as version 1 has it (`.claude/rules/catalog.md`, which holds for both): `catalog.rs` is version 1's file without Tauri (the metadata proxy's trending, search and details, the remote configuration, the release search over Torznab or the jacred API and its filtering, a release's `.torrent`, the update check), `catalog_module.rs` the module. Every call is started and answered with the module's `done` event on `net_runtime.rs`, as `native:torrents`'s are. A `.torrent` fetched for a release is cached where adding a torrent looks first (`torrent::cache_metadata`). `chost:` and `clog` of `FPUI_GLASS_SEQ` drive the page's own path |
| `src/opensubtitles.rs`, `src/subtitles_module.rs`, `src/credentials.rs` | `native:subtitles`: subtitle search on OpenSubtitles, as version 1 has it (`.claude/rules/tracks-and-subtitles.md`, which holds for both): `opensubtitles.rs` is version 1's file without Tauri (the key's lookup order, the hash search then the title, the account, a download beside the video, deleting a file it downloaded), `subtitles_module.rs` the module, `credentials.rs` the session and the remembered password in the login keychain or the Credential Manager under `app.frameplayer2.opensubtitles` (a run with `FPUI_DATA_DIR` under a service of its own). Every call to the API is started and answered with the module's `done` event on `net_runtime.rs`; a failure carries `kind` (`quota` for a spent day's allowance) and `reset` beside its words. The key: `opensubtitles.key` in the data folder, then `src-skathi/.opensubtitles-key` (ignored; debug builds), then `FP_OPENSUBTITLES_KEY` at build time (`release-v2.yml`) |
| `src/ytdlp.rs` | `native:ytdlp`: yt-dlp, as version 1's commands have it: where it is (the player's own copy in the data folder's `bin/` first, then `PATH` and the usual places; looked at, never run), downloading that copy from yt-dlp's latest GitHub release with the percent as the `progress` event (checked against the release's `SHA2-256SUMS`, run once beside the copy and only then moved over it), updating it with its own `-U`. The page gives mpv the path (`ytdl_hook-ytdl_path`, `lib/player/ytdlp.svelte.ts`); `PATH` is not changed. On Windows yt-dlp runs without a console window |
| `src/import_v1.rs` | `native:importv1`: version 1's data for the import (`docs/v2-beta-release.md`, "Migration"). Finds a copy of version 1 (the installed one; on Windows also a portable copy, by its shell registration or a folder the viewer chooses), says whether it is running (macOS: the bundle identifier among running applications; Windows: its store's `LOCK` cannot be opened unshared), and reads the page's stored `frameplayer.*` entries from a copy of the web view's store: WebKit's SQLite file through the system's `libsqlite3` (macOS), WebView2's LevelDB through `rusty-leveldb` (Windows). The store is never opened in place: its folder is copied into the data folder's `import/<time>/`, the copy is read and deleted. Copies the files: subtitle fonts, the active lines of mpv.conf that this player's file does not set (not those about version 1's own window and folders, such as `wid`, `vo` and `log-file`, nor those that run something, write a file or are not a plain option's name: the whole list is in "Migration"), the viewer's own OpenSubtitles key. What is done with the entries is the page's (`app/src/lib/import-v1/`). `src/import-fixture/` is a store Chromium wrote, for the tests. Not here: the torrents, the OpenSubtitles sign-in |
| `src/relaunch.rs` | The player started again once this process has ended, the restart an import from version 1 ends with (`mpv.restart`, `host/app.ts` `restartApp`). Skathi's `app.restart` refuses in an embedded host, so the host starts its own executable with `FP_AFTER_EXIT=<pid>`; that process waits first thing in `main` for this one to end. With an update downloaded, the quit applies it and Velopack starts the player instead |
| `app/src/shell/{Root.svelte,Overrides.svelte,fonts.ts}` | The video surfaces under the page (`Root.svelte`), and where Skathi's page differs from a browser's: the CSS restated for it (`Overrides.svelte`, global rules over the page's classes; KNOWN-ISSUES 10–13), Rubik's `unicode-range` faces loaded at start (`fonts.ts`) |
| `src/macos/` | The `native:mpv` module (`app.rs`), libmpv and its render routes (`mpv.rs`), the Vulkan producer (`vk.rs`) and its Metal un-premultiply pass (`unpremul.m`), the `<sk-layer>` route (`child.rs`), Now Playing, AppKit glue |
| `src/macos/preview.rs`, `preview_host.rs`, `preview_layer.rs`, `app/src/lib/components/PreviewLayer.svelte` | The preview core (ROADMAP-v2 V2-12): a second libmpv core in the process for the exact frame under a resting cursor, paused, without audio, drawing through a render context of its own on playback's Vulkan device (`VkEnv::shared`, the queue locked between the two) with playback's colour options. `preview.rs` is the core (a control thread and a render thread, which seek is whose frame, the decoder timing) and its selftest; `preview_host.rs` when there is one and on what (local files, made by the first hover, closed 6 s after the last and before playback opens a file, playback's decoder first); `preview_layer.rs` the CAMetalLayer under `<sk-layer name="preview">`, tagged as the video's. The page asks through `previewFrame` (`host/thumbs.ts`); on a rejection it falls back to `thumbGet`'s exact frame in Always, which is also what a host without the call gets, and to the storyboard's cell in Auto (`thumbShow` when the cell is drawn on the layer, an HDR file's). **A CSS transform does not reach a native layer**, and the popup is moved by one: the layer's element is laid out by `PreviewLayer.svelte` at the box the seekbar measured, and the popup paints only the outline there |
| `src/windows/` | The same module, libmpv with the D3D11 producer and the swap-chain layer routes, Win32 glue |
| `patches/` | The mpv patches the default routes need (see its README) |
| `lua/`, `shaders/`, `icons/`, `dmg/` | mpv's scripts (`zoompan.lua`, `sublines.lua`); the upscaler shaders with the onboarding backdrop's shaders and loop; `icon.png` (`app/sk.config.json`), `icon.ico` (the Windows exe, `src/windows/app.rc`) and `icon.icns` (the bundle and the disk image); the disk image's background. The artwork's masters, and the scripts that render them, are version 1's |
| `scripts/` | `stage.mjs` (the public directory and the resources, laid out for the payload and the host), `build-macos.sh`, `build-windows.sh`, `run-macos.sh`, the bundling and disk-image scripts, the two checks |

## Skathi

Skathi 0.12.0 from the registries: `skathi = "0.12"` on the two `skathi` lines of `Cargo.toml`
(crates.io) and `@skathi-native/runtime` and `@skathi-native/cli` at `0.12.0` in `app/package.json`
(npm; the CLI ships its CSS checker). The host refuses a payload another Skathi version built, so the
two numbers move together, and the build scripts hold them to each other (`skathi-version.mjs`,
`check-payload.mjs`). To move: the version on both `skathi` lines and in `package.json`, `cargo update
-p skathi` (and, for each locked crate the new Skathi asks newer, `cargo update <crate>@<locked version>`),
`bun install` in `app/`, `bunx sk check` there for new findings, and `node scripts/gen-notices.mjs
--refresh-v2` at the repository root; commit `Cargo.lock`, `bun.lock`, the two `licenses/v2-*.json`
snapshots and `THIRD-PARTY-NOTICES.md`. `[patch.crates-io]` carries Skathi's own `async-task` patch, as
its embedding guide asks; the `skathi-taffy` patch went with the git pin (crates.io's 0.16.1 is the
same source as the fork's commit it named).

Until 2026-12-09 Skathi was a git dependency pinned to upstream's master, and `scripts/fetch-skathi.mjs`
packed the two JS packages from cargo's checkout of the same commit (and built the CSS checker for
them); both went when 0.12.0 carried everything the pin did. The last pin was `b2e5f22b`; upstream's master at `6f14643a` (2026-12-05; before it
`2bd4c632`, `9d8757e3` and `44b05b55` from 2026-12-04, `06671c4e` from 2026-12-03, `fcc2a198` from 2026-12-02, `1b22a3a3` from 2026-12-01
and `6fad6815` from 2026-11-30; no crate asked newer and `vendor/taffy` unchanged at the last move). Since `fcc2a198` a
context menu's level takes its look as an object (backdrop, corner, shadow) rather than a backdrop: `host/popup-menu.ts`.
Since `44b05b55` a `wheel` on macOS carries `webkitDirectionInvertedFromDevice` (read by `lib/wheel.ts`
`systemInverted`), a submenu stands against its level's outer edge, and on Windows a composition swap chain keeps one
pixel per pixel through a live resize (KNOWN-ISSUES 92). Since `9d8757e3` a context menu takes an aim policy
(`aim`, argon-chat/skathi#252): the page asks for `motion`, the port of the aim it answered itself before
(`host/popup-menu.ts`, KNOWN-ISSUES 87); a viewport reader that left the document is no longer restyled at each step
of a resize (#253); and Skathi has `skathi:diagnostics` (#246), which the page does not import. Since `2bd4c632`
the diagnostics' session files, outbox thread and console and HTTP hooks begin only at an app's first call into that
module (#254), so the player starts none of them; the motion aim takes a row's mouseover and the mousemove at the same
point as one sample (#255); and on Windows, as on macOS, a submenu replaced by a sibling stays on screen until the new
one has drawn a frame (#258). Since `6f14643a` a macOS menu panel draws once more after its reveal (#260), so a
submenu whose first frame did not reach the screen is no longer left empty (KNOWN-ISSUES 93).

Four things of 0.10 that an embedder has to know, as they are here:

- **The desktop services are Cargo features, off without the crate's defaults.** The tray,
  notifications, the dialogs (file pickers, native questions, the permission prompt), sharing,
  passkeys, `navigator.mediaSession`, capture, `navigator.connection` with `skathi:network`, the
  badge with `appWindow.setProgressBar`, and the power profile with the wake lock are each a feature.
  Since 0.12 the `skathi` crate forwards them (argon-chat/skathi#216), and the `skathi` line of
  `Cargo.toml` names the ones the host is built with; up to the last git pin a third line depended on
  Skathi's inner crate for them, because the facade forwarded none. `badge` is among them for
  `appWindow.setProgressBar` alone (playback's progress on the taskbar button, below). What a build has
  is printed by `frameplayer --sk-host-info` (`features`), and the page can read `runtime.features`
  of `skathi:runtime`.

- **The payload is ES modules, and a SkBank archive.** The page's sources were modules already;
  `main.ts` still imports the runtime before the shell, and the order of static imports is the
  order they are evaluated in. `app.skpk` begins `HIVE.BANK` where it began `SKPK`; the three
  scripts that read a payload's manifest read it as before.
- **x86-64-v3 is Skathi's own builds', not ours.** Since 0.10 Skathi's prebuilt Windows and Linux
  hosts need AVX2, BMI2 and FMA (Intel Haswell 2013, AMD Excavator 2015). The flag is
  `-C target-cpu=x86-64-v3` in the `.cargo/config.toml` of Skathi's repository, which cargo reads
  for a build started there and never for a dependency; the embedder documentation asks an embedder
  for `+crt-static` alone, which is what `src-skathi/.cargo/config.toml` has. Our exe is compiled
  for the baseline x86-64 it always was. The native code that is linked in prebuilt, the JavaScript
  engine, is the same archive as under 0.9.0 (same tag and checksum in `vendor/redjs`'s pins; `jscPin`
of `--sk-host-info` is the same at `6fad6815` and `1b22a3a3`, measured), and
  ThorVG, whose prebuilt archives are built for v3 from their next release on, is not in our build
  (no `lottie` feature).
  Nobody has run the Windows exe on a CPU without AVX2 to see it (not checked): a report of
  "illegal instruction" from such a machine would start with the engine's archive.
- **Form controls have a default look, which `Overrides.svelte` takes off again** (KNOWN-ISSUES 52).

Skathi's gpui is the one the pin vendors, unchanged. From 2.0.0-beta.36 to the 0.9.0 pin it was a
local copy with one fix of ours (argon-chat/skathi-gpui#4, the stall on entering fullscreen under
`MetalFrameSource::NextDrawable`); Skathi has that change since 0.10 (gpui `7fad16da`), and the
patch, the script that applied it and the `[patch]` table for gpui went with the move to it. A
fix gpui needs before upstream has it comes back the same way: Skathi reaches gpui by path inside
its own checkout, so every gpui crate is replaced together by a local copy
(`[patch."https://github.com/argon-chat/skathi"]`), never one crate alone.

`app/sk.config.json` sets `"textRendering": "optimized"`: since 0.8.5 Skathi's Windows default is its own
"skathi-mode" (grayscale, heavier, marked experimental). Against Edge drawing the same `src/` (version 1's
WebView2 rasterizer), DirectWrite is the closer one; in this window it is grayscale, not ClearType, as WebView2's
is. On Windows `Overrides.svelte` adds `font-dilation: luminance`, which brings light text on dark to Edge's
weight; why the other 0.8.5 options are not used is in its comment. `SK_TEXT_RENDERING=skathi-mode` tries the
other mode without a rebuild.

## Skathi's own APIs

What the host layer takes from Skathi, and what it does by hand or in our Rust although Skathi has
something near it. Looked at with Skathi 0.10 on 2026-11-30 (master `6fad6815`) and again at the
move to `1b22a3a3` on 2026-12-01, from its source; a row that says so was also measured. Ten of the
gaps filed upstream were closed between the two (argon-chat/skathi#188 to #196 and #198): a row
below says "there since `1b22a3a3`" where the API now exists. None of them is adopted yet: each is
a change of behaviour and is made on its own. Before a new host function is written, in
`app/src/host/` or in Rust, this table and Skathi's reference for the pinned version are read
first; when the pin moves, the rows that name an upstream issue are the first to look at again.

Taken from Skathi (imported in `app/src/host/` only, from `skathi:*`):

| For | Skathi's | In |
|---|---|---|
| Which system this is | `os.platform` of `skathi:os` | `host/platform.ts` (`IS_MAC`, `IS_WINDOWS`, `platform`); the page's `lib/platform.ts` re-exports it |
| Whether the connection costs money, and when the network comes back (the update's background download) | `network.metered`, `roaming`, `overDataLimit` and the `online` / `change` events of `skathi:network` (the `network` feature) | `host/network.ts` (`costlyConnection`, `onConnectionBetter`) |
| The version in the settings and the issue report | `app.getVersion()` of `skathi:app`: the version built into the payload, which is `FP_VERSION` of the build, or `"version"` of `sk.config.json` without it ("The version of a build" below) | `host/app.ts` `getVersion` |
| "Interface: Skathi 0.10.0" in the settings | `runtime.version` of `skathi:runtime` | `host/app.ts` `webviewVersion` |
| A link in the browser | `appShell.openExternal` | `host/app.ts` `openUrl` |
| A file shown in its folder | `appShell.showItemInFolder` | `host/app.ts` `revealItemInDir` |
| The window: size, position, limits, the picture's shape held, maximize, minimize, focus, on top, on every Space, the traffic lights (place, fade, rectangle), drag, resize drag, the scale factor, fullscreen's plain switch | `appWindow` of `skathi:app` | `host/window.ts`, `host/fullscreen.ts`, `shell/start.ts` |
| The path of a dropped file | `appFiles.getPathForFile` | `host/window.ts` |
| Text on the clipboard, the language of the system, storage | `navigator.clipboard.writeText`, `navigator.language`, `localStorage` | the page |

`SK_SHELL=record` makes `appShell` check a call and answer without opening anything: a test run
that clicks a link sets it. Since `1b22a3a3` every recorded call is a `[shell]` line on stderr, in a
host built with `no-devtools` too (argon-chat/skathi#196, closed; from source, not measured: no
run of the comparison clicked a link).

The gaps below that are Skathi's to close are filed upstream, and a row names its issue. What a row
calls planned is decided: it is done after the beta work in progress, and waits for nothing else.

Not taken, and why:

| What version 2 does itself | Skathi's nearest | Why it stays |
|---|---|---|
| The bin: `trashFile` in Rust | `appShell.trashItem` | Ours first makes the storyboard decoder let go of the file (without that the Recycle Bin refuses, and a cache is written for a file that is gone) and refuses anything but a regular file. Planned: the move becomes Skathi's, with a release of the storyboard decoder's handle (a `releaseFile` of ours) before it; on Windows that changes the mechanism (`IFileOperation` for `SHFileOperationW`) and has to be checked there |
| The files of the command line: `takePendingFiles` in Rust | `appLaunch.paths` | Empty in an embedder unless the builder hands the arguments over (`Builder::args`, `desktop_launch(true)`): measured, the executable alone with a file on the command line. It also leaves URLs out, which ours keeps. `-f` / `--fullscreen` / `--fs` are not files and are read beside them (`takeFullscreenRequest`: enter fullscreen at start, once) |
| `frameplayer2://` links (a room's invitation; version 1 keeps `frameplayer://`) | `appLaunch`'s `url` and `registerProtocol` | Taken on Windows: an installed copy registers the scheme for the user at each start with `appLaunch.registerProtocol` (`registerLinkScheme` in `host/app.ts`). Not `"protocols"` in `sk.config.json`: Skathi registers what is declared there for every packaged copy, and a portable copy is one, so it would leave the user's registry naming a folder that can be carried away; a portable copy and a development build register nothing. A link on the command line is never a file to play (`commands::is_player_link`, both systems). A link that starts the player is `appLaunch.url` and one that arrives while it runs is the `launch` event's `url` (`host/app.ts`, `host/connect.ts`); the uninstall hook takes the scheme out when its command starts the copy being removed (`windows/shell.rs`). On macOS the scheme is in the bundle's Info.plist (`bundle-macos.sh`), and since the host's `Builder::on_open_urls` stands in place of Skathi's own handling, the host sorts a link from the files itself (`commands::is_player_link`), keeps it in a list of its own and sends `link`; one that arrives before the page listens waits in `host/app.ts` and is among `launchUrls`. A link only ever raises the room dialog with its code. `magnet:` from a browser is not handed to this player on either system (`magnetLinks` in `host/unavailable.ts`). Not run on Windows yet. Also taken, since 2026-12-05: a single instance on Windows (`"singleInstance"` in `sk.config.json`, `Builder::desktop_launch(true)` in `windows/app.rs`; a second launch, a file from Explorer among them, ends in the running one, whose page takes its `paths` from `appLaunch`'s `launch` event, `host/connect.ts`; `SK_SINGLE_INSTANCE=0` lets two copies run, two development builds side by side), and on macOS `Builder::on_open_urls` (`macos/app.rs`: a file from Finder, Open With or the Dock joins the command line's list, at launch and while running, and the page is told with the `open` event). macOS keeps no lock of its own: `desktop_launch` is not called there, and LaunchServices sends a bundle's files to the copy that runs. Not run on either system yet |
| The data folder: `dataDir()` from Rust (`FPUI_DATA_DIR`) | `appStorage.folder` | The same path today (the Rust gives Skathi its folder), but the folder is the Rust's to decide, `SK_DATA_DIR` moves Skathi's alone, and a test run's isolation rests on ours |
| Paths joined in JS (`host/paths.ts`) | `Path` of `skathi:fs` (`join`, `normalize`, `dirname`, `basename`, `extname`, `isAbsolute`, `relative`, `sep`, Windows' rules on Windows) | There since 0.10 and usable today: it is string work in the runtime, and `skathi:fs` imports in a host built without the `fs` feature (from source). Planned, on its own: `host/paths.ts` over it |
| `folderEntries`, `pathsExist`, mpv.conf, the notices: Rust | `fs` and `dirs` of `skathi:fs`: read, write (atomic), list, walk, stat, streams, `watch` | There since 0.10, behind the Cargo feature `fs` on the `skathi` line, which this build does not turn on (every call then rejects with `ENOTSUP`). `dirs.config` is `<data folder>/config`, where `mpv.conf` already is, and the app's own folders need no permission; a film's folder does, by `Builder::allow_fs_read` with an absolute path or `$HOME`, `$DOCUMENTS`, `$DOWNLOADS`, `$DESKTOP` (an embedder's list is the builder's; the payload's is not read), and a film can be on any volume. Planned: mpv.conf and the notices first; the folder listing when it is decided what is allowed |
| The open panel in Rust: no title, no filters, no starting folder | `showOpenFilePicker`, `showDirectoryPicker` | It has the filters. There since `1b22a3a3` (from source): `startIn` as an absolute path, of a folder or of a file in it, and a `title` (argon-chat/skathi#192, closed). The user's gesture is still required, and what counts as one is wider: an opened file, a media key, a tray click and a hotkey grant it, and a native module of ours can with `js::grant_user_activation(cx)` before it calls the page (argon-chat/skathi#193, closed as that, not as an option to open one without); a key's action after an `await` is inside the five seconds an activation lasts. Needs the `dialogs` feature, which this build has. Not adopted: the Rust panel stays until the page's call is measured from each place that opens one. The save panel is `showSaveFilePicker`, adopted for the issue report (`saveText` in `host/dialogs.ts`: the panel and the writing in one call, from the button's click) |
| The display as `main` at 0,0 (`currentMonitor`) | `window.screen`, and since `1b22a3a3` `window.getScreenDetails()` | There since `1b22a3a3` (argon-chat/skathi#189, closed; from source): `screens` and `currentScreen`, each with `left`, `top`, the work area, `devicePixelRatio`, `label`, `isPrimary`, `isInternal`, and the `screenschange` / `currentscreenchange` events, in `appWindow.getBounds()`'s coordinates. Not adopted. **With the same change a macOS window's position is global** (0,0 the primary display's top-left corner) where it was relative to the display the window is on: `getBounds()`, the `move` event, `setBounds()` and `window.screen`'s `availLeft` / `availTop` moved together (from source), so a position the page reads and writes back lands where it was, and a position saved on a second display by an older build is off by that display's origin once. Nothing changes on one display (measured) or on Windows (from source); a Mac with two displays has not been run |
| Progress on the taskbar button | `appWindow.setProgressBar({ status, progress })` (argon-chat/skathi#188) | Adopted: the `badge` feature is on the `skathi` line, and `host/window.ts` gives Skathi the page's 0..100 as 0..1. `bridge.svelte.ts` sets it about once a second while a film plays (the television's position while casting): `normal`, `paused`, `none` with nothing open. On Windows only, as in version 1: the page does not call it on a Mac, where Skathi would redraw the Dock icon with a bar across it. From source and the page's gates; not yet seen on a taskbar |
| A frame on the clipboard, in Rust | `navigator.clipboard.write` with `image/png` | There on macOS since `1b22a3a3` (argon-chat/skathi#190, closed; from source: `public.png` on the general pasteboard beside text and HTML), as on Windows. Not adopted: ours renders the frame and writes it in one Rust call; the page's would need the PNG's bytes in JS first |
| The system's double-click time, whether the primary button is down | `os.doubleClickInterval` of `skathi:os`; `moveend` and `resizeend` of `appWindow` (both since `1b22a3a3`) | The interval is there (argon-chat/skathi#194, closed; from source, the system's setting in ms); `doubleClickTime` in Rust can go for it, on its own. The pressed buttons are not exposed (argon-chat/skathi#195, closed with the events instead): `moveend` / `resizeend` fire when the system's own move or resize loop of the window ends, which is what the page asked the button's state for. On Windows Skathi hears that through a subclass of the main window of its own, beside ours in `windows/rz.rs`: to be seen there before either is relied on. `SkKeyMap`'s `doubleClickMs` now defaults to the system's interval |
| The settings in a window of their own (`app/src/host/settings-window.ts`, `SettingsHost.svelte`) | `SkWindow` of `@skathi-native/runtime/svelte`: a part of the page painted by a second system window, with the system's title bar | Taken, since `1b22a3a3` (measured on macOS). By hand around it: the window's position (it reports its size only: read from `__sk_window_popouts`), bringing it to the front (no `focus()`), putting it in front again after the mini player's window swap (it is not the player's child: KNOWN-ISSUES 103), and the opening position, read as the frame's corner on macOS and as the content's when changed live (KNOWN-ISSUES 62). Each has a `TODO(skathi-api)` |
| The context menu: the page's own (`ContextMenu.svelte`) inside the window, where the host cannot open a window for it or the viewer turned that off | `SkContextMenu`, `SkSubmenu`, `SkMenuItem` of `@skathi-native/runtime/svelte`: each level a popup window of the player's that can hang past its edge | The engine's popups are used, on by default on macOS and on Windows (`DEFAULT_ON` in `lib/popup-menu.svelte.ts`; the stored key `fp.popupMenu` "0" or "1" is the viewer's switch either way, `FPUI_GLASS_MENU=window` or `popup` a run's): `PopupContextMenu.svelte` shows the same rows (`ContextRows.svelte`) through `host/popup-menu.ts`, which takes the machinery under the components (`contextMenuRenderer` of the runtime: a level's markup is then the page's own, with its glyphs, sliders and pills). The engine places a level (at the point, beside its row, flipped and clamped to the work area of the screen), opens a submenu on hover and holds it on the way there, walks the rows with the arrows and closes on Escape, a press outside and the player's deactivation. The page adds what the engine lacks (KNOWN-ISSUES 61): the material's change while a picture slider is dragged (a host call, `popupMaterial`, macOS), a side arrow on a slider's row, the page's font on each level's root. Windows (KNOWN-ISSUES 61): the host hides the acrylic for a slider's drag (`windows/sys.rs`); on by default since the pin `fcc2a198`, which reuses a closed menu window and shares the GPU pipelines (argon-chat/skathi#213) and makes a popup topmost over a topmost owner (#214): measured, the cost of openings fell from ~800 % of a core and 2.4 GB to under 60 % and 760 MB |
| Key hints as text from a table of codes (`keys.svelte.ts` `hint()`) | `SkKbd` (draws a shortcut with the platform's symbols and the layout's letters), `SkKeyMap` (chords, sequences, double clicks, gamepad buttons) | New in 0.10 and not tried. The table of actions stays the page's (the editor stores codes); `SkKbd` is a candidate for how a hint is drawn |
| No notifications | `appNotifications` (0.10): a native notification with buttons and a reply | Nothing in the player notifies today (version 1 has none either). A candidate for "the download finished" of a torrent |
| Now Playing and the media keys: `now_playing.rs` on macOS, nothing on Windows | `navigator.mediaSession` | Planned: it takes the place of the now-playing code. It is in this build (the `media-session` feature of the `skathi` line), and gives Windows the media keys. Artwork, position and seeking are compared with `now_playing.rs` as it is ported |
| Nothing keeps the display awake while a film plays, nor the system while a television plays one | `navigator.wakeLock` (the `power` feature of the `skathi` line) | Planned: a wake lock held while a film plays, which is new behaviour for the player. Not while a cast is live (decided 2026-12-02): the system's own sleep settings decide, as in version 1, and a Mac that sleeps takes the LAN server (and AirPlay's player) with it. The host has no mechanism of its own for either |
| The system's accent colour: `systemAccent` and the `accent` event (`src/macos/accent.rs`, `src/windows/accent.rs`) | the CSS keyword `AccentColor` | System colours are not supported (its CSS reference says so), and no API says the colour (looked at on `1b22a3a3`) |
| On battery? (`power.rs`) | `navigator.getBattery` | Asked by the Rust storyboard pass, not by the page |
| The language of Skathi's own dialogs | `appLocale.language` | Planned: set to follow the interface's language (`ru`, `zh-Hans` exist). Not set today. The page's dictionaries stay the page's |
| libmpv, the FFmpeg decoder; yt-dlp (`src/ytdlp.rs`) | `skathi:ffi`, `skathi:process` | The render API needs our threads and GPU objects. yt-dlp is found, downloaded and run in the host's Rust: finding it reads the environment and the data folder, the download streams to a file the page never holds, and `skathi:process` is behind the `process` feature, which this build leaves out |

Not used at all: the tray (built in, the `skathi` crate needs it), global hotkeys and gamepads (their
Cargo features are off), haptics, permissions, capture, `skathi:network` (with `TcpSocket` since
`1b22a3a3`, behind the `sockets` feature, off), and 0.10's `skathi:serial`, `skathi:hid` and `skathi:usb`.
Also new at `1b22a3a3` and of no use here: the `iot` edition (a host without the desktop services,
for a Linux device; ours reports `desktop`), `Builder::std_module` (a `skathi:*` module of the
embedder's own), NEON in the WebM sticker decoder (the `video` feature, off).
Touch (0.10: fingers as pointer and touch events, pan, fling, pinch, the on-screen keyboard) is
Windows' and Wayland's; a Mac reports no touch points and its trackpad arrives as it did.

## Build and run (macOS)

Needs Rust from `rust-toolchain.toml`, bun and Node from the
repository's `.prototools`, and the library set:

```sh
scripts/build-macos-libs.sh --v2                # once: src-skathi/lib + src-skathi/ffmpeg-macos
src-skathi/scripts/build-macos.sh               # packages, payload, exe
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh NAME clip.mp4
```

`--v2` builds mpv (PR #18845 + `patches/`), libplacebo, glslang, the Vulkan headers and
loader, FFmpeg (version 1's configuration), libass and the rest of mpv's dependencies from
pinned, checksummed sources, and takes MoltenVK from KhronosGroup's release; nothing is
linked from Homebrew, every library is `@rpath/<name>` with `@loader_path` as its only run
path, and the licence gate and a minimum-macOS check run at the end. Build tools (meson,
ninja, cmake, pkg-config) are the machine's. `vk.rs` loads the app's own Vulkan loader and
MoltenVK, never Homebrew's: `src-skathi/lib/libvulkan.1.dylib` with `src-skathi/lib/MoltenVK_icd.json`
in a development build, `Contents/Frameworks/libvulkan.1.dylib` with
`Contents/Resources/vulkan/icd.d/MoltenVK_icd.json` in an app bundle; `MP_VK_LIB` and
`VK_DRIVER_FILES` still override. `build-macos.sh` links the thumbnail decoder against
`src-skathi/ffmpeg-macos`; `FFMPEG_DIR` names another SDK, and a machine that only has version 1's
(`src-tauri/ffmpeg-macos`) can point it there.

CI builds the release with `.github/workflows/release-v2.yml` (docs/v2-beta-release.md, "The
release pipeline"). Its macOS job fetches this set by the hash of what decides it
(`scripts/libs-v2.mjs`, `v2-macos-arm64-<hash>` in the libs bucket) and, when nobody published one
for these sources yet, builds it with `CI=1` (which installs the build tools through Homebrew) and
publishes it, the way version 1's release treats its own set.

`run-macos.sh` starts the app in the background, muted (`FPUI_MUTE=1`, the one switch that
silences it on both systems; the app itself plays sound), without taking focus, with its
data in `src-skathi/runs/NAME/data`. Anything that starts the app for a test sets
`FPUI_MUTE=1` the same way. The default route needs the libmpv of
`patches/` (Vulkan render API); `FPUI_ROUTE=gl` runs on a stock libmpv, such as version 1's set (`MPV_LIB_DIR`).

Devtools: `cargo build --release --no-default-features --features devtools` with
`SK_DEVTOOLS_BUNDLE` pointing at a devtools bundle built from the same Skathi version (its `v0.12.0` tag)
(`apps/devtools` in Skathi's repository); the payload then needs `publishDevtools: true`.

## Where version 2 keeps things

| | |
|---|---|
| Data (Skathi's storage, `config/mpv.conf`, `cache/`, `subtitle-fonts/`, `screenshots/`) | `~/Library/Application Support/app.frameplayer2`, `%APPDATA%\app.frameplayer2`; a Windows portable copy (Velopack's `Portable.zip`: the executable in `current\`, `.portable` and `Update.exe` at the root) keeps it, caches included, in `FramePlayer2-data` at its root (`commands::portable_root`); `FPUI_DATA_DIR` overrides both. An installed copy also logs there: `velopack.log` (Velopack's hooks — on macOS only first run and restart — and its own lines) and `frameplayer.log` (stderr, when nothing redirected it: on macOS, when it is `/dev/null`, as for a start from Finder; the previous start's is `frameplayer.prev.log`) |
| Logs in the issue report | The native log is the tail of `frameplayer.log` (256 KiB, 1 MiB while the verbose log is on, from a whole line); a run whose stderr is a terminal or a pipe has none, and the report says so. Libraries' `log` lines go to stderr at warn and above, debug while the verbose log is on (`logs::install_logger`); Velopack's stay in `velopack.log`. mpv's log is `logs/mpv.log` in the cache folder (`~/Library/Caches/app.frameplayer2`, `%LOCALAPPDATA%\app.frameplayer2\cache`; the previous session's is `mpv.prev.log`), set as `log-file` before mpv starts — on the first open, so a session that opens nothing writes none and leaves the previous one's `mpv.log` in place, and its report has no mpv log; a `log-file` in `mpv.conf` wins. The file read is the one mpv was started with, recorded by the host once mpv has started (its `log-file` through mpv's own `expand-path`, so `~~/` means what it means to mpv), never re-read from `mpv.conf` afterwards. Settings → Report a problem → "Open folder" shows `frameplayer.log`, or `mpv.log` when there is no host log |
| The context menu in the verbose log | With the verbose log on, every opening and closing of the context menu is written with its reason (issue #140): the page's lines are `HH:MM:SS.mmm [menu] page …` (`lib/menu-log.ts`: a level shown or gone and whether the page asked for it or the engine closed it, with what the page saw just before — an Escape, a press, the window's blur; `close: <reason>` from each way the page closes it, `overlays.svelte.ts` `closeContextMenu`; `pointerdown`/`pointerup`/`click` on a row, named `<level>#<place>:<glyph>`, never by its label), and on macOS the host's are `[menu] DEBUG host …` (`src/macos/menu_watch.{m,rs}`, from the first level to the last: the app becoming active or not and which application is in front then, which of our windows became or stopped being key or main, and every mouse press and release the app receives with the window it is for, `player`, `menu<N>`, `settings` or none, or that it went to another application). Nothing is written, and no monitor is installed, while the verbose log is off. On Windows only the page's lines |
| Resources (`lua/`, `shaders/`, the notices) | `Contents/Resources` of an app bundle (macOS), `resources/` beside the exe (Windows), else `src-skathi/resources` (`scripts/stage.mjs`); `FPUI_RESOURCES` overrides |
| Payload | `Contents/Resources/app.skpk` of an app bundle (macOS), `app.skpk` beside the exe (Windows), else `app/dist/release/.sk/app.skpk`; `FPUI_PAYLOAD` overrides |
| libmpv | macOS: `MPV_LIB_DIR`, else `Contents/Frameworks`, else beside the exe. Windows: `MPV_DLL`, else `libmpv-2.dll` beside the exe |

Nothing here writes version 1's data (`app.frameplayer`), and one module reads it: the import (`src/import_v1.rs`), from
a copy it makes and deletes — at the first-run setup, to count what an import would bring, and when the viewer asks for
it in Settings. Nothing read is brought into this player unless the viewer confirms the import; the copy of a read that was cut short is removed at a later start.

## Developer switches

Each was the switch of a measurement and is kept because the routes are still being
chosen. `FPUI_` is the prototype's prefix.

| Variable | Platform | |
|---|---|---|
| `FPUI_MUTE=1` | both | silence for test runs: `ao=null`, `mute=yes` (Windows also `volume=0` and refuses the interface's volume commands). Unset, sound is on |
| `FPUI_ONBOARDING=always` | macOS | onboarding at every start without a file, whether or not it was finished (testing). An installed copy takes it from the launch environment (`launchctl setenv FPUI_ONBOARDING always`, then start the app; `launchctl unsetenv FPUI_ONBOARDING` ends it). A payload built with `FP_ONBOARDING=always` behaves so with no switch set |
| `FPUI_ONBOARDING_AUDIO=off` | macOS | onboarding's backdrop without its music. Unset, the demo plays the shipped loop (`shaders/onboarding-ambience.ogg`, one 96 s loop of the project's own render, repeated in memory by the demo's own filter graph, `src/lib/demo-audio.ts`), and the volume controls are live in the demo. `drone`, `pad` or `deep` plays one of the earlier synthetic graphs instead, for comparison |
| `FPUI_ONBOARDING_SUN` | macOS | how finely onboarding's backdrop is drawn (`src/lib/demo-sun.ts`). Unset or `detail`: two passes (`shaders/onboarding-sun-detail.glsl`), the slow structure per pixel of the 1280x720 source and the fine layers, the limb and the halo per window pixel, so it is sharp in a window of any size and costs by that size. `source`: everything per source pixel and scaled to the window like a video (`shaders/onboarding-sun.glsl`), the cheapest, blocky in a fullscreen window. `1080`, `1440`: `source` from a larger source. After a level, for measuring: `size=WxH`, `fps=N`, `shader=<path>` and the shader's own options, comma separated (`detail,fps=60`; `sun_freeze=20` pins its clock for captures) |
| `FPUI_ONBOARDING_SUN` | Windows | as on macOS: the default is `detail` (two passes, the second at the window's own size; right on an HDR10 chain since its hook moved before colour management, KNOWN-ISSUES 43). `source`, `1080`, `1440` and `source,size=3840x2160` are the one-pass sun from a source of that size, for comparing: a larger source is a larger frame every 1/30 s whatever the window (1.2 ms of render time and 729 MB of GPU memory at 3840x2160 against 0.4 ms and 454 MB for `detail` in fullscreen). While the demo is up mpv runs with `video-sync=audio` |
| `FPUI_ROUTE` | both | macOS: `child` (default: mpv's own layer under the page, placed by `<sk-layer name="video">`), `split` (picture in `<sk-surface name="video">`, subtitles and OSD in `overlay`), `element`, `video`, `gl` (version 1's libmpv). Windows: `sklayer` (default: the swap chain in Skathi's composition under `<sk-layer>`), `split`, `video`, `element`, `layer` |
| `FPUI_RING` | both | picture ring size |
| `FPUI_HIDDEN=1` | both | the window is never shown |
| `FPUI_NO_THUMBS=1` | both | no storyboard |
| `FPUI_PREVIEW_LOG=1`, `FPUI_PREVIEW_DUMP=<dir>`, `FPUI_PREVIEW_EXTRA` | both | the preview core (V2-12, `src/macos/preview*.rs`, `src/windows/preview*.rs`): each answered hover with its time and decoder, the decoder timing's verdict, the layer's placements; every answered frame as a PNG in that folder (create it first: a missing one is no dump, without a message); `"k=v;k=v"` appended to the core's options. `frameplayer --preview-selftest OUT [switches] FILE…` measures the core without a window (the switches are listed over `selftest` in each platform's `preview.rs`; Windows has more of them — `--adapter`, `--display`, `--white`, `--peak` among them) |
| `FPUI_POSTER_LOG=1` | both | a line on stderr for every poster the start screen, the queue or the stills decode (`thumbs.rs` `poster_decode`): the file's name, the outcome, the time, whether its read budget stopped it and how much it read since the last packet. Without it only the posters that came out empty are logged. `FP_TEST_POSTERS=<file>|… cargo test --release poster_smoke -- --nocapture` times the decode without a deadline |
| `FPUI_MPV_EXTRA`, `FPUI_MPV_LOG=1` | both | `"k=v;k=v"` appended to mpv's options; print them |
| `FP_FEEDBACK_URL` | both | a debug build only (a release build ignores it): where "Send" in the issue report posts (`src/feedback.rs`); unset, `https://frameplayer.app/api/feedback`. For a local `wrangler dev -c site/feedback/wrangler.jsonc`, `http://localhost:8787/submit` |
| `FPUI_SDR8` | macOS | `0`: beta.8's colour, every file linear into half float or 8-bit; the file-driven surfaces are the default since REPORT s39 |
| `FPUI_HDR`, `FPUI_HDR_FMT` | macOS | `linear`: HDR as linear EDR, mpv tone-mapping; `16`: the PQ layer in half float (both measured and rejected, KNOWN-ISSUES 25) |
| `FPUI_QUIT_HALT`, `FPUI_QUIT_TEST`, `FPUI_QUIT_LOG`, `FPUI_QUIT_ASK` | macOS | quit timing: `0` as before; a way out in process (`key`, `menu`, `close`, `dock` @ seconds); the steps on the uptime clock (KNOWN-ISSUES 26) |
| `FPUI_LEAN` | macOS | the measured memory levers (`FPUI_OVL_RING`, `FPUI_OVL_DROP`, `FPUI_NOJIT`, `FPUI_RING`, `FPUI_METALLIB`); on by default with the `lean` feature |
| `FPUI_FRAME_SOURCE` | macOS | the window's Metal frame source: `next` (default since 2.0.0-beta.36; its stall on entering fullscreen is fixed in Skathi since 0.10, by a patch of ours before that), `auto` (Skathi's own default, the app's until beta.35), `link` |
| `FPUI_GLASS_SYNC` | macOS | the video held for the page frame whose glass shows it: `at` always (the default since beta.36 with the `next` frame source), `paused` only while paused (the default until beta.35, and still with `FPUI_FRAME_SOURCE=auto` or `link`), `1` released at the page's submit, `0` never |
| `FPUI_GLASS_RETURN=0` | macOS, the glass bar | the picture under the glass is not handed over anew when the window comes back into sight (uncovered, restored, its app shown again): the glass then shows the picture of the moment the window left until the next video frame has been handed over and taken, 33-61 ms measured, against one page frame (`src/macos/backdrop.rs` `fp_backdrop_window_seen`, KNOWN-ISSUES 63). With `FPUI_GLASS_LOG=1` the lines `[fpui window]` say when the window can be seen, is key, is minimised |
| `FPUI_GLASS_ISOLATE` | both | the glass bar's darkening of a lone bright blob behind a control (`app/shaders/liquid-plus.slang`, the effect's last argument `isolate`): `0` none, the bar's one level only (a white disc of 10-40 px behind a white control on a dark picture then leaves it 1.1:1); `1` as before the colour fix of 2026-11-28, decided by single taps (4.7-6.0:1 there, and dark holes in white subtitles under the bar); unset or `2` (the default) decided by the blurred picture (4.7-6.0:1, a line of text untouched, a lone short word dimmed, a large one in patches). `FPUI_GLASS_SHADING=<effect string>` still replaces the whole string; `@content` and `@isolate` in it stand for the picture's rectangle and this argument (KNOWN-ISSUES 39) |
| `FPUI_GLASS_QUALITY` | both | the glass bar's quality tier fixed for a run (`app/src/shell/glass-content.ts`, the `effect-quality` it writes): `full`, `reduced` or `minimal`; unset, `auto`, Skathi's choice from the power scheme, the battery and CPU pressure, which `liquid-plus.slang` reads through its `[SkQuality]` slot (fewer taps of its three loops below full) |
| `FPUI_GLASS_MENU`, `FPUI_GLASS_MENU_SEQ` | both | the context menu for a run: `popup` in windows of its own (`PopupContextMenu.svelte`), `window` inside the player's, whatever is stored. `FPUI_GLASS_MENU_SEQ=<step>@<ms>,…` drives it in process (`app/src/dev/menu-drive.ts`, which lists the steps: `ctx:<x>:<y>[:<submenu>]`, `key:<code>`, `theme:`, `lang:`, `pdown:`/`pup:` on a slider, `state`, `bench:<times>:<period>`, `verbose:<on\|off>` the verbose log's switch, `npress:<window>:row:<n>` / `npress:<window>:at:<x>:<y>` a left press posted to the app's own event queue on macOS, `-1` the player, `0` the top level, `1` the submenu out); its lines begin `[menu]` |
| `FPUI_GLASS_SEEK_RANGES` | both | how the seekbar of the glass and matte bars draws what a torrent has on disk (`app/src/shell/seek-ranges.ts`, `data-seek-ranges`): unset or `fill` (the default since 2026-11-28) three tones, the track fainter only under a source that has a map and what is there a fill of the track's full height; `line` the thin white line it replaced; `edge` the track as it is and what is there between two white hairlines; `fill-always` as `fill` with the fainter track for every source |
| `FPUI_GLASS_CHAPTER_GAP` | both | the width, in CSS px, of the gap the seekbar of the glass and matte bars leaves at a chapter boundary (`app/src/shell/chapter-gap.ts`, `--seek-gap`): unset the stylesheet's own; `2`, `3`, `4` or any width up to 12, for comparing |
| `FPUI_GLASS_GLIDE_END=timer` | both | a glide of the window (`host/window.ts` `windowFrameGlide`: the fit to a new picture's shape, the height lent to onboarding) answers when its duration is over, as before KNOWN-ISSUES 59, and not when the window has stopped: the shape's hold then reaches a window that is still moving, and the window ends a few pixels short in some starts. For measuring against. `FPUI_GLASS_WINLOG=1` prints a `window_frame_glide_end` line for every glide that waited: how it ended (`there`, `still`, `late`), after how many ms, and the window's size |
| `FPUI_RESIZE_REDRAW=0` | macOS | do not redraw a paused picture at a new element size |
| `FPUI_RESIZE_SYNC=0` | macOS | onboarding's backdrop presents every frame as soon as it is drawn, as before: the first frame of a new window size no longer waits to go with the window's own new size (`src/macos/backdrop.m` `fp_resize_begin`, KNOWN-ISSUES 40), for measuring against |
| `FPUI_LIVE_FOLLOW=0` | macOS | through a live resize (an edge or a pinch) a film's picture is placed by the page a frame behind the window, as before, instead of being sized by the system in the window's own step (`child.rs` `live_follow`, KNOWN-ISSUES 75) |
| `FPUI_MORPH_LOG=1`, `FPUI_MORPH_PAGE=1` | macOS | the mini player's way in and out and the fit to a picture's shape, animated by the host (`morph.m`): every step on stderr; the hidden page's views sized with each step, as before (KNOWN-ISSUES 83) |
| `FPUI_MORPH=0`, `FPUI_MORPH_LOG=1`, `FPUI_MORPH_SYNC=handler` | Windows | the same ways by the Windows host (`windows/morph.rs`, KNOWN-ISSUES 84): off (the frame in one call, as before); every step and how long it took on stderr; each step waiting for the compositor in its `WM_WINDOWPOSCHANGING` rather than on the stepping thread before it is sent (the measurement's "before") |
| `FPUI_CHILD_DRAWABLES`, `FPUI_CHILD_EVICT`, `FPUI_PIN`, `FPUI_BACKDROP` | macOS | the `child` route's layer |
| `FPUI_STATS=1`, `FPUI_MTL_LOG` | macOS | render and Metal memory counters on stderr |
| `FPUI_PROP_LOG=1`, `FPUI_MAIN_SAMPLE=<period ms>:<from ms>:<for ms>` | macOS | where the main thread's time goes when it waits rather than works (KNOWN-ISSUES 38): every property read of the page's with how long mpv's core kept it waiting, and mpv's property-change events; the main thread's stack sampled from a thread of its own and printed as `[sample]` lines when the time is over (`FPUI_MAIN_SAMPLE_THREAD=core` or `vo`: that thread of mpv's instead) |
| `FPUI_OVL_BAND=auto` | macOS | the overlay as a bottom band following what mpv drew (off: a line appearing above the band is missing for ~2 frames) |
| `FPUI_SYNC`, `FPUI_RENDERER`, `FPUI_IDLE_RING`, `FPUI_OVL_DROP`, `FPUI_EXACT_FEEDBACK`, `FPUI_LAYER_SDR`, `FPUI_LAYER_PEAK` | Windows | pacing, renderer, ring and layer details |
| `FPUI_SDR_TRC` | Windows, `sklayer` | the 8-bit layer's `target-trc` (an SDR display, or `FPUI_LAYER_SDR=1`). Unset: the interface's own value, mpv's `auto` when it sets none, as version 1 (since Windows beta.7); `srgb` is beta.6's forced one (KNOWN-ISSUES 28) |
| `FPUI_GLASS_KEEP` | Windows, the glass bar | while the bar is away, a frame of playback is handed to the glass's picture every this many ms (250), so a show starts over a picture of now; `0`: none, as before beta.27 (KNOWN-ISSUES 39) |
| `FPUI_SHAPE_GUARD=0` | Windows | with the video's shape held: a double-click on the top or bottom border maximizes vertically and a drag's fit may leave the screen, as before beta.27 (KNOWN-ISSUES 38) |
| `FPUI_RZ_PACE=0` | Windows | a live resize's step goes out on the first display refresh after its work, as before, instead of on the refresh that opens a slot of whole refreshes sized to what a step costs (`windows/pace.rs`, KNOWN-ISSUES 88); the stand-in loop's `FPUI_RZ_DRIVE=…,coalesce=0` applies every place of its pointer in turn, however far behind, instead of the latest |
| `FPUI_TOP_PRESS=0` | Windows | a press on the top sizing border goes to the page first again, and the border's corners are the system's: the top edge that showed the sizing cursor and did not resize (KNOWN-ISSUES 47) |
| `FPUI_NC_DRIVE` steps `grid[:tlrbc]`, `press:<edge>,<px inside>,<px dragged>` | Windows | `grid`: what a pointer gets along the edges and at the corners, point by point (the answer to `WM_NCHITTEST`, the cursor, and what a press starts, the system's loop noted and not let begin); `press`: a posted press let run with the thread's own key state saying the button is down, a drag and a release (`windows/rz.rs` `nc_grid`, `nc_press`; lines in `FPUI_RZ_LOG`) |
| `FPUI_GLASS_START_LOG=1` | Windows | the start-up trace: `[start]` lines of the host (main, the window's handle, mpv made, mpv's events of a start, each swap chain and its first presents, a call into mpv that kept the interface's thread 20 ms or more) and of the page (its first frames, the first frame each part is in the document, the cover's end), on one clock (KNOWN-ISSUES 48) |
| `FPUI_START_ANIM=1` | Windows | the window appears with the system's opening animation again: the frames with the whole window missing while the page sizes it under that animation (KNOWN-ISSUES 51) |
| `FPUI_GLASS_START_COVER=0` | Windows | onboarding's start without its cover: the page's parts arrive one after another, as before KNOWN-ISSUES 48 (the demo's sound still waits for its picture) |
| `FPUI_RESIZING=0` | Windows | no window subclass: no `resizing` events (the bars stay up during a live resize) and no `FPUI_FS_ANIM` landing |
| `FPUI_FS_ANIM` | macOS | fullscreen's transition (`src/macos/fullscreen.rs`): unset or `custom` (default since 2.0.0-beta.7; both ways since beta.8) the live window grows to its fullscreen frame and back, as bare mpv does, the picture playing throughout; `1` AppKit's snapshot animation both ways; `0` Skathi's fade through black (beta.5's default). Every way in (double-click, F, Esc, the menus, the green button, the mini player) takes the page's one path |
| `FPUI_FS_MOVE=window` | macOS | the custom way in steps the window's frame instead of animating the video layer (the default since 2.0.0-beta.13, KNOWN-ISSUES 31); the way out shrinks the window through AppKit's animated resize either way (since beta.14, KNOWN-ISSUES 32) |
| `FPUI_FULLSCREEN` | macOS | where fullscreen happens (`src/macos/fullscreen.m`, "without a Space"): `window` the window fills the screen in the Space it is in, the menu bar and the Dock hidden through the app's presentation options, as mpv's `--native-fs=no`; `native` a fullscreen Space of its own, macOS' way, whose entry freezes the picture for 130-280 ms. Unset: the viewer's setting (Settings, General, "Fullscreen in a separate Space"; off by default since 2.0.0-beta.37, so `window`). The green button, the menu item and every key take the kind chosen; a change applies to the next way in. `FPUI_FS_WINDOW_MS`: the length of its transition (350; 0 at once). `FPUI_FS_TEST=<what>@<ms>,…`: in-process test steps (`menu`, `hide`, `unhide`, `space`, `native`, `window`, `frame:x:y:w:h` the window put there, `info` its frame, limits and video view, …). The page's side of it: `FPUI_GLASS_SEQ=in@<ms>,out@<ms>,…` its own toggle, `FPUI_GLASS_FS_LATE=<ms>` the request that much later (slow page frames, a simulation), `FPUI_GLASS_WINLOG=1` every call of the page's that sizes the window or sets its limits (`2`: also what the page reads of the window through each toggle) (KNOWN-ISSUES 37) |
| `FPUI_FS_DOCK`, `FPUI_FS_FILELOG=0` | macOS | fullscreen without a Space, the Dock left standing over the window after a swipe to another Space and back (`src/macos/fullscreen.m`, "The menu bar and the Dock"): `auto` (default) the Dock's half of the presentation options is swapped a moment after the window comes back to the screen, a Dock seen on screen with the pointer away from it is swapped again, then the options go to the default and back, and last the window is lifted over the Dock's level while the app is active; `options` no lifting; `level` lifted from the start; `off` the request alone, as 2.0.0-beta.39. Every step is a line in `fullscreen.log` in the data folder (what was asked, what the system says, what is on screen), written by default while this is being settled; `FPUI_FS_FILELOG=0` writes none. `FPUI_FS_DOCK_SIM=1` and the `FPUI_FS_TEST` steps `spacesim`, `dockshow`, `bar`, `nobar`, `green`, `red`, `yellow`, `menutitle` are simulations and in-process actions for what otherwise needs hands |
| `FPUI_FS_HOLD`, `FPUI_FS_EXIT=system`, `FPUI_FS_LOG=1` | macOS | measurement switches of the transition: the size mpv draws at during it (`old`, `final`, `none`), AppKit's animation on the way out, the notifications and steps on stderr |
| `FPUI_FS_TEST=sweep:<w>:<h>:<ms>[:<hz>[:live\|drag]]@<ms>` | macOS | a resize driven in process (`src/macos/fullscreen.m` `fp_test`): the window's frame taken to that size in steps, its top left corner kept. `live`: between AppKit's own start and end of a live resize and from a run loop held in the event tracking mode, as near to a drag of the corner as a process gets without an event. `drag`: `live`, and the host takes it for a drag of an edge, so the page hears `resizing` (KNOWN-ISSUES 89) |
| `FPUI_PTR_TEST=1` | macOS | the pointer fed in process and the window's real cursor read back (`src/macos/ptrtest.m`): the page's `FPUI_GLASS_SEQ` steps `hptr:<move\|down\|up\|drag\|exit>:<where>` and `hsweep[:hover]` hand an event to the view's own handler (in the window that has the page: the mini player is a panel of its own), and every cursor the window then takes is a `[ptr]` line on stderr. The cursor is not the topmost element's computed style: every painted box with a `cursor` is asked, `pointer-events: none` or not, and a press narrows the question for its one event. The `hptr:swipe…` kinds feed a trackpad's scroll; `FPUI_PTR_WHEEL_INVERTED=1` marks its events as turned around by the system, as natural scrolling does (`isDirectionInvertedFromDevice`), and `wheellog:<ms>` of `FPUI_GLASS_SEQ` prints the deltas and the flag the page got, with the volume, the position and the speed before and after |
| `FPUI_PTR_TEST=1` | Windows | the same steps through `windows/rz.rs` `test_pointer`: a mouse message posted to the window, and the cursor it then takes read by sending it `WM_SETCURSOR` and putting back the one that was showing; `[ptr]` lines name the system cursor (`arrow`, `hand`, `no`, ...). While a point is fed the system's own `WM_MOUSELEAVE` is dropped (the real pointer is elsewhere, so the system answers every fed move with one, and nothing fed was ever hovered); `hptr:read:<where>` sends nothing and reads the cursor, for a pointer that has not moved while the page changed under it |
| `FPUI_PINCH`, `FPUI_PINCH_SPACING`, `FPUI_PINCH_LOG=1`, `FPUI_PINCH_DRIVE` | macOS | a trackpad pinch as the window's size (`src/macos/pinch.rs`, `pinch.m`): unset, the host takes the gesture before Skathi sees it and sets the frame the gesture began with, scaled about its center by the whole gesture, as version 1 does (in the mini player too, no larger than half the screen each way, and the edges of the screen a gesture begins at kept both ways, so a corner player stays in its corner); `page` leaves it to the page's `wheel` handler, as before 2.0.0-beta.41, for measuring against (it loses most of the growth, reverses and drifts). `FPUI_PINCH_SPACING` is the least time between two frames as a part of a display refresh (0.5). `FPUI_PINCH_LOG=1` prints every event and every frame the window takes; `FPUI_PINCH_DRIVE=at=<ms>,hz=<n>,seq=<scale>:<ms>/…[,noise=<f>][,alt=1][,late=<ms>][,from=<x>:<y>][;…]` is a stand-in for the trackpad, in process (the steps go to the function the monitor calls, not through the system) |
| `FPUI_FS_ANIM` | Windows, `sklayer` | fullscreen's transition: unset or `1` (default since 2.0.0-beta.7) in and out without black, the video's visual animated by DirectComposition from its box to the new one with the picture's shape kept (the old swap chain mapped picture to picture, as mpv will place it) and the chain resized once at the end; a number sets the length in ms (220); `0` the page's fade through black (beta.6's default). Since beta.9 the black behind the picture moves with it (the rest of the screen see-through), and on both systems the interface goes before a fullscreen change and stays away after it until a mouse move or a key (KNOWN-ISSUES 14, 27, 33); it comes back by itself, once the window is at rest, only on the way out of the start screen or with the controls set never to hide, and in onboarding (`window-transition.ts` `barsReturn`) |
| `FPUI_FS_LAND=late`, `FPUI_FS_FLUSH=0` | Windows, `sklayer` | the landing of the way out of fullscreen as before: `late` commits the picture's place in the restored window only after the window has moved (`WM_WINDOWPOSCHANGED`), which left the desktop through the whole window for one desktop frame at the first way out after a start (KNOWN-ISSUES 53); `FPUI_FS_FLUSH=0` leaves out the wait for the compositor's frame boundary before a fullscreen change moves the window (KNOWN-ISSUES 35) |
| `FPUI_IMPORT_V1=1`, `=0` | both | a run with `FPUI_DATA_DIR` set does not look for the viewer's Frame Player 1 (`src/import_v1.rs`), so a test's first-run set-up has no import step and reads nobody's history; `=1` asks for it in such a run, `=0` turns it off in any. A folder chosen by hand is read either way |
| `FPUI_UPDATE_FEED`, `FPUI_UPDATE_KEY`, `FPUI_UPDATE_DELAY`, `FPUI_UPDATE_APPLY=0` | both | an installed copy reads this Velopack feed (URL or folder) instead of its built-in one (`src/update.rs`, `https://updates-v2.frameplayer.app/<platform>`); a URL's feed must carry a signature by a key of `update-keys.txt`, or by `FPUI_UPDATE_KEY` (hex) when set, a folder's is not checked. The page drives the update (the title bar's button). With `FPUI_UPDATE_DELAY` set, one headless check that many seconds after the start also downloads and applies it on exit with a restart (`FPUI_UPDATE_APPLY=0`: download only, and nothing applied at quit either), as the earlier test builds did by default |
| `FPUI_GLASS_SETTINGS=sheet\|window` | both | where the settings open, forced for a run: the sheet inside the player's window or a window of their own, whatever the player's size (unset: the rule, `app/src/lib/settings-place.ts`). A viewer's own switch is the stored key `fp.settingsPlace` with the same two values; neither has a control. Where the host cannot open a window the sheet is used whatever is said |
| `FPUI_GLASS_SETTINGS_SEQ=<step>@<ms>,…` | both | the settings' driver (`app/src/dev/settings-drive.ts`), lines begin `[setwin]`: `open[:<section>]` (the page's one way in), `close`, `state` (the place, the window's frame and key state, the player's, the focus, what holds the bars), `layers:<licenses\|report\|off>`, `key:<code>[:meta][:shift][:ctrl]` (a keydown on the focused element), `focus:`, `click:`, `clickn:<n>:`, `type:<selector>=<text>`, `pdown:` / `pup:<selector>`, `blur`, `screens`, `counters`, `bench:<times>:<period ms>`, `forget` (the stored place of the window), and `audit[:<w>x<h>;…]`: every section in every language at each player size, and what is cut (run it with `FPUI_GLASS_SETTINGS=sheet`; it works with `FPUI_HIDDEN=1`, so it needs no screen). The size, the mini player, the language and the look are `FPUI_GLASS_SEQ`'s (`size:`, `mini`, `lang:`, `look:theme=`) |
| `FPUI_FS_TEST` steps `wins`, `key1`, `key2`, `move2:<dx>:<dy>`, `size2:<w>:<h>`, `close2`, `cmdw` | macOS | a window of the page's own beside the player's (the settings'), in process: every window of the app as AppKit has it (class, number, level, key, parent; never a title), the keyboard to the player's window or to the other one, the other one moved or resized as a drag would leave it, its close button, and the menu's Close Window sent down the responder chain as Cmd+W sends it |
| `FPUI_CAST_DEVICES=<file>` | both | the cast menu's lists come from this JSON file (`{"cast": [...], "dlna": [...]}`, rows as `native:cast` lists them) and **no discovery runs**: no mDNS, no SSDP, no sweep. A device that is not on loopback is dropped, so the switch cannot name a television. For a run against the tests' receivers: `FP_FAKE_TV=<folder> cargo test --locked fake_televisions` starts both on loopback, writes `<folder>/devices.json`, logs what they are asked to `<folder>/cast.json` and `<folder>/dlna.json`, and stops when `<folder>/stop` appears |
| `accent:<what>` in `FPUI_GLASS_SEQ` | both | an accent chosen as its swatch chooses it: an id of the set, `system`, `own`; `accent:own=<hue>/<level>` (0 to 359, 0 to 1), `accent:system=#rrggbb` after a made-up report of the system's colour |
| `upscale:<mode>` in `FPUI_GLASS_SEQ` | both | the upscaler's mode for the open file (`off`, `video`, `anime`, and `rtx`, `intel` or `apple` where the machine has it), as the picture panel sets it; `animemodel:<fast\|detail>` the network the anime mode runs, `rtxhdr:<on\|off>` the SDR-to-HDR switch with an `[upscale] hdr` line, and an `[upscale] mode` line; from the first such step on, each report of a render call past 300 ms (a shader compiling: `src/render_watch.rs`) is an `[upscale] busy` line with the call's start and the plate's state, and its end an `[upscale] done` line with how long it lasted, all in `Date.now()` milliseconds. `upscalescope:<file\|folder>` moves the mode to the file's or the playlist's scope; `vtlog:<ms>` prints for so long, every second, a `[vtsr]` line: what the `vtsuperres` filter says (`vf-metadata/fpvpp`: state, reason, path, frames enlarged, passed and skipped, ms a frame) with the sizes in and out and mpv's dropped, delayed and mistimed frames |
| `win:top`, `win:untop` in `FPUI_GLASS_SEQ` | both | the window over the other apps' windows, without being made active: for a run in which the window has to be seen (a run with `SK_WINDOW_FOCUS=never` opens behind everything, and Skathi keeps such a window drawing while covered, which hides what a covered window does: KNOWN-ISSUES 63) |
| `link:<url>`, `tlog:<ms>`, `thost:<fn>\|<json>` in `FPUI_GLASS_SEQ` | both | a link submitted as the link box submits a pasted one (`submitLink`: a magnet, a `.torrent` URL, a feed; no comma or `@` in it); a call of `host/torrents.ts` with its argument (`;` for a comma), and a line with its time and answer; and every `<ms>` one `[torrent-seq]` line of the page's torrent state (the resolve, the files, the host's status, the number of bands on disk) beside the player's (path, position, duration, pause, demuxer cache) |
| `cast:<what>` in `FPUI_GLASS_SEQ` | both | casting through the page's own functions: `cast:to=cast` or `cast:to=dlna` (the first listed device of that transport; starts no search), `cast:toggle`, `cast:seek=<s>`, `cast:state` (the session's mirror beside the local player's), `cast:end`. Lines begin `[cast-seq]` |
| `airplay:probe` in `FPUI_GLASS_SEQ` | macOS | for a check without a receiver: the route picker is made and placed where a session would place it (over `[data-cast-anchor]`), with no player and never pressed, read back and taken away. One line, `[airplay-seq] probe`: the anchor, the picker's box in the page's coordinates, hidden and alpha, the content view's size against the page's, and whether a click would land on it at rest, while the system's list would be up, and beside it. Nothing is detected or browsed |
| `FPUI_FFMPEG=<file>` | both | the ffmpeg command-line tool casting prepares a file with, in place of the one the copy has (`src/cast/prepare.rs` `ffmpeg_bin` lists where that is) |

## The settings in a window of their own

In a small player and in the mini player the settings open in a system window with a title bar
(`app/src/lib/components/SettingsHost.svelte`); elsewhere they are the sheet inside the player's
window. The rule and its reasons are in `docs/rules/ui-surfaces.md`; this is how the number was
measured, what was measured of the window, and what a run on Windows has to look at.

**The threshold (measured, macOS, 2026-12-02).** `SETTINGS_NEED.min` (`app/src/lib/settings/need.ts`)
is 532x414: the smallest sheet in which nothing is cut. Found with

```sh
FPUI_HIDDEN=1 FPUI_GLASS_SETTINGS=sheet \
  FPUI_GLASS_SETTINGS_SEQ="audit:1000x490;1000x480;580x490;572x490;580x482;480x320@2500" …
```

which opens each of the 11 sections in each of the 3 languages at each player size and checks four
things by their boxes: no control past its page's side, the menu of sections not scrolling, the
head whole (title, search field, its parts inside the sheet), the page at least as tall as its
tallest row with the fade under it. A sheet of 524x414 fails the first (the language switch of the
Russian General page, 6px), 952x404 the second (the menu, 10px), and 532x414, 780x414 and
everything larger pass all four. With `Dialog`'s margins that is a player of 580x490 (the control
bar gives way there; it stays from 600 high). The same audit found the menu of a 1000x660 window
scrolling by 30px: the compact menu's media rule was keyed to a window of 640, with the bar under
the sheet it has to be 689 (`SettingsDialog.svelte`).

**After any change of the settings' layout** (a row added to a page, a new section) the same command
is run again with the sizes `1000x660;828x600;828x490;580x490;572x490;580x482;820x482`: nothing cut
at the first four and a cut at the last three means `SETTINGS_NEED.min` still holds (it did on
2026-12-02 after the Appearance page gained the home screen's row). A cut at 580x490 or 828x490 means
the need grew: larger sizes are tried until one is clean, and its "sheet-room" goes into `need.ts`.

**The window (measured, macOS, the film playing, the player in the background unless said).**

| | |
|---|---|
| Opening, to the system window shown and two page frames after it (12 openings a run) | the window, three runs: first 132, 177, 167 ms; median 71, 77, 77; p90 85, 102, 103. The sheet, two runs: first 111, 113; median 30, 31; p90 43, 47 |
| The film during those openings and closings | the window: `frame-drop-count` up by 1 in one run of the three, unchanged in two; the sheet: unchanged in both; `vo-delayed-frame-count` 0 throughout. Presentation times were not read |
| Memory (`phys_footprint` before, open for 6 s, 3 s after closing; two runs each) | the window: 772, 835, 827 and 775, 852, 844 MB (63 and 77 more while open, 55 and 69 still held after); the sheet: 773, 806, 795 and 772, 811, 799 (33 and 39; 22 and 27) |
| The player while the window has the keyboard (in front, active) | not key (`isFocused` false); its menus stay, its bars are not held |
| Escape, Cmd+comma, Cmd+W (in process, in front) | Escape closes the settings from their window, clears a search first, and does nothing on the shortcuts page; Cmd+comma from the player brings the window forward with the keyboard; the menu's Close Window closes the settings only, the film goes on |
| With the context menu in windows of its own (the default on macOS) | Settings from the menu opens the window from a small player and from the mini player, as it does from the menu inside the window (`FPUI_GLASS_MENU=window`); the menu opens over the player while the settings' window keeps the keyboard, and Escape then takes the menu first |
| Quit with the window open | clean: 0.17 s from the halt to the window destroyed, exit code 0 |
| Fullscreen entered with the window open (since KNOWN-ISSUES 103) | the window closes and the settings are the sheet over the film, on the section the window showed, still open; they stay the sheet after fullscreen; the next opening is a window again. Without this, a native fullscreen Space left the window on the desktop behind it |
| The player moved with the window open (since KNOWN-ISSUES 103) | the window stays where it is |
| The mini player toggled with the window open | the window stays on screen where it stood. Since KNOWN-ISSUES 103 it is put in front again after the swap: listed over the mini player's panel at the same level (3), and at level 0 after the way back |
| Memory over many openings (`phys_footprint` every 2 s, the film playing, 777 MB before) | the settings' window, 30 openings in 36 s: 820 to 895 MB while they go on, 825 after, level for the last 20 s (the sheet: up to 844, 784 to 805 after). The context menu in its own windows: 120 openings 797 to 830 and 813 after; about 480 openings in 120 s: 820 to 856, 832 to 841 at the end. Neither grows with the count |

Not checked: typing with a real keyboard and an input method, the shortcut recorder with real keys,
a real pointer (hover, dragging a slider past the window's edge, the wheel), a second display,
native fullscreen and Spaces with the window open, VoiceOver.

**Windows: run on 2026-12-02** (KNOWN-ISSUES 62: one fault, the remembered place, fixed; 580x490 holds at 150 %). **What was tested, in this order** (a build of this branch; `FPUI_GLASS_SETTINGS`
and the driver work there too):

1. A player under 580x490, the film playing: Settings from the bar's button. Expected: an ordinary
   window with the system's caption and the title "Settings" (in the interface's language), a
   taskbar button of its own, a solid plate with no acrylic, Onest as the font, no close button of
   the page's inside it. `state` in `FPUI_GLASS_SETTINGS_SEQ` prints the place and both frames.
2. Where it opened: its content should be inside the work area and beside the player. `bounds` is
   taken as the client area both at opening and live (the guide's word; on macOS the opening was
   the frame's corner): if the first position is off by the caption's height, `openingBounds` in
   `host/settings-window.ts` needs the same correction there, and `SettingsHost` will be seen
   moving the window once after it shows.
3. Move and resize it, close it, open it again: the same place and size. Then with the player on a
   second display. `__sk_window_popouts` gives the window's rectangle in physical px and the host
   layer divides by the player's scale: check a display at 150 %.
4. Always on top in the player's settings, and the mini player: the settings' window must stay
   over the player (it is made topmost with it, `alwaysOnTop` live). Toggle the mini player with
   the window open, both ways. The window is not owned there (`taskbar` left on) because an owned
   window dropped the owner's always-on-top in the popup windows' prototype.
5. Keys with the settings' window active: Escape (closes; not on the shortcuts page), Ctrl+comma
   from the player with the window behind it (it comes forward: there it is hidden and shown, the
   host has no call for it; look for a blink and for a picture that lags), Alt+F4 (the settings
   only), a text field (the player's keys must not act), the shortcut recorder.
6. Close the player with the window open; quit with it open; minimize the player.
7. Fullscreen (always the sheet) and a large window (the sheet), then make the large window small
   with the sheet open: it stays the sheet.
8. A hidden player: `hold_hidden_rect` in `windows/sys.rs` (KNOWN-ISSUES 57: Skathi keeps the
   rectangle a page sets while a window is hidden) holds for the player's window only. The settings'
   window may meet the same when it is asked to move while hidden (the fallback of "bring to front"
   hides and shows it): look at where it comes back.

## The version of a build

A build has one version, and it is given once, as `FP_VERSION` in the environment of the payload's
build (`build-macos.sh`, `build-windows.sh`, or `bun run payload` in `app/`):

```sh
FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh       # Windows: build-windows.sh
```

It is written into the payload, and Settings, General, About shows it ("Version 2.0.0-beta.N"), as
does the issue report. The same number then goes to `bundle-macos.sh` and to `vpk pack -v`. Until
this was added the payload always carried `"version"` of `app/sk.config.json`, so every beta said
"Version 2.0.0"; a build without the variable still does, and is not one to package as a beta.

`scripts/payload-version.mjs` is the whole of it. `publish` (what `bun run payload` runs after
staging) checks the value (`MAJOR.MINOR.PATCH` with an optional prerelease, no `v`, no build
metadata), writes a copy of `sk.config.json` with that version to `app/.skathi/sk.config.build.json`
(ignored by git, removed after the build), hands it to `sk publish --payload-only --config`, and
reads the version back out of the payload it made: the tracked `sk.config.json` is never written.
`check VERSION [app.skpk]` exits 1 when a payload carries another version, and says how to rebuild:
`bundle-macos.sh` runs it before it lays anything out, and a Windows package runs it by hand (step 4
there). `read [app.skpk]` prints the version a payload carries.

## Build and package (macOS)

First done for 2.0.0-beta.4 (2026-11-24), as a per-user, notarized `.pkg`; a disk image since 2.0.0-beta.11.
Until 2026-12-01 the test builds were a temporary "Frame Player Beta" (`app.frameplayer.beta`, `FramePlayerBeta`,
executable `fpui`); nothing of it was ever public, and Frame Player 2 does not update it or read its data.

1. `scripts/build-macos-libs.sh --v2`, then `FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh`
   (payload and release exe; "The version of a build" above).
2. `src-skathi/scripts/bundle-macos.sh OUT 2.0.0-beta.N` lays out `OUT/Frame Player 2.app`, and
   refuses to when the payload carries another version than the one it is given:
   `FramePlayer2` in `MacOS`, `src-skathi/lib` in `Frameworks`, the FFmpeg command-line tool
   (`src-skathi/ffmpeg-macos/bin/ffmpeg`, which casting prepares a file with) in `Helpers` with its run
   path set to `Frameworks`, the resources, `app.skpk`,
   `icons/icon.icns` and the MoltenVK ICD file under `Resources`; it fails if any Mach-O links outside
   the bundle and the system, or if the tool does not run from the bundle or is not the LGPL build.
   The `Info.plist` it writes says why the player uses the local network (`NSLocalNetworkUsageDescription`)
   and which Bonjour services it browses (`NSBonjourServices`): the system's prompt appears at the
   first search for a television, and shows that text.
3. `vpk pack -u FramePlayer2 -v 2.0.0-beta.N -c osx-arm64-stable -r osx-arm64 -e FramePlayer2
   -p "OUT/Frame Player 2.app" --packTitle "Frame Player 2" --bundleId app.frameplayer2
   --icon src-skathi/icons/icon.icns --signAppIdentity <Developer ID Application>
   --signInstallIdentity <Developer ID Installer> --signEntitlements
   src-skathi/frameplayer2.entitlements --notaryProfile <notarytool profile>` (vpk 1.2.161):
   signs deep with the hardened runtime, notarizes and staples the app and the `.pkg`.
4. vpk's `.pkg` offers an install for all users, into a root-owned `/Applications` bundle whose
   first update asks for a password. Make it per-user: expand it, set
   `enable_localSystem="false"` in `Distribution`, flatten, `productsign --timestamp` with the
   Developer ID Installer, `notarytool submit --wait`, `stapler staple`.
5. The drag-to-Applications disk image, from the same feed (since 2.0.0-beta.11):
   `DMGBUILD=<venv>/bin/dmgbuild src-skathi/scripts/dmg-macos.sh FEED "Frame Player 2.dmg"
   <Developer ID Application> <notarytool profile>` (`pip install dmgbuild` in a virtualenv, as
   version 1's release does). It takes the bundle out of vpk's `*-Portable.zip` (the same app
   the packages describe, `UpdateMac` and `sq.version` inside), lays it out as version 1's image
   (the repository's `scripts/dmg-settings.py`, given `src-skathi/dmg/background.tiff` and
   `src-skathi/icons/icon.icns`), signs, notarizes and staples the
   image. A copy dragged to `/Applications` or `~/Applications` updates without a password; one
   run from the image or translocated keeps the download and does not apply it (KNOWN-ISSUES 30).

`.github/workflows/release-v2.yml` runs these five steps on a `macos-26` runner: step 4 is
`scripts/pkg-per-user.sh`, the signing identities and the notarytool profile come from
`scripts/ci-keychain-macos.sh`, and `dmg-macos.sh` and `pkg-per-user.sh` take `NOTARY_KEYCHAIN` for a
profile kept outside the default keychain.

The entitlements are `allow-unsigned-executable-memory` only: it covers LuaJIT and
JavaScriptCore's MAP_JIT alike (the file says how that was measured).

## Build and package (Windows)

Compiled and run on Windows for the first time on 2026-11-24 (beta.3). The crate built with no
error and no warning; `cargo clippy` warns 8 times (KNOWN-ISSUES.md).

1. `bun install --frozen-lockfile` in `app/`: the page's packages, Skathi's from npm at the crate's
   version. (Until 0.12 they were packed from a git pin by `fetch-skathi.mjs`, KNOWN-ISSUES 5.)
2. `FP_VERSION=2.0.0-beta.N bun run payload` in `app/` ("The version of a build" above; nothing is
   installed at the repository root for it: the page and its `tsconfig` are the app's own).
3. `cargo build --release` in `src-skathi/`, with clang-cl on `PATH` for Skathi's C++ parts. The
   FFmpeg SDK (`include`, `lib`) is looked for in `src-skathi/ffmpeg` and `libclang.dll` in
   `src-skathi/tools` (`.cargo/config.toml`); `FFMPEG_DIR` and `LIBCLANG_PATH` in the environment
   name other folders. The SDK comes with the library set (`node src-skathi/scripts/libs-v2.mjs fetch
   windows` unpacks `lib-win/` and `ffmpeg/`); libclang is LLVM's own (`LIBCLANG_PATH='C:\Program
   Files\LLVM\bin'`, as CI sets it). `scripts/build-windows.sh` (steps 1 to 3 in one) checks before it
   builds and stops with a message naming the variables; it does not fall back to version 1's folders.
   The release exe is a GUI-subsystem program with `icons/icon.ico` (`src/windows/app.rc`).
4. A folder laid out as an install, `scripts/layout-windows.sh`: `target/release/frameplayer.exe` as
   `FramePlayer2.exe`, and everything in the set's `lib-win/`: `libmpv-2.dll` (PR #18845 +
   `patches/mpv-d3d11-overlay.diff`), the seven FFmpeg DLLs it and the thumbnail decoder share,
   `ffmpeg.exe` (casting prepares a file with it; it loads those DLLs from its own folder), and the
   MSVC runtime they link dynamically (`msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`);
   then `app.skpk` and `resources/`. `app.skpk` beside the exe is what makes it an installed copy.
   Before it is packed, `node src-skathi/scripts/payload-version.mjs check <version> <folder>/app.skpk`
   holds the payload to the number `vpk` is about to be given: nothing else on Windows does.
5. `vpk pack -u FramePlayer2 -v <version> -c win-x64-stable -r win-x64 -e FramePlayer2.exe
   --packTitle "Frame Player 2" --packAuthors "Frame Player" --shortcuts Desktop,StartMenuRoot
   --icon src-skathi/icons/icon.ico -p <folder> -o <releases>` with vpk 1.2.161, the version
   `Cargo.toml` pins the crate to. Without `-r win-x64` vpk packs for x86. The shortcuts are
   version 1's: its installer makes one in the Start menu and, checked by default, one on the
   desktop. `StartMenuRoot` alone (to beta.68) made no desktop one. An update creates a location
   the earlier package did not have, so beta.68 gets its desktop shortcut from the update too
   (Velopack's shortcut handling; not checked). Nothing is signed.

`.github/workflows/release-v2.yml` runs steps 1 to 5 on `windows-latest`: the library set from the
libs bucket (`scripts/libs-v2.mjs fetch windows`), libclang from the image's LLVM, step 4 as
`scripts/layout-windows.sh`. The set itself is built by `scripts/build-windows-libs.ps1` (mpv's own
Windows CI recipe, pinned by `patches/windows-libmpv.txt` and `patches/windows/libs.lock`), in CI by
`.github/workflows/windows-libs-v2.yml`, which also runs the host's clippy and tests on Windows against
the new set and, when they pass, publishes it (docs/v2-beta-release.md, "The libraries"). Every other change to the crate gets clippy and the tests
on Windows and macOS from `.github/workflows/rust-v2.yml`, against the published sets. On a Windows machine with Visual Studio
(the C++ tools and its own C++ Clang tools for Windows — the script takes clang from Visual Studio
and drops a standalone LLVM from `PATH`), NASM, Python, meson at the recipe's version and ninja, `pwsh src-skathi/scripts/build-windows-libs.ps1`
builds the same set into `src-skathi/lib-win` and `src-skathi/ffmpeg`.

`src/windows/velo.rs` is the Velopack side: `VelopackApp::build().run()` is the first thing
`main` does, so the install, update and uninstall hooks run and exit before anything else.

Still to check on Windows:

1. The picture on screen. Measured so far: a hidden, muted run of the install layout on the
   default `sklayer` attached the layer (HDR10 swap chain), played (`time-pos` 4.42 → 9.42 s in
   5 s, d3d11va) and quit with exit code 0 on `WM_CLOSE`. Not yet on screen: `sklayer`,
   `split`, `video`; on `sklayer` fullscreen in and out, the mini player in and out, a paused
   file entering fullscreen.
2. Sound plays with no switch set, and `FPUI_MUTE=1` silences it (the smoke run read `ao`
   `null`, `mute` yes, `volume` 0 with it set).
3. Subtitles on `split` (the bottom-third overlay band, `data-sk-overlay-band`, growing
   to full height when text is drawn above it).
4. Seekbar thumbnails, the open dialog, copy-frame to the clipboard, delete to the Recycle
   Bin, subtitle font import.
5. Data lands in `%APPDATA%\app.frameplayer2`, nothing in version 1's folders.
6. The installed copy: the hooks in `velopack.log`, an update from an older beta, the uninstall.
7. What came from Skathi's own APIs on 2026-11-30, by source only on Windows: the platform
   (`html[data-sk-windows]` set, the resize strips drawn, `\\` joining the resource paths), a link in
   the browser (Settings, About) and "Default apps" in the context menu (`ms-settings:defaultapps`;
   since 2026-12-05 the player's own page of it, `?registeredAppUser=Frame%20Player%202`),
   "Show in Explorer" with the file selected, and "Version 2.0.0" with "Interface: Skathi 0.10.0" in
   the settings.
8. `FP_VERSION` (2026-11-30, built and measured on macOS only): `FP_VERSION=2.0.0-beta.N
   src-skathi/scripts/build-windows.sh payload` ends with "the payload is version 2.0.0-beta.N" and
   leaves `git status` clean, `payload-version.mjs read` prints that number, `check` refuses another,
   and the installed copy says "Version 2.0.0-beta.N" in the settings. `payload-version.mjs` starts
   `bun` through a shell on Windows, which no run has exercised.
9. Skathi 0.10 (2026-11-30: built, run and compared with 0.9.0 on macOS; on Windows built and
   compared on 2026-12-01, KNOWN-ISSUES 52: the build, the starts, fullscreen, resize, the film's
   drivers, the forms comparison with hover and focus, the shell calls and the cost were run; a CPU
   without AVX2, a touch screen, the installed package's update and the mini player were not). No file of `src/windows/` changed: the embedder API it uses is the same
   source in both pins (`Layer`, `LayerHost`, `LayerPlacement`, `LayerFrame`, `Composition` and the
   surface types are unchanged files; `Builder` only gained methods), and a handle crosses it as a
   raw pointer or a `RawWindowHandle`, so this crate's `windows` 0.62 never meets Skathi's own
   bindings (the new `sk-windows` crate, over `windows-core` 0.100). To check:
   - `build-windows.sh` from a clean `git status`: there is no `gpui-local` any more and no script
     to run before cargo. `cargo build --release --locked` resolves and links: `sk-windows`, the
     `windows-*` 0.100 family and `windows-registry` 0.100 beside `windows` 0.62; the 2024 edition
     of Skathi's crates with Rust 1.100.0; the C++ parts with clang-cl as before. `cargo clippy
     --locked --all-targets -- -D warnings` (8 warnings were known before the move).
   - The exe starts on the build machine and on the oldest CPU at hand: it is compiled for baseline
     x86-64 ("Skathi" above); `dumpbin /disasm` or a run on a CPU without AVX2 is the proof nobody
     has yet.
   - The page starts ("Interface: Skathi 0.10.0"). (`bun.lock` against the packed tarballs,
     KNOWN-ISSUES 5, went with the git pin at 0.12.)
   - Form controls look as in beta.57. Skathi's default control styles are taken off by
     `Overrides.svelte` (KNOWN-ISSUES 52); with `FPUI_GLASS_SEQ=…,forms@<ms>` the boxes of two
     builds are compared line by line, as on macOS. Look at: the start screen's three buttons
     (Onest), the link dialog's field (37 px) and its focus ring, a track menu's rows
     (31 px), the context menu, every settings tab, and with the pointer over a button and with
     the keyboard's focus on one (hover and focus were not driven on macOS: from source only).
     Windows' own text weight rule (`font-dilation`) is in the same file and is not touched.
   - A context menu or any popup of Skathi's is not used by the page, so the acrylic fix of 0.10
     changes nothing here; the page's own context menu opens, scrolls and closes as before.
   - A touch screen, if the PC has one. Since 0.10 a finger is no longer turned into mouse
     messages by the system: gpui handles `WM_POINTER` itself and the page gets pointer events of
     type `touch`, touch events, a pan that scrolls, a long press as `contextmenu`, and a
     two-finger pinch as `gesture*` events and a Ctrl+wheel (which the page reads as a zoom of
     the picture). `windows/rz.rs` subclasses the window for mouse messages only: a finger on the
     top sizing border, a drag of the title bar by finger and a tap on the controls are new paths
     nobody has seen. Without a touch screen nothing of this runs: a mouse and a precision
     touchpad arrive as they did (`EnableMouseInPointer` is not called).
   - The routes: `sklayer` plays, fullscreen in and out with `FPUI_FS_ANIM`, a live resize by
     every edge (`FPUI_RZ_DRIVE=edge=all`), the mini player, the glass bar's picture
     (`FPUI_GLASS_KEEP`), the start-up trace (`FPUI_GLASS_START_LOG=1`) against beta.57's.
   - The package: `payload-version.mjs check <version> <folder>/app.skpk` reads the new archive
     (`HIVE.BANK`), and an update from a 0.9.0 beta to this one starts (the host refuses a payload
     of another Skathi, so exe and payload must arrive together, as Velopack delivers them).
10. Skathi master `1b22a3a3` (2026-12-01: built, run and compared with `6fad6815` on macOS,
    KNOWN-ISSUES 58; on Windows built, run and compared on 2026-12-02, the same entry: everything
    in the list below was run and is the same on the two pins, except the first click on an
    inactive window, the capture's loss and the drag threshold, which a run without synthetic
    input cannot make, and the taskbar button, hidden on that desktop. The Windows font list of
    `Overrides.svelte` measured as no longer needed, and left in place). The dependency tree resolves for `x86_64-pc-windows-msvc` with `--locked`
    and `.cargo/config.toml` is untouched (`+crt-static` alone, baseline x86-64). No file of
    `src/windows/` changed, and no public item of the embedder API was removed between the two
    pins (from source). To check:
    - `cargo build --release --locked` and `cargo clippy --locked --all-targets -- -D warnings`:
      the desktop services' line of `Cargo.toml` is new (on the `skathi` line since 0.12), and its
      `tray`, `notifications`, `dialogs`, `share`, `webauthn`, `media-session`, `capture`, `network`
      and `power` features are what the exe had before. The crates the two systems build went from 567 to 562 (`const-random`,
      `const-random-macro`, `crunchy`, `rand_chacha` and `tiny-keccak` left; the other fifty-one
      that left the lock were never in a macOS or Windows build). `frameplayer.exe --sk-host-info`
      lists the features.
    - Skathi now subclasses the main window itself (`WM_ENTERSIZEMOVE`, `WM_SIZING`,
      `WM_EXITSIZEMOVE`, for `moveend` / `resizeend`), beside `windows/rz.rs`'s subclass: a live
      resize by every edge (`FPUI_RZ_DRIVE=edge=all`), the top border's press (`FPUI_NC_DRIVE`),
      the shape guard, a drag of the title bar, fullscreen in and out.
    - gpui's input changed: a drag starts at the system's drag threshold, a held button is
      cancelled when the window loses the capture (`pointercancel`), and a click on an inactive
      window is deferred behind activation. Look at: the seekbar's drag leaving the window and
      coming back, a drag that ends outside it, the first click on the window when another app
      is in front (pause, the double click to fullscreen), the volume slider.
    - Windows shares its D3D11 shaders per device (argon-chat/skathi#183) and wgpu asks for no
      limit the adapter lacks: the start-up trace (`FPUI_GLASS_START_LOG=1`) and the glass bar
      against beta.62's.
    - Controls: with `font-family: inherit` working (argon-chat/skathi#198), `app.css`'s `button,
      input { font-family: inherit }` gives a control the page's whole font list, so the Windows
      rule in `Overrides.svelte` that names that list again is probably not needed; the `forms`
      step in Chinese on the two pins says (390 controls). On macOS the move changed a key's
      badge and a segment of symbols by a pixel (KNOWN-ISSUES 58).
    - Px grid tracks at 150 % (argon-chat/skathi#210): none is left in the page, a probe is the
      only way to see it (KNOWN-ISSUES 54).
    - `appWindow.setProgressBar` threw then (no `badge`): no bar on the taskbar button while a
      film played. The feature is on since, and the bar is the page's to set.
11. The accent and the one-panel onboarding (2026-12-02: built, run and measured on macOS; on Windows
    built, run and measured the same day, beta.65: the system's colour read for real at every start
    (`#0078d4` on that PC) and in `cargo test`; the event is tested by invoking its handler, since
    nothing short of changing the viewer's own setting raises it, which was not done. The panel's
    heights are in `WINDOWS`, the first frame of a start is in each of the ten stored accents (desktop
    frames, no frame of violet), the discs and the sliders round and clear at 125 and 150 %, the font list
    gone (KNOWN-ISSUES 58), a caption's stale width found and fixed (60). Not done on Windows: a change of
    the system's accent while the player runs, a grey accent, the background's automatic colour). The list
    as it was:
    - `cargo build --release --locked`: two more features of `windows` (`Foundation`,
      `UI_ViewManagement`), no new crate in the lock.
    - Settings, Appearance: the system's swatch is there and its half is the system's colour. With
      it chosen, changing the accent in Windows' settings changes the player's at once, with the
      window in front and behind another; a grey one gives white; "pick automatically from my
      background" too. `UISettings` answers on Skathi's thread (no apartment of ours there) and the
      event comes on a thread of the system's: a run that ends while the event is registered must
      close as before.
    - The first frame of a start with a stored accent is in it (the primary button, the chosen card), and
      with none is violet.
    - Onboarding: measure the panel's height at 100, 125, 150, 175, 200, 225, 250 and 300 %
      (`GPUI_SCALE_FACTOR`, `onb:start`, `room`) in the three languages and put the numbers into
      `app/src/lib/onboarding-size.ts` (`WINDOWS`, 539 at every scale until then); the window opens
      at that height with no later change, `body` whole without scrolling.
    - The panel's eight discs and two wheels are round and stand clear of one another at 125 and
      150 %; the two sliders' tracks and knobs; the head's three languages beside the speaker.
    - The CJK font list for controls in `Overrides.svelte` (KNOWN-ISSUES 58: 574 of 574 controls the
      same without it) is still in place and may go after one look at the panel in Chinese.
