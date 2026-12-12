//! macOS: the `native:mpv` module and the start of the app.
//!
//! The module carries libmpv in the shape `tauri-plugin-libmpv` gives the interface (`mpv.rs`), and
//! the player's small commands under their Tauri names in camelCase. `tauri-stub.ts` routes the
//! interface's `invoke` calls here.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::{accent, audio_meta, child, commands, credits, frame_step, fullscreen, intro, live_resize, mpv, now_playing, pinch, quit, subtitle_fonts, sys, thumbs, velo, vk};

/// The memory levers measured as the final combination (`FPUI_LEAN=1`, the default with the
/// `lean` feature). Each one stays overridable by its own variable.
const LEAN: &[(&str, &str)] = &[
    ("FPUI_SDR8", "auto"),
    ("FPUI_OVL_RING", "1"),
    ("FPUI_OVL_DROP", "24"),
    // Not FPUI_OVL_BAND=auto: a line that appears above the band is missing for ~2 frames until the
    // page grows it.
    ("FPUI_NOJIT", "1"),
    ("FPUI_RING", "1"),
    ("FPUI_METALLIB", "1"),
];

struct MpvModule {
    core: Arc<mpv::Core>,
    /// The command line's files, and those the system opens the app with later (`on_open_urls`).
    pending: Arc<Mutex<Vec<String>>>,
    /// Links to the player itself the system opened it with (`frameplayer2://`), until the page takes them.
    links: Arc<Mutex<Vec<String>>>,
    fullscreen: std::sync::atomic::AtomicBool,
}

/// The events are the same on both platforms, so the page can listen to all of them: `overlay` is
/// Windows' (never sent here), `band`, `resizing`, `fullscreen`, `topbar`, `open` and `link` are macOS'.
/// `render-busy` is both systems' (render_watch.rs), and the page subscribes to it at start: an
/// event the page subscribes to and the module lacks stops the app there.
#[skathi::module(events(event = Value, remote = Value, band = Value, overlay = Value, resizing = Value, fullscreen = Value, topbar = Value, accent = Value, menu = Value, open = Value, link = Value, "render-busy" = Value, preview = Value))]
impl MpvModule {
    /// The plugin's `init`: options in order, then `[name, format]` pairs to observe.
    pub fn init(&self, options: Vec<(String, Value)>, observed: Vec<(String, String)>) -> Result<(), String> {
        self.core.init(options, observed)
    }

    pub fn command(&self, name: String, args: Vec<Value>) -> Result<(), String> {
        self.core.command(&name, &args)
    }

    pub fn set_property(&self, name: String, value: Value) -> Result<(), String> {
        self.core.set_property(&name, &value)
    }

    pub fn get_property(&self, name: String, format: String) -> Result<Value, String> {
        self.core.get_property(&name, &format)
    }

    pub fn destroy(&self) {
        self.core.destroy();
    }

    /// The command line's files and those the system opened the app with since, once.
    pub fn take_pending_files(&self) -> Vec<String> {
        std::mem::take(&mut *self.pending.lock().unwrap())
    }

    /// The links to the player the system opened it with since the last ask, once. A link that
    /// arrives while the page runs is announced with the `link` event; one that started the player
    /// waits here for the page's first ask.
    pub fn take_pending_links(&self) -> Vec<String> {
        std::mem::take(&mut *self.links.lock().unwrap())
    }

    /// The command line's `-f`, once: a later ask must not put a viewer back into the fullscreen they left.
    pub fn take_fullscreen_request(&self) -> bool {
        self.fullscreen.swap(false, std::sync::atomic::Ordering::SeqCst)
    }

    // ---- The player as the default app for its file types (default_app.rs). Tasks: LaunchServices
    // is asked once per type, and a change waits for the system's answer.

    /// How many of the video and audio types open in the player now, and how many earlier
    /// handlers a restore could give back.
    #[task]
    pub fn default_app_state(&self) -> Value {
        crate::default_app::state()
    }

    /// The player becomes the default for every video type, and every audio type with `audio`;
    /// one result per type.
    #[task]
    pub fn default_app_set(&self, audio: bool) -> Result<Value, String> {
        crate::default_app::take_types(audio)
    }

    /// Each type the player took goes back to the application it had before.
    #[task]
    pub fn default_app_restore(&self) -> Result<Value, String> {
        crate::default_app::restore()
    }

    // ---- The update (update.rs). The page checks (a task: the network), starts the download (a
    // thread of the update's own) and asks for the restart; `update_state` is what it polls while a
    // download runs.

    /// One check of the feed: `{ phase, version, notes, percent, error, blocked }`. `blocked` says
    /// why this copy cannot replace itself (run from the disk image, translocated), else null.
    #[task]
    pub fn update_check(&self) -> Value {
        let mut v = crate::update::check(&|e| velo::log(e));
        v["blocked"] = velo::not_updatable().into();
        v
    }

    /// Starts downloading what the check found, on a thread of its own, and answers at once with the
    /// state (`downloading`); the page polls `update_state` until `ready` or `failed`.
    pub fn update_download(&self) -> Value {
        let mut v = crate::update::start_download(std::sync::Arc::new(|e: &str| velo::log(e)));
        v["blocked"] = velo::not_updatable().into();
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
        v["blocked"] = velo::not_updatable().into();
        v
    }

    /// The downloaded release is applied: Velopack's updater waits for this process, the windows
    /// close, the new version starts.
    pub fn update_apply(&self) -> Result<(), String> {
        if let Some(why) = velo::not_updatable() {
            return Err(why);
        }
        crate::update::apply(&|e| velo::log(e))?;
        velo::close_for_update();
        Ok(())
    }

    /// The player quits and starts again (`relaunch.rs`): the end of an import from version 1. With
    /// an update downloaded, the quit applies it and Velopack's updater is what starts the player.
    pub fn restart(&self) -> Result<(), String> {
        // The test scripts' download-only run keeps its package, as at a quit (`update.rs`).
        let download_only = std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0");
        let updating = !download_only && velo::not_updatable().is_none() && crate::update::apply(&|e| velo::log(e)).is_ok();
        if !updating {
            crate::relaunch::start_after_exit()?;
        }
        velo::close_for_update();
        Ok(())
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

    /// Whether the window's screen has EDR headroom at all and whether it has some now (sys.rs
    /// `edr_headroom`): `{ supported, enabled }`, null when there is no screen. The page's thread,
    /// which is the main one AppKit wants.
    pub fn hdr_status(&self) -> Value {
        // Null when the system does not say: not knowing is not a display that switched to SDR.
        sys::edr_headroom().map_or(Value::Null, |(supported, enabled)| serde_json::json!({ "supported": supported, "enabled": enabled }))
    }

    /// The system's own video upscalers (ROADMAP-v2 V2-28). On macOS: VideoToolbox's low-latency super
    /// resolution, through the `vtsuperres` filter of our libmpv, with the largest source it takes
    /// (`appleMax`, 960x960 on macOS 26). Asked of the loaded library once mpv is up and kept: neither the
    /// library nor the system changes under a running player.
    pub fn system_upscalers(&self) -> Value {
        static APPLE: std::sync::OnceLock<Option<(i32, i32)>> = std::sync::OnceLock::new();
        let apple = match APPLE.get() {
            Some(v) => *v,
            // Not cached before mpv is up: the library is not loaded yet.
            None if !self.core.is_up() => None,
            None => *APPLE.get_or_init(|| if cfg!(target_arch = "aarch64") { self.core.vtsuperres() } else { None }),
        };
        let max = apple.map_or(Value::Null, |(w, h)| serde_json::json!({ "w": w, "h": h }));
        serde_json::json!({ "rtx": false, "rtxHdr": false, "intel": false, "apple": apple.is_some(), "appleMax": max })
    }

    /// FPUI_PTR_TEST=1 (ptrtest.m): a pointer event at that point of the window (CSS px), handed to
    /// the view's own handler in process, and the cursor the window takes after it on stderr.
    /// `kind`: 0 move, 1 press, 2 release, 3 a move while pressed, 4 the pointer leaves.
    pub fn test_pointer(&self, kind: i32, x: f64, y: f64, tag: String) {
        sys::test_pointer(kind, x, y, &tag);
    }

    /// FPUI_FS_ANIM=1 (a prototype, ui-port REPORT section 33): non-zero, so the stub hides the
    /// interface and the veil for the transition and asks Skathi for AppKit's own (`system`) one;
    /// mpv's drawable keeps its size until the transition is over (live_resize.rs, child.rs
    /// `freeze`). The length is AppKit's (~550 ms, measured); this is how long the interface stays
    /// away after the request.
    pub fn fs_anim_ms(&self) -> u32 {
        if crate::fullscreen::mode() == crate::fullscreen::Mode::Fade { 0 } else { 600 }
    }

    /// macOS: the page's fullscreen request as the state it wants; the host queues it while a transition
    /// runs (fullscreen.m `fpui_fs_want`, REPORT s46).
    pub fn fs_want(&self, on: bool) {
        crate::fullscreen::want(on);
    }

    /// The page asks for the state it wants and the host queues it (180eafd's contract; fullscreen.m
    /// `fpui_fs_want`), with the custom transition; the fade has none.
    pub fn fs_queued(&self) -> bool {
        self.fs_anim_ms() > 0
    }

    /// The state the window is heading to while a transition runs or a request waits, `null` when idle
    /// (`is_fullscreen`, fullscreen.m `fpui_fs_target`).
    pub fn fs_target(&self) -> Value {
        crate::fullscreen::target().map_or(Value::Null, Value::Bool)
    }

    /// A fullscreen transition runs or a request for one waits (fullscreen.m `fpui_fs_busy`): what the
    /// stub's `settled` waits out. `fs_target` is not null at rest in fullscreen without a Space.
    pub fn fs_busy(&self) -> bool {
        crate::fullscreen::busy()
    }

    /// Fullscreen has the window's size: asked for, on its way in or out, or there (fullscreen.m
    /// `fpui_fs_owns_size`). The page's size limits wait meanwhile (the stub's `setLimit`).
    pub fn fs_owns_size(&self) -> bool {
        crate::fullscreen::owns_size()
    }

    /// The picture is laid out in the window from its middle, in a unit of `min(h, unit * w)` (the
    /// demo's backdrop), or is a film again (0): what a fullscreen transition does with the frame it
    /// holds (live_resize.rs `similar_hold`).
    pub fn fs_laid_out(&self, unit: f64) {
        crate::live_resize::set_laid_out(unit);
    }

    /// The picture may follow the window by itself through a live resize (a film), or keeps the page's
    /// placement (the mini player): child.rs `live_follow`.
    pub fn picture_follows(&self, on: bool) {
        crate::child::set_may_follow(on);
    }

    /// No frame of mpv's shown while a television plays: the casting screen's ground over the picture, under
    /// the page (child.rs `set_covered`), which a fullscreen transition does not hide; `glow` the accent
    /// (`#rrggbb`) and `strength` its alpha at the middle. Main thread (the page's).
    pub fn picture_covered(&self, on: bool, glow: String, strength: f64) {
        crate::child::set_covered(on, &glow, strength);
    }

    /// The mini player's way in or out, the frame animated with the picture held (morph.rs): CSS px, `y`
    /// down from the primary screen's top; `corner` puts it in the bottom right corner of its screen's
    /// visible frame, `pad` in. The frame it goes to, or null.
    #[allow(clippy::too_many_arguments)]
    pub fn mini_morph(&self, x: f64, y: f64, w: f64, h: f64, corner: bool, pad: f64, ms: f64, grow: bool) -> Value {
        crate::morph::start(x, y, w, h, corner, pad, ms, grow)
    }

    /// A way of the mini player runs (`mini_morph`).
    pub fn mini_morph_busy(&self) -> bool {
        crate::morph::busy()
    }

    /// The frame of the window the picture is in and its scale (morph.rs `frame`), or null.
    pub fn window_frame(&self) -> Value {
        crate::morph::frame()
    }

    /// The "fullscreen in its own Space" setting (fullscreen.rs `set_space`), for the next way in.
    pub fn fs_space(&self, on: bool) {
        crate::fullscreen::set_space(on);
    }

    /// Whether the setting has a say: a transition of ours, and no `FPUI_FULLSCREEN` over it.
    pub fn fs_space_setting(&self) -> bool {
        self.fs_queued() && crate::fullscreen::kind_env().is_none()
    }

    /// "Settings…" with Cmd+comma in the app's menu, titled in the page's language (`ru`, `en`, `zh`;
    /// app_menu.rs). The page's thread. False while the menu bar is not built yet.
    pub fn app_menu(&self, lang: String) -> bool {
        crate::app_menu::set_language(&lang)
    }

    /// The settings' own window (`host/settings-window.ts`): `front`, `raise` (fullscreen.rs
    /// `own_window`). False for a word it does not know.
    pub fn own_window(&self, what: String) -> bool {
        crate::fullscreen::own_window(&what)
    }

    /// The page's idle rule hid the cursor: hidden until the mouse moves, where the pointer rests over
    /// the player (fullscreen.rs `cursor_rest`). Whether it was hidden.
    pub fn cursor_rest(&self) -> bool {
        crate::fullscreen::cursor_rest()
    }

    /// The keyboard across the mini player's way in and out: `begin`, `end` (fullscreen.rs `player_keys`).
    pub fn player_keys(&self, what: String) -> bool {
        crate::fullscreen::player_keys(&what)
    }

    /// A menu in windows of its own goes see-through while a picture slider is dragged: the system
    /// material behind each of the engine's popups, shown or hidden (quit.m). Main thread.
    pub fn popup_material(&self, shown: bool) {
        extern "C" {
            fn fpui_popup_material(shown: std::ffi::c_int);
        }
        // SAFETY: AppKit views of this process's own windows, on the main thread (the page's thread).
        unsafe { fpui_popup_material(shown as std::ffi::c_int) }
    }

    /// The verbose log's view of AppKit while a context menu is open (menu_watch.rs): `true` as its first level
    /// opens, `false` as its last closes. Diagnostics only; nothing while the verbose log is off. Main thread.
    pub fn menu_watch(&self, open: bool) {
        crate::menu_watch::watch(open);
    }

    /// A run's press through the application's own event queue (`npress` of FPUI_GLASS_MENU_SEQ, menu_watch.m):
    /// `up` a release, `window` -1 the player or the N-th visible menu level, the point in points from its top left.
    pub fn menu_post(&self, up: bool, window: i32, x: f64, y: f64) -> bool {
        crate::menu_watch::post(up, window, x, y)
    }

    /// The page's `window_pinch_mode`: whether a pinch is the window's size now, and the most of the
    /// screen it may take each way (`max_share`, 0 for none: the mini player's half), and whether the
    /// edges a gesture begins at are kept (`hold`: the mini player's corner). `true`: the host takes
    /// the gesture (pinch.rs); `false` (`FPUI_PINCH=page`): the page sees to it.
    pub fn pinch_mode(&self, resize: bool, max_share: f64, hold: bool) -> bool {
        pinch::set_mode(resize, max_share, hold)
    }

    /// Windows animates the picture itself; here AppKit does, so there is nothing to start.
    pub fn fs_anim_enter(&self, _ms: u32) -> bool {
        false
    }

    /// `false`: leave fullscreen at once, AppKit animates the way out.
    pub fn fs_anim_exit(&self, _ms: u32) -> bool {
        false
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

    /// now_playing.rs `now_playing_start`: the Now Playing command handlers, once. Their commands
    /// arrive on the `remote` event.
    pub fn now_playing_start(&self) {
        let core = self.core.clone();
        now_playing::start(std::sync::Arc::new(move |command: Value| {
            if let Some(ui) = core.ui.get() {
                let _ = ui.emit_to("mpv", "remote", &command);
            }
        }));
    }

    /// now_playing.rs `now_playing_set`; the cover of `artwork` is read off this thread and joins the listing when it is.
    pub fn now_playing_set(&self, info: Value) -> Result<(), String> {
        let info: now_playing::NowPlaying = serde_json::from_value(info).map_err(|e| e.to_string())?;
        now_playing::set(info);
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

    /// Whether mpv draws into a native layer under the page (`FPUI_ROUTE=child`). The backdrop is
    /// already pinned by the host there, so the page need not ask for it.
    pub fn layer_route(&self) -> bool {
        false
    }

    /// FPUI_GLASS (glass.rs): `slang` (the default), `css`, or empty for off.
    pub fn glass(&self) -> String {
        crate::glass::mode().to_string()
    }

    pub fn glass_drive(&self) -> String {
        std::env::var("FPUI_GLASS_DRIVE").unwrap_or_default()
    }

    pub fn glass_cycle(&self) -> String {
        std::env::var("FPUI_GLASS_CYCLE").unwrap_or_default()
    }

    /// Any `FPUI_GLASS_*` switch the page's drivers read (glass2 measurements), and onboarding's:
    /// `FPUI_ONBOARDING` (`always`: onboarding at every start without a file, for testing it) and
    /// `FPUI_ONBOARDING_AUDIO` (a candidate's name: the demo's ambient sound, off unless set).
    pub fn glass_env(&self, name: String) -> String {
        if !name.starts_with("FPUI_GLASS_") && !name.starts_with("FPUI_ONBOARDING") {
            return String::new();
        }
        std::env::var(name).unwrap_or_default()
    }

    /// The native side's millisecond clock (child.rs `ms`), so page logs and layer logs share one.
    pub fn glass_ms(&self) -> f64 {
        crate::child::ms()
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
    /// `<sk-layer name="preview">` (`thumb_show`) rather than as the page's JPEG: an HDR file playing as
    /// HDR. Two flags, no decoding: asked at every hover.
    pub fn thumb_layered(&self, path: String) -> bool {
        mpv::storyboard_hdr() && thumbs::has_pq_cells(&path)
    }

    /// V2-12: the page asks for a picture on `<sk-layer name="preview">`, its request `seq` (a cell, or
    /// `exact` the frame under a resting cursor), before the request itself, so the layer keeps the
    /// page's order: a late cell does not cover an exact frame asked after it, and the core's exact frame
    /// stays off once the cursor has moved on to a cell.
    pub fn preview_asked(&self, seq: f64, exact: bool) {
        crate::preview_layer::asked(seq.max(0.0) as u64, exact)
    }

    /// V2-12 step 5: `thumb_get`'s frame as its PQ picture, onto `<sk-layer name="preview">`: the cell
    /// at `pos`, or (`exact`) the frame there. `seq` orders the page's requests (an older answer that
    /// comes later is not shown); `crop` is the part of the frame the popup's box shows, `[x, y, w, h]`
    /// as fractions. The key `thumb_get` would answer, once the picture is on its way to the layer.
    #[task]
    pub fn thumb_show(&self, path: String, pos: f64, exact: bool, seq: f64, crop: Vec<f64>) -> Result<f64, String> {
        if !mpv::storyboard_hdr() {
            return Err("the picture is not shown as HDR".into());
        }
        let t0 = std::time::Instant::now();
        let (key, jpeg) = thumbs::thumb_get_pq(&path, pos, exact)?;
        let crop = [0, 1, 2, 3].map(|i| crop.get(i).copied().unwrap_or(if i < 2 { 0.0 } else { 1.0 }));
        let (words, w, h) = thumbs::pq_cell_words(&jpeg, crop, true)?;
        thumbs::dump_pq_cell(&jpeg, &format!("{}-{pos:.3}.jpg", if exact { "thumbs-exact" } else { "cell" }));
        // An error when the picture did not go up: the page then shows its own JPEG.
        crate::preview_layer::show_cell(words, (w, h), seq.max(0.0) as u64, exact)?;
        if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
            eprintln!(
                "[fpui preview] t={:.0}ms {} {pos:.3}: key {key:.3}, PQ {w}x{h}, {:.1} ms",
                crate::child::ms(),
                if exact { "thumbs.rs exact frame" } else { "cell" },
                t0.elapsed().as_secs_f64() * 1e3
            );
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

    /// The system open panel; empty when cancelled.
    #[task]
    pub fn open_dialog(&self, multiple: bool, directory: bool) -> Vec<String> {
        sys::open_panel(multiple, directory)
    }
}

pub fn main() {
    // Velopack's hooks run here, before anything else (velo.rs).
    velo::startup();
    // Before anything can spend a descriptor against launchd's 256 (torrent_module.rs `raise_fd_limit`).
    crate::torrent_module::raise_fd_limit();
    crate::commands::move_old_caches();
    // The app's own Vulkan loader and MoltenVK, never a system one (vk.rs).
    vk::default_env();
    // Before any thread starts. FPUI_LEAN=1: every memory lever that is on in the final build, each
    // still overridable by its own variable. The `lean` feature makes it the default; FPUI_LEAN=0
    // turns it off.
    let lean = match std::env::var("FPUI_LEAN") {
        Ok(v) => v == "1",
        Err(_) => cfg!(feature = "lean"),
    };
    if lean {
        for (k, v) in LEAN {
            if std::env::var_os(k).is_none() {
                std::env::set_var(k, v);
            }
        }
    }
    // FPUI_NOJIT=1: JavaScriptCore without its JIT and WebAssembly (it reads JSC_* at start).
    if std::env::var("FPUI_NOJIT").is_ok_and(|v| v == "1") {
        std::env::set_var("JSC_useJIT", "false");
        std::env::set_var("JSC_useWebAssembly", "false");
    }
    // FPUI_MTL_LOG=1: Metal's allocated size every 2 s; FPUI_MTL_LOG=<ms>: every <ms> ms.
    if let Ok(v) = std::env::var("FPUI_MTL_LOG") {
        let ms = if v == "1" { 2000 } else { v.parse().unwrap_or(0) };
        if ms > 0 {
            sys::log_metal_allocated(std::time::Duration::from_millis(ms));
        }
    }
    // `frameplayer --thumb-selftest OUT_DIR FILE…`: the thumbnail commands on real files, no window.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--thumb-selftest") {
        std::process::exit(thumbs::selftest(&args[2..]));
    }
    // The default route draws through our Vulkan render API (mpv.rs `Route`), which a stock
    // libmpv does not have; FPUI_ROUTE=gl works with version 1's libmpv.
    let route = mpv::Route::from_env();
    let lib_dir = std::env::var("MPV_LIB_DIR").unwrap_or_else(|_| {
        let exe = std::env::current_exe().ok();
        // An installed copy keeps libmpv in Contents/Frameworks, a development build beside itself.
        let dir = exe.as_deref().and_then(|e| e.parent()).map(|d| {
            let frameworks = d.join("../Frameworks");
            if frameworks.join("libmpv.dylib").exists() { frameworks } else { d.to_path_buf() }
        });
        dir.unwrap_or_default().to_string_lossy().into_owned()
    });
    // `frameplayer --preview-selftest OUT_DIR [switches] FILE…`: the preview core on real files, no window.
    if args.get(1).map(String::as_str) == Some("--preview-selftest") {
        std::process::exit(mpv::preview::selftest(&lib_dir, &args[2..]));
    }
    let mute = std::env::var("FPUI_MUTE").is_ok_and(|v| v == "1");
    let files: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !commands::is_fullscreen_flag(a) && !commands::is_player_link(a))
        .filter_map(|a| std::fs::canonicalize(&a).ok().or_else(|| a.contains("://").then(|| PathBuf::from(&a))))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let core = Arc::new(mpv::Core::new(lib_dir, mute, route));
    let pending = Arc::new(Mutex::new(files));
    let links = Arc::new(Mutex::new(Vec::new()));
    let module = MpvModule { core: core.clone(), pending: pending.clone(), links: links.clone(), fullscreen: commands::wants_fullscreen(&args).into() };
    let hidden = std::env::var("FPUI_HIDDEN").is_ok_and(|v| v == "1");
    let builder = skathi::Builder::new()
        .visible(!hidden)
        .activate(!hidden)
        .payload_file(commands::payload_file())
        .data_dir(commands::data_dir())
        .module("mpv", module)
        .module("cast", crate::cast_module::CastModule)
        .module("catalog", crate::catalog_module::CatalogModule)
        .module("subtitles", crate::subtitles_module::SubtitlesModule)
        .module("ytdlp", crate::ytdlp::YtdlpModule)
        .module("importv1", crate::import_v1::ImportModule)
        .module("torrents", crate::torrent_module::TorrentModule);
    // The child route: the main window's backdrop pinned by the embedder (FPUI_PIN=0: the
    // payload's), the display heard from Skathi, mpv's layer under <sk-layer name="video">.
    let child_route = route == mpv::Route::Child;
    let builder = if child_route && std::env::var("FPUI_PIN").map_or(true, |v| v != "0") {
        builder.backdrop(std::env::var("FPUI_BACKDROP").unwrap_or_else(|_| "transparent".into()))
    } else {
        builder
    };
    let builder = if child_route { builder.on_display_change(child::display_changed) } else { builder };
    // Files from Finder, Open With and the Dock arrive as Apple Events, not on the command line: at
    // launch and while running alike they join the command line's files, and the page is told to
    // take them (`open`). One that arrives before the page has read the list is in it at start.
    // A link to the player itself (`frameplayer2://`, the scheme the bundle declares) comes the same
    // way and is not a file to play: it waits in a list of its own, and the page is told with `link`.
    let builder = builder.on_open_urls({
        let core = core.clone();
        move |urls| {
            let (to_offer, to_play): (Vec<&String>, Vec<&String>) = urls.iter().partition(|u| commands::is_player_link(u));
            let paths: Vec<String> = to_play.into_iter().filter_map(|u| commands::opened_path(u)).collect();
            if !paths.is_empty() {
                pending.lock().unwrap().extend(paths);
                if let Some(ui) = core.ui.get() {
                    let _ = ui.emit_to("mpv", "open", &serde_json::json!({}));
                }
            }
            if !to_offer.is_empty() {
                links.lock().unwrap().extend(to_offer.into_iter().cloned());
                if let Some(ui) = core.ui.get() {
                    let _ = ui.emit_to("mpv", "link", &serde_json::json!({}));
                }
            }
        }
    });
    // The window's frame source (skathi#49). FPUI_FRAME_SOURCE=auto|link|next; unset = `next`
    // since 2.0.0-beta.36 (before: Skathi's default, Auto). NextDrawable is what lets the glass
    // hold the video for the page while playing (backdrop.rs `sync_mode`, skathi#140); its stall on
    // entering fullscreen is fixed in Skathi's gpui since 0.10 (argon-chat/skathi-gpui#4, a patch of
    // this crate's until then). `auto` is beta.35's behaviour
    // (the glass then holds only while paused, unless FPUI_GLASS_SYNC says otherwise).
    let builder = match std::env::var("FPUI_FRAME_SOURCE").ok().as_deref() {
        Some("auto") => builder.metal_frame_source(skathi::MetalFrameSource::Auto),
        Some("link") => builder.metal_frame_source(skathi::MetalFrameSource::DisplayLink),
        _ => builder.metal_frame_source(skathi::MetalFrameSource::NextDrawable),
    };
    let builder = builder.setup({
        let core = core.clone();
        move |host| {
            if child_route {
                host.layer("video", || Box::new(child::VideoLayer));
                host.layer("preview", || Box::new(crate::preview_layer::PreviewLayer));
                crate::glass::start_stats();
            }
            let _ = core.ui.set(host.handle());
            crate::cast_module::attach(host.handle());
            crate::catalog_module::attach(host.handle());
            crate::subtitles_module::attach(host.handle());
            crate::ytdlp::attach(host.handle());
            crate::torrent_module::attach(host.handle());
            // The green button and AppKit's menu item take the page's way in (fullscreen.rs).
            let ui2 = core.clone();
            fullscreen::install(Box::new(move || {
                if let Some(ui) = ui2.ui.get() {
                    let _ = ui.emit_to("mpv", "fullscreen", &serde_json::json!({}));
                }
            }));
            // The app menu's "Settings…" and its Cmd+comma (app_menu.rs), handed to the page's one way in.
            let ui = core.clone();
            crate::app_menu::on_settings(Box::new(move || {
                if let Some(ui) = ui.ui.get() {
                    let _ = ui.emit_to("mpv", "menu", &serde_json::json!({ "id": "settings" }));
                }
            }));
            // The title bar of fullscreen without a Space, shown at the top edge (fullscreen.rs `on_bar`).
            let ui = core.clone();
            fullscreen::on_bar(Box::new(move |on| {
                if let Some(ui) = ui.ui.get() {
                    let _ = ui.emit_to("mpv", "topbar", &serde_json::json!({ "on": on }));
                }
            }));
            // A live resize by the pointer, as version 1's `frameplayer://window-resizing`.
            let ui = core.clone();
            live_resize::watch(Arc::new(move |on| {
                crate::child::live_follow(on);
                if let Some(ui) = ui.ui.get() {
                    let _ = ui.emit_to("mpv", "resizing", &serde_json::json!({ "on": on }));
                }
            }));
            // The mini player's panel is ordered in where the window is, not moved onto the screen (morph.m).
            crate::morph::install();
            // And one by a trackpad pinch, which the host takes itself (pinch.rs).
            let ui = core.clone();
            pinch::watch(Arc::new(move |on| {
                crate::child::live_follow(on);
                if let Some(ui) = ui.ui.get() {
                    let _ = ui.emit_to("mpv", "resizing", &serde_json::json!({ "on": on }));
                }
            }));
            // Quitting stops the picture and the sound before Skathi's quit runs (quit.rs).
            let stop = core.clone();
            quit::install(Box::new(move || {
                // FPUI_QUIT_HALT=0: as before, for measuring against.
                if std::env::var("FPUI_QUIT_HALT").is_ok_and(|v| v == "0") {
                    mpv::quit_log("quit (no halt)");
                    return;
                }
                child::hide();
                stop.halt();
            }));
            let _ = core.surface.set(host.surface("video"));
            let _ = core.overlay.set(host.surface("overlay"));
            Ok(())
        }
    });
    let done = core.clone();
    if let Err(e) = builder.run_on_main_thread(move |exit| {
        // A television that is playing is told to stop, and the LAN server goes (cast_module.rs).
        crate::cast_module::shutdown();
        // A downloaded update the viewer did not restart for is applied as the player goes.
        crate::update::apply_on_quit(&|e| velo::log(e), velo::not_updatable());
        done.destroy();
        i32::from(!exit.clean)
    }) {
        eprintln!("{e}");
        velo::log(&format!("start failed: {e}"));
        std::process::exit(2);
    }
}
