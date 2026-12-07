//! The Windows calls behind the player's small commands: the open dialog, the clipboard, the
//! Recycle Bin, the mouse. The macOS port's `sys.rs` also holds AppKit probes (window, panel,
//! synthetic events, Now Playing read-back); those have no Windows side and answer `null` in
//! `main.rs`.

use std::os::windows::ffi::OsStrExt;

use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetDoubleClickTime, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, IShellItem, SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOS_ALLOWMULTISELECT,
    FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FO_DELETE, SHFILEOPSTRUCTW, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetSystemMetrics, SM_SWAPBUTTON};

fn wide(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// The system's file dialog (`plugin:dialog|open`); empty when cancelled. Runs on a thread of its
/// own with a single-threaded apartment, as the shell's dialog wants; the caller is a task thread.
pub fn open_panel(multiple: bool, directories: bool) -> Vec<String> {
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return Vec::new();
        }
        let picked = (|| -> windows::core::Result<Vec<String>> {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let mut options = dialog.GetOptions()? | FOS_FORCEFILESYSTEM;
            if multiple {
                options |= FOS_ALLOWMULTISELECT;
            }
            if directories {
                options |= FOS_PICKFOLDERS;
            }
            dialog.SetOptions(options)?;
            // Owned by whatever window is in front (ours, when a click opened it), so it is modal to it.
            let owner = GetForegroundWindow();
            dialog.Show(Some(owner))?;
            let items = dialog.GetResults()?;
            let mut out = Vec::new();
            for i in 0..items.GetCount()? {
                let item: IShellItem = items.GetItemAt(i)?;
                let name: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH)?;
                out.push(name.to_string().unwrap_or_default());
                CoTaskMemFree(Some(name.0 as *const _));
            }
            Ok(out)
        })();
        CoUninitialize();
        picked.unwrap_or_default()
    })
    .join()
    .unwrap_or_default()
}

/// The PNG mpv wrote, on the clipboard: as a DIB (what every program pastes) and as "PNG" (what
/// keeps the bytes). The player decodes to RGBA for arboard; this is the same result by hand.
pub fn clipboard_png(bytes: Vec<u8>) -> Result<(), String> {
    let rgba = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).map_err(|e| e.to_string())?.to_rgba8();
    let (w, h) = (rgba.width() as i32, rgba.height() as i32);
    // BITMAPINFOHEADER (40 bytes), 32-bit BGRA, bottom-up.
    let mut dib = Vec::with_capacity(40 + rgba.len());
    dib.extend_from_slice(&40u32.to_le_bytes());
    dib.extend_from_slice(&w.to_le_bytes());
    dib.extend_from_slice(&h.to_le_bytes());
    dib.extend_from_slice(&1u16.to_le_bytes());
    dib.extend_from_slice(&32u16.to_le_bytes());
    dib.extend_from_slice(&0u32.to_le_bytes());
    dib.extend_from_slice(&(rgba.len() as u32).to_le_bytes());
    dib.extend_from_slice(&[0u8; 16]);
    for row in rgba.rows().rev() {
        for p in row {
            dib.extend_from_slice(&[p.0[2], p.0[1], p.0[0], p.0[3]]);
        }
    }
    unsafe {
        let global = |data: &[u8]| -> Result<HGLOBAL, String> {
            let g = GlobalAlloc(GMEM_MOVEABLE, data.len()).map_err(|e| e.to_string())?;
            let p = GlobalLock(g) as *mut u8;
            if p.is_null() {
                let _ = GlobalFree(Some(g));
                return Err("GlobalLock failed".into());
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
            let _ = GlobalUnlock(g);
            Ok(g)
        };
        OpenClipboard(Some(HWND::default())).map_err(|e| format!("OpenClipboard: {e}"))?;
        let result = (|| -> Result<(), String> {
            EmptyClipboard().map_err(|e| e.to_string())?;
            const CF_DIB: u32 = 8;
            // The clipboard owns a block it accepted; one it refused is ours to free.
            let g = global(&dib)?;
            if let Err(e) = SetClipboardData(CF_DIB, Some(HANDLE(g.0))) {
                let _ = GlobalFree(Some(g));
                return Err(format!("SetClipboardData(DIB): {e}"));
            }
            let png = RegisterClipboardFormatW(w!("PNG"));
            if png != 0 {
                let g = global(&bytes)?;
                if SetClipboardData(png, Some(HANDLE(g.0))).is_err() {
                    let _ = GlobalFree(Some(g));
                }
            }
            Ok(())
        })();
        let _ = CloseClipboard();
        result
    }
}

/// To the Recycle Bin or an error, never a delete: `FOF_ALLOWUNDO` without it being possible
/// (a network share, a full bin) fails rather than erasing, because `FOF_NOCONFIRMATION` only
/// answers the "send to the bin?" question.
pub fn trash(path: &str) -> Result<(), String> {
    // A double-NUL-terminated list of one.
    let mut from = wide(path);
    from.push(0);
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
        ..Default::default()
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return Err(format!("the file was not moved to the Recycle Bin (error {code:#x})"));
    }
    if op.fAnyOperationsAborted.as_bool() {
        return Err("the move to the Recycle Bin was cancelled".into());
    }
    Ok(())
}

/// Whether the primary mouse button is down right now (the physical one, whichever side it is on).
pub fn primary_button_down() -> bool {
    unsafe {
        let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        (GetAsyncKeyState(key.0 as i32) as u16 & 0x8000) != 0
    }
}

/// Whether the display the window `hwnd` is on can show HDR, and whether Windows has HDR on for it now:
/// `(supported, enabled)`, `None` when the system does not say (no window yet, a display it cannot match).
/// Version 1's `hdr_status_impl` as it is: the window's monitor matched to its DisplayConfig path by GDI
/// device name, then the 24H2 colour mode, or before 24H2 the advanced colour state (which *is* HDR there).
pub fn hdr_status(hwnd: isize) -> Option<(bool, bool)> {
    use windows_sys::Win32::Devices::Display::{
        DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig, DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
        DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
    };
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST};

    // Win11 24H2+: the exact display mode (SDR/WCG/HDR). On 24H2 the older GET_ADVANCED_COLOR_INFO also
    // reports auto colour management (ACM) on SDR panels, which is not HDR. windows-sys 0.61 has no struct for
    // it yet, so it is declared here after SDK 10.0.26100 (wingdi.h).
    const GET_ADVANCED_COLOR_INFO_2: i32 = 15;
    const COLOR_MODE_HDR: i32 = 2;
    #[repr(C)]
    struct GetAdvancedColorInfo2 {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        value: u32, // bit 4 = highDynamicRangeSupported
        color_encoding: i32,
        bits_per_color_channel: u32,
        active_color_mode: i32,
    }

    if hwnd == 0 {
        return None;
    }
    // SAFETY: every struct here is integers, integer arrays and unions of integers, for which all zeroes is a
    // valid value, and the declared one is `repr(C)` after the SDK's layout. Every out-parameter is a local, or a
    // Vec sized to the count the system just returned and truncated to the count it then wrote. Each
    // DISPLAYCONFIG request carries its own struct's size in its header, which is as far as the system writes;
    // the monitor handle only goes back to GetMonitorInfoW.
    unsafe {
        let hmon = MonitorFromWindow(hwnd as _, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return None;
        }
        let mut mi: MONITORINFOEXW = std::mem::zeroed();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut mi as *mut _ as *mut _) == 0 {
            return None;
        }

        let (mut n_paths, mut n_modes) = (0u32, 0u32);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut n_paths, &mut n_modes) != 0 {
            return None;
        }
        let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![std::mem::zeroed(); n_paths as usize];
        let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> = vec![std::mem::zeroed(); n_modes as usize];
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut n_paths, paths.as_mut_ptr(), &mut n_modes, modes.as_mut_ptr(), std::ptr::null_mut()) != 0 {
            return None;
        }
        paths.truncate(n_paths as usize);

        for p in &paths {
            // The path of the window's display, by GDI source name.
            let mut src: DISPLAYCONFIG_SOURCE_DEVICE_NAME = std::mem::zeroed();
            src.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            src.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
            src.header.adapterId = p.sourceInfo.adapterId;
            src.header.id = p.sourceInfo.id;
            if DisplayConfigGetDeviceInfo(&mut src.header) != 0 || src.viewGdiDeviceName != mi.szDevice {
                continue;
            }

            let mut info2: GetAdvancedColorInfo2 = std::mem::zeroed();
            info2.header.r#type = GET_ADVANCED_COLOR_INFO_2;
            info2.header.size = std::mem::size_of::<GetAdvancedColorInfo2>() as u32;
            info2.header.adapterId = p.targetInfo.adapterId;
            info2.header.id = p.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut info2.header) == 0 {
                return Some((info2.value & (1 << 4) != 0, info2.active_color_mode == COLOR_MODE_HDR));
            }

            // Before 24H2, "advanced color" *is* HDR.
            let mut info: DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO = std::mem::zeroed();
            info.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO;
            info.header.size = std::mem::size_of::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>() as u32;
            info.header.adapterId = p.targetInfo.adapterId;
            info.header.id = p.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut info.header) != 0 {
                return None;
            }
            let v = info.Anonymous.value; // bit 0 = supported, bit 1 = enabled
            return Some((v & 1 != 0, v & 2 != 0));
        }
    }
    None
}

/// A mouse move at the pointer's own place, posted to the window when the pointer is over its client area and
/// nothing else is on top there: no pointer moves and no other window hears of it. The engine then chooses the
/// cursor again (`pointer_refresh`, app.rs). With the button held the move says so, as the system's would.
/// Under `FPUI_PTR_TEST` the place is the one last fed in process (rz.rs), since the real pointer is elsewhere.
pub fn pointer_refresh(hwnd: isize) {
    use windows::Win32::Foundation::{LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetClientRect, GetCursorPos, PostMessageW, WindowFromPoint, GA_ROOT, WM_MOUSEMOVE};
    if hwnd == 0 {
        return;
    }
    let window = HWND(hwnd as *mut _);
    let at = |x: i32, y: i32| LPARAM(((x as u16 as u32) | ((y as u16 as u32) << 16)) as isize);
    // SAFETY: queries about the pointer and our own window; a message posted to our own window.
    unsafe {
        let point = match crate::rz::fed_point() {
            Some(p) => p,
            None => {
                let mut p = POINT::default();
                let mut client = RECT::default();
                if GetCursorPos(&mut p).is_err() || GetAncestor(WindowFromPoint(p), GA_ROOT) != window {
                    return;
                }
                if !ScreenToClient(window, &mut p).as_bool() || GetClientRect(window, &mut client).is_err() || p.x < 0 || p.y < 0 || p.x >= client.right || p.y >= client.bottom {
                    return;
                }
                (p.x, p.y)
            }
        };
        let keys = if primary_button_down() { 1 } else { 0 };
        let _ = PostMessageW(Some(window), WM_MOUSEMOVE, WPARAM(keys), at(point.0, point.1));
    }
}

/// The width over the height of the screen the window is on (16:9 when it cannot be asked).
/// The window's first second without the system's open animation.
///
/// The material behind the engine's popup windows (the context menu in windows of its own), shown or hidden.
///
/// While a picture slider is dragged the menu's levels go see-through but for the row in hand, and the system's
/// acrylic stayed: a blurred, tinted patch where each level stood, so the film could not be judged there (measured
/// at the pin 1b22a3a3). Skathi takes a popup's backdrop when it makes the window and has no call to change it, so
/// the backdrop is set here, as the macOS host does with its blur views (`quit.m` `fpui_popup_material`):
/// every visible popup of this thread (owned, `WS_POPUP`, `WS_EX_NOACTIVATE`) gets `DWMSBT_NONE`, and the
/// value it had comes back when the drag ends. KNOWN-ISSUES 61.
pub fn popup_material(shown: bool) {
    use std::sync::Mutex;
    use windows::Win32::Foundation::{LPARAM, TRUE};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DwmSetWindowAttribute, DWMSBT_NONE, DWMWA_SYSTEMBACKDROP_TYPE, DWM_SYSTEMBACKDROP_TYPE,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumThreadWindows, GetWindow, GetWindowLongPtrW, IsWindowVisible, GWL_EXSTYLE, GWL_STYLE, GW_OWNER, WS_EX_NOACTIVATE,
        WS_POPUP,
    };
    /// The windows whose material was hidden, with the backdrop each had.
    static HIDDEN: Mutex<Vec<(isize, i32)>> = Mutex::new(Vec::new());
    const SIZE: u32 = std::mem::size_of::<DWM_SYSTEMBACKDROP_TYPE>() as u32;
    let mut hidden = HIDDEN.lock().unwrap_or_else(|e| e.into_inner());
    if shown {
        for (hwnd, was) in hidden.drain(..) {
            let v = DWM_SYSTEMBACKDROP_TYPE(was);
            // SAFETY: an attribute of a window of this process, a value of its size; a window gone since fails harmlessly.
            let _ = unsafe { DwmSetWindowAttribute(HWND(hwnd as *mut _), DWMWA_SYSTEMBACKDROP_TYPE, &v as *const _ as *const _, SIZE) };
        }
        return;
    }
    let mut popups: Vec<isize> = Vec::new();
    unsafe extern "system" fn each(hwnd: HWND, data: LPARAM) -> windows::core::BOOL {
        // SAFETY: `data` is the Vec below, alive for the enumeration; the calls read a window of this thread.
        unsafe {
            let list = &mut *(data.0 as *mut Vec<isize>);
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            let owned = GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid());
            if IsWindowVisible(hwnd).as_bool() && owned && style & WS_POPUP.0 != 0 && ex & WS_EX_NOACTIVATE.0 != 0 {
                list.push(hwnd.0 as isize);
            }
        }
        TRUE
    }
    // SAFETY: enumerates this thread's own windows with a callback that only reads them.
    let _ = unsafe { EnumThreadWindows(GetCurrentThreadId(), Some(each), LPARAM(&mut popups as *mut _ as isize)) };
    for hwnd in popups {
        if hidden.iter().any(|(h, _)| *h == hwnd) {
            continue;
        }
        let mut was = DWM_SYSTEMBACKDROP_TYPE(0);
        let none = DWMSBT_NONE;
        // SAFETY: attributes of a window of this process, values of their size.
        unsafe {
            if DwmGetWindowAttribute(HWND(hwnd as *mut _), DWMWA_SYSTEMBACKDROP_TYPE, &mut was as *mut _ as *mut _, SIZE).is_err() {
                continue;
            }
            if DwmSetWindowAttribute(HWND(hwnd as *mut _), DWMWA_SYSTEMBACKDROP_TYPE, &none as *const _ as *const _, SIZE).is_ok() {
                hidden.push((hwnd, was.0));
            }
        }
    }
}

/// The compositor shows a new window by animating it in, a fade and a slight growth over a fifth of a second. The
/// page sizes the window in that same fifth: onboarding lends it height in five steps, a film's window takes the
/// video's shape in as many. Each of those size changes, landing while the animation ran, made the compositor
/// show nothing of the window at all for one of its frames, the desktop through the whole of it: one to five such
/// frames in every start with a size change, none in a start without one, and none for the same size changes
/// four seconds later (measured in every desktop frame, KNOWN-ISSUES 51). The animation is the system's; whether
/// a window has one is ours to say (`DWMWA_TRANSITIONS_FORCEDISABLED`). So the window is made without it and
/// comes up whole in one frame, and gets its animations back (minimize, maximize, restore) a second and a half
/// after it is on screen, when the page has finished with its size. `FPUI_START_ANIM=1` leaves the system's
/// animation on, as before.
pub fn start_without_animation(hwnd: isize) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
    use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    if hwnd == 0 || std::env::var("FPUI_START_ANIM").is_ok_and(|v| v == "1") {
        return;
    }
    let set = move |off: bool| {
        let v = windows::core::BOOL::from(off);
        // SAFETY: an attribute of our own window, a BOOL of its size.
        unsafe { DwmSetWindowAttribute(HWND(hwnd as *mut _), DWMWA_TRANSITIONS_FORCEDISABLED, &v as *const _ as *const _, std::mem::size_of::<windows::core::BOOL>() as u32) }.is_ok()
    };
    if !set(true) {
        return;
    }
    std::thread::spawn(move || {
        // Until the window is on screen (at most ten seconds: a window that never shows keeps its animations
        // off, which nobody sees), then the page's own time with the window's size.
        let since = std::time::Instant::now();
        // SAFETY: a query about our own window.
        while !unsafe { IsWindowVisible(HWND(hwnd as *mut _)) }.as_bool() && since.elapsed() < std::time::Duration::from_secs(10) {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        std::thread::sleep(std::time::Duration::from_millis(1500));
        set(false);
    });
}

/// The size in pixels of the screen the window is on (what its client area is in fullscreen).
pub fn screen_size(hwnd: isize) -> Option<(i32, i32)> {
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: an out parameter; any window handle, or none, has a nearest monitor.
    let ok = unsafe { GetMonitorInfoW(MonitorFromWindow(HWND(hwnd as *mut _), MONITOR_DEFAULTTONEAREST), &mut info) }.as_bool();
    let (w, h) = (info.rcMonitor.right - info.rcMonitor.left, info.rcMonitor.bottom - info.rcMonitor.top);
    (ok && w > 0 && h > 0).then_some((w, h))
}

pub fn screen_shape(hwnd: isize) -> f64 {
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: an out parameter; any window handle, or none, has a nearest monitor.
    let ok = unsafe { GetMonitorInfoW(MonitorFromWindow(HWND(hwnd as *mut _), MONITOR_DEFAULTTONEAREST), &mut info) }.as_bool();
    let (w, h) = (info.rcMonitor.right - info.rcMonitor.left, info.rcMonitor.bottom - info.rcMonitor.top);
    if ok && w > 0 && h > 0 { w as f64 / h as f64 } else { 16.0 / 9.0 }
}

pub fn double_click_ms() -> u32 {
    unsafe { GetDoubleClickTime() }
}

/// v1's `window_shape::say_resizing` on Windows: the page's `frameplayer://window-resizing` (through
/// the module's `resizing` event), so the bars step aside while an edge is dragged, as in version 1.
/// `true` on a press on a sizing edge (the native border) or the first `WM_SIZING` (the page's strips,
/// whose loop Skathi's `startResizeDragging` starts), `false` on `WM_EXITSIZEMOVE` or when the press's
/// loop returns. A move sends no `WM_SIZING`, so it says nothing.
static RESIZE_UI: std::sync::OnceLock<skathi::Handle> = std::sync::OnceLock::new();
static RESIZING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn say_resizing(on: bool) {
    if RESIZING.swap(on, std::sync::atomic::Ordering::Relaxed) == on {
        return;
    }
    if let Some(ui) = RESIZE_UI.get() {
        let _ = ui.emit_to("mpv", "resizing", &serde_json::json!({ "on": on }));
    }
}

/// A press on a sizing border, handed on.
///
/// On the top border it goes to the system alone. That border is inside the client area, over the page: Skathi
/// gives a non-client press to the page first, and the page has something there that takes it, its own top resize
/// strip in the first 5 CSS px and the title strip's drag region under that. The page's handler asks for a loop
/// of its own and does not stop the press, so the system's sizing loop began as well; the page's request, posted,
/// was then served from inside that loop, where Skathi releases the capture (ending the system's loop) and asks
/// for a second loop, which the system does not start inside the first. Nothing was left running: the top edge
/// showed the sizing cursor and did not resize (KNOWN-ISSUES 47). The other three borders have no such overlap:
/// outside the client area there is no page under the press, and the page's strips inside it are not a border.
unsafe fn border_press(hwnd: HWND, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::Shell::DefSubclassProc;
    use windows::Win32::UI::WindowsAndMessaging::{DefWindowProcW, HTTOP, HTTOPLEFT, HTTOPRIGHT, WM_NCLBUTTONDOWN};
    if crate::rz::top_press() && matches!(wparam.0 as u32, HTTOP | HTTOPLEFT | HTTOPRIGHT) {
        DefWindowProcW(hwnd, WM_NCLBUTTONDOWN, wparam, lparam)
    } else {
        DefSubclassProc(hwnd, WM_NCLBUTTONDOWN, wparam, lparam)
    }
}

/// `FPUI_RZ_LOG` (rz.rs): inside a sizing loop, every message of the window that took a millisecond or more, with
/// what it took (the engine's own handling included), so a step's time can be put on the message that spent it.
unsafe extern "system" fn resizing_proc(hwnd: HWND, msg: u32, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM, _id: usize, _data: usize) -> windows::Win32::Foundation::LRESULT {
    if !crate::rz::log_on() || !crate::rz::SIZING.load(std::sync::atomic::Ordering::Relaxed) {
        let r = resizing_proc_body(hwnd, msg, wparam, lparam, _id, _data);
        crate::pace::message_done();
        return r;
    }
    let t0 = crate::rz::qpc();
    let r = resizing_proc_body(hwnd, msg, wparam, lparam, _id, _data);
    crate::pace::message_done();
    let took = crate::rz::ms(crate::rz::qpc() - t0);
    if took >= 1.0 {
        crate::rz::line(format!("{:.3} msg {msg:#06x} {took:.1} ms", crate::rz::ms(t0)));
    }
    r
}

unsafe fn resizing_proc_body(hwnd: HWND, msg: u32, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM, _id: usize, _data: usize) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    const WM_MOUSELEAVE: u32 = 0x02A3;
    // `FPUI_NC_DRIVE`'s `grid` is pressing (rz.rs `nc_grid`): what the press starts is noted, and the system's own
    // loop is not let begin (its WM_SYSCOMMAND ends here). The engine's posted requests (this Skathi's
    // WM_GPUI_WINDOW_MOVE and WM_GPUI_WINDOW_RESIZE, WM_USER + 12 and + 14) pass: it starts a loop only while
    // the real button is down.
    if crate::rz::probing() {
        const WM_SYSCOMMAND: u32 = 0x0112;
        const WM_USER: u32 = 0x0400;
        const WM_ENTERSIZEMOVE: u32 = 0x0231;
        match msg {
            WM_SYSCOMMAND => {
                crate::rz::probe_note(format!("system {:#06x}", wparam.0));
                // `press` lets the loop run (rz.rs `nc_press`); `grid` does not.
                if !crate::rz::probe_runs() {
                    return windows::Win32::Foundation::LRESULT(0);
                }
            }
            m if m == WM_USER + 12 => crate::rz::probe_note("page-move".into()),
            m if m == WM_USER + 14 => crate::rz::probe_note(format!("page-resize {}", wparam.0)),
            WM_ENTERSIZEMOVE => crate::rz::probe_note("loop entered".into()),
            0x0232 => crate::rz::probe_note("loop left".into()),
            0x0214 => crate::rz::probe_note(format!("sizing {}", wparam.0)),
            0x0216 => crate::rz::probe_note("moving".into()),
            0x0215 => crate::rz::probe_note("capture lost".into()),
            _ => {}
        }
    }
    use windows::Win32::UI::WindowsAndMessaging::{HTBOTTOM, HTBOTTOMRIGHT, HTLEFT, HTTOP, WM_EXITSIZEMOVE, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_SIZING};
    match msg {
        // `FPUI_PTR_TEST`: while a pointer is fed in process (rz.rs) the real one is somewhere else, so the system
        // answers the engine's leave tracking of every fed move with a leave at once, and nothing fed was ever
        // hovered (no `mouseenter`: a hover-opened popup never opened). That leave is not the fed pointer's; the
        // feed's own (`exit`) clears the fed point first and passes.
        WM_MOUSELEAVE if crate::rz::fed_point().is_some() => return windows::Win32::Foundation::LRESULT(0),
        // The thread's own key state for the left button, for a probe's posted press (rz.rs `nc_press`): what
        // `GetKeyState` answers on this thread, and nothing any other thread or the system sees.
        crate::rz::WM_RZ_BUTTON => {
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardState, SetKeyboardState};
            let mut keys = [0u8; 256];
            // SAFETY: this thread's key state table, read and written whole.
            unsafe {
                if GetKeyboardState(&mut keys).is_ok() {
                    keys[1] = if wparam.0 != 0 { 0x80 } else { 0 };
                    let _ = SetKeyboardState(&keys);
                }
            }
            return windows::Win32::Foundation::LRESULT(0);
        }
        // The top sizing border is inside the client area (the window has no native border there: Skathi's hit
        // test answers HTTOP for the client area's first 12 px at 150 %), and so is the page's title strip. The
        // corners of that band are the corners: 10 CSS px from either side, as the page's own corner strips are.
        WM_NCHITTEST if crate::rz::top_press() => {
            use windows::Win32::Graphics::Gdi::ScreenToClient;
            use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, HTTOPLEFT, HTTOPRIGHT};
            // SAFETY: the engine's own answer, and queries about our own window.
            unsafe {
                let r = DefSubclassProc(hwnd, msg, wparam, lparam);
                if r.0 as u32 != HTTOP {
                    return r;
                }
                let mut p = windows::Win32::Foundation::POINT { x: (lparam.0 & 0xffff) as i16 as i32, y: ((lparam.0 >> 16) & 0xffff) as i16 as i32 };
                let mut client = windows::Win32::Foundation::RECT::default();
                if !ScreenToClient(hwnd, &mut p).as_bool() || GetClientRect(hwnd, &mut client).is_err() {
                    return r;
                }
                let corner = (10.0 * windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd) as f64 / 96.0).round() as i32;
                return windows::Win32::Foundation::LRESULT(if p.x < corner {
                    HTTOPLEFT as isize
                } else if p.x >= client.right - corner {
                    HTTOPRIGHT as isize
                } else {
                    r.0
                });
            }
        }
        WM_NCLBUTTONDOWN if (HTLEFT as usize..=HTBOTTOMRIGHT as usize).contains(&wparam.0) => {
            say_resizing(true);
            // SAFETY: this message, handed on from inside the subclass procedure.
            let r = unsafe { border_press(hwnd, wparam, lparam) };
            say_resizing(false);
            return r;
        }
        // A double-click on the top or bottom sizing border is the system's "maximize vertically": the window gets
        // the work area's height by a plain SetWindowPos, with no sizing loop and so no WM_SIZING, and a held
        // shape is not asked. With a shape held it is a press like the first one instead; with none it stays the
        // system's. The top border here is the first 12 px (at 150 %) of the client area, where Skathi's own hit
        // test answers HTTOP: the title strip's upper edge, where a double-click was meant for the strip.
        WM_NCLBUTTONDBLCLK if matches!(wparam.0 as u32, HTTOP | HTBOTTOM) && crate::rz::shape_guard() && unsafe { shape_held(hwnd) } => {
            if crate::rz::log_on() {
                crate::rz::line(format!("{:.3} edge double-click {} taken as a press", crate::rz::ms(crate::rz::qpc()), wparam.0));
            }
            say_resizing(true);
            // SAFETY: the same press, handed on as a single one from inside the subclass procedure.
            let r = unsafe { border_press(hwnd, wparam, lparam) };
            say_resizing(false);
            return r;
        }
        // FPUI_PTR_TEST: the cursor the window takes for the pointer where it last heard of it. The window sets
        // its cursor in WM_SETCURSOR (Skathi's `handle_set_cursor`), which the system sends only while the real
        // pointer is over it; sent here, the answer is read and the cursor that was showing is put back in the
        // same turn, so a pointer resting elsewhere does not change.
        crate::rz::WM_RZ_CURSOR => {
            use windows::Win32::UI::WindowsAndMessaging::{GetCursor, SetCursor, HTCLIENT, WM_MOUSEMOVE, WM_SETCURSOR};
            // SAFETY: on the window's own thread; WM_SETCURSOR as the system sends it for the client area.
            unsafe {
                let before = GetCursor();
                // The hit-test code the cursor is asked for: the client area's, or the one a probe passes (rz.rs `nc_grid`).
                let hit = if wparam.0 == 0 { HTCLIENT as isize } else { wparam.0 as isize };
                let _ = DefSubclassProc(hwnd, WM_SETCURSOR, windows::Win32::Foundation::WPARAM(hwnd.0 as usize), windows::Win32::Foundation::LPARAM(hit | ((WM_MOUSEMOVE as isize) << 16)));
                let now = GetCursor();
                SetCursor(Some(before));
                return windows::Win32::Foundation::LRESULT(now.0 as isize);
            }
        }
        crate::rz::WM_RZ_HELD => {
            // SAFETY: on the window's own thread, from its own message.
            return windows::Win32::Foundation::LRESULT(unsafe { shape_held(hwnd) } as isize);
        }
        WM_SIZING => {
            say_resizing(true);
            crate::pace::step_begins();
            // SAFETY: WM_SIZING's lparam is the RECT being dragged, valid for the message.
            let rect = unsafe { &mut *(lparam.0 as *mut windows::Win32::Foundation::RECT) };
            let before = *rect;
            if crate::rz::no_aspect() {
                if crate::rz::log_on() {
                    crate::rz::sizing(wparam.0, &before, rect);
                }
                return windows::Win32::Foundation::LRESULT(1);
            }
            // Skathi's `handle_sizing` fits the rect to the held shape, min and max. Nothing here touches it first: a
            // rule of this host's that did (it chose a corner drag's leading side, KNOWN-ISSUES 36) made Skathi's
            // later one, which reads the pointer's rect alone, answer with the current size on every inward step.
            // SAFETY: handed on unchanged.
            let r = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
            // Skathi's fit covers the pointer's rect with the held shape and knows no screen: from a window far
            // out of shape (maximized vertically, a snap layout's half) the side it adds ran off the screen
            // (`held_on_screen`).
            if r.0 != 0 && crate::rz::shape_guard() {
                // SAFETY: out parameters, the window's own handle.
                if let Some((frame, client, work)) = unsafe { sizing_room(hwnd, &before) } {
                    let non_client = (frame.right - frame.left - client.right, frame.bottom - frame.top - client.bottom);
                    let fitted = *rect;
                    *rect = held_on_screen(fitted, before, wparam.0 as u32, non_client, frame, work);
                    if crate::rz::log_on() && (rect.left, rect.top, rect.right, rect.bottom) != (fitted.left, fitted.top, fitted.right, fitted.bottom) {
                        crate::rz::line(format!("{:.3} sizing kept on screen: fit {},{},{},{}", crate::rz::ms(crate::rz::qpc()), fitted.left, fitted.top, fitted.right, fitted.bottom));
                    }
                }
            }
            if crate::rz::log_on() {
                crate::rz::sizing(wparam.0, &before, rect);
            }
            return r;
        }
        WM_EXITSIZEMOVE => {
            say_resizing(false);
            crate::pace::in_loop(false);
            if let Some(f) = SIZE_LOOP.get() {
                f(hwnd.0 as isize, false);
            }
            if crate::rz::log_on() {
                crate::rz::enter_exit(false);
            }
        }
        // A sizing (or moving) loop begins: the video's box follows the window by itself until it ends (mpv.rs
        // `size_loop`).
        windows::Win32::UI::WindowsAndMessaging::WM_ENTERSIZEMOVE => {
            crate::pace::in_loop(true);
            if let Some(f) = SIZE_LOOP.get() {
                f(hwnd.0 as isize, true);
            }
            if crate::rz::log_on() {
                crate::rz::enter_exit(true);
            }
        }
        crate::rz::WM_RZ_DRIVE => {
            // SAFETY: on the window's own thread, from its own message.
            unsafe { crate::rz::run_drive(hwnd) };
            return windows::Win32::Foundation::LRESULT(0);
        }
        // The window is about to move or change size. When that is a fullscreen transition's own move, it waits
        // for the compositor's next frame to begin (`fs_moving`, mpv.rs): the move and the picture's new place,
        // committed a millisecond later in WM_WINDOWPOSCHANGED, then reach the same desktop frame.
        // FPUI_FS_LOG (rz.rs): what the window is asked to become, before and after Skathi has had the message.
        windows::Win32::UI::WindowsAndMessaging::WM_WINDOWPOSCHANGING => {
            use windows::Win32::UI::WindowsAndMessaging::{SWP_NOMOVE, SWP_NOSIZE, WINDOWPOS};
            let pos = |tag: &str| {
                // SAFETY: WM_WINDOWPOSCHANGING's lparam is a WINDOWPOS, valid for the message.
                let p = unsafe { &*(lparam.0 as *const WINDOWPOS) };
                crate::rz::fs(|| format!("changing-{tag} {},{} {}x{} flags {:#06x}", p.x, p.y, p.cx, p.cy, p.flags.0));
            };
            pos("in");
            // SAFETY: as above; this thread's own message, nobody else holds the structure.
            hold_hidden_rect(hwnd, unsafe { &mut *(lparam.0 as *mut WINDOWPOS) });
            // A size change that is not a step of the host's way gives the way up (morph.rs).
            // SAFETY: as above; an out parameter, the window's own handle.
            unsafe {
                let p = &*(lparam.0 as *const WINDOWPOS);
                let mut rc = windows::Win32::Foundation::RECT::default();
                let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rc);
                if !p.flags.contains(SWP_NOSIZE) && (p.cx, p.cy) != (rc.right - rc.left, rc.bottom - rc.top) {
                    crate::morph::foreign_size_change();
                }
            }
            // SAFETY: as above.
            let flags = unsafe { (*(lparam.0 as *const WINDOWPOS)).flags };
            let transition = !(flags.contains(SWP_NOMOVE) && flags.contains(SWP_NOSIZE)) && WINDOW_MOVING.get().is_some_and(|f| f());
            if transition {
                // SAFETY: no arguments; returns when the compositor has finished a frame.
                let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
                crate::rz::fs(|| "flushed".into());
            }
            // SAFETY: handed on unchanged.
            let engine_at = crate::rz::qpc();
            let r = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
            // FPUI_RZ_LOG: what the engine took of this message (growing, it draws the page here), apart from
            // the compositor wait below, which the `msg` line counts together with it.
            if crate::rz::log_on() && crate::rz::SIZING.load(std::sync::atomic::Ordering::Relaxed) {
                let took = crate::rz::ms(crate::rz::qpc() - engine_at);
                if took >= 1.0 {
                    crate::rz::line(format!("{:.3} engine-changing {took:.1} ms", crate::rz::ms(engine_at)));
                }
            }
            pos("out");
            // The way out of fullscreen: the picture's place in the restored window is committed here, before
            // the system applies the rect (`fs_landing`, mpv.rs), with where the window's corner is going.
            if transition && !flags.contains(SWP_NOMOVE) {
                if let Some(f) = WINDOW_LANDING.get() {
                    // SAFETY: as above.
                    let p = unsafe { &*(lparam.0 as *const WINDOWPOS) };
                    f(p.x, p.y);
                }
            }
            // A step of a sizing loop: the same wait, after Skathi has had the message (growing, it draws the
            // page at the new size here, which takes longer than a frame may), so that the rect, applied when
            // this returns, and the video's box, committed in WM_WINDOWPOSCHANGED, start a compositor frame
            // together (`size_moving`, mpv.rs). Only when the size does change: a moved window needs nothing.
            // Outside a sizing loop, a size change in one step (the mini player's way in and out, a maximize, a fit)
            // does the same when the host is to place the video's box itself (`size_jump`, mpv.rs).
            // In a sizing loop the wait goes on to the refresh that opens the step's slot, so the steps reach the
            // screen evenly at a display faster than a step (pace.rs, KNOWN-ISSUES 88).
            // SAFETY: as above; an out parameter, the window's own handle.
            let resized = unsafe {
                let p = &*(lparam.0 as *const WINDOWPOS);
                let mut rc = windows::Win32::Foundation::RECT::default();
                let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rc);
                !p.flags.contains(SWP_NOSIZE) && (p.cx, p.cy) != (rc.right - rc.left, rc.bottom - rc.top)
            };
            let step = resized && WINDOW_SIZING.get().is_some_and(|f| f());
            let wait = step || (resized && WINDOW_JUMP.get().is_some_and(|f| f(hwnd.0 as isize)));
            if step && crate::pace::on() {
                let note = crate::pace::wait();
                if crate::rz::log_on() {
                    crate::rz::line(format!("{:.3} flushed{note}", crate::rz::ms(crate::rz::qpc())));
                }
            } else if wait {
                // SAFETY: no arguments; returns when the compositor has finished a frame.
                let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
                if crate::rz::log_on() {
                    crate::rz::line(format!("{:.3} flushed", crate::rz::ms(crate::rz::qpc())));
                }
            }
            return r;
        }
        // A way of the host's (morph.rs): the engine is told of the window's size once, at the end, so the page is
        // not laid out at every step. A minimize still goes through.
        windows::Win32::UI::WindowsAndMessaging::WM_SIZE
            if crate::morph::WITHHELD.load(std::sync::atomic::Ordering::Relaxed) && wparam.0 != windows::Win32::UI::WindowsAndMessaging::SIZE_MINIMIZED as usize =>
        {
            crate::rz::fs(|| format!("size withheld {}x{}", lparam.0 & 0xffff, (lparam.0 >> 16) & 0xffff));
            return windows::Win32::Foundation::LRESULT(0);
        }
        windows::Win32::UI::WindowsAndMessaging::WM_STYLECHANGED
        | windows::Win32::UI::WindowsAndMessaging::WM_NCCALCSIZE
        | windows::Win32::UI::WindowsAndMessaging::WM_SIZE
        | windows::Win32::UI::WindowsAndMessaging::WM_MOVE
        | windows::Win32::UI::WindowsAndMessaging::WM_GETMINMAXINFO
        | windows::Win32::UI::WindowsAndMessaging::WM_DPICHANGED
        | windows::Win32::UI::WindowsAndMessaging::WM_DISPLAYCHANGE
            if crate::rz::fs_on() =>
        {
            use windows::Win32::UI::WindowsAndMessaging as wm;
            let name = match msg {
                wm::WM_STYLECHANGED => "stylechanged",
                wm::WM_NCCALCSIZE => "nccalcsize",
                wm::WM_SIZE => "size",
                wm::WM_MOVE => "move",
                wm::WM_GETMINMAXINFO => "getminmaxinfo",
                wm::WM_DPICHANGED => "dpichanged",
                _ => "displaychange",
            };
            let detail = match msg {
                // SAFETY: WM_STYLECHANGED's lparam is a STYLESTRUCT, valid for the message.
                wm::WM_STYLECHANGED => unsafe {
                    let s = &*(lparam.0 as *const wm::STYLESTRUCT);
                    format!("index {} {:#010x} -> {:#010x}", wparam.0 as i32, s.styleOld, s.styleNew)
                },
                wm::WM_SIZE | wm::WM_MOVE => format!("wparam {} {},{}", wparam.0, (lparam.0 & 0xffff) as i16, ((lparam.0 >> 16) & 0xffff) as i16),
                _ => format!("wparam {}", wparam.0),
            };
            crate::rz::fs(|| format!("{name} {detail}"));
        }
        // The window has moved or changed size: FPUI_FS_ANIM's landing after an animated exit (mpv.rs `fs_landed`).
        windows::Win32::UI::WindowsAndMessaging::WM_WINDOWPOSCHANGED => {
            if crate::rz::fs_on() {
                // SAFETY: WM_WINDOWPOSCHANGED's lparam is a WINDOWPOS, valid for the message.
                let p = unsafe { &*(lparam.0 as *const windows::Win32::UI::WindowsAndMessaging::WINDOWPOS) };
                let mut rc = windows::Win32::Foundation::RECT::default();
                let mut o = windows::Win32::Foundation::POINT::default();
                // SAFETY: out parameters, the window's own handle.
                let style = unsafe {
                    let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rc);
                    let _ = windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut o);
                    windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, windows::Win32::UI::WindowsAndMessaging::GWL_STYLE)
                };
                crate::rz::fs(|| format!("changed {},{} {}x{} flags {:#06x} rect {},{},{},{} client {},{} style {:#010x}", p.x, p.y, p.cx, p.cy, p.flags.0, rc.left, rc.top, rc.right, rc.bottom, o.x, o.y, style as u32));
            }
            if let Some(f) = WINDOW_MOVED.get() {
                f();
            }
            if crate::rz::log_on() {
                // SAFETY: WM_WINDOWPOSCHANGED's lparam is a WINDOWPOS, valid for the message.
                let p = unsafe { &*(lparam.0 as *const windows::Win32::UI::WindowsAndMessaging::WINDOWPOS) };
                crate::rz::pos_changed(&windows::Win32::Foundation::RECT { left: p.x, top: p.y, right: p.x + p.cx, bottom: p.y + p.cy });
            }
            // A paced step: the engine hears of the size (WM_SIZE, sent from the default handling), then draws
            // the page at it now, in the step, whatever order the loop takes its messages in (pace.rs).
            if crate::pace::stepped() {
                // SAFETY: handed on unchanged; then our own window redrawn on its own thread.
                unsafe {
                    let r = DefSubclassProc(hwnd, msg, wparam, lparam);
                    crate::pace::paint(hwnd);
                    return r;
                }
            }
        }
        WM_NCDESTROY => {
            // SAFETY: removing this procedure from the window it was installed on.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(resizing_proc), RESIZING_SUBCLASS) };
        }
        _ => {}
    }
    // SAFETY: as above.
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

/// The window's rect, its client area and the work area of the monitor the dragged rect is on.
unsafe fn sizing_room(hwnd: HWND, asked: &windows::Win32::Foundation::RECT) -> Option<(windows::Win32::Foundation::RECT, windows::Win32::Foundation::RECT, windows::Win32::Foundation::RECT)> {
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetWindowRect};
    let (mut frame, mut client) = (windows::Win32::Foundation::RECT::default(), windows::Win32::Foundation::RECT::default());
    GetWindowRect(hwnd, &mut frame).ok()?;
    GetClientRect(hwnd, &mut client).ok()?;
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    GetMonitorInfoW(MonitorFromRect(asked, MONITOR_DEFAULTTONEAREST), &mut info).as_bool().then_some((frame, client, info.rcWork))
}

/// A sizing loop's rect after the held shape was fitted to it (`fitted`), kept on the screen.
///
/// The fit answers with the smallest rect of the held shape that contains the one the pointer asks for (`asked`),
/// growing it from the side that is not dragged. From a window far out of shape that growth is most of the
/// answer: maximized vertically at 1302x2169 on a 3840x2160 screen, a 6 px drag of the top-left corner was
/// answered with 3866 px of width, 1375 of them left of the screen (measured), and a drag of the bottom edge with
/// a right side 1200 px past it. The pointer cannot follow there, so nothing brings the window back.
///
/// The answer may reach as far as the work area (with the invisible border the window carries on three sides),
/// as far as the pointer's own rect and as far as the window already does, and no farther: past that it is
/// scaled down, shape kept, about the corner or side the fit grows from. For a window that is in shape the fit is
/// the pointer's rect, and this changes one thing: an edge dragged until the other axis would leave the screen
/// stops there (the right edge of a window low on the screen: before, its bottom went under the taskbar).
fn held_on_screen(fitted: windows::Win32::Foundation::RECT, asked: windows::Win32::Foundation::RECT, edge: u32, non_client: (i32, i32), now: windows::Win32::Foundation::RECT, work: windows::Win32::Foundation::RECT) -> windows::Win32::Foundation::RECT {
    use windows::Win32::UI::WindowsAndMessaging::{WMSZ_BOTTOMLEFT, WMSZ_LEFT, WMSZ_TOP, WMSZ_TOPLEFT, WMSZ_TOPRIGHT};
    let side = non_client.0 / 2;
    let (left, top) = ((work.left - side).min(asked.left).min(now.left), work.top.min(asked.top).min(now.top));
    let (right, bottom) = ((work.right + side).max(asked.right).max(now.right), (work.bottom + non_client.1).max(asked.bottom).max(now.bottom));
    if fitted.left >= left && fitted.top >= top && fitted.right <= right && fitted.bottom <= bottom {
        return fitted;
    }
    // The sides the fit moves, as Skathi's `fit_sizing_rect` anchors them.
    let from_right = matches!(edge, WMSZ_LEFT | WMSZ_TOPLEFT | WMSZ_BOTTOMLEFT);
    let from_bottom = matches!(edge, WMSZ_TOP | WMSZ_TOPLEFT | WMSZ_TOPRIGHT);
    let room = (if from_right { fitted.right - left } else { right - fitted.left }, if from_bottom { fitted.bottom - top } else { bottom - fitted.top });
    let (w, h) = ((fitted.right - fitted.left - non_client.0) as f64, (fitted.bottom - fitted.top - non_client.1) as f64);
    if w < 1.0 || h < 1.0 {
        return fitted;
    }
    let k = ((room.0 - non_client.0) as f64 / w).min((room.1 - non_client.1) as f64 / h);
    if !(k > 0.0 && k < 1.0) {
        return fitted;
    }
    let width = (w * k).floor().max(1.0);
    let (width, height) = (width as i32 + non_client.0, (width * h / w).round().max(1.0) as i32 + non_client.1);
    let mut out = fitted;
    if from_right {
        out.left = out.right - width;
    } else {
        out.right = out.left + width;
    }
    if from_bottom {
        out.top = out.bottom - height;
    } else {
        out.bottom = out.top + height;
    }
    out
}

/// Whether Skathi holds a shape for this window now (`setAspectRatio`). Skathi owns the hold and has no call that
/// reads it, so it is asked the way the sizing loop asks: its `WM_SIZING` answer to a taller rect dragged by the
/// bottom edge changes the width only when a shape is held (`handle_sizing` returns before anything else
/// otherwise). Two heights, since a window that is already out of shape could agree with one by chance. The
/// message goes straight to the next procedure: nothing here takes it for a drag.
unsafe fn shape_held(hwnd: HWND) -> bool {
    use windows::Win32::UI::Shell::DefSubclassProc;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, WMSZ_BOTTOM, WM_SIZING};
    let mut now = windows::Win32::Foundation::RECT::default();
    if GetWindowRect(hwnd, &mut now).is_err() {
        return false;
    }
    [64, 160].into_iter().any(|taller| {
        let mut asked = now;
        asked.bottom += taller;
        DefSubclassProc(hwnd, WM_SIZING, windows::Win32::Foundation::WPARAM(WMSZ_BOTTOM as usize), windows::Win32::Foundation::LPARAM(&mut asked as *mut _ as isize));
        asked.right - asked.left != now.right - now.left
    })
}

const RESIZING_SUBCLASS: usize = 0x4650_5253; // "FPRS"

/// Called on the window's thread after each `WM_WINDOWPOSCHANGED` (set once, before the subclass).
pub type WindowMoved = Box<dyn Fn() + Send + Sync>;
static WINDOW_MOVED: std::sync::OnceLock<WindowMoved> = std::sync::OnceLock::new();

pub fn on_window_moved(f: WindowMoved) {
    let _ = WINDOW_MOVED.set(f);
}

/// Called on the window's thread in `WM_WINDOWPOSCHANGING` for a move or a size: whether to let the compositor's
/// frame end first (set once, before the subclass).
pub type WindowMoving = Box<dyn Fn() -> bool + Send + Sync>;
static WINDOW_MOVING: std::sync::OnceLock<WindowMoving> = std::sync::OnceLock::new();

pub fn on_window_moving(f: WindowMoving) {
    let _ = WINDOW_MOVING.set(f);
}

/// Called on the window's thread at the end of `WM_WINDOWPOSCHANGING` for a fullscreen transition's own move,
/// with the corner the window is about to be given (set once, before the subclass).
pub type WindowLanding = Box<dyn Fn(i32, i32) + Send + Sync>;
static WINDOW_LANDING: std::sync::OnceLock<WindowLanding> = std::sync::OnceLock::new();

pub fn on_window_landing(f: WindowLanding) {
    let _ = WINDOW_LANDING.set(f);
}

/// Called on the window's thread in `WM_WINDOWPOSCHANGING` when a size change is about to be applied: whether to
/// let the compositor's frame end first (set once, before the subclass).
static WINDOW_SIZING: std::sync::OnceLock<WindowMoving> = std::sync::OnceLock::new();

pub fn on_window_sizing(f: WindowMoving) {
    let _ = WINDOW_SIZING.set(f);
}

/// Called on the window's thread in `WM_WINDOWPOSCHANGING` when a size change is about to be applied and no sizing
/// loop of ours has it, with the window: whether to let the compositor's frame end first (set once, before the
/// subclass).
pub type WindowJump = Box<dyn Fn(isize) -> bool + Send + Sync>;
static WINDOW_JUMP: std::sync::OnceLock<WindowJump> = std::sync::OnceLock::new();

pub fn on_window_jump(f: WindowJump) {
    let _ = WINDOW_JUMP.set(f);
}

/// Called on the window's thread when a sizing or moving loop begins (`true`) and ends, with the window (set
/// once, before the subclass).
pub type SizeLoop = Box<dyn Fn(isize, bool) + Send + Sync>;
static SIZE_LOOP: std::sync::OnceLock<SizeLoop> = std::sync::OnceLock::new();

pub fn on_size_loop(f: SizeLoop) {
    let _ = SIZE_LOOP.set(f);
}

/// The rect the window was made with, until it is first on screen (`hold_hidden_rect`).
static FIRST_RECT: std::sync::OnceLock<(i32, i32, i32, i32)> = std::sync::OnceLock::new();
static WAS_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn rect_of(hwnd: HWND) -> (i32, i32, i32, i32) {
    let mut r = windows::Win32::Foundation::RECT::default();
    // SAFETY: an out parameter, the window's own handle.
    let _ = unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut r) };
    (r.left, r.top, r.right - r.left, r.bottom - r.top)
}

/// What the page made of the hidden window (onboarding's height, a remembered geometry) is what comes on screen.
///
/// Skathi keeps the placement the window was made with and applies it once more to show it
/// (`SetWindowPlacement`), so a size or a place set while the window was hidden was undone 150 ms before it
/// appeared, and the page asked for it again in view (measured, KNOWN-ISSUES 57). A change of a window not yet
/// shown back to exactly the rect it was made with is that call and no other: it is let through without its rect.
fn hold_hidden_rect(hwnd: HWND, p: &mut windows::Win32::UI::WindowsAndMessaging::WINDOWPOS) {
    use std::sync::atomic::Ordering::Relaxed;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindowVisible, SWP_NOMOVE, SWP_NOSIZE};
    if WAS_SHOWN.load(Relaxed) {
        return;
    }
    // SAFETY: a query about our own window.
    if unsafe { IsWindowVisible(hwnd) }.as_bool() {
        WAS_SHOWN.store(true, Relaxed);
        return;
    }
    let partial = p.flags.contains(SWP_NOMOVE) || p.flags.contains(SWP_NOSIZE);
    let Some(&first) = FIRST_RECT.get() else { return };
    if !partial && undoes_hidden_rect(first, rect_of(hwnd), (p.x, p.y, p.cx, p.cy)) {
        p.flags |= SWP_NOMOVE | SWP_NOSIZE;
    }
}

fn undoes_hidden_rect(first: (i32, i32, i32, i32), now: (i32, i32, i32, i32), asked: (i32, i32, i32, i32)) -> bool {
    now != first && asked == first
}

/// Put the subclass on the window. It has to run on the thread that owns the window (Skathi's
/// `setup`); `false` when the system refused it.
pub fn watch_resizing(hwnd: isize, ui: skathi::Handle) -> bool {
    use windows::Win32::UI::Shell::SetWindowSubclass;
    let _ = RESIZE_UI.set(ui);
    let _ = FIRST_RECT.set(rect_of(HWND(hwnd as *mut _)));
    crate::rz::start_drive(hwnd);
    crate::rz::start_nc_drive(hwnd);
    // SAFETY: `resizing_proc` has the SUBCLASSPROC signature and removes itself on WM_NCDESTROY.
    unsafe { SetWindowSubclass(HWND(hwnd as *mut _), Some(resizing_proc), RESIZING_SUBCLASS, 0) }.as_bool()
}

#[cfg(test)]
mod tests {
    use super::held_on_screen;
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{WMSZ_BOTTOM, WMSZ_BOTTOMRIGHT, WMSZ_RIGHT, WMSZ_TOPLEFT};

    const WORK: RECT = RECT { left: 0, top: 0, right: 3840, bottom: 2160 };
    /// The window's invisible border at 150 %: 11 px left, right and under the client area, none above it.
    const NON_CLIENT: (i32, i32) = (22, 11);

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    fn shape(r: &RECT) -> f64 {
        (r.right - r.left - NON_CLIENT.0) as f64 / (r.bottom - r.top - NON_CLIENT.1) as f64
    }

    /// The measured start: made 1001 high, given 1115 by the page while hidden, asked back to 1001 by the show.
    #[test]
    fn the_first_show_keeps_the_rect_the_page_gave() {
        let (first, page) = ((1084, 585, 1672, 1001), (1084, 528, 1672, 1115));
        assert!(super::undoes_hidden_rect(first, page, first));
        // The page's own change, a second one of its, and a window nobody sized.
        assert!(!super::undoes_hidden_rect(first, first, page));
        assert!(!super::undoes_hidden_rect(first, page, (1084, 500, 1672, 1171)));
        assert!(!super::undoes_hidden_rect(first, first, first));
    }

    /// The measured case: maximized vertically, the top-left corner dragged 6 px. Skathi's fit ran 1375 px left of
    /// the screen; kept on it, the window ends at the screen's left side with its shape.
    #[test]
    fn a_tall_window_dragged_by_a_corner_stays_on_the_screen() {
        let now = rect(1189, 0, 2491, 2169);
        let out = held_on_screen(rect(-1375, -4, 2491, 2169), rect(1183, -4, 2491, 2169), WMSZ_TOPLEFT, NON_CLIENT, now, WORK);
        assert_eq!((out.left, out.right, out.bottom), (-11, 2491, 2169));
        assert!((shape(&out) - 16.0 / 9.0).abs() < 0.003, "{out:?}");
        assert!(out.top >= 0 && out.top < 2169);
    }

    /// The bottom edge of the same window: the fit grew 1200 px past the right side of the screen.
    #[test]
    fn a_tall_window_dragged_by_its_bottom_edge_stays_on_the_screen() {
        let now = rect(1189, 0, 2491, 2169);
        let out = held_on_screen(rect(1189, 0, 5055, 2173), rect(1189, 0, 2491, 2173), WMSZ_BOTTOM, NON_CLIENT, now, WORK);
        assert_eq!((out.left, out.top, out.right), (1189, 0, 3851));
        assert!((shape(&out) - 16.0 / 9.0).abs() < 0.003, "{out:?}");
    }

    /// A window in shape: the fit is the pointer's rect (to a pixel) and comes back as it went in, until the axis
    /// the fit sets would leave the screen.
    #[test]
    fn a_window_in_shape_follows_the_pointer_as_far_as_the_screen() {
        let now = rect(1189, 500, 2491, 1231);
        for (fitted, asked, edge) in [
            (rect(1189, 500, 2507, 1240), rect(1189, 500, 2507, 1231), WMSZ_RIGHT),
            (rect(1189, 500, 2507, 1240), rect(1189, 500, 2507, 1240), WMSZ_BOTTOMRIGHT),
            // The right edge dragged onto a second screen: as far as the pointer goes.
            (rect(1189, 500, 4400, 2294), rect(1189, 500, 4400, 1231), WMSZ_RIGHT),
        ] {
            let out = held_on_screen(fitted, asked, edge, NON_CLIENT, now, WORK);
            if fitted.bottom <= WORK.bottom + NON_CLIENT.1 {
                assert_eq!((out.left, out.top, out.right, out.bottom), (fitted.left, fitted.top, fitted.right, fitted.bottom));
            } else {
                // Taller than the screen below its top: scaled to end at the screen's bottom, shape kept.
                assert_eq!((out.left, out.top, out.bottom), (1189, 500, WORK.bottom + NON_CLIENT.1));
                assert!((shape(&out) - shape(&fitted)).abs() < 0.003, "{out:?}");
            }
        }
    }

    /// A window that already hangs past the screen keeps what it has: only the fit's own growth is limited.
    #[test]
    fn a_window_past_the_screen_keeps_its_reach() {
        let now = rect(3000, 500, 4302, 1231);
        let fitted = rect(3000, 500, 4286, 1222);
        let out = held_on_screen(fitted, rect(3000, 500, 4286, 1231), WMSZ_RIGHT, NON_CLIENT, now, WORK);
        assert_eq!((out.left, out.top, out.right, out.bottom), (fitted.left, fitted.top, fitted.right, fitted.bottom));
    }
}
