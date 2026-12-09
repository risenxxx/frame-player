//! Which of the drivers' own video processors the adapter the picture is drawn on accepts (ROADMAP-v2
//! V2-28): NVIDIA RTX Video Super Resolution, NVIDIA RTX Video HDR and Intel Video Super Resolution, the
//! three vendor extensions mpv's `d3d11vpp` filter sets (`scaling-mode=nvidia`, `nvidia-true-hdr`,
//! `scaling-mode=intel`).
//!
//! The answer is the GPU and its driver, not the viewer's setting: each of them does something only
//! while it is enabled in the vendor's own control panel, and no driver call says whether it is (measured
//! on an RTX 5080: the extension is accepted with S_OK both ways and leaves the pixels as they were; see
//! the V2-28 run's RESULTS.md). It is also not whether Windows has HDR on now, which `hdrStatus` says.
//!
//! How each is asked, on a throw-away D3D11 device on the same adapter with a video processor like the
//! one `d3d11vpp` makes:
//! - The HRESULT alone means nothing: an NVIDIA driver answers S_OK to a Get and a Set of any GUID,
//!   Intel's included. What a Get writes is the answer: a 4-byte `VideoProcessorGetStreamExtension` of
//!   NVIDIA's TrueHDR GUID writes 1 where the driver has RTX Video HDR (Chromium's own check), and the
//!   same on the VSR (PPE) GUID writes 1 on an RTX card with a driver that has VSR; an unknown GUID
//!   leaves 0.
//! - RTX: an NVIDIA adapter (vendor 0x10de) whose name says RTX, the PPE Get answering 1 and the Set
//!   mpv makes accepted. The name is there because what the PPE Get answers on a GTX could not be seen
//!   on this PC: VSR needs the Tensor cores of an RTX card.
//! - RTX HDR: an NVIDIA adapter whose name says RTX and the TrueHDR Get answering 1.
//! - Intel: an Intel adapter (vendor 0x8086) accepting the three Sets mpv makes. Not verified on Intel
//!   hardware (the PC this was written on has none).
//!
//! Asked once per adapter and kept: the answer only changes with a driver update or another adapter.
//! Whether the viewer has them on now is `system_upscalers_active` below, asked anew each time.

use std::ffi::c_void;
use std::sync::Mutex;

use serde_json::{json, Value};
use windows::core::{Interface, GUID, HRESULT};
use windows::Win32::Foundation::{HMODULE, LUID};
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;

const NVIDIA: u32 = 0x10de;
const INTEL: u32 = 0x8086;
/// The GUIDs `vf_d3d11vpp.c` uses (from Chromium's swap_chain_presenter.cc).
const NVIDIA_PPE: GUID = GUID::from_u128(0xd43ce1b3_1f4b_48ac_baee_c3c25375e6f7);
const NVIDIA_TRUE_HDR: GUID = GUID::from_u128(0xfdd62bb4_620b_4fd7_9ab3_1e59d0d544b3);
const INTEL_VPE: GUID = GUID::from_u128(0xedd1d4b9_8659_4cbc_a4d6_9831a2163ac3);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Upscalers {
    pub rtx: bool,
    pub rtx_hdr: bool,
    pub intel: bool,
}

impl Upscalers {
    pub fn to_json(self) -> Value {
        json!({ "rtx": self.rtx, "rtxHdr": self.rtx_hdr, "intel": self.intel })
    }
}

/// The answer per adapter, kept for the process.
static CACHE: Mutex<Option<(LUID, Upscalers)>> = Mutex::new(None);

/// The adapter the picture is drawn on (Skathi's, once playback has its device there), else the
/// system's first, which is the one Skathi takes unless told otherwise. All false when the system
/// does not answer. Not for the render thread: a device is made the first time.
pub fn system_upscalers() -> Upscalers {
    let skathi = *super::SKATHI_ADAPTER.lock().unwrap();
    let Some((luid, adapter)) = (unsafe { adapter(skathi) }) else { return Upscalers::default() };
    let mut cache = CACHE.lock().unwrap();
    if let Some((k, v)) = *cache {
        if k.LowPart == luid.LowPart && k.HighPart == luid.HighPart {
            return v;
        }
    }
    let t = std::time::Instant::now();
    let (v, note) = unsafe { probe(&adapter) }.unwrap_or_else(|e| (Upscalers::default(), e));
    eprintln!("[fpui] system upscalers: {:?} ({note}) in {} ms", v, t.elapsed().as_millis());
    *cache = Some((luid, v));
    v
}

unsafe fn adapter(skathi: Option<LUID>) -> Option<(LUID, IDXGIAdapter1)> {
    let factory: IDXGIFactory4 = CreateDXGIFactory1().ok()?;
    let a: IDXGIAdapter1 = match skathi {
        Some(luid) => factory.EnumAdapterByLuid(luid).ok()?,
        None => factory.EnumAdapters1(0).ok()?,
    };
    let luid = a.GetDesc1().ok()?.AdapterLuid;
    Some((luid, a))
}

/// A 4-byte Get of a stream extension: what the driver writes, 0 if it writes nothing.
unsafe fn get_flag(ctx: &ID3D11VideoContext, vp: &ID3D11VideoProcessor, guid: &GUID) -> u32 {
    let mut v: u32 = 0;
    let hr = HRESULT(ctx.VideoProcessorGetStreamExtension(vp, 0, guid, 4, &mut v as *mut u32 as *mut c_void));
    if hr.is_ok() { v } else { 0 }
}

unsafe fn probe(adapter: &IDXGIAdapter1) -> Result<(Upscalers, String), String> {
    let desc = adapter.GetDesc1().map_err(|e| format!("GetDesc1: {e}"))?;
    let len = desc.Description.iter().position(|&c| c == 0).unwrap_or(desc.Description.len());
    let name = String::from_utf16_lossy(&desc.Description[..len]);
    let vendor = desc.VendorId;
    let rtx_name = name.to_ascii_uppercase().contains("RTX");
    let note = format!("adapter {name}, vendor {vendor:#06x}");
    if vendor != NVIDIA && vendor != INTEL {
        return Ok((Upscalers::default(), note));
    }

    let mut dev = None;
    let levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
    D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_VIDEO_SUPPORT, Some(&levels), D3D11_SDK_VERSION, Some(&mut dev), None, None)
        .map_err(|e| format!("{note}: D3D11CreateDevice: {e}"))?;
    let dev = dev.ok_or_else(|| format!("{note}: no device"))?;
    let vdev: ID3D11VideoDevice = dev.cast().map_err(|e| format!("{note}: no video device: {e}"))?;
    let ctx: ID3D11VideoContext = dev.GetImmediateContext().map_err(|e| format!("{note}: {e}"))?.cast().map_err(|e| format!("{note}: no video context: {e}"))?;
    // The processor d3d11vpp makes for a 720p frame doubled: progressive, enumerator for in -> out, processor 0.
    let content = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
        InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
        InputWidth: 1280,
        InputHeight: 720,
        OutputWidth: 2560,
        OutputHeight: 1440,
        Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        ..Default::default()
    };
    let en = vdev.CreateVideoProcessorEnumerator(&content).map_err(|e| format!("{note}: enumerator: {e}"))?;
    let vp = vdev.CreateVideoProcessor(&en, 0).map_err(|e| format!("{note}: processor: {e}"))?;

    let mut v = Upscalers::default();
    let mut note = note;
    if vendor == NVIDIA {
        let ppe = get_flag(&ctx, &vp, &NVIDIA_PPE);
        let true_hdr = get_flag(&ctx, &vp, &NVIDIA_TRUE_HDR);
        // vf_d3d11vpp's `enable_nvidia_rtx_extension`: { version 1, method 2 (super resolution), enable 1 }.
        let ext: [u32; 3] = [1, 2, 1];
        let set = HRESULT(ctx.VideoProcessorSetStreamExtension(&vp, 0, &NVIDIA_PPE, 12, ext.as_ptr() as *const c_void));
        v.rtx = rtx_name && ppe == 1 && set.is_ok();
        v.rtx_hdr = rtx_name && true_hdr == 1;
        note = format!("{note}, ppe {ppe}, set {:#010x}, true-hdr {true_hdr}", set.0);
    } else {
        // vf_d3d11vpp's `enable_intel_vsr_extension`: version 3, mode pre-processing, scaling VSR.
        #[repr(C)]
        struct Ext {
            function: u32,
            param: *const c_void,
        }
        let (version, mode, vsr): (u32, u32, u32) = (3, 1, 2);
        let a = Ext { function: 0x1, param: &version as *const u32 as *const c_void };
        let b = Ext { function: 0x20, param: &mode as *const u32 as *const c_void };
        let c = Ext { function: 0x37, param: &vsr as *const u32 as *const c_void };
        let size = std::mem::size_of::<Ext>() as u32;
        let ha = HRESULT(ctx.VideoProcessorSetOutputExtension(&vp, &INTEL_VPE, size, &a as *const Ext as *const c_void));
        let hb = HRESULT(ctx.VideoProcessorSetOutputExtension(&vp, &INTEL_VPE, size, &b as *const Ext as *const c_void));
        let hc = HRESULT(ctx.VideoProcessorSetStreamExtension(&vp, 0, &INTEL_VPE, size, &c as *const Ext as *const c_void));
        v.intel = ha.is_ok() && hb.is_ok() && hc.is_ok();
        note = format!("{note}, sets {:#010x} {:#010x} {:#010x}", ha.0, hb.0, hc.0);
    }
    Ok((v, note))
}

// ---- Whether the driver applies them now ----------------------------------------------------------
//
// `system_upscalers` says what the GPU and its driver can do; the viewer turns each feature on or off in
// the NVIDIA App (System > Video > RTX Video Enhancements: "Super Resolution" and "HDR"), and the driver
// takes the extension with S_OK either way. The signal that the feature works is what it does to a
// frame, so this asks the driver the way playback would: a synthetic frame through a throw-away video
// processor on the adapter the picture is drawn on, with the extension and without, and the pixels
// compared (measured on an RTX 5080, driver 610.62, see the V2-28b run's RESULTS.md):
// - VSR: with Super Resolution off the frame through the extension is bit-identical to the plain one;
//   with it on, almost every pixel differs (96 % on the test frame). The driver engages only within a
//   size window (`PROBE_IN`); a windowless background process is answered like any other.
// - RTX Video HDR: SDR white through the TrueHDR extension into a BT.2020/PQ target comes out at the
//   desktop's SDR white with HDR off in the NVIDIA App, a plain gamma curve; with it on the curve is
//   expanded towards the App's peak. The answer is the curve's shape at the top (white over 80 % grey:
//   (1 / 0.8)^2.2 = 1.63 for the plain curve, 3.4 expanded), which holds whatever the desktop's SDR
//   white and the App's peak are. With Windows HDR off the driver does not convert at all: no answer.
// - The driver serves one video at a time: while another processor is playing through VSR (this
//   player's own `d3d11vpp`, in this process or another; other apps' videos not tried), the probe's frame is passed through as if the switch
//   were off; a paused one does not hold it. So a frame left alone is only "off" when the switch also
//   reads off (`switches`, the values the NVIDIA App writes for the driver); with the switch on it is
//   "on, busy with another video", which for the viewer is on.
//
// A switch flipped in the App reaches a processor made after it (seen on the next call, under 2 s), so
// nothing is kept: each call makes its own device and processors. A call costs ~0.1-0.15 s with the
// features off, ~0.2-0.4 s with them on (VSR's model loads per processor); it is for when a mode is
// chosen or the picture menu opens, never per frame, never on the render thread.

/// What the driver does now: `None` where it could not be told (not an NVIDIA RTX adapter, the driver
/// without the feature, an error).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Active {
    pub rtx: Option<bool>,
    pub rtx_hdr: Option<bool>,
}

/// The test frame's size and the size it is scaled to: a doubling like playback's, as small as the
/// driver still engages on (measured, `active_engages_on_sizes`): VSR takes an input from about 310 to
/// 1440 lines high and up to 2560 wide, and never a downscale; RTX Video HDR an output 360 lines high
/// or more. Below those the driver passes the frame through as if the switch were off.
pub const PROBE_IN: (u32, u32) = (640, 360);
pub const PROBE_OUT: (u32, u32) = (1280, 720);

/// What one probe measured, for the stderr line and the tests.
#[derive(Clone, Copy, Debug, Default)]
pub struct Reading {
    /// Share of output pixels that differ with VSR from without (0..1).
    pub vsr_differ: f64,
    /// RTX Video HDR: nits out for SDR white in, and for 80 % grey in.
    pub white_nits: f64,
    pub grey_nits: f64,
    pub ms: f64,
}

/// The answer from a reading. Pure, so the thresholds are tested.
pub fn verdict(r: &Reading, vsr_known: bool, hdr_known: bool) -> Active {
    // A sharpened frame differs in almost every pixel (96 % measured, 0 with the switch off); 1 % is
    // far from both states.
    let rtx = vsr_known.then_some(r.vsr_differ > 0.01);
    // Plain curve 1.63, expanded 3.4 at the App's default (peak 650, middle grey 50); 2.2 is between with
    // room both ways. Not an answer: a white that did not come out (0), or one far above any peak the App
    // offers (1000 nits), which is the SDR code passed into the PQ target unconverted. The driver does that
    // whenever Windows HDR is off, with the switch on or off: RTX Video HDR cannot act then, nor be asked.
    let converted = r.white_nits > 1.0 && r.grey_nits > 0.1 && r.white_nits < 2000.0;
    let rtx_hdr = (hdr_known && converted).then(|| r.white_nits / r.grey_nits > 2.2);
    Active { rtx, rtx_hdr }
}

/// The NVIDIA App's settings as it leaves them for the driver: DWORDs under the adapter's key in the
/// display class (`HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-…}\NNNN`, readable without
/// elevation): `_User_Global_VAL_SuperResolution` (0 off, 1-4 a quality, 5 Auto),
/// `_User_Global_VAL_TrueHDR` (0 or 1) and `_User_Global_VAL_TrueHDR_P`, the peak in nits RTX Video HDR
/// converts to (the App's "Peak brightness", 650 by default); absent until the App first sets them,
/// which is the default: off, and the default peak. Not the truth on its own (the App's private format,
/// which the next App may change): the switches only tell "off" from "busy" (`combine`), and the peak
/// only labels the converted picture for mpv.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Switches {
    pub vsr: bool,
    pub hdr: bool,
    /// `None` when the App has not written one, or what it wrote is not a peak (`hdr_peak`).
    pub hdr_peak: Option<u32>,
}

/// The App's peak as a brightness mpv can be told, or `None`: its slider stays within a few hundred
/// and a few thousand nits, and a value outside 100-10000 is not a peak worth labelling a picture with.
pub fn hdr_peak(raw: Option<u32>) -> Option<u32> {
    raw.filter(|p| (100..=10_000).contains(p))
}

/// The settings under the adapter's key: the one whose `MatchingDeviceId` names the vendor and device
/// and whose `DriverDesc` is the adapter's name. `None` when no key matches.
pub fn switches(vendor: u32, device: u32, name: &str) -> Option<Switches> {
    let class = windows_registry::LOCAL_MACHINE.open(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}").ok()?;
    let id = format!("ven_{vendor:04x}&dev_{device:04x}");
    for sub in class.keys().ok()? {
        if sub.len() != 4 || !sub.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(k) = class.open(&sub) else { continue };
        let matches = k.get_string("MatchingDeviceId").is_ok_and(|m| m.to_ascii_lowercase().contains(&id)) && k.get_string("DriverDesc").is_ok_and(|d| d == name);
        if matches {
            return Some(Switches {
                vsr: k.get_u32("_User_Global_VAL_SuperResolution").unwrap_or(0) != 0,
                hdr: k.get_u32("_User_Global_VAL_TrueHDR").unwrap_or(0) != 0,
                hdr_peak: hdr_peak(k.get_u32("_User_Global_VAL_TrueHDR_P").ok()),
            });
        }
    }
    None
}

/// The probe's answer with the switches: a frame the driver changed is on; one it left alone is off,
/// unless the switch reads on, which is the driver busy with another video (on for the viewer). An
/// unreadable switch leaves the probe's answer; a feature the probe could not ask stays unknown.
pub fn combine(probe: Active, switches: Option<(bool, bool)>) -> Active {
    let one = |p: Option<bool>, s: Option<bool>| match p {
        Some(false) if s == Some(true) => Some(true),
        p => p,
    };
    Active { rtx: one(probe.rtx, switches.map(|s| s.0)), rtx_hdr: one(probe.rtx_hdr, switches.map(|s| s.1)) }
}

/// Serialises the calls: two at once would only measure each other.
static ACTIVE_LOCK: Mutex<()> = Mutex::new(());

/// What `system_upscalers_active` answers: what the driver does now, and the peak RTX Video HDR
/// converts to. mpv's filter does not know that peak and labels the converted picture 1000 nits
/// whatever it is, so the page labels it again (`@fpvppmax`, upscale-plan.ts).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Now {
    pub active: Active,
    pub hdr_peak: Option<u32>,
}

impl Now {
    pub fn to_json(self) -> Value {
        json!({ "rtx": self.active.rtx, "rtxHdr": self.active.rtx_hdr, "rtxHdrPeak": self.hdr_peak })
    }
}

/// Whether the driver applies RTX Video Super Resolution and RTX Video HDR now, on the adapter the
/// picture is drawn on, and the peak it converts to. Never cached (the viewer may flip the switch, or
/// move the slider, while the player runs).
pub fn system_upscalers_active() -> Now {
    let _one = ACTIVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let skathi = *super::SKATHI_ADAPTER.lock().unwrap();
    let Some((_, adapter)) = (unsafe { adapter(skathi) }) else { return Now::default() };
    let sw = unsafe { adapter.GetDesc1() }.ok().and_then(|d| {
        let len = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
        switches(d.VendorId, d.DeviceId, &String::from_utf16_lossy(&d.Description[..len]))
    });
    let hdr_peak = sw.and_then(|s| s.hdr_peak);
    match unsafe { measure_active(&adapter, PROBE_IN, PROBE_OUT) } {
        Ok((probe, r, note)) => {
            let a = combine(probe, sw.map(|s| (s.vsr, s.hdr)));
            eprintln!(
                "[fpui] system upscalers active: {a:?} (probe {probe:?}, switches {sw:?}; vsr differ {:.1} %, white {:.0} nits, grey80 {:.0} nits; {note}) in {:.0} ms",
                r.vsr_differ * 100.0,
                r.white_nits,
                r.grey_nits,
                r.ms
            );
            Now { active: a, hdr_peak }
        }
        Err(e) => {
            eprintln!("[fpui] system upscalers active: unknown ({e}); switches {sw:?}");
            Now { active: Active::default(), hdr_peak }
        }
    }
}

/// The synthetic NV12 (studio range) test frame: a soft gradient with hard-edged blocks, thin lines and
/// a coloured patch, the kind of edges VSR sharpens.
pub fn test_frame(w: u32, h: u32) -> Vec<u8> {
    let (w, h) = (w as usize, h as usize);
    let mut f = vec![128u8; w * h * 3 / 2];
    for y in 0..h {
        for x in 0..w {
            let g = 0.25 + 0.5 * (x + y) as f64 / (w + h) as f64;
            let block = (x / 16 + y / 12) % 3 == 0 && (x % 16) < 11 && (y % 12) < 8;
            let line = x % 23 == 0 || y % 19 == 0;
            let v = if line { 0.95 } else if block { 0.08 } else { g };
            f[y * w + x] = (16.0 + 219.0 * v).round() as u8;
        }
    }
    let c = &mut f[w * h..];
    for y in 0..h / 2 {
        for x in 0..w / 2 {
            if x < w / 6 && y < h / 6 {
                c[y * w + 2 * x] = 90; // Cb
                c[y * w + 2 * x + 1] = 200; // Cr: a red patch
            }
        }
    }
    f
}

/// The TrueHDR frame: left half SDR white (235), right half 80 % grey.
pub fn white_grey_frame(w: u32, h: u32) -> Vec<u8> {
    let (w, h) = (w as usize, h as usize);
    let mut f = vec![128u8; w * h * 3 / 2];
    for y in 0..h {
        for x in 0..w {
            f[y * w + x] = if x < w / 2 { 235 } else { (16.0f64 + 219.0 * 0.8).round() as u8 };
        }
    }
    f
}

/// SMPTE ST 2084: a 0..1 code value to nits.
pub fn pq_nits(e: f64) -> f64 {
    let (m1, m2, c1, c2, c3) = (0.1593017578125, 78.84375, 0.8359375, 18.8515625, 18.6875);
    let p = e.max(0.0).powf(1.0 / m2);
    10000.0 * ((p - c1).max(0.0) / (c2 - c3 * p)).powf(1.0 / m1)
}

struct Vp {
    dev: ID3D11Device,
    ctx: ID3D11DeviceContext,
    vdev: ID3D11VideoDevice,
    vctx: ID3D11VideoContext,
    vctx1: ID3D11VideoContext1,
    en: ID3D11VideoProcessorEnumerator,
    input: ID3D11VideoProcessorInputView,
}

impl Vp {
    unsafe fn new(dev: &ID3D11Device, frame: &[u8], inp: (u32, u32), out: (u32, u32)) -> Result<Vp, String> {
        let ctx = dev.GetImmediateContext().map_err(|e| format!("context: {e}"))?;
        let vdev: ID3D11VideoDevice = dev.cast().map_err(|e| format!("no video device: {e}"))?;
        let vctx: ID3D11VideoContext = ctx.cast().map_err(|e| format!("no video context: {e}"))?;
        let vctx1: ID3D11VideoContext1 = ctx.cast().map_err(|e| format!("no video context 1: {e}"))?;
        let content = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: DXGI_RATIONAL { Numerator: 24000, Denominator: 1001 },
            InputWidth: inp.0,
            InputHeight: inp.1,
            OutputFrameRate: DXGI_RATIONAL { Numerator: 24000, Denominator: 1001 },
            OutputWidth: out.0,
            OutputHeight: out.1,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        let en = vdev.CreateVideoProcessorEnumerator(&content).map_err(|e| format!("enumerator: {e}"))?;
        let desc = D3D11_TEXTURE2D_DESC {
            Width: inp.0,
            Height: inp.1,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_NV12,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_DECODER.0 as u32,
            ..Default::default()
        };
        let init = D3D11_SUBRESOURCE_DATA { pSysMem: frame.as_ptr() as *const c_void, SysMemPitch: inp.0, SysMemSlicePitch: 0 };
        let mut tex = None;
        dev.CreateTexture2D(&desc, Some(&init), Some(&mut tex)).map_err(|e| format!("input texture: {e}"))?;
        let tex = tex.ok_or("no input texture")?;
        let ivd = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
            FourCC: 0,
            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
            Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
        };
        let mut input = None;
        vdev.CreateVideoProcessorInputView(&tex, &en, &ivd, Some(&mut input)).map_err(|e| format!("input view: {e}"))?;
        let input = input.ok_or("no input view")?;
        Ok(Vp { dev: dev.clone(), ctx, vdev, vctx, vctx1, en, input })
    }

    /// One processor, one blit of the test frame into a new `format` target, read back as rows of u32.
    /// `ext` sets a stream extension and returns the driver's HRESULT; a refused one is an error, not a
    /// blit without it (which would read as the feature leaving the frame alone).
    unsafe fn blit(&self, inp: (u32, u32), out: (u32, u32), format: DXGI_FORMAT, hdr_out: bool, ext: &dyn Fn(&ID3D11VideoContext, &ID3D11VideoProcessor) -> i32) -> Result<Vec<u32>, String> {
        let vp = self.vdev.CreateVideoProcessor(&self.en, 0).map_err(|e| format!("processor: {e}"))?;
        let src = windows::Win32::Foundation::RECT { left: 0, top: 0, right: inp.0 as i32, bottom: inp.1 as i32 };
        let dst = windows::Win32::Foundation::RECT { left: 0, top: 0, right: out.0 as i32, bottom: out.1 as i32 };
        self.vctx.VideoProcessorSetStreamSourceRect(&vp, 0, true, Some(&src));
        self.vctx.VideoProcessorSetStreamDestRect(&vp, 0, true, Some(&dst));
        self.vctx.VideoProcessorSetOutputTargetRect(&vp, true, Some(&dst));
        self.vctx.VideoProcessorSetStreamAutoProcessingMode(&vp, 0, false);
        self.vctx.VideoProcessorSetStreamFrameFormat(&vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
        self.vctx1.VideoProcessorSetStreamColorSpace1(&vp, 0, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
        self.vctx1.VideoProcessorSetOutputColorSpace1(&vp, if hdr_out { DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020 } else { DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709 });
        let set = HRESULT(ext(&self.vctx, &vp));
        if set.is_err() {
            return Err(format!("extension refused: {set}"));
        }

        let mut desc = D3D11_TEXTURE2D_DESC {
            Width: out.0,
            Height: out.1,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            ..Default::default()
        };
        let mut target = None;
        self.dev.CreateTexture2D(&desc, None, Some(&mut target)).map_err(|e| format!("target: {e}"))?;
        let target = target.ok_or("no target")?;
        let ovd = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
            ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
            Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
        };
        let mut ov = None;
        self.vdev.CreateVideoProcessorOutputView(&target, &self.en, &ovd, Some(&mut ov)).map_err(|e| format!("output view: {e}"))?;
        let ov = ov.ok_or("no output view")?;
        let stream = D3D11_VIDEO_PROCESSOR_STREAM {
            Enable: true.into(),
            pInputSurface: std::mem::ManuallyDrop::new(Some(self.input.clone())),
            ..Default::default()
        };
        let streams = [stream];
        let r = self.vctx.VideoProcessorBlt(&vp, &ov, 0, &streams);
        let [mut stream] = streams;
        std::mem::ManuallyDrop::drop(&mut stream.pInputSurface);
        r.map_err(|e| format!("blit: {e}"))?;

        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        let mut staging = None;
        self.dev.CreateTexture2D(&desc, None, Some(&mut staging)).map_err(|e| format!("staging: {e}"))?;
        let staging = staging.ok_or("no staging")?;
        self.ctx.CopyResource(&staging, &target);
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        self.ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(|e| format!("map: {e}"))?;
        let mut px = Vec::with_capacity((out.0 * out.1) as usize);
        for y in 0..out.1 as usize {
            let row = std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize) as *const u32, out.0 as usize);
            px.extend_from_slice(row);
        }
        self.ctx.Unmap(&staging, 0);
        Ok(px)
    }
}

/// Measures both features on `adapter` with an `inp` test frame scaled to `out`.
pub unsafe fn measure_active(adapter: &IDXGIAdapter1, inp: (u32, u32), out: (u32, u32)) -> Result<(Active, Reading, String), String> {
    let t = std::time::Instant::now();
    let desc = adapter.GetDesc1().map_err(|e| format!("GetDesc1: {e}"))?;
    let len = desc.Description.iter().position(|&c| c == 0).unwrap_or(desc.Description.len());
    let name = String::from_utf16_lossy(&desc.Description[..len]);
    if desc.VendorId != NVIDIA || !name.to_ascii_uppercase().contains("RTX") {
        return Ok((Active::default(), Reading::default(), format!("adapter {name}: not NVIDIA RTX")));
    }
    let mut dev = None;
    let levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
    D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT, Some(&levels), D3D11_SDK_VERSION, Some(&mut dev), None, None)
        .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
    let dev = dev.ok_or("no device")?;
    let mut r = Reading::default();
    let mut note = String::new();

    // VSR: the same frame through a plain processor and one with the extension, 8-bit BGRA out (the
    // format it engages in; a 10-bit RGB target makes the driver write PQ, see RESULTS.md).
    let vp = Vp::new(&dev, &test_frame(inp.0, inp.1), inp, out)?;
    let probe = vp.vdev.CreateVideoProcessor(&vp.en, 0).map_err(|e| format!("processor: {e}"))?;
    let vsr_known = get_flag(&vp.vctx, &probe, &NVIDIA_PPE) == 1;
    let hdr_known = get_flag(&vp.vctx, &probe, &NVIDIA_TRUE_HDR) == 1;
    // Each feature is measured on its own: one that fails (an error, or the driver refusing the
    // extension) is unknown, and the other keeps its answer.
    let vsr = vsr_known.then(|| -> Result<f64, String> {
        let plain = vp.blit(inp, out, DXGI_FORMAT_B8G8R8A8_UNORM, false, &|_, _| 0)?;
        let vsr = vp.blit(inp, out, DXGI_FORMAT_B8G8R8A8_UNORM, false, &|c, p| {
            let ext: [u32; 3] = [1, 2, 1];
            c.VideoProcessorSetStreamExtension(p, 0, &NVIDIA_PPE, 12, ext.as_ptr() as *const c_void)
        })?;
        Ok(plain.iter().zip(&vsr).filter(|(a, b)| a != b).count() as f64 / plain.len().max(1) as f64)
    });
    match &vsr {
        Some(Ok(d)) => r.vsr_differ = *d,
        Some(Err(e)) => note += &format!("; vsr unknown: {e}"),
        None => {}
    }

    // RTX Video HDR: white and 80 % grey into a BT.2020/PQ 10-bit target, as d3d11vpp sets it.
    let hdr = hdr_known.then(|| -> Result<(f64, f64), String> {
        let vp = Vp::new(&dev, &white_grey_frame(inp.0, inp.1), inp, out)?;
        let px = vp.blit(inp, out, DXGI_FORMAT_R10G10B10A2_UNORM, true, &|c, p| {
            // vf_d3d11vpp's `enable_nvidia_true_hdr`: { version 4, method 3, enable 1 }.
            let ext: [u32; 3] = [4, 3, 1];
            c.VideoProcessorSetStreamExtension(p, 0, &NVIDIA_TRUE_HDR, 12, ext.as_ptr() as *const c_void)
        })?;
        let at = |x: u32| {
            let v = px[(out.1 / 2 * out.0 + x) as usize];
            pq_nits(((v >> 10) & 1023) as f64 / 1023.0) // green: the channel a grey has most of in nits
        };
        Ok((at(out.0 / 4), at(out.0 * 3 / 4)))
    });
    match &hdr {
        Some(Ok((w, g))) => (r.white_nits, r.grey_nits) = (*w, *g),
        Some(Err(e)) => note += &format!("; true-hdr unknown: {e}"),
        None => {}
    }
    r.ms = t.elapsed().as_secs_f64() * 1000.0;
    let a = verdict(&r, measured(&vsr), measured(&hdr));
    Ok((a, r, format!("adapter {name}, ppe {}, true-hdr {}{note}", vsr_known as u8, hdr_known as u8)))
}

/// Whether a feature was measured: asked (the driver has it) and answered (no error, extension accepted).
fn measured<T>(m: &Option<Result<T, String>>) -> bool {
    matches!(m, Some(Ok(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs on whatever adapter the machine has (a CI runner's is Microsoft's software adapter: all
    /// false). An answer for a vendor the adapter is not is a bug; the line it prints is the answer.
    #[test]
    fn answers_for_the_adapter() {
        let (_, a) = unsafe { adapter(None) }.expect("an adapter");
        let vendor = unsafe { a.GetDesc1() }.unwrap().VendorId;
        let v = system_upscalers();
        assert!(vendor == NVIDIA || (!v.rtx && !v.rtx_hdr), "{v:?} on vendor {vendor:#06x}");
        assert!(vendor == INTEL || !v.intel, "{v:?} on vendor {vendor:#06x}");
        // Kept: the second call is the cache's.
        assert_eq!(system_upscalers(), v);
    }

    #[test]
    fn pq_curve() {
        assert!(pq_nits(0.0) < 0.01);
        assert!((pq_nits(1.0) - 10000.0).abs() < 1.0);
        // 100 nits is PQ 0.508; 1000 nits is 0.752.
        assert!((pq_nits(0.508) - 100.0).abs() < 2.0, "{}", pq_nits(0.508));
        assert!((pq_nits(0.752) - 1000.0).abs() < 15.0, "{}", pq_nits(0.752));
    }

    #[test]
    fn verdict_thresholds() {
        let r = |vsr_differ, white_nits, grey_nits| Reading { vsr_differ, white_nits, grey_nits, ms: 0.0 };
        // Measured: switch off (bit-identical frame; plain gamma: 237.7 / 145.9 nits).
        assert_eq!(verdict(&r(0.0, 237.7, 145.9), true, true), Active { rtx: Some(false), rtx_hdr: Some(false) });
        // Measured: switch on (most pixels differ; expanded: 625.9 / 186.5 nits).
        assert_eq!(verdict(&r(0.85, 625.9, 186.5), true, true), Active { rtx: Some(true), rtx_hdr: Some(true) });
        // The plain curve stays plain at any SDR white the desktop may have (80..480 nits).
        for white in [80.0, 240.0, 480.0] {
            assert_eq!(verdict(&r(0.0, white, white * 0.8f64.powf(2.2)), true, true).rtx_hdr, Some(false));
        }
        // Not supported by the driver, or nothing came out: not known.
        assert_eq!(verdict(&r(0.5, 600.0, 100.0), false, false), Active { rtx: None, rtx_hdr: None });
        assert_eq!(verdict(&r(0.0, 0.0, 0.0), true, true).rtx_hdr, None);
        // Measured with Windows HDR off: the code passed through, white reads as PQ's top.
        assert_eq!(verdict(&r(0.963, 10000.0, 1535.8), true, true), Active { rtx: Some(true), rtx_hdr: None });
    }

    #[test]
    fn busy_is_on_when_the_switch_is() {
        let p = |rtx, rtx_hdr| Active { rtx, rtx_hdr };
        // Changed frames: on, whatever the switch reads.
        assert_eq!(combine(p(Some(true), Some(true)), Some((false, false))), p(Some(true), Some(true)));
        // Left alone with the switch off: off. With it on: another video holds the processor.
        assert_eq!(combine(p(Some(false), Some(false)), Some((false, false))), p(Some(false), Some(false)));
        assert_eq!(combine(p(Some(false), Some(false)), Some((true, true))), p(Some(true), Some(true)));
        assert_eq!(combine(p(Some(false), Some(false)), Some((true, false))), p(Some(true), Some(false)));
        // No switch to read: the probe's answer. Not asked (Windows HDR off): unknown either way.
        assert_eq!(combine(p(Some(false), Some(false)), None), p(Some(false), Some(false)));
        assert_eq!(combine(p(Some(true), None), Some((true, true))), p(Some(true), None));
    }

    /// A feature whose measurement failed, or whose extension the driver refused, is unknown, even with
    /// its switch on; the other feature keeps its own answer and its busy rule.
    #[test]
    fn a_failed_feature_is_unknown_alone() {
        let failed: Option<Result<f64, String>> = Some(Err("extension refused".into()));
        let ok: Option<Result<f64, String>> = Some(Ok(0.0));
        let not_asked: Option<Result<f64, String>> = None;
        assert!(!measured(&failed) && measured(&ok) && !measured(&not_asked));
        let r = Reading { vsr_differ: 0.0, white_nits: 237.7, grey_nits: 145.9, ms: 0.0 };
        // VSR left the frame alone, HDR failed: VSR off with its switch off, on (busy) with it on.
        let a = verdict(&r, measured(&ok), measured(&failed));
        assert_eq!(a, Active { rtx: Some(false), rtx_hdr: None });
        assert_eq!(combine(a, Some((false, true))), Active { rtx: Some(false), rtx_hdr: None });
        assert_eq!(combine(a, Some((true, true))), Active { rtx: Some(true), rtx_hdr: None });
        // VSR refused, HDR measured plain: VSR unknown although its switch is on, HDR off.
        let a = verdict(&r, measured(&failed), measured(&ok));
        assert_eq!(a, Active { rtx: None, rtx_hdr: Some(false) });
        assert_eq!(combine(a, Some((true, false))), Active { rtx: None, rtx_hdr: Some(false) });
    }

    /// The switches of the machine's first adapter: none on a runner without an NVIDIA driver, a pair here.
    #[test]
    fn switches_read() {
        let (_, a) = unsafe { adapter(None) }.expect("an adapter");
        let d = unsafe { a.GetDesc1() }.unwrap();
        let len = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
        let sw = switches(d.VendorId, d.DeviceId, &String::from_utf16_lossy(&d.Description[..len]));
        println!("switches {sw:?}");
        assert!(d.VendorId == NVIDIA || sw.is_none() || sw.is_some_and(|s| !s.vsr && !s.hdr));
    }

    /// The App's peak is passed on as it is within any brightness a display has, and nothing else is.
    #[test]
    fn hdr_peak_is_a_brightness() {
        assert_eq!(hdr_peak(Some(650)), Some(650));
        assert_eq!(hdr_peak(Some(1000)), Some(1000));
        assert_eq!(hdr_peak(Some(400)), Some(400));
        assert_eq!(hdr_peak(None), None);
        assert_eq!(hdr_peak(Some(0)), None);
        assert_eq!(hdr_peak(Some(50)), None);
        assert_eq!(hdr_peak(Some(0x8000_0001)), None);
        let now = Now { active: Active { rtx: Some(true), rtx_hdr: Some(false) }, hdr_peak: Some(650) };
        assert_eq!(now.to_json(), json!({ "rtx": true, "rtxHdr": false, "rtxHdrPeak": 650 }));
        assert_eq!(Now::default().to_json(), json!({ "rtx": null, "rtxHdr": null, "rtxHdrPeak": null }));
    }

    #[test]
    fn frames_are_nv12() {
        let f = test_frame(PROBE_IN.0, PROBE_IN.1);
        assert_eq!(f.len(), (PROBE_IN.0 * PROBE_IN.1 * 3 / 2) as usize);
        assert!(f[..(PROBE_IN.0 * PROBE_IN.1) as usize].iter().all(|&y| (16..=235).contains(&y)));
        let g = white_grey_frame(8, 2);
        assert_eq!(&g[..8], &[235, 235, 235, 235, 191, 191, 191, 191]);
    }

    /// On the machine's first adapter, prints what the probe measures (FP_ACTIVE_RUNS times, default 3)
    /// and, with FP_EXPECT=on|off, asserts both answers. `cargo test active_now -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn active_now() {
        let (_, a) = unsafe { adapter(None) }.expect("an adapter");
        let runs: usize = std::env::var("FP_ACTIVE_RUNS").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
        let expect = std::env::var("FP_EXPECT").ok();
        for i in 0..runs {
            let (probe, r, note) = unsafe { measure_active(&a, PROBE_IN, PROBE_OUT) }.expect("a reading");
            let d = unsafe { a.GetDesc1() }.unwrap();
            let len = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
            let sw = switches(d.VendorId, d.DeviceId, &String::from_utf16_lossy(&d.Description[..len]));
            let v = combine(probe, sw.map(|s| (s.vsr, s.hdr)));
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() % 86400.0);
            println!("run {i} at {now:.1} s UTC: {v:?} (probe {probe:?}, switches {sw:?}) vsr differ {:.2} %, white {:.1} nits, grey80 {:.1} nits, {:.0} ms ({note})", r.vsr_differ * 100.0, r.white_nits, r.grey_nits, r.ms);
            if let Some(e) = &expect {
                let on = e == "on";
                assert_eq!(v, Active { rtx: Some(on), rtx_hdr: Some(on) });
            }
            if let Ok(ms) = std::env::var("FP_ACTIVE_EVERY_MS") {
                std::thread::sleep(std::time::Duration::from_millis(ms.parse().unwrap_or(1000)));
            }
        }
    }

    /// Which test sizes the driver engages on: `cargo test active_engages_on_sizes -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn active_engages_on_sizes() {
        let (_, a) = unsafe { adapter(None) }.expect("an adapter");
        // FP_SIZES="640x360>1280x720,…" replaces the list.
        type Sizes = Vec<((u32, u32), (u32, u32))>;
        let env: Option<Sizes> = std::env::var("FP_SIZES").ok().map(|v| {
            let wh = |t: &str| t.split_once('x').map(|(w, h)| (w.parse().unwrap(), h.parse().unwrap())).unwrap();
            v.split(',').map(|c| c.split_once('>').map(|(i, o)| (wh(i), wh(o))).unwrap()).collect()
        });
        let list = env.unwrap_or_else(|| vec![((64, 36), (128, 72)), ((128, 72), (256, 144)), ((160, 90), (320, 180)), ((320, 180), (320, 180)), ((320, 180), (640, 360)), ((320, 180), (1440, 810)), ((640, 360), (1280, 720)), ((1280, 720), (2560, 1440)), ((1920, 1080), (3840, 2160)), ((2560, 1440), (3840, 2160)), ((3840, 2160), (3840, 2160))]);
        for (inp, out) in list {
            match unsafe { measure_active(&a, inp, out) } {
                Ok((v, r, _)) => println!("{inp:?} -> {out:?}: {v:?} vsr differ {:.2} %, white {:.1} grey80 {:.1} nits, {:.0} ms", r.vsr_differ * 100.0, r.white_nits, r.grey_nits, r.ms),
                Err(e) => println!("{inp:?} -> {out:?}: error {e}"),
            }
        }
    }

    /// The driver serves one video at a time: a thread here blits VSR at 24 fps (a playing video in this
    /// same process) while the probe asks, then stops. `cargo test active_while_busy -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn active_while_busy() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let mut player = Some(std::thread::spawn(move || unsafe {
            let (_, a) = adapter(None).unwrap();
            let mut dev = None;
            D3D11CreateDevice(&a, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, None).unwrap();
            let dev = dev.unwrap();
            let (inp, out) = ((1280, 720), (2560, 1440));
            let vp = Vp::new(&dev, &test_frame(inp.0, inp.1), inp, out).unwrap();
            let mut n = 0;
            while !s.load(Ordering::Relaxed) {
                vp.blit(inp, out, DXGI_FORMAT_B8G8R8A8_UNORM, false, &|c, p| {
                    let ext: [u32; 3] = [1, 2, 1];
                    c.VideoProcessorSetStreamExtension(p, 0, &NVIDIA_PPE, 12, ext.as_ptr() as *const c_void)
                })
                .unwrap();
                n += 1;
                std::thread::sleep(std::time::Duration::from_millis(41));
            }
            n
        }));
        let (_, a) = unsafe { adapter(None) }.unwrap();
        for (i, wait) in [1500u64, 1500, 1500, 0].into_iter().enumerate() {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            if i == 3 {
                stop.store(true, Ordering::Relaxed);
                println!("player thread stopped after {} frames", player.take().unwrap().join().unwrap());
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            let (probe, r, _) = unsafe { measure_active(&a, PROBE_IN, PROBE_OUT) }.unwrap();
            println!("{} probe {probe:?}: vsr differ {:.1} %, white {:.0} nits", if i < 3 { "while playing:" } else { "after:" }, r.vsr_differ * 100.0, r.white_nits);
        }
    }
}
