// FPUI_GLASS_STATS=1 (glass.rs): GPU time of the command buffers that present the picture, and the gaps
// between the drawables' presented times (Core Animation's, i.e. when each reached the screen).
#import <Metal/Metal.h>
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
