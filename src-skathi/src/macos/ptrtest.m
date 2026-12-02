// FPUI_PTR_TEST=1: the pointer fed in process, and the cursor the window really takes read back.
//
// Why: the cursor a viewer sees is not what the page's `getComputedStyle(el).cursor` says. gpui asks every
// painted box that has a cursor and takes the last painted one the pointer is in, whether or not the page's
// own hit test would ever reach that box (`pointer-events: none` keeps a box out of the page's events, not
// out of that question). Rounds of work verified the page's answer and shipped the wrong cursor.
//
// The feed: an NSEvent made here and handed to the view's own handler (`mouseMoved:`, `mouseDown:`, ...), which
// is the function AppKit calls for a real one; nothing is posted to the system and the real pointer does not
// move. The readback: gpui keeps the window's cursor as one cursor rectangle over the whole view, set again
// (`invalidateCursorRectsForView:`) whenever the style it resolved changes; each such call is logged with the
// cursor the view then registers, so a cursor held for one turn of the run loop is on record too.
//
// gpui applies a cursor only to the application's key or main window. A test window is neither (it never
// takes the foreground), so while this switch is on `-[NSApplication mainWindow]` answers our window when
// AppKit has none. Nothing else is changed, and nothing here exists without the switch.

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

extern double fp_now_ms(void);
extern void *fpui_fs_window(void);
extern NSEvent *fpui_clicks_feed(NSEvent *e);

static BOOL g_on;
static NSCursor *g_seen;       // what the view registered in the read in progress
static NSString *g_last = @""; // the last cursor logged

static NSView *fp_ptr_view(NSView *in) {
    if ([NSStringFromClass(in.class) isEqual:@"GPUIView"]) return in;
    for (NSView *sub in in.subviews) {
        NSView *found = fp_ptr_view(sub);
        if (found) return found;
    }
    return nil;
}

static NSString *fp_ptr_name(NSCursor *c) {
    if (!c) return @"none";
    if (c == NSCursor.arrowCursor) return @"arrow";
    if (c == NSCursor.pointingHandCursor) return @"hand";
    if (c == NSCursor.operationNotAllowedCursor) return @"not-allowed";
    if (c == NSCursor.IBeamCursor) return @"ibeam";
    if (c == NSCursor.openHandCursor) return @"open-hand";
    if (c == NSCursor.closedHandCursor) return @"closed-hand";
    if (c == NSCursor.crosshairCursor) return @"crosshair";
    return [NSString stringWithFormat:@"other(%@)", c];
}

static void (*g_add)(id, SEL, NSRect, NSCursor *);
static void fp_ptr_add(id self, SEL cmd, NSRect r, NSCursor *c) {
    g_seen = c;
    g_add(self, cmd, r, c);
}

// The cursor the view registers now. Not from inside gpui's own call: it holds the window's lock there.
static NSString *fp_ptr_read(void) {
    NSWindow *window = (__bridge NSWindow *)fpui_fs_window();
    NSView *view = window ? fp_ptr_view(window.contentView) : nil;
    if (!view) return @"no-view";
    g_seen = nil;
    [view discardCursorRects];
    [view resetCursorRects];
    return fp_ptr_name(g_seen);
}

static void (*g_invalidate)(id, SEL, NSView *);
static void fp_ptr_invalidate(id self, SEL cmd, NSView *view) {
    g_invalidate(self, cmd, view);
    if (self != (__bridge id)fpui_fs_window()) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      NSString *now = fp_ptr_read();
      if ([now isEqual:g_last]) return;
      g_last = now;
      fprintf(stderr, "[ptr] cursor t=%.1f %s\n", fp_now_ms(), now.UTF8String);
    });
}

static NSWindow *(*g_main)(id, SEL);
static NSWindow *fp_ptr_main(id self, SEL cmd) {
    return g_main(self, cmd) ?: (__bridge NSWindow *)fpui_fs_window();
}

static void fp_ptr_install(void) {
    static BOOL done;
    if (done) return;
    done = YES;
    Method m = class_getInstanceMethod(NSView.class, @selector(addCursorRect:cursor:));
    g_add = (void *)method_setImplementation(m, (IMP)fp_ptr_add);
    m = class_getInstanceMethod(NSWindow.class, @selector(invalidateCursorRectsForView:));
    g_invalidate = (void *)method_setImplementation(m, (IMP)fp_ptr_invalidate);
    m = class_getInstanceMethod(NSApplication.class, @selector(mainWindow));
    g_main = (void *)method_setImplementation(m, (IMP)fp_ptr_main);
}

int fpui_ptr_on(void) {
    static int on = -1;
    if (on < 0) {
        const char *e = getenv("FPUI_PTR_TEST");
        on = e && strcmp(e, "1") == 0;
    }
    return on;
}

// A trackpad's sideways swipe at a point of the view, as AppKit hands one to the view: continuous scroll
// events at 120 a second, the fingers' phase (began, changed, ended) and then the momentum's (began,
// continued, ended), each made from a CGEvent and given to the view's own `scrollWheel:`. A window-less
// event's location is the CG point read in the window's coordinates, flipped by the main display's height.
// `pattern` 0: the fingers to the left fast (the rail goes on), with a pixel or three of up and down in
// each event, as fingers have; 1: the same, its first events more up and down than across; 2: to the
// right (the rail goes back); 3, 4: see below. The rail's scrollLeft is the page's to log (`rlog` of FPUI_GLASS_SEQ).
static void fp_wheel_feed(NSView *view, double x, double y, int pattern, NSString *label) {
    static const double fingers[] = {-4, -12, -28, -40, -46, -38, -30};
    static const double noise[] = {-1, 2, -3, 1, -2, 3, -1};
    static const double diag[] = {7, 9, 6, 3, 1, 0, 0};
    double sign = pattern == 2 ? -1 : 1;
    double cgH = NSScreen.screens.firstObject.frame.size.height;
    double cgx = x, cgy = cgH - (view.bounds.size.height - y);
    NSMutableArray *steps = [NSMutableArray array]; // {dx, dy, phase, momentum}
    // 3 and 4: the first event moves nothing, as a trackpad's often does, and the fingers drift down (3) or up
    // (4) by a few pixels all along, the momentum too.
    double drift = pattern == 3 ? 3 : pattern == 4 ? -3 : 0;
    if (drift) [steps addObject:@[ @0, @0, @1, @0 ]];
    for (int i = 0; i < 7; i++)
        [steps addObject:@[ @(sign * fingers[i]), @(pattern == 1 ? diag[i] + noise[i] : drift ? drift + (i % 2) : noise[i]), @(i == 0 && !drift ? 1 : 2), @0 ]];
    [steps addObject:@[ @0, @0, @4, @0 ]];
    double v = sign * -34;
    // 5: the momentum's sideways part dies faster than its up-and-down one, so its last events are mostly
    // vertical (2px against 0 or 1), as a swipe that was not quite level leaves them.
    if (pattern == 5) v = sign * -34;
    for (int i = 0; i < 30; i++, v *= pattern == 5 ? 0.8 : 0.88)
        [steps addObject:@[ @(round(v)), @(pattern == 5 ? (i < 12 ? 1 : 2) : round(drift * fabs(v) / 34)), @0, @(i == 0 ? 1 : 2) ]];
    [steps addObject:@[ @0, @0, @0, @3 ]];
    // 6: pattern 0 turned on its side, a swipe up the screen (the page scrolls, or the rail where it cannot).
    if (pattern == 6)
        for (NSUInteger i = 0; i < steps.count; i++) {
            NSArray *st = steps[i];
            steps[i] = @[ st[1], st[0], st[2], st[3] ];
        }
    fprintf(stderr, "[wheel] feed t=%.1f %s pattern %d at %.1f,%.1f events %lu\n", fp_now_ms(), label.UTF8String, pattern, x, y, (unsigned long)steps.count);
    for (NSUInteger i = 0; i < steps.count; i++) {
        NSArray *st = steps[i];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(i * 8.33 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
          CGEventRef e = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2, [st[1] intValue], [st[0] intValue], 0);
          CGEventSetIntegerValueField(e, kCGScrollWheelEventIsContinuous, 1);
          CGEventSetDoubleValueField(e, kCGScrollWheelEventPointDeltaAxis1, [st[1] doubleValue]);
          CGEventSetDoubleValueField(e, kCGScrollWheelEventPointDeltaAxis2, [st[0] doubleValue]);
          CGEventSetIntegerValueField(e, kCGScrollWheelEventScrollPhase, [st[2] intValue]);
          CGEventSetIntegerValueField(e, kCGScrollWheelEventMomentumPhase, [st[3] intValue]);
          CGEventSetLocation(e, CGPointMake(cgx, cgy));
          NSEvent *ev = [NSEvent eventWithCGEvent:e];
          CFRelease(e);
          [view scrollWheel:ev];
          if (i + 1 == steps.count) fprintf(stderr, "[wheel] done t=%.1f %s\n", fp_now_ms(), label.UTF8String);
        });
    }
}

// kind: 0 move, 1 left down, 2 left up, 3 a move with the button held, 4 the pointer leaves the window,
// 6 left up as AppKit sends it after a drag (a click count of 0), through what clicks.m makes of it;
// 7 to 12: a trackpad's sideways swipe there (`fp_wheel_feed`, pattern 0 to 6).
// x, y: points from the content's top left. `tag` is printed with the result.
void fpui_ptr_feed(int kind, double x, double y, const char *tag) {
    if (!fpui_ptr_on()) return;
    if (kind >= 7 && kind <= 13) {
        NSString *wl = [NSString stringWithUTF8String:tag ?: ""];
        dispatch_async(dispatch_get_main_queue(), ^{
          NSWindow *window = (__bridge NSWindow *)fpui_fs_window();
          NSView *view = window ? fp_ptr_view(window.contentView) : nil;
          if (view) fp_wheel_feed(view, x, y, kind - 7, wl);
        });
        return;
    }
    NSString *label = [NSString stringWithUTF8String:tag ?: ""];
    dispatch_async(dispatch_get_main_queue(), ^{
      fp_ptr_install();
      NSWindow *window = (__bridge NSWindow *)fpui_fs_window();
      NSView *view = window ? fp_ptr_view(window.contentView) : nil;
      if (!view) {
          fprintf(stderr, "[ptr] feed %s: no view\n", label.UTF8String);
          return;
      }
      static NSInteger number;
      static const NSEventType types[] = {NSEventTypeMouseMoved, NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, NSEventTypeLeftMouseDragged};
      static const char *names[] = {"move", "down", "up", "drag", "exit", "read", "dragup"};
      if (kind < 0 || kind > 6 || kind == 5) return;
      NSPoint at = NSMakePoint(x, view.bounds.size.height - y);
      double t = NSProcessInfo.processInfo.systemUptime;
      if (kind == 4) {
          NSEvent *ev = [NSEvent enterExitEventWithType:NSEventTypeMouseExited location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number trackingNumber:0 userData:NULL];
          [view mouseExited:ev];
      } else if (kind == 6) {
          NSEvent *ev = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number clickCount:0 pressure:0];
          [view mouseUp:fpui_clicks_feed(ev)];
      } else {
          NSEvent *ev = [NSEvent mouseEventWithType:types[kind] location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number clickCount:1 pressure:kind == 1 || kind == 3 ? 1 : 0];
          if (kind == 0) [view mouseMoved:ev];
          else if (kind == 1) [view mouseDown:ev];
          else if (kind == 2) [view mouseUp:ev];
          else [view mouseDragged:ev];
      }
      NSString *now = fp_ptr_read();
      g_last = now;
      fprintf(stderr, "[ptr] feed t=%.1f %s %s at %.1f,%.1f cursor %s main %d key %d\n", fp_now_ms(), names[kind], label.UTF8String, x, y, now.UTF8String,
              g_main && g_main(NSApp, @selector(mainWindow)) == window, window.isKeyWindow);
      // What the frames after the event leave: hover is read when a frame is painted.
      for (NSNumber *ms in @[ @40, @120, @300 ]) {
          dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(ms.doubleValue * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            NSString *later = fp_ptr_read();
            g_last = later;
            fprintf(stderr, "[ptr] after t=%.1f %s %s +%d cursor %s\n", fp_now_ms(), names[kind], label.UTF8String, ms.intValue, later.UTF8String);
          });
      }
    });
}
