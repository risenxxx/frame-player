//! Copied from the player's src-tauri/src/now_playing.rs (main d6ea334) with Tauri taken out: commands
//! reach the page as `native:mpv`'s `remote` event, which the stub re-emits as `frameplayer://remote`.
//! The cover is read on a thread of its own (`set`), since a module's call runs on the main thread.
#![allow(dead_code)]

//! The player as the system's current media application on macOS: what Control
//! Center shows under Now Playing, and where the keyboard's play/pause key, the
//! Now Playing buttons and the pause that AirPods send when they leave the ears
//! all go.
//!
//! mpv has an integration of its own (`osdep/mac/remote_command_center.swift`)
//! and it is built for mpv.app: its event helper refuses to start unless `NSApp`
//! is mpv's own application class, which under libmpv it never is. What is left
//! then is a listing that never learns a title, a position or a pause — Control
//! Center showed "mpv" with mpv's icon, state "playing" from the first second —
//! and buttons whose presses mpv turns into key events that nothing acts on.
//! `input-media-keys=no` in the player's initial options is what keeps that
//! half-listing off the screen; this file is what takes its place.
//!
//! The frontend owns the facts (`now-playing.svelte.ts`): it sends the title,
//! the length, the position and the rate when any of them changes, and this
//! side only hands them to `MPNowPlayingInfoCenter`. Commands travel the other
//! way as a `frameplayer://remote` event, so that the verbs in `playback` answer
//! them — the same verbs the keys and the buttons use, which is what makes a
//! pause from the AirPods reach a television the player is casting to.
//!
//! The MediaPlayer framework is spoken to dynamically (`msg_send!`) rather than
//! through a bindings crate: six selectors and three constants are not worth a
//! dependency, and every one of them is checked here against the headers.


#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::runtime::{AnyClass, AnyObject, Bool};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSMutableDictionary, NSNumber, NSObject, NSString};

#[cfg(target_os = "macos")]
#[link(name = "MediaPlayer", kind = "framework")]
extern "C" {
    static MPMediaItemPropertyTitle: &'static NSString;
    static MPMediaItemPropertyPlaybackDuration: &'static NSString;
    static MPNowPlayingInfoPropertyElapsedPlaybackTime: &'static NSString;
    static MPNowPlayingInfoPropertyPlaybackRate: &'static NSString;
    static MPNowPlayingInfoPropertyDefaultPlaybackRate: &'static NSString;
    static MPNowPlayingInfoPropertyMediaType: &'static NSString;
    static MPMediaItemPropertyArtist: &'static NSString;
    static MPMediaItemPropertyAlbumTitle: &'static NSString;
    static MPMediaItemPropertyArtwork: &'static NSString;
}

/// `MPNowPlayingPlaybackState`.
#[cfg(target_os = "macos")]
const STATE_PLAYING: isize = 1;
#[cfg(target_os = "macos")]
const STATE_PAUSED: isize = 2;
#[cfg(target_os = "macos")]
const STATE_STOPPED: isize = 3;

/// `MPNowPlayingInfoMediaTypeAudio`.
#[cfg(target_os = "macos")]
const MEDIA_TYPE_AUDIO: usize = 1;

/// `MPNowPlayingInfoMediaTypeVideo`.
#[cfg(target_os = "macos")]
const MEDIA_TYPE_VIDEO: usize = 2;

/// `MPRemoteCommandHandlerStatusSuccess`.
#[cfg(target_os = "macos")]
const HANDLER_SUCCESS: isize = 0;

/// What the frontend knows about what is playing. `playing` false means there
/// is nothing: the listing is taken down rather than shown stopped.
#[derive(serde::Deserialize, Clone)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct NowPlaying {
    pub playing: bool,
    pub title: String,
    /// Seconds. Zero for a stream whose length is unknown.
    pub duration: f64,
    /// Seconds, as of now: the system extrapolates from it at `rate`.
    pub position: f64,
    /// Playback speed, or 0 while paused.
    pub rate: f64,
    pub paused: bool,
    /// Whether the queue has somewhere to go, which is what shows or hides
    /// the next and previous buttons.
    pub next: bool,
    pub previous: bool,
    /// An audio file: the listing says so, which is what puts the cover in the
    /// artwork slot rather than a video frame's.
    #[serde(default)]
    pub audio: bool,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub album: Option<String>,
    /// The file whose cover to show — the same picture the audio screen shows
    /// (`audio_meta::cover_bytes`). Read here rather than sent, so the cover
    /// crosses no bridge on the frequent position reports.
    #[serde(default)]
    pub artwork: Option<String>,
}

/// The file whose cover was last read, so a report repeating it reads nothing.
#[cfg(target_os = "macos")]
static ARTWORK_FOR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
thread_local! {
    /// The artwork object for `ARTWORK_FOR`, on the main thread that made it.
    static ARTWORK: std::cell::RefCell<Option<(String, Retained<AnyObject>)>> =
        const { std::cell::RefCell::new(None) };
}

/// A command from the system, as the `frameplayer://remote` event carries it.
#[cfg(target_os = "macos")]
#[derive(serde::Serialize, Clone)]
struct RemoteCommand {
    command: &'static str,
    /// Seconds, for `seek` only.
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<f64>,
}

#[cfg(target_os = "macos")]
fn info_center() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"MPNowPlayingInfoCenter")?;
    // SAFETY: `+defaultCenter` takes nothing and returns the shared instance,
    // never nil; the none family, so `Retained` takes a reference of its own.
    Some(unsafe { msg_send![class, defaultCenter] })
}

#[cfg(target_os = "macos")]
fn command_center() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"MPRemoteCommandCenter")?;
    // SAFETY: `+sharedCommandCenter`, as `defaultCenter` above.
    Some(unsafe { msg_send![class, sharedCommandCenter] })
}

/// An `MPMediaItemArtwork` for a picture's bytes, or None for bytes AppKit
/// cannot read as an image. Main thread only.
#[cfg(target_os = "macos")]
fn make_artwork(bytes: &[u8]) -> Option<Retained<AnyObject>> {
    use objc2_foundation::{NSData, NSSize};
    let image_class = AnyClass::get(c"NSImage")?;
    let artwork_class = AnyClass::get(c"MPMediaItemArtwork")?;
    let data = NSData::with_bytes(bytes);
    // SAFETY: `-[NSImage initWithData:]` takes an NSData and answers nil for
    // bytes it cannot decode, which `Option` receives; `size` is an NSSize.
    // `-[MPMediaItemArtwork initWithBoundsSize:requestHandler:]` copies the
    // block, which returns an NSImage the block itself keeps alive (it holds a
    // strong reference), so the unretained pointer it hands back stays valid.
    unsafe {
        let image: Option<Retained<AnyObject>> = msg_send![msg_send![image_class, alloc], initWithData: &*data];
        let image = image?;
        let size: NSSize = msg_send![&*image, size];
        let block = block2::RcBlock::new(move |_: NSSize| -> *mut AnyObject { Retained::as_ptr(&image) as *mut AnyObject });
        let artwork: Option<Retained<AnyObject>> =
            msg_send![msg_send![artwork_class, alloc], initWithBoundsSize: size, requestHandler: &*block];
        artwork
    }
}

/// Main thread only. `fresh` is a cover just read for `info.artwork`.
#[cfg(target_os = "macos")]
fn apply(info: &NowPlaying, fresh: Option<(String, Option<Vec<u8>>)>) {
    if let Some((path, bytes)) = fresh {
        let artwork = bytes.as_deref().and_then(make_artwork);
        ARTWORK.with(|a| *a.borrow_mut() = artwork.map(|art| (path, art)));
    }
    let Some(center) = info_center() else {
        return;
    };
    if !info.playing {
        let none: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: the info center's two setters as MediaPlayer declares them:
        // a nullable dictionary (nil takes the listing down) and an
        // `MPNowPlayingPlaybackState`, an NSInteger.
        unsafe {
            let _: () = msg_send![&*center, setNowPlayingInfo: none];
            let _: () = msg_send![&*center, setPlaybackState: STATE_STOPPED];
        }
        set_enabled(&["nextTrackCommand", "previousTrackCommand"], &[false, false]);
        return;
    }

    let dict = NSMutableDictionary::<NSString, NSObject>::new();
    let number = |v: f64| Retained::into_super(NSNumber::new_f64(v));
    // SAFETY: the keys are MediaPlayer's exported constant strings, set by the
    // loader before any code of ours runs and never written after; the values
    // are the types each key's documentation names (a string, NSNumbers).
    // `setNowPlayingInfo:` takes the dictionary (copying it) and
    // `setPlaybackState:` an NSInteger.
    unsafe {
        dict.insert(MPMediaItemPropertyTitle, &*Retained::into_super(NSString::from_str(&info.title)));
        if info.duration > 0.0 {
            dict.insert(MPMediaItemPropertyPlaybackDuration, &*number(info.duration));
        }
        dict.insert(MPNowPlayingInfoPropertyElapsedPlaybackTime, &*number(info.position));
        dict.insert(MPNowPlayingInfoPropertyPlaybackRate, &*number(info.rate));
        dict.insert(MPNowPlayingInfoPropertyDefaultPlaybackRate, &*number(1.0));
        dict.insert(
            MPNowPlayingInfoPropertyMediaType,
            &*Retained::into_super(NSNumber::new_usize(if info.audio { MEDIA_TYPE_AUDIO } else { MEDIA_TYPE_VIDEO })),
        );
        if let Some(artist) = &info.artist {
            dict.insert(MPMediaItemPropertyArtist, &*Retained::into_super(NSString::from_str(artist)));
        }
        if let Some(album) = &info.album {
            dict.insert(MPMediaItemPropertyAlbumTitle, &*Retained::into_super(NSString::from_str(album)));
        }
        ARTWORK.with(|a| {
            if let (Some((path, art)), Some(want)) = (&*a.borrow(), &info.artwork) {
                if path == want {
                    // An `MPMediaItemArtwork`, the type the key names; every
                    // Objective-C object here is an NSObject.
                    let art: &NSObject = &*(Retained::as_ptr(art) as *const NSObject);
                    dict.insert(MPMediaItemPropertyArtwork, art);
                }
            }
        });
        let _: () = msg_send![&*center, setNowPlayingInfo: &*dict];
        let state = if info.paused { STATE_PAUSED } else { STATE_PLAYING };
        let _: () = msg_send![&*center, setPlaybackState: state];
    }
    set_enabled(
        &["nextTrackCommand", "previousTrackCommand"],
        &[info.next, info.previous],
    );
}

/// Flip `isEnabled` on the named commands of the shared center. Main thread
/// only. Selectors by name because this is the one place a list beats six
/// lines of the same message.
#[cfg(target_os = "macos")]
fn set_enabled(commands: &[&str], enabled: &[bool]) {
    let Some(center) = command_center() else {
        return;
    };
    for (name, on) in commands.iter().zip(enabled) {
        let Ok(name) = std::ffi::CString::new(*name) else {
            continue;
        };
        let sel = objc2::runtime::Sel::register(&name);
        // SAFETY: every name passed is one of MPRemoteCommandCenter's command
        // properties, a getter returning an `MPRemoteCommand` the center owns
        // and keeps (so the unretained pointer stays valid for the next line);
        // an unknown one would answer nil, which is checked. `setEnabled:`
        // takes a BOOL.
        unsafe {
            let cmd: *mut AnyObject = msg_send![&*center, performSelector: sel];
            if cmd.is_null() {
                continue;
            }
            let _: () = msg_send![cmd, setEnabled: Bool::new(*on)];
        }
    }
}

/// The handlers, installed once. Main thread only.
#[cfg(target_os = "macos")]
/// Where a command goes: the page, through the module's `remote` event.
pub type Emit = std::sync::Arc<dyn Fn(serde_json::Value) + Send + Sync>;

#[cfg(target_os = "macos")]
fn install(emit: Emit) {
    let Some(center) = command_center() else {
        return;
    };

    // One handler per command, each a block the command copies and keeps, so
    // nothing here has to outlive the call.
    let handler = |command: &'static str, seek: bool| {
        let emit = emit.clone();
        block2::RcBlock::new(move |event: core::ptr::NonNull<AnyObject>| -> isize {
            // SAFETY: only the change-position command is wired with `seek`,
            // and its event is an `MPChangePlaybackPositionCommandEvent`,
            // alive for the call, whose `positionTime` is a double.
            let position = seek.then(|| unsafe {
                let p: f64 = msg_send![event.as_ptr(), positionTime];
                p
            });
            emit(serde_json::to_value(RemoteCommand { command, position }).unwrap_or_default());
            HANDLER_SUCCESS
        })
    };
    macro_rules! wire {
        ($sel:ident, $name:literal, $seek:literal) => {{
            let block = handler($name, $seek);
            // SAFETY: `$sel` is one of the center's command properties, an
            // `MPRemoteCommand` getter that never answers nil.
            // `addTargetWithHandler:` takes a block of the
            // `MPRemoteCommandHandlerStatus (^)(MPRemoteCommandEvent *)` type
            // `handler` builds, copies it, and returns a target this does not
            // need; `setEnabled:` takes a BOOL.
            unsafe {
                let cmd: Retained<AnyObject> = msg_send![&*center, $sel];
                let _: *mut AnyObject = msg_send![&*cmd, addTargetWithHandler: &*block];
                let _: () = msg_send![&*cmd, setEnabled: Bool::YES];
            }
        }};
    }
    wire!(pauseCommand, "pause", false);
    wire!(playCommand, "play", false);
    wire!(togglePlayPauseCommand, "toggle", false);
    wire!(stopCommand, "pause", false);
    wire!(nextTrackCommand, "next", false);
    wire!(previousTrackCommand, "previous", false);
    wire!(changePlaybackPositionCommand, "seek", true);

    // What is not answered is switched off, or Control Center offers it and
    // nothing happens — the skip buttons in particular, which would otherwise
    // replace next and previous.
    set_enabled(
        &[
            "skipForwardCommand",
            "skipBackwardCommand",
            "seekForwardCommand",
            "seekBackwardCommand",
            "changePlaybackRateCommand",
            "changeRepeatModeCommand",
            "changeShuffleModeCommand",
            "ratingCommand",
            "likeCommand",
            "dislikeCommand",
            "bookmarkCommand",
            "enableLanguageOptionCommand",
            "disableLanguageOptionCommand",
        ],
        &[false; 13],
    );
}

#[cfg(target_os = "macos")]
static INSTALLED: std::sync::Once = std::sync::Once::new();

/// `now_playing_start`: install the command handlers once. Module calls run on the main thread,
/// which is where MediaPlayer wants this.
pub fn start(emit: Emit) {
    INSTALLED.call_once(|| install(emit));
}

/// The last report, for the cover that arrives after it: the listing is written whole each time,
/// so a cover joins it with the facts that are current then, not the ones it was asked with.
#[cfg(target_os = "macos")]
static LATEST: std::sync::Mutex<Option<(NowPlaying, std::time::Instant)>> = std::sync::Mutex::new(None);

/// A report as it stands `after` it was made: the system counts on from the position it is given at
/// the rate it is given, so a listing written again later (when the cover arrives) must say where
/// playback is by then, or the readout steps back by the time the cover took. The page sends no
/// report for a position that only advances. A paused report stays where it is.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn moved_on(mut info: NowPlaying, after: std::time::Duration) -> NowPlaying {
    if !info.paused && info.rate > 0.0 {
        let position = info.position + after.as_secs_f64() * info.rate;
        info.position = if info.duration > 0.0 { position.min(info.duration) } else { position };
    }
    info
}

/// `now_playing_set`: what is playing, or that nothing is. On the main thread, as above, so the
/// listing is written at once and a cover not read yet for `artwork` is read on a thread of its own
/// (a file and maybe its folder: not for the thread that draws). It comes back to the main thread
/// and joins the listing only if that file is still the one reported.
pub fn set(info: NowPlaying) {
    #[cfg(target_os = "macos")]
    {
        let read = info.artwork.as_ref().and_then(|path| {
            let mut last = ARTWORK_FOR.lock().unwrap_or_else(|e| e.into_inner());
            (last.as_deref() != Some(path.as_str())).then(|| {
                *last = Some(path.clone());
                path.clone()
            })
        });
        *LATEST.lock().unwrap_or_else(|e| e.into_inner()) = Some((info.clone(), std::time::Instant::now()));
        apply(&info, None);
        if let Some(path) = read {
            std::thread::spawn(move || {
                let bytes = crate::audio_meta::cover_bytes(&path);
                crate::sys::on_main(std::time::Duration::from_secs(2), move || {
                    let latest = LATEST.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    match latest.filter(|(i, _)| i.artwork.as_deref() == Some(path.as_str())) {
                        Some((info, at)) => apply(&moved_on(info, at.elapsed()), Some((path, bytes))),
                        // Read for a file that is no longer the one reported: the cover is dropped,
                        // and so is the note that it was read, or the file opened again would
                        // never get one.
                        None => {
                            let mut last = ARTWORK_FOR.lock().unwrap_or_else(|e| e.into_inner());
                            if last.as_deref() == Some(path.as_str()) {
                                *last = None;
                            }
                        }
                    }
                });
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = info;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(position: f64, rate: f64, paused: bool, duration: f64) -> NowPlaying {
        serde_json::from_value(serde_json::json!({
            "playing": true, "title": "t", "duration": duration, "position": position,
            "rate": rate, "paused": paused, "next": false, "previous": false
        }))
        .unwrap()
    }

    #[test]
    fn a_report_written_again_later_says_where_playback_is_by_then() {
        let five = std::time::Duration::from_secs(5);
        assert_eq!(moved_on(report(10.0, 1.0, false, 100.0), five).position, 15.0);
        assert_eq!(moved_on(report(10.0, 2.0, false, 100.0), five).position, 20.0);
        // Paused, it stays; and it never passes the end.
        assert_eq!(moved_on(report(10.0, 0.0, true, 100.0), five).position, 10.0);
        assert_eq!(moved_on(report(98.0, 1.0, false, 100.0), five).position, 100.0);
        // A stream of unknown length has no end to stop at.
        assert_eq!(moved_on(report(10.0, 1.0, false, 0.0), five).position, 15.0);
    }
}
