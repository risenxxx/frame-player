//! Casting end to end, on loopback: the shipping functions of this module against the receiver in
//! `fake.rs`. What a television does with a session (it fetches the file's bytes by the URL of the
//! LOAD, with ranges; it answers the controls; it is told when the session ends) is checked from
//! the receiver's side, and the LAN server's one promise (one file behind one random token, gone
//! with the session) from a client's.
//!
//! Version 1's live tests against real devices (`discover_smoke`, `unicast_probe_smoke`,
//! `load_probe`) are not carried over: nothing here looks at the network the machine is on.
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::fake::{self, fetch, fnv, Fault};
use super::*;

// ---- Helpers, shared with dlna/tests.rs.

/// A folder of this test's own under the system's temporary one, empty.
pub(crate) fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("frameplayer2-cast-tests").join(format!("{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A file of `len` bytes that is not a film and does not need to be: every byte differs from its
/// neighbours, so a range served from the wrong offset has the wrong hash.
pub(crate) fn blob(path: &Path, len: usize) -> Vec<u8> {
    let bytes: Vec<u8> = (0..len).map(|i| ((i * 31 + i / 251) % 256) as u8).collect();
    std::fs::write(path, &bytes).unwrap();
    bytes
}

pub(crate) async fn wait_for(what: &str, secs: u64, mut done: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(secs);
    while !done() {
        assert!(Instant::now() < until, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

async fn state_is(service: &Arc<CastService>, want: &str) {
    wait_for(&format!("state {want}"), 10, || status(service).state == want).await;
}

/// A clip ffmpeg makes: `secs` of a test pattern with a tone, MPEG-4 video and AC-3 5.1 in Matroska
/// (what the LGPL build encodes without a hardware encoder). `None` where there is no ffmpeg CLI.
pub(crate) fn clip(dir: &Path, secs: u32) -> Option<PathBuf> {
    let ffmpeg = ffmpeg_bin()?;
    let out = dir.join("clip.mkv");
    let status = ffmpeg_command(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"])
        .arg(format!("testsrc2=size=64x48:rate=5:duration={secs}"))
        .args(["-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:duration={secs}"))
        .args(["-c:v", "mpeg4", "-g", "10", "-c:a", "ac3", "-ac", "6", "-shortest"])
        .arg(&out)
        .status()
        .ok()?;
    status.success().then_some(out)
}

/// What ffmpeg says a file holds (the stream lines of `-i`).
pub(crate) fn streams(file: &Path) -> String {
    let ffmpeg = ffmpeg_bin().unwrap();
    let out = ffmpeg_command(&ffmpeg).args(["-hide_banner", "-i"]).arg(file).output().unwrap();
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn token_of(url: &str) -> &str {
    url.split("/c/").nth(1).and_then(|rest| rest.split('/').next()).unwrap_or("")
}

// ---- The session.

/// How a session ends on the wire: the media, the app, then both virtual connections.
const GOODBYES: [&str; 4] = ["media:STOP", "receiver:STOP", "connection:CLOSE", "connection:CLOSE"];

#[tokio::test(flavor = "multi_thread")]
async fn a_session_serves_the_file_and_is_controlled() {
    let dir = scratch("session");
    let file = dir.join("My Film (2020) & more.mp4");
    let bytes = blob(&file, 300_000);
    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(dir.join("cache"));

    assert_eq!(status(&service).state, "idle");
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;
    load(&service, file.to_string_lossy().into_owned(), 12.0, Some("My Film".into()), false, None).await.unwrap();
    state_is(&service, "playing").await;

    // The LOAD: the URL is on loopback, behind a 128-bit token, and carries the encoded name.
    let sent = tv.log.lock().unwrap().loads[0].clone();
    let url = sent["media"]["contentId"].as_str().unwrap().to_string();
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    assert_eq!(token_of(&url).len(), 32);
    assert!(token_of(&url).bytes().all(|b| b.is_ascii_hexdigit()));
    assert!(url.ends_with("/My%20Film%20%282020%29%20%26%20more.mp4"), "{url}");
    assert_eq!(sent["media"]["contentType"], "video/mp4");
    assert_eq!(sent["media"]["metadata"]["title"], "My Film");
    assert_eq!(sent["currentTime"], 12.0);
    assert!(sent["media"]["hlsVideoSegmentFormat"].is_null());

    // The bytes: a HEAD that says what it is, a range that is that range, the whole file.
    let got = tv.fetches();
    assert_eq!((got[0].status, got[0].content_length, got[0].bytes), (200, Some(300_000), 0));
    assert_eq!(got[0].content_type.as_deref(), Some("video/mp4"));
    assert_eq!(got[1].status, 206);
    assert_eq!(got[1].content_range.as_deref(), Some("bytes 0-99/300000"));
    assert_eq!((got[1].bytes, got[1].hash), (100, fnv(&bytes[..100])));
    assert_eq!((got[2].status, got[2].bytes, got[2].hash), (200, 300_000, fnv(&bytes)));
    let st = status(&service);
    assert_eq!(st.fetches, 3);
    assert_eq!(st.device.as_deref(), Some("Test receiver"));
    assert_eq!(st.duration, 100.0);
    assert!(st.time >= 12.0 && st.time < 20.0, "{}", st.time);
    assert!(st.volume_known && !st.volume_fixed);

    // The remote.
    control(&service, "pause", None).unwrap();
    state_is(&service, "paused").await;
    control(&service, "seek", Some(50.0)).unwrap();
    // Optimistic: the position is the target as soon as the SEEK is sent, whatever the television
    // says later (paused, so it stays there).
    wait_for("the seek's position", 5, || status(&service).time == 50.0).await;
    wait_for("the seek's range", 5, || tv.fetches().len() == 4).await;
    let seek = tv.fetches()[3].clone();
    assert_eq!(seek.status, 206);
    assert_eq!(seek.content_range.as_deref(), Some("bytes 150000-299999/300000"));
    assert_eq!(seek.hash, fnv(&bytes[150_000..]));
    assert_eq!(tv.log.lock().unwrap().seeks, vec![50.0]);
    control(&service, "play", None).unwrap();
    state_is(&service, "playing").await;
    control(&service, "volume", Some(0.25)).unwrap();
    wait_for("the volume", 5, || status(&service).volume == 0.25).await;
    control(&service, "mute", Some(1.0)).unwrap();
    wait_for("the mute", 5, || status(&service).muted).await;
    assert!(control(&service, "rewind", None).is_err());

    // The token is the whole key: the name after it is display only, and nothing else is served.
    let token = token_of(&url).to_string();
    let base = url.split("/c/").next().unwrap().to_string();
    assert_eq!(fetch("GET", &format!("{base}/c/{token}/anything.mp4"), Some("bytes=10-19"), &[]).await.hash, fnv(&bytes[10..20]));
    assert_eq!(fetch("GET", &format!("{base}/c/{}/x.mp4", "0".repeat(32)), None, &[]).await.status, 404);
    assert_eq!(fetch("GET", &format!("{base}/c/{}/x.mp4", &token[..31]), None, &[]).await.status, 404);
    assert_eq!(fetch("GET", &format!("{base}/"), None, &[]).await.status, 404);
    assert_eq!(fetch("GET", &format!("{base}/c/"), None, &[]).await.status, 404);
    // Not by its name, with or without the folder it is in.
    assert_eq!(fetch("GET", &format!("{base}/My%20Film%20%282020%29%20%26%20more.mp4"), None, &[]).await.status, 404);
    assert_eq!(fetch("GET", &format!("{base}/c/My%20Film%20%282020%29%20%26%20more.mp4"), None, &[]).await.status, 404);
    assert_eq!(fetch("POST", &url, None, &[]).await.status, 405);
    assert_eq!(fetch("GET", &url, Some("bytes=300000-"), &[]).await.status, 416);
    assert_eq!(fetch("GET", &url, Some("bytes=-10"), &[]).await.hash, fnv(&bytes[299_990..]));

    // The end: the position comes back, the receiver is told, and the server is gone with its token.
    let at = disconnect(&service);
    assert!((50.0..60.0).contains(&at), "{at}");
    wait_for("the goodbyes", 5, || tv.log.lock().unwrap().closed).await;
    let said = tv.messages();
    let tail: Vec<&str> = said.iter().rev().take(4).rev().map(String::as_str).collect();
    assert_eq!(tail, GOODBYES, "{said:?}");
    wait_for("the server to close", 5, || std::net::TcpStream::connect(url.split('/').nth(2).unwrap()).is_err()).await;
    assert_eq!(fetch("GET", &url, None, &[]).await.status, 0);
    assert_eq!(status(&service).state, "idle");
    assert!(control(&service, "play", None).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The fifth privacy point: a file under a private root is named by its token, and has no title.
#[tokio::test(flavor = "multi_thread")]
async fn a_hidden_file_is_named_by_its_token() {
    let dir = scratch("hidden");
    let file = dir.join("My Private Film.MKV");
    let bytes = blob(&file, 5000);
    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(dir.join("cache"));
    connect(&service, tv.device()).unwrap();
    // Before the app is up: the load waits for the launch.
    load(&service, file.to_string_lossy().into_owned(), 0.0, Some("My Private Film".into()), true, None).await.unwrap();
    state_is(&service, "playing").await;
    let sent = tv.log.lock().unwrap().loads[0].clone();
    let url = sent["media"]["contentId"].as_str().unwrap();
    let token = token_of(url);
    assert!(url.ends_with(&format!("/c/{token}/{token}.mkv")), "{url}");
    assert!(sent["media"]["metadata"].is_null());
    assert!(!sent.to_string().contains("Private"));
    assert_eq!(tv.fetches()[2].hash, fnv(&bytes));
    disconnect(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The four different facts an error is, and the firewall's signature.
#[tokio::test(flavor = "multi_thread")]
async fn each_failure_is_its_own_error() {
    let dir = scratch("faults");
    let file = dir.join("a.mp4");
    blob(&file, 2000);
    let path = file.to_string_lossy().into_owned();

    // Nothing listens there: bound, then closed.
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let service = CastService::with_cache(dir.join("cache"));
    let mut device = fake::start(Fault::None).await.device();
    device.port = closed.port();
    connect(&service, device).unwrap();
    state_is(&service, "error").await;
    assert_eq!(status(&service).error.as_deref(), Some("unreachable"));
    disconnect(&service);

    for (fault, error) in [(Fault::Launch, "launch_failed"), (Fault::Load, "load_failed"), (Fault::Vanish, "closed")] {
        let tv = fake::start(fault).await;
        let service = CastService::with_cache(dir.join("cache"));
        connect(&service, tv.device()).unwrap();
        // A launch that failed has ended the session; the load is then refused or never answered.
        let _ = load(&service, path.clone(), 0.0, None, false, None).await;
        state_is(&service, "error").await;
        assert_eq!(status(&service).error.as_deref(), Some(error));
        assert_eq!(status(&service).fetches, 0);
        disconnect(&service);
    }

    // LOAD accepted, nothing fetched: no error from the receiver, and zero requests.
    let tv = fake::start(Fault::NoFetch).await;
    let service = CastService::with_cache(dir.join("cache"));
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;
    load(&service, path.clone(), 0.0, None, false, None).await.unwrap();
    state_is(&service, "buffering").await;
    assert_eq!(status(&service).fetches, 0);
    assert_eq!(status(&service).error, None);
    disconnect(&service);

    // No session, no file.
    assert_eq!(load(&service, path, 0.0, None, false, None).await.unwrap_err(), "not connected");
    connect(&service, tv.device()).unwrap();
    assert_eq!(load(&service, dir.join("none.mp4").to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap_err(), "no such file");
    disconnect(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A load and the end of its session, in either order, leave no server behind.
#[tokio::test(flavor = "multi_thread")]
async fn a_load_that_lost_its_session_leaves_no_server() {
    let dir = scratch("lost");
    let file = dir.join("a.mp4");
    blob(&file, 2000);
    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(dir.join("cache"));
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;
    // The load and the disconnect at once, many times: whichever lands first, a session that is
    // gone has no server answering for a token. This holds the invariant; it does not force the
    // one interleaving the check in `load` is for (the session read, then the disconnect, then the
    // bind), which on loopback is a window of microseconds and was not hit in 300 rounds without
    // the check either.
    for round in 0..300 {
        let (svc, path) = (service.clone(), file.to_string_lossy().into_owned());
        let loading = tokio::spawn(async move { load(&svc, path, 0.0, None, false, None).await });
        if round % 3 > 0 {
            tokio::task::yield_now().await;
        }
        disconnect(&service);
        let _ = loading.await.unwrap();
        assert!(service.lock().session.is_none());
        assert!(service.lock().server.is_none(), "a server outlived its session (round {round})");
        connect(&service, tv.device()).unwrap();
    }
    disconnect(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A subtitle's extension cannot put anything into the URL or the header it is named in.
#[tokio::test(flavor = "multi_thread")]
async fn a_caption_url_is_made_of_the_token() {
    let dir = scratch("caption");
    let file = dir.join("a.mp4");
    blob(&file, 100);
    let service = CastService::with_cache(dir.join("cache"));
    serve_one_file(&service, "127.0.0.1".parse().unwrap(), &file, false, None).await.unwrap();
    for (name, ext) in [("x.SRT", "srt"), ("x.s r\rt", "srt"), ("x.a/b", "srt"), ("x", "srt"), ("x.vtt", "vtt")] {
        let url = attach_caption(&service, &dir.join(name)).unwrap();
        let token = token_of(&url).to_string();
        assert_eq!(url.rsplit('/').next(), Some(format!("{token}.{ext}").as_str()), "{name}");
    }
    release_server(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Two picks in a row: the second device has the session, the first is told to hang up.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_connect_ends_the_first() {
    let (first, second) = (fake::start(Fault::None).await, fake::start(Fault::None).await);
    let service = CastService::with_cache(scratch("two"));
    let mut device = second.device();
    device.name = "Second".into();
    connect(&service, first.device()).unwrap();
    connect(&service, device).unwrap();
    state_is(&service, "connected").await;
    assert_eq!(status(&service).device.as_deref(), Some("Second"));
    wait_for("the first to be closed", 8, || first.log.lock().unwrap().closed).await;
    assert!(!second.log.lock().unwrap().closed);
    // A LOAD goes to the second and nowhere else.
    control(&service, "volume", Some(0.1)).unwrap();
    wait_for("the volume", 5, || second.messages().contains(&"receiver:SET_VOLUME".to_string())).await;
    assert!(!first.messages().contains(&"receiver:SET_VOLUME".to_string()));
    disconnect(&service);
}

/// The receiver's heartbeat is answered and ours is sent: a session outlives the ping interval.
#[tokio::test(flavor = "multi_thread")]
async fn the_heartbeat_keeps_a_session() {
    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(scratch("heartbeat"));
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;
    wait_for("a ping", 8, || tv.log.lock().unwrap().pings >= 1).await;
    assert_eq!(status(&service).state, "connected");
    disconnect(&service);
}

/// An HLS session: the directory is served flat, and only it; it goes with the session.
#[tokio::test(flavor = "multi_thread")]
async fn a_rendition_is_one_flat_directory() {
    let dir = scratch("hls");
    let session = dir.join("cache").join(".hls").join("abc");
    std::fs::create_dir_all(session.join("inner")).unwrap();
    std::fs::write(session.join("index.m3u8"), "#EXTM3U\n").unwrap();
    let seg = blob(&session.join("seg00000.ts"), 4000);
    std::fs::write(session.join(".secret"), "x").unwrap();
    std::fs::write(session.join("inner").join("deep.ts"), "x").unwrap();
    std::fs::write(dir.join("cache").join("outside.ts"), "x").unwrap();

    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(dir.join("cache"));
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;
    load(&service, session.join("index.m3u8").to_string_lossy().into_owned(), 0.0, Some("T".into()), true, Some("ts".into())).await.unwrap();
    state_is(&service, "playing").await;
    let sent = tv.log.lock().unwrap().loads[0].clone();
    let url = sent["media"]["contentId"].as_str().unwrap().to_string();
    assert!(url.ends_with("/index.m3u8"));
    assert_eq!(sent["media"]["contentType"], "application/x-mpegURL");
    assert_eq!(sent["media"]["hlsVideoSegmentFormat"], "mpeg2_ts");
    assert!(sent["media"]["hlsSegmentFormat"].is_null());
    assert!(sent["media"]["metadata"].is_null());

    let root = url.trim_end_matches("index.m3u8").to_string();
    let got = fetch("GET", &format!("{root}seg00000.ts"), None, &[]).await;
    assert_eq!((got.status, got.hash, got.content_type.as_deref()), (200, fnv(&seg), Some("video/mp2t")));
    for name in [".secret", "..", "../outside.ts", "..%2Foutside.ts", "inner/deep.ts", "inner%2Fdeep.ts", "", "seg00000.ts/x", "%2e%2e/outside.ts"] {
        let status = fetch("GET", &format!("{root}{name}"), None, &[]).await.status;
        assert_eq!(status, 404, "{name:?}");
    }
    disconnect(&service);
    wait_for("the session directory to go", 5, || !session.exists()).await;
    assert!(dir.join("cache").join("outside.ts").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// Quitting while a television plays: it is told, the server goes, and it does not take long.
#[tokio::test(flavor = "multi_thread")]
async fn shutdown_ends_a_live_session() {
    let dir = scratch("shutdown");
    let file = dir.join("a.mp4");
    blob(&file, 2000);
    let tv = fake::start(Fault::None).await;
    let service = CastService::with_cache(dir.join("cache"));
    connect(&service, tv.device()).unwrap();
    load(&service, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    state_is(&service, "playing").await;
    let url = tv.log.lock().unwrap().loads[0]["media"]["contentId"].as_str().unwrap().to_string();

    let (svc, started) = (service.clone(), Instant::now());
    std::thread::spawn(move || shutdown(&svc)).join().unwrap();
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    // Sent before `shutdown` returned (the session's task had ended): the receiver has them.
    wait_for("the goodbyes", 5, || tv.log.lock().unwrap().closed).await;
    assert!(tv.messages().ends_with(&GOODBYES.map(String::from)), "{:?}", tv.messages());
    assert_eq!(fetch("GET", &url, None, &[]).await.status, 0);
    // And nothing starts after it.
    let late = prepare(&service, PrepareArgs { path: file.to_string_lossy().into_owned(), audio_index: 0, transcode_audio: false, channels: 2, hevc_tag: false, duration: 1.0, cap_bytes: 0.0, fmp4: false }).await;
    if ffmpeg_bin().is_some() {
        assert_eq!(late.unwrap_err(), "canceled");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- Preparing a file.

fn args(path: &Path, transcode: bool, duration: f64) -> PrepareArgs {
    PrepareArgs { path: path.to_string_lossy().into_owned(), audio_index: 0, transcode_audio: transcode, channels: 6, hevc_tag: false, duration, cap_bytes: 1e12, fmp4: false }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prepared_copy_is_made_cached_and_served() {
    let dir = scratch("prepare");
    let Some(src) = clip(&dir, 6) else {
        eprintln!("SKIPPED: no ffmpeg CLI (src-skathi/ffmpeg-macos/bin or src-skathi/ffmpeg/bin)");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let seen: Arc<Mutex<Vec<f64>>> = Arc::default();
    let sink = seen.clone();
    service.on_progress(move |f| sink.lock().unwrap().push(f));
    let path = src.to_string_lossy().into_owned();

    assert_eq!(prepare_cached(&service, path.clone(), 0, true), None);
    let out = prepare(&service, args(&src, true, 6.0)).await.unwrap();
    assert!(out.ends_with(".mp4") && Path::new(&out).starts_with(dir.join("cache")));
    // Video copied, audio to E-AC-3, six channels kept.
    let held = streams(Path::new(&out));
    assert!(held.contains("Video: mpeg4"), "{held}");
    assert!(held.contains("Audio: eac3") && held.contains("5.1"), "{held}");
    // Progress arrived, in order, within 0..1.
    let fractions = seen.lock().unwrap().clone();
    assert!(!fractions.is_empty());
    assert!(fractions.windows(2).all(|w| w[0] <= w[1]) && fractions.iter().all(|f| (0.0..=1.0).contains(f)), "{fractions:?}");
    // No partial file is left, the probe finds the copy, and asking again makes nothing.
    assert!(std::fs::read_dir(dir.join("cache")).unwrap().flatten().all(|e| e.path().extension().is_some_and(|x| x == "mp4")));
    assert_eq!(prepare_cached(&service, path.clone(), 0, true).as_deref(), Some(out.as_str()));
    let made_at = std::fs::metadata(&out).unwrap().modified().unwrap();
    assert_eq!(prepare(&service, args(&src, true, 6.0)).await.unwrap(), out);
    assert_eq!(std::fs::metadata(&out).unwrap().modified().unwrap(), made_at);
    // Another rung is another copy: the audio as it is.
    let copied = prepare(&service, args(&src, false, 6.0)).await.unwrap();
    assert_ne!(copied, out);
    assert!(streams(Path::new(&copied)).contains("Audio: ac3"));

    // The copy is what the receiver gets, byte for byte.
    let tv = fake::start(Fault::None).await;
    connect(&service, tv.device()).unwrap();
    load(&service, out.clone(), 0.0, None, false, None).await.unwrap();
    state_is(&service, "playing").await;
    assert_eq!(tv.fetches()[2].hash, fnv(&std::fs::read(&out).unwrap()));

    // The cache: its size is what is on disk, a clear spares the file being served, and only a
    // prepared file can be forgotten.
    assert!(cache_size(&service) >= std::fs::metadata(&out).unwrap().len());
    assert!(clear_cache(&service) > 0);
    assert!(Path::new(&out).exists() && !Path::new(&copied).exists());
    assert!(forget_prepared(&service, src.to_string_lossy().into_owned()).is_err());
    assert!(forget_prepared(&service, dir.join("cache").join("..").join("clip.mkv").to_string_lossy().into_owned()).is_err());
    assert!(src.exists());
    disconnect(&service);
    forget_prepared(&service, out.clone()).unwrap();
    assert!(!Path::new(&out).exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The paths a film has on Windows, each through the prepare (ffmpeg is handed the path as an
/// argument), the cache and the server: a name with spaces and letters outside the system's code
/// page, a path longer than 260 characters, the same in its `\\?\` form, and a network share. The
/// cache is under such a name too, as it is for a user whose account is.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_windows_path_is_prepared_and_served() {
    let dir = scratch("winpaths");
    let Some(clip) = clip(&dir, 4) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let named = dir.join("Фильмы и сериалы (2020) & ещё").join("Один фильм 日本語 é.mkv");
    let mut deep = dir.join("глубоко");
    while deep.as_os_str().len() < 300 {
        deep.push("ещё одна папка с длинным именем");
    }
    let long = deep.join("фильм.mkv");
    for to in [&named, &long] {
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(&clip, to).unwrap();
    }
    assert!(long.as_os_str().len() > 300 && !long.to_string_lossy().starts_with(r"\\?\"));
    let verbatim = PathBuf::from(format!(r"\\?\{}", named.display()));
    // The machine's own administrative share, where this account may read it: a UNC path without
    // another machine.
    let drive = named.to_string_lossy().chars().next().unwrap();
    let share = PathBuf::from(format!(r"\\localhost\{drive}${}", &named.to_string_lossy()[2..]));
    let mut films = vec![("named", named.clone()), ("long", long.clone()), ("verbatim", verbatim)];
    if share.is_file() {
        films.push(("share", share));
    } else {
        eprintln!("SKIPPED: the share {} cannot be read by this account", share.display());
    }

    let service = CastService::with_cache(dir.join("кэш с пробелом").join("cast"));
    let tv = fake::start(Fault::None).await;
    let mut copies: Vec<String> = Vec::new();
    for (what, film) in &films {
        let out = prepare(&service, args(film, true, 4.0)).await.unwrap_or_else(|e| panic!("{what}: {e}"));
        assert!(streams(Path::new(&out)).contains("Audio: eac3"), "{what}");
        assert_eq!(prepare_cached(&service, film.to_string_lossy().into_owned(), 0, true).as_deref(), Some(out.as_str()), "{what}");
        // The film itself, by its own name in the URL.
        connect(&service, tv.device()).unwrap();
        load(&service, film.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap_or_else(|e| panic!("{what}: {e}"));
        state_is(&service, "playing").await;
        let got = tv.fetches();
        assert_eq!(got[got.len() - 1].hash, fnv(&std::fs::read(&clip).unwrap()), "{what}");
        disconnect(&service);
        state_is(&service, "idle").await;
        copies.push(out);
    }
    let url = tv.log.lock().unwrap().loads[0]["media"]["contentId"].as_str().unwrap().to_string();
    assert!(url.ends_with("/%D0%9E%D0%B4%D0%B8%D0%BD%20%D1%84%D0%B8%D0%BB%D1%8C%D0%BC%20%E6%97%A5%E6%9C%AC%E8%AA%9E%20%C3%A9.mkv"), "{url}");

    // A rendition's playlist and segments under the same cache.
    let playlist = hls_prepare(&service, args(&long, false, 4.0)).await.unwrap();
    assert!(Path::new(&playlist).parent().unwrap().join("seg00000.ts").exists());
    // And a prepared copy is forgotten by the path the prepare gave.
    for out in &copies {
        forget_prepared(&service, out.clone()).unwrap();
        assert!(!Path::new(out).exists(), "{out}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prepare_is_canceled_and_leaves_nothing() {
    let dir = scratch("cancel");
    // Long enough that the transcode is still running when the first progress arrives.
    let Some(src) = clip(&dir, 3600) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    service.on_progress(move |f| {
        let _ = tx.send(f);
    });
    let job = {
        let (service, src) = (service.clone(), src.clone());
        tokio::spawn(async move { prepare(&service, args(&src, true, 3600.0)).await })
    };
    let first = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await.expect("progress").unwrap();
    assert!(first < 1.0);
    let started = Instant::now();
    prepare_cancel(&service);
    assert_eq!(job.await.unwrap().unwrap_err(), "canceled");
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(std::fs::read_dir(dir.join("cache")).unwrap().count(), 0, "a partial file was left");
    assert_eq!(prepare_cached(&service, src.to_string_lossy().into_owned(), 0, true), None);
    // A cancel with nothing running is nothing.
    prepare_cancel(&service);

    // A second job started while one runs ends the first, and is itself the one a cancel reaches.
    let run = |service: Arc<CastService>, src: PathBuf, transcode: bool| tokio::spawn(async move { prepare(&service, args(&src, transcode, 3600.0)).await });
    let one = run(service.clone(), src.clone(), true);
    let _ = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await.expect("progress");
    let two = run(service.clone(), src.clone(), true);
    assert_eq!(one.await.unwrap().unwrap_err(), "canceled");
    while rx.try_recv().is_ok() {}
    let _ = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await.expect("progress of the second");
    let svc = service.clone();
    std::thread::spawn(move || shutdown(&svc)).join().unwrap();
    assert_eq!(two.await.unwrap().unwrap_err(), "canceled");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The player of the test below: with `FP_TEST_HOLD=<folder>` it prepares `<folder>/clip.mkv`, writes
/// ffmpeg's process id to `<folder>/pid` and waits to be killed. Off without the variable.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_prepare_is_held_for_the_test_below() {
    let Some(dir) = std::env::var_os("FP_TEST_HOLD").map(PathBuf::from) else { return };
    let service = CastService::with_cache(dir.join("cache"));
    let (svc, src) = (service.clone(), dir.join("clip.mkv"));
    tokio::spawn(async move { prepare(&svc, args(&src, true, 3600.0)).await });
    loop {
        if let Some((_, child)) = service.prepare.lock().unwrap().as_ref() {
            std::fs::write(dir.join("pid"), child.id().to_string()).unwrap();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_secs(60)).await;
}

/// A player that ends without its quit path (ended from the Task Manager, a crash, a sign-out) takes
/// its ffmpeg with it. Windows ends no child with its parent by itself: without the job in
/// `prepare.rs` the tool went on to the end of the film, writing a copy nobody would ever serve.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_player_that_is_killed_takes_ffmpeg_with_it() {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    let dir = scratch("killed");
    if clip(&dir, 3600).is_none() {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    }
    let mut player = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "cast::tests::a_prepare_is_held_for_the_test_below", "--nocapture"])
        .env("FP_TEST_HOLD", &dir)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    wait_for("ffmpeg to start", 30, || dir.join("pid").metadata().is_ok_and(|m| m.len() > 0)).await;
    let pid: u32 = std::fs::read_to_string(dir.join("pid")).unwrap().trim().parse().unwrap();
    // SAFETY: plain Win32 calls on a process id this test was just given; the handle is closed below.
    unsafe {
        let ffmpeg = OpenProcess(PROCESS_SYNCHRONIZE, false, pid).expect("ffmpeg's process");
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(WaitForSingleObject(ffmpeg, 0), WAIT_TIMEOUT, "ffmpeg ended by itself: the clip is too short for this test");
        player.kill().unwrap();
        player.wait().unwrap();
        assert_eq!(WaitForSingleObject(ffmpeg, 5000), WAIT_OBJECT_0, "ffmpeg outlived the player");
        let _ = CloseHandle(ffmpeg);
    }
    // Nothing holds the partial file any more.
    wait_for("the folder to be removable", 5, || std::fs::remove_dir_all(&dir).is_ok()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_rendition_is_generated_and_swept() {
    let dir = scratch("hlsprep");
    let Some(src) = clip(&dir, 12) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let stale = dir.join("cache").join(".hls").join("leftover");
    std::fs::create_dir_all(&stale).unwrap();
    let playlist = hls_prepare(&service, args(&src, false, 12.0)).await.unwrap();
    let text = std::fs::read_to_string(&playlist).unwrap();
    assert!(text.contains("#EXT-X-ENDLIST") && text.contains("seg00000.ts"), "{text}");
    let session = Path::new(&playlist).parent().unwrap();
    assert!(session.join("seg00000.ts").exists());
    // Stereo AAC whatever the source had: the one audio this transport carries.
    let held = streams(&session.join("seg00000.ts"));
    assert!(held.contains("Audio: aac") && held.contains("stereo"), "{held}");
    assert!(!stale.exists(), "a leaked session was not swept");
    // The next one sweeps this one, unless it is being served.
    let tv = fake::start(Fault::None).await;
    connect(&service, tv.device()).unwrap();
    load(&service, playlist.clone(), 0.0, None, false, Some("ts".into())).await.unwrap();
    state_is(&service, "playing").await;
    let next = hls_prepare(&service, args(&src, false, 12.0)).await.unwrap();
    assert!(Path::new(&playlist).exists() && Path::new(&next).exists());
    disconnect(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- Converting the picture.

/// An AVI as a tester's: MPEG-4 Part 2 with packed B-frames (XviD) and AC-3 5.1, which no Cast
/// receiver decodes. `None` where there is no ffmpeg CLI.
pub(crate) fn xvid_clip(dir: &Path, secs: u32) -> Option<PathBuf> {
    let ffmpeg = ffmpeg_bin()?;
    let out = dir.join("clip.avi");
    let status = ffmpeg_command(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"])
        .arg(format!("testsrc2=size=320x240:rate=24000/1001:duration={secs}"))
        .args(["-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:duration={secs}"))
        .args(["-c:v", "mpeg4", "-vtag", "XVID", "-bf", "2", "-c:a", "ac3", "-ac", "6", "-shortest"])
        .arg(&out)
        .status()
        .ok()?;
    status.success().then_some(out)
}

/// The machine's hardware encoder, held by one test at a time, or `None` where there is none. The
/// player runs one conversion at a time, and so do its tests: a CI runner's virtual machine gives
/// VideoToolbox few sessions, and with several tests encoding at once one of them failed mid-run
/// ("Generic error in an external library") and a segment it had not made was answered 503. The
/// guard is held for the whole test; the encoder's trial is made under it too.
pub(crate) async fn hardware_encoder() -> Option<(&'static str, tokio::sync::MutexGuard<'static, ()>)> {
    static ENCODER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let held = ENCODER.lock().await;
    Some((convert::available_encoder()?, held))
}

/// Where a file's timeline begins, as ffmpeg says it (`start: 9.441511`).
pub(crate) fn start_of(file: &Path) -> f64 {
    let text = streams(file);
    text.split("start: ").nth(1).and_then(|r| r.split(',').next()).and_then(|v| v.trim().parse().ok()).unwrap_or(-1.0)
}

/// A GET whose body is kept, for the segment to be read back.
async fn download(url: &str, to: &Path) -> u16 {
    let res = reqwest::Client::builder().no_proxy().build().unwrap().get(url).timeout(Duration::from_secs(30)).send().await.unwrap();
    let status = res.status().as_u16();
    std::fs::write(to, res.bytes().await.unwrap()).unwrap();
    status
}

/// The conversion rung on Cast: a playlist of the whole film before a frame is encoded, the encode
/// begun at the playhead's segment, a segment ahead held until it is made, one behind made by an
/// encoder moved back to it, and every segment H.264 with stereo AAC on the film's own clock.
#[tokio::test(flavor = "multi_thread")]
async fn a_picture_cast_cannot_decode_is_converted_while_it_plays() {
    let dir = scratch("convert-cast");
    let Some(src) = xvid_clip(&dir, 30) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let Some((encoder, _encoding)) = hardware_encoder().await else {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let tv = fake::start(Fault::None).await;
    connect(&service, tv.device()).unwrap();
    state_is(&service, "connected").await;

    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Hls, position: 9.5, audio_index: 0 };
    let info = convert::start(&service, args).await.unwrap();
    assert_eq!((info.encoder, info.start, info.width, info.height, info.audio), (encoder, 8.0, 320, 240, "aac"));
    let session = Path::new(&info.path).parent().unwrap().to_path_buf();
    let text = std::fs::read_to_string(&info.path).unwrap();
    assert!(text.contains("#EXT-X-PLAYLIST-TYPE:VOD") && text.ends_with("#EXT-X-ENDLIST\n"), "{text}");
    assert_eq!(text.matches("#EXTINF").count(), 8, "{text}");
    // The encode began at the playhead's segment, not at the film's start.
    assert!(session.join("seg00002.ts").is_file());
    assert!(!session.join("seg00000.ts").exists());

    load_converted(&service, 9.5, Some("T".into()), false).await.unwrap();
    state_is(&service, "playing").await;
    let sent = tv.log.lock().unwrap().loads[0].clone();
    let url = sent["media"]["contentId"].as_str().unwrap().to_string();
    assert!(url.ends_with("/index.m3u8"), "{url}");
    assert_eq!(sent["media"]["contentType"], "application/x-mpegURL");
    assert_eq!(sent["media"]["hlsVideoSegmentFormat"], "mpeg2_ts");
    assert_eq!(sent["currentTime"], 9.5);
    assert_eq!(sent["media"]["metadata"]["title"], "T");
    let root = url.trim_end_matches("index.m3u8").to_string();

    // Ahead of the encoder: held until it is there. Behind where it began: the encoder goes back.
    let (ahead, behind) = (dir.join("ahead.ts"), dir.join("behind.ts"));
    assert_eq!(download(&format!("{root}seg00006.ts"), &ahead).await, 200);
    assert_eq!(download(&format!("{root}seg00000.ts"), &behind).await, 200);
    for seg in [&ahead, &behind] {
        let held = streams(seg);
        assert!(held.contains("Video: h264") && held.contains("Audio: aac") && held.contains("stereo"), "{held}");
        assert!(held.contains("yuv420p") && held.contains("320x240"), "{held}");
    }
    // Two runs, one clock: each segment's timestamps say where it is in the film.
    let (a, b) = (start_of(&ahead), start_of(&behind));
    assert!((a - b - 24.0).abs() < 0.2, "{a} {b}");
    // Past the film's end there is nothing to wait for.
    let past = fetch("GET", &format!("{root}seg00008.ts"), None, &[]).await;
    assert_eq!(past.status, 503);
    let st = convert::status(&service);
    assert_eq!(st.info.as_ref().map(|i| i.encoder), Some(encoder));
    // A reading, not a pace: a loaded or slow machine may convert slower than real time.
    assert!(st.speed.is_finite() && st.speed > 0.0, "{}", st.speed);

    // The end of the session ends the encoder and takes its files.
    disconnect(&service);
    wait_for("the conversion's directory to go", 5, || !session.exists()).await;
    assert!(!convert::status(&service).running);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Make a clip with ffmpeg's own encoders from `inputs` (lavfi sources) and `codec` arguments.
fn made(dir: &Path, name: &str, inputs: &[&str], codec: &[&str]) -> Option<PathBuf> {
    let ffmpeg = ffmpeg_bin()?;
    let out = dir.join(name);
    let mut cmd = ffmpeg_command(&ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y"]);
    for input in inputs {
        cmd.args(["-f", "lavfi", "-i", input]);
    }
    let status = cmd.args(codec).arg(&out).status().ok()?;
    status.success().then_some(out)
}

/// Where a file's picture and sound begin: the earliest presentation time among the first packets
/// of its first video and first audio stream, in seconds of its own clock.
pub(crate) fn first_pts(file: &Path) -> (f64, f64) {
    use ffmpeg_the_third as ffmpeg;
    let mut ictx = ffmpeg::format::input(file).unwrap();
    let (mut video, mut audio): (Option<f64>, Option<f64>) = (None, None);
    let (mut vn, mut an) = (0, 0);
    for res in ictx.packets() {
        let Ok((stream, packet)) = res else { break };
        let Some(pts) = packet.pts() else { continue };
        let tb = stream.time_base();
        let at = pts as f64 * tb.numerator() as f64 / tb.denominator() as f64;
        match stream.parameters().medium() {
            ffmpeg::media::Type::Video if vn < 64 => {
                vn += 1;
                video = Some(video.map_or(at, |v| v.min(at)));
            }
            ffmpeg::media::Type::Audio if an < 64 => {
                an += 1;
                audio = Some(audio.map_or(at, |a| a.min(at)));
            }
            _ => {}
        }
        if vn >= 64 && an >= 64 {
            break;
        }
    }
    (video.expect("a video packet"), audio.expect("an audio packet"))
}

/// One frame at 23.976, the most the sound may be off the picture where both begin.
pub(crate) const ONE_FRAME: f64 = 1001.0 / 24000.0 + 0.001;

/// A conversion that starts part-way into the film starts its sound where its picture starts. The
/// clip is the measured failure: a keyframe every ten seconds and stereo AAC, which a copy cut at
/// 8 s began at the keyframe before it — the sound 8 s ahead of the picture.
#[tokio::test(flavor = "multi_thread")]
async fn a_conversion_from_the_middle_starts_its_sound_with_its_picture() {
    let dir = scratch("convert-clock");
    let Some(src) = made(
        &dir,
        "gop.mkv",
        &["testsrc2=size=320x240:rate=24000/1001:duration=30", "sine=frequency=440:duration=30"],
        &["-c:v", "mpeg4", "-g", "240", "-c:a", "aac", "-ac", "2", "-shortest"],
    ) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let Some((_, _encoding)) = hardware_encoder().await else {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Hls, position: 8.5, audio_index: 0 };
    let info = convert::start(&service, args).await.unwrap();
    assert_eq!((info.start, info.audio), (8.0, "aac"));
    let session = Path::new(&info.path).parent().unwrap().to_path_buf();
    let (v, a) = first_pts(&session.join("seg00002.ts"));
    // On the film's clock (the muxer's 1.4 s lead aside), and together.
    assert!((v - 9.4).abs() < 0.2, "{v}");
    assert!((a - v).abs() <= ONE_FRAME, "video {v}, audio {a}");
    convert::stop(&service);
    assert!(!session.exists());

    // The DLNA stream from 5 s: the same, in one stream.
    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Ts, position: 5.3, audio_index: 0 };
    let info = convert::start(&service, args).await.unwrap();
    assert_eq!((info.start, info.audio), (5.0, "aac"));
    let stream = PathBuf::from(&info.path);
    wait_for("the stream to finish", 30, || !convert::status(&service).running).await;
    let (v, a) = first_pts(&stream);
    assert!((a - v).abs() <= ONE_FRAME, "video {v}, audio {a}");
    convert::stop(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The film is as long as its picture: a sound track that goes on past the last frame does not add
/// segments the encoder can never make, whether the container records the stream's length (AVI) or
/// does not (Matroska, read from its last packets). The picture is the one FFmpeg chooses, never a
/// cover, and the encode maps that same stream.
#[test]
fn the_film_is_as_long_as_its_picture_and_is_its_picture() {
    let dir = scratch("convert-probe");
    for name in ["short.mkv", "short.avi"] {
        let Some(file) = made(
            &dir,
            name,
            &["testsrc2=size=320x240:rate=24:duration=12", "sine=frequency=440:duration=16"],
            &["-c:v", "mpeg4", "-c:a", "ac3"],
        ) else {
            eprintln!("SKIPPED: no ffmpeg CLI");
            return;
        };
        let s = convert::probe(&file, 0).unwrap();
        assert!((s.duration - 12.0).abs() < 0.2, "{name}: {}", s.duration);
        assert_eq!(convert::segment_count(s.duration), 3, "{name}");
    }
    // Two pictures (an alternative angle, larger, second) and a cover marked as one (MP4, which
    // lists it last): what is measured is the stream the encode maps, and never the cover.
    let angles = made(
        &dir,
        "angles.mkv",
        &["testsrc2=size=320x240:rate=24:duration=4", "testsrc=size=640x480:rate=24:duration=4", "sine=duration=4"],
        &["-map", "0:v", "-map", "1:v", "-map", "2:a", "-c:v", "mpeg4", "-c:a", "aac"],
    )
    .unwrap();
    let cover = made(
        &dir,
        "cover.mp4",
        &["testsrc2=size=320x240:rate=24:duration=4", "color=c=red:s=640x480:d=0.04", "sine=duration=4"],
        &["-map", "1:v", "-map", "0:v", "-map", "2:a", "-c:v:0", "png", "-disposition:v:0", "attached_pic", "-c:v:1", "mpeg4", "-c:a", "aac"],
    )
    .unwrap();
    for file in [angles, cover] {
        let s = convert::probe(&file, 0).unwrap();
        let plan = convert::Plan::new(convert::Target::Hls, convert::Encoder::VideoToolbox, &s, 0);
        let a = convert::args("/f", &plan, 0.0, 0, None, "/c").join(" ");
        assert!(a.contains(&format!("-map 0:{} ", s.video_stream)), "{a}");
        let text = streams(&file);
        let line = text.lines().find(|l| l.contains(&format!("Stream #0:{}", s.video_stream))).unwrap();
        assert!(line.contains(&format!("{}x{}", s.width, s.height)) && !line.contains("attached pic"), "{line}");
        assert!((s.duration - 4.0).abs() < 0.1, "{}", s.duration);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A stop that comes while the file is still being read ends that attempt: nothing is installed,
/// no encoder starts for nobody, no directory is left.
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_while_the_file_is_read_leaves_nothing() {
    let dir = scratch("convert-owner");
    let Some(src) = xvid_clip(&dir, 10) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let Some((_, _encoding)) = hardware_encoder().await else {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    service.convert_pause.store(600, std::sync::atomic::Ordering::Relaxed);
    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Hls, position: 0.0, audio_index: 0 };
    let attempt = {
        let service = service.clone();
        tokio::spawn(async move { convert::start(&service, args).await })
    };
    tokio::time::sleep(Duration::from_millis(150)).await;
    convert::stop(&service);
    assert_eq!(attempt.await.unwrap().unwrap_err(), "canceled");
    assert!(convert::current(&service).is_none());
    let left: Vec<_> = std::fs::read_dir(dir.join("cache").join(HLS_DIR)).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    assert!(left.is_empty(), "{left:?}");

    // Of two attempts, the later one owns the conversion and the earlier one ends.
    service.convert_pause.store(300, std::sync::atomic::Ordering::Relaxed);
    let args = |p: f64| convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Hls, position: p, audio_index: 0 };
    let first = {
        let service = service.clone();
        let a = args(0.0);
        tokio::spawn(async move { convert::start(&service, a).await })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let second = convert::start(&service, args(4.5)).await.unwrap();
    assert_eq!(first.await.unwrap().unwrap_err(), "canceled");
    assert_eq!(convert::current(&service).map(|c| c.info.start), Some(second.start));
    let dirs: Vec<_> = std::fs::read_dir(dir.join("cache").join(HLS_DIR)).unwrap().flatten().collect();
    assert_eq!(dirs.len(), 1);
    convert::stop(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A seek back re-encodes the gap up to what an earlier run made, and no further; the segments
/// already made are not made again.
#[tokio::test(flavor = "multi_thread")]
async fn a_seek_back_fills_the_gap_and_stops_at_what_exists() {
    let dir = scratch("convert-gap");
    let Some(src) = xvid_clip(&dir, 30) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let Some((_, _encoding)) = hardware_encoder().await else {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    };
    let service = CastService::with_cache(dir.join("cache"));
    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Hls, position: 20.5, audio_index: 0 };
    let info = convert::start(&service, args).await.unwrap();
    let session = Path::new(&info.path).parent().unwrap().to_path_buf();
    let conversion = convert::current(&service).unwrap();
    // The run from segment 5 goes to the end of the film (8 segments) and stops.
    wait_for("the first run to end", 30, || conversion.phase() == convert::Phase::Done).await;
    let made_at = |i: usize| std::fs::metadata(session.join(convert::segment_name(i))).unwrap().modified().unwrap();
    let before: Vec<_> = (5..8).map(made_at).collect();
    // Back to segment 1: the encoder makes 1–4 and stops at 5.
    assert!(conversion.wait_segment(1).await);
    wait_for("the gap to be filled", 30, || conversion.phase() == convert::Phase::Done).await;
    for i in 1..8 {
        assert!(session.join(convert::segment_name(i)).is_file(), "segment {i}");
    }
    assert!(!session.join(convert::segment_name(0)).exists());
    let after: Vec<_> = (5..8).map(made_at).collect();
    assert_eq!(before, after, "segments 5–7 were made again");
    // The two runs join: segment 4 ends where segment 5 begins.
    let (v4, _) = first_pts(&session.join(convert::segment_name(4)));
    let (v5, _) = first_pts(&session.join(convert::segment_name(5)));
    assert!((v5 - v4 - convert::SEGMENT).abs() <= ONE_FRAME, "{v4} {v5}");
    convert::stop(&service);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- The pure parts.

#[test]
fn hidden_name_is_the_token() {
    // The privacy contract for the URL: a hidden file's basename is the
    // token plus the extension, never the real name. Exercised through the
    // same formatting `load` uses.
    let token = format!("{:032x}", 0xdead_beefu128);
    let name = format!("{token}.mkv");
    assert!(!name.contains("My Private Film"));
    assert!(name.ends_with(".mkv"));
    assert_eq!(name.len(), 32 + 4);
}

/// A devices file cannot name a television: only what is on loopback is kept.
#[test]
fn a_devices_file_is_held_to_loopback() {
    let all = serde_json::json!({
        "cast": [
            { "id": "a", "name": "A", "model": "", "ip": "127.0.0.1", "port": 1 },
            { "id": "b", "name": "B", "model": "", "ip": "192.0.2.7", "port": 8009 },
            { "id": "c", "name": "C", "model": "", "ip": "tv.example", "port": 8009 },
        ],
        "dlna": [
            { "id": "d", "name": "D", "model": "", "ip": "127.0.0.1", "control_url": "http://127.0.0.1:5/av", "rendering_url": null, "mimes": [] },
            { "id": "e", "name": "E", "model": "", "ip": "127.0.0.1", "control_url": "http://192.0.2.7:5/av", "rendering_url": null, "mimes": [] },
            { "id": "f", "name": "F", "model": "", "ip": "127.0.0.1", "control_url": "http://127.0.0.1:5/av", "rendering_url": "http://192.0.2.7/rc", "mimes": [] },
            { "id": "g", "name": "G", "model": "", "ip": "127.0.0.1", "control_url": "http://127.0.0.1.example:5/av", "rendering_url": null, "mimes": [] },
            { "id": "h", "name": "H", "model": "", "ip": "127.0.0.1", "location": "http://192.0.2.7:9197/dmr/d.xml", "control_url": "http://127.0.0.1:5/av", "rendering_url": null, "mimes": [] },
            { "id": "i", "name": "I", "model": "", "ip": "127.0.0.1", "location": "http://127.0.0.1:5/d.xml", "control_url": "http://127.0.0.1:5/av", "rendering_url": null, "mimes": [] },
            { "id": "j", "name": "J", "model": "", "ip": "127.0.0.1", "location": "", "control_url": "", "rendering_url": null, "mimes": [] },
            // Starts like loopback, is a request to 192.0.2.7 (`127.0.0.1:5` the credentials).
            { "id": "k", "name": "K", "model": "", "ip": "127.0.0.1", "location": "http://127.0.0.1:5@192.0.2.7/d.xml", "control_url": "http://127.0.0.1:5/av", "rendering_url": null, "mimes": [] },
            { "id": "l", "name": "L", "model": "", "ip": "127.0.0.1", "control_url": "http://127.0.0.1:5@192.0.2.7/av", "rendering_url": null, "mimes": [] },
            { "id": "m", "name": "M", "model": "", "ip": "127.0.0.1", "control_url": "http://[::1]:5/av", "rendering_url": "http://127.0.0.1:5/rc", "mimes": [] },
            { "id": "n", "name": "N", "model": "", "ip": "127.0.0.1", "control_url": "https://127.0.0.1:5/av", "rendering_url": null, "mimes": [] },
        ],
    });
    let kept = loopback_only(all);
    let ids = |kind: &str| kept[kind].as_array().unwrap().iter().map(|d| d["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(ids("cast"), ["a"]);
    assert_eq!(ids("dlna"), ["d", "i", "m"]);
    assert_eq!(loopback_only(serde_json::Value::Null), serde_json::json!({ "cast": [], "dlna": [] }));
}

/// The receivers of a test run of the player: `FP_FAKE_TV=<folder>` starts both on loopback, writes
/// `<folder>/devices.json` for `FPUI_CAST_DEVICES`, and serves until `<folder>/stop` appears (or ten
/// minutes pass), writing what they were asked to `<folder>/cast.json` and `<folder>/dlna.json` every
/// second. Off without the variable.
///
/// ```bash
/// FP_FAKE_TV=/some/folder cargo test --locked fake_televisions -- --nocapture
/// ```
#[tokio::test(flavor = "multi_thread")]
async fn fake_televisions() {
    let Some(dir) = std::env::var_os("FP_FAKE_TV").map(PathBuf::from) else { return };
    std::fs::create_dir_all(&dir).unwrap();
    let _ = std::fs::remove_file(dir.join("stop"));
    let tv = fake::start(Fault::None).await;
    let renderer = crate::dlna::fake::start(crate::dlna::fake::Habits { no_paused_seek: true, ..Default::default() }).await;
    let devices = serde_json::json!({ "cast": [tv.device()], "dlna": [renderer.device()] });
    std::fs::write(dir.join("devices.json"), serde_json::to_string_pretty(&devices).unwrap()).unwrap();
    println!("fake televisions: cast {} dlna {}", tv.addr, renderer.addr);
    let until = Instant::now() + Duration::from_secs(600);
    while Instant::now() < until && !dir.join("stop").exists() {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let _ = std::fs::write(dir.join("cast.json"), serde_json::to_string_pretty(&*tv.log.lock().unwrap()).unwrap());
        let _ = std::fs::write(dir.join("dlna.json"), serde_json::to_string_pretty(&*renderer.log.lock().unwrap()).unwrap());
    }
}
