//! Windows: the `native:mpv` module and the start of the app, with mpv drawing through the D3D11
//! render API (see `mpv.rs`).
//!
//! `--sk-host-info` and `--sk-host-types` are Skathi's: nothing here refuses an unknown argument,
//! so `Builder` answers them.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::{accent, audio_meta, commands, credits, frame_step, intro, mpv, shell, subtitle_fonts, sys, thumbs, velo};

struct MpvModule {
    core: Arc<mpv::Core>,
    pending: Mutex<Vec<String>>,
    fullscreen: std::sync::atomic::AtomicBool,
    /// The process was started with a file to open.
    with_file: bool,
}

/// The events are the same on both platforms, so the page can listen to all of them: `band`,
/// `fullscreen` and `topbar` are macOS' (never sent here), `overlay` is Windows', `resizing` both (here from sys.rs's
/// subclass). `open` is macOS' too: a file that arrives here while running comes through Skathi's
/// `appLaunch` (a second launch handed to this one), and so does a link to the player (`link` is
/// macOS'). An event the page subscribes to and the module
/// lacks stops the app at start: `render-busy` (render_watch.rs, both systems) is one the page
/// subscribes to at start.
#[skathi::module(events(event = Value, remote = Value, band = Value, overlay = Value, resizing = Value, fullscreen = Value, topbar = Value, accent = Value, menu = Value, open = Value, link = Value, "render-busy" = Value, preview = Value))]
impl MpvModule {
    /// The plugin's `init`: options in order, then `[name, format]` pairs to observe.
    pub fn init(&self, options: Vec<(String, Value)>, observed: Vec<(String, String)>) -> Result<(), String> {
        self.core.init(options, observed)
    }

    pub fn command(&self, name: String, args: Vec<Value>) -> Result<(), String> {
        let t = std::time::Instant::now();
        let r = self.core.command(&name, &args);
        slow_call(t, || format!("command {name} {}", args.first().map(|a| a.to_string()).unwrap_or_default().chars().take(40).collect::<String>()));
        r
    }

    pub fn set_property(&self, name: String, value: Value) -> Result<(), String> {
        let t = std::time::Instant::now();
        let r = self.core.set_property(&name, &value);
        slow_call(t, || format!("set {name}"));
        r
    }

    pub fn get_property(&self, name: String, format: String) -> Result<Value, String> {
        let t = std::time::Instant::now();
        let r = self.core.get_property(&name, &format);
        slow_call(t, || format!("get {name}"));
        r
    }

    pub fn destroy(&self) {
        self.core.destroy();
    }

    /// The command line's files, once.
    pub fn take_pending_files(&self) -> Vec<String> {
        std::mem::take(&mut *self.pending.lock().unwrap())
    }

    /// The command line's `-f`, once: a later ask must not put a viewer back into the fullscreen they left.
    pub fn take_fullscreen_request(&self) -> bool {
        self.fullscreen.swap(false, std::sync::atomic::Ordering::SeqCst)
    }

    // ---- The player's small commands (commands.rs), under their Tauri names in camelCase.

    #[task]
    pub fn folder_entries(&self, path: String) -> Result<Vec<String>, String> {
        commands::folder_entries(&path)
    }

    #[task]
    pub fn paths_exist(&self, paths: Vec<String>) -> Vec<bool> {
        commands::paths_exist(&paths)
    }

    #[task]
    pub fn release_hash(&self, path: String) -> Result<Value, String> {
        commands::release_hash(&path)
    }

    #[task]
    pub fn external_track_dirs(&self, path: String) -> Value {
        commands::external_track_dirs(&path)
    }

    pub fn user_mpv_conf(&self) -> Result<Value, String> {
        commands::user_mpv_conf()
    }

    /// `value` null comments the key out.
    pub fn mpv_conf_set(&self, key: String, value: Value) -> Result<(), String> {
        let text = match &value {
            Value::Null => None,
            Value::String(s) => Some(s.clone()),
            other => Some(other.to_string()),
        };
        commands::mpv_conf_set(&key, text.as_deref())
    }

    pub fn third_party_notices(&self) -> Result<String, String> {
        commands::third_party_notices()
    }

    pub fn screenshot_dir(&self) -> Result<String, String> {
        commands::screenshot_dir()
    }

    pub fn screenshot_clip_path(&self) -> String {
        commands::screenshot_clip_path()
    }

    #[task]
    pub fn screenshot_to_clipboard(&self, path: String) -> Result<(), String> {
        commands::screenshot_to_clipboard(&path)
    }

    #[task]
    pub fn trash_file(&self, path: String) -> Result<(), String> {
        // In order, on a worker: the storyboard lets go of the file (trash.rs), or it writes a
        // cache for a file that is gone; the caches are forgotten while the file is still there
        // (the storyboard's name needs its size and mtime, and a save handed off when playback
        // moved on is revoked); then the file goes.
        thumbs::release_file(thumbs::state(), &path);
        thumbs::forget_thumbs(path.clone());
        commands::trash_file(&path)
    }

    pub fn primary_button_down(&self) -> bool {
        sys::primary_button_down()
    }

    /// The system's accent colour, `#rrggbb` (accent.rs), null where it does not say; a change is the
    /// `accent` event.
    pub fn system_accent(&self) -> Option<String> {
        let core = self.core.clone();
        accent::watch(move |color| {
            if let Some(ui) = core.ui.get() {
                let _ = ui.emit_to("mpv", "accent", &serde_json::json!({ "color": color }));
            }
        })
    }

    /// Whether the window's display can show HDR and whether Windows has it on now (sys.rs `hdr_status`):
    /// `{ supported, enabled }`, null when the system does not say. A task: the DisplayConfig query
    /// is not free, and the settings ask every few seconds while they are open.
    #[task]
    pub fn hdr_status(&self) -> Value {
        let hwnd = self.core.window.load(std::sync::atomic::Ordering::Relaxed);
        // Null when the system does not say: not knowing is not a display that switched to SDR.
        sys::hdr_status(hwnd).map_or(Value::Null, |(supported, enabled)| serde_json::json!({ "supported": supported, "enabled": enabled }))
    }

    /// Which of the drivers' own video processors the adapter the picture is drawn on accepts, for
    /// mpv's `d3d11vpp` (mpv.rs `upscalers`, V2-28): `{ rtx, rtxHdr, intel }`. The GPU and its driver,
    /// not whether the viewer enabled it in the vendor's control panel (no driver call says) nor
    /// whether Windows has HDR on now (`hdr_status`). A task: the first call makes a D3D11 device;
    /// the answer is kept per adapter.
    #[task]
    pub fn system_upscalers(&self) -> Value {
        mpv::upscalers::system_upscalers().to_json()
    }

    /// Whether the driver applies RTX Video Super Resolution and RTX Video HDR now, i.e. whether the
    /// viewer has them on in the NVIDIA App (System > Video > RTX Video Enhancements): `{ rtx, rtxHdr,
    /// rtxHdrPeak }`, the first two `true`, `false`, or null where it cannot be told (not an NVIDIA RTX
    /// adapter, an error), the third the App's RTX Video HDR peak in nits, or null where it has none. A
    /// synthetic frame through a throw-away video processor, with the extension and without (mpv.rs
    /// `upscalers::system_upscalers_active`); never cached. A task: never on the render thread.
    #[task]
    pub fn system_upscalers_active(&self) -> Value {
        mpv::upscalers::system_upscalers_active().to_json()
    }

    pub fn double_click_time(&self) -> u32 {
        sys::double_click_ms()
    }

    pub fn debug_log_state(&self) -> Value {
        commands::debug_log_state()
    }

    pub fn debug_log_set(&self, on: bool) -> Value {
        commands::debug_log_set(on)
    }

    /// logs.rs: the file mpv writes its log to this session (`log-file`), in the cache folder.
    /// A task: it creates the folder and keeps last session's file.
    #[task]
    pub fn mpv_log_path(&self) -> Result<String, String> {
        crate::logs::mpv_log_path()
    }

    /// logs.rs: the tail of mpv's log, `null` when there is no file.
    #[task]
    pub fn diag_mpv_tail(&self) -> Value {
        crate::logs::diag_mpv_tail()
    }

    /// logs.rs: the tail of the host's own log (`frameplayer.log`), or why there is none.
    #[task]
    pub fn diag_native_tail(&self) -> Value {
        crate::logs::diag_native_tail()
    }

    /// logs.rs: the file the report's "Open log folder" shows. A task: it asks the disk.
    #[task]
    pub fn diag_log_file(&self) -> Option<String> {
        crate::logs::diag_log_file()
    }

    /// logs.rs: whether this copy is installed, and the previews' FFmpeg.
    pub fn diag_build(&self) -> Value {
        crate::logs::diag_build()
    }

    pub fn subtitle_fonts_dir(&self) -> Result<String, String> {
        subtitle_fonts::subtitle_fonts_dir()
    }

    #[task]
    pub fn subtitle_fonts_list(&self) -> Result<Value, String> {
        subtitle_fonts::subtitle_fonts_list()
    }

    #[task]
    pub fn subtitle_font_add(&self, path: String) -> Result<Value, String> {
        subtitle_fonts::subtitle_font_add(&path)
    }

    pub fn subtitle_font_remove(&self, name: String) -> Result<(), String> {
        subtitle_fonts::subtitle_font_remove(&name)
    }

    /// now_playing.rs is the macOS Now Playing centre; the player has no Windows side to it
    /// (`now_playing_start` and `now_playing_set` do nothing there either). Kept so that the
    /// module's surface is the macOS port's.
    pub fn now_playing_start(&self) {}

    pub fn now_playing_set(&self, _info: Value) -> Result<(), String> {
        Ok(())
    }

    pub fn mpv_shader_cache_dir(&self) -> Result<String, String> {
        commands::mpv_shader_cache_dir()
    }

    /// lib.rs `zoom_pan`: the three properties back to back on one thread.
    pub fn zoom_pan(&self, z: f64, x: f64, y: f64) -> Result<(), String> {
        self.core.set_property("video-zoom", &Value::from(z))?;
        self.core.set_property("video-pan-x", &Value::from(x))?;
        self.core.set_property("video-pan-y", &Value::from(y))
    }

    /// FPUI_HIDDEN=1: the window is never shown (memory runs without a window on screen); the stub
    /// skips the interface's show/focus calls.
    pub fn hidden(&self) -> bool {
        std::env::var("FPUI_HIDDEN").is_ok_and(|v| v == "1")
    }

    /// What Tauri calls the resource directory: `lua/`, `shaders/` and the notices.
    pub fn resource_dir(&self) -> String {
        commands::resource_dir().to_string_lossy().into_owned()
    }

    /// Version 2's data directory, for the paths the interface asks Tauri for.
    pub fn data_dir(&self) -> String {
        commands::data_dir().to_string_lossy().into_owned()
    }

    /// Whether this is a portable copy and where its state is: `{ portable, installed, location }`
    /// (commands.rs `portable_state`).
    pub fn portable_state(&self) -> Value {
        commands::portable_state()
    }

    /// Whether the file types open this copy now: `all`, `some` (a registration that went part of
    /// the way) or `none` (shell.rs `ownership`). A task: it reads a ProgId per extension.
    #[task]
    pub fn shell_handler_state(&self) -> String {
        shell::exe().map_or(shell::Ownership::None, |exe| shell::ownership(&exe)).as_str().to_string()
    }

    /// A portable copy's switch: register it for the file types, or take that back (shell.rs `set`).
    /// Answers what `shell_handler_state` would afterwards. Refused for any other copy: an
    /// installation's registration is its installer's.
    #[task]
    pub fn shell_handler_set(&self, on: bool) -> Result<String, String> {
        if commands::portable_root().is_none() {
            return Err("not a portable copy".into());
        }
        shell::set(on).map(|o| o.as_str().to_string())
    }

    /// Whether mpv draws into a layer under the window (the page then asks for a transparent backdrop).
    pub fn layer_route(&self) -> bool {
        matches!(self.core.route, mpv::Route::Layer | mpv::Route::SkLayer)
    }

    /// FPUI_GLASS: the page's mode (`data-glass`, look.ts), as on macOS: `slang` (backdrop.rs, the liquid-plus
    /// bar) when unset, `css`, or off.
    pub fn glass(&self) -> String {
        crate::glass::mode()
    }

    pub fn glass_drive(&self) -> String {
        std::env::var("FPUI_GLASS_DRIVE").unwrap_or_default()
    }

    pub fn glass_cycle(&self) -> String {
        std::env::var("FPUI_GLASS_CYCLE").unwrap_or_default()
    }

    /// Any `FPUI_GLASS_*` switch the page's drivers read, and onboarding's: `FPUI_ONBOARDING` (`always`:
    /// onboarding at every start without a file, for testing it), `FPUI_ONBOARDING_AUDIO`, `FPUI_ONBOARDING_SUN`.
    pub fn glass_env(&self, name: String) -> String {
        if !name.starts_with("FPUI_GLASS_") && !name.starts_with("FPUI_ONBOARDING") {
            return String::new();
        }
        std::env::var(name).unwrap_or_default()
    }

    /// A fullscreen transition runs or a request for one waits: what the page's wait for "the change is over"
    /// asks (tauri-stub.ts `windowTransition.settled`; the macOS host's `fs_busy`). Here that is the queue
    /// having a target, which it has only while a request runs or waits, or the picture's animation and the
    /// chain's resize after it still under way.
    pub fn fs_busy(&self) -> bool {
        let visual = self.core.sk_visual.lock().unwrap();
        visual.queue.target().is_some() || visual.fs_busy()
    }

    /// The picture is laid out in the window (the onboarding demo's backdrop, `unit` > 0) or is a film again (0):
    /// the page's `window_picture_laid_out`. On macOS that decides which frame a fullscreen transition holds.
    /// Here it decides how mpv paces the picture: the demo runs with `video-sync=audio`, and the sync the host
    /// started with comes back with the film. A synthetic 30 fps picture has no cadence to keep, and on the
    /// display's clock it cost more: with `display-resample` mpv counted 6 to 14 delayed frames in the demo's
    /// first 19 s where the audio clock had none, and the frame cache held two more frames of the window's size
    /// (+128 MB of GPU memory in a 3840x2160 window; measured, KNOWN-ISSUES 43). It was first done because the
    /// backdrop's second pass, then a hook on the output, was skipped where frames come from that cache; the
    /// pass is a hook on the source now and runs either way.
    pub fn fs_laid_out(&self, unit: f64) {
        // How the picture is shown while the window changes size (mpv.rs `LAID_UNIT`), with the shape of the
        // screen the window is on.
        crate::mpv::set_laid_out(unit, sys::screen_shape(self.core.window.load(std::sync::atomic::Ordering::Relaxed)));
        if crate::mpv::resample() {
            let sync = if unit > 0.0 { "audio" } else { "display-resample" };
            let _ = self.core.set_property("video-sync", &Value::String(sync.into()));
        }
    }

    // ---- The update (update.rs). The page checks (a task: the network), starts the download (a
    // thread of the update's own) and asks for the restart; `update_state` is what it polls while a
    // download runs.

    /// One check of the feed: `{ phase, version, notes, percent, error, blocked }` (`blocked` is
    /// macOS' and always null here).
    #[task]
    pub fn update_check(&self) -> Value {
        let mut v = crate::update::check(&|e| velo::log(e));
        v["blocked"] = Value::Null;
        v
    }

    /// Starts downloading what the check found, on a thread of its own, and answers at once with the
    /// state (`downloading`); the page polls `update_state` until `ready` or `failed`.
    pub fn update_download(&self) -> Value {
        let mut v = crate::update::start_download(std::sync::Arc::new(|e: &str| velo::log(e)));
        v["blocked"] = Value::Null;
        v
    }

    /// This copy's version and its package's notes, for "what's new" after an update:
    /// `{ version, notes, restarted }`. A file read: a task.
    #[task]
    pub fn update_installed_notes(&self) -> Value {
        crate::update::installed_notes()
    }

    pub fn update_state(&self) -> Value {
        let mut v = crate::update::snapshot();
        v["blocked"] = Value::Null;
        v
    }

    /// The downloaded release is applied: Velopack's updater waits for this process, the window
    /// closes, the new version starts.
    pub fn update_apply(&self) -> Result<(), String> {
        crate::update::apply(&|e| velo::log(e))?;
        velo::close_for_update();
        Ok(())
    }

    /// The player quits and starts again (`relaunch.rs`): the end of an import from version 1. With
    /// an update downloaded, the quit applies it and Velopack's updater is what starts the player.
    pub fn restart(&self) -> Result<(), String> {
        // The test scripts' download-only run keeps its package, as at a quit (`update.rs`).
        let download_only = std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0");
        let updating = !download_only && crate::update::apply(&|e| velo::log(e)).is_ok();
        if !updating {
            crate::relaunch::start_after_exit()?;
        }
        velo::close_for_update();
        Ok(())
    }

    /// Whether the process was started with a file to open: asked before the page has taken the files
    /// (`take_pending_files`), by what decides how a start looks (tauri-stub.ts, the start's cover).
    pub fn started_with_file(&self) -> bool {
        self.with_file
    }

    /// Whether the main window draws in half float now (`windowHdr`, Skathi's report of its display): the
    /// page asks for HDR output while an HDR file is open (`appWindow.hdrOutput`, hdr-text.svelte.ts), and
    /// in half float DWM lets more of the picture through its translucent shades, which it compensates.
    pub fn window_hdr(&self) -> bool {
        self.core.ui.get().and_then(|ui| ui.display()).is_some_and(|d| d.output_hdr)
    }

    /// The picture's presents since its file's playback began (mpv.rs `picture_presents`): 0 until the first
    /// frame of the file now loading is on its way to the screen.
    pub fn picture_presents(&self) -> u32 {
        crate::mpv::picture_presents()
    }

    /// The page changed what a box under the resting pointer asks for as its cursor (`window_pointer_refresh`):
    /// Skathi chooses the cursor when a pointer event comes, from the boxes as they were painted then, and does
    /// not look again when they change. The pointer's place is told to the window once more (sys.rs).
    pub fn pointer_refresh(&self) {
        sys::pointer_refresh(self.core.window.load(std::sync::atomic::Ordering::Relaxed));
    }

    /// `FPUI_PTR_TEST=1` or `2` (rz.rs `test_pointer`): a pointer event at that point of the window (CSS px), posted to
    /// the window as the system posts one, and the cursor the window then takes logged (`[ptr]`).
    pub fn test_pointer(&self, kind: i32, x: f64, y: f64, tag: String) {
        crate::rz::test_pointer(self.core.window.load(std::sync::atomic::Ordering::Relaxed), kind, x, y, tag);
    }

    /// Skathi's monotonic clock in ms, so page logs and host logs share one.
    pub fn glass_ms(&self) -> f64 {
        skathi::monotonic_ns() as f64 / 1e6
    }

    /// `FPUI_GLASS_LOG=1` or `FPUI_OSC_LOG=1`: the page logs the control bar's hide and show (osc-log.svelte.ts).
    pub fn osc_log(&self) -> bool {
        crate::glass::osc_log_on()
    }

    /// The page's diagnostic line on stderr (`frameplayer.log` for an installed copy), on the host's clock.
    pub fn osc_log_line(&self, line: String) {
        eprintln!("[fp-osc] t={:.1} {line}", skathi::monotonic_ns() as f64 / 1e6);
    }

    /// For the next `ms`, each frame of the video's picture is logged as Skathi reports it: presented (the refresh it was
    /// shown on) or dropped and why (`[fp-picture]`). Was the local patch's `[sk-present]` log of the page's draws.
    pub fn osc_log_presents(&self, ms: f64) {
        if crate::glass::osc_log_on() {
            crate::backdrop::log_frames_for(ms);
        }
    }

    /// Read-only counters for the `sklayer` route: what `<sk-layer>` was told so far, and the display
    /// `on_display_change` last gave.
    pub fn sk_layer_stats(&self) -> Value {
        let s = self.core.sk_visual.lock().unwrap();
        let d = *self.core.display.lock().unwrap();
        serde_json::json!({ "attaches": s.attaches, "places": s.places, "hides": s.hides, "noComposition": s.no_composition,
            "display": d.map(|d| serde_json::json!({ "hdr": d.hdr, "sdrWhite": d.sdr_white_nits, "peak": d.peak_nits, "fullFrame": d.full_frame_nits, "potentialHeadroom": d.potential_headroom })) })
    }

    /// The fullscreen transition as an animation of the video's visual, without the page's black veil
    /// (mpv.rs `FsAnim`; `sklayer` only). The default since 2.0.0-beta.7, once the picture kept its shape
    /// through it (ui-port REPORT 52); `FPUI_FS_ANIM=0` goes back to the fade through black, a number sets
    /// the length. The length in ms, 0 when off.
    pub fn fs_anim_ms(&self) -> u32 {
        if self.core.route != mpv::Route::SkLayer {
            return 0;
        }
        match std::env::var("FPUI_FS_ANIM") {
            Ok(v) if v == "1" => 220,
            Ok(v) => v.parse().unwrap_or(0),
            Err(_) => 220,
        }
    }

    /// Entering: remember the video's box on screen; the next size Skathi gives the layer animates.
    pub fn fs_anim_enter(&self, ms: u32) -> bool {
        let hwnd = self.core.window.load(std::sync::atomic::Ordering::Relaxed);
        // A laid-out picture going from a narrow window to the screen: its chain for the way (mpv.rs `Span`).
        let from = self.core.sk_visual.lock().unwrap().box_size();
        if let (Some(a), Some(b)) = (from, sys::screen_size(hwnd)) {
            self.span_begin(a, (b.0 as f64, b.1 as f64));
        }
        unsafe { self.core.sk_visual.lock().unwrap().fs_enter(hwnd, ms) }
    }

    fn span_begin(&self, a: (f64, f64), b: (f64, f64)) {
        let core = &self.core;
        crate::mpv::span_begin(a, b, || shader_opts(core), |v| core.set_property("glsl-shader-opts", &Value::String(v.into())).is_ok());
    }

    /// Leaving, while the window is still fullscreen: the visual shrinks to its box before entering. The
    /// page restores the window when `ms` is up; `false` when there is nothing to animate to.
    pub fn fs_anim_exit(&self, ms: u32) -> bool {
        let hwnd = self.core.window.load(std::sync::atomic::Ordering::Relaxed);
        // And back to a narrow window.
        let ends = {
            let v = self.core.sk_visual.lock().unwrap();
            v.box_size().zip(v.restore_size())
        };
        if let Some((a, b)) = ends {
            self.span_begin(a, b);
        }
        unsafe { self.core.sk_visual.lock().unwrap().fs_exit(hwnd, ms) }
    }

    /// Whether the fullscreen transition started last is still under way in the host (mpv.rs `fs_busy`): the
    /// stub calls `fs_next` only once it reads `false`.
    pub fn fs_anim_busy(&self) -> bool {
        self.core.sk_visual.lock().unwrap().fs_busy()
    }

    /// The page asks for its fullscreen state through the host's queue (mpv.rs `FsQueue`): `true` when there is
    /// one, which is when the transition is animated (`fs_anim_ms` > 0). The stub then has the page ask at once.
    pub fn fs_queued(&self) -> bool {
        self.fs_anim_ms() > 0
    }

    /// A request for `on`, the window being `actual` now: "enter", "exit", "queued" or "none" (`FsQueue::request`).
    pub fn fs_request(&self, on: bool, actual: bool) -> String {
        self.core.sk_visual.lock().unwrap().queue.request(on, actual).into()
    }

    /// The transition the stub ran is over in the host (`fs_anim_busy` false), or was given up: what comes next.
    pub fn fs_next(&self, actual: bool) -> String {
        self.core.sk_visual.lock().unwrap().queue.next(actual).into()
    }

    /// Whether the transition about to move to `on` is still the last request.
    pub fn fs_wanted(&self, on: bool) -> bool {
        self.core.sk_visual.lock().unwrap().queue.wanted(on)
    }

    /// The mini player's way in or out, its change of shape and the fit to a picture's shape, the frame animated
    /// by the host with the picture held and the page covered (morph.rs; KNOWN-ISSUES 83). CSS px of the virtual
    /// screen, the outer frame; `corner` puts it in the bottom right corner of the work area of the window's
    /// monitor, `pad` in. The frame it goes to, or null where the host does not do it (the page's old path).
    #[allow(clippy::too_many_arguments)]
    pub fn mini_morph(&self, x: f64, y: f64, w: f64, h: f64, corner: bool, pad: f64, ms: f64, grow: bool) -> Value {
        if self.core.route != mpv::Route::SkLayer {
            return Value::Null;
        }
        let hwnd = self.core.window.load(std::sync::atomic::Ordering::Relaxed);
        crate::morph::start(&self.core.sk_visual, hwnd, x, y, w, h, corner, pad, ms, grow)
    }

    /// A way of `mini_morph` runs.
    pub fn mini_morph_busy(&self) -> bool {
        crate::morph::busy()
    }

    /// The state the window is heading to while a request runs or waits, `null` when idle (`is_fullscreen`).
    /// A menu in windows of its own goes see-through while a picture slider is dragged: the system
    /// material behind each of the engine's popups, shown or hidden (sys.rs). The page's thread.
    pub fn popup_material(&self, shown: bool) {
        sys::popup_material(shown);
    }

    pub fn fs_target(&self) -> Value {
        self.core.sk_visual.lock().unwrap().queue.target().map_or(Value::Null, Value::Bool)
    }

    /// Read-only: the producer's counters (presents accepted, `Busy`, errors, the ring).
    pub fn producer_stats(&self) -> Value {
        self.core.stats()
    }

    // ---- thumb_service.rs (src/thumbs.rs): the storyboard, the hover frame, posters, crop, titles.
    // Bytes go to JS as a `Uint8Array` ([f64 key LE][JPEG], as the player's raw Response). What
    // touches the disk or decodes is a #[task], off the JS thread (thumb_start reads the cache file).

    #[task]
    pub fn thumb_start(&self, path: String, duration: f64) {
        // FPUI_NO_THUMBS=1 leaves the storyboard unbuilt (memory attribution).
        if std::env::var("FPUI_NO_THUMBS").is_ok_and(|v| v == "1") {
            return;
        }
        thumbs::thumb_start(path, duration)
    }

    #[task]
    pub fn thumb_get(&self, path: String, pos: f64, exact: bool) -> Result<Vec<u8>, String> {
        thumbs::thumb_get(path, pos, exact)
    }

    /// V2-12: the exact frame at `pos`, from the preview core, onto `<sk-layer name="preview">`; the
    /// frame's time when it is there. A rejection sends the page to `thumb_get`, except Auto's "off"
    /// for the file's kind (preview_verdict.rs `AUTO_OFF`), which `always` ignores. `source`: what
    /// playback opened (a torrent's loopback address where `path` is its file on disk), whose kind Auto
    /// reads from playback.
    ///
    /// Started here and answered with the `preview` event, `{id, ok, value | error}`: opening a core can
    /// take seconds, and a link's waits on the network, so neither holds one of Skathi's task workers.
    #[allow(clippy::too_many_arguments)]
    pub fn preview_frame(&self, id: f64, path: String, source: String, pos: f64, width: u32, always: bool, limit_ms: f64) {
        let core = self.core.clone();
        let spawned = std::thread::Builder::new().name("mpv-preview-ask".into()).spawn(move || {
            let answer = match core.preview_frame(&path, &source, pos, width, always, limit_ms) {
                Ok(pts) => serde_json::json!({ "id": id, "ok": true, "value": pts }),
                Err(error) => serde_json::json!({ "id": id, "ok": false, "error": error }),
            };
            if let Some(ui) = core.ui.get() {
                let _ = ui.emit_to("mpv", "preview", &answer);
            }
        });
        if let Err(e) = spawned {
            if let Some(ui) = self.core.ui.get() {
                let _ = ui.emit_to("mpv", "preview", &serde_json::json!({ "id": id, "ok": false, "error": e.to_string() }));
            }
        }
    }

    /// V2-12 step 5: whether a hover over `path` shows its storyboard cell as a PQ picture on
    /// `<sk-layer name="preview">` (`thumb_show`) rather than as the page's JPEG: an HDR file on an HDR
    /// display. Flags only, no decoding: asked at every hover.
    pub fn thumb_layered(&self, path: String) -> bool {
        self.core.storyboard_hdr() && thumbs::has_pq_cells(&path)
    }

    /// V2-12: the page asks for a picture on `<sk-layer name="preview">`, its request `seq` (a cell, or
    /// `exact` the frame under a resting cursor), before the request itself, so the layer keeps the
    /// page's order whatever order the answers come in.
    pub fn preview_asked(&self, seq: f64, exact: bool) {
        mpv::preview_layer::asked(seq.max(0.0) as u64, exact)
    }

    /// V2-12 step 5: `thumb_get`'s frame as its PQ picture, onto `<sk-layer name="preview">`: the cell
    /// at `pos`, or (`exact`) the frame there. `seq` orders the page's requests; `crop` is the part of
    /// the frame the popup's box shows, `[x, y, w, h]` as fractions. The key `thumb_get` would answer.
    #[task]
    pub fn thumb_show(&self, path: String, pos: f64, exact: bool, seq: f64, crop: Vec<f64>) -> Result<f64, String> {
        if !self.core.storyboard_hdr() {
            return Err("the picture is not shown as HDR".into());
        }
        let (key, jpeg) = thumbs::thumb_get_pq(&path, pos, exact)?;
        let crop = [0, 1, 2, 3].map(|i| crop.get(i).copied().unwrap_or(if i < 2 { 0.0 } else { 1.0 }));
        // R10G10B10A2: red in the low ten bits.
        let (mut words, w, h) = thumbs::pq_cell_words(&jpeg, crop, false)?;
        let name = format!("{}-{pos:.3}", if exact { "thumbs-exact" } else { "cell" });
        thumbs::dump_pq_cell(&jpeg, &format!("{name}.jpg"));
        // Tone-mapped as mpv maps this file's picture, when it does (tonemap.rs).
        let tone = mpv::tonemap::for_path(&path);
        mpv::preview_layer::show_cell(&mut words, (w, h), seq.max(0.0) as u64, exact, tone.as_deref())?;
        if tone.is_some() {
            mpv::tonemap::dump_words(&words, (w, h), &format!("{name}-mapped.png"));
        }
        Ok(key)
    }

    pub fn set_private_paths(&self, paths: Vec<String>, all: bool) {
        thumbs::set_private_paths(paths, all)
    }

    #[task]
    pub fn forget_thumbs(&self, path: String) {
        thumbs::forget_thumbs(path)
    }

    #[task]
    pub fn forget_thumbs_under(&self, folder: String) -> f64 {
        thumbs::forget_thumbs_under(folder) as f64
    }

    #[task]
    pub fn clear_thumb_cache(&self) {
        thumbs::clear_thumb_cache()
    }

    #[task]
    /// `id`: the start screen's entry, empty for any other caller (thumbs.rs `poster_decode`).
    pub fn poster_frame(&self, path: String, pos: f64, id: String, epoch: f64) -> Result<Vec<u8>, String> {
        thumbs::poster_frame(path, pos, id, thumbs::request_epoch(epoch))
    }

    #[task]
    pub fn poster_frame_wide(&self, path: String, pos: f64, width: u32, id: String, epoch: f64) -> Result<Vec<u8>, String> {
        thumbs::poster_frame_wide(path, pos, width, id, thumbs::request_epoch(epoch))
    }

    /// A `#[task]`: a poster scaled down to a card is a decode and an encode.
    #[task]
    pub fn poster_saved(&self, id: String, width: u32) -> Result<Vec<u8>, String> {
        thumbs::poster_saved(id, width)
    }

    /// The disk caches' purge count, read synchronously as a poster is asked for (`host/thumbs.ts`): the
    /// request's filing is held to it, not to when its task gets a worker (thumbs.rs `cache_epoch`).
    /// Lock-free, so a purge deleting files meanwhile does not hold the page up.
    pub fn cache_epoch(&self) -> f64 {
        thumbs::cache_epoch() as f64
    }

    /// Where mpv is to write the frame a poster is made from (emptied first).
    pub fn poster_frame_path(&self) -> String {
        thumbs::poster_frame_path()
    }

    /// Waits for mpv's frame, scales it and files it under `id`.
    #[task]
    pub fn poster_from_frame(&self, id: String, source: String) -> Result<bool, String> {
        thumbs::poster_from_frame(id, source)
    }

    /// Waits (up to 5 s) for mpv to finish writing the frame.
    #[task]
    pub fn poster_frame_ready(&self) -> bool {
        thumbs::poster_frame_ready()
    }

    /// Frames of captures that filed nothing, and of a run that ended mid-way.
    #[task]
    pub fn sweep_poster_frames(&self) {
        thumbs::sweep_poster_frames()
    }

    pub fn discard_poster_frame(&self) {
        thumbs::discard_poster_frame()
    }

    pub fn forget_poster(&self, id: String) {
        thumbs::forget_poster(id)
    }

    #[task]
    pub fn purge_link_posters(&self) -> f64 {
        thumbs::purge_link_posters() as f64
    }

    #[task]
    pub fn prune_posters(&self, keep: Vec<String>) -> f64 {
        thumbs::prune_posters(keep) as f64
    }

    /// `null` when there are no bars worth removing.
    #[task]
    pub fn crop_detect(&self, path: String, positions: Option<Vec<f64>>) -> Result<Value, String> {
        thumbs::crop_detect(path, positions).map(|r| serde_json::to_value(r).unwrap_or(Value::Null))
    }

    /// The keyframe groups around `pos` and this machine's memory, for the frame stepper's
    /// decision to decode backward (`frame_step.rs`).
    #[task]
    pub fn frame_step_probe(&self, path: String, pos: f64) -> Result<Value, String> {
        frame_step::frame_step_probe(path, pos).map(|g| serde_json::to_value(g).unwrap_or(Value::Null))
    }

    /// The opening of `path`, by its sound shared with `neighbour` (another episode); `null` when
    /// none was found. Both must be whole files on disk.
    #[task]
    pub fn intro_find(&self, path: String, neighbour: String) -> Result<Value, String> {
        intro::intro_find(path, neighbour).map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
    }

    /// The closing credits of `path`: by their song shared with one of `neighbours` (other
    /// episodes, tried in order), and by the picture (a run of black at the end) with the timing of
    /// its subtitles, the external files among them in `subtitles`; `null` when none was found.
    /// They end before the file does when a scene follows the song. Whole files on disk only.
    #[task]
    pub fn credits_find(&self, path: String, subtitles: Vec<String>, neighbours: Vec<String>) -> Result<Value, String> {
        credits::credits_find(path, subtitles, neighbours).map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
    }

    #[task]
    pub fn container_titles(&self, paths: Vec<String>) -> Vec<Option<String>> {
        thumbs::container_titles(paths)
    }

    /// audio_meta.rs: the cover of an audio file, the picture inside it or one beside it, as the
    /// JPEG or PNG it was stored as; empty when it has none.
    #[task]
    pub fn cover_art(&self, path: String) -> Result<Vec<u8>, String> {
        Ok(audio_meta::cover_bytes(&path).unwrap_or_default())
    }

    /// `[disc, track]` per file, in the order given; `null` where the tags do not say.
    #[task]
    pub fn audio_track_numbers(&self, paths: Vec<String>) -> Vec<Option<(u32, u32)>> {
        audio_meta::track_numbers(&paths)
    }

    /// Seconds per file, in the order given; `null` where it cannot be told.
    #[task]
    pub fn audio_durations(&self, paths: Vec<String>) -> Vec<Option<f64>> {
        audio_meta::durations(&paths)
    }

    /// The system's file dialog; empty when cancelled.
    #[task]
    pub fn open_dialog(&self, multiple: bool, directory: bool) -> Vec<String> {
        sys::open_panel(multiple, directory)
    }
}

/// `std::fs::canonicalize` answers a verbatim path (`\\?\C:\…`) on Windows; mpv and FFmpeg are
/// handed the ordinary form.
fn plain(p: PathBuf) -> String {
    let s = p.to_string_lossy().into_owned();
    match s.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s),
    }
}

/// mpv's `glsl-shader-opts` as it has them.
fn shader_opts(core: &mpv::Core) -> Option<String> {
    match core.get_property("glsl-shader-opts", "string") {
        Ok(Value::String(s)) => Some(s),
        _ => None,
    }
}

/// `FPUI_GLASS_START_LOG=1`: a call of the page's into mpv that kept the interface's thread for 20 ms or more.
fn slow_call(since: std::time::Instant, what: impl FnOnce() -> String) {
    if crate::rz::start_log() && since.elapsed() >= std::time::Duration::from_millis(20) {
        crate::rz::start_note(&format!("slow call: {} took {} ms", what(), since.elapsed().as_millis()));
    }
}

pub fn main() {
    // Velopack's hooks (install, update, uninstall) run and exit here, before anything else.
    velo::startup();
    // The open-file limit raised as version 1 raises it (torrent_module.rs `raise_fd_limit`): a no-op on
    // Windows, which has no such limit for handles; kept so both hosts start the same way.
    crate::torrent_module::raise_fd_limit();
    crate::commands::move_old_caches();
    crate::rz::start_note("main");
    // `frameplayer --thumb-selftest OUT_DIR FILE…`: the thumbnail commands on real files, no window.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--thumb-selftest") {
        std::process::exit(thumbs::selftest(&args[2..]));
    }
    let dll = std::env::var("MPV_DLL").unwrap_or_else(|_| {
        let exe = std::env::current_exe().unwrap_or_default();
        exe.parent().map(|d| d.join("libmpv-2.dll")).unwrap_or_default().to_string_lossy().into_owned()
    });
    // `frameplayer --preview-selftest OUT_DIR [switches] FILE…`: the preview core on real files, no window.
    if args.get(1).map(String::as_str) == Some("--preview-selftest") {
        std::process::exit(mpv::preview::selftest(&dll, &args[2..]));
    }
    // Sound on, as on macOS; FPUI_MUTE=1 silences mpv for test runs (ao=null, and the interface
    // cannot turn it back up).
    let mute = std::env::var("FPUI_MUTE").is_ok_and(|v| v == "1");
    let files: Vec<String> = std::env::args()
        .skip(1)
        // A link to the player (`frameplayer2://`, after Skathi's `--sk-protocol-launch --`) is the
        // page's to offer through `appLaunch`, never a file to play.
        .filter(|a| !a.starts_with("--") && !commands::is_fullscreen_flag(a) && !commands::is_player_link(a))
        .filter_map(|a| std::fs::canonicalize(&a).ok().map(plain).or_else(|| a.contains("://").then(|| a.clone())))
        .collect();
    let core = Arc::new(mpv::Core::new(dll, mute, mpv::Route::from_env()));
    {
        // A laid-out picture's span ends from a thread of its own (mpv.rs `SPAN_END`).
        let core = core.clone();
        let _ = mpv::SPAN_END.set(Box::new(move || {
            mpv::span_end(|| shader_opts(&core), |v| core.set_property("glsl-shader-opts", &Value::String(v.into())).is_ok());
        }));
    }
    let module = MpvModule { core: core.clone(), with_file: !files.is_empty(), pending: Mutex::new(files), fullscreen: commands::wants_fullscreen(&args).into() };
    let hidden = std::env::var("FPUI_HIDDEN").is_ok_and(|v| v == "1");
    let mut builder = skathi::Builder::new();
    // The backdrop is the host's on the route that composes under the window (skathi#48).
    if core.route == mpv::Route::SkLayer {
        builder = builder.backdrop("transparent");
    }
    let builder = builder
        .visible(!hidden)
        .activate(!hidden)
        .exact_frame_feedback(std::env::var("FPUI_EXACT_FEEDBACK").is_ok_and(|v| v == "1"))
        .payload_file(commands::payload_file())
        .data_dir(commands::data_dir())
        // One instance (`"singleInstance"` of sk.config.json): a second launch, a file opened from
        // Explorer while the player runs among them, hands its arguments to the running one and
        // exits; they reach the page as `appLaunch`'s `launch` event (host/files.ts).
        // Installed copies only: a development build shares the instance key (the data folder's
        // name) with an installed one, so a test run would hand its file to the viewer's player.
        // SK_SINGLE_INSTANCE=0 lets a second installed copy run.
        .desktop_launch(commands::installed())
        .module("mpv", module)
        .module("cast", crate::cast_module::CastModule)
        .module("catalog", crate::catalog_module::CatalogModule)
        .module("subtitles", crate::subtitles_module::SubtitlesModule)
        .module("ytdlp", crate::ytdlp::YtdlpModule)
        .module("importv1", crate::import_v1::ImportModule)
        .module("torrents", crate::torrent_module::TorrentModule)
        .on_display_change({
            // The window's display, when first known and when it changes (skathi#47).
            let (display, n) = (core.display.clone(), std::sync::atomic::AtomicU32::new(0));
            move |window, d| {
                let k = n.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                eprintln!(
                    "[fpui] on_display_change {k}: window {window}, known {}, hdr {}, potential_headroom {:.3}, sdr_white_nits {:?}, peak_nits {:?}, full_frame_nits {:?}, refresh {:?}",
                    d.known, d.hdr, d.potential_headroom, d.sdr_white_nits, d.peak_nits, d.full_frame_nits, d.refresh_hz
                );
                *display.lock().unwrap() = Some(d);
            }
        })
        .setup({
            let core = core.clone();
            move |host| {
                // An installed copy whose file types were never registered, by an older scheme, or
                // taken by another copy (shell.rs). Here, not at the top of `main`: setup runs only in
                // the instance that stays, so a launch handed to a running copy (single instance)
                // never starts rewriting the associations and then exits halfway through.
                crate::shell::refresh();
                let _ = core.ui.set(host.handle());
                crate::cast_module::attach(host.handle());
                crate::catalog_module::attach(host.handle());
                crate::subtitles_module::attach(host.handle());
                crate::ytdlp::attach(host.handle());
                crate::torrent_module::attach(host.handle());
                let _ = core.surface.set(host.surface("video"));
                let _ = core.overlay.set(host.surface("overlay"));
                // The layer of `<sk-layer name="video">` (skathi#44).
                if core.route == mpv::Route::SkLayer {
                    let shared = core.sk_visual.clone();
                    host.layer("video", move || Box::new(mpv::SkVideoLayer(shared.clone())));
                    // V2-12: the preview core's frame in the seekbar's hover tip, over the video's visual.
                    host.layer("preview", || Box::new(mpv::preview_layer::PreviewLayer));
                }
                // The window's handle, for the layer route.
                #[allow(deprecated)]
                if let Some(raw_window_handle::RawWindowHandle::Win32(h)) = host.unsafe_window_handle() {
                    core.window.store(h.hwnd.get(), std::sync::atomic::Ordering::Relaxed);
                    velo::set_window(h.hwnd.get());
                    // Before the window is shown: it comes up without the system's open animation (sys.rs).
                    sys::start_without_animation(h.hwnd.get());
                    if crate::rz::start_log() {
                        // SAFETY: a query about our own window.
                        let visible = unsafe { windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(windows::Win32::Foundation::HWND(h.hwnd.get() as *mut _)) }.as_bool();
                        crate::rz::start_note(&format!("setup: the window's handle, visible {visible}"));
                    }
                    // The bars step aside during a live resize (`resizing`), as version 1's WM_SIZING does.
                    // FPUI_RESIZING=0 leaves it out (the measurement's "before").
                    let sk = core.sk_visual.clone();
                    sys::on_window_moved(Box::new(move || unsafe {
                        let mut s = sk.lock().unwrap();
                        s.fs_landed();
                        s.sized();
                    }));
                    let sk = core.sk_visual.clone();
                    sys::on_window_moving(Box::new(move || sk.lock().unwrap().fs_moving()));
                    let sk = core.sk_visual.clone();
                    sys::on_window_landing(Box::new(move |x, y| unsafe { sk.lock().unwrap().fs_landing((x, y)) }));
                    // A live resize: the video's box follows the window's own messages (mpv.rs `size_loop`).
                    let sk = core.sk_visual.clone();
                    sys::on_window_sizing(Box::new(move || sk.lock().unwrap().size_moving()));
                    // A size change in one step (the mini player's way in and out): the same, by the host (`size_jump`).
                    let sk = core.sk_visual.clone();
                    sys::on_window_jump(Box::new(move |hwnd| unsafe { sk.lock().unwrap().size_jump(hwnd) }));
                    let sk = core.sk_visual.clone();
                    sys::on_size_loop(Box::new(move |hwnd, on| unsafe { sk.lock().unwrap().size_loop(hwnd, on) }));
                    if std::env::var("FPUI_RESIZING").is_ok_and(|v| v == "0") {
                    } else if !sys::watch_resizing(h.hwnd.get(), host.handle()) {
                        eprintln!("[fpui] could not subclass the window: no `resizing` events");
                    }
                }
                Ok(())
            }
        });
    // Windows: Skathi runs on a thread of its own, and this one waits for the window to close.
    let ui = match builder.spawn() {
        Ok(ui) => ui,
        // Handed to the running instance (0), or it did not answer (2): no window here.
        Err(skathi::Error::LaunchExit(code)) => {
            velo::log(&format!("launch handed to the running instance, exit {code}"));
            std::process::exit(code);
        }
        Err(e) => {
            eprintln!("{e}");
            velo::log(&format!("start failed: {e}"));
            std::process::exit(2);
        }
    };
    let exit = ui.wait();
    // A television that is playing is told to stop, and the LAN server goes (cast_module.rs).
    crate::cast_module::shutdown();
    // A downloaded update the viewer did not restart for is applied as the player goes.
    crate::update::apply_on_quit(&|e| velo::log(e), None);
    core.destroy();
    eprintln!("[frameplayer] exit clean={}", exit.clean);
    std::process::exit(i32::from(!exit.clean));
}
