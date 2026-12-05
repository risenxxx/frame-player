// The default app for a file type, asked and set through LaunchServices (default_app.rs).
//
// Every string handed back is malloc'd and freed by the caller with `fpui_da_free`. None of these
// runs on the main thread: `fpui_da_set` waits for NSWorkspace's completion handler, which the
// system calls on a queue of its own.
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

static char *fp_copy(NSString *s) {
    if (!s) return NULL;
    return strdup(s.UTF8String);
}

void fpui_da_free(char *s) { free(s); }

// The type Finder gives a file with this extension: a real one when anybody (the system, an
// application, our own Info.plist) declares it, `dyn.*` otherwise. Among several declarations for
// one extension the one LaunchServices prefers, which is the one whose default matters.
char *fpui_da_type_for_ext(const char *ext) {
    @autoreleasepool {
        NSString *e = [NSString stringWithUTF8String:ext];
        UTType *t = [UTType typeWithFilenameExtension:e conformingToType:UTTypeAudiovisualContent];
        if (!t) t = [UTType typeWithFilenameExtension:e];
        return t ? fp_copy(t.identifier) : NULL;
    }
}

// The bundle identifier of the application LaunchServices opens this type with now, or NULL.
char *fpui_da_handler(const char *uti) {
    @autoreleasepool {
        UTType *t = [UTType typeWithIdentifier:[NSString stringWithUTF8String:uti]];
        if (!t) return NULL;
        NSURL *app = [[NSWorkspace sharedWorkspace] URLForApplicationToOpenContentType:t];
        if (!app) return NULL;
        return fp_copy([NSBundle bundleWithURL:app].bundleIdentifier);
    }
}

// This process's bundle identifier when it runs from an application bundle, else NULL: a
// development build is no application LaunchServices can name as a default.
char *fpui_da_own_id(void) {
    @autoreleasepool {
        NSBundle *b = [NSBundle mainBundle];
        if (![b.bundleURL.pathExtension isEqualToString:@"app"]) return NULL;
        return fp_copy(b.bundleIdentifier);
    }
}

// Makes `bundle_id` (NULL: this application) the default for `uti`. NULL when done, else why not.
char *fpui_da_set(const char *uti, const char *bundle_id) {
    @autoreleasepool {
        UTType *t = [UTType typeWithIdentifier:[NSString stringWithUTF8String:uti]];
        if (!t) return fp_copy(@"unknown type");
        NSURL *app;
        if (bundle_id) {
            app = [[NSWorkspace sharedWorkspace]
                URLForApplicationWithBundleIdentifier:[NSString stringWithUTF8String:bundle_id]];
            if (!app) return fp_copy(@"application not found");
        } else {
            app = [NSBundle mainBundle].bundleURL;
        }
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block NSString *failure = nil;
        [[NSWorkspace sharedWorkspace] setDefaultApplicationAtURL:app
                                                toOpenContentType:t
                                                completionHandler:^(NSError *error) {
                                                  if (error) failure = [error.localizedDescription copy];
                                                  dispatch_semaphore_signal(done);
                                                }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)) != 0) {
            return fp_copy(@"no answer from the system in 10 s");
        }
        return fp_copy(failure);
    }
}
