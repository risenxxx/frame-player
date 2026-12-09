//! DLNA end to end, on loopback: the shipping functions of this module against the renderer in
//! `fake.rs`, which fetches what it is given and has the measured television's habits on request.
use std::sync::Arc;
use std::time::Duration;

use super::fake::{self, Habits};
use super::*;
use crate::cast::fake::fnv;
use crate::cast::tests::{blob, scratch, wait_for};
use crate::cast::CastService;

async fn state_is(service: &Arc<DlnaService>, cast: &Arc<CastService>, want: &str) {
    wait_for(&format!("state {want}"), 10, || status(service, cast).state == want).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_serves_the_file_and_is_controlled() {
    let dir = scratch("dlna-session");
    // Windows has no `<` or `>` in a file's name: there the name's part of the check is the `&` alone,
    // and the title, which is not a file's name, still carries all three.
    let (name, in_the_url) = if cfg!(windows) {
        ("Tom & Jerry (1).mp4", "/Tom%20%26%20Jerry%20%281%29.mp4")
    } else {
        ("Tom & Jerry <1>.mp4", "/Tom%20%26%20Jerry%20%3C1%3E.mp4")
    };
    let file = dir.join(name);
    let bytes = blob(&file, 200_000);
    let sub = dir.join("Tom & Jerry.srt");
    std::fs::write(&sub, "1\n00:00:01,000 --> 00:00:02,000\nHello\n").unwrap();
    // The measured television: it refuses a seek while paused and the first Play of a load.
    let tv = fake::start(Habits { no_paused_seek: true, play_refusals: 1, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));

    assert_eq!(status(&service, &cast).state, "idle");
    connect(&service, tv.device()).unwrap();
    let sent = load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, Some("Tom & Jerry <1>".into()), false, Some(sub.to_string_lossy().into_owned()))
        .await
        .unwrap();
    // The type it went as, which the issue report records.
    assert_eq!(sent, "video/mp4");
    // A refused Play is not a failed load: the renderer was already starting.
    assert_eq!(tv.actions()[..4], ["Stop", "SetAVTransportURI", "Play", "GetTransportInfo"]);
    state_is(&service, &cast, "playing").await;

    // The URI and its metadata: seekable by the DIDL, the title escaped for both documents.
    let (uri, didl) = {
        let log = tv.log.lock().unwrap();
        (log.uris[0].clone(), log.didl[0].clone())
    };
    assert!(uri.starts_with("http://127.0.0.1:"), "{uri}");
    assert!(uri.ends_with(in_the_url), "{uri}");
    assert!(didl.contains("<dc:title>Tom &amp; Jerry &lt;1&gt;</dc:title>"), "{didl}");
    assert!(didl.contains("http-get:*:video/mp4:DLNA.ORG_OP=01"), "{didl}");
    assert!(didl.contains(r#"size="200000""#), "{didl}");
    // The subtitle beside it: both ways in the metadata, by its own token, never by its name.
    assert!(didl.contains(r#"<res protocolInfo="http-get:*:text/srt:*">"#) && didl.contains("sec:CaptionInfoEx"), "{didl}");
    assert!(!didl.contains("Jerry.srt"));

    let (got, captions, header) = {
        let log = tv.log.lock().unwrap();
        (log.fetches.clone(), log.captions.clone(), log.caption_header.clone())
    };
    assert_eq!((got[0].status, got[0].content_length), (200, Some(200_000)));
    assert_eq!(got[1].content_range.as_deref(), Some("bytes 0-99/200000"));
    assert_eq!(got[1].hash, fnv(&bytes[..100]));
    assert_eq!((got[2].status, got[2].hash), (200, fnv(&bytes)));
    assert_eq!((captions[0].status, captions[0].content_type.as_deref()), (200, Some("text/srt")));
    assert_eq!(captions[0].hash, fnv(&std::fs::read(&sub).unwrap()));
    let header = header.expect("CaptionInfo.sec for a request that asked");
    assert!(header.ends_with(".srt") && !header.contains("Jerry"), "{header}");
    assert!(status(&service, &cast).fetches >= 3);
    wait_for("the volume", 5, || status(&service, &cast).volume_known).await;
    assert_eq!(status(&service, &cast).volume, 0.3);

    // Pause holds against the poll; a seek while paused is resume, seek, pause.
    control(&service, "pause".into(), None).await.unwrap();
    assert_eq!(status(&service, &cast).state, "paused");
    let before = tv.actions().len();
    control(&service, "seek".into(), Some(0.0)).await.unwrap();
    let said: Vec<String> = tv.actions()[before..].iter().filter(|a| !a.starts_with("Get")).cloned().collect();
    assert_eq!(said, ["Play", "Seek REL_TIME 0:00:00", "Pause"]);
    assert_eq!(status(&service, &cast).state, "paused");
    control(&service, "play".into(), None).await.unwrap();
    state_is(&service, &cast, "playing").await;
    control(&service, "volume".into(), Some(0.5)).await.unwrap();
    assert!(tv.actions().contains(&"SetVolume 50".to_string()));
    assert!(control(&service, "rewind".into(), None).await.is_err());

    // The end: the renderer is stopped and the server is gone with its token.
    disconnect(&service, &cast).await.unwrap();
    assert_eq!(tv.actions().last().map(String::as_str), Some("Stop"));
    assert_eq!(crate::cast::fake::fetch("GET", &uri, None, &[]).await.status, 0);
    assert_eq!(status(&service, &cast).state, "idle");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The sixth privacy point: a hidden file goes by its token and has no title of its own.
#[tokio::test(flavor = "multi_thread")]
async fn a_hidden_file_is_named_by_its_token() {
    let dir = scratch("dlna-hidden");
    let file = dir.join("My Private Film.mkv");
    blob(&file, 3000);
    let tv = fake::start(Habits::default()).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, Some("My Private Film".into()), true, None).await.unwrap();
    let (uri, didl) = {
        let log = tv.log.lock().unwrap();
        (log.uris[0].clone(), log.didl[0].clone())
    };
    assert!(!uri.contains("Private") && !didl.contains("Private"), "{uri} {didl}");
    assert!(didl.contains("<dc:title>Frame Player 2</dc:title>"));
    // The spelling is the renderer's own: it lists `video/x-mkv`, not ours.
    assert!(didl.contains("http-get:*:video/x-mkv:"), "{didl}");
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_seek_learns_the_unit_and_moves_the_range() {
    let dir = scratch("dlna-seek");
    let Some(src) = crate::cast::tests::clip(&dir, 20) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let bytes = std::fs::read(&src).unwrap();
    let tv = fake::start(Habits { abs_time_only: true, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    load(&service, &cast, src.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    state_is(&service, &cast, "playing").await;
    // The duration was read from the container and declared.
    assert!(tv.log.lock().unwrap().didl[0].contains(r#"duration="0:00:20"#), "{}", tv.log.lock().unwrap().didl[0]);

    control(&service, "seek".into(), Some(10.0)).await.unwrap();
    control(&service, "seek".into(), Some(15.0)).await.unwrap();
    let seeks: Vec<String> = tv.actions().into_iter().filter(|a| a.starts_with("Seek")).collect();
    // The ladder is walked once, and what worked is remembered.
    assert_eq!(seeks, ["Seek REL_TIME 0:00:10", "Seek ABS_TIME 0:00:10", "Seek ABS_TIME 0:00:15"]);
    let got = tv.log.lock().unwrap().fetches.clone();
    // The range starts where ten seconds of twenty are, and is that part of the file.
    let from: usize = got[3].range.as_deref().and_then(|r| r.strip_prefix("bytes=")?.strip_suffix('-')?.parse().ok()).expect("a range");
    assert!(from.abs_diff(bytes.len() / 2) < bytes.len() / 100, "{from} of {}", bytes.len());
    assert_eq!((got[3].status, got[3].hash), (206, fnv(&bytes[from..])));
    let at = status(&service, &cast).time;
    assert!((15.0..17.0).contains(&at), "{at}");
    assert!((15.0..17.0).contains(&disconnect(&service, &cast).await.unwrap()));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn refusals_are_errors_and_a_url_needs_no_file() {
    let dir = scratch("dlna-refusals");
    let file = dir.join("a.mp4");
    blob(&file, 1000);
    let cast = CastService::with_cache(dir.join("cache"));

    // The renderer refuses the URI: the load fails with its code, and says so in the state.
    let tv = fake::start(Habits { refuse_uri: true, ..Default::default() }).await;
    let service = Arc::new(DlnaService::default());
    assert_eq!(load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap_err(), "not connected");
    connect(&service, tv.device()).unwrap();
    let refused = load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap_err();
    assert!(refused.contains("714"), "{refused}");
    // Said as a refusal, with what it was offered: the page falls back on it as on a failed start.
    assert!(refused.starts_with("refused:set_uri:video/mp4:"), "{refused}");
    assert_eq!(status(&service, &cast).error.as_deref(), Some("load_failed"));
    disconnect(&service, &cast).await.unwrap();

    // A renderer that does not answer at all has refused nothing: the failure is not said as one.
    let gone = fake::start(Habits::default()).await;
    let device = gone.device();
    drop(gone);
    tokio::time::sleep(Duration::from_millis(200)).await;
    connect(&service, device).unwrap();
    let lost = load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap_err();
    assert!(!lost.starts_with("refused:"), "{lost}");
    disconnect(&service, &cast).await.unwrap();

    // A volume the device keeps to itself is unknown, not zero; a second connect replaces the first.
    let closed = fake::start(Habits { closed_volume: true, ..Default::default() }).await;
    connect(&service, tv.device()).unwrap();
    connect(&service, closed.device()).unwrap();
    // A URL this player does not serve: handed over as it is, with what the page knows of it. Its
    // port takes a connection and drops it. A port nobody listens on would do on macOS, where it
    // is refused at once; Windows tries such a port for two seconds before it says so, the fake
    // renderer asks the URL four times before it answers, and the SOAP call gives up after eight.
    let elsewhere = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}/film.mkv", elsewhere.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let _ = elsewhere.accept().await;
        }
    });
    load_url(&service, &cast, url.clone(), "video/x-matroska".into(), 123, 60.0, 0.0, Some("T".into()), None)
        .await
        .unwrap();
    assert_eq!(closed.log.lock().unwrap().uris, [url]);
    assert!(closed.log.lock().unwrap().didl[0].contains(r#"size="123" duration="0:01:00"#));
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(!status(&service, &cast).volume_known);
    assert_eq!(status(&service, &cast).fetches, 0);
    assert!(tv.log.lock().unwrap().uris.is_empty());

    // Quitting stops the renderer.
    let (svc, c) = (service.clone(), cast.clone());
    std::thread::spawn(move || shutdown(&svc, &c)).join().unwrap();
    assert_eq!(closed.actions().last().map(String::as_str), Some("Stop"));
    assert_eq!(status(&service, &cast).state, "idle");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The device check, against both fakes: every line it writes, and nothing started on the device.
#[tokio::test(flavor = "multi_thread")]
async fn the_device_check_asks_and_starts_nothing() {
    let receiver = crate::cast::fake::start(crate::cast::fake::Fault::None).await;
    let renderer = fake::start(Habits::default()).await;
    let lines = diagnose("127.0.0.1".into(), Some(receiver.addr.port()), Some(renderer.location())).await;
    let by: std::collections::HashMap<&str, (&str, &str)> = lines.iter().map(|l| (l.id.as_str(), (l.state.as_str(), l.detail.as_str()))).collect();
    assert_eq!(by["subnet"], ("ok", "127.0.0.1"));
    assert_eq!(by["cast_port"].0, "ok");
    assert_eq!(by["cast_handshake"], ("ok", "volume=attenuation apps=0"));
    assert_eq!(by["dlna_renderer"], ("ok", "Test renderer · Fake Loopback"));
    assert_eq!(by["avtransport"].0, "ok");
    assert_eq!(by["formats"], ("ok", "3 · video/mp4, video/x-mkv"));
    assert_eq!(by["seeking"].0, "ok");
    assert_eq!(by["volume"], ("ok", "30"));
    // No LAUNCH, no URI: a question is not answered by starting something on a television.
    assert!(!receiver.messages().iter().any(|m| m == "receiver:LAUNCH"), "{:?}", receiver.messages());
    assert!(renderer.actions().iter().all(|a| a == "GetProtocolInfo" || a == "GetVolume"), "{:?}", renderer.actions());

    let none = diagnose("not an address".into(), None, None).await;
    assert_eq!((none[0].id.as_str(), none[0].state.as_str()), ("address", "fail"));
    let absent = diagnose("127.0.0.1".into(), None, None).await;
    assert!(absent.iter().any(|l| l.id == "cast_absent") && absent.iter().any(|l| l.id == "dlna_absent"));
    // The name the renderer gave is one a report must not carry.
    assert!(crate::logs::secrets().iter().any(|s| s["kind"] == "device" && s["value"] == "Test renderer"));
}

/// The conversion rung on DLNA: one MPEG-TS from the playhead, served while it grows and announced
/// as not seekable, its audio AC-3 still (what a television's own player takes) but encoded again,
/// so that it starts with the picture, and nothing left of it once the session ends.
#[tokio::test(flavor = "multi_thread")]
async fn a_picture_the_renderer_cannot_open_is_converted_into_one_stream() {
    use crate::cast::convert;
    use crate::cast::tests::{first_pts, hardware_encoder, start_of, streams, xvid_clip, ONE_FRAME};
    let dir = scratch("dlna-convert");
    let Some(src) = xvid_clip(&dir, 20) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    let Some((_, _encoding)) = hardware_encoder().await else {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    };
    let tv = fake::start(Habits::default()).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();

    let args = convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Ts, position: 5.6, audio_index: 0 };
    let info = convert::start(&cast, args).await.unwrap();
    assert_eq!((info.start, info.audio), (5.0, "ac3"));
    let stream = std::path::PathBuf::from(&info.path);
    // Ready once it has its lead, long before the encode is done.
    assert!(stream.is_file());

    let mime = load_converted(&service, &cast, Some("T".into()), false).await.unwrap();
    // The fake lists no MPEG-TS spelling: the standard one.
    assert_eq!(mime, "video/mp2t");
    state_is(&service, &cast, "playing").await;
    let (uri, didl, got) = {
        let log = tv.log.lock().unwrap();
        (log.uris[0].clone(), log.didl[0].clone(), log.fetches.clone())
    };
    assert!(uri.ends_with(".ts") && !uri.contains("clip"), "{uri}");
    assert!(didl.contains("http-get:*:video/mp2t:DLNA.ORG_OP=00;DLNA.ORG_CI=1"), "{didl}");
    assert!(!didl.contains("size="), "{didl}");
    // What is left of the picture from where the stream begins: its 479 frames at 23.976 are
    // 19.98 s, and 5 s of it are behind.
    assert!(didl.contains(r#"duration="0:00:14.97"#), "{didl}");
    // The head says what it is and no length; a range is what exists; the whole is all of it.
    assert_eq!((got[0].status, got[0].content_length, got[0].content_type.as_deref()), (200, None, Some("video/mp2t")));
    assert_eq!((got[1].status, got[1].bytes), (206, 100));
    assert_eq!(got[2].status, 200);
    let full = std::fs::read(&stream).unwrap();
    // The complete length is `*` while the encode runs, and the stream's once it has finished — which
    // a short clip may have done before the renderer asked.
    let range = got[1].content_range.as_deref().unwrap_or_default();
    assert!(range == "bytes 0-99/*" || range == format!("bytes 0-99/{}", full.len()), "{range}");
    assert_eq!((got[2].bytes, got[2].hash), (full.len(), crate::cast::fake::fnv(&full)));
    let held = streams(&stream);
    assert!(held.contains("Video: h264") && held.contains("Audio: ac3") && held.contains("5.1"), "{held}");
    // The stream's clock starts at its own zero (the muxer's lead of 1.4 s aside): the renderer
    // counts from where it begins, and the page adds `start` back.
    assert!((start_of(&stream) - 1.4).abs() < 0.3, "{}", start_of(&stream));
    let (v, a) = first_pts(&stream);
    assert!((a - v).abs() <= ONE_FRAME, "video {v}, audio {a}");

    disconnect(&service, &cast).await.unwrap();
    wait_for("the conversion's directory to go", 5, || !stream.exists()).await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// One ranged GET of the growing stream: its status, its `Content-Range`, its body — whose length is
/// the `Content-Length` it was sent with, when it had one.
async fn ranged(client: &reqwest::Client, url: &str, from: u64) -> (u16, Option<String>, Vec<u8>) {
    let res = client.get(url).header("Range", format!("bytes={from}-")).send().await.unwrap();
    let header = |name: &str| res.headers().get(name).map(|v| v.to_str().unwrap().to_string());
    let (status, range, length) = (res.status().as_u16(), header("content-range"), header("content-length"));
    let body = res.bytes().await.unwrap().to_vec();
    if let Some(length) = length {
        assert_eq!(length.parse::<usize>().unwrap(), body.len(), "{range:?}");
    }
    (status, range, body)
}

/// The growing stream to a reader that comes back part-way (`bytes=N-`), with the writer held where
/// each case needs it (a conversion written by hand, not an encoder racing the reader): while it
/// grows, a `206` carries exactly the bytes its `Content-Range` names with `*` for the complete
/// length, a start not written yet is waited for, and one asked about without waiting is "later",
/// not unsatisfiable; the whole stream follows the writer to its end; past the end of a finished
/// stream is a `416` with its length; and a conversion that ends badly ends the body with an error,
/// never as if the film were over.
#[tokio::test(flavor = "multi_thread")]
async fn the_growing_stream_follows_the_encoder_to_its_end() {
    use crate::cast::convert;
    use std::io::Write as _;
    let dir = scratch("dlna-growing");
    let cast = CastService::with_cache(dir.join("cache"));
    let full: Vec<u8> = (0..12_000usize).map(|i| (i % 251) as u8).collect();
    let append = |path: &str, bytes: &[u8]| std::fs::OpenOptions::new().append(true).open(path).unwrap().write_all(bytes).unwrap();
    let loopback: std::net::IpAddr = "127.0.0.1".parse().unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();

    let conversion = convert::by_hand(&cast);
    let path = conversion.info.path.clone();
    append(&path, &full[..5000]);
    let url = crate::cast::serve_conversion(&cast, loopback, conversion.clone(), "video/mp2t").await.unwrap();

    // What exists, and no length yet.
    let (status, range, body) = ranged(&client, &url, 1000).await;
    assert_eq!((status, range.as_deref()), (206, Some("bytes 1000-4999/*")));
    assert_eq!(body, full[1000..5000]);
    // Not written yet, asked without waiting: try again later — `bytes */*` is no length.
    let res = client.head(&url).header("Range", "bytes=5000-").send().await.unwrap();
    assert_eq!(res.status().as_u16(), 503);
    assert!(res.headers().get("content-range").is_none() && res.headers().get("retry-after").is_some());
    // Not written yet, asked: answered once it is.
    let waiting = tokio::spawn({
        let (client, url) = (client.clone(), url.clone());
        async move { ranged(&client, &url, 5000).await }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    append(&path, &full[5000..9000]);
    let (status, range, body) = waiting.await.unwrap();
    let range = range.unwrap();
    assert_eq!(status, 206);
    assert!(range.starts_with("bytes 5000-") && range.ends_with("/*"), "{range}");
    assert_eq!(body, full[5000..5000 + body.len()]);
    // The whole stream follows the writer to the end of the encode, and ends there cleanly.
    let whole = tokio::spawn({
        let (client, url) = (client.clone(), url.clone());
        async move { client.get(&url).send().await.unwrap().bytes().await.unwrap().to_vec() }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    // A renderer that reads range by range while the encode runs: each `206` names exactly the
    // bytes it carries, the next asks from the byte after, and the pieces put together are the file.
    // From 1000: `bytes=0-` is the whole stream, which the request above already follows.
    let mut joined: Vec<u8> = full[..1000].to_vec();
    let mut written = 9000;
    loop {
        let from = joined.len();
        let (status, range, body) = ranged(&client, &url, from as u64).await;
        let last = from + body.len() - 1;
        let total = if written == full.len() { full.len().to_string() } else { "*".to_string() };
        assert_eq!((status, range.as_deref()), (206, Some(format!("bytes {from}-{last}/{total}").as_str())));
        assert_eq!(last + 1, written, "a range stops at what is written");
        joined.extend_from_slice(&body);
        if written == full.len() {
            break;
        }
        let next = (written + 1000).min(full.len());
        append(&path, &full[written..next]);
        written = next;
        if written == full.len() {
            conversion.done_by_hand();
        }
    }
    assert!(joined == full, "the ranges put together are not what was written");
    assert!(whole.await.unwrap() == full, "the whole stream is not what was written");
    // Finished: the length is said, and past it is unsatisfiable.
    let (status, range, body) = ranged(&client, &url, 1000).await;
    assert_eq!((status, range.as_deref()), (206, Some("bytes 1000-11999/12000")));
    assert_eq!(body, full[1000..]);
    let (status, range, _) = ranged(&client, &url, 12_000).await;
    assert_eq!((status, range.as_deref()), (416, Some("bytes */12000")));

    // Begun again, and ended from under its reader: a broken body, not the end of the film. The one
    // it replaced is not registered over it any more.
    let stale = conversion;
    let conversion = convert::by_hand(&cast);
    append(&conversion.info.path, &full[..5000]);
    assert_eq!(crate::cast::serve_conversion(&cast, loopback, stale, "video/mp2t").await.unwrap_err(), "canceled");
    let url = crate::cast::serve_conversion(&cast, loopback, conversion.clone(), "video/mp2t").await.unwrap();
    let res = client.get(&url).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let mut stream = res.bytes_stream();
    use futures_util::StreamExt as _;
    let mut got = 0usize;
    let ended = loop {
        match stream.next().await {
            Some(Ok(chunk)) => {
                got += chunk.len();
                if got == 5000 {
                    conversion.stop();
                }
            }
            Some(Err(_)) => break "error",
            None => break "end",
        }
    };
    assert_eq!((got, ended), (5000, "error"));
    convert::stop(&cast);
    crate::cast::release_server(&cast);
}

/// The device check on a renderer laid out as a Samsung is: the description it reads is the one
/// the row was found at, an address that is not a description is a failure with its status, and a
/// description with nothing to push to says what it does have.
#[tokio::test(flavor = "multi_thread")]
async fn the_device_check_reads_the_location_and_says_why_it_failed() {
    let renderer = fake::start(Habits { samsung_paths: true, ..Default::default() }).await;
    let device = renderer.device();
    assert!(device.control_url.ends_with("/upnp/control/AVTransport1"), "{}", device.control_url);
    assert!(device.location.ends_with("/dmr/description.xml"), "{}", device.location);

    let by = |lines: &[CheckLine]| -> std::collections::HashMap<String, (String, String)> {
        lines.iter().map(|l| (l.id.clone(), (l.state.clone(), l.detail.clone()))).collect()
    };
    let lines = diagnose("127.0.0.1".into(), None, Some(device.location.clone())).await;
    let found = by(&lines);
    assert_eq!(found["dlna_renderer"], ("ok".into(), "Test renderer · Fake Loopback".into()));
    assert_eq!(found["avtransport"], ("ok".into(), device.control_url.clone()));
    assert_eq!(found["seeking"].0, "ok");

    // What the page used to guess from the control URL: the origin, which is no description.
    let origin = format!("http://{}/", renderer.addr);
    let lines = diagnose("127.0.0.1".into(), None, Some(origin.clone())).await;
    let found = by(&lines);
    assert!(!found.contains_key("dlna_renderer"), "{lines:?}");
    assert_eq!(found["dlna_description"], ("fail".into(), format!("{origin} · HTTP 404 Not Found")));

    // A description that reads and has no AVTransport: the type and the services it does list.
    let lines = diagnose("127.0.0.1".into(), None, Some(renderer.server_location())).await;
    let found = by(&lines);
    assert_eq!(
        found["avtransport"],
        (
            "fail".into(),
            "urn:schemas-upnp-org:device:MediaServer:1 · services: urn:schemas-upnp-org:service:ContentDirectory:1, urn:schemas-upnp-org:service:ConnectionManager:1".into()
        )
    );

    // Nobody listening: the transport's error, not an empty line.
    let closed = {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        l.local_addr().unwrap().port()
    };
    let gone = format!("http://127.0.0.1:{closed}/dmr/description.xml");
    let lines = diagnose("127.0.0.1".into(), None, Some(gone.clone())).await;
    let (state, detail) = by(&lines)["dlna_description"].clone();
    assert_eq!(state, "fail");
    assert!(detail.starts_with(&format!("{gone} · connection failed")), "{detail}");
}

/// A session on the Samsung-shaped renderer is the same session: the paths are its own business.
#[tokio::test(flavor = "multi_thread")]
async fn a_samsung_shaped_renderer_plays() {
    let dir = scratch("dlna-samsung");
    let file = dir.join("clip.mp4");
    blob(&file, 5000);
    let tv = fake::start(Habits { samsung_paths: true, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    state_is(&service, &cast, "playing").await;
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// The type the metadata names is the type the server answers with: an AVI the renderer lists as
/// `video/avi` was served as `application/octet-stream`, a mismatch a strict renderer refuses.
#[tokio::test(flavor = "multi_thread")]
async fn the_served_type_is_the_negotiated_one() {
    let dir = scratch("dlna-avi");
    let file = dir.join("old.avi");
    blob(&file, 4000);
    let tv = fake::start(Habits { samsung_paths: true, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    let mut device = tv.device();
    device.mimes = vec!["video/mp4".into(), "video/avi".into()];
    connect(&service, device).unwrap();
    load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    let (didl, fetches) = {
        let log = tv.log.lock().unwrap();
        (log.didl[0].clone(), log.fetches.clone())
    };
    assert!(didl.contains("http-get:*:video/avi:"), "{didl}");
    assert!(!fetches.is_empty());
    for f in &fetches {
        assert_eq!(f.content_type.as_deref(), Some("video/avi"), "{:?}", f.status);
    }
    disconnect(&service, &cast).await.unwrap();

    // A renderer that lists none of the AVI names is still given one type in both places.
    let mut device = tv.device();
    device.mimes = vec!["video/mp4".into()];
    connect(&service, device).unwrap();
    load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    let (didl, fetch) = {
        let log = tv.log.lock().unwrap();
        (log.didl[1].clone(), log.fetches.last().cloned().unwrap())
    };
    assert!(didl.contains("http-get:*:video/x-msvideo:"), "{didl}");
    assert_eq!(fetch.content_type.as_deref(), Some("video/x-msvideo"));
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// One extension for both answers: a file whose name holds a `#` (`clip.mov#1.mp4`, an MP4 to the
/// file system) was negotiated as `mov` from the path cut at the `#` and as `mp4` from the encoded
/// URL, so the server and the DIDL named two types.
#[tokio::test(flavor = "multi_thread")]
async fn a_name_with_a_hash_is_one_type() {
    let dir = scratch("dlna-hash");
    let file = dir.join("clip.mov#1.mp4");
    blob(&file, 4000);
    let tv = fake::start(Habits::default()).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    let mut device = tv.device();
    device.mimes = vec!["video/quicktime".into(), "video/mp4".into()];
    connect(&service, device).unwrap();
    load(&service, &cast, file.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    let (didl, fetches) = {
        let log = tv.log.lock().unwrap();
        (log.didl[0].clone(), log.fetches.clone())
    };
    assert!(didl.contains("http-get:*:video/mp4:"), "{didl}");
    assert!(!fetches.is_empty());
    for f in &fetches {
        assert_eq!(f.content_type.as_deref(), Some("video/mp4"), "{:?}", f.status);
    }
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// Two loads one after the other, the second asked for while the first still waits for the
/// renderer to start: the first sends nothing more once the second exists, the second runs alone,
/// and the renderer ends on the second's URI.
#[tokio::test(flavor = "multi_thread")]
async fn a_newer_load_supersedes_one_still_talking_to_the_renderer() {
    let dir = scratch("dlna-superseded");
    let (first, second) = (dir.join("first.mp4"), dir.join("second.mp4"));
    blob(&first, 1000);
    blob(&second, 1000);
    // Two refused Plays: the first load is still retrying when the second is asked for.
    let tv = fake::start(Habits { play_refusals: 2, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    let older = {
        let (service, cast, path) = (service.clone(), cast.clone(), first.to_string_lossy().into_owned());
        tokio::spawn(async move { load(&service, &cast, path, 0.0, None, false, None).await })
    };
    wait_for("the first Play", 10, || tv.actions().iter().any(|a| a == "Play")).await;
    load(&service, &cast, second.to_string_lossy().into_owned(), 0.0, None, false, None).await.unwrap();
    assert_eq!(older.await.unwrap().unwrap_err(), SUPERSEDED);
    let commands: Vec<String> = tv.actions().into_iter().filter(|a| ["Stop", "SetAVTransportURI", "Play"].contains(&a.as_str())).collect();
    assert_eq!(commands, ["Stop", "SetAVTransportURI", "Play", "Stop", "SetAVTransportURI", "Play", "Play"]);
    let uris = tv.log.lock().unwrap().uris.clone();
    assert_eq!(uris.len(), 2);
    assert!(uris[1].ends_with("/second.mp4"), "{uris:?}");
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// A disconnect while a load still retries `Play`: the load sends nothing after it, so the
/// television is not started again behind the Stop that ended the session.
#[tokio::test(flavor = "multi_thread")]
async fn a_disconnect_ends_a_load_still_retrying_play() {
    let dir = scratch("dlna-disconnect-load");
    let film = dir.join("film.mp4");
    blob(&film, 1000);
    let tv = fake::start(Habits { play_refusals: 2, ..Default::default() }).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    let loading = {
        let (service, cast, path) = (service.clone(), cast.clone(), film.to_string_lossy().into_owned());
        tokio::spawn(async move { load(&service, &cast, path, 0.0, None, false, None).await })
    };
    wait_for("the first Play", 10, || tv.actions().iter().any(|a| a == "Play")).await;
    disconnect(&service, &cast).await.unwrap();
    assert_eq!(loading.await.unwrap().unwrap_err(), SUPERSEDED);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let commands: Vec<String> = tv.actions().into_iter().filter(|a| ["Stop", "SetAVTransportURI", "Play"].contains(&a.as_str())).collect();
    assert_eq!(commands, ["Stop", "SetAVTransportURI", "Play", "Stop"]);
    let _ = std::fs::remove_dir_all(&dir);
}
