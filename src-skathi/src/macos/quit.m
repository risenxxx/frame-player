// Quitting stops the picture and the sound first (quit.rs).
//
// - `applicationShouldTerminate:` (Cmd+Q, the app menu's Quit, the Dock's Quit, logging out): gpui's
//   delegate answers TerminateLater and runs the app's quit hooks; ours runs before it.
// - `NSWindowWillCloseNotification` for the main window (the first `GPUIWindow`): the page's own close.
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

static void (*g_halt)(void);
static IMP g_should_terminate;

// A quit the system asks for as it logs out, restarts or shuts down (the quit event's reason).
static BOOL fp_system_quit(void) {
    NSAppleEventDescriptor *ev = [[NSAppleEventManager sharedAppleEventManager] currentAppleEvent];
    if (!ev || ev.eventClass != kCoreEventClass || ev.eventID != kAEQuitApplication) return NO;
    NSAppleEventDescriptor *why = [ev attributeDescriptorForKeyword:kAEQuitReason];
    if (getenv("FPUI_QUIT_LOG")) NSLog(@"[fpui quit] quit event, reason %@", why);
    return why != nil;
}

// The reply ends AppKit's wait inside `terminate:`; gpui has stopped the app loop by then, but its wake-up event
// can be taken by that wait. A Dock quit (an Apple Event) runs `terminate:` inside nextEventMatchingMask:,
// which then slept on with the stop flag set: 4 of 10 Dock quits hit the deadline even with the reply
// repeated (measured, s40). So after the reply, a wake-up event every 100 ms until the process ends.
static void fp_wake(int n) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      if (getenv("FPUI_QUIT_LOG")) NSLog(@"[fpui quit] wake %d at uptime %.3f", n, NSProcessInfo.processInfo.systemUptime);
      NSEvent *e = [NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
                                     timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0];
      [NSApp postEvent:e atStart:NO];
      if (n < 30) fp_wake(n + 1);
    });
}

static void fp_reply(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (getenv("FPUI_QUIT_LOG")) NSLog(@"[fpui quit] reply at uptime %.3f", NSProcessInfo.processInfo.systemUptime);
      [NSApp replyToApplicationShouldTerminate:NO];
      fp_wake(0);
    });
}

static NSApplicationTerminateReply fp_should_terminate(id self, SEL cmd, NSApplication *app) {
    if (g_halt) g_halt();
    NSApplicationTerminateReply reply = ((NSApplicationTerminateReply(*)(id, SEL, NSApplication *))g_should_terminate)(self, cmd, app);
    // gpui answers TerminateLater and never replies: AppKit then waits inside `terminate:` and the app
    // loop gpui stopped cannot return, so the process ended only at Skathi's 4 s deadline, mpv still
    // playing (sampled, REPORT s39). gpui's quit is queued on the main queue; this reply comes after it
    // and ends AppKit's wait: NO, because the embedder ends the process (app.rs), not AppKit.
    // A logout/restart/shutdown keeps gpui's answer: a NO there would read as refusing it.
    const char *off = getenv("FPUI_QUIT_HALT"); // "0": as before, for measuring against (app.rs)
    if (reply == NSTerminateLater && !fp_system_quit() && !(off && strcmp(off, "0") == 0)) fp_reply();
    return reply;
}

// The player's window among the app's `GPUIWindow`s: the one made first, which has the lowest window
// number. The others are windows of the page's own (SkWindow).
static NSWindow *fp_player_window(void) {
    NSWindow *first = nil;
    for (NSWindow *w in NSApp.windows) {
        if (![NSStringFromClass([w class]) hasSuffix:@"GPUIWindow"]) continue;
        if (w.windowNumber <= 0) continue; // not on the window server yet
        if (!first || w.windowNumber < first.windowNumber) first = w;
    }
    return first;
}

// 1 when installed, 0 when the delegate has no such method yet (the caller tries again).
int fpui_quit_install(void (*halt)(void)) {
    id delegate = NSApp.delegate;
    if (!delegate) return 0;
    Method m = class_getInstanceMethod([delegate class], @selector(applicationShouldTerminate:));
    if (!m) return 0;
    g_halt = halt;
    g_should_terminate = method_setImplementation(m, (IMP)fp_should_terminate);
    [[NSNotificationCenter defaultCenter]
        addObserverForName:NSWindowWillCloseNotification
                    object:nil
                     queue:nil
                usingBlock:^(NSNotification *note) {
                  NSString *name = NSStringFromClass([note.object class]);
                  if (![name hasSuffix:@"GPUIWindow"] || !g_halt) return;
                  // Only the player's own window. A window of the page's own (Skathi's SkWindow: the
                  // settings, a menu) is a GPUIWindow too, and its close stopped the film and hid the
                  // player.
                  NSWindow *player = fp_player_window();
                  if (player && note.object != player) return;
                  g_halt();
                }];
    return 1;
}

// FPUI_QUIT_TEST (quit.rs): each way out, driven in process. 0 Cmd+Q's and the Dock's `terminate:`,
// 1 the app menu's Quit item as a click sends it, 2 the window's close button (see FPUI_QUIT_ASK), 3 the Dock's
// Quit Apple Event sent to ourselves.
static void fp_quit_way(int way);
// From the run loop, as an event's handler would be: called inside a main-queue block, `terminate:`
// waits in AppKit for gpui's reply, which is queued behind that very block (sampled: it never quit).
void fpui_quit_test(int way) {
    [[NSRunLoop mainRunLoop] performInModes:@[ NSDefaultRunLoopMode ] block:^{ fp_quit_way(way); }];
}

static void fp_quit_way(int way) {
    NSLog(@"[fpui quit] test way %d at uptime %.3f", way, NSProcessInfo.processInfo.systemUptime);
    if (way == 1) {
        NSMenu *app = NSApp.mainMenu.itemArray.firstObject.submenu;
        for (NSMenuItem *item in app.itemArray) {
            if (item.action == @selector(terminate:)) {
                [app performActionForItemAtIndex:[app indexOfItem:item]];
                return;
            }
        }
        NSLog(@"[fpui quit] no Quit item");
    } else if (way == 2) {
        for (NSWindow *w in NSApp.windows) {
            if (w == fp_player_window()) {
                NSButton *b = [w standardWindowButton:NSWindowCloseButton];
                // Hidden and disabled while the interface is away (it comes with the pointer); a disabled
                // close button makes performClose: beep instead.
                b.hidden = NO;
                b.enabled = YES;
                // FPUI_QUIT_ASK: ask the window as the button's action does. From a background app
                // performClose: never asked it (measured), whatever the button's state.
                if (getenv("FPUI_QUIT_ASK")) {
                    BOOL yes = [(id<NSWindowDelegate>)w.delegate windowShouldClose:w];
                    NSLog(@"[fpui quit] windowShouldClose: answered %d", yes);
                    return;
                }
                [w performClose:b];
                return;
            }
        }
    } else if (way == 3) {
        NSAppleEventDescriptor *me = [NSAppleEventDescriptor descriptorWithProcessIdentifier:getpid()];
        NSAppleEventDescriptor *ev = [NSAppleEventDescriptor appleEventWithEventClass:kCoreEventClass
                                                                              eventID:kAEQuitApplication
                                                                     targetDescriptor:me
                                                                             returnID:kAutoGenerateReturnID
                                                                        transactionID:kAnyTransactionID];
        AESendMessage(ev.aeDesc, NULL, kAENoReply, kAEDefaultTimeout);
    } else {
        [NSApp terminate:nil];
    }
}

// The quit of an update's restart (velo.rs `close_for_update`): Cmd+Q's `terminate:`, so the picture and the
// sound stop at once and Skathi's quit runs as for any quit. Called from the page's call, which on macOS is
// on the main thread: the run loop takes the block after that call returns. A main-queue block would not do
// (see `fpui_quit_test`), and waiting for the main thread from it stood the app still for the whole wait.
// CFRunLoop rather than NSRunLoop's `performInModes:`, which is not for other threads: the test scripts'
// headless update calls this from one. A block added to the run loop does not wake it, so the wake-up
// follows, or an idle player would have sat until the 10 s fallback exit.
void fpui_quit_now(void) {
    CFRunLoopRef main = CFRunLoopGetMain();
    CFRunLoopPerformBlock(main, kCFRunLoopDefaultMode, ^{ [NSApp terminate:nil]; });
    CFRunLoopWakeUp(main);
}

// Not a part of quitting; here because this file knows the engine's windows.
// A menu in windows of its own (Skathi's context-menu popups, child windows of the player's): the system
// material behind each, shown or hidden. Skathi gives a popup its backdrop when it makes the window and has no
// call to change it; the page hides it while a picture slider is dragged and the levels go see-through
// (PopupContextMenu.svelte). With the view hidden the window is clear where the page paints nothing.
void fpui_popup_material(int shown) {
    for (NSWindow *w in NSApp.windows) {
        if (!w.parentWindow) continue;
        BOOL material = NO;
        for (NSView *v in w.contentView.subviews) {
            if (![v isKindOfClass:[NSVisualEffectView class]]) continue;
            v.hidden = !shown;
            material = YES;
        }
        // The system's shadow and the hairline it draws round the window go with the material: left
        // alone they stood over the film as two empty frames (measured, an active app).
        if (material) {
            w.hasShadow = shown ? YES : NO;
            [w invalidateShadow];
        }
    }
}
