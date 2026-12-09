//! The system's accent colour, and the report of a change (`native:mpv`'s `systemAccent` and its
//! `accent` event). Skathi has no such call, and the CSS keyword `AccentColor` is not drawn.

use std::sync::{Mutex, OnceLock};

use windows::Foundation::TypedEventHandler;
use windows::UI::ViewManagement::{UIColorType, UISettings};
use windows::core::{IInspectable, Ref};

/// Kept for the life of the process: the event ends with the object.
static SETTINGS: OnceLock<Option<UISettings>> = OnceLock::new();

fn read(settings: &UISettings) -> Option<String> {
    let c = settings.GetColorValue(UIColorType::Accent).ok()?;
    Some(format!("#{:02x}{:02x}{:02x}", c.R, c.G, c.B))
}

/// Hears of every other colour than `last`, as `read` gives it. Raised for every colour of the system,
/// and more than once for one change.
fn handler(
    last: Option<String>,
    read: fn(&UISettings) -> Option<String>,
    changed: impl Fn(String) + Send + 'static,
) -> TypedEventHandler<UISettings, IInspectable> {
    let last = Mutex::new(last);
    TypedEventHandler::new(move |sender: Ref<UISettings>, _| {
        let Some(next) = sender.as_ref().and_then(read) else { return Ok(()) };
        let Ok(mut last) = last.lock() else { return Ok(()) };
        if last.as_ref() != Some(&next) {
            *last = Some(next.clone());
            drop(last);
            changed(next);
        }
        Ok(())
    })
}

/// The colour now; from the first call on `changed` hears of every other one, on a thread of the
/// system's. `None` where the system does not answer.
pub fn watch(changed: impl Fn(String) + Send + 'static) -> Option<String> {
    let settings = SETTINGS.get_or_init(|| {
        let settings = UISettings::new().ok()?;
        // Without the event the colour is still right at every start.
        let _ = settings.ColorValuesChanged(&handler(read(&settings), read, changed));
        Some(settings)
    });
    settings.as_ref().and_then(read)
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    fn is_color(c: &str) -> bool {
        c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    }

    /// The system's own answer, on a thread of no apartment and twice. Asked of a system with a desktop.
    /// The two answers are not compared: a runner's desktop may still be settling its accent.
    #[test]
    fn the_system_says_a_colour() {
        let Some(first) = watch(|_| {}) else { return };
        assert!(is_color(&first), "{first}");
        let second = watch(|_| {}).expect("a second answer");
        assert!(is_color(&second), "{second}");
    }

    /// The event as the system raises it: several times for one change. The colour is a fixed one
    /// rather than the system's: a runner's desktop answered black, then its real accent, at start.
    #[test]
    fn a_change_is_told_once() {
        let Ok(settings) = UISettings::new() else { return };
        let (tx, rx) = mpsc::channel();
        let handler = handler(Some("#000001".into()), |_| Some("#0078d4".into()), move |c| tx.send(c).unwrap());
        for _ in 0..3 {
            handler.Invoke(&settings, None).unwrap();
        }
        handler.Invoke(None, None).unwrap();
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), ["#0078d4"]);
    }
}
