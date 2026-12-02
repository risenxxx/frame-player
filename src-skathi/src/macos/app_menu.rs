//! "Settings…" with Cmd+comma in the app's menu (app_menu.m), in the page's language. The page tells
//! the host its language (`app_menu`), the item is put in or retitled, and a click or the chord sends
//! the page `menu` `{id: "settings"}`, which goes to `openSettings`, the one way in (app-menu.ts).

use std::ffi::{c_char, c_int, CString};
use std::sync::OnceLock;

extern "C" {
    fn fpui_app_menu_settings(title: *const c_char, settings: extern "C" fn()) -> c_int;
}

static SETTINGS: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

extern "C" fn settings() {
    if let Some(f) = SETTINGS.get() {
        f();
    }
}

/// What a click on the item does (set once, in the host's setup).
pub fn on_settings(f: Box<dyn Fn() + Send + Sync>) {
    let _ = SETTINGS.set(f);
}

/// The item's title in one of the page's languages, as version 1's menu tables have it.
pub fn settings_title(lang: &str) -> &'static str {
    match lang {
        "ru" => "Параметры…",
        "zh" => "设置…",
        _ => "Settings…",
    }
}

/// The item put in or retitled for `lang`. Main thread (the page's). False while there is no app
/// menu yet.
pub fn set_language(lang: &str) -> bool {
    let Ok(title) = CString::new(settings_title(lang)) else { return false };
    // SAFETY: AppKit's menu of this process, on the main thread; the title is copied by AppKit.
    unsafe { fpui_app_menu_settings(title.as_ptr(), settings) == 1 }
}

#[cfg(test)]
mod tests {
    use super::settings_title;

    #[test]
    fn three_titles_end_in_an_ellipsis() {
        for lang in ["en", "ru", "zh", "de"] {
            assert!(settings_title(lang).ends_with('…'), "{lang}");
        }
        assert_eq!(settings_title("de"), "Settings…");
    }
}
