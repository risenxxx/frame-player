// A release after a drag is a release, not a cancelled press.
//
// AppKit gives a mouse-up the click count of its press, and 0 when the pointer moved between the two (a drag).
// Skathi's gpui reads a mouse-up with a click count of 0 as a cancelled press (its Windows platform sends one
// when the window loses the capture), and a cancelled press undoes what the press started: a range input goes
// back to the value it had at the press (sk-tree `range.rs`, `restore`), the release hits nothing, no `change`.
// So on a Mac every slider dragged with the button held sprang back at the release, while a click (count 1)
// and a trackpad's drag gesture kept their value. Measured with the in-process pointer (ptrtest.m, `dragup`):
// the volume went 15, 38, 62, 85 during the drag and back to 0 at the release.
//
// The fix is the event, before gpui sees it: a local monitor gives such a mouse-up a click count of 1, the
// count of the press it ends, as Windows does. A cancelled press still comes the way it comes on Windows,
// through gpui's own `vn_cancel_press`, which never passes through AppKit. FPUI_DRAGUP=raw leaves the events
// alone, for measuring against.

#import <Cocoa/Cocoa.h>

static int g_seen;

/// The mouse-up as gpui should get it: the same event with a click count of 1 when it had 0.
NSEvent *fpui_clicks_fix(NSEvent *e) {
    if (e.clickCount != 0) return e;
    NSEvent *fixed = [NSEvent mouseEventWithType:e.type
                                        location:e.locationInWindow
                                   modifierFlags:e.modifierFlags
                                       timestamp:e.timestamp
                                    windowNumber:e.windowNumber
                                         context:nil
                                     eventNumber:e.eventNumber
                                      clickCount:1
                                        pressure:e.pressure];
    if (g_seen++ < 3 && getenv("FPUI_PTR_TEST")) fprintf(stderr, "[clicks] mouse-up after a drag: click count 0 made 1\n");
    return fixed ?: e;
}

static int fpui_clicks_raw(void) {
    const char *v = getenv("FPUI_DRAGUP");
    return v && strcmp(v, "raw") == 0;
}

void fpui_clicks_install(void) {
    if (fpui_clicks_raw()) return;
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseUp | NSEventMaskRightMouseUp | NSEventMaskOtherMouseUp
                                          handler:^NSEvent *(NSEvent *e) {
                                            return fpui_clicks_fix(e);
                                          }];
}

/// For the test feed (ptrtest.m): the event the view gets, as the monitor would have left it.
NSEvent *fpui_clicks_feed(NSEvent *e) {
    return fpui_clicks_raw() ? e : fpui_clicks_fix(e);
}
