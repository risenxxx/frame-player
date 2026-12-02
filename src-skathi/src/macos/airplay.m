// AirPlay's objects (airplay.rs): one AVPlayer, AVKit's route picker laid invisibly over the page's cast
// button, and the route detector. Everything here runs on the main thread; airplay.rs hops there.
//
// The picker is a subview of the window's content view, which the page covers whole (the title bar is the
// page's own, the content view full-size), so a point of the page in CSS px is a point of that view, with
// the vertical axis turned over unless the view is flipped. The system's list opens beside the picker, on
// the side the system chooses: the anchor is what decides where it appears.
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <AppKit/AppKit.h>
#import <objc/message.h>

extern void *fpui_fs_window(void);

// What one status poll reads. `closed_for`: seconds since the system's list closed, -1 while it is open
// or has never been.
typedef struct {
    int session, external, has_item, failed, ready;
    // 0 paused, 1 waiting to play, 2 playing.
    int control;
    double time, duration, closed_for;
    char waiting[96];
} FpAirPlaySnapshot;

@interface FPAirPlayDelegate : NSObject <AVRoutePickerViewDelegate>
@end

static AVPlayer *g_player;
static AVRoutePickerView *g_picker;
static FPAirPlayDelegate *g_delegate;
static AVRouteDetector *g_detector;
static CFAbsoluteTime g_closed_at = -1;
static BOOL g_log;

@implementation FPAirPlayDelegate
- (void)routePickerViewWillBeginPresentingRoutes:(AVRoutePickerView *)picker {
    if (g_log) NSLog(@"[airplay] the system's list is open");
    g_closed_at = -1;
}
- (void)routePickerViewDidEndPresentingRoutes:(AVRoutePickerView *)picker {
    if (g_log) NSLog(@"[airplay] the system's list closed");
    g_closed_at = CFAbsoluteTimeGetCurrent();
    // An invisible view still takes clicks; once the list is gone it must not sit over the page.
    picker.hidden = YES;
}
@end

void fpui_airplay_log(int on) { g_log = on != 0; }

static NSView *fp_content(void) {
    NSWindow *window = (__bridge NSWindow *)fpui_fs_window();
    return window.contentView;
}

// The anchor (the page's CSS px, from the top-left corner) in the content view's coordinates.
static NSRect fp_frame(NSView *view, double x, double y, double w, double h) {
    double height = view.bounds.size.height;
    w = MAX(w, 1), h = MAX(h, 1);
    return NSMakeRect(x, view.isFlipped ? y : height - y - h, w, h);
}

static CMTime fp_time(double seconds) { return CMTimeMakeWithSeconds(seconds, 600); }
static double fp_seconds(CMTime t) {
    double s = CMTimeGetSeconds(t);
    return isfinite(s) ? s : 0;
}

static AVPlayerItem *fp_item(const char *url, double position) {
    NSURL *u = url ? [NSURL URLWithString:[NSString stringWithUTF8String:url]] : nil;
    if (!u) return nil;
    AVPlayerItem *item = [AVPlayerItem playerItemWithURL:u];
    if (position > 0.5) [item seekToTime:fp_time(position) completionHandler:nil];
    return item;
}

// The picker at the anchor, invisible and (until it is pressed) hidden: a hidden view presents nothing
// and takes no clicks, an invisible one presents and takes them.
static int fp_place(double x, double y, double w, double h) {
    NSView *view = fp_content();
    if (!view) return 1;
    [g_picker removeFromSuperview];
    if (!g_delegate) g_delegate = [FPAirPlayDelegate new];
    g_picker = [[AVRoutePickerView alloc] initWithFrame:fp_frame(view, x, y, w, h)];
    g_picker.delegate = g_delegate;
    g_picker.alphaValue = 0;
    g_picker.hidden = YES;
    [view addSubview:g_picker];
    return 0;
}

// The picker's own button: a private subclass of NSButton, relied on only as "a button".
static NSButton *fp_button(void) {
    for (NSView *sub in g_picker.subviews)
        if ([sub isKindOfClass:NSButton.class]) return (NSButton *)sub;
    return nil;
}

double fpui_airplay_close(void) {
    double time = 0;
    if (g_player) {
        time = MAX(fp_seconds(g_player.currentTime), 0);
        [g_player pause];
        [g_player replaceCurrentItemWithPlayerItem:nil];
        g_player.allowsExternalPlayback = NO;
    }
    g_picker.player = nil;
    g_picker.delegate = nil;
    [g_picker removeFromSuperview];
    g_picker = nil;
    g_player = nil;
    g_closed_at = -1;
    return time;
}

// A session: the player for `url`, muted and playing beside mpv, and the system's list opened from the
// picker at the anchor. 0, or: 1 no content view, 2 a URL that is none, 3 the picker has no button (the
// session exists and nothing was presented).
int fpui_airplay_open(const char *url, double position, double x, double y, double w, double h) {
    fpui_airplay_close();
    AVPlayerItem *item = fp_item(url, position);
    if (!item) return 2;
    if (fp_place(x, y, w, h)) return 1;
    g_player = [AVPlayer playerWithPlayerItem:item];
    g_player.allowsExternalPlayback = YES;
    // Version 1 sets this through bindings that do not carry the header's "not available on macOS", and
    // every measurement of the transport was made with it set: so it is set here the same way, where
    // the player answers to it, and not at all where it does not.
    SEL screens = NSSelectorFromString(@"setUsesExternalPlaybackWhileExternalScreenIsActive:");
    if ([g_player respondsToSelector:screens]) ((void (*)(id, SEL, BOOL))objc_msgSend)(g_player, screens, YES);
    // Muted while the viewer chooses: the picked television picks up where the player is, and the Mac
    // makes no sound of its own meanwhile. Unmuted when the route is external (airplay.rs).
    g_player.muted = YES;
    // Left to itself AVPlayer picks subtitles from the system's language settings: a film with
    // subtitles nobody asked for.
    g_player.appliesMediaSelectionCriteriaAutomatically = NO;
    g_picker.player = g_player;
    [g_player play];
    NSButton *button = fp_button();
    if (!button) return 3;
    g_picker.hidden = NO;
    g_closed_at = -1;
    [button performClick:nil];
    return 0;
}

void fpui_airplay_snapshot(FpAirPlaySnapshot *s) {
    memset(s, 0, sizeof *s);
    s->closed_for = g_closed_at < 0 ? -1 : CFAbsoluteTimeGetCurrent() - g_closed_at;
    if (!g_player) return;
    AVPlayerItem *item = g_player.currentItem;
    s->session = 1;
    s->external = g_player.isExternalPlaybackActive;
    s->has_item = item != nil;
    s->time = fp_seconds(g_player.currentTime);
    s->duration = item ? fp_seconds(item.duration) : 0;
    s->failed = g_player.status == AVPlayerStatusFailed || item.status == AVPlayerItemStatusFailed;
    s->ready = item.status == AVPlayerItemStatusReadyToPlay;
    s->control = g_player.timeControlStatus == AVPlayerTimeControlStatusPlaying ? 2
               : g_player.timeControlStatus == AVPlayerTimeControlStatusPaused ? 0 : 1;
    NSString *reason = g_player.reasonForWaitingToPlay;
    if (reason) strlcpy(s->waiting, reason.UTF8String, sizeof s->waiting);
}

void fpui_airplay_play(void) { [g_player play]; }
void fpui_airplay_pause(void) { [g_player pause]; }
void fpui_airplay_seek(double seconds) { [g_player seekToTime:fp_time(seconds)]; }
void fpui_airplay_unmute(void) { g_player.muted = NO; }

// The player's item replaced; a null URL takes it away. 0, 1 no session, 2 a URL that is none.
int fpui_airplay_set_item(const char *url, double position) {
    if (!g_player) return 1;
    if (!url) {
        [g_player replaceCurrentItemWithPlayerItem:nil];
        return 0;
    }
    AVPlayerItem *item = fp_item(url, position);
    if (!item) return 2;
    [g_player replaceCurrentItemWithPlayerItem:item];
    return 0;
}

// Which tracks of an HLS rendition play, as indices in its master's groups (`sub` < 0: none); a legible
// option that carries only forced subtitles is not counted. 1 when the item was ready and it was done
// (`said`: what was selected, for the log), 0 when the item is not ready yet.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
int fpui_airplay_select(int audio, int sub, char *said, int cap) {
    AVPlayerItem *item = g_player.currentItem;
    if (!item || item.status != AVPlayerItemStatusReadyToPlay) return 0;
    NSMutableArray<NSString *> *log = [NSMutableArray array];
    AVMediaSelectionGroup *audible = [item.asset mediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicAudible];
    if (audible && audio >= 0 && (NSUInteger)audio < audible.options.count) {
        AVMediaSelectionOption *option = audible.options[audio];
        [item selectMediaOption:option inMediaSelectionGroup:audible];
        [log addObject:[NSString stringWithFormat:@"audio %d %@", audio, option.displayName]];
    }
    AVMediaSelectionGroup *legible = [item.asset mediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicLegible];
    if (legible) {
        NSMutableArray<AVMediaSelectionOption *> *full = [NSMutableArray array];
        for (AVMediaSelectionOption *o in legible.options)
            if (![o hasMediaCharacteristic:AVMediaCharacteristicContainsOnlyForcedSubtitles]) [full addObject:o];
        if (sub >= 0 && (NSUInteger)sub < full.count) {
            [item selectMediaOption:full[sub] inMediaSelectionGroup:legible];
            [log addObject:[NSString stringWithFormat:@"subtitle %d %@", sub, full[sub].displayName]];
        } else {
            [item selectMediaOption:nil inMediaSelectionGroup:legible];
            [log addObject:@"subtitles off"];
        }
    }
    if (said && cap > 0) strlcpy(said, [log componentsJoinedByString:@", "].UTF8String, cap);
    return 1;
}
#pragma clang diagnostic pop

// Route detection costs the system a browse, so it runs only while the cast menu is up.
void fpui_airplay_detect(int on) {
    if (!g_detector) {
        if (!on) return;
        g_detector = [AVRouteDetector new];
    }
    g_detector.routeDetectionEnabled = on != 0;
}
int fpui_airplay_routes(void) { return g_detector.multipleRoutesDetected; }

// ---- For a check that needs no receiver (FPUI_GLASS_SEQ `airplay:`): the picker made and placed as a
// session places it, with no player and never pressed, and what it is then.

// out: the picker's box in the page's coordinates (x, y from the top-left corner, w, h), hidden, alpha,
// the content view's size (w, h), flipped, whether it has a button. 0, or 1 when there is no view.
int fpui_airplay_probe(double x, double y, double w, double h, double out[10]) {
    if (fp_place(x, y, w, h)) return 1;
    NSView *view = fp_content();
    NSRect f = g_picker.frame;
    out[0] = f.origin.x;
    out[1] = view.isFlipped ? f.origin.y : view.bounds.size.height - f.origin.y - f.size.height;
    out[2] = f.size.width, out[3] = f.size.height;
    out[4] = g_picker.isHidden, out[5] = g_picker.alphaValue;
    out[6] = view.bounds.size.width, out[7] = view.bounds.size.height;
    out[8] = view.isFlipped, out[9] = fp_button() != nil;
    return 0;
}

// Whether a click at that point of the page would land on the picker: -1 no picker, 0 no, 1 yes.
// `shown`: as it is while the system's list is up (not hidden, still invisible), then put back.
int fpui_airplay_hit(double x, double y, int shown) {
    NSView *view = fp_content();
    if (!view || !g_picker) return -1;
    BOOL was = g_picker.isHidden;
    if (shown) g_picker.hidden = NO;
    NSPoint p = NSMakePoint(x, view.isFlipped ? y : view.bounds.size.height - y);
    NSView *hit = [view hitTest:[view convertPoint:p toView:view.superview]];
    BOOL ours = hit && (hit == g_picker || [hit isDescendantOf:g_picker]);
    g_picker.hidden = was;
    return ours;
}

void fpui_airplay_probe_end(void) {
    if (g_player) return;
    [g_picker removeFromSuperview];
    g_picker = nil;
}
