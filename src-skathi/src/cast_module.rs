//! `native:cast`: casting to a television, on both platforms. Google Cast (`cast/`) and DLNA (`dlna/`)
//! as version 1 has them: the device lists, the session, the LAN file server, preparing a file, the
//! cache, the device check, and a torrent still downloading served through the torrent session
//! (`cast_serve_torrent`).
//!
//! **How a call that waits is answered.** A function of a Skathi module runs on the page's thread
//! and holds it; a `#[task]` runs on one of Skathi's four workers, which the storyboard's decoding
//! uses too. So:
//! - what only reads or writes state behind a mutex is a plain function (`castStatus`, `castControl`,
//!   `castDisconnect`, the lists);
//! - what touches the disk for a moment is a `#[task]` (the cache's size, clearing it, a cancel);
//! - what waits on a television or on ffmpeg (a load, a DLNA control, the device check, a prepare
//!   that can take minutes) is **started** by a plain function that takes a number and returns at
//!   once: the work runs on the casting runtime (`net_runtime.rs`), and its answer comes back as the
//!   `done` event, `{id, ok, value | error}`. `host/cast.ts` turns the pair into a promise. No worker
//!   is held, however long the television takes.
//! - a prepare's progress is the `prepare` event, a fraction 0..1.
//!
//! An event is dropped while no page listens (a reload): the page that asked is gone with its promise.
use std::future::Future;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::{json, Value};

use crate::{cast, dlna};

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
    cast::service().on_progress(|fraction| emit("prepare", &fraction));
}

fn emit<T: Serialize>(event: &str, data: &T) {
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("cast", event, data);
    }
}

/// Run `work` on the casting runtime and answer the page's call `id` with the `done` event.
fn job<T, F>(id: f64, work: F)
where
    T: Serialize,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        let answer = match work.await {
            Ok(value) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        };
        emit("done", &answer);
    });
}

fn parse<T: serde::de::DeserializeOwned>(what: &str, value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|e| format!("{what}: {e}"))
}

/// The player is quitting (both platforms' quit paths): the television is told, the server closes,
/// ffmpeg is killed. See `cast::shutdown`.
pub fn shutdown() {
    crate::airplay::api::shutdown();
    dlna::shutdown(dlna::service(), cast::service());
    cast::shutdown(cast::service());
}

#[derive(Default)]
pub struct CastModule;

#[skathi::module(events(done = Value, prepare = f64))]
impl CastModule {
    // ---- The device lists.

    pub fn cast_discover_start(&self, hints: Vec<String>) -> Result<(), String> {
        cast::discover_start(cast::service(), hints)
    }

    pub fn cast_discover_stop(&self) {
        cast::discover_stop(cast::service())
    }

    pub fn cast_devices(&self) -> Value {
        serde_json::to_value(cast::devices(cast::service())).unwrap_or(Value::Null)
    }

    pub fn dlna_discover_start(&self, hints: Vec<String>) -> Result<(), String> {
        dlna::discover_start(dlna::service(), hints)
    }

    pub fn dlna_discover_stop(&self) {
        dlna::discover_stop(dlna::service())
    }

    pub fn dlna_devices(&self) -> Value {
        serde_json::to_value(dlna::devices(dlna::service())).unwrap_or(Value::Null)
    }

    /// The names a report must not carry: the televisions discovery has read (`logs::remember`).
    pub fn cast_secrets(&self) -> Vec<Value> {
        crate::logs::secrets()
    }

    // ---- Google Cast.

    pub fn cast_connect(&self, device: Value) -> Result<(), String> {
        cast::connect(cast::service(), parse("device", device)?)
    }

    pub fn cast_load(&self, id: f64, path: String, position: f64, title: Option<String>, hidden: bool, hls: Option<String>) {
        job(id, async move { cast::load(cast::service(), path, position, title, hidden, hls).await });
    }

    pub fn cast_load_url(&self, url: String, name: String, position: f64, title: Option<String>) -> Result<(), String> {
        cast::load_url(cast::service(), url, name, position, title)
    }

    /// A torrent still downloading registered as what the LAN server serves; answers its URL, which
    /// `cast_load_url` or `dlna_load_url` then hands the television.
    pub fn cast_serve_torrent(&self, id: f64, info_hash: String, index: f64, name: String, device_ip: String, hidden: bool) {
        job(id, async move {
            if !(index.is_finite() && index >= 0.0 && index.fract() == 0.0) {
                return Err(format!("bad file index {index}"));
            }
            cast::serve_torrent(cast::service(), info_hash, index as usize, name, device_ip, hidden).await
        });
    }

    pub fn cast_control(&self, action: String, value: Option<f64>) -> Result<(), String> {
        cast::control(cast::service(), &action, value)
    }

    pub fn cast_status(&self) -> Value {
        serde_json::to_value(cast::status(cast::service())).unwrap_or(Value::Null)
    }

    /// Ends the session and the LAN server; the answer is where the television was.
    pub fn cast_disconnect(&self) -> f64 {
        cast::disconnect(cast::service())
    }

    // ---- DLNA.

    pub fn dlna_connect(&self, device: Value) -> Result<(), String> {
        dlna::connect(dlna::service(), parse("device", device)?)
    }

    /// Answers the MIME type the file was sent as.
    pub fn dlna_load(&self, id: f64, path: String, position: f64, title: Option<String>, hidden: bool, subtitle: Option<String>) {
        job(id, async move { dlna::load(dlna::service(), cast::service(), path, position, title, hidden, subtitle).await });
    }

    /// `args`: `{url, mime, size, duration, position, title, subtitle}`.
    pub fn dlna_load_url(&self, id: f64, args: Value) {
        #[derive(serde::Deserialize)]
        struct Args {
            url: String,
            mime: String,
            #[serde(default)]
            size: Option<f64>,
            #[serde(default)]
            duration: f64,
            #[serde(default)]
            position: f64,
            #[serde(default)]
            title: Option<String>,
            #[serde(default)]
            subtitle: Option<String>,
        }
        job(id, async move {
            let a: Args = parse("load", args)?;
            let size = a.size.unwrap_or(0.0).max(0.0) as u64;
            dlna::load_url(dlna::service(), cast::service(), a.url, a.mime, size, a.duration, a.position, a.title, a.subtitle).await
        });
    }

    pub fn dlna_control(&self, id: f64, action: String, value: Option<f64>) {
        job(id, async move { dlna::control(dlna::service(), action, value).await });
    }

    pub fn dlna_status(&self) -> Value {
        serde_json::to_value(dlna::status(dlna::service(), cast::service())).unwrap_or(Value::Null)
    }

    pub fn dlna_disconnect(&self, id: f64) {
        job(id, async move { dlna::disconnect(dlna::service(), cast::service()).await });
    }

    // ---- AirPlay (macOS; on Windows each answers as version 1's does there). Every call is a job:
    // the backend waits for the main thread, which the page's thread may be.

    pub fn airplay_detect(&self, id: f64, on: bool) {
        job(id, async move {
            crate::airplay::api::detect(on);
            Ok(())
        });
    }

    /// Answers whether the system has any AirPlay receiver to offer.
    pub fn airplay_routes(&self, id: f64) {
        job(id, async move { Ok(crate::airplay::api::routes()) });
    }

    /// `anchor`: `{x, y, w, h}` of the cast button in the page's CSS px, or null.
    pub fn airplay_open(&self, id: f64, path: String, position: f64, hidden: bool, anchor: Value) {
        job(id, async move {
            let anchor = if anchor.is_null() { None } else { Some(parse("anchor", anchor)?) };
            crate::airplay::api::open(path, position, hidden, anchor).await
        });
    }

    pub fn airplay_replace(&self, id: f64, path: String, position: f64, hidden: bool, fresh: bool) {
        job(id, async move { crate::airplay::api::replace(path, position, hidden, fresh).await });
    }

    pub fn airplay_status(&self, id: f64) {
        job(id, async move { Ok(crate::airplay::api::status()) });
    }

    pub fn airplay_control(&self, id: f64, action: String, value: Option<f64>) {
        job(id, async move { crate::airplay::api::control(action, value) });
    }

    pub fn airplay_select(&self, id: f64, audio: f64, sub: f64) {
        job(id, async move { crate::airplay::api::select(audio as i64, sub as i64) });
    }

    /// Answers where the player was.
    pub fn airplay_disconnect(&self, id: f64) {
        job(id, async move { Ok(crate::airplay::api::disconnect()) });
    }

    /// `plan`: the page's `HlsPlan` (airplay_hls.rs). Answers the session directory.
    pub fn airplay_hls_prepare(&self, id: f64, path: String, plan: Value, duration: f64) {
        job(id, async move { crate::airplay_hls::prepare(cast::service(), path, parse("plan", plan)?, duration).await });
    }

    /// For a check without a receiver: the picker made and placed at the anchor, never pressed,
    /// and what it is there (`macos/airplay.rs` `probe`). Refused on Windows.
    pub fn airplay_probe(&self, id: f64, anchor: Value) {
        job(id, async move {
            let anchor: crate::airplay::Anchor = parse("anchor", anchor)?;
            #[cfg(target_os = "macos")]
            return crate::macos_airplay::probe(anchor);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = anchor;
                Err::<Value, String>("AirPlay is macOS only".into())
            }
        });
    }

    // ---- The device check.

    pub fn cast_diagnose(&self, id: f64, ip: String, cast_port: Option<f64>, dlna_location: Option<String>) {
        job(id, async move {
            let port = cast_port.filter(|p| (1.0..=65535.0).contains(p)).map(|p| p as u16);
            Ok(dlna::diagnose(ip, port, dlna_location).await)
        });
    }

    // ---- Preparing a file, and the cache.

    #[task]
    pub fn cast_prepare_cached(&self, path: String, audio_index: f64, transcode_audio: bool) -> Option<String> {
        cast::prepare_cached(cast::service(), path, audio_index as i64, transcode_audio)
    }

    /// `args`: `{path, audio_index, transcode_audio, channels, hevc_tag, duration, cap_bytes}`.
    pub fn cast_prepare(&self, id: f64, args: Value) {
        job(id, async move { cast::prepare(cast::service(), parse("prepare", args)?).await });
    }

    /// `args`: `{path, audio, subs, hevc_tag, duration, cap_bytes, probe}`.
    pub fn cast_prepare_tracks(&self, id: f64, args: Value) {
        job(id, async move { cast::prepare_tracks(cast::service(), parse("prepare", args)?).await });
    }

    /// `args`: `{path, audio_index, transcode_audio, channels, fmp4, duration}`.
    pub fn cast_hls_prepare(&self, id: f64, args: Value) {
        job(id, async move { cast::hls_prepare(cast::service(), parse("prepare", args)?).await });
    }

    // ---- Converting the picture for a television that cannot decode it (`cast/convert.rs`).

    /// The hardware encoder this machine converts with (`h264_videotoolbox`, …), or null: found
    /// once, by one frame through each candidate, which is why it is a job.
    pub fn cast_convert_encoder(&self, id: f64) {
        job(id, async move {
            crate::net_runtime::spawn_blocking(cast::convert::available_encoder).await.map_err(|e| e.to_string())
        });
    }

    /// `args`: `{path, target: "hls" | "ts", position, audio_index}`. Answers once the television
    /// can be given it: `{path, encoder, target, start, duration, width, height, bitrate, audio}`.
    /// A refusal is an id: `too_large`, `hdr`, `no_encoder`.
    pub fn cast_convert_start(&self, id: f64, args: Value) {
        job(id, async move { cast::convert::start(cast::service(), parse("convert", args)?).await });
    }

    /// The running conversion and the encoder's speed.
    pub fn cast_convert_status(&self) -> Value {
        serde_json::to_value(cast::convert::status(cast::service())).unwrap_or(Value::Null)
    }

    #[task]
    pub fn cast_convert_stop(&self) {
        cast::convert::stop(cast::service())
    }

    /// The Cast session is given the running conversion.
    pub fn cast_load_converted(&self, id: f64, position: f64, title: Option<String>, hidden: bool) {
        job(id, async move { cast::load_converted(cast::service(), position, title, hidden).await });
    }

    /// The DLNA session is given the running conversion; answers the MIME type it was sent as.
    pub fn dlna_load_converted(&self, id: f64, title: Option<String>, hidden: bool) {
        job(id, async move { dlna::load_converted(dlna::service(), cast::service(), title, hidden).await });
    }

    #[task]
    pub fn cast_prepare_cancel(&self) {
        cast::prepare_cancel(cast::service())
    }

    #[task]
    pub fn cast_forget_prepared(&self, path: String) -> Result<(), String> {
        cast::forget_prepared(cast::service(), path)
    }

    #[task]
    pub fn cast_cache_size(&self) -> f64 {
        cast::cache_size(cast::service()) as f64
    }

    #[task]
    pub fn cast_clear_cache(&self) -> f64 {
        cast::clear_cache(cast::service()) as f64
    }
}
