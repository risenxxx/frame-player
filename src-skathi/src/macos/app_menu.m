// The app's menu (the first of the menu bar, which Skathi builds in English: About, Services, Hide,
// Quit) gets the item every Mac app has there: "Settings…" with Cmd+comma. Skathi has no call to add
// an item to its menu, so it is put in here, after About and a separator, as AppKit's own apps have it,
// and retitled when the page's language changes (app_menu.rs holds the three titles).
//
// The item's key equivalent is the one way the chord opens the settings: the page lets Cmd+comma go
// (input.svelte.ts) while this item is there, and AppKit hands the menu a key equivalent the page did
// not take.

#import <AppKit/AppKit.h>

static void (*g_settings)(void);
static const NSInteger kFPSettingsTag = 0x46505354; // "FPST": the item, found again by its tag

@interface FPAppMenuTarget : NSObject
@end
@implementation FPAppMenuTarget
- (void)settings:(id)sender {
    if (g_settings) g_settings();
}
@end

static FPAppMenuTarget *g_target;

// The item put in (once) or retitled. 1 done, 0 no app menu yet (Skathi builds it as the app starts).
int fpui_app_menu_settings(const char *title, void (*settings)(void)) {
    NSMenu *app = NSApp.mainMenu.itemArray.firstObject.submenu;
    if (!app || !title) return 0;
    g_settings = settings;
    if (!g_target) g_target = [FPAppMenuTarget new];
    NSString *t = [NSString stringWithUTF8String:title];
    NSMenuItem *item = [app itemWithTag:kFPSettingsTag];
    if (!item) {
        item = [[NSMenuItem alloc] initWithTitle:t action:@selector(settings:) keyEquivalent:@","];
        item.keyEquivalentModifierMask = NSEventModifierFlagCommand;
        item.target = g_target;
        item.tag = kFPSettingsTag;
        // After About and its separator; a separator of its own under it, before Services.
        NSInteger at = app.numberOfItems > 0 ? 1 : 0;
        if (at == 1 && [app itemAtIndex:1].isSeparatorItem) at = 2;
        [app insertItem:item atIndex:at];
        [app insertItem:[NSMenuItem separatorItem] atIndex:at + 1];
    } else {
        item.title = t;
    }
    return 1;
}

// Test steps (FPUI_FS_TEST `menusettings`, `cmdcomma`), in process: the item performed as a click
// performs it, and Cmd+comma taken the way NSApplication takes a key equivalent: the key window
// first (the page, which may take it), then the menu bar. What took it is printed.
void fpui_app_menu_test(int what) {
    NSMenu *app = NSApp.mainMenu.itemArray.firstObject.submenu;
    NSMenuItem *item = [app itemWithTag:kFPSettingsTag];
    if (what == 0) {
        NSLog(@"[fpui menu] settings item \"%@\" key %@ there %d", item.title, item.keyEquivalent, item != nil);
        if (item) [app performActionForItemAtIndex:[app indexOfItem:item]];
        return;
    }
    NSWindow *w = NSApp.keyWindow ?: NSApp.mainWindow ?: NSApp.windows.firstObject;
    NSEvent *ev = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                              modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime
                               windowNumber:w.windowNumber context:nil characters:@"," charactersIgnoringModifiers:@","
                                  isARepeat:NO keyCode:43];
    BOOL page = [w performKeyEquivalent:ev];
    BOOL menu = page ? NO : [NSApp.mainMenu performKeyEquivalent:ev];
    NSLog(@"[fpui menu] cmd+comma: the window took it %d, the menu took it %d", page, menu);
}
