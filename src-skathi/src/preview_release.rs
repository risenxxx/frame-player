//! A preview core let go outside the keeper's locks (macos/preview_host.rs, windows/preview_host.rs), and
//! playback's close waiting for it with a bound.
//!
//! Dropping a core joins its render thread, and a render thread can stall (a GPU wait, a driver). So a
//! core is never dropped under playback's or the keeper's lock, and **nothing that can wait for a drop is
//! waited for under them either**: a core taken out of the keeper's state is counted here under its lock
//! (which never waits), dropped after the locks are let go, and uncounted once its drop returned. Playback's
//! close waits for the count to reach zero, holding no lock and at most until its deadline. A mutex held
//! through the drop, which this replaces, put that wait under the locks: a hover replacing a stale core,
//! or the idle reaper, waited for it while holding playback's lock, and a file change then waited for
//! that lock with no bound for as long as another core's render thread stalled.

use std::ops::Deref;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

/// The cores being let go.
#[derive(Default)]
pub struct Releases {
    count: Mutex<usize>,
    gone: Condvar,
}

impl Releases {
    /// Counts `value` as being let go until the returned holder is dropped. Never waits for anything but
    /// the count's own lock, which nothing holds across a wait, so it is called under the keeper's locks.
    pub fn hold<T>(self: &Arc<Self>, value: T) -> Releasing<T> {
        *self.count.lock().unwrap() += 1;
        Releasing { value: Some(value), of: self.clone() }
    }

    /// Waits until nothing counted is still being let go, at most until `until`: whether all of it went.
    pub fn wait(&self, until: Instant) -> bool {
        let mut n = self.count.lock().unwrap();
        while *n > 0 {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            n = self.gone.wait_timeout(n, left).unwrap().0;
        }
        true
    }
}

/// A value being let go: dropped first, then uncounted.
pub struct Releasing<T> {
    value: Option<T>,
    of: Arc<Releases>,
}

impl<T> Deref for Releasing<T> {
    type Target = T;
    fn deref(&self) -> &T {
        self.value.as_ref().expect("a releasing value is there until it is dropped")
    }
}

impl<T> Drop for Releasing<T> {
    fn drop(&mut self) {
        drop(self.value.take());
        let mut n = self.of.count.lock().unwrap();
        *n -= 1;
        if *n == 0 {
            self.of.gone.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    /// Stands for a core whose drop joins a render thread that stalls until it is let go.
    struct Stalled(mpsc::Receiver<()>);
    impl Drop for Stalled {
        fn drop(&mut self) {
            let _ = self.0.recv();
        }
    }

    #[test]
    fn nothing_being_let_go_is_waited_for_at_once() {
        assert!(Releases::default().wait(Instant::now()));
    }

    #[test]
    fn the_count_lasts_until_the_value_is_gone() {
        let releases = Arc::new(Releases::default());
        let (tx, rx) = mpsc::channel();
        let held = releases.hold(Stalled(rx));
        let dropping = std::thread::spawn(move || drop(held));
        assert!(!releases.wait(Instant::now() + Duration::from_millis(50)), "a stalled drop is still being let go");
        tx.send(()).unwrap();
        assert!(releases.wait(Instant::now() + Duration::from_secs(5)));
        dropping.join().unwrap();
    }

    /// The hang this module exists for: one core's drop stalls on a thread of its own (the idle reaper),
    /// while another is taken out and let go under the same locks (a hover replacing a stale core). Neither
    /// the second release nor a close's wait may be held up for longer than the close's bound.
    #[test]
    fn a_stalled_release_holds_up_neither_another_release_nor_a_close() {
        let releases = Arc::new(Releases::default());
        let playback = Arc::new(Mutex::new(()));
        let (tx, rx) = mpsc::channel();
        let reaped = {
            let _p = playback.lock().unwrap();
            releases.hold(Stalled(rx))
        };
        let reaper = std::thread::spawn(move || drop(reaped));
        let start = Instant::now();
        {
            // A hover replacing a stale core: counted under playback's lock, dropped after it.
            let p = playback.lock().unwrap();
            let stale = releases.hold(String::from("stale core"));
            assert_eq!(*stale, "stale core");
            drop(p);
            drop(stale);
        }
        // Playback's close: its lock is free at once, and its wait gives up at its deadline.
        drop(playback.lock().unwrap());
        assert!(!releases.wait(Instant::now() + Duration::from_millis(100)));
        assert!(start.elapsed() < Duration::from_secs(2), "nothing waited for the stalled drop");
        tx.send(()).unwrap();
        reaper.join().unwrap();
        assert!(releases.wait(Instant::now()));
    }
}
