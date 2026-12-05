// The resize cursor at the mini player's edges while another application is the active one.
//
// AppKit shows it from tracking areas of the window's frame view that are active only in the active application
// (`NSTrackingActiveInActiveApp`, read in process: options 0x4042, the frame 3 pt out on every side). The mini
// player is a nonactivating panel that lives next to another application, so its edges showed the resize cursor
// only once it had been clicked (the owner, beta.73), though the edge took a drag either way; Windows shows it
// always. Here a tracking area of ours that is always active asks AppKit's own frame view whether the pointer is in
// its resize region (`_isInResizeRegion:`, the region its drag answers to), and sets the cursor for that edge or
// corner while it is. GPUI sets the page's cursor for a hovered nonactivating panel on every move and frame (an
// arrow over the picture), so while the pointer is in the region that cursor stands in for GPUI's. With the
// application active nothing here acts: AppKit's own areas do. Only Skathi's panel, the mini player's window.

#import <Cocoa/Cocoa.h>
#import <objc/message.h>
#import <objc/runtime.h>

extern double fp_now_ms(void);

@interface FPEdges : NSObject
@end

static FPEdges *g_edges;
static NSCursor *g_cursor; // the edge's cursor while the pointer is in the region, else nil
static void (*g_set)(id, SEL);

static void fp_edges_set(id self, SEL cmd) {
    if (g_cursor && self != g_cursor && !NSApp.isActive) {
        g_set(g_cursor, cmd);
        return;
    }
    g_set(self, cmd);
}

static Class fp_panel_class(void) {
    static Class panel;
    if (!panel) panel = NSClassFromString(@"GPUIWorkspacePanel");
    return panel;
}

static NSView *fp_frame_view(NSWindow *w) {
    return w.contentView.superview ?: w.contentView;
}

static CGFloat fp_corner(NSView *frame) {
    SEL sel = NSSelectorFromString(@"_windowResizeCornerThickness");
    if (![frame respondsToSelector:sel]) return 10;
    CGFloat c = ((CGFloat(*)(id, SEL))objc_msgSend)(frame, sel);
    return c > 0 && c < 40 ? c : 10;
}

static BOOL fp_in_region(NSView *frame, NSPoint p) {
    SEL sel = NSSelectorFromString(@"_isInResizeRegion:");
    if (![frame respondsToSelector:sel]) return NO;
    return ((BOOL(*)(id, SEL, NSPoint))objc_msgSend)(frame, sel, p);
}

/// The cursor AppKit's frame view would show at `p` (its own coordinates), or nil outside its resize region.
static NSCursor *fp_edge_cursor(NSWindow *w, NSPoint p) {
    if (!(w.styleMask & NSWindowStyleMaskResizable) || (w.styleMask & NSWindowStyleMaskFullScreen)) return nil;
    NSView *frame = fp_frame_view(w);
    if (!fp_in_region(frame, p)) return nil;
    CGFloat c = fp_corner(frame);
    NSRect b = frame.bounds;
    BOOL left = p.x < NSMinX(b) + c, right = p.x > NSMaxX(b) - c, bottom = p.y < NSMinY(b) + c, top = p.y > NSMaxY(b) - c;
    NSString *name;
    if ((left && top) || (right && bottom)) name = @"_windowResizeNorthWestSouthEastCursor";
    else if ((right && top) || (left && bottom)) name = @"_windowResizeNorthEastSouthWestCursor";
    else if (left || right) name = @"_windowResizeEastWestCursor";
    else name = @"_windowResizeNorthSouthCursor";
    SEL sel = NSSelectorFromString(name);
    if ([NSCursor respondsToSelector:sel]) return ((NSCursor * (*)(id, SEL)) objc_msgSend)(NSCursor.class, sel);
    return left || right ? NSCursor.resizeLeftRightCursor : NSCursor.resizeUpDownCursor;
}

static void fp_edges_release(void) {
    g_cursor = nil;
}

@implementation FPEdges
- (void)look:(NSEvent *)e {
    NSWindow *w = e.window;
    if (!w || NSApp.isActive || w.inLiveResize || ![w isKindOfClass:fp_panel_class()]) return fp_edges_release();
    NSView *frame = fp_frame_view(w);
    NSCursor *c = fp_edge_cursor(w, [frame convertPoint:e.locationInWindow fromView:nil]);
    if (!c) {
        if (g_cursor) {
            fp_edges_release();
            // Back to the arrow until GPUI sets the page's own at its next move.
            [NSCursor.arrowCursor set];
        }
        return;
    }
    g_cursor = c;
    [c set];
}
- (void)mouseMoved:(NSEvent *)e {
    [self look:e];
}
- (void)mouseEntered:(NSEvent *)e {
    [self look:e];
}
- (void)mouseExited:(NSEvent *)e {
    fp_edges_release();
}
@end

/// The always-active area over the frame view, 3 pt past it as AppKit's own, made again when the frame changes.
static void fp_edges_track(NSWindow *w) {
    if (![w isKindOfClass:fp_panel_class()]) return;
    NSView *frame = fp_frame_view(w);
    for (NSTrackingArea *a in frame.trackingAreas)
        if (a.owner == g_edges) [frame removeTrackingArea:a];
    NSTrackingArea *a = [[NSTrackingArea alloc]
        initWithRect:NSInsetRect(frame.bounds, -3, -3)
             options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingEnabledDuringMouseDrag
               owner:g_edges
            userInfo:nil];
    [frame addTrackingArea:a];
}

void fpui_edges_install(void) {
    if (g_edges || getenv("FPUI_EDGES_OFF")) return;
    g_edges = [FPEdges new];
    Method m = class_getInstanceMethod(NSCursor.class, @selector(set));
    if (m) g_set = (void *)method_setImplementation(m, (IMP)fp_edges_set);
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    for (NSNotificationName name in @[ NSWindowDidResizeNotification, NSWindowDidBecomeMainNotification, NSWindowDidChangeOcclusionStateNotification ])
        [nc addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *n) {
          if ([n.object isKindOfClass:NSWindow.class]) fp_edges_track(n.object);
        }];
    [nc addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
      fp_edges_release();
    }];
}

/// For the test feed (ptrtest.m): what the edge would show at a point of the window's content (points from its top
/// left, possibly outside it), and AppKit's resize band along the middle of each side.
void fpui_edges_probe(void *win, double x, double y) {
    NSWindow *w = (__bridge NSWindow *)win;
    if (!w) return;
    NSView *frame = fp_frame_view(w);
    NSRect b = frame.bounds;
    NSPoint p = NSMakePoint(x, NSHeight(b) - y);
    NSCursor *c = fp_edge_cursor(w, p);
    NSString *name = !c ? @"none"
                     : c == NSCursor.resizeLeftRightCursor ? @"left-right"
                     : c == NSCursor.resizeUpDownCursor    ? @"up-down"
                                                           : [NSString stringWithFormat:@"%p", c];
    for (NSString *n in @[ @"_windowResizeNorthWestSouthEastCursor", @"_windowResizeNorthEastSouthWestCursor", @"_windowResizeEastWestCursor", @"_windowResizeNorthSouthCursor" ]) {
        SEL sel = NSSelectorFromString(n);
        if (c && [NSCursor respondsToSelector:sel] && ((NSCursor * (*)(id, SEL)) objc_msgSend)(NSCursor.class, sel) == c) name = n;
    }
    // The band: the first and last point in the region along each side's middle, from 6 pt out to 30 in.
    NSMutableString *band = [NSMutableString string];
    for (int side = 0; side < 4; side++) {
        int first = 999, last = -999;
        for (int d = -6; d <= 30; d++) {
            NSPoint q = side == 0 ? NSMakePoint(NSMinX(b) + d, NSMidY(b))
                      : side == 1 ? NSMakePoint(NSMaxX(b) - d, NSMidY(b))
                      : side == 2 ? NSMakePoint(NSMidX(b), NSMaxY(b) - d)
                                  : NSMakePoint(NSMidX(b), NSMinY(b) + d);
            if (fp_in_region(frame, q)) {
                if (first == 999) first = d;
                last = d;
            }
        }
        [band appendFormat:@" %@ %d..%d", @[ @"left", @"right", @"top", @"bottom" ][side], first, last];
    }
    fprintf(stderr, "[edges] t=%.1f %s at %.1f,%.1f -> %s (corner %.0f; in-region from the edge, pt:%s) active %d tracking %d\n", fp_now_ms(),
            NSStringFromClass(w.class).UTF8String, x, y, name.UTF8String, fp_corner(frame), band.UTF8String, NSApp.isActive,
            (int)[[frame.trackingAreas filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSTrackingArea *a, id _) {
                      return a.owner == g_edges;
                  }]] count]);
}
