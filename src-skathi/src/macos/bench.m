// glass3 (measurement, FPUI_BENCH=1): how late each video frame reaches the screen against the time
// mpv meant it for (mpv_render_frame_info.target_time), on both routes, and the distances between
// consecutive shown video frames in display refreshes. One clock: mach_absolute_time in ns, which
// is Core Animation's presentedTime (seconds) and Skathi's monotonic_ns.
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#include <mach/mach_time.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

uint64_t fp_bench_now_ns(void) {
    static mach_timebase_info_data_t tb;
    if (tb.denom == 0) mach_timebase_info(&tb);
    return mach_absolute_time() * tb.numer / tb.denom;
}

// Latency histogram in 0.5 ms buckets from -50 ms to +150 ms (under/over clamp to the ends).
#define LBINS 400
static _Atomic long lHist[LBINS], lN, lSumUs, lMaxUs = -(1L << 40), lMinUs = 1L << 40, lNoTime, gHist[10];
static _Atomic long lLastNs;
static _Atomic double sHz = 120.0;

void fp_bench_set_hz(double hz) { if (hz > 1) atomic_store(&sHz, hz); }

void fp_bench_shown(int64_t shown_ns, int64_t target_ns) {
    if (shown_ns <= 0) { atomic_fetch_add(&lNoTime, 1); return; }
    long last = atomic_exchange(&lLastNs, (long)shown_ns);
    if (last > 0 && shown_ns > last) {
        double k = (double)(shown_ns - last) / (1e9 / atomic_load(&sHz));
        long b = (long)(k + 0.5);
        if (b > 9) b = 9;
        atomic_fetch_add(&gHist[b], 1);
    }
    if (target_ns <= 0) return;
    long us = (long)((shown_ns - target_ns) / 1000);
    long bin = (us + 50000) / 500;
    if (bin < 0) bin = 0;
    if (bin >= LBINS) bin = LBINS - 1;
    atomic_fetch_add(&lHist[bin], 1);
    atomic_fetch_add(&lN, 1);
    atomic_fetch_add(&lSumUs, us);
    long m = atomic_load(&lMaxUs);
    while (us > m && !atomic_compare_exchange_weak(&lMaxUs, &m, us)) {}
    m = atomic_load(&lMinUs);
    while (us < m && !atomic_compare_exchange_weak(&lMinUs, &m, us)) {}
}

// Held drawables (present-with-page): Core Animation gives them no presentedTime (measured, with
// `[d present]` and through a command buffer alike), so each is timed by the page frame it was
// released with: the picture frame that page took, whose `FrameEvent::Presented` (Skathi's, the
// presented time of the page frame that composited it) arrives through `fp_bench_page_shown`.
// Whichever of the two handlers runs second completes the pair.
#import <os/lock.h>
#define PT 512
static os_unfair_lock tLock = OS_UNFAIR_LOCK_INIT;
static struct { uint64_t id; int64_t at; int have_at; int64_t target; int have_target; } tPage[PT];
static struct { void *d; uint64_t page; } tMark[64];
static int tMarkNext;
static _Atomic long lByPage, lByPageNoTime;
extern double fp_now_ms(void);
// FPUI_BENCH_FRAMES: a held drawable's time on screen, taken from the page frame it went with.
static void frame_by_page(int64_t at) {
    static int frames = -1;
    if (frames < 0) frames = getenv("FPUI_BENCH_FRAMES") != NULL;
    if (frames && at > 0) fprintf(stderr, "[frame] shown t=%.2f (page)\n", fp_now_ms() - (CACurrentMediaTime() - (double)at / 1e9) * 1000.0);
}

/// The picture surface's `FrameEvent::Presented` (backdrop.rs): picture frame `id` was on screen at `at`.
void fp_bench_page_shown(uint64_t id, uint64_t at) {
    int64_t target = 0; int done = 0;
    os_unfair_lock_lock(&tLock);
    int i = id % PT;
    if (tPage[i].id == id && tPage[i].have_target) { target = tPage[i].target; done = 1; tPage[i].id = 0; }
    else { tPage[i].id = id; tPage[i].at = (int64_t)at; tPage[i].have_at = 1; tPage[i].have_target = 0; }
    os_unfair_lock_unlock(&tLock);
    if (done) { atomic_fetch_add(&lByPage, 1); if (at == 0) atomic_fetch_add(&lByPageNoTime, 1); frame_by_page((int64_t)at); fp_bench_shown((int64_t)at, target); }
}

/// backdrop.m: `d` is presented now, right after the page frame that took picture frame `page`.
void fp_bench_mark_page(void *d, uint64_t page) {
    os_unfair_lock_lock(&tLock);
    tMark[tMarkNext].d = d; tMark[tMarkNext].page = page;
    tMarkNext = (tMarkNext + 1) % 64;
    os_unfair_lock_unlock(&tLock);
}

static void held_shown(void *d, int64_t target) {
    uint64_t page = 0; int64_t at = 0; int done = 0;
    os_unfair_lock_lock(&tLock);
    for (int k = 0; k < 64; k++) if (tMark[k].d == d) { page = tMark[k].page; tMark[k].d = NULL; break; }
    if (page) {
        int i = page % PT;
        if (tPage[i].id == page && tPage[i].have_at) { at = tPage[i].at; done = 1; tPage[i].id = 0; }
        else { tPage[i].id = page; tPage[i].target = target; tPage[i].have_target = 1; tPage[i].have_at = 0; }
    }
    os_unfair_lock_unlock(&tLock);
    if (!page) { fp_bench_shown(0, target); return; }
    if (done) { atomic_fetch_add(&lByPage, 1); if (at == 0) atomic_fetch_add(&lByPageNoTime, 1); frame_by_page(at); fp_bench_shown(at, target); }
}

/// Child route: Core Animation's time for the drawable against mpv's target (host ns).
void fp_bench_track_drawable(void *dp, int64_t target_ns) {
    id<MTLDrawable> d = (__bridge id<MTLDrawable>)dp;
    void *key = dp;
    static int frames = -1;
    if (frames < 0) frames = getenv("FPUI_BENCH_FRAMES") != NULL;
    [d addPresentedHandler:^(id<MTLDrawable> dr) {
        CFTimeInterval t = dr.presentedTime;
        // FPUI_BENCH_FRAMES: each video frame's time on screen, on the native clock (child.rs `ms`).
        if (frames) {
            if (t > 0) fprintf(stderr, "[frame] shown t=%.2f d=%p\n", fp_now_ms() - (CACurrentMediaTime() - t) * 1000.0, (__bridge void *)dr);
            else fprintf(stderr, "[frame] shown t=? (no time) at %.2f d=%p\n", fp_now_ms(), (__bridge void *)dr);
        }
        if (t > 0) fp_bench_shown((int64_t)(t * 1e9), target_ns);
        else held_shown(key, target_ns);
    }];
}

void fp_bench_take_pages(long *out) { out[0] = atomic_exchange(&lByPage, 0); out[1] = atomic_exchange(&lByPageNoTime, 0); }

static double pct(long *h, long n, double q) {
    if (n <= 0) return 0;
    long want = (long)(q * (double)n), acc = 0;
    for (int i = 0; i < LBINS; i++) {
        acc += h[i];
        if (acc > want) return (i * 500 - 50000 + 250) / 1000.0;
    }
    return 0;
}

/// out: n, avg, p50, p95, min, max (ms), no-time, gaps 0..9 → 17 doubles; h: the 400 bins.
void fp_bench_take(double *out, long *h /* LBINS */) {
    for (int i = 0; i < LBINS; i++) h[i] = atomic_exchange(&lHist[i], 0);
    long n = atomic_exchange(&lN, 0), sum = atomic_exchange(&lSumUs, 0);
    long mx = atomic_exchange(&lMaxUs, -(1L << 40)), mn = atomic_exchange(&lMinUs, 1L << 40);
    out[0] = n;
    out[1] = n ? sum / 1000.0 / n : 0;
    out[2] = pct(h, n, 0.5);
    out[3] = pct(h, n, 0.95);
    out[4] = n ? mn / 1000.0 : 0;
    out[5] = n ? mx / 1000.0 : 0;
    out[6] = atomic_exchange(&lNoTime, 0);
    for (int i = 0; i < 10; i++) out[7 + i] = atomic_exchange(&gHist[i], 0);
}

// ---- FPUI_MAIN_SAMPLE=<period ms>:<from ms>:<for ms>: where the main thread is, running or waiting. A thread
// of its own stops the main thread every period, walks its frame records and lets it go; the stacks are
// counted and printed when the time is over, as `[sample] <count> <leaf> < <caller> < …`. Time Profiler counts
// running threads only, and `sample` held this process for seconds (KNOWN-ISSUES 38).
#import <dlfcn.h>
#import <mach/mach.h>
#import <pthread.h>
#define FP_SAMPLE_DEPTH 48
#define FP_SAMPLE_MAX 60000
static uintptr_t (*g_samples)[FP_SAMPLE_DEPTH];
static double *g_sample_at;
__attribute__((constructor)) static void fp_main_sample(void) {
    const char *e = getenv("FPUI_MAIN_SAMPLE");
    if (!e) return;
    double period = 1, from = 0, length = 1000;
    sscanf(e, "%lf:%lf:%lf", &period, &from, &length);
    pthread_t main_thread = pthread_self();
    __block thread_t port = pthread_mach_thread_np(main_thread);
    __block uintptr_t top = (uintptr_t)pthread_get_stackaddr_np(main_thread), bottom = top - pthread_get_stacksize_np(main_thread);
    g_samples = calloc(FP_SAMPLE_MAX, sizeof *g_samples);
    g_sample_at = calloc(FP_SAMPLE_MAX, sizeof *g_sample_at);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(from * NSEC_PER_MSEC)), dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
      extern double fp_now_ms(void);
      // FPUI_MAIN_SAMPLE_THREAD=<name>: another thread instead, by its name ("core" is mpv's).
      const char *want = getenv("FPUI_MAIN_SAMPLE_THREAD");
      if (want) {
          thread_act_array_t list;
          mach_msg_type_number_t count = 0;
          task_threads(mach_task_self(), &list, &count);
          for (mach_msg_type_number_t i = 0; i < count; i++) {
              pthread_t pt = pthread_from_mach_thread_np(list[i]);
              char name[64] = "";
              if (pt) pthread_getname_np(pt, name, sizeof name);
              fprintf(stderr, "[sample] thread %u \"%s\"\n", i, name);
              if (pt && strcmp(name, want) == 0) {
                  port = list[i];
                  top = (uintptr_t)pthread_get_stackaddr_np(pt);
                  bottom = top - pthread_get_stacksize_np(pt);
              }
          }
      }
      double t0 = CACurrentMediaTime();
      int n = 0;
      while (n < FP_SAMPLE_MAX && (CACurrentMediaTime() - t0) * 1000 < length) {
          arm_thread_state64_t st;
          mach_msg_type_number_t c = ARM_THREAD_STATE64_COUNT;
          thread_suspend(port);
          if (thread_get_state(port, ARM_THREAD_STATE64, (thread_state_t)&st, &c) == KERN_SUCCESS) {
              uintptr_t *s = g_samples[n], fp = arm_thread_state64_get_fp(st);
              int k = 0;
              s[k++] = arm_thread_state64_get_pc(st);
              s[k++] = arm_thread_state64_get_lr(st);
              while (k < FP_SAMPLE_DEPTH && fp >= bottom && fp + 16 <= top && (fp & 7) == 0) {
                  uintptr_t next = ((uintptr_t *)fp)[0], lr = ((uintptr_t *)fp)[1];
                  if (!lr) break;
                  s[k++] = lr;
                  if (next <= fp) break;
                  fp = next;
              }
          }
          thread_resume(port);
          g_sample_at[n++] = fp_now_ms();
          usleep((useconds_t)(period * 1000));
      }
      fprintf(stderr, "[sample] %d samples every %.2f ms from t=%.1f to t=%.1f\n", n, period, g_sample_at[0], n ? g_sample_at[n - 1] : 0);
      // One write a sample: stderr is unbuffered, and the other threads' lines landed inside a stack
      // written a frame at a time.
      for (int i = 0; i < n; i++) {
          char *line = NULL;
          size_t size = 0;
          FILE *f = open_memstream(&line, &size);
          fprintf(f, "[sample] t=%.2f", g_sample_at[i]);
          for (int k = 0; k < FP_SAMPLE_DEPTH && g_samples[i][k]; k++) {
              Dl_info di;
              uintptr_t pc = g_samples[i][k] & 0x0000007fffffffffull; // pointer authentication bits off
              if (dladdr((void *)pc, &di) && di.dli_sname) fprintf(f, " < %.80s", di.dli_sname);
              else fprintf(f, " < ?%s", di.dli_fname ? strrchr(di.dli_fname, '/') ?: "" : "");
          }
          fprintf(f, "\n");
          fclose(f);
          fwrite(line, 1, size, stderr);
          free(line);
      }
    });
}

// FPUI_FOLLOW_LOG=1 (KNOWN-ISSUES 97): each video drawable's present and its size (`[follow] present`), and when it
// reached the screen (`shown`; through a live resize every one says `dropped`, presentedTime 0, though captures show
// the film going on), on the native clock, to set against the window's steps (child.rs `fp_follow_step`). Render
// thread, before the drawable is presented.
extern double fp_now_ms(void);
void fp_follow_watch(void *dp) {
    id<CAMetalDrawable> d = (__bridge id<CAMetalDrawable>)dp;
    NSUInteger w = d.texture.width, h = d.texture.height;
    fprintf(stderr, "[follow] present t=%.2f %lux%lu\n", fp_now_ms(), (unsigned long)w, (unsigned long)h);
    [d addPresentedHandler:^(id<MTLDrawable> x) {
      CFTimeInterval p = x.presentedTime;
      double off = fp_now_ms() - CACurrentMediaTime() * 1000.0;
      if (p > 0) fprintf(stderr, "[follow] shown t=%.2f %lux%lu\n", p * 1000.0 + off, (unsigned long)w, (unsigned long)h);
      else fprintf(stderr, "[follow] dropped t=%.2f %lux%lu\n", fp_now_ms(), (unsigned long)w, (unsigned long)h);
    }];
}
