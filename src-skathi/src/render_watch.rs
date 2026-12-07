//! Says when one `mpv_render_context_render` call has run long, on either system.
//!
//! A shader that libplacebo has not compiled yet (the upscaler's first run, or a pass list rebuilt
//! for a new size) is compiled inside the render call, on our render thread: the call takes
//! seconds, mpv's VO drops every frame meanwhile, and the picture stands still while the core
//! goes on answering and the position goes on moving, so nothing the page can read shows it.
//!
//! The render thread writes one atomic around the call (when it began, 0 once it returned): no
//! lock and no call into anything on the hot path. A thread of its own looks at it every
//! `LOOK_MS` and emits the `mpv` module's `render-busy` event: `{since}` (the call's start, in
//! milliseconds since the Unix epoch, which is `Date.now()` on the page) once a call has run past
//! `BUSY_MS`, and `{done: true}` when it has returned. Not the control thread: it calls into
//! mpv's core, which a compile started by a redraw can hold.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How long one render call runs before the page is told. Above a frame at any rate and above
/// what a warm shader cache costs; below the second-long first compile it is there to explain.
pub const BUSY_MS: u64 = 300;
/// How often the watch looks.
const LOOK_MS: u64 = 50;

/// When the render call in progress began (ms since the epoch), 0 between calls.
static STARTED: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(1).max(1)
}

/// Held around one render call: `let e = { let _busy = render_watch::busy(); render(...) };`.
pub struct Busy(());

pub fn busy() -> Busy {
    STARTED.store(now_ms(), Ordering::Relaxed);
    Busy(())
}

impl Drop for Busy {
    fn drop(&mut self) {
        STARTED.store(0, Ordering::Relaxed);
    }
}

/// What the watch tells the page.
#[derive(Debug, PartialEq, Eq)]
pub enum Signal {
    Busy { since: u64 },
    Done,
}

/// The watch's memory: the start of the call it has announced, 0 for none.
#[derive(Default)]
pub struct Watch {
    told: u64,
}

impl Watch {
    /// One look: `started` is `STARTED` as read now.
    pub fn step(&mut self, started: u64, now: u64) -> Option<Signal> {
        if self.told != 0 && started != self.told {
            // The announced call returned (another may have begun since: it is announced on its
            // own once it too runs long).
            self.told = 0;
            return Some(Signal::Done);
        }
        if self.told == 0 && started != 0 && now.saturating_sub(started) >= BUSY_MS {
            self.told = started;
            return Some(Signal::Busy { since: started });
        }
        None
    }
}

/// The watch's thread, stopped with the player's `stop`. Without a page to tell it is not started.
pub fn spawn(ui: Option<skathi::Handle>, stop: Arc<AtomicBool>) -> Option<JoinHandle<()>> {
    let ui = ui?;
    STARTED.store(0, Ordering::Relaxed);
    std::thread::Builder::new()
        .name("mpv-render-watch".into())
        .spawn(move || {
            let mut watch = Watch::default();
            while !stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(LOOK_MS));
                let payload = match watch.step(STARTED.load(Ordering::Relaxed), now_ms()) {
                    Some(Signal::Busy { since }) => serde_json::json!({ "since": since }),
                    Some(Signal::Done) => serde_json::json!({ "done": true }),
                    None => continue,
                };
                let _ = ui.emit_to("mpv", "render-busy", &payload);
            }
            if watch.told != 0 {
                let _ = ui.emit_to("mpv", "render-busy", &serde_json::json!({ "done": true }));
            }
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_call_says_nothing() {
        let mut w = Watch::default();
        assert_eq!(w.step(1000, 1000 + BUSY_MS - 1), None);
        assert_eq!(w.step(0, 1000 + BUSY_MS + 10), None);
    }

    #[test]
    fn a_long_call_is_told_once_then_done() {
        let mut w = Watch::default();
        assert_eq!(w.step(0, 500), None);
        assert_eq!(w.step(1000, 1000 + BUSY_MS), Some(Signal::Busy { since: 1000 }));
        assert_eq!(w.step(1000, 5000), None);
        assert_eq!(w.step(0, 5050), Some(Signal::Done));
        assert_eq!(w.step(0, 5100), None);
    }

    #[test]
    fn a_new_call_after_a_long_one_ends_it_and_is_watched_on_its_own() {
        let mut w = Watch::default();
        assert_eq!(w.step(1000, 2000), Some(Signal::Busy { since: 1000 }));
        // The long call returned and the next began between two looks.
        assert_eq!(w.step(9000, 9010), Some(Signal::Done));
        assert_eq!(w.step(9000, 9000 + BUSY_MS), Some(Signal::Busy { since: 9000 }));
    }
}
