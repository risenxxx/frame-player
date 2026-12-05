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
#include <dlfcn.h>
#include <execinfo.h>

extern double fp_now_ms(void);
extern void *fpui_fs_window(void);
extern void fpui_edges_probe(void *win, double x, double y);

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

// The cursor a window's view registers now. Not from inside gpui's own call: it holds the window's lock there.
static NSString *fp_ptr_read_in(NSWindow *window) {
    NSView *view = window ? fp_ptr_view(window.contentView) : nil;
    if (!view) return @"no-view";
    g_seen = nil;
    [view discardCursorRects];
    [view resetCursorRects];
    return fp_ptr_name(g_seen);
}

static NSString *fp_ptr_read(void) {
    return fp_ptr_read_in((__bridge NSWindow *)fpui_fs_window());
}

// Which window: the player's, or another of ours (a menu's panel) by its class and number.
static NSString *fp_ptr_window_name(NSWindow *w) {
    if (w == (__bridge NSWindow *)fpui_fs_window()) return @"main";
    return [NSString stringWithFormat:@"%@#%ld", NSStringFromClass(w.class), (long)w.windowNumber];
}

static NSMutableDictionary<NSNumber *, NSString *> *g_rects; // the last cursor logged per other window

static void (*g_invalidate)(id, SEL, NSView *);
static void fp_ptr_invalidate(id self, SEL cmd, NSView *view) {
    g_invalidate(self, cmd, view);
    NSWindow *window = self;
    BOOL main = self == (__bridge id)fpui_fs_window();
    dispatch_async(dispatch_get_main_queue(), ^{
      NSString *now = fp_ptr_read_in(window);
      if (main) {
          if ([now isEqual:g_last]) return;
          g_last = now;
          fprintf(stderr, "[ptr] cursor t=%.1f %s\n", fp_now_ms(), now.UTF8String);
          return;
      }
      if (!g_rects) g_rects = [NSMutableDictionary dictionary];
      NSNumber *key = @(window.windowNumber);
      if ([now isEqual:g_rects[key]]) return;
      g_rects[key] = now;
      fprintf(stderr, "[ptr] rects t=%.1f %s cursor %s\n", fp_now_ms(), fp_ptr_window_name(window).UTF8String, now.UTF8String);
    });
}

// The pointer's place on screen while a fed pointer stands for it: gpui asks AppKit where the pointer is
// (`+[NSEvent mouseLocation]`) and which window is under it (`+[NSWindow windowNumberAtPoint:...]`) to
// decide which window a cursor is for; without these it would read the real pointer, wherever it is.
static BOOL g_fed;
static NSPoint g_fed_at;

static NSPoint (*g_mouse)(id, SEL);
static NSPoint fp_ptr_mouse(id self, SEL cmd) {
    return g_fed ? g_fed_at : g_mouse(self, cmd);
}

// Where the pointer is in a window's own coordinates, which gpui reads for a window that has had no
// event yet (a menu's panel opening under the pointer).
static NSPoint (*g_outside)(id, SEL);
static NSPoint fp_ptr_outside(id self, SEL cmd) {
    if (!g_fed) return g_outside(self, cmd);
    return [(NSWindow *)self convertPointFromScreen:g_fed_at];
}

// The front one of our visible windows at that point.
static NSInteger (*g_number_at)(id, SEL, NSPoint, NSInteger);
static long g_number_calls;
static NSInteger fp_ptr_number_at(id self, SEL cmd, NSPoint p, NSInteger below) {
    if (!g_fed) return g_number_at(self, cmd, p, below);
    g_number_calls++;
    // The window server's order of our windows, front to back.
    NSWindow *best = nil;
    for (NSNumber *num in [NSWindow windowNumbersWithOptions:0]) {
        NSWindow *w = [NSApp windowWithWindowNumber:num.integerValue];
        // Edges included: a menu opened at the pointer has its corner exactly there.
        NSRect f = w.frame;
        if (!w || !w.isVisible || p.x < NSMinX(f) || p.x > NSMaxX(f) || p.y < NSMinY(f) || p.y > NSMaxY(f)) continue;
        best = w;
        break;
    }
    static NSInteger last = -1, last_count = -1;
    NSInteger n = best ? best.windowNumber : 0, count = 0;
    for (NSWindow *w in NSApp.windows) count += w.isVisible;
    if (n != last || count != last_count) {
        last = n;
        last_count = count;
        NSMutableString *all = [NSMutableString string];
        for (NSWindow *w in NSApp.windows)
            if (w.isVisible) [all appendFormat:@" %@ %.0f,%.0f %.0fx%.0f lvl %ld;", fp_ptr_window_name(w), w.frame.origin.x, w.frame.origin.y, w.frame.size.width, w.frame.size.height, (long)w.level];
        fprintf(stderr, "[ptr] under t=%.1f call %ld %.1f,%.1f is %s of%s\n", fp_now_ms(), g_number_calls, p.x, p.y, best ? fp_ptr_window_name(best).UTF8String : "none", all.UTF8String);
    }
    return n;
}

// Every cursor set directly (gpui does for a nonactivating panel under the pointer), with the frames of
// the call that did it, so the window whose frame chose it is on record.
static NSString *g_set_last = @"";
static void (*g_set)(id, SEL);
static void fp_ptr_set(id self, SEL cmd) {
    g_set(self, cmd);
    NSString *name = fp_ptr_name(self);
    if ([name isEqual:g_set_last]) return;
    g_set_last = name;
    NSMutableArray *frames = [NSMutableArray array];
    for (NSString *line in NSThread.callStackSymbols) {
        for (NSString *mark in @[ @"reset_cursor_style", @"dispatch_event", @"draw", @"present", @"handle_view_event", @"step", @"render" ])
            if ([line rangeOfString:mark].location != NSNotFound) {
                NSArray *parts = [line componentsSeparatedByString:@" "];
                NSString *sym = @"";
                for (NSString *part in parts)
                    if (part.length > sym.length) sym = part;
                [frames addObject:sym.length > 90 ? [sym substringToIndex:90] : sym];
                break;
            }
        if (frames.count >= 6) break;
    }
    fprintf(stderr, "[ptr] set t=%.1f %s via %s\n", fp_now_ms(), name.UTF8String, [frames componentsJoinedByString:@" < "].UTF8String);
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
    m = class_getClassMethod(NSEvent.class, @selector(mouseLocation));
    g_mouse = (void *)method_setImplementation(m, (IMP)fp_ptr_mouse);
    m = class_getClassMethod(NSWindow.class, @selector(windowNumberAtPoint:belowWindowWithWindowNumber:));
    g_number_at = (void *)method_setImplementation(m, (IMP)fp_ptr_number_at);
    m = class_getInstanceMethod(NSWindow.class, @selector(mouseLocationOutsideOfEventStream));
    g_outside = (void *)method_setImplementation(m, (IMP)fp_ptr_outside);
    m = class_getInstanceMethod(NSCursor.class, @selector(set));
    g_set = (void *)method_setImplementation(m, (IMP)fp_ptr_set);
    fprintf(stderr, "[ptr] hooks: arrow is %s, hand is %s\n", NSStringFromClass(NSCursor.arrowCursor.class).UTF8String, NSStringFromClass(NSCursor.pointingHandCursor.class).UTF8String);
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
    // FPUI_PTR_WHEEL_INVERTED=1: the events say the system turned them around, as natural scrolling does
    // (CGEvent field 137 is what `NSEvent.isDirectionInvertedFromDevice` reads; no public name). Unset, they say
    // it did not, which is what an event made from scratch says.
    const char *invEnv = getenv("FPUI_PTR_WHEEL_INVERTED");
    BOOL inverted = invEnv && strcmp(invEnv, "1") == 0;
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
          if (inverted) CGEventSetIntegerValueField(e, (CGEventField)137, 1);
          CGEventSetLocation(e, CGPointMake(cgx, cgy));
          NSEvent *ev = [NSEvent eventWithCGEvent:e];
          CFRelease(e);
          [view scrollWheel:ev];
          if (i + 1 == steps.count) fprintf(stderr, "[wheel] done t=%.1f %s\n", fp_now_ms(), label.UTF8String);
        });
    }
}

// The window a posted event goes to: the player's (the one with the page), or with `popup:` at the start of
// the tag the front one of our other visible windows (a menu's level).
static NSWindow *fp_post_window(BOOL popup) {
    NSWindow *main = (__bridge NSWindow *)fpui_fs_window();
    if (!popup) {
        if (main && main.visible && fp_ptr_view(main.contentView)) return main;
        for (NSWindow *w in NSApp.windows)
            if (w.visible && fp_ptr_view(w.contentView) && w.frame.size.width > 200) return w;
        return main;
    }
    for (NSNumber *num in [NSWindow windowNumbersWithOptions:0]) {
        NSWindow *w = [NSApp windowWithWindowNumber:num.integerValue];
        if (w && w.visible && w != main && fp_ptr_view(w.contentView) && w.level > main.level) return w;
    }
    for (NSNumber *num in [NSWindow windowNumbersWithOptions:0]) {
        NSWindow *w = [NSApp windowWithWindowNumber:num.integerValue];
        if (w && w.visible && w != main && fp_ptr_view(w.contentView) && w.frame.size.width < 600) return w;
    }
    return nil;
}

// 16 left down, 17 left up, 18 right down, 19 right up: the event POSTED to the application's own queue
// (`-[NSApplication postEvent:atStart:]`), so it takes the way a real one takes once the window server has
// handed it over: `-[NSApplication sendEvent:]`, the window's `sendEvent:` (key window, first mouse, AppKit's
// own handling of a press), then the view. Nothing is posted to the system. If the application was not the
// active one and the event made it so, it is given back at once (`deactivate`), and the line says so.
static void fp_post(int kind, double x, double y, NSString *label) {
    BOOL popup = [label hasPrefix:@"popup:"];
    NSWindow *window = fp_post_window(popup);
    NSView *view = window ? fp_ptr_view(window.contentView) : nil;
    if (!view) {
        fprintf(stderr, "[ptr] post %s: no window\n", label.UTF8String);
        return;
    }
    static NSInteger number = 1000;
    static const NSEventType types[] = {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, NSEventTypeRightMouseDown, NSEventTypeRightMouseUp};
    static const char *names[] = {"pdown", "pup", "prdown", "prup"};
    NSPoint inWin = [view convertPoint:NSMakePoint(x, view.bounds.size.height - y) toView:nil];
    g_fed = YES;
    g_fed_at = [window convertPointToScreen:inWin];
    BOOL down = kind == 16 || kind == 18;
    BOOL wasActive = NSApp.isActive;
    NSEvent *ev = [NSEvent mouseEventWithType:types[kind - 16] location:inWin modifierFlags:0
                                    timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
                                      context:nil eventNumber:++number clickCount:1 pressure:down ? 1 : 0];
    [NSApp postEvent:ev atStart:NO];
    fprintf(stderr, "[ptr] post t=%.1f %s %s at %.1f,%.1f screen %.1f,%.1f window %s %.0f,%.0f %.0fx%.0f key %d active %d\n", fp_now_ms(),
            names[kind - 16], label.UTF8String, x, y, g_fed_at.x, g_fed_at.y, fp_ptr_window_name(window).UTF8String, window.frame.origin.x,
            window.frame.origin.y, window.frame.size.width, window.frame.size.height, window.isKeyWindow, wasActive);
    dispatch_async(dispatch_get_main_queue(), ^{
      dispatch_async(dispatch_get_main_queue(), ^{
        fprintf(stderr, "[ptr] posted t=%.1f %s handled: key %d (key window %s) active %d\n", fp_now_ms(), names[kind - 16], window.isKeyWindow,
                NSApp.keyWindow ? fp_ptr_window_name(NSApp.keyWindow).UTF8String : "none", NSApp.isActive);
        if (NSApp.isActive && !wasActive) {
            fprintf(stderr, "[ptr] ACTIVATED by a posted event: given back\n");
            [NSApp deactivate];
        }
      });
    });
}

// 20: the cursor rectangles every view of the player's window registers (its frame view, the title bar's,
// the page's), with the window's tracking areas: where AppKit itself shows a resize cursor.
static NSMutableArray *g_rects_seen;
static void (*g_rects_add)(id, SEL, NSRect, NSCursor *);
static void fp_rects_add(id self, SEL cmd, NSRect r, NSCursor *c) {
    NSRect inWin = [(NSView *)self convertRect:r toView:nil];
    [g_rects_seen addObject:[NSString stringWithFormat:@"%@ %@ %@", NSStringFromClass([self class]), NSStringFromRect(inWin), fp_ptr_name(c)]];
    g_rects_add(self, cmd, r, c);
}
static void fp_rects_walk(NSView *v, int depth) {
    [v discardCursorRects];
    [v resetCursorRects];
    for (NSTrackingArea *a in v.trackingAreas)
        [g_rects_seen addObject:[NSString stringWithFormat:@"track %@ %@ opts %lx owner %@", NSStringFromClass(v.class),
                                 NSStringFromRect([v convertRect:a.rect toView:nil]), (unsigned long)a.options, NSStringFromClass([a.owner class])]];
    for (NSView *sub in v.subviews) fp_rects_walk(sub, depth + 1);
}
static void fp_rects_dump(void) {
    NSWindow *w = fp_post_window(NO);
    if (!w) return;
    NSView *frame = w.contentView.superview ?: w.contentView;
    g_rects_seen = [NSMutableArray array];
    Method m = class_getInstanceMethod(NSView.class, @selector(addCursorRect:cursor:));
    IMP before = method_getImplementation(m);
    g_rects_add = (void *)before;
    method_setImplementation(m, (IMP)fp_rects_add);
    fp_rects_walk(frame, 0);
    method_setImplementation(m, before);
    fprintf(stderr, "[rects] t=%.1f %s %s key %d style %lx resizable %d\n", fp_now_ms(), fp_ptr_window_name(w).UTF8String, NSStringFromRect(w.frame).UTF8String,
            w.isKeyWindow, (unsigned long)w.styleMask, (w.styleMask & NSWindowStyleMaskResizable) != 0);
    for (NSString *line in g_rects_seen) fprintf(stderr, "[rects]   %s\n", line.UTF8String);
}

// kind: 0 move, 1 left down, 2 left up, 3 a move with the button held, 4 the pointer leaves the window,
// 6 left up as AppKit sends it after a drag (a click count of 0; Skathi takes it as a release since 06671c4e);
// 7 to 13: a trackpad's sideways swipe there (`fp_wheel_feed`, pattern 0 to 6); 14 right down, 15 right up.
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
    if (kind == 21) {
        dispatch_async(dispatch_get_main_queue(), ^{ fpui_edges_probe((__bridge void *)fp_post_window(NO), x, y); });
        return;
    }
    if (kind == 20) {
        dispatch_async(dispatch_get_main_queue(), ^{ fp_rects_dump(); });
        return;
    }
    if (kind >= 16 && kind <= 19) {
        dispatch_async(dispatch_get_main_queue(), ^{
          fp_ptr_install();
          fp_post(kind, x, y, label);
        });
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      fp_ptr_install();
      NSWindow *window = (__bridge NSWindow *)fpui_fs_window();
      NSView *view = window ? fp_ptr_view(window.contentView) : nil;
      // The mini player is a panel of Skathi's own, and the page's view moves into it: the window that has it.
      if (!view) {
          for (NSWindow *w in NSApp.windows) {
              if (!w.visible || !(view = fp_ptr_view(w.contentView))) continue;
              window = w;
              break;
          }
      }
      if (!view) {
          fprintf(stderr, "[ptr] feed %s: no view\n", label.UTF8String);
          return;
      }
      static NSInteger number;
      static const NSEventType types[] = {NSEventTypeMouseMoved, NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp, NSEventTypeLeftMouseDragged};
      static const char *names[] = {"move", "down", "up", "drag", "exit", "read", "dragup", "", "", "", "", "", "", "", "rdown", "rup"};
      if (kind < 0 || (kind > 6 && kind < 14) || kind > 15 || kind == 5) return;
      NSPoint at = NSMakePoint(x, view.bounds.size.height - y);
      // From now on the fed point is where the pointer is, for every window of ours; leaving takes it away.
      g_fed = kind != 4;
      g_fed_at = [window convertPointToScreen:[view convertPoint:at toView:nil]];
      double t = NSProcessInfo.processInfo.systemUptime;
      if (kind == 4) {
          NSEvent *ev = [NSEvent enterExitEventWithType:NSEventTypeMouseExited location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number trackingNumber:0 userData:NULL];
          [view mouseExited:ev];
      } else if (kind == 14 || kind == 15) {
          NSEvent *ev = [NSEvent mouseEventWithType:kind == 14 ? NSEventTypeRightMouseDown : NSEventTypeRightMouseUp location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number clickCount:1 pressure:kind == 14 ? 1 : 0];
          if (kind == 14) [view rightMouseDown:ev];
          else [view rightMouseUp:ev];
      } else if (kind == 6) {
          NSEvent *ev = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:at modifierFlags:0 timestamp:t windowNumber:window.windowNumber context:nil eventNumber:++number clickCount:0 pressure:0];
          [view mouseUp:ev];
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
            fprintf(stderr, "[ptr] after t=%.1f %s %s +%d cursor %s window-at calls %ld\n", fp_now_ms(), names[kind], label.UTF8String, ms.intValue, later.UTF8String, g_number_calls);
          });
      }
    });
}

// FPUI_FRAMELOG=1: every change of one of our windows' frame, with who asked for it. `setFrame:` and its
// kin are logged with the frames of the call that made them (the morph's step, Skathi's swap, the page's
// frame call, AppKit's own); a move or resize AppKit reports without one of those before it (the window
// server's drag, a constraint) shows as a `did` line with no `set` line before it. Key and active changes too.
static BOOL g_framelog;
// The callers by `dladdr` alone: `callStackSymbols` symbolicates the whole stack and held each step of the
// morph 50-150 ms apart, which is no measurement of the steps.
static NSString *fp_fl_stack(void) {
    void *frames[14];
    int n = backtrace(frames, 14);
    NSMutableArray *out = [NSMutableArray array];
    for (int i = 2; i < n && out.count < 8; i++) {
        Dl_info info;
        if (!dladdr(frames[i], &info) || !info.dli_sname) continue;
        NSString *sym = [NSString stringWithUTF8String:info.dli_sname];
        if ([sym hasPrefix:@"fp_fl_"]) continue;
        if (sym.length > 70) sym = [sym substringToIndex:70];
        [out addObject:sym];
    }
    return [out componentsJoinedByString:@" < "];
}
static BOOL fp_fl_quiet(NSWindow *w) {
    return [NSStringFromClass(w.class) isEqual:@"NSLocalWindowSharingWindow"];
}
static NSString *fp_fl_name(NSWindow *w) {
    return [NSString stringWithFormat:@"%@#%ld", NSStringFromClass(w.class), (long)w.windowNumber];
}
static void (*g_fl_set)(id, SEL, NSRect, BOOL);
static void fp_fl_set(id self, SEL cmd, NSRect r, BOOL display) {
    NSWindow *w = self;
    if (!NSEqualRects(r, w.frame) && !fp_fl_quiet(w))
        fprintf(stderr, "[frame] t=%.1f set %s %s -> %s via %s\n", fp_now_ms(), fp_fl_name(w).UTF8String, NSStringFromRect(w.frame).UTF8String,
                NSStringFromRect(r).UTF8String, fp_fl_stack().UTF8String);
    g_fl_set(self, cmd, r, display);
}
static void (*g_fl_seta)(id, SEL, NSRect, BOOL, BOOL);
static void fp_fl_seta(id self, SEL cmd, NSRect r, BOOL display, BOOL animate) {
    NSWindow *w = self;
    fprintf(stderr, "[frame] t=%.1f set-animate(%d) %s %s -> %s via %s\n", fp_now_ms(), animate, fp_fl_name(w).UTF8String,
            NSStringFromRect(w.frame).UTF8String, NSStringFromRect(r).UTF8String, fp_fl_stack().UTF8String);
    g_fl_seta(self, cmd, r, display, animate);
}
static void (*g_fl_origin)(id, SEL, NSPoint);
static void fp_fl_origin(id self, SEL cmd, NSPoint p) {
    NSWindow *w = self;
    if (!NSEqualPoints(p, w.frame.origin) && !fp_fl_quiet(w))
        fprintf(stderr, "[frame] t=%.1f origin %s %s -> %s via %s\n", fp_now_ms(), fp_fl_name(w).UTF8String, NSStringFromRect(w.frame).UTF8String,
                NSStringFromPoint(p).UTF8String, fp_fl_stack().UTF8String);
    g_fl_origin(self, cmd, p);
}
static NSRect (*g_fl_constrain)(id, SEL, NSRect, NSScreen *);
static NSRect fp_fl_constrain(id self, SEL cmd, NSRect r, NSScreen *s) {
    NSRect out = g_fl_constrain(self, cmd, r, s);
    if (!NSEqualRects(out, r))
        fprintf(stderr, "[frame] t=%.1f CONSTRAIN %s %s -> %s via %s\n", fp_now_ms(), fp_fl_name(self).UTF8String, NSStringFromRect(r).UTF8String,
                NSStringFromRect(out).UTF8String, fp_fl_stack().UTF8String);
    return out;
}
static void (*g_fl_drag)(id, SEL, NSEvent *);
static void fp_fl_drag(id self, SEL cmd, NSEvent *e) {
    fprintf(stderr, "[frame] t=%.1f performWindowDrag %s event %ld via %s\n", fp_now_ms(), fp_fl_name(self).UTF8String, (long)e.type, fp_fl_stack().UTF8String);
    g_fl_drag(self, cmd, e);
}
static NSRect g_fl_last[64];
static NSInteger g_fl_num[64];
static void fp_fl_note(NSNotification *n, const char *what) {
    NSWindow *w = n.object;
    if (![w isKindOfClass:NSWindow.class] || fp_fl_quiet(w)) return;
    int slot = (int)(w.windowNumber & 63);
    BOOL same = g_fl_num[slot] == w.windowNumber && NSEqualRects(g_fl_last[slot], w.frame);
    g_fl_num[slot] = w.windowNumber;
    g_fl_last[slot] = w.frame;
    if (same && (!strcmp(what, "did-move") || !strcmp(what, "did-resize"))) return;
    fprintf(stderr, "[frame] t=%.1f %s %s %s key %d active %d lvl %ld\n", fp_now_ms(), what, fp_fl_name(w).UTF8String, NSStringFromRect(w.frame).UTF8String,
            w.isKeyWindow, NSApp.isActive, (long)w.level);
}
static void fp_fl_swizzle(Class c, SEL sel, IMP imp, void **orig) {
    Method m = class_getInstanceMethod(c, sel);
    if (m) *orig = (void *)method_setImplementation(m, imp);
}
__attribute__((constructor)) static void fp_fl_init(void) {
    const char *e = getenv("FPUI_FRAMELOG");
    if (!e || strcmp(e, "1") != 0) return;
    g_framelog = YES;
    dispatch_async(dispatch_get_main_queue(), ^{
      fp_fl_swizzle(NSWindow.class, @selector(setFrame:display:), (IMP)fp_fl_set, (void **)&g_fl_set);
      fp_fl_swizzle(NSWindow.class, @selector(setFrame:display:animate:), (IMP)fp_fl_seta, (void **)&g_fl_seta);
      fp_fl_swizzle(NSWindow.class, @selector(setFrameOrigin:), (IMP)fp_fl_origin, (void **)&g_fl_origin);
      fp_fl_swizzle(NSWindow.class, @selector(constrainFrameRect:toScreen:), (IMP)fp_fl_constrain, (void **)&g_fl_constrain);
      fp_fl_swizzle(NSWindow.class, @selector(performWindowDragWithEvent:), (IMP)fp_fl_drag, (void **)&g_fl_drag);
      NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
      NSDictionary *names = @{
          NSWindowDidMoveNotification : @"did-move",
          NSWindowDidResizeNotification : @"did-resize",
          NSWindowWillMoveNotification : @"will-move",
          NSWindowDidBecomeKeyNotification : @"became-key",
          NSWindowDidResignKeyNotification : @"resigned-key",
          NSWindowWillStartLiveResizeNotification : @"live-resize-start",
          NSWindowDidEndLiveResizeNotification : @"live-resize-end",
      };
      for (NSString *name in names) {
          const char *what = strdup([names[name] UTF8String]);
          [nc addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *n) { fp_fl_note(n, what); }];
      }
      [nc addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        fprintf(stderr, "[frame] t=%.1f app became active\n", fp_now_ms());
      }];
      [nc addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        fprintf(stderr, "[frame] t=%.1f app resigned active\n", fp_now_ms());
      }];
      fprintf(stderr, "[frame] log on\n");
    });
}

// FPUI_STALLDUMP=1: the main thread's stack whenever it has gone 40 ms without a turn of its run loop while it
// was not waiting for an event (the morph's steps stood still for 558 ms after "Mini player" in the menu, with
// the main thread idle in `sample`'s count). A watcher thread suspends it, walks its frame pointers, resumes it.
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <pthread.h>
extern double fpui_morph_since_step(void);
static volatile uint64_t g_st_last;
static volatile int g_st_waiting;
static volatile CFRunLoopActivity g_st_act;
static thread_act_t g_st_main;
static double fp_st_ms(uint64_t t) {
    static mach_timebase_info_data_t tb;
    if (!tb.denom) mach_timebase_info(&tb);
    return (double)t * tb.numer / tb.denom / 1e6;
}
static void *fp_st_watch(void *arg) {
    uint64_t dumped_for = 0;
    for (;;) {
        usleep(5000);
        uint64_t last = g_st_last, now = mach_absolute_time();
        double since = fpui_morph_since_step();
        static double dumped_since;
        BOOL morph_held = since > 40 && !(since > dumped_since && dumped_since > 0 && since - dumped_since < 200);
        if (since < 0 || since < dumped_since) dumped_since = 0;
        if (!morph_held && (!last || g_st_waiting || last == dumped_for || fp_st_ms(now - last) < 40)) continue;
        if (morph_held) dumped_since = since;
        else dumped_for = last;
        if (thread_suspend(g_st_main) != KERN_SUCCESS) continue;
        arm_thread_state64_t st;
        mach_msg_type_number_t n = ARM_THREAD_STATE64_COUNT;
        void *pcs[48];
        int count = 0;
        if (thread_get_state(g_st_main, ARM_THREAD_STATE64, (thread_state_t)&st, &n) == KERN_SUCCESS) {
            pcs[count++] = (void *)arm_thread_state64_get_pc(st);
            pcs[count++] = (void *)arm_thread_state64_get_lr(st);
            uint64_t fp = arm_thread_state64_get_fp(st);
            while (fp && count < 48) {
                uint64_t frame[2];
                vm_size_t got = 0;
                if (vm_read_overwrite(mach_task_self(), fp, sizeof frame, (vm_address_t)frame, &got) != KERN_SUCCESS || got != sizeof frame) break;
                if (!frame[1]) break;
                pcs[count++] = (void *)(frame[1] & 0x0000000fffffffffULL);
                if (frame[0] <= fp) break;
                fp = frame[0];
            }
        }
        thread_resume(g_st_main);
        NSMutableString *line = [NSMutableString string];
        for (int i = 0; i < count; i++) {
            Dl_info info;
            if (!dladdr(pcs[i], &info) || !info.dli_sname) continue;
            NSString *s = [NSString stringWithUTF8String:info.dli_sname];
            [line appendFormat:@" < %@", s.length > 80 ? [s substringToIndex:80] : s];
        }
        fprintf(stderr, "[stall] t=%.1f main thread busy %.0f ms, no morph step for %.0f ms (activity %lu, waiting %d):%s\n", fp_now_ms(), fp_st_ms(now - last), since,
                (unsigned long)g_st_act, g_st_waiting, line.UTF8String);
    }
    return NULL;
}
__attribute__((constructor)) static void fp_st_init(void) {
    const char *e = getenv("FPUI_STALLDUMP");
    if (!e || strcmp(e, "1") != 0) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      g_st_main = mach_thread_self();
      CFRunLoopObserverRef o = CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopAllActivities, true, 0, ^(CFRunLoopObserverRef ob, CFRunLoopActivity a) {
        g_st_act = a;
        g_st_waiting = a == kCFRunLoopBeforeWaiting;
        g_st_last = mach_absolute_time();
      });
      CFRunLoopAddObserver(CFRunLoopGetMain(), o, kCFRunLoopCommonModes);
      // Every mode, not only the common ones: a turn in a private mode is a turn too.
      pthread_t t;
      pthread_create(&t, NULL, fp_st_watch, NULL);
      fprintf(stderr, "[stall] watch on\n");
    });
}
