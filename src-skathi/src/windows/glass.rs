//! Prototype (`glass-proto`): a glass control bar over the `sklayer` video, `FPUI_GLASS=native`.
//!
//! The page draws the bar as a rounded translucent panel and puts `<sk-layer name="glass">` in it (the stub
//! inserts it, `tauri-stub.ts` `glassLayer`). That element paints nothing; Skathi tells `GlassLayer` where its
//! box is (device pixels of the window), its corner radii and its own opacity. The render thread, after mpv has
//! drawn a frame into the swap chain's back buffer and before it is presented, blurs that frame's region under
//! the box into the same back buffer (`GlassPass`): a copy of the region and a margin, a 4x box downscale, a
//! separable Gaussian there, and a rounded-rect composite back at full size with the layer's opacity. The blurred
//! part is therefore in the very frame it was blurred from. On an HDR10 chain the composite tone-maps what is
//! past SDR white (PQ decode, a soft knee to SDR white, encode), so highlights do not glow through the panel.
//!
//! `FPUI_GLASS=dcomp` would be DirectComposition's own Gaussian blur on a second visual of the chain; it needs an
//! `IDCompositionDevice3`, which a device made with `DCompositionCreateDevice` (Skathi's) does not give: `probe_dcomp`
//! logs what the device answers.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use windows::core::{Interface, PCSTR};
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionDevice2, IDCompositionDevice3};
use windows::Win32::Graphics::Dxgi::Common::*;

/// `FPUI_GLASS`: `css` (the page's own), `native`, `dcomp`, `slang` (backdrop.rs); anything else is off.
/// glass4 test build: unset means `slang` (the liquid-plus bar); `FPUI_GLASS=off` (or empty) turns it off.
pub fn mode() -> String {
    match std::env::var("FPUI_GLASS") {
        Ok(v) if v == "off" => String::new(),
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

pub fn native_on() -> bool {
    matches!(mode().as_str(), "native" | "dcomp")
}

/// The glass box as Skathi last placed it: window device pixels, corner radius, the element's own opacity.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Place {
    pub bounds: [f32; 4],
    pub radius: f32,
    pub opacity: f32,
}

pub static PLACE: Mutex<Option<Place>> = Mutex::new(None);
/// Set by `GlassLayer::place` when the box or its opacity changed: the render thread draws the frame again.
pub static DIRTY: AtomicBool = AtomicBool::new(false);
static PROBED: AtomicBool = AtomicBool::new(false);

pub struct GlassLayer {
    pub kick: fn(),
    places: u32,
}

impl GlassLayer {
    pub fn new(kick: fn()) -> Self {
        Self { kick, places: 0 }
    }
}

impl skathi::Layer for GlassLayer {
    fn attach(&mut self, host: &skathi::LayerHost) {
        if let Some(c) = host.composition {
            if !PROBED.swap(true, Ordering::Relaxed) {
                unsafe { probe_dcomp(c.device.as_ptr()) };
            }
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        let next = placement
            .map(|p| Place { bounds: p.bounds, radius: p.radii[0], opacity: p.opacity })
            .filter(|g| g.opacity > 0.002 && g.bounds[2] >= 2.0 && g.bounds[3] >= 2.0);
        let mut cur = PLACE.lock().unwrap();
        if *cur != next {
            self.places += 1;
            if self.places <= 4 || (cur.is_none() != next.is_none()) {
                eprintln!("[frameplayer glass] place {}: {next:?}", self.places);
            }
            *cur = next;
            drop(cur);
            DIRTY.store(true, Ordering::Relaxed);
            (self.kick)();
        }
    }
}

/// What Skathi's composition device answers for the interfaces DirectComposition's effects need.
unsafe fn probe_dcomp(raw: *mut std::ffi::c_void) {
    let Some(dev) = IDCompositionDevice::from_raw_borrowed(&raw) else { return };
    let d2 = dev.cast::<IDCompositionDevice2>();
    let d3 = dev.cast::<IDCompositionDevice3>();
    eprintln!(
        "[frameplayer glass] Skathi's composition device: IDCompositionDevice2 {}, IDCompositionDevice3 {} (effects such as IDCompositionGaussianBlurEffect need the latter)",
        d2.as_ref().map_or_else(|e| format!("no ({e})"), |_| "yes".into()),
        d3.as_ref().map_or_else(|e| format!("no ({e})"), |_| "yes".into()),
    );
}

const HLSL: &str = r"
cbuffer C : register(b0) {
    float4 rect;   // the glass in target px: x, y, w, h
    float4 target; // target w, h, 1/w, 1/h
    float4 src;    // the copied region in target px: x, y, w, h
    float4 p;      // radius, opacity, hdr (1: PQ), SDR white in nits
    float4 q;      // small texture w, h; blur direction x, y (small texels)
    float4 r;      // copy texture w, h; downscale factor
    float4 u;      // the copied region's w, h; the small textures' used w, h
};
Texture2D tex : register(t0);
SamplerState lin : register(s0);
struct V { float4 pos : SV_Position; };
V vs_full(uint id : SV_VertexID) {
    float2 uv = float2((id << 1) & 2, id & 2);
    V o; o.pos = float4(uv * float2(2, -2) + float2(-1, 1), 0, 1); return o;
}
V vs_rect(uint id : SV_VertexID) {
    float2 c = float2(id & 1, id >> 1);
    float2 px = rect.xy + c * rect.zw;
    V o; o.pos = float4(px * target.zw * float2(2, -2) + float2(-1, 1), 0, 1); return o;
}
// 4x4 box: four bilinear taps, each the mean of 2x2.
float4 ps_down(V i) : SV_Target {
    float2 o = floor(i.pos.xy) * r.z;
    float2 inv = 1.0 / r.xy;
    float2 hi = u.xy - 1.0;
    float4 s = tex.SampleLevel(lin, min(o + float2(1, 1), hi) * inv, 0) + tex.SampleLevel(lin, min(o + float2(3, 1), hi) * inv, 0)
             + tex.SampleLevel(lin, min(o + float2(1, 3), hi) * inv, 0) + tex.SampleLevel(lin, min(o + float2(3, 3), hi) * inv, 0);
    return s * 0.25;
}
// 17 taps, sigma 5 small texels (20 px at full size).
float4 ps_blur(V i) : SV_Target {
    float2 inv = 1.0 / q.xy;
    float2 uv = i.pos.xy * inv;
    float2 d = q.zw * inv;
    float4 s = 0; float wsum = 0;
    [unroll] for (int k = -8; k <= 8; k++) {
        float w = exp(-(k * k) / (2.0 * 25.0));
        s += tex.SampleLevel(lin, min(uv + d * k, (u.zw - 0.5) * inv), 0) * w; wsum += w;
    }
    return s / wsum;
}
static const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
float3 pq_dec(float3 e) { float3 t = pow(saturate(e), 1.0 / m2); return 10000.0 * pow(max(t - c1, 0) / (c2 - c3 * t), 1.0 / m1); }
float3 pq_enc(float3 n) { float3 y = pow(saturate(n / 10000.0), m1); return pow((c1 + c2 * y) / (1 + c3 * y), m2); }
// A soft knee from 0.75 of SDR white up to SDR white: nothing under the panel is brighter than the page's white.
float3 knee(float3 nits, float white) {
    float m = max(max(nits.r, nits.g), nits.b);
    float k = 0.75 * white;
    if (m <= k) return nits;
    float n = k + (white - k) * (1.0 - exp(-(m - k) / (white - k)));
    return nits * (n / m);
}
float4 ps_comp(V i) : SV_Target {
    float2 px = i.pos.xy;
    float2 h = rect.zw * 0.5;
    float rad = min(p.x, min(h.x, h.y));
    float2 d = abs(px - (rect.xy + h)) - (h - rad);
    float sd = length(max(d, 0)) + min(max(d.x, d.y), 0) - rad;
    float m = saturate(0.5 - sd) * p.y;
    float2 suv = (px - src.xy) / r.z / q.xy;
    float3 c = tex.SampleLevel(lin, suv, 0).rgb;
    if (p.z > 0.5) c = pq_enc(knee(pq_dec(c), p.w));
    return float4(c, m);
}
";

struct Tex {
    tex: ID3D11Texture2D,
    srv: ID3D11ShaderResourceView,
    rtv: Option<ID3D11RenderTargetView>,
    size: (u32, u32),
}

unsafe fn make_tex(dev: &ID3D11Device, size: (u32, u32), format: DXGI_FORMAT, rt: bool) -> Result<Tex, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: size.0,
        Height: size.1,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | if rt { D3D11_BIND_RENDER_TARGET.0 } else { 0 }) as u32,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    };
    let mut tex = None;
    dev.CreateTexture2D(&desc, None, Some(&mut tex)).map_err(|e| format!("CreateTexture2D (glass) {}x{}: {e}", size.0, size.1))?;
    let tex = tex.ok_or("no texture")?;
    let mut srv = None;
    dev.CreateShaderResourceView(&tex, None, Some(&mut srv)).map_err(|e| format!("CreateShaderResourceView (glass): {e}"))?;
    let rtv = if rt {
        let mut v = None;
        dev.CreateRenderTargetView(&tex, None, Some(&mut v)).map_err(|e| format!("CreateRenderTargetView (glass): {e}"))?;
        v
    } else {
        None
    };
    Ok(Tex { tex, srv: srv.ok_or("no view")?, rtv, size })
}

/// The pass's pipeline and its textures (made again when the region outgrows them or the format changes).
pub struct GlassPass {
    vs_full: ID3D11VertexShader,
    vs_rect: ID3D11VertexShader,
    ps_down: ID3D11PixelShader,
    ps_blur: ID3D11PixelShader,
    ps_comp: ID3D11PixelShader,
    sampler: ID3D11SamplerState,
    blend: ID3D11BlendState,
    cb: ID3D11Buffer,
    copy: Option<(Tex, DXGI_FORMAT)>,
    small: Option<[Tex; 2]>,
    pub runs: u64,
}

const FACTOR: f32 = 4.0;
/// The copied margin around the glass, in target px: three sigmas of the blur (20 px) and the downscale.
const MARGIN: f32 = 64.0;

impl GlassPass {
    pub unsafe fn new(dev: &ID3D11Device) -> Result<Self, String> {
        let compile = |entry: &[u8], target: &[u8]| -> Result<Vec<u8>, String> {
            let (mut code, mut errors) = (None, None);
            let r = D3DCompile(HLSL.as_ptr().cast(), HLSL.len(), PCSTR::null(), None, None, PCSTR(entry.as_ptr()), PCSTR(target.as_ptr()), 0, 0, &mut code, Some(&mut errors));
            let text = |b: &ID3DBlob| std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec();
            match (r, code) {
                (Ok(()), Some(code)) => Ok(text(&code)),
                (e, _) => Err(format!("D3DCompile (glass {}): {e:?} {}", String::from_utf8_lossy(entry), errors.as_ref().map(|b| String::from_utf8_lossy(&text(b)).into_owned()).unwrap_or_default())),
            }
        };
        let vs = |entry: &[u8]| -> Result<ID3D11VertexShader, String> {
            let code = compile(entry, b"vs_5_0\0")?;
            let mut s = None;
            dev.CreateVertexShader(&code, None, Some(&mut s)).map_err(|e| format!("CreateVertexShader: {e}"))?;
            s.ok_or_else(|| "no vertex shader".into())
        };
        let ps = |entry: &[u8]| -> Result<ID3D11PixelShader, String> {
            let code = compile(entry, b"ps_5_0\0")?;
            let mut s = None;
            dev.CreatePixelShader(&code, None, Some(&mut s)).map_err(|e| format!("CreatePixelShader: {e}"))?;
            s.ok_or_else(|| "no pixel shader".into())
        };
        let sd = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            MaxLOD: f32::MAX,
            ..Default::default()
        };
        let mut sampler = None;
        dev.CreateSamplerState(&sd, Some(&mut sampler)).map_err(|e| format!("CreateSamplerState: {e}"))?;
        let mut bd = D3D11_BLEND_DESC::default();
        bd.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
            BlendEnable: true.into(),
            SrcBlend: D3D11_BLEND_SRC_ALPHA,
            DestBlend: D3D11_BLEND_INV_SRC_ALPHA,
            BlendOp: D3D11_BLEND_OP_ADD,
            SrcBlendAlpha: D3D11_BLEND_ZERO,
            DestBlendAlpha: D3D11_BLEND_ONE,
            BlendOpAlpha: D3D11_BLEND_OP_ADD,
            RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_RED.0 as u8 | D3D11_COLOR_WRITE_ENABLE_GREEN.0 as u8 | D3D11_COLOR_WRITE_ENABLE_BLUE.0 as u8,
        };
        let mut blend = None;
        dev.CreateBlendState(&bd, Some(&mut blend)).map_err(|e| format!("CreateBlendState: {e}"))?;
        let cbd = D3D11_BUFFER_DESC {
            ByteWidth: 112,
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
            ..Default::default()
        };
        let mut cb = None;
        dev.CreateBuffer(&cbd, None, Some(&mut cb)).map_err(|e| format!("CreateBuffer: {e}"))?;
        Ok(Self {
            vs_full: vs(b"vs_full\0")?,
            vs_rect: vs(b"vs_rect\0")?,
            ps_down: ps(b"ps_down\0")?,
            ps_blur: ps(b"ps_blur\0")?,
            ps_comp: ps(b"ps_comp\0")?,
            sampler: sampler.ok_or("no sampler")?,
            blend: blend.ok_or("no blend state")?,
            cb: cb.ok_or("no buffer")?,
            copy: None,
            small: None,
            runs: 0,
        })
    }

    /// Blurs `rect` (target px) of `target` into itself, rounded by `radius`, at `opacity`. `hdr`: the target is PQ.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn run(&mut self, dev: &ID3D11Device, ctx: &ID3D11DeviceContext, target: &ID3D11Texture2D, tsize: (u32, u32), rect: [f32; 4], radius: f32, opacity: f32, hdr: bool, white: f32) -> Result<(), String> {
        let (tw, th) = (tsize.0 as f32, tsize.1 as f32);
        // The glass, clipped to the target; the copied region around it.
        let gx0 = rect[0].clamp(0.0, tw);
        let gy0 = rect[1].clamp(0.0, th);
        let gx1 = (rect[0] + rect[2]).clamp(0.0, tw);
        let gy1 = (rect[1] + rect[3]).clamp(0.0, th);
        if gx1 - gx0 < 2.0 || gy1 - gy0 < 2.0 {
            return Ok(());
        }
        let sx0 = (gx0 - MARGIN).max(0.0).floor() as u32;
        let sy0 = (gy0 - MARGIN).max(0.0).floor() as u32;
        let sx1 = ((gx1 + MARGIN).min(tw).ceil() as u32).min(tsize.0);
        let sy1 = ((gy1 + MARGIN).min(th).ceil() as u32).min(tsize.1);
        let (cw, ch) = (sx1 - sx0, sy1 - sy0);
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        target.GetDesc(&mut desc);
        // Textures with room to spare (rounded up to 256), so that a resize does not make them every frame.
        let up = |v: u32| v.div_ceil(256) * 256;
        if self.copy.as_ref().is_none_or(|(t, f)| *f != desc.Format || t.size.0 < cw || t.size.1 < ch) {
            let size = (up(cw).max(256), up(ch).max(256));
            self.copy = Some((make_tex(dev, size, desc.Format, false)?, desc.Format));
            let small = (size.0 / FACTOR as u32, size.1 / FACTOR as u32);
            self.small = Some([make_tex(dev, small, DXGI_FORMAT_R16G16B16A16_FLOAT, true)?, make_tex(dev, small, DXGI_FORMAT_R16G16B16A16_FLOAT, true)?]);
            eprintln!("[frameplayer glass] textures: copy {}x{} {:?}, blur 2x {}x{} RGBA16F", size.0, size.1, desc.Format, small.0, small.1);
        }
        let (copy, _) = self.copy.as_ref().unwrap();
        let small = self.small.as_ref().unwrap();
        let sbox = D3D11_BOX { left: sx0, top: sy0, front: 0, right: sx1, bottom: sy1, back: 1 };
        ctx.CopySubresourceRegion(&copy.tex, 0, 0, 0, 0, target, 0, Some(&sbox));
        let mut rtv = None;
        dev.CreateRenderTargetView(target, None, Some(&mut rtv)).map_err(|e| format!("CreateRenderTargetView (back buffer): {e}"))?;
        let rtv = rtv.ok_or("no view")?;
        // The part of the small textures in use.
        let (uw, uh) = ((cw as f32 / FACTOR).ceil(), (ch as f32 / FACTOR).ceil());
        let (stw, sth) = (small[0].size.0 as f32, small[0].size.1 as f32);
        let cbuf = |dir: (f32, f32)| -> [f32; 28] {
            [
                gx0, gy0, gx1 - gx0, gy1 - gy0, //
                tw, th, 1.0 / tw, 1.0 / th, //
                sx0 as f32, sy0 as f32, cw as f32, ch as f32, //
                radius, opacity, if hdr { 1.0 } else { 0.0 }, white, //
                stw, sth, dir.0, dir.1, //
                copy.size.0 as f32, copy.size.1 as f32, FACTOR, 0.0, //
                cw as f32, ch as f32, uw, uh,
            ]
        };
        let set_cb = |v: [f32; 28]| ctx.UpdateSubresource(&self.cb, 0, None, v.as_ptr().cast(), 0, 0);
        let vp = |w: f32, h: f32| D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w, Height: h, MinDepth: 0.0, MaxDepth: 1.0 };
        ctx.ClearState();
        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx.PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
        ctx.VSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
        ctx.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
        ctx.VSSetShader(&self.vs_full, None);
        // Down: copy -> small[0], only the used part (the viewport).
        set_cb(cbuf((0.0, 0.0)));
        ctx.RSSetViewports(Some(&[vp(uw, uh)]));
        ctx.OMSetRenderTargets(Some(&[small[0].rtv.clone()]), None);
        ctx.PSSetShader(&self.ps_down, None);
        ctx.PSSetShaderResources(0, Some(&[Some(copy.srv.clone())]));
        ctx.Draw(3, 0);
        // Horizontal: small[0] -> small[1]; vertical: small[1] -> small[0].
        for (from, to, dir) in [(0usize, 1usize, (1.0, 0.0)), (1, 0, (0.0, 1.0))] {
            ctx.PSSetShaderResources(0, Some(&[None]));
            set_cb(cbuf(dir));
            ctx.OMSetRenderTargets(Some(&[small[to].rtv.clone()]), None);
            ctx.PSSetShader(&self.ps_blur, None);
            ctx.PSSetShaderResources(0, Some(&[Some(small[from].srv.clone())]));
            ctx.Draw(3, 0);
        }
        // Composite into the back buffer over the glass's box.
        ctx.PSSetShaderResources(0, Some(&[None]));
        set_cb(cbuf((0.0, 0.0)));
        ctx.RSSetViewports(Some(&[vp(tw, th)]));
        ctx.OMSetRenderTargets(Some(&[Some(rtv)]), None);
        ctx.OMSetBlendState(&self.blend, None, 0xffff_ffff);
        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
        ctx.VSSetShader(&self.vs_rect, None);
        ctx.PSSetShader(&self.ps_comp, None);
        ctx.PSSetShaderResources(0, Some(&[Some(small[0].srv.clone())]));
        ctx.Draw(4, 0);
        ctx.ClearState();
        self.runs += 1;
        Ok(())
    }
}
