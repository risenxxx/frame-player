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

use std::ffi::c_void;
use std::sync::Mutex;

use serde_json::{json, Value};
use windows::core::{Interface, GUID, HRESULT};
use windows::Win32::Foundation::{HMODULE, LUID};
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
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
}
