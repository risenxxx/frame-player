// The verbose log's view of AppKit while a context menu is open (menu_watch.rs; issue #140). Diagnostics only:
// nothing here changes an event, a window or the activation.
//
// - Activation: the app becoming active or not, and which of our windows became or stopped being key or main.
//   Observed from the first menu opened with the verbose log on, for the rest of the process (a notification
//   costs nothing); written only while a menu is open, otherwise remembered as the last change, which the next
//   opening writes.
// - Presses: a local monitor (mouse down and up, every button) that names the window an event is for and its
//   place in it, and a global one that says a press went to another application. Both only while a menu is open,
//   removed when its last level closes. The local monitor returns the event it was given.
//
// Windows are named by what they are to the player, never by a title: `player`, `menu<N>` (a window under the
// player's: a level of the menu, N its place among them, depth first), `settings` (another window of the
// page's own), `other:<class>` for anything else of this process, `none`.
#import <Cocoa/Cocoa.h>

static void (*g_line)(const char *);
static BOOL g_open;
static BOOL g_observing;
static id g_local;
static id g_global;
static NSString *g_last;      // the last activation change while no menu was open
static CFTimeInterval g_last_at;

// Time that goes on through sleep (the media clock stops there): an age measured across one must not come out young.
static CFTimeInterval fp_wall(void) {
    return NSDate.timeIntervalSinceReferenceDate;
}

static void fp_say(NSString *s) {
    if (g_line) g_line(s.UTF8String);
}

// As quit.m: the player's window is the first GPUIWindow made, which has the lowest window number.
static NSWindow *fp_player(void) {
    NSWindow *first = nil;
    for (NSWindow *w in NSApp.windows) {
        if (![NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) continue;
        if (w.windowNumber <= 0) continue;
        if (!first || w.windowNumber < first.windowNumber) first = w;
    }
    return first;
}

// The player's descendants, depth first: a submenu's window is a child of the level that opened it. Only the
// engine's own windows: the player has children that are no menu (the backing window of a fullscreen without a
// Space, `fullscreen.m`), and one of those must not be named, or pressed, as a level.
static void fp_descend(NSWindow *w, NSMutableArray<NSWindow *> *into, BOOL visibleOnly) {
    for (NSWindow *c in w.childWindows) {
        if (![NSStringFromClass([c class]) containsString:@"GPUI"]) continue;
        if (!visibleOnly || c.isVisible) [into addObject:c];
        fp_descend(c, into, visibleOnly);
    }
}

static NSString *fp_name(NSWindow *w) {
    if (!w) return @"none";
    NSWindow *player = fp_player();
    if (w == player) return @"player";
    NSWindow *up = w.parentWindow;
    while (up && up != player) up = up.parentWindow;
    if (player && up == player) {
        NSMutableArray<NSWindow *> *all = [NSMutableArray array];
        fp_descend(player, all, NO);
        NSUInteger i = [all indexOfObject:w];
        if (i != NSNotFound) return [NSString stringWithFormat:@"menu%lu", (unsigned long)i];
    }
    if ([NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) return @"settings";
    return [NSString stringWithFormat:@"other:%@", NSStringFromClass([w class])];
}

static NSString *fp_kind(NSWindow *w) {
    if (!w) return @"none";
    if (w.styleMask & NSWindowStyleMaskFullScreen) return @"fullscreen";
    if ([w isKindOfClass:[NSPanel class]]) return @"panel";
    return @"window";
}

static NSString *fp_state(void) {
    NSWindow *player = fp_player();
    NSMutableArray<NSWindow *> *shown = [NSMutableArray array];
    if (player) fp_descend(player, shown, YES);
    NSUInteger levels = shown.count;
    return [NSString stringWithFormat:@"active=%d keywin=%@ mainwin=%@ player=%@ wlevel=%ld screens=%lu levels=%lu",
                                      NSApp.isActive, fp_name(NSApp.keyWindow), fp_name(NSApp.mainWindow), fp_kind(player),
                                      (long)player.level, (unsigned long)NSScreen.screens.count, (unsigned long)levels];
}

static void fp_activation(NSString *what) {
    if (g_open) {
        fp_say([NSString stringWithFormat:@"host %@ (%@)", what, fp_state()]);
    } else {
        g_last = what;
        g_last_at = fp_wall();
    }
}

static void fp_observe(void) {
    if (g_observing) return;
    g_observing = YES;
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    [nc addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
      fp_activation(@"app became active");
    }];
    [nc addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
      // Which application took it, by its bundle identifier (no window title, no path).
      NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
      fp_activation([NSString stringWithFormat:@"app resigned active (frontmost now %@)", front.bundleIdentifier ?: @"?"]);
    }];
    NSArray *names = @[ NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification, NSWindowDidBecomeMainNotification,
                        NSWindowDidResignMainNotification ];
    NSArray *words = @[ @"became key", @"resigned key", @"became main", @"resigned main" ];
    for (NSUInteger i = 0; i < names.count; i++) {
        NSString *word = words[i];
        [nc addObserverForName:names[i] object:nil queue:nil usingBlock:^(NSNotification *n) {
          fp_activation([NSString stringWithFormat:@"%@ %@", fp_name(n.object), word]);
        }];
    }
}

static const char *fp_type(NSEventType t) {
    switch (t) {
    case NSEventTypeLeftMouseDown: return "left down";
    case NSEventTypeLeftMouseUp: return "left up";
    case NSEventTypeRightMouseDown: return "right down";
    case NSEventTypeRightMouseUp: return "right up";
    case NSEventTypeOtherMouseDown: return "other down";
    case NSEventTypeOtherMouseUp: return "other up";
    default: return "?";
    }
}

static const NSEventMask PRESSES = NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp | NSEventMaskRightMouseDown |
                                   NSEventMaskRightMouseUp | NSEventMaskOtherMouseDown | NSEventMaskOtherMouseUp;

static void fp_monitor(void) {
    if (!g_local) {
        g_local = [NSEvent addLocalMonitorForEventsMatchingMask:PRESSES handler:^NSEvent *(NSEvent *e) {
          NSPoint p = e.locationInWindow;
          fp_say([NSString stringWithFormat:@"host press %s for %@ at %.0f,%.0f clicks=%ld (keywin=%@ active=%d)", fp_type(e.type),
                                            fp_name(e.window), p.x, p.y, (long)e.clickCount, fp_name(NSApp.keyWindow), NSApp.isActive]);
          return e;
        }];
    }
    if (!g_global) {
        // Events of other applications, mouse only (which needs no permission); read, never changed.
        g_global = [NSEvent addGlobalMonitorForEventsMatchingMask:PRESSES handler:^(NSEvent *e) {
          fp_say([NSString stringWithFormat:@"host press %s went to another application (active=%d)", fp_type(e.type), NSApp.isActive]);
        }];
    }
}

static void fp_unmonitor(void) {
    if (g_local) [NSEvent removeMonitor:g_local];
    if (g_global) [NSEvent removeMonitor:g_global];
    g_local = nil;
    g_global = nil;
}

// open = 1: a menu's first level opened (the verbose log is on; the caller checked). 0: its last level closed,
// or the verbose log went off: the monitors go. Main thread.
void fpui_menu_watch(int open, void (*line)(const char *)) {
    g_line = line;
    if (open) {
        fp_observe();
        // Only a recent one: it is this menu's context when it happened just before it, and an old one (noted
        // while the verbose log was off, perhaps) is nobody's.
        if (g_last && fp_wall() - g_last_at < 5.0) {
            fp_say([NSString stringWithFormat:@"host last activation change before this menu: %@, %.0f ms ago", g_last,
                                              (fp_wall() - g_last_at) * 1000.0]);
        }
        g_last = nil;
        g_open = YES;
        fp_say([NSString stringWithFormat:@"host menu open (%@)", fp_state()]);
        fp_monitor();
    } else {
        if (g_open) fp_say([NSString stringWithFormat:@"host menu closed (%@)", fp_state()]);
        g_open = NO;
        fp_unmonitor();
    }
}

// FPUI_GLASS_MENU_SEQ `npress` (dev/menu-drive.ts): a left press or release made here and posted to the application's
// own queue, so it travels as a real one does from there (the local monitor above, `sendEvent:`, the window, the
// engine, the page); nothing is posted to the system and the real pointer does not move. `window`: -1 the player,
// N the N-th visible window under the player's, depth first (a menu level: 0 the top, 1 the submenu out). `x`, `y`: points from the window's top left.
// 1 when posted.
int fpui_menu_post(int up, int window, double x, double y) {
    NSWindow *player = fp_player();
    NSWindow *w = player;
    if (window >= 0) {
        NSMutableArray<NSWindow *> *shown = [NSMutableArray array];
        if (player) fp_descend(player, shown, YES);
        w = window < (int)shown.count ? shown[window] : nil;
    }
    if (!w) return 0;
    NSPoint p = NSMakePoint(x, w.contentView.frame.size.height - y);
    NSEvent *e = [NSEvent mouseEventWithType:up ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown
                                    location:p
                               modifierFlags:0
                                   timestamp:NSProcessInfo.processInfo.systemUptime
                                windowNumber:w.windowNumber
                                     context:nil
                                 eventNumber:0
                                  clickCount:1
                                    pressure:up ? 0 : 1];
    [NSApp postEvent:e atStart:NO];
    return 1;
}
