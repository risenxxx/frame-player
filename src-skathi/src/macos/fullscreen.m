// Fullscreen on macOS, one path for every way in (fullscreen.rs).
//
// - `toggleFullScreen:` with a sender (the green button, the Window menu's item, its shortcut) is handed
//   to the page, which then takes the same path as a double-click, F or Esc: the interface away, the
//   request two frames later. A call with no sender is Skathi's own `setFullscreen` and goes through.
// - `custom`: AppKit's custom-window hooks, so AppKit animates no snapshot: the live window's frame is
//   animated to the screen and back, and the picture keeps playing in it (mpv's way, REPORT s35-36).
#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
#import <objc/runtime.h>
#import <sys/stat.h>

static void (*g_request)(void);
static void (*g_step)(void);
static int g_custom;
// Fullscreen without a Space (below): the kind chosen for the next way in, and whether the window is in it.
static BOOL g_winkind, g_winfull;
static NSRect g_windowed;
static IMP g_toggle;

static void fp_toggle(NSWindow *self, SEL cmd, id sender) {
    if (sender && g_request) {
        g_request();
        return;
    }
    ((void (*)(id, SEL, id))g_toggle)(self, cmd, sender);
}

static NSArray *fp_custom_windows(NSWindow *self, SEL cmd, NSWindow *window) {
    return g_custom ? @[ window ] : nil;
}

// The way out is ours too, as mpv's (video/out/mac/window.swift): AppKit's animates a snapshot of the
// fullscreen window, letterbox bars and all, scaled into the window, and the live picture then snapped to
// the window's size (+65 pt at 1080p60, measured, REPORT s36). FPUI_FS_EXIT=system keeps AppKit's.
static NSArray *fp_custom_exit_windows(NSWindow *self, SEL cmd, NSWindow *window) {
    const char *e = getenv("FPUI_FS_EXIT");
    return g_custom && !(e && strcmp(e, "system") == 0) ? @[ window ] : nil;
}

// One step per display frame, from a CADisplayLink on the window's view at the display's rate (120 Hz here),
// eased by the time the frame will be on screen (`targetTimestamp`). An NSTimer at 1/120 s did this until
// s43: its steps came a median 10-14 ms apart and 35-56 % of them missed a display frame (the app in the
// background has its timers coalesced), so the picture and its bars moved in uneven jerks, in beta.8 as much
// as later (measured: held frames on the composed picture's edge, ui-port REPORT s43). A latency-critical
// activity is held for the transition, and a 30 Hz timer steps only if the display link stops ticking.
// `animator` on the window's frame did not animate here (measured: the window was at its end frame within
// ~65 ms).
static NSTimer *g_timer;
static CADisplayLink *g_link;
static id g_activity;
// From the start of a custom transition to the end of its animation (fp_constrain).
static BOOL g_free;
@interface FPStepper : NSObject
@property(nonatomic) NSWindow *window;
@property(nonatomic) NSRect from, to;
@property(nonatomic) CFTimeInterval t0, duration, last;
- (void)tick:(CADisplayLink *)link;
- (void)stepAt:(CFTimeInterval)when;
@end
static FPStepper *g_stepper;
static void fp_stop(void) {
    [g_link invalidate];
    g_link = nil;
    [g_timer invalidate];
    g_timer = nil;
    if (g_activity) [NSProcessInfo.processInfo endActivity:g_activity];
    g_activity = nil;
    g_stepper = nil;
}
@implementation FPStepper
- (void)tick:(CADisplayLink *)link {
    self.last = CACurrentMediaTime();
    [self stepAt:link.targetTimestamp];
}
- (void)stepAt:(CFTimeInterval)when {
    NSWindow *window = self.window;
    NSRect from = self.from, to = self.to;
    double p = (when - self.t0) / self.duration;
    if (p >= 1.0) p = 1.0;
    if (p < 0) p = 0;
    double e = p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
    NSRect r = NSMakeRect(round(from.origin.x + (to.origin.x - from.origin.x) * e),
                          round(from.origin.y + (to.origin.y - from.origin.y) * e),
                          round(from.size.width + (to.size.width - from.size.width) * e),
                          round(from.size.height + (to.size.height - from.size.height) * e));
    // The last step is drawn at once: AppKit posts its Did only after a frame of the window at its end size,
    // and with nothing drawn it waited up to ~1 s (measured).
    CFTimeInterval a = CACurrentMediaTime();
    if (!NSEqualRects(r, window.frame)) [window setFrame:r display:p >= 1.0];
    if (p >= 1.0) [window display];
    CFTimeInterval b = CACurrentMediaTime();
    if (g_step) g_step();
    CFTimeInterval c = CACurrentMediaTime();
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] step %.2f asked %@ got %@ (setFrame %.1f ms, step %.1f ms, at %.4f)", p, NSStringFromRect(r), NSStringFromRect(window.frame), (b - a) * 1000, (c - b) * 1000, a);
    if (p >= 1.0) {
        g_free = NO;
        fp_stop();
    }
}
@end

static void fp_animate(NSWindow *window, NSRect from, NSRect to, NSTimeInterval duration) {
    fp_stop();
    g_activity = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityLatencyCritical | NSActivityUserInitiated
                                                              reason:@"fullscreen transition"];
    FPStepper *st = [FPStepper new];
    st.window = window;
    st.from = from;
    st.to = to;
    st.duration = duration;
    st.t0 = st.last = CACurrentMediaTime();
    g_stepper = st;
    g_link = [window.contentView displayLinkWithTarget:st selector:@selector(tick:)];
    g_link.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
    [g_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    g_timer = [NSTimer timerWithTimeInterval:1.0 / 30.0
                                     repeats:YES
                                       block:^(NSTimer *timer) {
                                         FPStepper *s = g_stepper;
                                         if (s && CACurrentMediaTime() - s.last > 0.05) {
                                             s.last = CACurrentMediaTime();
                                             [s stepAt:CACurrentMediaTime()];
                                         }
                                       }];
    [[NSRunLoop mainRunLoop] addTimer:g_timer forMode:NSRunLoopCommonModes];
}

// FPUI_FS_MOVE: `layer` (default) moves the picture, not the window: the window takes its end frame at once
// (it is transparent, and the page is hidden for the transition, child.rs `freeze`) and the video layer, black
// behind the held picture, is animated by Core Animation from the old box to the new one, in the render server
// at the display's rate. `window`: the window's frame stepped once per display frame from the main thread, as
// before s43, whose steps missed 35-56 % of the display frames (REPORT s43).
static BOOL fp_layer_mode(void) {
    const char *e = getenv("FPUI_FS_MOVE"), *h = getenv("FPUI_FS_HOLD");
    // It scales the held drawable (child.rs `freeze`); without the hold the window has to move.
    return !(e && strcmp(e, "window") == 0) && !(h && strcmp(h, "none") == 0);
}

static NSView *fp_video_view(NSWindow *w) {
    NSView *content = w.contentView;
    // None in the mini player: the page is in a panel of its own then, and an array literal with nil throws.
    if (!content) return nil;
    for (NSView *sup in @[ content.superview ?: content, content ])
        for (NSView *v in sup.subviews)
            if ([v.layer isKindOfClass:[CAMetalLayer class]] && ![NSStringFromClass([v class]) hasPrefix:@"GPUI"]) return v;
    return nil;
}

// The video view from `from` to `to` (its superview's coordinates) over `duration`, ease in and out; `done`
// runs when the animation is over.
// `before` runs inside the same transaction, first: the window's frame change (AppKit ties it to the commit),
// so the window's new frame and the layer's start are on screen in the same frame. Without it the enter
// showed the picture at the wrong place for two frames (measured, s43).
static void fp_layer_move(NSView *v, NSRect from, NSRect to, NSTimeInterval duration, void (^before)(void), void (^done)(void)) {
    CALayer *l = v.layer;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    v.autoresizingMask = 0;
    if (before) before();
    v.frame = to;
    CGPoint ap = l.anchorPoint;
    CGRect fb = CGRectMake(0, 0, from.size.width, from.size.height), tb = CGRectMake(0, 0, to.size.width, to.size.height);
    CGPoint fp = CGPointMake(from.origin.x + ap.x * from.size.width, from.origin.y + ap.y * from.size.height);
    CGPoint tp = CGPointMake(to.origin.x + ap.x * to.size.width, to.origin.y + ap.y * to.size.height);
    [CATransaction setCompletionBlock:done];
    CABasicAnimation *b = [CABasicAnimation animationWithKeyPath:@"bounds"];
    b.fromValue = [NSValue valueWithRect:NSRectFromCGRect(fb)];
    b.toValue = [NSValue valueWithRect:NSRectFromCGRect(tb)];
    CABasicAnimation *p = [CABasicAnimation animationWithKeyPath:@"position"];
    p.fromValue = [NSValue valueWithPoint:NSPointFromCGPoint(fp)];
    p.toValue = [NSValue valueWithPoint:NSPointFromCGPoint(tp)];
    CAAnimationGroup *g = [CAAnimationGroup animation];
    g.animations = @[ b, p ];
    g.duration = duration;
    g.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
    [l addAnimation:g forKey:@"fpui-fs"];
    [CATransaction commit];
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] layer move %@ -> %@ in %.3f s", NSStringFromRect(from), NSStringFromRect(to), duration);
}

// The length of AppKit's animated resize while our way out runs it (fp_start_exit), else AppKit's own.
static NSTimeInterval g_resize_time;
static IMP g_resize_imp;
static NSTimeInterval fp_resize_time(NSWindow *self, SEL cmd, NSRect r) {
    if (g_resize_time > 0) return g_resize_time;
    return ((NSTimeInterval(*)(id, SEL, NSRect))g_resize_imp)(self, cmd, r);
}

static NSRect fp_in_window(NSRect screenRect, NSRect windowFrame) {
    return NSMakeRect(screenRect.origin.x - windowFrame.origin.x, screenRect.origin.y - windowFrame.origin.y, screenRect.size.width, screenRect.size.height);
}

static void fp_start_enter(NSWindow *self, SEL cmd, NSWindow *window, NSTimeInterval duration) {
    g_windowed = window.frame;
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] custom enter: %.3f s from %@ to %@", duration, NSStringFromRect(window.frame), NSStringFromRect(window.screen.frame));
    g_free = YES;
    // Setting the mask puts the window at its fullscreen frame at once, which is the target: below the
    // notch (1728x1084 here), not the screen's frame, whose extra 33 pt made the picture drop ~17 pt when
    // AppKit settled the window after Did (measured, REPORT s36). It starts again from where it was.
    [window setStyleMask:window.styleMask | NSWindowStyleMaskFullScreen];
    NSRect target = window.frame;
    if (NSEqualRects(target, g_windowed)) target = window.screen.frame;
    NSView *v = fp_layer_mode() ? fp_video_view(window) : nil;
    if (v) {
        NSRect full = NSMakeRect(0, 0, target.size.width, target.size.height);
        fp_layer_move(v, fp_in_window(g_windowed, target), full, duration, ^{
          [window setFrame:target display:YES];
        }, ^{
          g_free = NO;
          if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] layer enter done");
        });
        return;
    }
    [window setFrame:g_windowed display:YES];
    fp_animate(window, g_windowed, target, duration);
}

static NSRect fp_aspect_fit(NSSize s, NSRect in) {
    double k = MIN(in.size.width / s.width, in.size.height / s.height);
    double w = round(s.width * k), h = round(s.height * k);
    return NSMakeRect(round(NSMidX(in) - w / 2), round(NSMidY(in) - h / 2), w, h);
}

static void fp_start_exit(NSWindow *self, SEL cmd, NSWindow *window, NSTimeInterval duration) {
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] custom exit: %.3f s from %@ to %@", duration, NSStringFromRect(window.frame), NSStringFromRect(g_windowed));
    if (NSIsEmptyRect(g_windowed)) {
        [window setStyleMask:window.styleMask & ~NSWindowStyleMaskFullScreen];
        return;
    }
    g_free = YES;
    NSView *v = fp_layer_mode() ? fp_video_view(window) : nil;
    if (v) {
        // The mask comes off at once, so the Space switch starts with the animation and the desktop shows around
        // the picture; then the window itself shrinks from the screen's frame straight to the windowed one, the
        // layer following it and filling it with the held fullscreen drawable: the picture keeps its aspect and
        // its bars shrink away along the way. beta.13 animated the layer and kept the mask to the end, and the
        // fullscreen Space's black stayed above and below the picture until then; with the mask off, a layer
        // animation is not shown at all during the Space switch, only the window's frame is (measured, s44).
        // AppKit's own animated resize (`animationResizeTime:` = the transition's) runs its steps in a loop of
        // its own, nothing else between them. The title bar is transparent meanwhile.
        NSRect full = window.frame;
        NSView *titlebar = [window standardWindowButton:NSWindowCloseButton].superview;
        CGFloat titleAlpha = titlebar.alphaValue;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        titlebar.alphaValue = 0;
        [window setStyleMask:window.styleMask & ~NSWindowStyleMaskFullScreen];
        [window setFrame:full display:NO];
        [CATransaction commit];
        CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
          g_resize_time = duration * 0.95;
          if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] exit: window %@ -> %@ animated", NSStringFromRect(window.frame), NSStringFromRect(g_windowed));
          [window setFrame:g_windowed display:YES animate:YES];
          g_resize_time = 0;
          titlebar.alphaValue = titleAlpha;
          g_free = NO;
          if (g_step) g_step();
          if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] exit done: window %@", NSStringFromRect(window.frame));
        });
        CFRunLoopWakeUp(CFRunLoopGetMain());
        return;
    }
    // As mpv: first, at once, the window to the windowed shape fitted into the screen (the picture's own
    // box when the window has the video's shape: no bars), then the mask off and the animation from there.
    NSRect intermediate = fp_aspect_fit(g_windowed.size, window.frame);
    [window setFrame:intermediate display:YES];
    if (g_step) g_step();
    // On the run loop in its common modes, not the main dispatch queue: queued there, behind gpui's own
    // main-queue work, this block ran ~1 s late under display load (1-5 of 10 exits with a screen capture
    // running), after AppKit had given up and posted Did; the picture then stayed at the screen's size and
    // jumped 120-170 pt. From the run loop: every exit animated before Did, 200 of 200 (KNOWN-ISSUES 29, s42).
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
      if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] exit: mask off, animation from %@", NSStringFromRect(intermediate));
      [window setStyleMask:window.styleMask & ~NSWindowStyleMaskFullScreen];
      [window setFrame:intermediate display:NO];
      fp_animate(window, intermediate, g_windowed, duration);
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
}

// While our animation runs, the frames it asks for are taken as they are: AppKit otherwise keeps a
// titled window under the menu bar, and the first third of the way out came out shorter (measured).
static IMP g_constrain;
static NSRect fp_constrain(NSWindow *self, SEL cmd, NSRect rect, NSScreen *screen) {
    if (g_free || g_winfull) return rect;
    return ((NSRect(*)(id, SEL, NSRect, NSScreen *))g_constrain)(self, cmd, rect, screen);
}

// ---- The wanted state (s46). The page asks for a state, not a toggle (`fpui_fs_want`, the stub's
// `setFullscreen` on macOS). AppKit refuses a toggle while a transition runs, so a request then waits, and the
// latest one is applied when the transition is over (Did or a failure). Before this the page went through
// Skathi's `setFullscreen`, which compares with the window's style mask, already the target's from the start
// of ours: requests mid-transition were lost and 4 of 24 quick sequences ended in the state not asked for
// (in-out-in at 60 ms windowed, in-out-in-out at 0 ms fullscreen; measured, REPORT s46).
static NSWindow *g_window;
static BOOL g_want, g_busy, g_ours;
static void fp_apply(void);
static BOOL fp_is_native(void) { return (g_window.styleMask & NSWindowStyleMaskFullScreen) != 0; }
static BOOL fp_is_full(void) { return g_winfull || fp_is_native(); }
static void fp_win_enter(void);
static void fp_win_exit(void);
void fpui_fs_want(int on) {
    g_want = on != 0;
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] want %d (busy %d, now %d)", g_want, g_busy, fp_is_full());
    if (!g_busy) fp_apply();
}
// What the page's mirror reads while anything runs or waits (`is_fullscreen` through the stub's `fsTarget`):
// the wanted state; -1 when idle, and the page reads the window's own. The style mask is the target's from the
// start of a transition, and the page, re-reading it on every resize, turned its next quick toggle the wrong
// way (in-out-in asked "out" twice; measured, s46).
// Without a Space the style mask never says fullscreen, so the answer is ours for as long as it lasts.
int fpui_fs_target(void) { return g_busy || fp_is_full() != g_want ? g_want : g_winfull ? 1 : -1; }
// Whether a transition runs or a request waits. `fpui_fs_target` cannot say it: at rest in fullscreen without a
// Space it answers 1, because the style mask never will, so "no target" is not "at rest" there.
int fpui_fs_busy(void) { return g_busy || fp_is_full() != g_want; }
// For pinch.m: the main window, and whether its size is fullscreen's now (either kind, or on the way).
void *fpui_fs_window(void) { return (__bridge void *)g_window; }
int fpui_fs_owns_size(void) { return g_busy || fp_is_full() || g_want; }
static void fp_apply(void) {
    if (!g_window || g_busy || fp_is_full() == g_want) return;
    // The way out is the kind the window is in; the way in is the kind chosen (a window AppKit itself put in a
    // Space, from Mission Control, leaves it AppKit's way).
    if (g_winfull) return fp_win_exit();
    if (g_winkind && !fp_is_native()) return fp_win_enter();
    g_busy = YES;
    g_ours = YES;
    ((void (*)(id, SEL, id))g_toggle)(g_window, @selector(toggleFullScreen:), nil);
}
// A transition is over: the window's state is what it is, and a request that came meanwhile goes now (on the
// next turn of the run loop: AppKit is still finishing this one inside the notification).
static void fp_settled(void) {
    g_busy = NO;
    if (fp_is_full() != g_want) {
        if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] settled at %d, queued %d: applying", fp_is_full(), g_want);
        CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ fp_apply(); });
        CFRunLoopWakeUp(CFRunLoopGetMain());
    }
}
// A transition starts: ours, or one AppKit began (the green button goes through the page and so through
// `fpui_fs_want`; leaving from Mission Control does not) whose target becomes the wanted state.
static void fp_will(BOOL entering) {
    g_busy = YES;
    if (!g_ours) g_want = entering;
    g_ours = NO;
}

extern double fp_now_ms(void);
extern void fp_live_resize_test_drag(int on);
static void fp_fs_event(const char *what) {
    if (getenv("FPUI_FS_LOG")) fprintf(stderr, "[fpui fs] %s t=%.1f\n", what, fp_now_ms());
}

// ---- Fullscreen without a Space (`FPUI_FULLSCREEN=window`, the setting's default): the window stays in the
// Space it is in and takes the screen, as mpv's `--native-fs=no` and VLC's own fullscreen do. Entering a
// fullscreen Space is what freezes the picture (live_resize.rs `fs_did`); this way there is no Space to enter.
//
// - The frame is the one AppKit's fullscreen gives: the screen's, less the strip beside a camera housing. A
//   black window of the screen's whole size sits under ours as its child: the strip, and whatever of the
//   transparent window nothing paints, are black as in a fullscreen Space, not the desktop.
// - The title bar's container is hidden (the buttons are not moved) and comes back while the pointer is at the
//   top edge ("The title bar" below); the window is held to its size and not movable, and casts no shadow; all
//   of it is put back on the way out, with the frame.
// - The menu bar and the Dock hide through the app's presentation options, which hold only while this app is
//   active. They are set again whenever the window may have come back to the screen (the active Space
//   changed, the app or the window became active, it left the Dock), and the Dock is looked after from then
//   on ("The menu bar and the Dock" below). Away from the screen (another Space, minimised, closed) they are
//   the default's again, so a desktop without our window keeps its menu bar.
// - The transition is the Space kind's own picture: the window takes its end frame at once and the video
//   layer is animated between the boxes (`fp_layer_move`) on the way in; AppKit's animated resize on the way
//   out, with the menu bar and the Dock asked back only after it. FPUI_FS_WINDOW_MS: its length (350; 0 = at
//   once).
extern void fpui_fs_phase(void *window, int phase);
// The size (points) the transition without a Space now starting ends at, for whoever is told of its start
// (`fpui_fs_phase` 0 and 1); zero outside one.
static NSSize g_end;
void fpui_fs_end_size(double *w, double *h) {
    *w = g_end.width;
    *h = g_end.height;
}
static NSWindow *g_backing;
static BOOL g_win_shadow, g_win_movable;
static NSApplicationPresentationOptions g_win_options;
static const NSApplicationPresentationOptions kFPHide = NSApplicationPresentationAutoHideMenuBar | NSApplicationPresentationAutoHideDock;

void fpui_fs_kind(int window) { g_winkind = window != 0; }

static NSTimeInterval fp_win_duration(void) {
    const char *e = getenv("FPUI_FS_WINDOW_MS");
    return e ? MAX(0, atof(e)) / 1000.0 : 0.35;
}
static NSRect fp_win_target(NSScreen *screen) {
    NSRect r = screen.frame;
    // Beside a camera housing AppKit keeps the menu bar's height clear (33 pt where the safe area says 32).
    if (@available(macOS 12.0, *)) {
        if (screen.safeAreaInsets.top > 0) r.size.height -= MAX(screen.safeAreaInsets.top, NSApp.mainMenu.menuBarHeight);
    }
    return r;
}
static NSView *fp_titlebar(NSWindow *w) { return [w standardWindowButton:NSWindowCloseButton].superview.superview; }

static void fp_win_options(NSApplicationPresentationOptions options) {
    @try {
        NSApp.presentationOptions = options;
    } @catch (NSException *e) {
        NSLog(@"[fpui fs] presentation options refused: %@", e);
    }
}

// ---- What happened, for a defect only hands can reproduce (the Dock left over the window after a swipe to
// another Space and back): one line per event with the state around it, appended to `fullscreen.log` in the
// data folder (`fpui_fs_logfile`; FPUI_FS_FILELOG=0: none), and to stderr under FPUI_FS_LOG. No names in it.
static FILE *g_logf;
void fpui_fs_logfile(const char *path) {
    const char *e = getenv("FPUI_FS_FILELOG");
    if (g_logf || !path || (e && strcmp(e, "0") == 0)) return;
    struct stat st;
    g_logf = fopen(path, stat(path, &st) == 0 && st.st_size > (1 << 20) ? "w" : "a");
}
// What the window server has on screen of the Dock and the menu bar, which is not what the app asked for: the
// Dock's own window (its level; the screen's size whether the Dock is at the bottom or a side) and the menu
// bar's are in the list of on-screen windows only while they show (measured: both there in a window, both gone
// 0.4 s after the options hide them, back with the options). Owner, level and bounds need no permission.
// "D" the Dock, "M" the menu bar, "X" another window of the Dock's above the desktop (what Mission Control and
// its kin are expected to be: not measured), "-" none of them.
static NSString *fp_bars(void) {
    BOOL dock = NO, menu = NO, other = NO;
    NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary *d in list) {
        NSInteger layer = [d[(id)kCGWindowLayer] integerValue];
        if ([d[(id)kCGWindowOwnerName] isEqual:@"Dock"]) {
            if (layer == CGWindowLevelForKey(kCGDockWindowLevelKey)) dock = YES;
            else if (layer >= 0) other = YES;
        }
        if (layer == CGWindowLevelForKey(kCGMainMenuWindowLevelKey)) menu = YES;
    }
    NSString *s = [NSString stringWithFormat:@"%@%@%@", dock ? @"D" : @"", menu ? @"M" : @"", other ? @"X" : @""];
    return s.length ? s : @"-";
}
// The Dock over the window with nothing of its own going on. FPUI_FS_DOCK_SIM=1: one that nothing moves, to
// walk the whole ladder below without it (a simulation).
static BOOL fp_dock_stands(void) {
    NSString *s = fp_bars();
    return getenv("FPUI_FS_DOCK_SIM") || ([s hasPrefix:@"D"] && ![s hasSuffix:@"X"]);
}
static NSString *fp_state(void) {
    NSWindow *w = g_window;
    NSScreen *screen = w.screen ?: NSScreen.mainScreen;
    NSPoint p = NSEvent.mouseLocation;
    return [NSString stringWithFormat:@"app=%lu sys=%lu active=%d key=%d space=%d visible=%d occluded=%d level=%ld ptr=%.0f,%.0f on-screen=%@ vf=%@ win=%@",
                                      (unsigned long)NSApp.presentationOptions, (unsigned long)NSApp.currentSystemPresentationOptions, NSApp.active, w.keyWindow, w.onActiveSpace, w.visible,
                                      (w.occlusionState & NSWindowOcclusionStateVisible) == 0, (long)w.level, p.x, p.y, fp_bars(), NSStringFromRect(screen.visibleFrame), NSStringFromRect(w.frame)];
}
static void fp_note(NSString *what) {
    BOOL err = getenv("FPUI_FS_LOG") != NULL;
    if (!g_logf && !err) return;
    NSString *line = [NSString stringWithFormat:@"%.3f %@ | %@", NSDate.date.timeIntervalSince1970, what, fp_state()];
    if (g_logf) fprintf(g_logf, "%s\n", line.UTF8String), fflush(g_logf);
    if (err) fprintf(stderr, "[fpui fs] note %s\n", line.UTF8String);
}

// ---- The menu bar and the Dock while the window fills the screen.
// The request is the app's presentation options; the system honours them while the app is active. After a swipe
// to another Space and back the Dock can be left standing over the window although the options never changed
// (VLC has the same): the request made on the way back lands inside the Space's animation. So, besides the
// request at the moment itself:
// - `fp_dock_swap`, some time after anything that may have brought the window back to the screen: the Dock's
//   half of the options goes to "hidden" and, a moment later, back to "auto-hide". Both keep the Dock away and
//   neither touches the menu bar, so nothing is seen when all is well, and it is a real change of the request
//   each time (writing the value the options already have asks for nothing).
// - `fp_dock_watch`, twice a second from the pointer's timer: a Dock that stands (`fp_bars`: what is on screen,
//   not what was asked for) with the pointer nowhere near its edge for a second and a half is swapped again, then
//   the options go all the way to the default and back (what leaving fullscreen and entering again does, which
//   is seen to move it), both once more; if it still stands, the window is lifted just over the Dock's level
//   for as long as the app is active and the Dock is there (FPUI_FS_DOCK: `auto` all of this, `options` no
//   lifting, `level` lifted from the start, `off` the request alone, as beta.39).
static const NSApplicationPresentationOptions kFPSwap = NSApplicationPresentationAutoHideMenuBar | NSApplicationPresentationHideDock;
static int g_swap_seq, g_heal_tries;
static CFTimeInterval g_dock_since, g_heal_at;
static BOOL g_lifted;
static NSInteger g_win_level;
static CGFloat g_dock_room[3]; // bottom, left, right
static int fp_dock_mode(void) { // 0 off, 1 options, 2 auto, 3 level
    const char *e = getenv("FPUI_FS_DOCK");
    return !e ? 2 : strcmp(e, "off") == 0 ? 0 : strcmp(e, "options") == 0 ? 1 : strcmp(e, "level") == 0 ? 3 : 2;
}
static BOOL fp_win_shown(void) { return g_winfull && g_window.visible && !g_window.miniaturized && g_window.onActiveSpace; }
// Over the Dock, under the menu bar (20 and 24): the Dock cannot stand over the window, the menu bar still
// slides over it. Only while the app is active: at that level the window would cover another app's.
static void fp_lift(BOOL on, const char *why) {
    if (on == g_lifted || !g_window) return;
    if (on) g_win_level = g_window.level;
    g_window.level = on ? CGWindowLevelForKey(kCGDockWindowLevelKey) + 1 : g_win_level;
    g_lifted = on;
    fp_note([NSString stringWithFormat:@"lift %d (%s)", on, why]);
}
static void fp_dock_swap(const char *why, NSTimeInterval after, BOOL whole) {
    if (fp_dock_mode() == 0) return;
    int seq = g_swap_seq;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(after * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (seq != g_swap_seq || g_busy || !fp_win_shown() || !NSApp.active) return;
      fp_note([NSString stringWithFormat:@"swap (%s%s): before", why, whole ? ", whole" : ""]);
      fp_win_options(whole ? g_win_options : kFPSwap);
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.12 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        // Whatever came meanwhile (the way out, another Space) has made its own request.
        if (seq != g_swap_seq || g_busy || !fp_win_shown()) return;
        fp_win_options(kFPHide);
        fp_note([NSString stringWithFormat:@"swap (%s): after", why]);
      });
    });
}
static void fp_win_present(const char *why) {
    if (!g_window) return;
    BOOL shown = fp_win_shown();
    BOOL set = NSApp.presentationOptions == kFPHide;
    fp_note([NSString stringWithFormat:@"present (%s): shown %d, before", why, shown]);
    if (!shown || !NSApp.active) fp_lift(NO, why);
    if (!shown) {
        g_swap_seq++;
        fp_win_options(g_win_options);
    } else {
        if (!set) fp_win_options(kFPHide);
        if (NSApp.active) {
            if (fp_dock_mode() == 3) fp_lift(YES, why);
            // After the Space's animation (about half a second), and once more when everything has come to rest.
            // Not on the way in: nothing has been away.
            g_dock_since = 0;
            g_swap_seq++;
            if (strcmp(why, "enter") != 0) {
                fp_dock_swap(why, 0.7, NO);
                fp_dock_swap(why, 2.0, NO);
            }
        }
    }
    fp_note([NSString stringWithFormat:@"present (%s): after", why]);
}
static void fp_dock_watch(void) {
    int mode = fp_dock_mode();
    if (mode == 0 || g_busy || !fp_win_shown() || !NSApp.active) {
        g_dock_since = 0;
        return;
    }
    NSScreen *screen = g_window.screen ?: NSScreen.mainScreen;
    CFTimeInterval now = CACurrentMediaTime();
    if (!fp_dock_stands()) {
        if (g_heal_tries) fp_note([NSString stringWithFormat:@"dock away after %d", g_heal_tries]);
        if (mode != 3) fp_lift(NO, "dock away");
        g_heal_tries = 0;
        g_dock_since = 0;
        return;
    }
    // Shown because it was asked for: the pointer is at the edge it stands on (or was a moment ago).
    // Where it stands and how thick, as the screen had it on the way in (`g_dock_room`: nothing when the viewer
    // keeps the Dock hidden, and then any of its three edges counts, to a Dock's usual size).
    NSRect f = screen.frame;
    NSPoint p = NSEvent.mouseLocation;
    CGFloat b = g_dock_room[0] > 4 ? g_dock_room[0] : g_dock_room[1] > 4 || g_dock_room[2] > 4 ? 0 : 130;
    CGFloat l = g_dock_room[1] > 4 ? g_dock_room[1] : g_dock_room[0] > 4 || g_dock_room[2] > 4 ? 0 : 130;
    CGFloat r = g_dock_room[2] > 4 ? g_dock_room[2] : g_dock_room[0] > 4 || g_dock_room[1] > 4 ? 0 : 130;
    BOOL near = (b > 0 && p.y < NSMinY(f) + b + 24) || (l > 0 && p.x < NSMinX(f) + l + 24) || (r > 0 && p.x > NSMaxX(f) - r - 24);
    if (near) {
        g_dock_since = 0;
        return;
    }
    if (g_dock_since == 0) {
        g_dock_since = now;
        fp_note(@"dock stands, pointer away");
        return;
    }
    if (now - g_dock_since < 1.5 || now < g_heal_at) return;
    g_heal_tries++;
    g_heal_at = now + (g_heal_tries <= 4 ? 1.5 : 5.0);
    if (g_heal_tries > 12) return;
    fp_note([NSString stringWithFormat:@"dock stands: try %d", g_heal_tries]);
    g_swap_seq++;
    if (g_heal_tries <= 4 || mode == 1) fp_dock_swap("watch", 0, g_heal_tries % 2 == 0);
    else fp_lift(YES, "watch");
}

// ---- The title bar while the window fills the screen. In a fullscreen Space AppKit keeps the title bar away
// and slides it in under the menu bar when the pointer reaches the top edge; here the window is an ordinary
// one whose title bar we hid, so the same has to be ours. The real title bar is shown and hidden (its
// container; the buttons are not moved, CLAUDE.md gotcha 15), over the page's own top bar: the pointer at the
// window's top edge, or above it in the strip beside a camera housing where the menu bar slides in, brings it;
// it goes when the pointer has left the bar. The green button leaves fullscreen (`toggleFullScreen:` with a
// sender, the page's path), the red one closes the window, the yellow one is disabled as in a Space.
// The buttons themselves are the page's to show, with its interface, as in a window (Skathi places them, and
// a button shown behind its back was laid out again by AppKit where Skathi had not put it, measured). So the
// page is told (`g_bar_event`, the `topbar` event) and keeps its interface up for as long as the bar is.
static BOOL g_bar, g_bar_held;
static void (*g_bar_event)(int);
static NSTimer *g_poll;
static CFTimeInterval g_bar_out;
static int g_poll_n;
void fpui_fs_on_bar(void (*event)(int)) { g_bar_event = event; }
static void fp_bar_buttons(void) {
    NSButton *b = [g_window standardWindowButton:NSWindowMiniaturizeButton];
    if (g_winfull && b.enabled) b.enabled = NO;
}
static void fp_bar_note(const char *why) {
    NSMutableString *b = [NSMutableString string];
    for (NSNumber *n in @[ @(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton) ]) {
        NSButton *x = [g_window standardWindowButton:n.unsignedIntegerValue];
        [b appendFormat:@" %@ enabled %d hidden %d;", NSStringFromRect([x convertRect:x.bounds toView:nil]), x.enabled, x.hidden];
    }
    NSView *bar = fp_titlebar(g_window);
    fp_note([NSString stringWithFormat:@"bar %d (%s): container %@ hidden %d, buttons%@", g_bar, why, NSStringFromRect(bar.frame), bar.hidden, b]);
}
static void fp_bar(BOOL on, const char *why) {
    if (!g_winfull || on == g_bar) return;
    g_bar = on;
    NSView *bar = fp_titlebar(g_window);
    fp_bar_buttons();
    if (on) {
        bar.alphaValue = 0;
        bar.hidden = NO;
    }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *c) {
      c.duration = 0.15;
      bar.animator.alphaValue = on ? 1 : 0;
    } completionHandler:^{
      if (!g_bar && g_winfull) bar.hidden = YES;
      if (!g_bar) bar.alphaValue = 1;
    }];
    if (g_bar_event) g_bar_event(on);
    fp_bar_note(why);
}
static void fp_poll(void) {
    if (!g_winfull) return;
    if (++g_poll_n % 8 == 0) fp_dock_watch();
    NSWindow *w = g_window;
    if (g_busy || !NSApp.active || !w.keyWindow || !fp_win_shown()) return fp_bar(NO, "inactive");
    NSRect f = w.frame, s = (w.screen ?: NSScreen.mainScreen).frame;
    NSPoint p = NSEvent.mouseLocation;
    CGFloat h = MAX(fp_titlebar(w).frame.size.height, 28);
    BOOL across = p.x >= NSMinX(s) && p.x <= NSMaxX(s) && p.y <= NSMaxY(s) + 1;
    CFTimeInterval now = CACurrentMediaTime();
    if (!g_bar) {
        if (across && p.y >= NSMaxY(f) - 2 && NSEvent.pressedMouseButtons == 0) fp_bar(YES, "pointer");
        return;
    }
    fp_bar_buttons();
    if (g_bar_held) return;
    if (across && p.y >= NSMaxY(f) - h - 6) g_bar_out = 0;
    else if (g_bar_out == 0) g_bar_out = now;
    else if (now - g_bar_out > 0.3 && NSEvent.pressedMouseButtons == 0) fp_bar(NO, "pointer");
}
static void fp_poll_run(BOOL on) {
    [g_poll invalidate];
    g_poll = nil;
    if (!on) return;
    g_poll = [NSTimer timerWithTimeInterval:1.0 / 16 repeats:YES block:^(NSTimer *t) { fp_poll(); }];
    g_poll.tolerance = 0.02;
    [NSRunLoop.mainRunLoop addTimer:g_poll forMode:NSRunLoopCommonModes];
}

// The window stays resizable by its style mask, because AppKit disables the green button of one that is not
// (measured: `enabled` 0 and a click did nothing), and is held to the size it has through its size limits.
static NSSize g_win_min, g_win_max;
static void fp_win_lock(BOOL on) {
    NSWindow *w = g_window;
    NSSize now = [w contentRectForFrameRect:w.frame].size;
    w.contentMinSize = on ? now : g_win_min;
    w.contentMaxSize = on ? now : g_win_max;
}

static void fp_win_done(BOOL entered) {
    NSWindow *w = g_window;
    if (!entered) {
        fp_poll_run(NO);
        fp_lift(NO, "exit");
        g_swap_seq++;
        NSView *bar = fp_titlebar(w);
        bar.hidden = NO;
        bar.alphaValue = 1;
        w.hasShadow = g_win_shadow;
        w.movable = g_win_movable;
        // The menu bar and the Dock come back now, with the window at rest (fp_win_exit). Inside the change AppKit
        // fits every window to the screen again, and a window held to a content aspect ratio came out a point
        // off the frame it had just been given (1133x638 became 1133x637, 6 exits of 6, and the next way in
        // took that for the windowed frame); the ratio is lifted for the length of the call (8 of 8 exact).
        // Resize increments of one point are what lifts it: a zero ratio ended the process.
        NSSize aspect = w.contentAspectRatio;
        BOOL held = aspect.width > 0 && aspect.height > 0;
        if (held) w.contentResizeIncrements = NSMakeSize(1, 1);
        // The same fitting brings a window that hung over the screen's edge back inside it (150 pt to the right,
        // measured, 6 exits of 6): it goes back to where it was, in the same turn.
        NSRect rest = w.frame;
        fp_win_options(g_win_options);
        if (!NSEqualRects(w.frame, rest)) {
            if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] exit: fitted to %@, put back", NSStringFromRect(w.frame));
            [w setFrame:rest display:YES];
        }
        if (held) w.contentAspectRatio = aspect;
        if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] exit: options back, window %@ (asked %@)", NSStringFromRect(w.frame), NSStringFromRect(g_windowed));
        g_winfull = NO;
        // The yellow button is a window's again.
        [w standardWindowButton:NSWindowMiniaturizeButton].enabled = (w.styleMask & NSWindowStyleMaskMiniaturizable) != 0;
        fp_note(@"exit done");
        if (g_step) g_step();
    }
    else {
        fp_poll_run(YES);
        fp_note(@"enter done");
    }
    fp_fs_event(entered ? "did enter" : "did exit");
    g_end = NSZeroSize;
    fpui_fs_phase((__bridge void *)w, 2);
    fp_settled();
}

static void fp_win_enter(void) {
    NSWindow *w = g_window;
    NSScreen *screen = w.screen ?: NSScreen.mainScreen;
    NSRect all = screen.frame, target = fp_win_target(screen);
    NSTimeInterval duration = fp_win_duration();
    g_busy = YES;
    g_winfull = YES;
    g_windowed = w.frame;
    g_win_shadow = w.hasShadow;
    g_win_movable = w.movable;
    g_win_options = NSApp.presentationOptions & ~kFPHide;
    fp_fs_event("will enter");
    g_end = target.size;
    fpui_fs_phase((__bridge void *)w, 0);
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] window enter: %.3f s from %@ to %@", duration, NSStringFromRect(g_windowed), NSStringFromRect(target));

    NSWindow *b = [[NSWindow alloc] initWithContentRect:all styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    b.releasedWhenClosed = NO;
    b.opaque = NO;
    b.backgroundColor = NSColor.clearColor;
    b.hasShadow = NO;
    b.ignoresMouseEvents = YES;
    b.animationBehavior = NSWindowAnimationBehaviorNone;
    b.contentView.wantsLayer = YES;
    b.contentView.layer.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    g_backing = b;

    g_bar = g_bar_held = NO;
    g_heal_tries = 0;
    g_dock_since = 0;
    fp_titlebar(w).hidden = YES;
    g_win_min = w.contentMinSize;
    g_win_max = w.contentMaxSize;
    g_dock_room[0] = NSMinY(screen.visibleFrame) - NSMinY(all);
    g_dock_room[1] = NSMinX(screen.visibleFrame) - NSMinX(all);
    g_dock_room[2] = NSMaxX(all) - NSMaxX(screen.visibleFrame);
    w.movable = NO;
    w.hasShadow = NO;
    void (^place)(void) = ^{
      [w setFrame:target display:YES];
      fp_win_lock(YES);
      // A child follows its parent's moves, so it is attached once the parent is where it stays.
      [b setFrame:all display:YES];
      [w addChildWindow:b ordered:NSWindowBelow];
      if (duration > 0) {
          CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
          fade.fromValue = @0;
          fade.toValue = @1;
          fade.duration = duration;
          [b.contentView.layer addAnimation:fade forKey:@"fpui-fs"];
      }
    };
    NSView *v = duration > 0 ? fp_video_view(w) : nil;
    if (v) {
        fp_layer_move(v, fp_in_window(g_windowed, target), NSMakeRect(0, 0, target.size.width, target.size.height), duration, place, ^{ fp_win_done(YES); });
    } else {
        place();
        if (g_step) g_step();
        CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ fp_win_done(YES); });
        CFRunLoopWakeUp(CFRunLoopGetMain());
    }
    fp_win_present("enter");
}

static void fp_win_drop_backing(void) {
    if (!g_backing) return;
    [g_backing.parentWindow removeChildWindow:g_backing];
    [g_backing orderOut:nil];
    g_backing = nil;
}

// The way out, as the Space kind's (fp_start_exit): the desktop shows at once around the picture, and the
// window shrinks from the screen to its old frame in AppKit's own animated resize, the layer filling it.
static void fp_win_exit(void) {
    NSWindow *w = g_window;
    NSTimeInterval duration = fp_win_duration();
    g_busy = YES;
    fp_fs_event("will exit");
    g_end = g_windowed.size;
    fpui_fs_phase((__bridge void *)w, 1);
    if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] window exit: %.3f s from %@ to %@", duration, NSStringFromRect(w.frame), NSStringFromRect(g_windowed));
    fp_poll_run(NO);
    fp_lift(NO, "exit");
    g_swap_seq++;
    if (g_bar) {
        g_bar = g_bar_held = NO;
        fp_titlebar(w).hidden = YES;
        if (g_bar_event) g_bar_event(0);
    }
    fp_win_drop_backing();
    fp_win_lock(NO);
    // The shadow goes back on with the frame the shrinking starts from, and shrinks with the window, as it
    // does out of a Space. Put back at the end, it appeared in one frame around a window already at rest
    // (20-75 ms after the animation, every exit of 12 in a capture at the display's rate).
    w.hasShadow = g_win_shadow;
    // The menu bar and the Dock come back when the window is at rest (fp_win_done), not here: 110-170 ms after
    // the menu bar is asked back the window server answers nothing for 40-120 ms, and the main thread, which
    // steps the resize, waited in its calls to it (a transaction's commit, a fence, the page's next drawable):
    // the shrinking window stood still mid-way, in every exit (64 of 64 with no capture running; the longest
    // step is 14-34 ms with the options left for the end, 64 exits). The Dock alone coming back costs no such
    // wait; the menu bar cannot be asked back without it.
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
      g_resize_time = duration;
      [w setFrame:g_windowed display:YES animate:duration > 0];
      g_resize_time = 0;
      fp_win_done(NO);
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
}

// `then` on the main thread once `drawable` has been shown (child.rs `refit_after`): the video layer's
// gravity is put back only when a drawable of its new size is its contents.
void fpui_fs_when_shown(void *drawable, void (*then)(void)) {
    [(__bridge id<MTLDrawable>)drawable addPresentedHandler:^(id<MTLDrawable> d) {
      dispatch_async(dispatch_get_main_queue(), ^{ then(); });
    }];
}

// The screen changed under a window that fills it (a resolution, a display gone): fill it again.
static void fp_win_refit(void) {
    if (!g_winfull || g_busy) return;
    NSScreen *screen = g_window.screen ?: NSScreen.mainScreen;
    [g_window removeChildWindow:g_backing];
    g_window.contentMinSize = NSZeroSize;
    g_window.contentMaxSize = NSMakeSize(FLT_MAX, FLT_MAX);
    [g_window setFrame:fp_win_target(screen) display:YES];
    fp_win_lock(YES);
    [g_backing setFrame:screen.frame display:YES];
    [g_window addChildWindow:g_backing ordered:NSWindowBelow];
}

static void fp_win_observe(NSWindow *window) {
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    void (^present)(NSNotification *) = ^(NSNotification *n) {
      if (g_winfull) fp_win_present(n.name.UTF8String);
    };
    void (^note)(NSNotification *) = ^(NSNotification *n) {
      if (g_winfull) fp_note(n.name);
    };
    [nc addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
      if (!g_winfull) return;
      fp_lift(NO, "resign");
      fp_note(n.name);
    }];
    for (NSNotificationName name in @[ NSWindowDidResignKeyNotification, NSWindowDidChangeOcclusionStateNotification, NSWindowDidChangeScreenNotification ])
        [nc addObserverForName:name object:window queue:nil usingBlock:note];
    [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification object:nil queue:nil usingBlock:present];
    [nc addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:present];
    for (NSNotificationName name in @[ NSWindowDidBecomeKeyNotification, NSWindowDidMiniaturizeNotification, NSWindowDidDeminiaturizeNotification ])
        [nc addObserverForName:name object:window queue:nil usingBlock:present];
    [nc addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:nil usingBlock:^(NSNotification *n) { fp_win_refit(); }];
    // FPUI_FS_LOG: every frame the window takes, on the native clock: the steps of an animated resize.
    if (getenv("FPUI_FS_LOG"))
        [nc addObserverForName:NSWindowDidResizeNotification object:window queue:nil usingBlock:^(NSNotification *n) {
          fprintf(stderr, "[fpui fs] resize t=%.2f %.0fx%.0f\n", fp_now_ms(), window.frame.size.width, window.frame.size.height);
        }];
    // Closed while it fills the screen: the black under it goes with it, and the menu bar and the Dock come back
    // (the options are the app's, and the app may live on).
    [nc addObserverForName:NSWindowWillCloseNotification object:window queue:nil usingBlock:^(NSNotification *n) {
      if (!g_winfull) return;
      fp_poll_run(NO);
      if (g_bar && g_bar_event) g_bar_event(0);
      g_bar = NO;
      fp_win_drop_backing();
      g_winfull = NO;
      fp_win_present("close");
    }];
}

void fpui_app_menu_test(int what);
// FPUI_FS_TEST=<what>@<ms>,...: in process, what a test cannot do by hand. `deact`/`act`: the app deactivated
// and active again; `hide`/`unhide`; `mini`/`demini`; `menu`: AppKit's menu item (`toggleFullScreen:` with a
// sender); `space`: what a change of the active Space runs; `native`/`window`: the setting.
// The first window of the page's own that is not the player's (test steps `key2`, `close2`).
static NSWindow *fp_other_window(void) {
    for (NSWindow *w in NSApp.windows)
        if (w != g_window && w.visible && w.parentWindow != nil && [NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) return w;
    for (NSWindow *w in NSApp.windows)
        if (w != g_window && w.visible && [NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) return w;
    return nil;
}

// The player's window as it is now. While it floats on every Space (the mini player) Skathi's gpui stands a
// panel of another class in for it, moves the page's view there and orders the first window out
// (gpui_macos `sync_panel`): then that panel is the player's window, and `g_window` is parked.
static NSWindow *fp_player_now(void) {
    for (NSWindow *w in NSApp.windows)
        if (w.visible && [NSStringFromClass([w class]) isEqual:@"GPUIWorkspacePanel"]) return w;
    return g_window;
}

// A window of the page's own (Skathi's SkWindow with the system's title bar: the settings').
// 1: to the front, with the keyboard. Skathi's window has no call for it, and hiding and showing it, which
//    reads `activate` again, left its picture up to 2 s behind its content (measured).
// 2: put in front of the other windows of its level, without the keyboard. It is an ordinary window (not the
//    player's child: a child was dragged by its title bar at the rate the player's main thread left free, issue
//    #141), and the mini player's panel is ordered in at the level the settings float at, over them where the
//    two meet; the way back orders the player's window in over them the same way. Returns 1 when there was such
//    a window.
int fpui_own_window(int what) {
    NSWindow *own = nil;
    for (NSWindow *w in NSApp.windows) {
        if (w == g_window || ![NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) continue;
        if (!(w.styleMask & NSWindowStyleMaskTitled) || w.windowNumber <= 0) continue;
        own = w;
        break;
    }
    if (!own) return 0;
    if (what == 1) {
        // Not the application: a request for the settings comes from somebody using it, and a run of the
        // tests in the background must not take the screen's focus by asking twice.
        [own makeKeyAndOrderFront:nil];
    } else if (what == 2) {
        if (!own.visible) return 1;
        [own orderFront:nil];
        if (getenv("FPUI_FS_LOG")) NSLog(@"[fpui fs] own window %ld raised (level %ld)", (long)own.windowNumber, (long)own.level);
    }
    return 1;
}

// ---- The cursor at rest (`fpui_cursor_rest`).
// The page hides the cursor when the bars go idle with `cursor: none`, and on a Mac that hides nothing: Skathi
// maps `none` to gpui's `CursorStyle::Hidden`, which gpui_macos draws as the arrow (`native_cursor`). Only a key
// press hid it, through gpui's own `[NSCursor setHiddenUntilMouseMoves:YES]`. So the page calls this when its
// rule says the cursor goes, and this does what the key press does: hidden until the mouse moves, which is the
// way back the setting wants. Only where the viewer is looking at our picture: the application active, the
// window the player is in now (the main window or the mini player's panel) key and on screen, and the pointer
// over it with no other window above it there (a menu's or the settings' window, another application's).
// Returns 1 when it hid the cursor. Main thread.
// FPUI_FS_LOG: a line per call, with the reason it was left shown.
static int fp_cursor_rest_said(const char *why, int hid) {
    if (getenv("FPUI_FS_LOG")) fprintf(stderr, "[fpui cursor] rest t=%.1f %s\n", fp_now_ms(), why);
    return hid;
}
int fpui_cursor_rest(void) {
    NSWindow *w = fp_player_now();
    if (!w || !w.visible || w.miniaturized) return fp_cursor_rest_said("shown: no player window on screen", 0);
    if (!NSApp.isActive || !w.isKeyWindow) return fp_cursor_rest_said("shown: not the key window of the active app", 0);
    NSPoint p = NSEvent.mouseLocation;
    if (!NSPointInRect(p, w.frame)) return fp_cursor_rest_said("shown: the pointer is outside the window", 0);
    if ([NSWindow windowNumberAtPoint:p belowWindowWithWindowNumber:0] != w.windowNumber)
        return fp_cursor_rest_said("shown: another window is over the pointer", 0);
    [NSCursor setHiddenUntilMouseMoves:YES];
    return fp_cursor_rest_said("hidden until the mouse moves", 1);
}

// ---- The keyboard across the mini player's way in and out (`fpui_player_keys`).
// The mini player is Skathi's panel, which is nonactivating: a click on it while another application is active
// gives it the keyboard and leaves that application the active one. Skathi's swap back to the player's own
// window hands the key status over (`makeKeyWindow`), but an ordinary window of an inactive application gets no
// keys from the window server, so after the way out by the key, the corner button or the menu the next keys
// went to the other application (the owner, beta.74). 1, as a way begins: whether this application has the
// keyboard (one of its windows key: the panel, a menu's window), whether it is the active one, and whether the
// viewer has just (1 s) pressed a key or a button in a window of ours, the press that started the way. 2, once
// the way's swap has landed: the window the player is in now is made key; and when the application was
// active or that press started the way, it is ordered front and the application is active again (the swap
// from the panel had taken it away). A way started by anything else while another application is active (a
// media key that ends the last file, the file closing) takes nothing from that application. A settings window
// of ours that has the keyboard keeps it. FPUI_PLAYER_KEYS=0 leaves all of it out, for measuring against; a test
// run (`SK_WINDOW_FOCUS=never`, windows that never take the focus) has it only with FPUI_PLAYER_KEYS=1.
static BOOL g_keys_had, g_keys_front;
// When the viewer last pressed a key or a button in a window of ours, on the media clock (a local monitor:
// what AppKit hands to `-[NSApplication sendEvent:]`). The press on the mini player's panel that starts a way
// may have come while another application stayed the active one, and nothing of ours is key then.
static CFTimeInterval g_keys_input;
static void fp_keys_watch(void) {
    static id monitor;
    if (monitor) return;
    NSEventMask mask = NSEventMaskKeyDown | NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown | NSEventMaskLeftMouseUp | NSEventMaskRightMouseUp;
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent *(NSEvent *e) {
      if (e.window) g_keys_input = CACurrentMediaTime();
      return e;
    }];
}
static NSString *fp_keys_name(NSWindow *w) {
    if (!w) return @"none";
    return [NSString stringWithFormat:@"%ld %@%@%@", (long)w.windowNumber, NSStringFromClass(w.class), w == g_window ? @" (player)" : @"", w.visible ? @"" : @" (hidden)"];
}
static void fp_keys_note(const char *what) {
    if (!getenv("FPUI_FS_LOG")) return;
    NSWindow *k = NSApp.keyWindow;
    fprintf(stderr, "[fpui keys] %s t=%.1f active %d key %s player-now %s first-responder %s\n", what, fp_now_ms(), NSApp.isActive,
            fp_keys_name(k).UTF8String, fp_keys_name(fp_player_now()).UTF8String, k ? NSStringFromClass(k.firstResponder.class).UTF8String : "-");
}
int fpui_player_keys(int what) {
    // A test run's windows never take the focus (`SK_WINDOW_FOCUS=never`): there a way gives nothing unless
    // the run asks for it (`FPUI_PLAYER_KEYS=1`), so a posted click does not take the screen from the viewer.
    const char *off = getenv("FPUI_PLAYER_KEYS"), *focus = getenv("SK_WINDOW_FOCUS");
    BOOL skip = off ? !strcmp(off, "0") : focus && !strcmp(focus, "never");
    if (what == 1) {
        BOOL pressed = g_keys_input > 0 && CACurrentMediaTime() - g_keys_input < 1.0;
        g_keys_front = NSApp.isActive || pressed;
        g_keys_had = g_keys_front || NSApp.keyWindow != nil;
        fp_keys_note(!g_keys_had ? "begin (had not)" : NSApp.isActive ? "begin (active)" : pressed ? "begin (a press in our window)" : "begin (a window of ours key, no press)");
        return g_keys_had;
    }
    if (what != 2) return 0;
    BOOL had = g_keys_had, front = g_keys_front;
    g_keys_had = g_keys_front = NO;
    NSWindow *now = fp_player_now();
    if (!had || skip || !now.visible) {
        fp_keys_note(!had ? "end (left alone)" : skip ? "end (left alone: a test run, or FPUI_PLAYER_KEYS=0)" : "end (left alone: no window)");
        return 0;
    }
    NSWindow *k = NSApp.keyWindow;
    BOOL own = k && k != now && k.visible && (k.styleMask & NSWindowStyleMaskTitled) && [NSStringFromClass(k.class) hasSuffix:@"GPUIWindow"];
    BOOL panel = (now.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0;
    if (front && !NSApp.isActive && !panel) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        // `activate` (macOS 14) is a request the system may turn down; the viewer's own key or click in our
        // window has just started this, which is what the older call stands for.
        [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
    }
    if (own) fp_keys_note("end (settings keep it)");
    else if (front) [now makeKeyAndOrderFront:nil], fp_keys_note("end (player's window key and front)");
    else [now makeKeyWindow], fp_keys_note("end (player's window key, the application left in the background)");
    return 1;
}

// Test step `wins`: every window of the app, by class and number, never by title.
static void fp_wins_note(void) {
    for (NSWindow *w in NSApp.windows) {
        NSLog(@"[fpui fs] win %ld %@%@ level %ld visible %d key %d main %d onActiveSpace %d occluded %d parent %ld children %lu alpha %.2f frame %@",
              (long)w.windowNumber, NSStringFromClass([w class]), w == g_window ? @" (player)" : @"", (long)w.level, w.visible, w.keyWindow, w.mainWindow, w.onActiveSpace,
              !(w.occlusionState & NSWindowOcclusionStateVisible), (long)w.parentWindow.windowNumber, (unsigned long)w.childWindows.count, w.alphaValue, NSStringFromRect(w.frame));
    }
}

static NSRunningApplication *g_test_front;
static void fp_test(void) {
    const char *e = getenv("FPUI_FS_TEST");
    if (!e) return;
    g_test_front = NSWorkspace.sharedWorkspace.frontmostApplication;
    for (NSString *item in [@(e) componentsSeparatedByString:@","]) {
        NSArray<NSString *> *p = [item componentsSeparatedByString:@"@"];
        if (p.count != 2) continue;
        NSString *what = p[0];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(p[1].doubleValue * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
          if ([what isEqual:@"deact"]) [NSApp deactivate];
          else if ([what isEqual:@"act"]) [NSApp activateIgnoringOtherApps:YES];
          else if ([what isEqual:@"hide"]) [NSApp hide:nil];
          else if ([what isEqual:@"unhide"]) [NSApp unhide:nil], [NSApp activateIgnoringOtherApps:YES];
          else if ([what isEqual:@"mini"]) [g_window miniaturize:nil];
          else if ([what isEqual:@"demini"]) [g_window deminiaturize:nil];
          else if ([what isEqual:@"menu"]) [g_window toggleFullScreen:NSApp];
          else if ([what isEqual:@"space"]) fp_win_present("test");
          else if ([what isEqual:@"native"]) g_winkind = NO;
          else if ([what isEqual:@"window"]) g_winkind = YES;
          // A simulation of the Space coming back: the notification our own observer listens for, posted here.
          else if ([what isEqual:@"spacesim"]) [NSWorkspace.sharedWorkspace.notificationCenter postNotificationName:NSWorkspaceActiveSpaceDidChangeNotification object:NSWorkspace.sharedWorkspace];
          // A simulation of the Dock left standing: the options to the default behind the state's back.
          else if ([what isEqual:@"dockshow"]) fp_win_options(g_win_options);
          else if ([what isEqual:@"bar"]) g_bar_held = YES, fp_bar(YES, "test");
          else if ([what isEqual:@"nobar"]) g_bar_held = NO, fp_bar(NO, "test");
          else if ([what isEqual:@"barinfo"]) fp_bar_note("test");
          else if ([what isEqual:@"green"]) [[g_window standardWindowButton:NSWindowZoomButton] performClick:nil];
          else if ([what isEqual:@"yellow"]) [[g_window standardWindowButton:NSWindowMiniaturizeButton] performClick:nil];
          else if ([what isEqual:@"red"]) [[g_window standardWindowButton:NSWindowCloseButton] performClick:nil];
          else if ([what isEqual:@"lift"]) fp_lift(YES, "test");
          // The app menu's "Settings…" (app_menu.m): `menusettings` the item as a click performs it, `cmdcomma`
          // Cmd+comma as NSApplication hands a key equivalent round (the key window, then the menu bar).
          else if ([what isEqual:@"menusettings"]) fpui_app_menu_test(0);
          else if ([what isEqual:@"cmdcomma"]) fpui_app_menu_test(1);
          // A window of the page's own beside the player's (the settings', Skathi's SkWindow). `wins`: every
          // window of the app as AppKit has it; `key2` / `key1`: the keyboard to that window or back to the
          // player's; `move2:<dx>:<dy>`: it moved; `size2:<w>:<h>`: its content resized; `close2`: its close button; `cmdw`: the menu's Close Window, which Cmd+W performs, sent
          // down the responder chain as the key equivalent sends it.
          else if ([what isEqual:@"wins"]) fp_wins_note();
          // `keys`: who has the keyboard (the active state, the key window, its first responder). `pkey:<code>`:
          // a key press (macOS virtual key code, down and up) posted to the application's own queue, where
          // AppKit hands it to the key window as it hands a real one; with no key window it goes nowhere,
          // and the line says so.
          else if ([what isEqual:@"keys"]) fp_keys_note("test");
          // `panelkey`: the player's window made key without activating the application, which is what the
          // window server does with a click on the mini player's panel (nonactivating) while another
          // application is the active one. A click posted to our own queue activates the application instead.
          // `yield`: the application that was the active one when the run started is made the active one again
          // (`deact` alone does not take it from an application that has just activated itself).
          else if ([what isEqual:@"yield"]) {
              NSRunningApplication *other = g_test_front;
              if (other && ![other isEqual:NSRunningApplication.currentApplication]) {
                  // Not `@available`: below the deployment target it calls compiler-rt's
                  // __isPlatformVersionAtLeast, which the Rust link does not carry under LTO.
                  SEL yield = NSSelectorFromString(@"yieldActivationToApplication:");
                  if ([NSApp respondsToSelector:yield]) ((void (*)(id, SEL, id))objc_msgSend)(NSApp, yield, other);
                  [other activateWithOptions:0];
              } else [NSApp deactivate];
              dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ fp_keys_note("yield"); });
          }
          else if ([what isEqual:@"panelkey"]) [fp_player_now() makeKeyWindow], fp_keys_note("panelkey");
          else if ([what hasPrefix:@"pkey:"]) {
              NSWindow *k = NSApp.keyWindow;
              unsigned short code = (unsigned short)[what substringFromIndex:5].intValue;
              fp_keys_note("pkey");
              for (int up = 0; up < 2 && k; up++) {
                  NSEvent *ev = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0
                                                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:k.windowNumber context:nil
                                               characters:@"p" charactersIgnoringModifiers:@"p" isARepeat:NO keyCode:code];
                  [NSApp postEvent:ev atStart:NO];
              }
              if (!k) fprintf(stderr, "[fpui keys] pkey t=%.1f: no key window, the press goes nowhere\n", fp_now_ms());
          }
          else if ([what isEqual:@"key2"]) [fp_other_window() makeKeyAndOrderFront:nil];
          else if ([what isEqual:@"key1"]) [g_window makeKeyAndOrderFront:nil];
          // `move2:dx:dy`: that window moved by so much, as a drag of its title bar leaves it.
          else if ([what hasPrefix:@"move2:"]) {
              NSArray<NSString *> *d = [what componentsSeparatedByString:@":"];
              NSWindow *w = fp_other_window();
              if (d.count == 3 && w) [w setFrameOrigin:NSMakePoint(w.frame.origin.x + d[1].doubleValue, w.frame.origin.y - d[2].doubleValue)];
          }
          // `size2:w:h`: its content made that size, its top left corner kept, as a drag of its corner leaves it.
          else if ([what hasPrefix:@"size2:"]) {
              NSArray<NSString *> *d = [what componentsSeparatedByString:@":"];
              NSWindow *w = fp_other_window();
              if (d.count == 3 && w) {
                  NSRect f = [w frameRectForContentRect:NSMakeRect(0, 0, d[1].doubleValue, d[2].doubleValue)];
                  f.origin = NSMakePoint(w.frame.origin.x, NSMaxY(w.frame) - f.size.height);
                  [w setFrame:f display:YES];
              }
          }
          else if ([what isEqual:@"close2"]) [[fp_other_window() standardWindowButton:NSWindowCloseButton] performClick:nil];
          else if ([what isEqual:@"cmdw"]) {
              BOOL sent = [NSApp sendAction:@selector(performClose:) to:nil from:nil];
              NSLog(@"[fpui fs] cmdw: performClose: sent %d, key window is the player's %d", sent, NSApp.keyWindow == g_window);
          }
          // `frame:x:y:w:h`: the window put there, as a drag would leave it (the page is not asked).
          else if ([what hasPrefix:@"frame:"]) {
              NSArray<NSString *> *f = [what componentsSeparatedByString:@":"];
              if (f.count == 5 && !fp_is_full()) [g_window setFrame:NSMakeRect(f[1].doubleValue, f[2].doubleValue, f[3].doubleValue, f[4].doubleValue) display:YES];
          }
          // `sweep:w:h:ms[:hz[:live]]`: the window's frame taken to that size in steps (120 a second), its top
          // left corner where it is, as a drag of the bottom right corner would take it. Plain: the sizes and
          // their pace only, from the main queue. `live`: as near to a drag as a process gets without an event:
          // between AppKit's own start and end of a live resize (private, looked up by name; plain where they
          // are not there), the steps from a run loop held in the event tracking mode, as the drag's own loop
          // holds it, so whatever does not run in that mode does not run here either. `drag`: `live`, and the
          // host takes it for a drag of an edge (live_resize.rs, which otherwise wants the press that began it,
          // and a step has none): the page hears `resizing`, as from the pointer.
          else if ([what hasPrefix:@"sweep:"]) {
              NSArray<NSString *> *f = [what componentsSeparatedByString:@":"];
              if (f.count >= 4 && !fp_is_full()) {
                  NSRect from = g_window.frame;
                  NSSize to = NSMakeSize(f[1].doubleValue, f[2].doubleValue);
                  double len = MAX(f[3].doubleValue, 1) / 1000, hz = f.count > 4 ? MAX(f[4].doubleValue, 1) : 120;
                  SEL begin = NSSelectorFromString(@"_startLiveResize"), end = NSSelectorFromString(@"_endLiveResize");
                  BOOL drag = f.count > 5 && [f[5] isEqual:@"drag"];
                  BOOL live = f.count > 5 && ([f[5] isEqual:@"live"] || drag) && [g_window respondsToSelector:begin] && [g_window respondsToSelector:end];
                  CFTimeInterval t0 = CACurrentMediaTime();
                  BOOL (^step)(void) = ^BOOL {
                    double k = MIN((CACurrentMediaTime() - t0) / len, 1);
                    double w = round(from.size.width + (to.width - from.size.width) * k), h = round(from.size.height + (to.height - from.size.height) * k);
                    if (!fp_is_full()) [g_window setFrame:NSMakeRect(from.origin.x, NSMaxY(from) - h, w, h) display:YES];
                    if (k >= 1) NSLog(@"[fpui fs] sweep done: frame %@ live %d", NSStringFromRect(g_window.frame), live);
                    return k >= 1;
                  };
                  if (!live) {
                      dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
                      dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, (uint64_t)(NSEC_PER_SEC / hz), 0);
                      dispatch_source_set_event_handler(timer, ^{ if (step()) dispatch_source_cancel(timer); });
                      dispatch_resume(timer);
                  } else {
                      // From the run loop itself, not from this block: the main queue does not run inside one of
                      // its own blocks, and a drag's loop does not stop it.
                      CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
                        __block BOOL done = NO;
                        #pragma clang diagnostic push
                        #pragma clang diagnostic ignored "-Warc-performSelector-leaks"
                        if (drag) fp_live_resize_test_drag(1);
                        [g_window performSelector:begin];
                        if (drag) fp_live_resize_test_drag(0);
                        NSTimer *timer = [NSTimer timerWithTimeInterval:1 / hz repeats:YES block:^(NSTimer *t) { if (step()) [t invalidate], done = YES; }];
                        [NSRunLoop.currentRunLoop addTimer:timer forMode:NSEventTrackingRunLoopMode];
                        while (!done && [NSRunLoop.currentRunLoop runMode:NSEventTrackingRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]]) {}
                        [g_window performSelector:end];
                        #pragma clang diagnostic pop
                      });
                      CFRunLoopWakeUp(CFRunLoopGetMain());
                  }
              }
          }
          // `limits:w:h:ratio`: what the page's `setMinSize` and `setAspectRatio` reach in gpui (a simulation).
          else if ([what hasPrefix:@"limits:"]) {
              NSArray<NSString *> *f = [what componentsSeparatedByString:@":"];
              g_window.contentMinSize = NSMakeSize(f[1].doubleValue, f[2].doubleValue);
              NSLog(@"[fpui fs] limits: after min %@", NSStringFromRect(g_window.frame));
              g_window.contentMaxSize = NSMakeSize(FLT_MAX, FLT_MAX);
              NSLog(@"[fpui fs] limits: after max %@", NSStringFromRect(g_window.frame));
              if (f[3].doubleValue > 0) g_window.contentAspectRatio = NSMakeSize(f[3].doubleValue, 1);
              else g_window.contentResizeIncrements = NSMakeSize(1, 1);
              NSLog(@"[fpui fs] limits: after aspect %@", NSStringFromRect(g_window.frame));
          }
          else if ([what isEqual:@"info"]) {
              NSWindow *w = g_window;
              NSView *v = fp_video_view(w);
              NSLog(@"[fpui fs] info: content %@ min %@ max %@ aspect %@ increments %@ video %@ screen %@ visible %@", NSStringFromRect(w.contentView.frame), NSStringFromSize(w.contentMinSize),
                    NSStringFromSize(w.contentMaxSize), NSStringFromSize(w.contentAspectRatio), NSStringFromSize(w.contentResizeIncrements), NSStringFromRect(v.frame), NSStringFromRect(w.screen.frame),
                    NSStringFromRect(w.screen.visibleFrame));
          }
          else if ([what isEqual:@"probe"]) {
              CFTimeInterval a = CACurrentMediaTime();
              for (int i = 0; i < 20; i++) fp_bars();
              NSLog(@"[fpui fs] probe: %.2f ms a call", (CACurrentMediaTime() - a) * 50);
          }
          else if ([what isEqual:@"menutitle"]) {
              for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
                  [top.submenu update];
                  for (NSMenuItem *i in top.submenu.itemArray)
                      if (i.action == @selector(toggleFullScreen:)) NSLog(@"[fpui fs] menu item \"%@\" enabled %d", i.title, i.enabled);
              }
          }
          fp_note([NSString stringWithFormat:@"test %@ (bar %d)", what, g_bar]);
          NSLog(@"[fpui fs] test %@: full %d kind %d native %d active %d frame %@ app %lu system %lu", what, g_winfull, g_winkind, fp_is_native(), NSApp.active, NSStringFromRect(g_window.frame),
                (unsigned long)NSApp.presentationOptions, (unsigned long)NSApp.currentSystemPresentationOptions);
        });
    }
}

// AppKit names its menu item by the window's style mask, which never says fullscreen without a Space.
static IMP g_validate;
static BOOL fp_validate(NSWindow *self, SEL cmd, NSMenuItem *item) {
    BOOL ok = ((BOOL(*)(id, SEL, id))g_validate)(self, cmd, item);
    if (item.action == @selector(toggleFullScreen:) && self == g_window && g_winfull) {
        item.title = [[NSBundle bundleForClass:[NSWindow class]] localizedStringForKey:@"Exit Full Screen" value:@"Exit Full Screen" table:@"FullScreen"];
        return YES;
    }
    return ok;
}

static void fp_failed(NSWindow *self, SEL cmd, NSWindow *window) {
    fp_settled();
    g_free = NO;
    fp_stop();
    if (!NSIsEmptyRect(g_windowed)) [window setFrame:g_windowed display:YES];
}

void fpui_fs_install(void *nswindow, void (*request)(void), void (*step)(void), int custom) {
    NSWindow *window = (__bridge NSWindow *)nswindow;
    Class cls = [window class]; // the class itself, not the KVO subclass object_getClass would give
    g_request = request;
    g_step = step;
    g_custom = custom;
    g_window = window;
    g_want = fp_is_full();
    fp_keys_watch();
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    // FPUI_FS_LOG: the transition's notifications on the native clock (child.rs `ms`), to line frame
    // logs up with them.
    [nc addObserverForName:NSWindowWillEnterFullScreenNotification object:window queue:nil usingBlock:^(NSNotification *n) { fp_fs_event("will enter"); fp_will(YES); }];
    [nc addObserverForName:NSWindowWillExitFullScreenNotification object:window queue:nil usingBlock:^(NSNotification *n) { fp_fs_event("will exit"); fp_will(NO); }];
    [nc addObserverForName:NSWindowDidEnterFullScreenNotification object:window queue:nil usingBlock:^(NSNotification *n) { fp_fs_event("did enter"); fp_settled(); }];
    [nc addObserverForName:NSWindowDidExitFullScreenNotification object:window queue:nil usingBlock:^(NSNotification *n) { fp_fs_event("did exit"); fp_settled(); }];
    fp_win_observe(window);
    fp_test();
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      g_toggle = class_getMethodImplementation([NSWindow class], @selector(toggleFullScreen:));
      class_addMethod(cls, @selector(toggleFullScreen:), (IMP)fp_toggle, "v@:@");
      class_addMethod(cls, @selector(customWindowsToEnterFullScreenForWindow:), (IMP)fp_custom_windows, "@@:@");
      class_addMethod(cls, @selector(customWindowsToExitFullScreenForWindow:), (IMP)fp_custom_exit_windows, "@@:@");
      class_addMethod(cls, @selector(window:startCustomAnimationToEnterFullScreenWithDuration:), (IMP)fp_start_enter, "v@:@d");
      class_addMethod(cls, @selector(window:startCustomAnimationToExitFullScreenWithDuration:), (IMP)fp_start_exit, "v@:@d");
      class_addMethod(cls, @selector(windowDidFailToEnterFullScreen:), (IMP)fp_failed, "v@:@");
      g_resize_imp = class_getMethodImplementation([NSWindow class], @selector(animationResizeTime:));
      class_addMethod(cls, @selector(animationResizeTime:), (IMP)fp_resize_time, method_getTypeEncoding(class_getInstanceMethod([NSWindow class], @selector(animationResizeTime:))));
      g_validate = class_getMethodImplementation(cls, @selector(validateMenuItem:));
      class_replaceMethod(cls, @selector(validateMenuItem:), (IMP)fp_validate, "c@:@");
      g_constrain = class_getMethodImplementation([NSWindow class], @selector(constrainFrameRect:toScreen:));
      class_addMethod(cls, @selector(constrainFrameRect:toScreen:), (IMP)fp_constrain, method_getTypeEncoding(class_getInstanceMethod([NSWindow class], @selector(constrainFrameRect:toScreen:))));
    });
}
