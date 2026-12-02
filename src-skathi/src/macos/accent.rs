//! The system's accent colour, and the report of a change (`native:mpv`'s `systemAccent` and its
//! `accent` event). Skathi has no such call, and the CSS keyword `AccentColor` is not drawn.

use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_foundation::NSString;

use crate::sys::Id;

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    static NSSystemColorsDidChangeNotification: &'static NSString;
}

/// `#rrggbb` of sRGB components.
pub fn hex(r: f64, g: f64, b: f64) -> String {
    let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
}

/// `NSColor.controlAccentColor` in sRGB: what the system's own controls are tinted with, Graphite a
/// grey, and for "Multicolour" the colour AppKit takes for an app that names none. Main thread.
pub fn read() -> Option<String> {
    autoreleasepool(|_| unsafe {
        let color: Id = msg_send![class!(NSColor), controlAccentColor];
        let space: Id = msg_send![class!(NSColorSpace), sRGBColorSpace];
        if color.is_null() || space.is_null() {
            return None;
        }
        let color: Id = msg_send![color, colorUsingColorSpace: space];
        if color.is_null() {
            return None;
        }
        let (r, g, b): (f64, f64, f64) = (msg_send![color, redComponent], msg_send![color, greenComponent], msg_send![color, blueComponent]);
        Some(hex(r, g, b))
    })
}

/// The colour now; from the first call on `changed` hears of every other one. Main thread.
pub fn watch(changed: impl Fn(String) + 'static) -> Option<String> {
    static ONCE: std::sync::Once = std::sync::Once::new();
    let now = read();
    ONCE.call_once(|| {
        let last = std::cell::RefCell::new(now.clone());
        let block = block2::RcBlock::new(move |_: std::ptr::NonNull<AnyObject>| {
            // Posted for every system colour, and more than once for one change.
            let next = read();
            if next.is_none() || *last.borrow() == next {
                return;
            }
            last.replace(next.clone());
            if let Some(color) = next {
                changed(color);
            }
        });
        // SAFETY: the notification center copies the block and keeps it (the observer it answers is
        // never removed: it lives as long as the process), and posts on the main queue, where this
        // was made.
        unsafe {
            let center: Id = msg_send![class!(NSNotificationCenter), defaultCenter];
            let queue: Id = msg_send![class!(NSOperationQueue), mainQueue];
            let none: Id = std::ptr::null_mut();
            let _: Id = msg_send![center, addObserverForName: NSSystemColorsDidChangeNotification, object: none, queue: queue, usingBlock: &*block];
        }
    });
    now
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_colour_is_six_digits() {
        assert_eq!(super::hex(0.0, 122.0 / 255.0, 1.0), "#007aff");
        assert_eq!(super::hex(-0.01, 1.2, 0.5), "#00ff80");
    }

    #[test]
    fn the_system_answers() {
        let color = super::read().expect("a colour");
        assert!(color.len() == 7 && color.starts_with('#'), "{color}");
    }
}
