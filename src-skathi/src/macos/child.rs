//! Section 27: the same layer, now placed by Skathi: `<sk-layer name="video">` and the
//! `skathi::Layer` trait (attach: add our view below the page's view in its superview; place: the
//! element's box from the paint that draws it). HDR headroom from `Builder::on_display_change`.
//!
//! Section 26 (`FPUI_ROUTE=child`): mpv's picture in a CAMetalLayer of our own under Skathi's
//! view, not in `<sk-surface>`. The layer is a layer-hosting NSView positioned NSWindowBelow
//! Skathi's GPUIView, autoresizing with the content view (the player's video element is the
//! whole window). The render thread (mpv.rs `render_thread_child`) imports each drawable's
//! IOSurface into Vulkan as mpv's target (`FPUI_CHILD_COPY=1`: one slot of our own, copied into
//! the drawable instead), and a Metal command buffer waits for mpv's release value on the slot's
//! MTLSharedEvent and presents the drawable. Skathi's window stays 8-bit SDR whatever plays.
//!
//! SDR files: BGRA8Unorm, sRGB, no EDR. HDR files (the control thread's `hdr`): BGR10A2Unorm tagged
//! BT.2100 PQ with HDR10 EDR metadata, macOS mapping it to the headroom (REPORT s39); with
//! `FPUI_HDR=linear` RGBA16Float, extended linear sRGB (1.0 = SDR white = 203 nits), EDR on.

use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{class, msg_send};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGColor, CGColorSpace};
use objc2_metal::{MTLCommandBuffer, MTLCommandQueue, MTLCreateSystemDefaultDevice, MTLDevice, MTLPixelFormat, MTLTexture};
use objc2_quartz_core::{CAMetalDrawable, CAMetalLayer, CATransaction};
use raw_window_handle::RawWindowHandle;

pub struct Child {
    pub layer: Retained<CAMetalLayer>,
    pub queue: Retained<ProtocolObject<dyn MTLCommandQueue>>,
    /// The layer-hosting NSView (retained by us; moved between superviews by `attach`).
    view: usize,
}
unsafe impl Send for Child {}
unsafe impl Sync for Child {}

static CHILD: OnceLock<Child> = OnceLock::new();
/// The headroom mpv's target follows (f64 bits), from `on_display_change`.
static HEADROOM: AtomicU64 = AtomicU64::new(0x3ff0_0000_0000_0000); // 1.0
/// The drawable size the last placement calls for, in device pixels (w << 32 | h).
static WANT: AtomicU64 = AtomicU64::new(0);
static T0: OnceLock<Instant> = OnceLock::new();
static ATTACHES: AtomicU32 = AtomicU32::new(0);
static PLACES: AtomicU32 = AtomicU32::new(0);
static HIDES: AtomicU32 = AtomicU32::new(0);
/// FPUI_FS_ANIM: a fullscreen transition is under way and the drawable keeps its size.
static FROZEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The size the placements asked for while frozen.
static HELD: AtomicU64 = AtomicU64::new(0);
/// The picture is laid out in the layer's box from its middle (the demo's backdrop): the layer fills its
/// contents at rest too, not only through a transition.
static FILLS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The layer's gravity at rest: `resize` for a film, whose drawable is the layer's size but for the frame
/// it trails a resize by; `resizeAspectFill` while the picture is one laid out in the window. With a
/// drawable of the layer's own size the two are the same picture, so nothing shows at the change. It is
/// what makes a transition's first frame right: the demo's hold is a drawable of another shape, and it
/// reaches the screen before the gravity `freeze` sets in the same turn does, stretched over the layer
/// meanwhile (measured: 2.3 % narrower for the six display frames before the enter began to move; for
/// one still when the drawable was asked for 60 ms later, or only after the transaction had been
/// flushed, and that flush left the way out ending 4 to 16 px further from the window's frame). A gravity
/// that is already there cannot arrive late. Any thread.
pub fn set_fills(on: bool) {
    FILLS.store(on, Ordering::Relaxed);
    if !on {
        unfollow();
    }
    crate::sys::on_main(std::time::Duration::ZERO, move || {
        let Some(c) = CHILD.get() else { return };
        // A drawable that goes with its frame's transaction is in flight until the window server shows that
        // frame, 50 to 100 ms in onboarding; with one on screen that is the pool of two, and the render
        // thread waited those ms for its next one (`next 29.5` and up in the frame log, the placement after
        // it gone without its drawable 42 to 54 times of 88). A third while sizes are followed.
        if sync_on() {
            c.layer.setMaximumDrawableCount(if on { drawable_count().max(3) } else { drawable_count() });
        }
        if FROZEN.load(Ordering::Relaxed) || REFIT.load(Ordering::Relaxed) {
            return; // the transition's own gravity stands; `refit` reads the flag
        }
        unsafe { set_gravity(c, rest_gravity()) };
    });
}

fn rest_gravity() -> &'static std::ffi::CStr {
    if FILLS.load(Ordering::Relaxed) { c"resizeAspectFill" } else { c"resize" }
}

unsafe fn set_gravity(c: &Child, gravity: &std::ffi::CStr) {
    let g: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: gravity.as_ptr()];
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    let _: () = msg_send![&*c.layer, setContentsGravity: g];
    CATransaction::commit();
}

/// After `thaw`: the layer still fits (or fills) its picture, until a drawable of the new size is on screen.
static REFIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// FPUI_FS_ANIM: hold mpv's drawable at its size and let Core Animation scale the picture, keeping
/// its aspect (black around it), until `thaw`. Main thread.
pub fn freeze(target: Option<(u32, u32)>, fill: bool) {
    let Some(c) = CHILD.get() else { return };
    // A transition's own mask and size from here (a live resize does not overlap one: live_resize.rs).
    LIVE.store(false, Ordering::Relaxed);
    HELD.store(WANT.load(Ordering::Relaxed), Ordering::Relaxed);
    FROZEN.store(true, Ordering::Relaxed);
    unfollow();
    REFIT.store(false, Ordering::Relaxed);
    // `FPUI_FS_HOLD=final`: mpv draws at the size the transition ends at from its start, and Core
    // Animation scales that down while the window is smaller. The demo's hold is a size of its own
    // (live_resize.rs `similar_hold`).
    if let Some((w, h)) = target {
        let want = (w as u64) << 32 | h as u64;
        if WANT.swap(want, Ordering::Relaxed) != want {
            if let Some(k) = KICK.get() {
                k();
            }
        }
    }
    unsafe {
        // Fit on the way in; fill on the way out, as mpv (`layerContentsPlacement`): the held drawable is the
        // fullscreen one, letterbox bars and all, and fitting it into the window kept those bars (a picture
        // 572 pt tall in a 640 pt window, then a snap, measured REPORT s36); filling crops them.
        let gravity = if fill { c"resizeAspectFill" } else { c"resizeAspect" };
        let g: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: gravity.as_ptr()];
        let _: () = msg_send![&*c.layer, setContentsGravity: g];
        // Skathi places the layer again only after the transition, so AppKit's live half of its
        // cross-fade showed the picture at its old box in a corner of the full screen (measured,
        // REPORT s33). The video element is the whole window: let AppKit size the view with it.
        let v = c.view as *mut AnyObject;
        let sup: *mut AnyObject = msg_send![v, superview];
        if !sup.is_null() {
            let b: CGRect = msg_send![sup, bounds];
            let _: () = msg_send![v, setFrame: b];
            let _: () = msg_send![v, setAutoresizingMask: 2usize | 16usize]; // width | height sizable
            if std::env::var("FPUI_FS_PAGE").map_or(true, |v| v != "1") {
                set_page_hidden(sup, v, true);
            }
        }
    }
    eprintln!("[fpui fs] t={:.0}ms freeze at {:?}", ms(), wanted_size(&c.layer));
}

/// The page covers the picture (`set_covered`): a television plays it, and the frame here is the one the cast
/// started from, paused.
static COVERED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The cover's three layers (retained, made once; main thread only): the plain ground, far larger than any
/// window, then the casting screen's two radial gradients over it, sized to the video layer.
static COVER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static COVER_BASE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static COVER_GLOW: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// The accent's glow as the page last gave it: sRGB 0..1 and the strength (its alpha at the middle).
static GLOW: std::sync::Mutex<[f64; 4]> = std::sync::Mutex::new([96.0 / 255.0, 99.0 / 255.0, 241.0 / 255.0, 0.26]);

/// The casting screen's ground, as `.cast-ground` in app.css draws it, in the same units: a radial gradient's
/// middle (x, y from the top) and its two radii as shares of the box's width and height, and the share of the
/// radius its last colour stands at. Past that the last colour goes on, as in CSS.
const BASE_AT: (f64, f64) = (0.5, 0.40);
const BASE_RADII: (f64, f64) = (1.2, 0.9);
const BASE_END: f64 = 0.72;
const GLOW_AT: (f64, f64) = (0.5, 0.46);
const GLOW_RADII: (f64, f64) = (0.6, 0.55);
const GLOW_END: f64 = 0.7;

/// `#rrggbb` as sRGB 0..1; None for anything else.
pub fn parse_hex(hex: &str) -> Option<[f64; 3]> {
    let h = hex.strip_prefix('#')?;
    if h.len() != 6 || !h.is_ascii() {
        return None;
    }
    let c = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok().map(|v| f64::from(v) / 255.0);
    Some([c(0)?, c(2)?, c(4)?])
}

/// While a television plays, no frame of mpv's is shown here (`pictureCovered` of the page): sublayers of the
/// video layer, over the picture and under the page, drawing the casting screen's ground: the accent's glow.
/// The page draws the same ground over the picture itself, and this is what stays where the page cannot: a
/// fullscreen transition hides the page's view (`freeze`) and shows this layer alone, which would otherwise be
/// the stale frame moving to its new box. The plain ground is far larger than any window and not tied to the
/// layer's bounds, so an edge of the picture cannot show outside it whatever the bounds do; the window clips
/// it. The two gradients are the video layer's size and follow its bounds by autoresizing, with no implicit
/// animation, so their middle is the window's middle at each step of a transition, as the page's is in the
/// window it is drawn in. `glow` is the accent (`#rrggbb`) and `strength` its alpha at the middle (0.26, 0.12
/// for the white accent): a change of either while the cover is up is drawn at once. The layer is mpv's to
/// draw into as before: only what the compositor shows of it changes. Main thread.
pub fn set_covered(on: bool, glow: &str, strength: f64) {
    COVERED.store(on, Ordering::Relaxed);
    if let Some([r, g, b]) = parse_hex(glow) {
        if let Ok(mut held) = GLOW.lock() {
            *held = [r, g, b, strength.clamp(0.0, 1.0)];
        }
    }
    if let Some(c) = CHILD.get() {
        apply_cover(c);
    }
}

/// An `NSArray` of the objects at `items`, retained by the array.
unsafe fn ns_array(items: &[*mut AnyObject]) -> *mut AnyObject {
    msg_send![class!(NSArray), arrayWithObjects: items.as_ptr(), count: items.len()]
}

/// A radial `CAGradientLayer` the video layer's size, following its bounds, with no implicit animation of its
/// geometry (a transition's steps are AppKit's, and an animation of ours would trail them).
unsafe fn radial_layer(c: &Child, z: f64) -> *mut AnyObject {
    let g: *mut AnyObject = msg_send![class!(CAGradientLayer), new];
    let radial = objc2_foundation::NSString::from_str("radial");
    let _: () = msg_send![g, setType: &*radial];
    let null: *mut AnyObject = msg_send![class!(NSNull), null];
    let keys: Vec<Retained<objc2_foundation::NSString>> =
        ["bounds", "position", "frame", "hidden", "colors", "startPoint", "endPoint", "locations"].iter().map(|k| objc2_foundation::NSString::from_str(k)).collect();
    let key_ptrs: Vec<*mut AnyObject> = keys.iter().map(|k| Retained::as_ptr(k) as *mut AnyObject).collect();
    let nulls = vec![null; key_ptrs.len()];
    let actions: *mut AnyObject = msg_send![class!(NSDictionary), dictionaryWithObjects: nulls.as_ptr(), forKeys: key_ptrs.as_ptr(), count: key_ptrs.len()];
    let _: () = msg_send![g, setActions: actions];
    let bounds: CGRect = msg_send![&*c.layer, bounds];
    let _: () = msg_send![g, setFrame: bounds];
    let _: () = msg_send![g, setAutoresizingMask: 2u32 | 16u32]; // kCALayerWidthSizable | kCALayerHeightSizable
    let _: () = msg_send![g, setZPosition: z];
    let _: () = msg_send![&*c.layer, addSublayer: g];
    g
}

/// A gradient's middle and radii in the layer's unit space (`at` and `radii` as shares of the box, `at.1` from
/// the top), its colours and where they stand.
unsafe fn shape_radial(g: *mut AnyObject, at: (f64, f64), radii: (f64, f64), colors: &[objc2_core_foundation::CFRetained<CGColor>], locations: &[f64]) {
    // The unit space's y runs up unless the layer's contents are flipped; the page's runs down.
    let flipped: bool = msg_send![g, contentsAreFlipped];
    let y = if flipped { at.1 } else { 1.0 - at.1 };
    let _: () = msg_send![g, setStartPoint: CGPoint::new(at.0, y)];
    let _: () = msg_send![g, setEndPoint: CGPoint::new(at.0 + radii.0, y + radii.1)];
    let items: Vec<*mut AnyObject> = colors.iter().map(|c| &**c as *const CGColor as *mut AnyObject).collect();
    let _: () = msg_send![g, setColors: ns_array(&items)];
    let nums: Vec<*mut AnyObject> = locations.iter().map(|&l| msg_send![class!(NSNumber), numberWithDouble: l]).collect();
    let _: () = msg_send![g, setLocations: ns_array(&nums)];
}

fn apply_cover(c: &Child) {
    let on = COVERED.load(Ordering::Relaxed);
    let mut cover = COVER.load(Ordering::Relaxed) as *mut AnyObject;
    if cover.is_null() && !on {
        return;
    }
    let [r, g, b, a] = GLOW.lock().map(|v| *v).unwrap_or([96.0 / 255.0, 99.0 / 255.0, 241.0 / 255.0, 0.26]);
    unsafe {
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        if cover.is_null() {
            cover = msg_send![class!(CALayer), new];
            // #0a0a0e, the last colour of the ground's radial (app.css `.cast-ground`), where the page has it.
            let ground = CGColor::new_srgb(10.0 / 255.0, 10.0 / 255.0, 14.0 / 255.0, 1.0);
            let _: () = msg_send![cover, setBackgroundColor: &*ground as *const CGColor];
            let _: () = msg_send![cover, setFrame: CGRect::new(CGPoint::new(-50_000.0, -50_000.0), CGSize::new(100_000.0, 100_000.0))];
            let _: () = msg_send![cover, setZPosition: 1000.0f64];
            let _: () = msg_send![&*c.layer, addSublayer: cover];
            COVER.store(cover as usize, Ordering::Relaxed);
            let base = radial_layer(c, 1001.0);
            let near = CGColor::new_srgb(21.0 / 255.0, 21.0 / 255.0, 28.0 / 255.0, 1.0);
            let far = CGColor::new_srgb(10.0 / 255.0, 10.0 / 255.0, 14.0 / 255.0, 1.0);
            shape_radial(base, BASE_AT, BASE_RADII, &[near, far], &[0.0, BASE_END]);
            COVER_BASE.store(base as usize, Ordering::Relaxed);
            COVER_GLOW.store(radial_layer(c, 1002.0) as usize, Ordering::Relaxed);
        }
        let base = COVER_BASE.load(Ordering::Relaxed) as *mut AnyObject;
        let glow = COVER_GLOW.load(Ordering::Relaxed) as *mut AnyObject;
        let inner = CGColor::new_srgb(r, g, b, a);
        let outer = CGColor::new_srgb(r, g, b, 0.0);
        shape_radial(glow, GLOW_AT, GLOW_RADII, &[inner, outer], &[0.0, GLOW_END]);
        for l in [cover, base, glow] {
            let _: () = msg_send![l, setHidden: !on];
        }
        CATransaction::commit();
    }
    eprintln!("[fpui layer] t={:.0}ms picture covered {on} glow {:.3},{:.3},{:.3} at {:.2}", ms(), r, g, b, a);
}

/// The page says the picture may follow the window by itself through a live resize: a film, not the mini
/// player (`picture_follows`). On by default; the demo's laid-out picture is `FILLS`, decided here.
static MAY_FOLLOW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
/// A live resize is being followed: the view is sized by AppKit with the window (`live_follow`).
static LIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The page's word on `MAY_FOLLOW` (app.rs `picture_follows`). Any thread.
pub fn set_may_follow(on: bool) {
    MAY_FOLLOW.store(on, Ordering::Relaxed);
}

/// A live resize by the pointer or by a pinch begins or ends (live_resize.rs, pinch.rs). With a film that
/// fills the window, the video's view gets an autoresizing mask for the length of it, as `freeze` gives one
/// to a fullscreen transition: AppKit sizes it in the window's own step, so the picture can never trail the
/// window, nor leave a strip of it unpainted; the drawable is asked for from the same step once the view is
/// 1 % off it (`live_frame_changed`). Skathi's placement, which comes a page frame later, only keeps the
/// layer's other properties meanwhile. A laid-out picture (onboarding's) and the mini player keep the
/// placement's path: the page decides where their picture stands. Main thread.
pub fn live_follow(on: bool) {
    let Some(c) = CHILD.get() else { return };
    let v = c.view as *mut AnyObject;
    unsafe {
        if !on {
            if !LIVE.swap(false, Ordering::Relaxed) {
                return;
            }
            let _: () = msg_send![v, setAutoresizingMask: 0usize];
            live_frame_changed();
            if vlog() || log_on() {
                eprintln!("[fpui layer] t={:.0}ms live resize: placement again", ms());
            }
            return;
        }
        if FILLS.load(Ordering::Relaxed) || FROZEN.load(Ordering::Relaxed) || REFIT.load(Ordering::Relaxed) || !MAY_FOLLOW.load(Ordering::Relaxed) {
            return;
        }
        // FPUI_LIVE_FOLLOW=0: the placement's path through a live resize too, as before, for measuring against.
        if std::env::var("FPUI_LIVE_FOLLOW").is_ok_and(|v| v == "0") {
            return;
        }
        let sup: *mut AnyObject = msg_send![v, superview];
        let hidden: bool = msg_send![v, isHidden];
        if sup.is_null() || hidden {
            return;
        }
        // Only a picture that is the whole window: what the page placed anywhere else stays placed.
        let f: CGRect = msg_send![v, frame];
        let b: CGRect = msg_send![sup, bounds];
        let whole = f.origin.x.abs() < 0.5 && f.origin.y.abs() < 0.5 && (f.size.width - b.size.width).abs() < 0.5 && (f.size.height - b.size.height).abs() < 0.5;
        if !whole {
            return;
        }
        watch_frame(v);
        LIVE.store(true, Ordering::Relaxed);
        let _: () = msg_send![v, setAutoresizingMask: 2usize | 16usize]; // width | height sizable
    }
    if vlog() || log_on() {
        eprintln!("[fpui layer] t={:.0}ms live resize: the view follows the window", ms());
    }
}

/// The view's frame changed while a live resize is followed: the drawable is asked for at its size in the
/// window's step, once the view is more than [`slack`] off the drawable's size in either direction, and at
/// exactly its size when the steps stop for [`SETTLE_MS`] (the drag held still) and at the end. A drawable of
/// a new size is new IOSurfaces the window server registers (`CAImageQueueCommit`) while the step's own
/// commit and the page's next drawable wait on the same server; asked for at every step, that made the first
/// steps of a resize of a playing film late (KNOWN-ISSUES 97). Main thread.
fn live_frame_changed() {
    let Some(c) = CHILD.get() else { return };
    let (pw, ph) = view_px(c);
    if pw == 0 || ph == 0 {
        return;
    }
    let want = pw << 32 | ph;
    if LIVE.load(Ordering::Relaxed) {
        let gen = SETTLE.fetch_add(1, Ordering::Relaxed) + 1;
        let have = WANT.load(Ordering::Relaxed);
        let (hw, hh) = (((have >> 32) as f64).max(1.0), ((have & 0xffff_ffff) as f64).max(1.0));
        let off = (pw as f64 / hw - 1.0).abs().max((ph as f64 / hh - 1.0).abs());
        if off <= slack() {
            unsafe { fp_after_ms(SETTLE_MS, settle, gen) };
            return;
        }
    }
    if WANT.swap(want, Ordering::Relaxed) != want {
        if vlog() || log_on() {
            eprintln!("[fpui layer] t={:.0}ms live resize: view {pw}x{ph}", ms());
        }
        kick();
    }
}

/// The video view's size in device pixels. Main thread.
fn view_px(c: &Child) -> (u64, u64) {
    let f: CGRect = unsafe { msg_send![c.view as *mut AnyObject, frame] };
    let s = scale();
    ((f.size.width * s).round().max(0.0) as u64, (f.size.height * s).round().max(0.0) as u64)
}

/// How far a followed view may be from its drawable before a step asks for a new one: 1 %, so the picture
/// is scaled by at most that much (a step trailed by its drawable already was, KNOWN-ISSUES 75); 0.5 % kept
/// the late steps. `FPUI_FOLLOW_QUANT=<percent>`; 0 asks at every step, as before.
fn slack() -> f64 {
    static Q: OnceLock<f64> = OnceLock::new();
    *Q.get_or_init(|| std::env::var("FPUI_FOLLOW_QUANT").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(1.0).max(0.0) / 100.0)
}

/// After so long without a step, the drawable is asked for at the view's exact size.
const SETTLE_MS: f64 = 100.0;
/// Counts the followed steps: a settle is for the last of them only.
static SETTLE: AtomicU64 = AtomicU64::new(0);

/// `SETTLE_MS` after a step that kept the drawable's size. Main thread.
extern "C" fn settle(gen: u64) {
    if SETTLE.load(Ordering::Relaxed) != gen || !LIVE.load(Ordering::Relaxed) {
        return;
    }
    let Some(c) = CHILD.get() else { return };
    let (pw, ph) = view_px(c);
    let want = pw << 32 | ph;
    if pw > 0 && ph > 0 && WANT.swap(want, Ordering::Relaxed) != want {
        kick();
    }
}

extern "C" {
    /// backdrop.m: `f(arg)` on the main queue in `ms`.
    fn fp_after_ms(ms: f64, f: extern "C" fn(u64), arg: u64);
}

/// NSViewFrameDidChangeNotification of the video's view, observed once. Main thread.
unsafe fn watch_frame(v: *mut AnyObject) {
    static WATCHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if WATCHED.swap(true, Ordering::Relaxed) {
        return;
    }
    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSViewFrameDidChangeNotification: *mut AnyObject;
    }
    let _: () = msg_send![v, setPostsFrameChangedNotifications: true];
    let block = block2::RcBlock::new(|_: std::ptr::NonNull<AnyObject>| {
        if LIVE.load(Ordering::Relaxed) {
            live_frame_changed();
        }
    });
    let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
    let token: *mut AnyObject = msg_send![center, addObserverForName: NSViewFrameDidChangeNotification, object: v,
        queue: std::ptr::null_mut::<AnyObject>(), usingBlock: &*block];
    // Kept for the life of the app.
    let _: *mut AnyObject = msg_send![token, retain];
}

/// The page's views (Skathi's `GPUI…` siblings of the video's view) hidden for a fullscreen transition, and
/// the video layer's own background black meanwhile, for the bars. Hidden, not merely transparent: a
/// transparent page still presents a frame per display frame, and the layer's animation stalled behind
/// them (an enter held for 250 ms, measured s44). But AppKit takes the first responder from a view it hides
/// and does not give it back: in beta.13 every key after the first transition (F, Esc) reached the window,
/// not the page — no responder, a beep, the page's state out of step (measured, ui-port REPORT s44). So the
/// first responder is handed back to the page at once, and again when it is shown. Main thread.
unsafe fn set_page_hidden(sup: *mut AnyObject, video: *mut AnyObject, hidden: bool) {
    let subs: *mut AnyObject = msg_send![sup, subviews];
    let n: usize = msg_send![subs, count];
    for i in 0..n {
        let s: *mut AnyObject = msg_send![subs, objectAtIndex: i];
        if s == video {
            continue;
        }
        let cls: *const AnyObject = msg_send![s, class];
        let name: *mut AnyObject = msg_send![cls, description];
        let c: *const std::ffi::c_char = msg_send![name, UTF8String];
        if c.is_null() || !std::ffi::CStr::from_ptr(c).to_bytes().starts_with(b"GPUI") {
            continue;
        }
        let window: *mut AnyObject = msg_send![s, window];
        let was: *mut AnyObject = if window.is_null() { std::ptr::null_mut() } else { msg_send![window, firstResponder] };
        let _: () = msg_send![s, setHidden: hidden];
        if !window.is_null() {
            let now: *mut AnyObject = msg_send![window, firstResponder];
            // The page had it (or nobody has it now): the page gets it back.
            if now != was || now == window {
                let is_page = was == s || now == window;
                if is_page {
                    let _: bool = msg_send![window, makeFirstResponder: s];
                }
            }
        }
    }
    let layer: *mut AnyObject = msg_send![video, layer];
    if hidden {
        let black = CGColor::new_generic_gray(0.0, 1.0);
        let _: () = msg_send![layer, setBackgroundColor: &*black as *const CGColor];
    } else {
        let _: () = msg_send![layer, setBackgroundColor: std::ptr::null::<CGColor>()];
    }
}

/// While held, the view to its superview's bounds now (the custom fullscreen animation's steps:
/// autoresizing did not reach it in time). Main thread.
pub fn follow() {
    let Some(c) = CHILD.get() else { return };
    if !FROZEN.load(Ordering::Relaxed) {
        return;
    }
    unsafe {
        let v = c.view as *mut AnyObject;
        let sup: *mut AnyObject = msg_send![v, superview];
        if sup.is_null() {
            return;
        }
        // The window's size, not the superview's: Skathi resizes that one a frame or more later, and
        // the picture trailed the growing window by a black strip (measured).
        let window: *mut AnyObject = msg_send![v, window];
        let content: *mut AnyObject = if window.is_null() { sup } else { msg_send![window, contentView] };
        let cb: CGRect = msg_send![content, bounds];
        let b = CGRect::new(CGPoint::new(0.0, 0.0), cb.size);
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        let _: () = msg_send![v, setFrame: b];
        CATransaction::commit();
    }
}

/// The one real resize at the end of the transition.
pub fn thaw() {
    let Some(c) = CHILD.get() else { return };
    if !FROZEN.swap(false, Ordering::Relaxed) {
        return;
    }
    unsafe {
        // The layer keeps the transition's gravity, and its black, until a drawable of the new size is on
        // screen (`refit`). Until then its contents are the held drawable, of the other shape: with `resize`
        // set here, that one was stretched over the whole layer for the display frames before mpv's first
        // frame at the new size arrived (the picture over the whole screen on the way in, squeezed with its
        // bars on the way out; a frame or two in 2 of 6 entries paused and 2 of 12 exits, in a capture at
        // the display's rate). Fitted or filled, it is what the transition's last frame showed.
        REFIT.store(true, Ordering::Relaxed);
        // Skathi's placement owns the frame again.
        let v = c.view as *mut AnyObject;
        let _: () = msg_send![v, setAutoresizingMask: 0usize];
        let sup: *mut AnyObject = msg_send![v, superview];
        if !sup.is_null() {
            set_page_hidden(sup, v, false);
            let black = CGColor::new_generic_gray(0.0, 1.0);
            let _: () = msg_send![&*c.layer, setBackgroundColor: &*black as *const CGColor];
        }
    }
    let want = HELD.load(Ordering::Relaxed);
    if WANT.swap(want, Ordering::Relaxed) != want {
        if let Some(k) = KICK.get() {
            k();
        }
    }
    eprintln!("[fpui fs] t={:.0}ms thaw to {:?}", ms(), wanted_size(&c.layer));
}

/// Before a drawable is presented: the first one of the size `thaw` asked for ends the transition's
/// gravity once it is on screen (fullscreen.m `fpui_fs_when_shown`). Render thread.
fn refit_after(drawable: *mut c_void, size: (usize, usize)) {
    let Some(c) = CHILD.get() else { return };
    let (w, h) = wanted_size(&c.layer);
    if REFIT.load(Ordering::Relaxed) && size == (w as usize, h as usize) {
        unsafe { fpui_fs_when_shown(drawable, refit) };
    }
}

/// The drawable is the layer's size again: the layer stretches its contents to its bounds, as outside a
/// transition (a resize by the pointer, where the drawable trails the layer by a frame). Main thread.
extern "C" fn refit() {
    let Some(c) = CHILD.get() else { return };
    if FROZEN.load(Ordering::Relaxed) || !REFIT.swap(false, Ordering::Relaxed) {
        return;
    }
    unsafe {
        set_gravity(c, rest_gravity());
        let _: () = msg_send![&*c.layer, setBackgroundColor: std::ptr::null::<CGColor>()];
    }
    if std::env::var_os("FPUI_FS_LOG").is_some() {
        eprintln!("[fpui fs] t={:.0}ms refit", ms());
    }
}

extern "C" {
    fn fpui_fs_when_shown(drawable: *mut c_void, then: extern "C" fn());
    fn fp_resize_begin(w: u32, h: u32);
    fn fp_resize_present(timeout_ms: f64) -> std::ffi::c_int;
    fn fp_resize_reset();
    fn fp_resize_hold(drawable: *mut c_void, w: u32, h: u32) -> std::ffi::c_int;
    fn fp_resize_ready(drawable: *mut c_void);
}

/// How long a placement waits for the new size's drawable (ms). mpv draws the demo's picture in 1 to 5 ms
/// (measured, `[v] frame ... render`); one that takes longer is presented when the turn's transaction has
/// been committed.
const RESIZE_WAIT_MS: f64 = 12.0;
/// backdrop.m is following sizes (`fp_resize_begin` was called and not reset).
static FOLLOWED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether a new size's first drawable is presented with the layer's new frame, by the placement, and not
/// by the render thread as soon as it is drawn (backdrop.m `fp_resize_begin`): for a picture laid out in the
/// window, where a drawable ahead of its layer is the picture at another scale than the window on screen
/// calls for (measured in onboarding, a driven resize: 28 to 31 of 390 captured frames over 1 % off, up to
/// 5.3 %, the sun back at its size only when the resize ended). A film is presented at once, as it was.
/// `FPUI_RESIZE_SYNC=0`: nothing waits.
fn sized_with_frame() -> bool {
    FILLS.load(Ordering::Relaxed) && !FROZEN.load(Ordering::Relaxed) && !REFIT.load(Ordering::Relaxed) && sync_on()
}

fn sync_on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("FPUI_RESIZE_SYNC").map_or(true, |v| v != "0"))
}

/// A fullscreen transition's drawable is a size of its own, and a film's is presented as it comes: sizes
/// are not followed from here on. Any thread.
fn unfollow() {
    if FOLLOWED.swap(false, Ordering::Relaxed) {
        unsafe { fp_resize_reset() };
    }
}

/// What `first_of_size` found.
#[derive(PartialEq, Clone, Copy)]
enum Sized {
    /// Sizes are not followed, or this is a later drawable of the layer's size: presented as ever.
    No,
    /// The placement is waiting for it: the caller commits its command buffer and calls `sized_ready`.
    Held,
    /// The first of its size, the placement no longer waiting: presented now, not held for the page.
    Now,
    /// Of a size the layer no longer has: the caller commits and does not present.
    Stale,
}

/// Render thread, before presenting `drawable`. A drawable of the page's still held is let go first, or it
/// would be shown after this later one.
fn first_of_size(drawable: *mut c_void, size: (usize, usize)) -> Sized {
    match unsafe { fp_resize_hold(drawable, size.0 as u32, size.1 as u32) } {
        0 => Sized::No,
        3 => Sized::Stale,
        k => {
            crate::backdrop::flush_for_resize();
            if k == 1 { Sized::Held } else { Sized::Now }
        }
    }
}

/// Render thread: the kept drawable's work is on its way to the GPU; the placement may present it.
fn sized_ready(cb: &ProtocolObject<dyn MTLCommandBuffer>, drawable: *mut c_void) {
    cb.commit();
    cb.waitUntilScheduled();
    unsafe { fp_resize_ready(drawable) };
}

/// `FPUI_FOLLOW_LOG=1` (KNOWN-ISSUES 97): at each of the window's steps (pinch.m's frame line), the video
/// view's frame against its superview's bounds and the drawable size asked for; with `[follow] present` and
/// `shown` (bench.m), when each video drawable was presented and reached the screen, and its size.
fn follow_log() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("FPUI_FOLLOW_LOG").is_ok_and(|v| v == "1"))
}

extern "C" {
    fn fp_follow_watch(drawable: *mut c_void);
}

/// pinch.m, at each frame the window takes (`FPUI_PINCH_LOG`). Main thread.
#[unsafe(no_mangle)]
pub extern "C" fn fp_follow_step() {
    if !follow_log() {
        return;
    }
    let Some(c) = CHILD.get() else { return };
    unsafe {
        let v = c.view as *mut AnyObject;
        let sup: *mut AnyObject = msg_send![v, superview];
        if sup.is_null() {
            return;
        }
        let f: CGRect = msg_send![v, frame];
        let b: CGRect = msg_send![sup, bounds];
        let w = WANT.load(Ordering::Relaxed);
        eprintln!(
            "[follow] step t={:.2} bounds {:.0}x{:.0} view {:.0},{:.0} {:.0}x{:.0} want {}x{} live {}",
            ms(), b.size.width, b.size.height, f.origin.x, f.origin.y, f.size.width, f.size.height, w >> 32, w & 0xffff_ffff,
            LIVE.load(Ordering::Relaxed) as u8
        );
    }
}

/// Quitting (quit.rs): the picture goes with the window, whatever mpv still draws. Main thread.
pub fn hide() {
    let Some(c) = CHILD.get() else { return };
    unsafe {
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        // The whole window goes first, in the same transaction: hiding the layer alone left the
        // page (bars, the window's outline) over the desktop until Skathi's own teardown closed
        // the window. Only a quit or the main window's close calls this, so nothing asks it back.
        let window: *mut AnyObject = msg_send![c.view as *mut AnyObject, window];
        if !window.is_null() {
            let _: () = msg_send![window, orderOut: std::ptr::null::<AnyObject>()];
        }
        let _: () = msg_send![c.view as *mut AnyObject, setHidden: true];
        CATransaction::commit();
    }
}

/// The layer's view frame and drawable size, for `FPUI_FS_LOG` (live_resize.rs). Main thread.
pub fn geometry() -> String {
    let Some(c) = CHILD.get() else { return "no layer".into() };
    unsafe {
        let f: CGRect = msg_send![c.view as *mut AnyObject, frame];
        let d = c.layer.drawableSize();
        format!("layer view {:.0},{:.0} {:.0}x{:.0} drawable {:.0}x{:.0}", f.origin.x, f.origin.y, f.size.width, f.size.height, d.width, d.height)
    }
}

/// Called after a placement changes the size: the render thread draws again at once.
/// A redraw of the picture (glass.rs: a paused picture under a bar that moved).
pub fn kick() {
    if let Some(k) = KICK.get() {
        k();
    }
}

pub static KICK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

pub fn get() -> Option<&'static Child> {
    CHILD.get()
}

/// The window the video's view is in now: the player's, or Skathi's panel that takes its content while the
/// window floats (morph.rs). Null before the first attach. Main thread.
pub fn window() -> *mut AnyObject {
    let Some(c) = CHILD.get() else { return std::ptr::null_mut() };
    unsafe { msg_send![c.view as *mut AnyObject, window] }
}

/// The video's view, for a layer that goes right over it (preview_layer.rs). Null before the first
/// attach. Main thread.
pub fn view() -> *mut AnyObject {
    CHILD.get().map_or(std::ptr::null_mut(), |c| c.view as *mut AnyObject)
}

/// The layer's scale (device px per CSS px), from its placement or its window (f64 bits).
static SCALE: AtomicU64 = AtomicU64::new(0x4000_0000_0000_0000); // 2.0

/// Device px per CSS px of the video's box: the drawable is the box in device px (backdrop.rs's strip).
pub fn scale() -> f64 {
    f64::from_bits(SCALE.load(Ordering::Relaxed))
}

pub fn headroom() -> f64 {
    f64::from_bits(HEADROOM.load(Ordering::Relaxed))
}

pub fn ms() -> f64 {
    T0.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

/// [`ms`] for the Objective-C logs (bench.m, fullscreen.m), so every log shares one clock.
#[unsafe(no_mangle)]
pub extern "C" fn fp_now_ms() -> f64 {
    ms()
}

fn log_on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("FPUI_LAYER_LOG").is_ok_and(|v| v == "1"))
}

/// `FPUI_VIDEO_LOG=1`: one `[v]` line per video frame at each step of its way to the screen (the
/// render thread's wait for a drawable and mpv's render, mpv.rs; the present call or the hold, here;
/// a held drawable's release, backdrop.m), to measure the video's own gaps, as against the page's.
pub fn vlog() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("FPUI_VIDEO_LOG").is_ok_and(|v| v == "1"))
}

/// Section 27: `Builder::on_display_change` (UI thread). The layer decides HDR by `hdr` and
/// `potential_headroom`, as skathi's docs say (`headroom` stays 1.0 until EDR is on screen).
pub fn display_changed(window: u64, d: skathi::SurfaceDisplay) {
    let h = if d.hdr { (d.potential_headroom.max(d.headroom) as f64).max(1.0) } else { 1.0 };
    HEADROOM.store(h.to_bits(), Ordering::Relaxed);
    eprintln!(
        "[fpui display] t={:.0}ms window {window}: known {} hdr {} headroom {:.2} potential {:.2} output {:.2}/{} sdr_white {:?} peak {:?} refresh {:?} -> mpv headroom {h:.2}",
        ms(), d.known, d.hdr, d.headroom, d.potential_headroom, d.output_headroom, d.output_hdr, d.sdr_white_nits, d.peak_nits, d.refresh_hz
    );
}

/// The layer under `<sk-layer name="video">`. One element, one mpv picture: every instance drives
/// the one CAMetalLayer.
pub struct VideoLayer;

impl skathi::Layer for VideoLayer {
    /// `FPUI_GLASS=slang` (the default): mpv's picture as the backdrop of the page's effects
    /// (backdrop.rs).
    fn picture(&mut self) -> Option<skathi::SurfaceHandle> {
        crate::backdrop::picture().cloned()
    }

    /// Present-with-page: a drawable held for the page goes with the frame that took its picture.
    fn frame_submitted(&mut self, frame: skathi::LayerFrame) {
        // FPUI_PAGE_LOG: every page frame's submit on the native clock (frame pacing, main-thread stalls).
        static PAGE_LOG: OnceLock<bool> = OnceLock::new();
        if *PAGE_LOG.get_or_init(|| std::env::var("FPUI_PAGE_LOG").is_ok()) {
            let target = frame.target_present_at.map_or(-1.0, |t| (t as f64 - skathi::monotonic_ns() as f64) / 1e6);
            eprintln!("[page] submitted t={:.2} seq {} picture {:?} target in {target:.1} ms", ms(), frame.sequence, frame.picture);
            if let Some(p) = frame.picture {
                crate::backdrop::page_log_submit(p, frame.submitted_at);
            }
        }
        crate::backdrop::page_submitted(frame.sequence, frame.picture, frame.target_present_at);
    }

    fn attach(&mut self, host: &skathi::LayerHost) {
        let n = ATTACHES.fetch_add(1, Ordering::Relaxed) + 1;
        let Some(RawWindowHandle::AppKit(a)) = host.handle else {
            eprintln!("[fpui layer] t={:.0}ms attach #{n}: window {} without an AppKit handle", ms(), host.window);
            return;
        };
        let skview = a.ns_view.as_ptr() as *mut AnyObject;
        unsafe {
            let superview: *mut AnyObject = msg_send![skview, superview];
            let window: *mut AnyObject = msg_send![skview, window];
            if superview.is_null() {
                eprintln!("[fpui layer] t={:.0}ms attach #{n}: the page's view has no superview", ms());
                return;
            }
            let c = match CHILD.get() {
                Some(c) => c,
                None => match make(window) {
                    Ok(c) => {
                        let _ = CHILD.set(c);
                        let c = CHILD.get().unwrap();
                        // A cover asked for before the layer existed.
                        apply_cover(c);
                        c
                    }
                    Err(e) => {
                        eprintln!("[fpui layer] attach #{n}: {e}");
                        return;
                    }
                },
            };
            let v = c.view as *mut AnyObject;
            let old: *mut AnyObject = msg_send![v, superview];
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            if !old.is_null() {
                let _: () = msg_send![v, removeFromSuperview];
            }
            let _: () = msg_send![superview, addSubview: v, positioned: -1isize, relativeTo: skview];
            let _: () = msg_send![v, setHidden: true];
            if !window.is_null() {
                crate::backdrop::watch_window(window as *mut c_void);
                let scale: f64 = msg_send![window, backingScaleFactor];
                c.layer.setContentsScale(scale);
                SCALE.store(scale.max(0.01).to_bits(), Ordering::Relaxed);
            }
            CATransaction::commit();
            let flipped: bool = msg_send![superview, isFlipped];
            let sklayer: *mut AnyObject = msg_send![skview, layer];
            let skmax: usize = if sklayer.is_null() { 0 } else { msg_send![sklayer, maximumDrawableCount] };
            eprintln!("[fpui layer] page view's layer maximumDrawableCount {skmax}");
            let wcls: *const AnyObject = if window.is_null() { std::ptr::null() } else { msg_send![window, class] };
            let wname = if wcls.is_null() { "?".to_string() } else {
                let s: *mut AnyObject = msg_send![window, className];
                let p: *const std::ffi::c_char = msg_send![s, UTF8String];
                std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
            };
            eprintln!(
                "[fpui layer] t={:.0}ms attach #{n}: window {} ({wname} {:p}), page view {:p}, superview {:p} flipped {flipped}, moved from {:p}",
                ms(), host.window, window, skview, superview, old
            );
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        let Some(c) = CHILD.get() else { return };
        let v = c.view as *mut AnyObject;
        let Some(p) = placement else {
            let n = HIDES.fetch_add(1, Ordering::Relaxed) + 1;
            unsafe {
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                let _: () = msg_send![v, setHidden: true];
                CATransaction::commit();
            }
            eprintln!("[fpui layer] t={:.0}ms hide #{n}", ms());
            return;
        };
        let n = PLACES.fetch_add(1, Ordering::Relaxed) + 1;
        // Through a fullscreen transition the view follows the window (`freeze`/`follow`), not
        // Skathi's layout, which lags it: only the size is kept for `thaw`.
        if FROZEN.load(Ordering::Relaxed) {
            let (pw, ph) = (p.bounds[2].round().max(0.0) as u64, p.bounds[3].round().max(0.0) as u64);
            HELD.store(pw << 32 | ph, Ordering::Relaxed);
            return;
        }
        // Through a live resize the view follows the window (`live_follow`): the placement, a page frame
        // behind it, keeps the layer's other properties only.
        if LIVE.load(Ordering::Relaxed) {
            let s = p.scale.max(0.01) as f64;
            SCALE.store(s.to_bits(), Ordering::Relaxed);
            unsafe {
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                let _: () = msg_send![v, setHidden: false];
                c.layer.setContentsScale(s);
                c.layer.setOpacity(p.opacity);
                CATransaction::commit();
            }
            return;
        }
        unsafe {
            let sup: *mut AnyObject = msg_send![v, superview];
            if sup.is_null() {
                return;
            }
            let sb: CGRect = msg_send![sup, bounds];
            let flipped: bool = msg_send![sup, isFlipped];
            let s = p.scale.max(0.01) as f64;
            SCALE.store(s.to_bits(), Ordering::Relaxed);
            let [x, y, w, h] = p.bounds.map(|v| v as f64 / s);
            let fy = if flipped { y } else { sb.size.height - y - h };
            let frame = CGRect::new(CGPoint::new(x, fy), CGSize::new(w.max(0.0), h.max(0.0)));
            // A laid-out picture's first drawable of a new size is presented by this placement, with the
            // frame (backdrop.m `fp_resize_begin`): the render thread hears of the size now and draws it.
            let (pw, ph) = (p.bounds[2].round().max(0.0) as u64, p.bounds[3].round().max(0.0) as u64);
            let with_frame = sized_with_frame() && pw > 0 && ph > 0 && WANT.load(Ordering::Relaxed) != (pw << 32 | ph);
            if with_frame {
                fp_resize_begin(pw as u32, ph as u32);
                FOLLOWED.store(true, Ordering::Relaxed);
                WANT.store(pw << 32 | ph, Ordering::Relaxed);
                kick();
            } else if !sized_with_frame() {
                unfollow();
            }
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            let _: () = msg_send![v, setFrame: frame];
            let _: () = msg_send![v, setHidden: false];
            if with_frame {
                let came = fp_resize_present(RESIZE_WAIT_MS);
                if log_on() || vlog() {
                    let how = match came {
                        1 => "went with its frame",
                        0 => "did not come in time: follows its frame",
                        _ => "follows its frame (the turn's transaction has one)",
                    };
                    eprintln!("[fpui layer] t={:.0}ms a {pw}x{ph} drawable {how}", ms());
                }
            }
            c.layer.setContentsScale(s);
            c.layer.setOpacity(p.opacity);
            let r = p.radii[0] as f64 / s;
            c.layer.setCornerRadius(r);
            c.layer.setMasksToBounds(r > 0.0);
            CATransaction::commit();
        }
        let (pw, ph) = (p.bounds[2].round().max(0.0) as u64, p.bounds[3].round().max(0.0) as u64);
        let want = pw << 32 | ph;
        let resized = WANT.swap(want, Ordering::Relaxed) != want;
        if resized {
            if let Some(k) = KICK.get() {
                k();
            }
        }
        if log_on() || n <= 3 {
            eprintln!(
                "[fpui layer] t={:.0}ms place #{n}: bounds {:?} clip {:?} radii {:?} scale {} opacity {}",
                ms(), p.bounds, p.clip, p.radii, p.scale, p.opacity
            );
        }
    }
}

/// Main thread: the layer and its hosting view, made at the first attach.
unsafe fn make(window: *mut AnyObject) -> Result<Child, String> {
    let device = MTLCreateSystemDefaultDevice().ok_or("no Metal device")?;
    let layer = CAMetalLayer::new();
    layer.setDevice(Some(&device));
    layer.setOpaque(true);
    if !window.is_null() {
        let scale: f64 = msg_send![window, backingScaleFactor];
        layer.setContentsScale(scale);
    }
    // Section 30 (b): 2, was 3. mpv renders its first frames back to back at playback start, and with 3 allowed Core
    // Animation grew the pool to 3 (sometimes 4) screen-sized drawables, which it then kept for the layer's life
    // (section 28 footnote 1: 26 MiB each at 3456x1994; more often under the cheaper P1 set). At 2: 2 in every
    // measured run, 1080p and PQ, cadence unchanged. FPUI_CHILD_DRAWABLES=3 gives the old pool back.
    layer.setMaximumDrawableCount(drawable_count());
    layer.setAllowsNextDrawableTimeout(true);
    configure(&layer, false);
    // Drawables MoltenVK can import, and the copy route can blit into: set before the first drawable
    // exists (set later through the main queue, the first drawables were still framebuffer-only).
    // A framebuffer-only drawable's IOSurface is '&BGA' / '&RhA' (lossless-compressed), which MoltenVK
    // 1.4.2's VkImportMetalIOSurfaceInfoEXT refuses with VK_ERROR_INITIALIZATION_FAILED on every
    // frame; without framebufferOnly it is 'BGRA' / 'RGhA' and imports (measured, both formats).
    // Section 30 measured with FPUI_CHILD_FBO=0 set by every script, so this was off there and on by
    // default everywhere else. FPUI_CHILD_FBO=1 keeps Core Animation's default, only to reproduce that.
    if !std::env::var("FPUI_CHILD_FBO").is_ok_and(|v| v == "1") {
        layer.setFramebufferOnly(false);
    }
    let black = CGColor::new_srgb(0.0, 0.0, 0.0, 1.0);
    layer.setBackgroundColor(Some(&black));
    let v: *mut AnyObject = msg_send![class!(NSView), alloc];
    let v: *mut AnyObject = msg_send![v, initWithFrame: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1.0, 1.0))];
    let _: () = msg_send![v, setLayer: &*layer];
    let _: () = msg_send![v, setWantsLayer: true];
    let queue = device.newCommandQueue().ok_or("no command queue")?;
    Ok(Child { layer, queue, view: v as usize })
}

/// The layer's pool of drawables (`make`): 2, or `FPUI_CHILD_DRAWABLES`.
fn drawable_count() -> usize {
    std::env::var("FPUI_CHILD_DRAWABLES").ok().and_then(|v| v.parse().ok()).unwrap_or(2)
}

/// SDR: BGRA8Unorm, sRGB. HDR: RGBA16Float, extended linear sRGB, EDR.
pub fn configure(layer: &CAMetalLayer, hdr: bool) {
    unsafe {
        if hdr && crate::mpv::hdr_pq() {
            // As bare mpv with `target-colorspace-hint` (MoltenVK's HDR10_ST2084): mpv writes PQ, the
            // layer says so, and macOS maps it to the display's headroom as QuickTime does (REPORT s39).
            // 10-bit, as MoltenVK's HDR10_ST2084 swapchain: a half-float drawable tagged PQ came out with
            // the shadows crushed (dark frame median 0.0029 against QuickTime's 0.0216; 10-bit 0.0216,
            // measured, s39). FPUI_HDR_FMT=16 keeps half float.
            let ten = std::env::var("FPUI_HDR_FMT").map_or(true, |v| v != "16");
            layer.setPixelFormat(if ten { MTLPixelFormat::BGR10A2Unorm } else { MTLPixelFormat::RGBA16Float });
            let cs = CGColorSpace::with_name(Some(objc2_core_graphics::kCGColorSpaceITUR_2100_PQ));
            layer.setColorspace(cs.as_deref());
            layer.setWantsExtendedDynamicRangeContent(true);
            // HDR10, 0-10000 nits, 100 nits = 1.0: what bare mpv's layer carries (measured, s39).
            let md: *mut AnyObject = msg_send![class!(CAEDRMetadata), HDR10MetadataWithMinLuminance: 0.0f32,
                maxLuminance: 10000.0f32, opticalOutputScale: 100.0f32];
            let _: () = msg_send![layer, setEDRMetadata: md];
        } else if hdr {
            layer.setPixelFormat(MTLPixelFormat::RGBA16Float);
            let cs = CGColorSpace::with_name(Some(objc2_core_graphics::kCGColorSpaceExtendedLinearSRGB));
            layer.setColorspace(cs.as_deref());
            layer.setWantsExtendedDynamicRangeContent(true);
            let _: () = msg_send![layer, setEDRMetadata: std::ptr::null_mut::<AnyObject>()];
        } else {
            let _: () = msg_send![layer, setEDRMetadata: std::ptr::null_mut::<AnyObject>()];
            layer.setPixelFormat(MTLPixelFormat::BGRA8Unorm);
            let cs = CGColorSpace::with_name(Some(objc2_core_graphics::kCGColorSpaceSRGB));
            layer.setColorspace(cs.as_deref());
            layer.setWantsExtendedDynamicRangeContent(false);
        }
    }
}

/// The drawable size the layer's bounds call for, in pixels.
pub fn wanted_size(_layer: &CAMetalLayer) -> (u32, u32) {
    let w = WANT.load(Ordering::Relaxed);
    ((w >> 32) as u32, (w & 0xffff_ffff) as u32)
}

pub fn set_drawable_size(layer: &CAMetalLayer, size: (u32, u32)) {
    let have = layer.drawableSize();
    if have.width as u32 != size.0 || have.height as u32 != size.1 {
        layer.setDrawableSize(CGSize::new(size.0 as f64, size.1 as f64));
    }
}

/// An IOSurface's pixel format as its four characters ('BGRA', '&BGA', …), for the logs.
pub fn iosurface_format(surface: *mut c_void) -> String {
    extern "C" {
        fn IOSurfaceGetPixelFormat(buffer: *mut c_void) -> u32;
    }
    if surface.is_null() {
        return "none".into();
    }
    let f = unsafe { IOSurfaceGetPixelFormat(surface) };
    f.to_be_bytes().iter().map(|&b| if b.is_ascii_graphic() { b as char } else { '?' }).collect()
}

/// The drawable texture's IOSurface (CoreAnimation's), or null.
pub fn drawable_iosurface(d: &ProtocolObject<dyn CAMetalDrawable>) -> *mut c_void {
    unsafe {
        let tex = d.texture();
        msg_send![&*tex, iosurface]
    }
}

/// GPU: wait for `value` on `event` (mpv's release), then present `drawable`.
pub fn present_after(c: &Child, drawable: &ProtocolObject<dyn CAMetalDrawable>, event: *mut c_void, value: u64) -> bool {
    unsafe {
        if follow_log() {
            fp_follow_watch(drawable as *const _ as *mut c_void);
        }
        let Some(cb) = c.queue.commandBuffer() else { return false };
        let _: () = msg_send![&*cb, encodeWaitForEvent: event as *mut AnyObject, value: value];
        let tex = drawable.texture();
        refit_after(drawable as *const _ as *mut c_void, (tex.width(), tex.height()));
        crate::glass::on_present(
            Retained::as_ptr(&cb) as *mut c_void,
            drawable as *const _ as *mut c_void,
            Retained::as_ptr(&tex) as *mut c_void,
        );
        let hold = crate::backdrop::take_hold();
        if vlog() {
            eprintln!("[v] present t={:.2} d={:p} {}", ms(), drawable as *const _ as *const c_void, if hold.is_some() { "held" } else { "direct" });
        }
        // A new size's first drawable goes with the layer's frame for it, whatever the page holds: kept for
        // the placement to present, or presented at once when the placement no longer waits; one of a size
        // the layer has left is not shown (`sized_with_frame`). The page's hold would keep it for a page
        // frame, and the page frame of this size is already out.
        let first = first_of_size(drawable as *const _ as *mut c_void, (tex.width(), tex.height()));
        match if first == Sized::No { hold } else { None } {
            // Present-with-page: presented right after the page frame that took its picture
            // (backdrop.rs).
            Some(seq) => {
                cb.commit();
                crate::backdrop::hold(drawable as *const _ as *mut c_void, seq);
            }
            None if first == Sized::Held => sized_ready(&cb, drawable as *const _ as *mut c_void),
            None if first == Sized::Stale => cb.commit(),
            // Never ahead of a held drawable presented for a later time (backdrop.rs).
            None => match crate::backdrop::not_before() {
                t if t > 0.0 => {
                    cb.presentDrawable_atTime(ProtocolObject::from_ref(drawable), t);
                    cb.commit();
                }
                _ => {
                    cb.presentDrawable(ProtocolObject::from_ref(drawable));
                    cb.commit();
                }
            },
        }
        true
    }
}

/// Copy mode (`FPUI_CHILD_COPY=1`): wait for mpv, blit our slot's texture into the drawable,
/// signal `signal` on the slot's event (the slot is free again), present.
pub fn copy_present(
    c: &Child,
    drawable: &ProtocolObject<dyn CAMetalDrawable>,
    src: &ProtocolObject<dyn objc2_metal::MTLTexture>,
    event: *mut c_void,
    wait: u64,
    signal: u64,
) -> bool {
    use objc2_metal::{MTLBlitCommandEncoder, MTLCommandEncoder};
    unsafe {
        let Some(cb) = c.queue.commandBuffer() else { return false };
        let _: () = msg_send![&*cb, encodeWaitForEvent: event as *mut AnyObject, value: wait];
        let Some(blit) = cb.blitCommandEncoder() else { return false };
        let dst = drawable.texture();
        blit.copyFromTexture_toTexture(src, &dst);
        blit.endEncoding();
        refit_after(drawable as *const _ as *mut c_void, (dst.width(), dst.height()));
        crate::glass::on_present(
            Retained::as_ptr(&cb) as *mut c_void,
            drawable as *const _ as *mut c_void,
            Retained::as_ptr(&dst) as *mut c_void,
        );
        let _: () = msg_send![&*cb, encodeSignalEvent: event as *mut AnyObject, value: signal];
        let hold = crate::backdrop::take_hold();
        if vlog() {
            eprintln!("[v] present t={:.2} d={:p} {}", ms(), drawable as *const _ as *const c_void, if hold.is_some() { "held" } else { "direct" });
        }
        // A new size's first drawable goes with the layer's frame for it, whatever the page holds: kept for
        // the placement to present, or presented at once when the placement no longer waits; one of a size
        // the layer has left is not shown (`sized_with_frame`). The page's hold would keep it for a page
        // frame, and the page frame of this size is already out.
        let first = first_of_size(drawable as *const _ as *mut c_void, (dst.width(), dst.height()));
        match if first == Sized::No { hold } else { None } {
            // Present-with-page: presented right after the page frame that took its picture
            // (backdrop.rs).
            Some(seq) => {
                cb.commit();
                crate::backdrop::hold(drawable as *const _ as *mut c_void, seq);
            }
            None if first == Sized::Held => sized_ready(&cb, drawable as *const _ as *mut c_void),
            None if first == Sized::Stale => cb.commit(),
            // Never ahead of a held drawable presented for a later time (backdrop.rs).
            None => match crate::backdrop::not_before() {
                t if t > 0.0 => {
                    cb.presentDrawable_atTime(ProtocolObject::from_ref(drawable), t);
                    cb.commit();
                }
                _ => {
                    cb.presentDrawable(ProtocolObject::from_ref(drawable));
                    cb.commit();
                }
            },
        }
        true
    }
}

/// Copy mode: a Metal texture on our slot's IOSurface.
pub fn texture_on(c: &Child, iosurface: *mut c_void, w: u32, h: u32, hdr: bool) -> Option<Retained<ProtocolObject<dyn objc2_metal::MTLTexture>>> {
    use objc2_metal::{MTLTextureDescriptor, MTLTextureUsage};
    unsafe {
        let device = c.queue.device();
        let fmt = if hdr { MTLPixelFormat::RGBA16Float } else { MTLPixelFormat::BGRA8Unorm };
        let desc = MTLTextureDescriptor::texture2DDescriptorWithPixelFormat_width_height_mipmapped(fmt, w as usize, h as usize, false);
        desc.setUsage(MTLTextureUsage::ShaderRead);
        let t: Option<Retained<ProtocolObject<dyn objc2_metal::MTLTexture>>> =
            msg_send![&*device, newTextureWithDescriptor: &*desc, iosurface: iosurface, plane: 0usize];
        t
    }
}
