// FPUI_GLASS=mpv (prototype): a blurred copy of the picture under the control bar, drawn into the
// very drawable mpv rendered, in the command buffer that presents it. Region -> 1/down size
// (bilinear) -> Gaussian blur -> back to full size (bilinear) -> blit into the drawable.
#import <Metal/Metal.h>
#import <MetalPerformanceShaders/MetalPerformanceShaders.h>

static id<MTLTexture> sA, sB, sC;
static MPSImageGaussianBlur *sBlur;
static float sSigma;
static MPSImageBilinearScale *sScale;

static id<MTLTexture> fit(id<MTLDevice> dev, id<MTLTexture> t, MTLPixelFormat f, NSUInteger w, NSUInteger h) {
    if (t && t.width == w && t.height == h && t.pixelFormat == f) return t;
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:f width:w height:h mipmapped:NO];
    d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
    d.storageMode = MTLStorageModePrivate;
    return [dev newTextureWithDescriptor:d];
}

/// Returns the bytes of the scratch textures, or -1 when nothing was encoded.
long fp_glass_encode(void *cbp, void *dstp, int x, int y, int w, int h, int down, float sigma) {
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)cbp;
    id<MTLTexture> dst = (__bridge id<MTLTexture>)dstp;
    if (w < 8 || h < 8) return -1;
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > (int)dst.width) w = (int)dst.width - x;
    if (y + h > (int)dst.height) h = (int)dst.height - y;
    if (w < 8 || h < 8) return -1;
    if (down < 1) down = 1;
    id<MTLDevice> dev = cb.device;
    MTLPixelFormat f = dst.pixelFormat;
    NSUInteger aw = MAX(1, w / down), ah = MAX(1, h / down);
    sA = fit(dev, sA, f, aw, ah);
    sB = fit(dev, sB, f, aw, ah);
    sC = fit(dev, sC, f, w, h);
    if (!sScale) sScale = [[MPSImageBilinearScale alloc] initWithDevice:dev];
    if (!sBlur || sSigma != sigma) {
        sBlur = [[MPSImageGaussianBlur alloc] initWithDevice:dev sigma:sigma];
        sBlur.edgeMode = MPSImageEdgeModeClamp;
        sSigma = sigma;
    }
    // Region of dst -> A.
    double sx = (double)aw / w, sy = (double)ah / h;
    MPSScaleTransform t1 = { sx, sy, -x * sx, -y * sy };
    sScale.scaleTransform = &t1;
    [sScale encodeToCommandBuffer:cb sourceTexture:dst destinationTexture:sA];
    [sBlur encodeToCommandBuffer:cb sourceTexture:sA destinationTexture:sB];
    MPSScaleTransform t2 = { (double)w / aw, (double)h / ah, 0, 0 };
    sScale.scaleTransform = &t2;
    [sScale encodeToCommandBuffer:cb sourceTexture:sB destinationTexture:sC];
    sScale.scaleTransform = NULL;
    id<MTLBlitCommandEncoder> b = [cb blitCommandEncoder];
    [b copyFromTexture:sC sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(w, h, 1)
             toTexture:dst destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(x, y, 0)];
    [b endEncoding];
    return (long)(sA.allocatedSize + sB.allocatedSize + sC.allocatedSize);
}

// FPUI_GLASS_STATS=1: GPU time of the command buffers that present the picture, and the gaps between
// the drawables' presented times (Core Animation's, i.e. when each reached the glass).
#include <stdatomic.h>
static _Atomic long gN, gSumNs, gMaxNs;
static _Atomic long pN, pLastNs, pDrop, pGaps[10];

void fp_glass_track(void *cbp) {
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)cbp;
    [cb addCompletedHandler:^(id<MTLCommandBuffer> c) {
        long ns = (long)((c.GPUEndTime - c.GPUStartTime) * 1e9);
        if (ns < 0) return;
        atomic_fetch_add(&gN, 1);
        atomic_fetch_add(&gSumNs, ns);
        long m = atomic_load(&gMaxNs);
        while (ns > m && !atomic_compare_exchange_weak(&gMaxNs, &m, ns)) {}
    }];
}

/// Gaps in display intervals of `hz`: bucket k counts gaps of about k intervals (0 = shown twice in one
/// refresh, 9 = nine or more).
void fp_glass_track_drawable(void *dp, double hz) {
    id<MTLDrawable> d = (__bridge id<MTLDrawable>)dp;
    [d addPresentedHandler:^(id<MTLDrawable> dr) {
        CFTimeInterval t = dr.presentedTime;
        if (t <= 0) { atomic_fetch_add(&pDrop, 1); return; }
        long ns = (long)(t * 1e9);
        long last = atomic_exchange(&pLastNs, ns);
        atomic_fetch_add(&pN, 1);
        if (last > 0 && ns > last) {
            double k = (ns - last) / (1e9 / hz);
            long b = (long)(k + 0.5);
            if (b > 9) b = 9;
            atomic_fetch_add(&pGaps[b], 1);
        }
    }];
}

void fp_glass_take(long *out /* 15 */) {
    out[14] = atomic_exchange(&pDrop, 0);
    out[0] = atomic_exchange(&gN, 0);
    out[1] = atomic_exchange(&gSumNs, 0);
    out[2] = atomic_exchange(&gMaxNs, 0);
    out[3] = atomic_exchange(&pN, 0);
    for (int i = 0; i < 10; i++) out[4 + i] = atomic_exchange(&pGaps[i], 0);
}
