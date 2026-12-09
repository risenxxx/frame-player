// A trackpad pinch is the window's size, as in version 1 (macos_chrome.rs `watch_pinch`): a local monitor on
// magnify events takes the gesture when it is the window's and sets the frame in the same turn of the main
// thread. The arithmetic is pinch.rs `pinch_frame`; why the page does not do this is told there.
//
// What a pinch means is decided once per gesture, at its first event: the page's last word
// (`fpui_pinch_mode`: the setting, and whether the window is the picture's) and the Option key off the event.
// A gesture that is not the window's goes on to Skathi, which hands the page a `wheel` with `ctrlKey` (the zoom).
//
// Not every event sets a frame. One that waited for the main thread for a refresh or more has a newer one
// in the queue behind it, and one that comes within half a refresh of the last frame is too soon: both only
// add to the gesture's scale, and the frame they ask for is set by the next event or by a timer. Each frame
// is the start frame scaled by the whole gesture, so a skipped one costs nothing. Half a refresh and not a
// whole one, measured: the main thread is some milliseconds late to most events while the page redraws, a
// whole refresh sent every second event to the timer, and the window then took 56 frames a second against 67
// (FPUI_PINCH_SPACING=<part of a refresh>, 0.5 unset).
//
// FPUI_PINCH_LOG=1: every event and every frame the window takes, on the native clock.
// FPUI_PINCH_DRIVE=<gesture>[;<gesture>…]: a stand-in for the trackpad, in process: magnify steps handed to
// the function the monitor calls. A gesture is `at=<ms>,hz=<events a second>,seq=<scale>:<ms>/<scale>:<ms>…`
// (the scale reached at the end of each leg, eased), with `noise=<fraction>` for uneven steps (the legs still
// end where they say), `alt=1` for Option held, `late=<ms>` for events that reach the main thread late and
// `from=<x>:<y>` for the window's corner put there first.

#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

typedef struct { double x, y, w, h; } FPFrame;
typedef struct { FPFrame frame; double scale; } FPPinched;
typedef struct { double min_w, min_h, max_w, max_h; int hold; } FPLimits;
extern FPPinched fpui_pinch_frame(FPFrame start, double scale, FPLimits limits, FPFrame area);
extern double fp_now_ms(void);
extern void *fpui_fs_window(void);
extern void *fpui_morph_window(void);
extern int fpui_fs_owns_size(void);
extern void fp_follow_step(void);

// How far from the edges of the screen's visible area a pinch stops, in points (version 1's PINCH_MARGIN): at
// the visible frame itself the window is at AppKit's zoomed frame, which reads as maximized.
static const double kMargin = 24.0;

static _Atomic int g_resizes;
// The most of the screen's visible area the window may take each way, 0 for no limit: the mini player's half
// (`MINI_MAX_SHARE`, the most it opens at). Told with the mode.
static _Atomic double g_max_share;
// Whether the edges of the area the window begins a gesture at are kept on the way down too (the mini player).
static _Atomic int g_hold;
static void (*g_report)(int);
static BOOL g_log;

static struct {
    BOOL active, ours, moved, pending, armed;
    NSRect start;   // the content rectangle the gesture began with
    double scale;   // the product of 1 + magnification so far, as the window took it
    double share;   // g_max_share when the gesture began
    BOOL hold;      // g_hold when the gesture began
    NSRect target;  // the frame the gesture asks for now
    double lastSet; // when the last frame was set, uptime seconds
} g;

// The window the picture is in now: the player's, or Skathi's panel that takes the page while the mini player
// floats (morph.rs `fpui_morph_window`); the player's before the video's view is first attached. The panel is
// another NSWindow, so a gesture over the mini player was never the "main" window's.
static NSWindow *fp_picture_window(void) {
    NSWindow *w = (__bridge NSWindow *)fpui_morph_window();
    return w ?: (__bridge NSWindow *)fpui_fs_window();
}

static double fp_uptime(void) { return NSProcessInfo.processInfo.systemUptime; }

static double fp_refresh(NSWindow *window) {
    NSInteger fps = (window.screen ?: NSScreen.mainScreen).maximumFramesPerSecond;
    return 1.0 / (fps >= 30 ? fps : 60);
}

// The least time between two frames.
static double fp_spacing(NSWindow *window) {
    static double part = -1;
    if (part < 0) {
        const char *e = getenv("FPUI_PINCH_SPACING");
        part = e ? atof(e) : 0.5;
    }
    return part * fp_refresh(window);
}

static void fp_pinch_set(NSWindow *window, const char *why) {
    g.pending = NO;
    if (NSEqualRects(g.target, window.frame)) return;
    if (!g.moved) {
        g.moved = YES;
        if (g_report) g_report(1);
    }
    double a = fp_uptime();
    g.lastSet = a;
    [window setFrame:g.target display:YES];
    if (g_log) {
        NSRect f = window.frame;
        fprintf(stderr, "[fpui pinch] set t=%.2f by %s took %.2f ms asked %.0f,%.0f %.0fx%.0f got %.0f,%.0f %.0fx%.0f\n", fp_now_ms(), why,
                (fp_uptime() - a) * 1000, g.target.origin.x, g.target.origin.y, g.target.size.width, g.target.size.height, f.origin.x,
                f.origin.y, f.size.width, f.size.height);
    }
}

static void fp_pinch_arm(NSWindow *window) {
    if (g.armed) return;
    g.armed = YES;
    double wait = g.lastSet + fp_spacing(window) - fp_uptime();
    // Not sooner than a couple of milliseconds: a newer event already on its way sets the frame itself.
    if (wait < 0.002) wait = 0.002;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      g.armed = NO;
      if (!g.pending || !g.ours) return;
      // The picture went to another window meanwhile (the mini player in or out): this frame is not its.
      if (window != fp_picture_window()) {
          g.pending = NO;
          return;
      }
      if (fp_uptime() - g.lastSet < fp_spacing(window) - 0.0005) return fp_pinch_arm(window);
      fp_pinch_set(window, "timer");
    });
}

// The frame the gesture asks for: the start's content rectangle scaled by `g.scale`, as a window frame.
static BOOL fp_pinch_target(NSWindow *window) {
    NSScreen *screen = window.screen ?: NSScreen.mainScreen;
    if (!screen) return NO;
    NSRect area = screen.visibleFrame;
    // The most the content may be, from the whole visible area as the mini player's size is counted.
    double maxW = g.share > 0 ? area.size.width * g.share : 0, maxH = g.share > 0 ? area.size.height * g.share : 0;
    if (area.size.width <= 2 * kMargin || area.size.height <= 2 * kMargin) return NO;
    area = NSInsetRect(area, kMargin, kMargin);
    // The arithmetic is the content's: the shape held is the picture's, and the minimum is the content's.
    NSRect frame = window.frame, content = [window contentRectForFrameRect:frame];
    double l = content.origin.x - frame.origin.x, b = content.origin.y - frame.origin.y;
    double r = NSMaxX(frame) - NSMaxX(content), t = NSMaxY(frame) - NSMaxY(content);
    NSSize min = window.contentMinSize;
    FPFrame s = { g.start.origin.x, g.start.origin.y, g.start.size.width, g.start.size.height };
    FPFrame within = { area.origin.x + l, area.origin.y + b, area.size.width - l - r, area.size.height - b - t };
    FPPinched p = fpui_pinch_frame(s, g.scale, (FPLimits){ min.width, min.height, maxW, maxH, g.hold }, within);
    // What the window took, not what was asked (pinch.rs `Pinched::scale`).
    g.scale = p.scale;
    g.target = NSMakeRect(p.frame.x - l, p.frame.y - b, p.frame.w + l + r, p.frame.h + b + t);
    return YES;
}

// One magnify event. `stamp` is when it was made (uptime seconds). YES: the gesture is the window's, and the
// event goes no further. Main thread.
static BOOL fp_pinch_event(NSWindow *window, double magnification, BOOL began, BOOL ended, BOOL alt, double stamp) {
    if (began || !g.active) {
        NSWindow *main = fp_picture_window();
        g.active = YES;
        g.ours = g_resizes && !alt && window && window == main && (window.styleMask & NSWindowStyleMaskResizable) && !fpui_fs_owns_size();
        g.moved = g.pending = NO;
        g.scale = 1.0;
        g.share = g_max_share;
        g.hold = g_hold != 0;
        if (g.ours) g.start = [window contentRectForFrameRect:window.frame];
        if (g_log) fprintf(stderr, "[fpui pinch] begin t=%.2f ours %d (mode %d, share %.2f, hold %d, alt %d) start %.0f,%.0f %.0fx%.0f\n", fp_now_ms(), g.ours, (int)g_resizes, g.share, g.hold, alt, g.start.origin.x, g.start.origin.y, g.start.size.width, g.start.size.height);
    }
    BOOL ours = g.ours;
    if (ours) {
        if (isfinite(magnification)) g.scale *= 1.0 + magnification;
        const char *did = "same";
        if (fp_pinch_target(window) && !NSEqualRects(g.target, window.frame)) {
            double now = fp_uptime(), every = fp_refresh(window), since = now - g.lastSet;
            // Waited behind the main thread for a refresh or more: a newer event is in the queue behind it.
            BOOL stale = now - stamp > every && since < 3 * every;
            if (ended || (since >= fp_spacing(window) && !stale)) {
                fp_pinch_set(window, "event");
                did = "set";
            } else {
                g.pending = YES;
                fp_pinch_arm(window);
                did = stale ? "stale" : "soon";
            }
        } else {
            g.pending = NO;
        }
        if (g_log) fprintf(stderr, "[fpui pinch] ev t=%.2f late %.2f mag %.5f scale %.5f %s\n", fp_now_ms(), (fp_uptime() - stamp) * 1000, magnification, g.scale, did);
        if (ended && g.moved && g_report) g_report(0);
    }
    if (ended) g.active = g.ours = NO;
    return ours;
}

void fpui_pinch_mode(int resize, double max_share, int hold) {
    g_max_share = max_share;
    g_hold = hold;
    g_resizes = resize;
}

// ---- FPUI_PINCH_DRIVE

static double fp_ease(double t) { return 0.5 - 0.5 * cos(M_PI * t); }

static void fp_drive_gesture(NSString *spec) {
    double at = 5000, hz = 120, noise = 0, late = 0, fromX = NAN, fromY = NAN;
    BOOL alt = NO;
    NSString *seq = @"1.4:700/1.0:700";
    for (NSString *item in [spec componentsSeparatedByString:@","]) {
        NSArray<NSString *> *kv = [item componentsSeparatedByString:@"="];
        if (kv.count != 2) continue;
        if ([kv[0] isEqual:@"at"]) at = kv[1].doubleValue;
        else if ([kv[0] isEqual:@"hz"]) hz = kv[1].doubleValue;
        else if ([kv[0] isEqual:@"noise"]) noise = kv[1].doubleValue;
        else if ([kv[0] isEqual:@"late"]) late = kv[1].doubleValue;
        else if ([kv[0] isEqual:@"alt"]) alt = kv[1].boolValue;
        else if ([kv[0] isEqual:@"seq"]) seq = kv[1];
        else if ([kv[0] isEqual:@"from"]) fromX = kv[1].doubleValue, fromY = [kv[1] componentsSeparatedByString:@":"].lastObject.doubleValue;
    }
    if (hz <= 0) return;
    // The scale after each event; the first event (Began) and the last (Ended) carry no magnification.
    NSMutableArray<NSNumber *> *scales = [NSMutableArray arrayWithObject:@1.0];
    double from = 1.0;
    uint32_t rng = 12345;
    for (NSString *leg in [seq componentsSeparatedByString:@"/"]) {
        NSArray<NSString *> *p = [leg componentsSeparatedByString:@":"];
        if (p.count != 2) continue;
        double to = p[0].doubleValue, ms = p[1].doubleValue;
        if (!(to > 0)) continue;
        int n = MAX(1, (int)lround(ms * hz / 1000));
        for (int k = 1; k <= n; k++) {
            double s = exp(log(from) + (log(to) - log(from)) * fp_ease((double)k / n));
            if (noise > 0 && k < n) {
                rng = rng * 1664525u + 1013904223u;
                // Uneven steps: each event's place between its neighbours moved by up to `noise` of a step.
                s *= exp(((double)(rng >> 8) / (1 << 24) - 0.5) * 2 * noise * fabs(log(to) - log(from)) / n);
            }
            [scales addObject:@(s)];
        }
        from = to;
    }
    [scales addObject:scales.lastObject];
    // `from=<x>:<y>`: the window's corner put there half a second before the gesture.
    if (isfinite(fromX))
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((at - 500) * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
          [fp_picture_window() setFrameOrigin:NSMakePoint(fromX, fromY)];
        });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(at * NSEC_PER_MSEC)), dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
      double t0 = fp_uptime();
      NSUInteger n = scales.count;
      for (NSUInteger k = 0; k < n; k++) {
          double due = t0 + k / hz, wait = due + late / 1000 - fp_uptime();
          if (wait > 0) [NSThread sleepForTimeInterval:wait];
          double mag = k == 0 ? 0 : scales[k].doubleValue / scales[k - 1].doubleValue - 1;
          // Each event its own block on the main queue, as each of the system's is its own turn of the loop.
          dispatch_async(dispatch_get_main_queue(), ^{
            NSWindow *window = fp_picture_window();
            if (k == 0) fprintf(stderr, "[fpui pinch] drive %s t=%.2f events %lu\n", spec.UTF8String, fp_now_ms(), (unsigned long)n);
            double a = fp_uptime();
            BOOL ours = fp_pinch_event(window, mag, k == 0, k == n - 1, alt, due);
            NSRect f = window.frame;
            fprintf(stderr, "[fpui pinch] drove %lu t=%.2f late %.2f took %.2f ours %d ideal %.5f frame %.1f,%.1f %.1fx%.1f\n", (unsigned long)k, fp_now_ms(), (a - due) * 1000, (fp_uptime() - a) * 1000, ours, scales[k].doubleValue, f.origin.x, f.origin.y, f.size.width, f.size.height);
            if (k == n - 1) fprintf(stderr, "[fpui pinch] drive end t=%.2f\n", fp_now_ms());
          });
      }
    });
}

void fpui_pinch_install(void (*report)(int), int native) {
    g_report = report;
    const char *drive = getenv("FPUI_PINCH_DRIVE");
    g_log = getenv("FPUI_PINCH_LOG") != NULL || drive != NULL;
    // FPUI_PINCH=page: no monitor, the gesture is the page's as before.
    if (native) [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMagnify handler:^NSEvent *(NSEvent *e) {
      NSEventPhase phase = e.phase;
      BOOL ours = fp_pinch_event(e.window, e.magnification, (phase & NSEventPhaseBegan) != 0, (phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) != 0,
                                 (e.modifierFlags & NSEventModifierFlagOption) != 0, e.timestamp);
      // Eaten when ours: Skathi never sees it, so nothing zooms.
      return ours ? nil : e;
    }];
    if (g_log) {
        // Every frame the window takes, whoever set it.
        void (^frame)(NSNotification *) = ^(NSNotification *n) {
          NSWindow *w = n.object;
          if (w != fp_picture_window()) return;
          static NSRect last;
          NSRect f = w.frame;
          if (NSEqualRects(f, last)) return;
          last = f;
          fprintf(stderr, "[fpui pinch] frame t=%.2f %.2f,%.2f %.2fx%.2f\n", fp_now_ms(), f.origin.x, f.origin.y, f.size.width, f.size.height);
          fp_follow_step();
        };
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResizeNotification object:nil queue:nil usingBlock:frame];
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidMoveNotification object:nil queue:nil usingBlock:frame];
    }
    if (drive)
        for (NSString *spec in [@(drive) componentsSeparatedByString:@";"]) fp_drive_gesture(spec);
}
