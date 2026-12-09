//! The glass bar's switches (`FPUI_GLASS`), read by the page through `app.rs`.
//!
//! The bar itself is the page's: `liquid-plus` (`app/shaders/liquid-plus.slang`) over the video's frame as a
//! backdrop source (backdrop.rs), or `backdrop-filter` for `css`. The native prototypes that once lived here
//! (`native`, a blur drawn into the chain at the bar's box, and the `dcomp` probe) were never a viewer's choice
//! and are gone.

/// `FPUI_GLASS`: `slang` (the liquid-plus bar) when unset, `css` (the page's `backdrop-filter`); `off` (or empty)
/// turns the panel off, and so do the retired `native` and `dcomp`: the page would draw their panel with nothing
/// behind it and without the bar's scrim.
pub fn mode() -> String {
    match std::env::var("FPUI_GLASS") {
        Ok(v) if matches!(v.as_str(), "off" | "native" | "dcomp") => String::new(),
        Ok(v) => v,
        Err(_) => "slang".into(),
    }
}

/// `FPUI_GLASS_LOG=1` or `FPUI_OSC_LOG=1`: the control bar's hide and show logged with the page's draws
/// (`osc-log.svelte.ts`, `[fp-osc]`; Skathi's `[sk-present]`).
pub fn osc_log_on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| ["FPUI_GLASS_LOG", "FPUI_OSC_LOG"].iter().any(|k| std::env::var(k).is_ok_and(|v| !v.is_empty() && v != "0")))
}
