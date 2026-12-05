// mpv's drawable as the picture of `<sk-layer name="video">` (Skathi's `Layer::picture`, #129):
// while a backdrop effect reads it, each drawable is handed to the picture surface in the command
// buffer that presents it. Skathi copies it on a queue of its own after a GPU wait on our event,
// which this command buffer signals once the frame is written, so nothing waits on the CPU.
//
// The strip (FPUI_GLASS_STRIP, backdrop.rs): only the drawable's bottom rows are handed over, copied
// into a ring of three textures of the strip's size; the `<sk-layer>` fits that picture with
// `object-fit: contain; object-position: 50% 100%`, so it lands on the bottom of the video's box.
// The whole picture (strip 0, or a strip as tall as the drawable) goes as the drawable itself for
// SDR. HDR drawables (BGR10A2Unorm, PQ) are mapped, strip only, into the 8-bit ring: PQ to linear
// BT.709 with SDR white at 100 nits, identity to 0.8 and a shoulder above, sRGB-encoded. The window
// stays SDR, and Skathi takes 8-bit sRGB or half-float frames only; a half-float frame would be
// clipped at 1.0 in an SDR window.
#import <Metal/Metal.h>
#import <os/lock.h>
#include <stdio.h>
#include <stdlib.h>

#define RING 3
// The ring is the render thread's, except `fp_backdrop_trim` (the watch thread): under this lock.
static os_unfair_lock sRingLock = OS_UNFAIR_LOCK_INIT;
static id<MTLTexture> sRing[RING];
// Each slot's texture lies in a buffer of its own, kept while it is large enough: the strip changes
// width at every step of an animated resize (measured: a new texture per frame, 30 in a 0.6 s
// resize), and a new view on the same memory costs no allocation. Grown with 25 % to spare.
static id<MTLBuffer> sBuf[RING];
static uint64_t sRelease[RING]; // the release value Skathi's copy of each slot signals
static int sNext;
static id<MTLSharedEvent> sEvent;
static uint64_t sSignal;
static id<MTLComputePipelineState> sPq;
static int sPqFailed;

static NSString *const kPqKernel = @
"#include <metal_stdlib>\n"
"using namespace metal;\n"
"static float3 pq_to_nits(float3 e) {\n"
"  const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;\n"
"  float3 p = pow(clamp(e, 0., 1.), 1. / m2);\n"
"  return pow(max(p - c1, 0.) / (c2 - c3 * p), 1. / m1) * 10000.;\n"
"}\n"
"static float3 bt2020_to_709(float3 c) {\n"
"  return float3(dot(c, float3(1.6605, -0.5876, -0.0728)),\n"
"                dot(c, float3(-0.1246, 1.1329, -0.0083)),\n"
"                dot(c, float3(-0.0182, -0.1006, 1.1187)));\n"
"}\n"
"static float3 to_sdr(float3 c) {\n"
"  c = max(c, 0.);\n"
"  float m = max(max(c.r, c.g), c.b);\n"
"  if (m <= 0.8) return c;\n"
"  float k = 0.8 + 0.2 * (1. - exp(-(m - 0.8) / 0.2));\n"
"  return c * (k / m);\n"
"}\n"
"static float3 linear_to_srgb(float3 c) {\n"
"  return select(1.055 * pow(c, 1. / 2.4) - 0.055, c * 12.92, c <= 0.0031308);\n"
"}\n"
"// dst is the strip; it starts `top` rows down the drawable.\n"
"kernel void fp_pq_to_srgb(texture2d<float, access::read> src [[texture(0)]],\n"
"                          texture2d<float, access::write> dst [[texture(1)]],\n"
"                          constant uint &top [[buffer(0)]],\n"
"                          uint2 at [[thread_position_in_grid]]) {\n"
"  if (at.x >= dst.get_width() || at.y >= dst.get_height()) return;\n"
"  float3 lin = bt2020_to_709(pq_to_nits(src.read(uint2(at.x, at.y + top)).rgb) / 100.);\n"
"  dst.write(float4(linear_to_srgb(saturate(to_sdr(lin))), 1.), at);\n"
"}\n";

static id<MTLComputePipelineState> pq_pipeline(id<MTLDevice> dev) {
    if (sPq || sPqFailed) return sPq;
    NSError *err = nil;
    id<MTLLibrary> lib = [dev newLibraryWithSource:kPqKernel options:nil error:&err];
    id<MTLFunction> f = [lib newFunctionWithName:@"fp_pq_to_srgb"];
    if (f) sPq = [dev newComputePipelineStateWithFunction:f error:&err];
    if (!sPq) {
        sPqFailed = 1;
        NSLog(@"[fpui backdrop] the PQ mapping kernel did not build: %@", err);
    }
    return sPq;
}

/// The bytes our ring holds now.
long fp_backdrop_bytes(void) {
    long n = 0;
    os_unfair_lock_lock(&sRingLock);
    for (int i = 0; i < RING; i++) if (sBuf[i]) n += (long)sBuf[i].length;
    os_unfair_lock_unlock(&sRingLock);
    return n;
}

/// The drawable texture's size, for comparing with the frame the picture keeps.
void fp_backdrop_tex_size(void *texp, uint32_t *w, uint32_t *h) {
    id<MTLTexture> t = (__bridge id<MTLTexture>)texp;
    *w = (uint32_t)t.width;
    *h = (uint32_t)t.height;
}

/// Drops the ring textures Skathi's copies are done with (`released`: its release event's value).
/// Nothing has read the picture for a while; Skathi keeps the last frame in a texture of its own.
void fp_backdrop_trim(uint64_t released) {
    os_unfair_lock_lock(&sRingLock);
    for (int i = 0; i < RING; i++)
        if (sRing[i] && sRelease[i] <= released) { sRing[i] = nil; sBuf[i] = nil; }
    os_unfair_lock_unlock(&sRingLock);
}

/// Records the release value Skathi gave the present of ring slot `slot` (-1: the drawable itself).
void fp_backdrop_set_release(int slot, uint64_t value) {
    if (slot < 0 || slot >= RING) return;
    os_unfair_lock_lock(&sRingLock);
    sRelease[slot] = value;
    os_unfair_lock_unlock(&sRingLock);
}

/// A free ring slot of `w` x `h` BGRA8, made or remade as needed; -1 when every slot is still being
/// copied by Skathi. Under the lock.
static int ring_slot(id<MTLDevice> dev, NSUInteger w, NSUInteger h, uint64_t released) {
    int i = -1;
    for (int k = 0; k < RING; k++) {
        int j = (sNext + k) % RING;
        if (!sRing[j] || sRelease[j] <= released) { i = j; break; }
    }
    if (i < 0) return -1;
    sNext = (i + 1) % RING;
    if (!sRing[i] || sRing[i].width != w || sRing[i].height != h) {
        static int log = -1;
        if (log < 0) log = getenv("FPUI_GLASS_LOG") != NULL;
        NSUInteger align = [dev minimumLinearTextureAlignmentForPixelFormat:MTLPixelFormatBGRA8Unorm];
        NSUInteger row = (w * 4 + align - 1) / align * align;
        NSUInteger need = row * h;
        sRing[i] = nil;
        if (!sBuf[i] || sBuf[i].length < need) {
            NSUInteger cap = need + need / 4;
            sBuf[i] = [dev newBufferWithLength:cap options:MTLResourceStorageModePrivate];
            if (!sBuf[i]) return -1;
            if (log) fprintf(stderr, "[fpui backdrop] ring slot %d buffer %lu KiB for %lux%lu\n", i, (unsigned long)(cap / 1024), (unsigned long)w, (unsigned long)h);
        }
        MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm width:w height:h mipmapped:NO];
        d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        d.storageMode = MTLStorageModePrivate;
        sRing[i] = [sBuf[i] newTextureWithDescriptor:d offset:0 bytesPerRow:row];
        sRelease[i] = 0;
        if (!sRing[i]) return -1;
    }
    return i;
}

/// Prepares the drawable texture `src` for the picture surface, in the command buffer that presents
/// it: `*out` the texture to present (the drawable's own, or a ring slot its bottom `strip` rows
/// were copied or mapped into; `strip` 0 or at least the drawable's height: all of it),
/// `*event`/`*value` the shared event and value this command buffer signals once `*out` is
/// written. `released` is Skathi's release event's value: a ring slot is reused only once its last
/// copy is done. Returns the ring slot, -1 for the drawable itself, -2 when nothing can be given
/// (a format not handled, or every slot still being copied).
int fp_backdrop_prepare(void *cbp, void *srcp, uint32_t strip, uint64_t released, void **out, void **event, uint64_t *value, int *hdr) {
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)cbp;
    id<MTLTexture> src = (__bridge id<MTLTexture>)srcp;
    id<MTLDevice> dev = cb.device;
    if (!sEvent) sEvent = [dev newSharedEvent];
    if (!sEvent) return -2;
    NSUInteger w = src.width, h = src.height;
    NSUInteger rows = (strip == 0 || strip >= h) ? h : strip;
    NSUInteger top = h - rows;
    int slot;
    switch (src.pixelFormat) {
    case MTLPixelFormatBGRA8Unorm:
        *hdr = 0;
        if (rows == h) {
            *out = (__bridge void *)src;
            slot = -1;
        } else {
            os_unfair_lock_lock(&sRingLock);
            slot = ring_slot(dev, w, rows, released);
            id<MTLTexture> dst = slot >= 0 ? sRing[slot] : nil;
            os_unfair_lock_unlock(&sRingLock);
            if (!dst) return -2;
            id<MTLBlitCommandEncoder> b = [cb blitCommandEncoder];
            [b copyFromTexture:src sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, top, 0) sourceSize:MTLSizeMake(w, rows, 1)
                     toTexture:dst destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)];
            [b endEncoding];
            *out = (__bridge void *)dst;
        }
        break;
    case MTLPixelFormatBGR10A2Unorm: {
        *hdr = 1;
        id<MTLComputePipelineState> p = pq_pipeline(dev);
        if (!p) return -2;
        os_unfair_lock_lock(&sRingLock);
        slot = ring_slot(dev, w, rows, released);
        id<MTLTexture> dst = slot >= 0 ? sRing[slot] : nil;
        os_unfair_lock_unlock(&sRingLock);
        if (!dst) return -2;
        uint32_t top32 = (uint32_t)top;
        id<MTLComputeCommandEncoder> e = [cb computeCommandEncoder];
        [e setComputePipelineState:p];
        [e setTexture:src atIndex:0];
        [e setTexture:dst atIndex:1];
        [e setBytes:&top32 length:sizeof top32 atIndex:0];
        NSUInteger tw = p.threadExecutionWidth, th = MAX(1, MIN(16, p.maxTotalThreadsPerThreadgroup / tw));
        [e dispatchThreads:MTLSizeMake(w, rows, 1) threadsPerThreadgroup:MTLSizeMake(tw, th, 1)];
        [e endEncoding];
        *out = (__bridge void *)dst;
        break;
    }
    default:
        return -2;
    }
    sSignal++;
    [cb encodeSignalEvent:sEvent value:sSignal];
    *event = (__bridge void *)sEvent;
    *value = sSignal;
    return slot;
}

// Present-with-page (FPUI_GLASS_SYNC, backdrop.rs `sync_mode`): while the glass reads the picture, the drawable is
// not presented by its command buffer but held here, and presented right after Skathi submits the
// page frame that took its picture (`fp_backdrop_release_held`, backdrop.rs), so the picture and
// the glass over it reach the same refresh. A newer drawable presents an older one still held; a
// held one is presented anyway after `fallback_ms` (a page that stopped repainting).
#import <QuartzCore/QuartzCore.h>
#import <os/lock.h>
#import <stdatomic.h>
static os_unfair_lock sHoldLock = OS_UNFAIR_LOCK_INIT;
static id<CAMetalDrawable> sHeld;
static uint64_t sHeldSeq;
static long sHeldBy[3]; // presented by: page, fallback, superseded
static double sHeldAt, sHeldSum, sHeldMax; static long sHeldN;
// glass3 (FPUI_BENCH=1): a held drawable presented by `[d present]` gets no presentedTime from Core
// Animation (measured: 0 for every one), so under the benchmark it goes through a command buffer of
// its own, which does report it.
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
extern void fp_bench_mark_page(void *d, uint64_t page);
// The latest time a held drawable was presented for: no later drawable may go before it, or the
// picture would step back.
static _Atomic double sLastAt;

/// The time a present now must not precede (a held drawable's, still ahead), or 0.
double fp_backdrop_not_before(void) {
    double t = atomic_load(&sLastAt);
    return t > CACurrentMediaTime() + 0.0005 ? t : 0;
}

// `at` > 0: for that host time (CACurrentMediaTime's clock); else at once, but not before a drawable
// presented for a time still ahead.
extern double fp_now_ms(void);
// FPUI_VIDEO_LOG (child.rs `vlog`): each held drawable's release and what released it.
static void vlog_release(id<CAMetalDrawable> d, const char *why) {
    static int on = -1;
    if (on < 0) { const char *e = getenv("FPUI_VIDEO_LOG"); on = e && strcmp(e, "1") == 0; }
    if (on && d) fprintf(stderr, "[v] release t=%.2f d=%p %s\n", fp_now_ms(), (__bridge void *)d, why);
}
static void present_at(id<CAMetalDrawable> d, double at) {
    if (!d) return;
    if (at > 0) atomic_store(&sLastAt, at);
    else at = fp_backdrop_not_before();
    static int bench = -1;
    if (bench < 0) { const char *e = getenv("FPUI_BENCH"); bench = e && strcmp(e, "1") == 0; }
    if (at > CACurrentMediaTime() + 0.0005) {
        if (!bench) { [d presentAtTime:at]; return; }
        static id<MTLCommandQueue> qa;
        static dispatch_once_t oncea;
        dispatch_once(&oncea, ^{ qa = [((CAMetalLayer *)d.layer).device newCommandQueue]; });
        id<MTLCommandBuffer> cb = [qa commandBuffer];
        [cb presentDrawable:d atTime:at];
        [cb commit];
        return;
    }
    if (!bench) { [d present]; return; }
    static id<MTLCommandQueue> q;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ q = [((CAMetalLayer *)d.layer).device newCommandQueue]; });
    id<MTLCommandBuffer> cb = [q commandBuffer];
    [cb presentDrawable:d];
    [cb commit];
}
static void present_now(id<CAMetalDrawable> d) { present_at(d, 0); }
static void held_done(void) { double d = (CACurrentMediaTime() - sHeldAt) * 1000.0; sHeldSum += d; sHeldN++; if (d > sHeldMax) sHeldMax = d; }

/// Presents the held drawable if its sequence is `upto` or older. `page`: the picture frame the page
/// took (the benchmark pairs the drawable with that frame's presented time).
void fp_backdrop_release_held(uint64_t upto, uint64_t page, double at) {
    id<CAMetalDrawable> d = nil;
    os_unfair_lock_lock(&sHoldLock);
    if (sHeld && sHeldSeq <= upto) { d = sHeld; sHeld = nil; sHeldBy[0]++; held_done(); }
    os_unfair_lock_unlock(&sHoldLock);
    if (d) fp_bench_mark_page((__bridge void *)d, page);
    vlog_release(d, "page");
    present_at(d, at);
}

void fp_backdrop_hold(void *drawablep, uint64_t seq, double fallback_ms) {
    id<CAMetalDrawable> d = (__bridge id<CAMetalDrawable>)drawablep;
    id<CAMetalDrawable> older = nil;
    os_unfair_lock_lock(&sHoldLock);
    if (sHeld) { older = sHeld; sHeldBy[2]++; held_done(); }
    sHeld = d;
    sHeldAt = CACurrentMediaTime();
    sHeldSeq = seq;
    os_unfair_lock_unlock(&sHoldLock);
    vlog_release(older, "superseded");
    present_now(older);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(fallback_ms * 1e6)), dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
        id<CAMetalDrawable> late = nil;
        os_unfair_lock_lock(&sHoldLock);
        if (sHeld && sHeldSeq == seq) { late = sHeld; sHeld = nil; sHeldBy[1]++; held_done(); }
        os_unfair_lock_unlock(&sHoldLock);
        if (late && getenv("FPUI_GLASS_LOG")) fprintf(stderr, "[fpui backdrop] held seq %llu presented by the 50 ms fallback\n", (unsigned long long)seq);
        vlog_release(late, "fallback");
        present_now(late);
    });
}

/// The held drawable's sequence, or 0.
uint64_t fp_backdrop_held_seq(void) {
    os_unfair_lock_lock(&sHoldLock);
    uint64_t seq = sHeld ? sHeldSeq : 0;
    os_unfair_lock_unlock(&sHoldLock);
    return seq;
}

/// Presents the held drawable now, if any (the next one goes out unheld: it must not overtake it).
/// Returns its sequence, or 0.
uint64_t fp_backdrop_flush_held(void) {
    id<CAMetalDrawable> d = nil;
    uint64_t seq = 0;
    os_unfair_lock_lock(&sHoldLock);
    if (sHeld) { d = sHeld; seq = sHeldSeq; sHeld = nil; sHeldBy[2]++; held_done(); }
    os_unfair_lock_unlock(&sHoldLock);
    vlog_release(d, "flush");
    present_now(d);
    return seq;
}

// ---- a new size's first drawable goes with the layer's new frame --------------------------------------
//
// A placement of another size sets the layer's frame in the main thread's transaction, which reaches the
// screen with the window's own new size 50 to 100 ms later in onboarding (measured: the page is painted at
// the new size first). The render thread meanwhile draws the new size in a few ms and presents it, so for
// most of every step of a resize the screen has the window and the layer at the old size with the new size's
// picture in them, scaled by the layer's gravity. For a picture laid out in the window (the demo's sun) that
// is the picture at another scale than its window calls for, for as long as the resize lasts.
//
// So the first drawable of a new size is kept by the render thread (`fp_resize_hold`) and goes with the
// frame: the placement waits a few ms for it and presents it in its own transaction
// (`presentsWithTransaction`, `fp_resize_present`), so the two arrive as one change. That happens once a turn
// of the run loop: a second placement before the transaction is committed would wait for a drawable the
// layer cannot hand out (its pool is two, one on screen and one in the transaction; measured: the placement's
// whole wait, every time). Such a drawable, and one that came too late for the wait, is presented when the
// turn's transaction has been committed (`after_commit`). Until its size's frame is on its way no drawable
// of another size is shown, nor after it (one drawn for a size already replaced).
static os_unfair_lock sSizeLock = OS_UNFAIR_LOCK_INIT;
static id<CAMetalDrawable> sSizeHeld;
static dispatch_semaphore_t sSizeReady;
// Want: the size the layer was last placed at, 0 when sizes are not followed. Open: its frame is not on its
// way yet. Ready: the kept drawable's command buffer is scheduled. Shown: one of the size was presented.
static uint64_t sSizeWant;
static BOOL sSizeOpen, sSizeIsReady, sSizeShown;
// Main thread only. Uncommitted: a drawable is in the turn's transaction. Armed: `after_commit` has work.
static BOOL sSizeUncommitted, sSizeArmed;

// Main thread: `d` presented as part of the current transaction, so it cannot reach the screen before a
// frame committed earlier. An async present can: the window's new size takes 50 to 100 ms from its commit
// to the screen (measured), and a drawable presented by itself in that time is shown at once.
static void present_in_transaction(id<CAMetalDrawable> d) {
    if (!d) return;
    CAMetalLayer *layer = (CAMetalLayer *)d.layer;
    layer.presentsWithTransaction = YES;
    [d present];
    layer.presentsWithTransaction = NO;
}

// The end of a turn of the main run loop, after Core Animation's own observer has committed the turn's
// transaction (its order is 2000000): the frame is on its way, and the drawable kept for it follows.
static void after_commit(CFRunLoopObserverRef o, CFRunLoopActivity a, void *info) {
    if (!sSizeArmed && !sSizeUncommitted) return;
    sSizeArmed = sSizeUncommitted = NO;
    id<CAMetalDrawable> d = nil;
    os_unfair_lock_lock(&sSizeLock);
    if (sSizeOpen) {
        sSizeOpen = NO;
        // Not ready: it stays, and `fp_resize_ready` presents it.
        if (sSizeHeld && sSizeIsReady) { d = sSizeHeld; sSizeHeld = nil; sSizeShown = YES; }
    }
    os_unfair_lock_unlock(&sSizeLock);
    if (!d) return;
    vlog_release(d, "after its frame's commit");
    // A transaction of its own behind the frame's, sent now: Core Animation's observer has had its turn.
    present_in_transaction(d);
    [CATransaction flush];
}

// fp_after_ms: `f(arg)` on the main queue in `ms` (child.rs, a followed live resize that held still).
void fp_after_ms(double ms, void (*f)(uint64_t), uint64_t arg) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(ms * 1e6)), dispatch_get_main_queue(), ^{ f(arg); });
}

/// Main thread, a placement of `w` x `h` before the render thread is told of the size.
void fp_resize_begin(uint32_t w, uint32_t h) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      sSizeReady = dispatch_semaphore_create(0);
      CFRunLoopObserverRef o = CFRunLoopObserverCreate(NULL, kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, INT_MAX, after_commit, NULL);
      CFRunLoopAddObserver(CFRunLoopGetMain(), o, kCFRunLoopCommonModes);
    });
    id<CAMetalDrawable> older = nil;
    os_unfair_lock_lock(&sSizeLock);
    older = sSizeHeld; sSizeHeld = nil;
    sSizeWant = (uint64_t)w << 32 | h;
    sSizeOpen = YES; sSizeIsReady = NO; sSizeShown = NO;
    os_unfair_lock_unlock(&sSizeLock);
    while (dispatch_semaphore_wait(sSizeReady, DISPATCH_TIME_NOW) == 0) {}
    sSizeArmed = YES;
    // One whose size was replaced before its frame went: not shown (it returns to the layer's pool).
    vlog_release(older, "resized again");
}

/// Main thread, inside the transaction that sets the layer's frame: waits up to `timeout_ms` for the size's
/// drawable and presents it with this transaction. 0: none came in time; -1: the turn's transaction already
/// carries one. Either way it is presented when the transaction has been committed.
int fp_resize_present(double timeout_ms) {
    if (!sSizeReady) return 0;
    if (sSizeUncommitted) return -1;
    dispatch_semaphore_wait(sSizeReady, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout_ms * 1e6)));
    id<CAMetalDrawable> d = nil;
    os_unfair_lock_lock(&sSizeLock);
    if (sSizeOpen && sSizeHeld && sSizeIsReady) { d = sSizeHeld; sSizeHeld = nil; sSizeOpen = NO; sSizeShown = YES; }
    os_unfair_lock_unlock(&sSizeLock);
    if (!d) return 0;
    present_in_transaction(d);
    sSizeUncommitted = YES;
    vlog_release(d, "with its frame");
    return 1;
}

/// Sizes are not followed (a film, a fullscreen transition's held drawable): every drawable is presented
/// as ever. One still kept goes now. Any thread.
void fp_resize_reset(void) {
    id<CAMetalDrawable> d = nil;
    os_unfair_lock_lock(&sSizeLock);
    if (sSizeIsReady) { d = sSizeHeld; }
    sSizeHeld = nil;
    sSizeWant = 0; sSizeOpen = NO;
    os_unfair_lock_unlock(&sSizeLock);
    vlog_release(d, "sizes not followed");
    present_now(d);
}

/// Render thread, before a drawable of `w` x `h` is presented. 0: as ever. 1: its size's frame is not on its
/// way: kept; the caller commits its command buffer, waits for it to be scheduled and calls
/// `fp_resize_ready`. 2: the first of its size, the frame gone ahead: the caller presents it now, not held
/// for the page. 3: of a size the layer no longer has: the caller commits and does not present.
int fp_resize_hold(void *drawablep, uint32_t w, uint32_t h) {
    id<CAMetalDrawable> d = (__bridge id<CAMetalDrawable>)drawablep, older = nil;
    int k = 0;
    os_unfair_lock_lock(&sSizeLock);
    if (sSizeWant) {
        if (sSizeWant != ((uint64_t)w << 32 | h)) k = 3;
        else if (sSizeOpen) { older = sSizeHeld; sSizeHeld = d; sSizeIsReady = NO; k = 1; }
        else if (!sSizeShown) { sSizeShown = YES; k = 2; }
    }
    os_unfair_lock_unlock(&sSizeLock);
    vlog_release(older, "newer frame");
    if (k == 3) vlog_release(d, "another size");
    return k;
}

/// Render thread: the kept drawable's command buffer is scheduled. If its frame has gone meanwhile, it is
/// presented here.
void fp_resize_ready(void *drawablep) {
    id<CAMetalDrawable> d = (__bridge id<CAMetalDrawable>)drawablep, late = nil;
    os_unfair_lock_lock(&sSizeLock);
    if (sSizeHeld == d) {
        sSizeIsReady = YES;
        if (!sSizeOpen) { late = d; sSizeHeld = nil; sSizeShown = YES; }
    }
    os_unfair_lock_unlock(&sSizeLock);
    if (late) {
        vlog_release(late, "after its frame");
        dispatch_async(dispatch_get_main_queue(), ^{ present_in_transaction(late); [CATransaction flush]; });
    } else dispatch_semaphore_signal(sSizeReady);
}

void fp_backdrop_hold_stats(long *out, double *ms) {
    os_unfair_lock_lock(&sHoldLock);
    for (int i = 0; i < 3; i++) { out[i] = sHeldBy[i]; sHeldBy[i] = 0; }
    ms[0] = sHeldN ? sHeldSum / sHeldN : 0; ms[1] = sHeldMax; sHeldSum = sHeldMax = 0; sHeldN = 0;
    os_unfair_lock_unlock(&sHoldLock);
}

// ---- the window out of sight and back (KNOWN-ISSUES 63) ------------------------------------------------
//
// While the window cannot be seen (covered by other windows, minimised, its app hidden, another Space) the page
// draws nothing: its layer keeps the last frame, glass included, and that is what the system shows the moment
// the window is back, over a video that went on. The page's first frame then composites the picture it was
// last handed, as old. backdrop.rs `fp_backdrop_window_seen` has the picture handed over anew as the window
// returns. FPUI_GLASS_LOG: every change of what the player's window can be seen as, on the logs' clock.
#import <AppKit/AppKit.h>
extern double fp_now_ms(void);
extern void fp_backdrop_window_seen(int seen);
static void window_line(NSWindow *w, NSString *what) {
    if (!getenv("FPUI_GLASS_LOG")) return;
    fprintf(stderr, "[fpui window] t=%.1f %s | seen %d key %d active %d hidden %d mini %d\n", fp_now_ms(), what.UTF8String,
            (w.occlusionState & NSWindowOcclusionStateVisible) != 0, w.isKeyWindow, NSApp.isActive, NSApp.isHidden, w.isMiniaturized);
}

void fp_backdrop_watch_window(void *windowp) {
    static NSWindow *watched;
    NSWindow *window = (__bridge NSWindow *)windowp;
    if (!window || watched == window) return;
    watched = window;
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    for (NSNotificationName name in @[ NSWindowDidChangeOcclusionStateNotification, NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification,
                                       NSWindowDidMiniaturizeNotification, NSWindowDidDeminiaturizeNotification ])
        [nc addObserverForName:name object:window queue:nil usingBlock:^(NSNotification *n) {
            window_line(window, n.name);
            if ([n.name isEqualToString:NSWindowDidChangeOcclusionStateNotification])
                fp_backdrop_window_seen((window.occlusionState & NSWindowOcclusionStateVisible) != 0);
        }];
    for (NSNotificationName name in @[ NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
                                       NSApplicationDidHideNotification, NSApplicationDidUnhideNotification ])
        [nc addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *n) { window_line(window, n.name); }];
    window_line(window, @"watched");
}
