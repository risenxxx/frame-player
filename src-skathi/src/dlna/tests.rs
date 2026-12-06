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
    use crate::cast::tests::{first_pts, start_of, streams, xvid_clip, ONE_FRAME};
    let dir = scratch("dlna-convert");
    let Some(src) = xvid_clip(&dir, 20) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    if convert::available_encoder().is_none() {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    }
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
    assert_eq!((got[1].status, got[1].content_range.as_deref(), got[1].bytes), (206, Some("bytes 0-99/*"), 100));
    assert_eq!(got[2].status, 200);
    let full = std::fs::read(&stream).unwrap();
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

/// The growing stream to a reader that comes back part-way (`bytes=N-`): each `206` carries exactly
/// the bytes its `Content-Range` names, and asking again from the next byte reaches the end of the
/// encode, where the complete length is said; and a conversion that ends badly ends the body with
/// an error, never as if the film were over.
#[tokio::test(flavor = "multi_thread")]
async fn the_growing_stream_follows_the_encoder_to_its_end() {
    use crate::cast::convert;
    use crate::cast::tests::xvid_clip;
    let dir = scratch("dlna-growing");
    let Some(src) = xvid_clip(&dir, 90) else {
        eprintln!("SKIPPED: no ffmpeg CLI");
        return;
    };
    if convert::available_encoder().is_none() {
        eprintln!("SKIPPED: no hardware H.264 encoder on this machine");
        return;
    }
    let tv = fake::start(Habits::default()).await;
    let (service, cast) = (Arc::new(DlnaService::default()), CastService::with_cache(dir.join("cache")));
    connect(&service, tv.device()).unwrap();
    let args = || convert::ConvertArgs { path: src.to_string_lossy().into_owned(), target: convert::Target::Ts, position: 0.0, audio_index: 0 };
    let info = convert::start(&cast, args()).await.unwrap();
    load_converted(&service, &cast, None, false).await.unwrap();
    let url = tv.log.lock().unwrap().uris[0].clone();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut body = Vec::new();
    let mut at = 1000u64;
    let mut answers = 0;
    let complete = loop {
        let res = client.get(&url).header("Range", format!("bytes={at}-")).send().await.unwrap();
        let header = |name: &str| res.headers().get(name).map(|v| v.to_str().unwrap().to_string());
        if res.status().as_u16() == 416 {
            // Past the end: only once the encode has finished, and then with its length.
            let range = header("content-range").unwrap();
            assert_ne!(range, "bytes */*", "416 while the encoder still runs");
            break range.trim_start_matches("bytes */").parse::<u64>().unwrap();
        }
        assert_eq!(res.status().as_u16(), 206);
        let range = header("content-range").unwrap();
        let length: u64 = header("content-length").unwrap().parse().unwrap();
        let (span, total) = range.strip_prefix("bytes ").unwrap().split_once('/').unwrap();
        let (first, last) = span.split_once('-').unwrap();
        let (first, last): (u64, u64) = (first.parse().unwrap(), last.parse().unwrap());
        assert_eq!(first, at, "{range}");
        assert_eq!(length, last - first + 1, "{range}");
        let chunk = res.bytes().await.unwrap();
        // The body is the range it names: no byte past `last`.
        assert_eq!(chunk.len() as u64, length, "{range}");
        body.extend_from_slice(&chunk);
        at = last + 1;
        answers += 1;
        if total != "*" {
            assert_eq!(total.parse::<u64>().unwrap(), at, "{range}");
            break at;
        }
        assert!(answers < 10_000, "the reader never reached the end of the encode");
    };
    assert!(!convert::status(&cast).running, "the end was said before the encoder finished");
    let full = std::fs::read(&info.path).unwrap();
    assert_eq!(complete, full.len() as u64);
    assert_eq!(&body[..], &full[1000..]);

    // Begun again, and ended from under its reader: a broken body, not the end of the film.
    let info = convert::start(&cast, args()).await.unwrap();
    load_converted(&service, &cast, None, false).await.unwrap();
    let url = tv.log.lock().unwrap().uris.last().unwrap().clone();
    let res = client.get(&url).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let conversion = convert::current(&cast).unwrap();
    let mut stream = res.bytes_stream();
    use futures_util::StreamExt as _;
    let mut got = 0usize;
    let mut stopped = false;
    let ended = loop {
        match stream.next().await {
            Some(Ok(chunk)) => {
                got += chunk.len();
                if !stopped && got > 100_000 {
                    stopped = true;
                    conversion.stop();
                }
            }
            Some(Err(_)) => break "error",
            None => break "end",
        }
    };
    assert!(stopped, "{got} bytes of {}", info.path);
    assert_eq!(ended, "error");
    disconnect(&service, &cast).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
