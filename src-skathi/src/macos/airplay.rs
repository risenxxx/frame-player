//! AirPlay's backend on a Mac (`airplay.rs` `Backend`): the calls into airplay.m, each a hop to the
//! main thread, where the player, the picker and the detector live, and the browse that gives a
//! receiver its name. It began as the `mac` half of version 1's `src-tauri/src/airplay.rs`.
//!
//! Never called from the page's thread: a call waits for the main thread, and `cast_module.rs`
//! starts every AirPlay call on the casting runtime for that reason.
use std::collections::HashMap;
use std::ffi::{c_char, c_double, c_int, CStr, CString};
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Duration;

use crate::airplay::{Anchor, Backend, Control, Snapshot};
use crate::sys::on_main;

#[repr(C)]
struct RawSnapshot {
    session: c_int,
    external: c_int,
    has_item: c_int,
    failed: c_int,
    ready: c_int,
    control: c_int,
    time: c_double,
    duration: c_double,
    closed_for: c_double,
    waiting: [c_char; 96],
}

extern "C" {
    fn fpui_airplay_log(on: c_int);
    fn fpui_airplay_open(url: *const c_char, position: c_double, x: c_double, y: c_double, w: c_double, h: c_double) -> c_int;
    fn fpui_airplay_close() -> c_double;
    fn fpui_airplay_snapshot(out: *mut RawSnapshot);
    fn fpui_airplay_play();
    fn fpui_airplay_pause();
    fn fpui_airplay_seek(seconds: c_double);
    fn fpui_airplay_unmute();
    fn fpui_airplay_set_item(url: *const c_char, position: c_double) -> c_int;
    fn fpui_airplay_select(audio: c_int, sub: c_int, said: *mut c_char, cap: c_int) -> c_int;
    fn fpui_airplay_detect(on: c_int);
    fn fpui_airplay_routes() -> c_int;
    fn fpui_airplay_probe(x: c_double, y: c_double, w: c_double, h: c_double, out: *mut c_double) -> c_int;
    fn fpui_airplay_hit(x: c_double, y: c_double, shown: c_int) -> c_int;
    fn fpui_airplay_probe_end();
}

/// How long a call waits for the main thread before it is given up: a main thread that is busy for
/// this long is one the session cannot be driven on anyway.
const MAIN: Duration = Duration::from_secs(5);

fn main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    // Already there (the quit path ends a live session from the main thread): waiting for the
    // main thread from itself would wait out the whole timeout and do nothing.
    if unsafe { libc::pthread_main_np() } != 0 {
        return Some(work());
    }
    on_main(MAIN, work)
}

// ---- Names.
//
// macOS does not say which receiver the viewer chose; the receiver says it by fetching, and the
// address it fetches from has a name in its own Bonjour announcement: the instance name of
// `_airplay._tcp` is the name the set shows in the system's list.

const AIRPLAY_SERVICE: &str = "_airplay._tcp.local.";

static NAMES_DAEMON: Mutex<Option<mdns_sd::ServiceDaemon>> = Mutex::new(None);
/// Address → (name, model) from the receiver's own announcement.
type Names = HashMap<IpAddr, (String, Option<String>)>;
static NAMES: Mutex<Option<Names>> = Mutex::new(None);

/// Browse while the menu is up and while a session lives; the answers are
/// kept after it stops, so a later session on the same set is named at once.
fn names_start() {
    let mut d = NAMES_DAEMON.lock().unwrap_or_else(|p| p.into_inner());
    if d.is_some() {
        return;
    }
    let Ok(daemon) = mdns_sd::ServiceDaemon::new() else { return };
    let Ok(receiver) = daemon.browse(AIRPLAY_SERVICE) else { return };
    std::thread::spawn(move || {
        for event in receiver.iter() {
            if let mdns_sd::ServiceEvent::ServiceResolved(info) = event {
                let name = info
                    .fullname
                    .strip_suffix(&format!(".{AIRPLAY_SERVICE}"))
                    .unwrap_or(&info.fullname)
                    .replace("\\.", ".")
                    .to_string();
                crate::logs::remember("device", &name);
                let model = info.txt_properties.get_property_val_str("model").filter(|m| !m.is_empty()).map(str::to_string);
                let mut names = NAMES.lock().unwrap_or_else(|p| p.into_inner());
                let names = names.get_or_insert_with(HashMap::new);
                for addr in info.addresses.iter() {
                    names.insert(addr.to_ip_addr(), (name.clone(), model.clone()));
                }
            }
        }
    });
    *d = Some(daemon);
}

fn names_stop() {
    if let Some(daemon) = NAMES_DAEMON.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let _ = daemon.stop_browse(AIRPLAY_SERVICE);
        let _ = daemon.shutdown();
    }
}

pub struct Native;

impl Backend for Native {
    fn lan_ip(&self) -> Option<IpAddr> {
        crate::net_route::lan_ip()
    }

    fn open(&self, url: &str, position: f64, a: Anchor) -> Result<(), String> {
        let url = CString::new(url).map_err(|_| "bad url".to_string())?;
        let verbose = crate::logs::verbose();
        let code = main(move || unsafe {
            fpui_airplay_log(c_int::from(verbose));
            fpui_airplay_open(url.as_ptr(), position, a.x, a.y, a.w, a.h)
        });
        match code {
            Some(0) => Ok(()),
            Some(1) => Err("no content view".into()),
            Some(2) => Err("bad url".into()),
            Some(3) => Err("picker_unavailable".into()),
            _ => Err("main thread dropped the call".into()),
        }
    }

    fn close(&self) -> f64 {
        main(|| unsafe { fpui_airplay_close() }).unwrap_or(0.0)
    }

    fn snapshot(&self) -> Snapshot {
        let raw = main(|| unsafe {
            let mut raw: RawSnapshot = std::mem::zeroed();
            fpui_airplay_snapshot(&mut raw);
            raw
        });
        let Some(raw) = raw else { return Snapshot::default() };
        let waiting = unsafe { CStr::from_ptr(raw.waiting.as_ptr()) }.to_string_lossy().into_owned();
        Snapshot {
            session: raw.session != 0,
            external: raw.external != 0,
            has_item: raw.has_item != 0,
            failed: raw.failed != 0,
            control: match raw.control {
                2 => Control::Playing,
                1 => Control::Waiting,
                _ => Control::Paused,
            },
            time: raw.time,
            duration: raw.duration,
            closed_for: (raw.closed_for >= 0.0).then_some(raw.closed_for),
            waiting_reason: (!waiting.is_empty()).then_some(waiting),
        }
    }

    fn play(&self) {
        main(|| unsafe { fpui_airplay_play() });
    }

    fn pause(&self) {
        main(|| unsafe { fpui_airplay_pause() });
    }

    fn seek(&self, seconds: f64) {
        main(move || unsafe { fpui_airplay_seek(seconds) });
    }

    fn unmute(&self) {
        main(|| unsafe { fpui_airplay_unmute() });
    }

    fn set_item(&self, url: Option<&str>, position: f64) -> Result<(), String> {
        let url = url.map(CString::new).transpose().map_err(|_| "bad url".to_string())?;
        let code = main(move || unsafe { fpui_airplay_set_item(url.as_ref().map_or(std::ptr::null(), |u| u.as_ptr()), position) });
        match code {
            Some(0) => Ok(()),
            Some(1) => Err("not connected".into()),
            Some(2) => Err("bad url".into()),
            _ => Err("main thread dropped the call".into()),
        }
    }

    fn select(&self, audio: i64, sub: i64) -> Option<String> {
        main(move || unsafe {
            let mut said = [0 as c_char; 256];
            (fpui_airplay_select(audio as c_int, sub as c_int, said.as_mut_ptr(), said.len() as c_int) != 0)
                .then(|| CStr::from_ptr(said.as_ptr()).to_string_lossy().into_owned())
        })
        .flatten()
    }

    fn detect(&self, on: bool) {
        main(move || unsafe { fpui_airplay_detect(c_int::from(on)) });
    }

    fn routes(&self) -> bool {
        main(|| unsafe { fpui_airplay_routes() != 0 }).unwrap_or(false)
    }

    fn names(&self, on: bool) {
        // With a device list from a file nothing looks at the network (cast/mod.rs).
        if on && crate::cast::listed_devices().is_none() {
            names_start();
        } else if !on {
            names_stop();
        }
    }

    fn name_of(&self, ip: IpAddr) -> Option<(String, Option<String>)> {
        NAMES.lock().unwrap_or_else(|p| p.into_inner()).as_ref()?.get(&ip).cloned()
    }
}

/// For a check that needs no receiver (`FPUI_GLASS_SEQ`, `airplay:probe`): the picker made and placed
/// as a session places it, with no player, never pressed, then taken away. What it was: its box in
/// the page's coordinates, hidden, alpha, the content view's size, whether a click at the anchor's
/// middle would land on it as it rests (hidden) and as it is while the list is up, and whether a
/// click beside the anchor would.
pub fn probe(a: Anchor) -> Result<serde_json::Value, String> {
    main(move || unsafe {
        let mut out = [0.0f64; 10];
        if fpui_airplay_probe(a.x, a.y, a.w, a.h, out.as_mut_ptr()) != 0 {
            return Err("no content view".to_string());
        }
        let (cx, cy) = (a.x + a.w / 2.0, a.y + a.h / 2.0);
        let answer = serde_json::json!({
            "x": out[0], "y": out[1], "w": out[2], "h": out[3],
            "hidden": out[4] != 0.0, "alpha": out[5],
            "view": [out[6], out[7]], "flipped": out[8] != 0.0, "button": out[9] != 0.0,
            "hitResting": fpui_airplay_hit(cx, cy, 0),
            "hitShown": fpui_airplay_hit(cx, cy, 1),
            "hitBeside": fpui_airplay_hit(a.x - 12.0, cy, 1),
            "hitAbove": fpui_airplay_hit(cx, a.y - 12.0, 1),
        });
        fpui_airplay_probe_end();
        Ok(answer)
    })
    .unwrap_or_else(|| Err("main thread dropped the call".into()))
}
