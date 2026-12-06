//! The layer under `<sk-layer name="preview">`: the preview core's frame (mpv/preview.rs) in the
//! seekbar's hover tip. A CAMetalLayer of its own under the page's view and over the video's, made
//! and tagged as the video's is (child.rs `configure`), so an SDR frame is 8-bit sRGB and an HDR one
//! 10-bit PQ on the display's headroom: the colours of the picture it is a frame of. The core draws
//! into IOSurfaces of its own; each finished one is copied into a drawable here, on the main thread.
//!
//! **The storyboard in HDR** (ROADMAP-v2 V2-12, step 5): while an HDR file plays as HDR, the page shows
//! the storyboard's cells here too, as their PQ pictures (thumbs.rs `thumb_get_pq`), on a second layer
//! made the same way and lying right under the exact frame's. A cell hides the exact frame at once, as
//! the page's own frames did when the cursor moved; an exact frame over a cell fades in, as it did over
//! the page's frames (0.14 s). Both are PQ on the same headroom, so the hand-over changes the picture,
//! never its brightness or its colour. With no cell shown (an SDR file) the exact frame's layer
//! behaves as it did without them.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{class, msg_send};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_metal::{
    MTLBlitCommandEncoder, MTLCommandBuffer, MTLCommandEncoder, MTLCommandQueue, MTLCreateSystemDefaultDevice, MTLDevice, MTLOrigin,
    MTLPixelFormat, MTLRegion, MTLSize, MTLTexture, MTLTextureDescriptor, MTLTextureUsage,
};
use objc2_quartz_core::{CACurrentMediaTime, CAMetalDrawable, CAMetalLayer, CATransaction};
use raw_window_handle::RawWindowHandle;

struct Tip {
    layer: Retained<CAMetalLayer>,
    queue: Retained<ProtocolObject<dyn MTLCommandQueue>>,
    view: usize,
    /// The storyboard's PQ cells, under the exact frame.
    cells: Retained<CAMetalLayer>,
    cell_view: usize,
}
unsafe impl Send for Tip {}
unsafe impl Sync for Tip {}

static TIP: OnceLock<Tip> = OnceLock::new();
/// What the layer is tagged for now.
static HDR: AtomicBool = AtomicBool::new(false);
/// The page's requests for this layer, by their number (`asked`): the newest asked, and the newest
/// exact frame asked. A cell asked before that exact frame, or the core's exact frame once anything
/// was asked after it (the cursor moved on), stays off the layer.
static ASKED: AtomicU64 = AtomicU64::new(0);
static EXACT_SEQ: AtomicU64 = AtomicU64::new(0);
/// The newest page request whose picture went on a layer here (`show_cell`): an older answer that
/// comes later is dropped.
static NEWEST: AtomicU64 = AtomicU64::new(0);
/// The cells' layer holds a cell of the popup shown now (cleared when the element goes).
static CELL_ON: AtomicBool = AtomicBool::new(false);
/// The exact frame's layer is shown; a cell hides it.
static EXACT_ON: AtomicBool = AtomicBool::new(true);
/// The element's opacity at its last placement (f32 bits), and whether it is placed.
static OPACITY: AtomicU32 = AtomicU32::new(0x3f80_0000);
static PLACED: AtomicBool = AtomicBool::new(false);
/// How long a request waits for the main thread to say whether its picture went up: it answers the page
/// only then, so that a picture that could not be shown (no drawable) sends the page to its own frame. A
/// main thread busier than this is a failure too, and the picture is then never put up
/// ([`on_main_in_time`]): it would cover what the page showed in its place.
const SHOWN_WITHIN: Duration = Duration::from_millis(100);
/// Why the core's last frame is not on the layer, if it is not ([`shown`]).
static FAILED: Mutex<Option<String>> = Mutex::new(None);

/// How long an exact frame takes to come in over a cell: SeekBar.svelte's `thumb-out`.
const FADE_S: f64 = 0.14;

extern "C" {
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFRelease(cf: *const c_void);
}

/// `work` on the main thread, waited for at most `within`: `None` when it had not started by then, and it
/// then never runs. Once it has started it is waited for to its end, so its answer is never lost.
fn on_main_in_time<T: Send + 'static>(within: Duration, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    const WAITING: u8 = 0;
    const STARTED: u8 = 1;
    const GIVEN_UP: u8 = 2;
    let state = Arc::new(AtomicU8::new(WAITING));
    let (tx, rx) = mpsc::channel();
    let run = state.clone();
    crate::sys::on_main(Duration::ZERO, move || {
        if run.compare_exchange(WAITING, STARTED, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            let _ = tx.send(work());
        }
    });
    match rx.recv_timeout(within) {
        Ok(v) => Some(v),
        Err(_) if state.compare_exchange(WAITING, GIVEN_UP, Ordering::AcqRel, Ordering::Acquire).is_ok() => None,
        Err(_) => rx.recv().ok(),
    }
}

/// Whether a frame can be shown: the video has its layer, which this one goes over.
pub fn ready() -> bool {
    crate::child::get().is_some()
}

/// A finished frame of the preview core, from its control thread: shown by the main thread's next
/// turn, which is waited for (at most [`SHOWN_WITHIN`]); [`shown`] then says whether it went up.
/// `surface` is an IOSurfaceRef the core may draw into again two frames later; it is copied before that.
pub fn show(surface: *mut c_void, size: (u32, u32), hdr: bool) {
    if surface.is_null() || size.0 == 0 || size.1 == 0 {
        *FAILED.lock().unwrap() = Some("the preview core's frame has no picture".into());
        return;
    }
    let held = unsafe { CFRetain(surface) } as usize;
    let done = on_main_in_time(SHOWN_WITHIN, move || unsafe { present(held as *mut c_void, size, hdr) });
    // Released here whether or not the main thread took it: a turn given up never runs.
    unsafe { CFRelease(held as *const c_void) };
    *FAILED.lock().unwrap() = match done {
        Some(done) => done.err(),
        None => Some("the main thread did not take the picture in time".into()),
    };
}

/// Whether the core's last frame is on the layer (or was left off on purpose: the cursor moved on).
pub fn shown() -> Result<(), String> {
    FAILED.lock().unwrap().clone().map_or(Ok(()), Err)
}

/// The page asks for a picture on this layer, request `seq` (its thumbs.svelte.ts `reqSeq`), told on
/// the page's own thread before the request goes, so the order is the page's: a cell (`thumb_show`),
/// or (`exact`) the frame under a resting cursor, from the core or from thumbs.rs. Asked only where
/// cells are drawn here, or for an exact frame: a page showing its own JPEGs leaves `ASKED` and
/// `EXACT_SEQ` equal, and the core's frames go on the layer as they always did.
pub fn asked(seq: u64, exact: bool) {
    ASKED.fetch_max(seq, Ordering::AcqRel);
    if exact {
        EXACT_SEQ.fetch_max(seq, Ordering::AcqRel);
    }
}

/// A PQ picture of thumbs.rs (`pq_cell_words`, `bgr`), from a worker: a storyboard cell onto the cells'
/// layer, or (`exact`) the frame under a resting cursor onto the exact frame's, by the main thread's next
/// turn, which is waited for (at most [`SHOWN_WITHIN`]). `seq` is the page's request: an older one than
/// the last shown is dropped, which is not an error (the page drops its answer too). An error when the
/// picture could not go up, so the page shows its own.
pub fn show_cell(words: Vec<u32>, size: (u32, u32), seq: u64, exact: bool) -> Result<(), String> {
    if size.0 == 0 || size.1 == 0 || words.len() < (size.0 * size.1) as usize {
        return Err("the cell's picture is incomplete".into());
    }
    let done = on_main_in_time(SHOWN_WITHIN, move || unsafe {
        if seq < EXACT_SEQ.load(Ordering::Acquire) || NEWEST.fetch_max(seq, Ordering::AcqRel) > seq {
            return true;
        }
        let Some(t) = tip() else { return false };
        if exact {
            if !HDR.swap(true, Ordering::Relaxed) {
                crate::child::configure(&t.layer, true);
            }
            if !blit_words(t, &t.layer, &words, size) {
                return false;
            }
            reveal_exact(t);
        } else {
            if !blit_words(t, &t.cells, &words, size) {
                return false;
            }
            CELL_ON.store(true, Ordering::Release);
            EXACT_ON.store(false, Ordering::Release);
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            t.layer.removeAllAnimations();
            t.layer.setOpacity(0.0);
            if PLACED.load(Ordering::Acquire) {
                let _: () = msg_send![t.cell_view as *mut AnyObject, setHidden: false];
            }
            CATransaction::commit();
        }
        true
    });
    match done {
        Some(true) => Ok(()),
        Some(false) => Err("the cell could not be drawn on the preview layer".into()),
        None => Err("the main thread did not take the cell in time".into()),
    }
}

/// Main thread: the layers, made by the first frame. The page paints its element only once a frame is
/// here to show, so they wait hidden, over the video's view, until the element's first placement.
unsafe fn tip() -> Option<&'static Tip> {
    if TIP.get().is_none() {
        let video = crate::child::view();
        let superview: *mut AnyObject = if video.is_null() { video } else { msg_send![video, superview] };
        if superview.is_null() {
            return None;
        }
        match make() {
            Ok(t) => {
                let v = t.view as *mut AnyObject;
                let c = t.cell_view as *mut AnyObject;
                let _: () = msg_send![superview, addSubview: v, positioned: 1isize, relativeTo: video];
                let _: () = msg_send![superview, addSubview: c, positioned: -1isize, relativeTo: v];
                let _: () = msg_send![v, setHidden: true];
                let _: () = msg_send![c, setHidden: true];
                let window: *mut AnyObject = msg_send![video, window];
                if !window.is_null() {
                    let scale: f64 = msg_send![window, backingScaleFactor];
                    t.layer.setContentsScale(scale);
                    t.cells.setContentsScale(scale);
                }
                let _ = TIP.set(t);
            }
            Err(e) => {
                eprintln!("[fpui preview] the layer: {e}");
                return None;
            }
        }
    }
    TIP.get()
}

/// Main thread: 10-bit words into a drawable of `layer`, the picture's own size.
unsafe fn blit_words(t: &Tip, layer: &CAMetalLayer, words: &[u32], (w, h): (u32, u32)) -> bool {
    crate::child::set_drawable_size(layer, (w, h));
    let device = t.queue.device();
    let desc = MTLTextureDescriptor::texture2DDescriptorWithPixelFormat_width_height_mipmapped(MTLPixelFormat::BGR10A2Unorm, w as usize, h as usize, false);
    desc.setUsage(MTLTextureUsage::ShaderRead);
    let Some(source) = device.newTextureWithDescriptor(&desc) else { return false };
    let region = MTLRegion { origin: MTLOrigin { x: 0, y: 0, z: 0 }, size: MTLSize { width: w as usize, height: h as usize, depth: 1 } };
    let bytes = std::ptr::NonNull::new(words.as_ptr() as *mut c_void).unwrap();
    source.replaceRegion_mipmapLevel_withBytes_bytesPerRow(region, 0, bytes, w as usize * 4);
    if layer.pixelFormat() != MTLPixelFormat::BGR10A2Unorm {
        // `FPUI_HDR_FMT=16` (a developer's half-float layer): the copy needs the same format.
        return false;
    }
    let (Some(drawable), Some(cb)) = (layer.nextDrawable(), t.queue.commandBuffer()) else { return false };
    let Some(blit) = cb.blitCommandEncoder() else { return false };
    blit.copyFromTexture_toTexture(&source, &drawable.texture());
    blit.endEncoding();
    cb.presentDrawable(ProtocolObject::from_ref(&*drawable));
    cb.commit();
    true
}

/// Main thread: the exact frame's layer is shown; over a cell it fades in (a frame late, which is when
/// its drawable reaches the screen), otherwise at once, as before cells existed.
unsafe fn reveal_exact(t: &Tip) {
    EXACT_ON.store(true, Ordering::Release);
    let to = f32::from_bits(OPACITY.load(Ordering::Acquire));
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    t.layer.removeAllAnimations();
    t.layer.setOpacity(to);
    if CELL_ON.load(Ordering::Acquire) && PLACED.load(Ordering::Acquire) {
        let key: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c"opacity".as_ptr()];
        let fade: *mut AnyObject = msg_send![class!(CABasicAnimation), animationWithKeyPath: key];
        let from: *mut AnyObject = msg_send![class!(NSNumber), numberWithFloat: 0.0f32];
        let till: *mut AnyObject = msg_send![class!(NSNumber), numberWithFloat: to];
        let _: () = msg_send![fade, setFromValue: from];
        let _: () = msg_send![fade, setToValue: till];
        let _: () = msg_send![fade, setDuration: FADE_S];
        let now: f64 = CACurrentMediaTime();
        let _: () = msg_send![fade, setBeginTime: now + 1.0 / 60.0];
        // Backwards: transparent until it begins, so the old drawable is not seen meanwhile.
        let fill: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c"backwards".as_ptr()];
        let _: () = msg_send![fade, setFillMode: fill];
        let _: () = msg_send![&*t.layer, addAnimation: fade, forKey: key];
    }
    CATransaction::commit();
}

/// Main thread.
unsafe fn present(surface: *mut c_void, (w, h): (u32, u32), hdr: bool) -> Result<(), String> {
    // A cell was asked for after this frame: the cursor has moved on (the page drops the answer too).
    if ASKED.load(Ordering::Acquire) > EXACT_SEQ.load(Ordering::Acquire) {
        return Ok(());
    }
    let Some(t) = tip() else { return Err("the preview layer is not there".into()) };
    if HDR.swap(hdr, Ordering::Relaxed) != hdr {
        crate::child::configure(&t.layer, hdr);
    }
    crate::child::set_drawable_size(&t.layer, (w, h));
    let format = t.layer.pixelFormat();
    let device = t.queue.device();
    let desc = MTLTextureDescriptor::texture2DDescriptorWithPixelFormat_width_height_mipmapped(format, w as usize, h as usize, false);
    desc.setUsage(MTLTextureUsage::ShaderRead);
    let source: Option<Retained<ProtocolObject<dyn MTLTexture>>> = msg_send![&*device, newTextureWithDescriptor: &*desc, iosurface: surface, plane: 0usize];
    let (Some(source), Some(drawable), Some(cb)) = (source, t.layer.nextDrawable(), t.queue.commandBuffer()) else {
        return Err("the preview layer had no drawable for the frame".into());
    };
    let Some(blit) = cb.blitCommandEncoder() else { return Err("the preview layer could not copy the frame".into()) };
    blit.copyFromTexture_toTexture(&source, &drawable.texture());
    blit.endEncoding();
    cb.presentDrawable(ProtocolObject::from_ref(&*drawable));
    cb.commit();
    reveal_exact(t);
    Ok(())
}

/// `FPUI_PREVIEW_LOG=1`: the layer's attaches and placements, with the core's answers (preview_host.rs).
fn log() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("FPUI_PREVIEW_LOG").is_some())
}

pub struct PreviewLayer;

impl skathi::Layer for PreviewLayer {
    fn attach(&mut self, host: &skathi::LayerHost) {
        if log() {
            eprintln!("[fpui preview] t={:.0}ms attach", crate::child::ms());
        }
        let Some(RawWindowHandle::AppKit(a)) = host.handle else { return };
        let skview = a.ns_view.as_ptr() as *mut AnyObject;
        unsafe {
            let superview: *mut AnyObject = msg_send![skview, superview];
            if superview.is_null() {
                return;
            }
            let window: *mut AnyObject = msg_send![skview, window];
            let t = match TIP.get() {
                Some(t) => t,
                None => match make() {
                    Ok(t) => {
                        let _ = TIP.set(t);
                        TIP.get().unwrap()
                    }
                    Err(e) => {
                        eprintln!("[fpui preview] the layer: {e}");
                        return;
                    }
                },
            };
            let v = t.view as *mut AnyObject;
            let c = t.cell_view as *mut AnyObject;
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            for view in [v, c] {
                let old: *mut AnyObject = msg_send![view, superview];
                if !old.is_null() {
                    let _: () = msg_send![view, removeFromSuperview];
                }
            }
            // Right under the page's view: over the video and the glass, which were put there before it;
            // the cells right under the exact frame.
            let _: () = msg_send![superview, addSubview: v, positioned: -1isize, relativeTo: skview];
            let _: () = msg_send![superview, addSubview: c, positioned: -1isize, relativeTo: v];
            let _: () = msg_send![v, setHidden: true];
            let _: () = msg_send![c, setHidden: true];
            if !window.is_null() {
                let scale: f64 = msg_send![window, backingScaleFactor];
                t.layer.setContentsScale(scale);
                t.cells.setContentsScale(scale);
            }
            CATransaction::commit();
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        if log() {
            eprintln!("[fpui preview] t={:.0}ms place {:?}", crate::child::ms(), placement.as_ref().map(|p| (p.bounds, p.radii[0], p.opacity)));
        }
        let Some(t) = TIP.get() else { return };
        let v = t.view as *mut AnyObject;
        let c = t.cell_view as *mut AnyObject;
        unsafe {
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            match placement {
                None => {
                    let _: () = msg_send![v, setHidden: true];
                    let _: () = msg_send![c, setHidden: true];
                    PLACED.store(false, Ordering::Release);
                    // The next popup starts with no cell of its own.
                    CELL_ON.store(false, Ordering::Release);
                }
                Some(p) => {
                    let sup: *mut AnyObject = msg_send![v, superview];
                    if !sup.is_null() {
                        let sb: CGRect = msg_send![sup, bounds];
                        let flipped: bool = msg_send![sup, isFlipped];
                        let s = p.scale.max(0.01) as f64;
                        let [x, y, w, h] = p.bounds.map(|v| v as f64 / s);
                        let fy = if flipped { y } else { sb.size.height - y - h };
                        let frame = CGRect::new(CGPoint::new(x, fy), CGSize::new(w.max(0.0), h.max(0.0)));
                        let r = p.radii[0] as f64 / s;
                        OPACITY.store(p.opacity.to_bits(), Ordering::Release);
                        PLACED.store(true, Ordering::Release);
                        let _: () = msg_send![v, setFrame: frame];
                        let _: () = msg_send![v, setHidden: false];
                        t.layer.setContentsScale(s);
                        t.layer.setOpacity(if EXACT_ON.load(Ordering::Acquire) { p.opacity } else { 0.0 });
                        t.layer.setCornerRadius(r);
                        t.layer.setMasksToBounds(r > 0.0);
                        let _: () = msg_send![c, setFrame: frame];
                        let _: () = msg_send![c, setHidden: !CELL_ON.load(Ordering::Acquire)];
                        t.cells.setContentsScale(s);
                        t.cells.setOpacity(p.opacity);
                        t.cells.setCornerRadius(r);
                        t.cells.setMasksToBounds(r > 0.0);
                    }
                }
            }
            CATransaction::commit();
        }
    }
}

/// Main thread: the layers and their hosting views.
unsafe fn make() -> Result<Tip, String> {
    let device = MTLCreateSystemDefaultDevice().ok_or("no Metal device")?;
    let layer = |hdr: bool| -> (Retained<CAMetalLayer>, usize) {
        let layer = CAMetalLayer::new();
        layer.setDevice(Some(&device));
        layer.setOpaque(true);
        layer.setMaximumDrawableCount(2);
        layer.setAllowsNextDrawableTimeout(true);
        // The frame is copied in, which a framebuffer-only drawable does not allow.
        layer.setFramebufferOnly(false);
        crate::child::configure(&layer, hdr);
        // The drawable is the frame's own size, the box the page gives it has the same shape.
        let gravity: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c"resize".as_ptr()];
        let _: () = msg_send![&*layer, setContentsGravity: gravity];
        let v: *mut AnyObject = msg_send![class!(NSView), alloc];
        let v: *mut AnyObject = msg_send![v, initWithFrame: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1.0, 1.0))];
        let _: () = msg_send![v, setLayer: &*layer];
        let _: () = msg_send![v, setWantsLayer: true];
        (layer, v as usize)
    };
    let (exact, view) = layer(false);
    // Cells are shown only while an HDR file plays as PQ.
    let (cells, cell_view) = layer(true);
    let queue = device.newCommandQueue().ok_or("no command queue")?;
    Ok(Tip { layer: exact, queue, view, cells, cell_view })
}
