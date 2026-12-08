//! The verbose log's view of AppKit while a context menu is open (menu_watch.m; issue #140): activation changes,
//! and the presses the app and other applications receive, so a report tells a press that went elsewhere, a
//! player that lost activation before the press, and a press that reached a menu's window but not the page.
//! Diagnostics only. The page asks for it (`menuWatch`) only with the verbose log on; the lines are `log` lines
//! of the target `menu` at debug, which `logs.rs` writes only while the verbose log is on.

use std::ffi::{c_char, c_int, CStr};

extern "C" {
    fn fpui_menu_watch(open: c_int, line: extern "C" fn(*const c_char));
    fn fpui_menu_post(up: c_int, window: c_int, x: f64, y: f64) -> c_int;
}

extern "C" fn line(s: *const c_char) {
    if s.is_null() {
        return;
    }
    // SAFETY: a NUL-terminated string AppKit's side keeps alive for the call (an NSString's UTF8String).
    let s = unsafe { CStr::from_ptr(s) }.to_string_lossy();
    log::debug!(target: "menu", "{s}");
}

/// A menu's first level opened (`true`), or its last closed (`false`). Main thread (the page's).
/// Nothing is installed while the verbose log is off; a close always takes the monitors away.
pub fn watch(open: bool) {
    if open && !crate::logs::verbose() {
        return;
    }
    // SAFETY: AppKit's notification centre and event monitors, on the main thread; `line` lives for the process.
    unsafe { fpui_menu_watch(open as c_int, line) }
}

/// A run's press (`npress` of FPUI_GLASS_MENU_SEQ): a left press or release posted to the application's own queue,
/// for `window` (-1 the player, N the N-th visible menu level) at `x`, `y` points from its top left. Main thread.
pub fn post(up: bool, window: i32, x: f64, y: f64) -> bool {
    // SAFETY: an NSEvent made and posted on the main thread to this process's own queue.
    unsafe { fpui_menu_post(up as c_int, window, x, y) == 1 }
}
