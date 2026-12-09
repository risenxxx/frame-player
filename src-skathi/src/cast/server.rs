//! Version 2's own copy. It began as version 1's `src-tauri/src/cast/server.rs`; the two are
//! maintained separately since, and a fix both players need is made in both files. What differs:
//! the tasks run on `net_runtime.rs`, a device on loopback is served on loopback (the tests' fake
//! receivers), a stopped server takes its open connections with it, a torrent source is read
//! through the process's one torrent service (`torrent::service()`) rather than one handed in, and a
//! conversion (`convert.rs`) is served while it is made: a segment is held until it exists, and the
//! DLNA stream grows under its reader (`serve_conversion`).
//!
//! The LAN file server: one registered file (or HLS directory) behind a
//! random token, for every transport that hands a television a URL.

use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures_util::StreamExt as _;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, StreamBody};
use hyper::body::Frame;
use hyper::service::service_fn;
use hyper::{header, Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio_util::io::ReaderStream;

use super::CastService;

// ---- The LAN file server ---------------------------------------------------

/// Read size for one body chunk, matching torrent/http.rs.
const STREAM_CHUNK: usize = 65536;

type Body = BoxBody<Bytes, std::io::Error>;

/// What the server will answer for. Everything after the token in the URL is
/// display only for a plain file — for a private path the basename is the
/// token again, because the name must not leave the machine — so the route
/// matches on the token alone. For an HLS session `path` is the session
/// *directory* and the segment after the token names a file inside it
/// (playlist, init, segments), validated to a single flat component.
pub(super) struct Registered {
    pub(super) token: String,
    pub(super) path: PathBuf,
    pub(super) mime: &'static str,
    pub(super) dir: bool,
    /// A subtitle file handed to a DLNA renderer beside the video, under a
    /// token of its own (`attach_caption`). It dies with the registration it
    /// was attached to, like everything else this server answers for.
    pub(super) caption: Option<Caption>,
    /// A torrent still downloading, served through librqbit's blocking stream
    /// (`TorrentService::serve_file`) rather than from `path`: `(info hash,
    /// file index, name)`. The television's Range requests become piece
    /// priority exactly as mpv's do.
    pub(super) torrent: Option<(String, usize, String)>,
}

pub(super) struct Caption {
    token: String,
    path: PathBuf,
    /// Where the renderer fetches it — also what the video's answer names in
    /// `CaptionInfo.sec` when a Samsung asks for it.
    url: String,
}

pub(super) struct ServeShared {
    pub(super) reg: Mutex<Option<Registered>>,
    /// Requests served for the current registration. Zero after a LOAD that the
    /// TV accepted is the firewall signature: the command channel worked, the
    /// media channel never reached us.
    pub(super) hits: AtomicU64,
    /// Every address that has sent a request for the current registration, in
    /// order of first request. Who asks is the one thing that tells a URL handed to
    /// a receiver from a file the Mac is playing itself — AirPlay reads it.
    pub(super) peers: Mutex<Vec<IpAddr>>,
    /// The address the server is bound to, which is this machine's own.
    own_ip: IpAddr,
    /// Requests for the current registration from anybody but this machine.
    /// AirPlay's player fetches the URL itself while the viewer chooses a
    /// receiver, so `hits` cannot say whether the receiver went past an HLS
    /// master playlist — and a receiver that refuses a variant fetches the
    /// master and nothing else (measured), which is the whole signal.
    pub(super) remote_hits: AtomicU64,
    /// The conversion behind a registration, by its token: what makes a segment wait for the
    /// encoder and the DLNA stream grow. Inert once another file is registered (the token differs).
    pub(super) live: Mutex<Option<(String, Arc<super::convert::Conversion>)>>,
    /// Set when the server is stopped, before its task is aborted. The abort lands when a worker
    /// next polls the task (and its connections after that), so a receiver's kept-alive connection
    /// could still be answered — a 404 — after the stop returned; a request read once this is set
    /// gets no answer at all, and the connection is closed.
    stopped: AtomicBool,
}

impl ServeShared {
    fn new(own_ip: IpAddr) -> Self {
        Self {
            reg: Mutex::new(None),
            hits: AtomicU64::new(0),
            peers: Mutex::new(Vec::new()),
            own_ip,
            remote_hits: AtomicU64::new(0),
            live: Mutex::new(None),
            stopped: AtomicBool::new(false),
        }
    }
}

pub(super) struct Server {
    ip: IpAddr,
    port: u16,
    pub(super) shared: Arc<ServeShared>,
    task: crate::net_runtime::JoinHandle<()>,
}

impl Server {
    /// Stop answering at once, and end the listener and its connections as soon as the runtime
    /// gets to them.
    fn halt(&self) {
        self.shared.stopped.store(true, Ordering::SeqCst);
        self.task.abort();
    }

    /// A URL of what is registered now. The route is the token alone, so the name after it is
    /// this function's own (a rendition's is its master).
    #[cfg(test)]
    pub(super) fn url_of_registration(&self) -> Option<String> {
        let reg = self.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        let r = reg.as_ref()?;
        let name = if r.dir { "master.m3u8" } else { "file" };
        Some(format!("http://{}:{}/c/{}/{name}", self.ip, self.port, r.token))
    }
}

/// The local address the TV can reach: the interface whose subnet contains the
/// device. Falls back to any routable IPv4 so a weird netmask degrades to "try
/// the main interface" rather than to a refusal.
fn lan_ip_for(device_ip: IpAddr) -> Option<IpAddr> {
    // A device on this machine is reached over loopback and nothing else: the interface whose subnet
    // contains it is the loopback one. No television is there; the tests' receivers are.
    if device_ip.is_loopback() {
        return Some(device_ip);
    }
    let ifaces = if_addrs::get_if_addrs().ok()?;
    let mut candidates: Vec<(Ipv4Addr, Ipv4Addr)> = Vec::new();
    for iface in ifaces {
        if let if_addrs::IfAddr::V4(v4) = iface.addr {
            if v4.ip.is_loopback() || v4.ip.is_link_local() {
                continue;
            }
            candidates.push((v4.ip, v4.netmask));
        }
    }
    pick_lan_ip(&candidates, device_ip).map(IpAddr::V4)
}

/// Pure so the subnet arithmetic is testable without interfaces to fake.
fn pick_lan_ip(candidates: &[(Ipv4Addr, Ipv4Addr)], device_ip: IpAddr) -> Option<Ipv4Addr> {
    let IpAddr::V4(device) = device_ip else {
        return candidates.first().map(|(ip, _)| *ip);
    };
    let device = u32::from(device);
    for (ip, mask) in candidates {
        let (ip_u, mask_u) = (u32::from(*ip), u32::from(*mask));
        if mask_u != 0 && (ip_u & mask_u) == (device & mask_u) {
            return Some(*ip);
        }
    }
    candidates.first().map(|(ip, _)| *ip)
}

fn empty() -> Body {
    BoxBody::new(Empty::<Bytes>::new().map_err(|e| match e {}))
}

fn with_cors(mut builder: hyper::http::response::Builder) -> hyper::http::response::Builder {
    // WebVTT subtitles (phase 3) require CORS on both the subtitle and the
    // media responses; harmless on everything else, so it is simply always on.
    builder = builder
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        );
    builder
}

fn simple(status: StatusCode) -> Response<Body> {
    with_cors(Response::builder().status(status))
        .body(empty())
        .unwrap()
}

/// The one route: `/c/<token>/<anything>`. Everything else — and every token
/// that is not the currently registered one — is 404.
///
/// Wrapper over the handler so that every answer is logged in one place under
/// the verbose log (`logs::verbose`): *what the TV asked for* is half of any
/// load diagnosis — a receiver that fetched the playlist and stopped failed at parsing it, one
/// that fetched init.mp4 and a segment failed at decoding, and one that asked
/// for nothing at all is the firewall case the connect flow already warns about.
async fn serve_cast(shared: Arc<ServeShared>, req: Request<hyper::body::Incoming>, peer: IpAddr) -> Response<Body> {
    // Per request, not per connection: a receiver keeps its connection alive
    // across a change of file, and the list is cleared on every registration —
    // recorded at accept, the next episode's fetches would come from nobody.
    {
        let mut peers = shared.peers.lock().unwrap_or_else(|p| p.into_inner());
        if peers.len() < 16 && !peers.contains(&peer) {
            peers.push(peer);
        }
    }
    if peer != shared.own_ip {
        shared.remote_hits.fetch_add(1, Ordering::Relaxed);
    }
    if !crate::logs::verbose() {
        return serve_cast_inner(shared, req).await;
    }
    let line = format!(
        "{peer} {} {} range={} timeseek={}",
        req.method(),
        req.uri().path(),
        req.headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-"),
        // A DLNA renderer that means to seek by time asks with this header
        // instead of Range; logging it is how we learn whether the seek that
        // "succeeds" and does nothing ever reached us at all.
        req.headers()
            .get("TimeSeekRange.dlna.org")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-"),
    );
    let res = serve_cast_inner(shared, req).await;
    // The type answered, beside the status: what a renderer that refuses a
    // file it was told is `video/avi` was actually given.
    let content_type = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("-");
    eprintln!("[cast] http {line} -> {} type={content_type}", res.status().as_u16());
    res
}

async fn serve_cast_inner(shared: Arc<ServeShared>, req: Request<hyper::body::Incoming>) -> Response<Body> {
    if req.method() == Method::OPTIONS {
        return simple(StatusCode::NO_CONTENT);
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return simple(StatusCode::METHOD_NOT_ALLOWED);
    }

    let path = req.uri().path().to_string();
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    let (Some("c"), Some(token)) = (parts.next(), parts.next()) else {
        return simple(StatusCode::NOT_FOUND);
    };

    let (base, base_mime, is_dir, torrent, caption) = {
        let reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        match reg.as_ref() {
            Some(r) if r.token == token => (
                r.path.clone(),
                r.mime,
                r.dir,
                r.torrent.clone(),
                r.caption.as_ref().map(|c| c.url.clone()),
            ),
            Some(Registered { caption: Some(c), .. }) if c.token == token => {
                (c.path.clone(), caption_mime(&c.path), false, None, None)
            }
            _ => return simple(StatusCode::NOT_FOUND),
        }
    };
    // **Samsung asks for the subtitle in a request header, not in the
    // metadata.** A set that sends `getcaptionInfo.sec: 1` with its request
    // for the video reads the subtitle's URL off `CaptionInfo.sec` in the
    // answer — the convention every DLNA server that serves one to a Samsung
    // follows. Answered only when asked: nobody else knows the header.
    let caption_header = caption.filter(|_| {
        req.headers()
            .get("getcaptionInfo.sec")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "1")
    });
    if let Some((hash, index, name)) = torrent {
        shared.hits.fetch_add(1, Ordering::Relaxed);
        let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(|v| v.to_string());
        let mut res = crate::torrent::service()
            .serve_file(&hash, index, &name, range, req.method() == Method::HEAD)
            .await;
        if let Some(value) = caption_header.and_then(|u| hyper::header::HeaderValue::from_str(&u).ok()) {
            res.headers_mut().insert("CaptionInfo.sec", value);
        }
        return res;
    }
    let live = shared
        .live
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .filter(|(t, _)| t == token)
        .map(|(_, c)| c.clone());
    if let Some(conversion) = &live {
        if !is_dir {
            shared.hits.fetch_add(1, Ordering::Relaxed);
            return serve_growing(conversion.clone(), base, base_mime, &req).await;
        }
    }
    let (file_path, mime) = if is_dir {
        // One flat component inside the session dir, nothing else: no dots at
        // the front (`..` included), no separators — a token-scoped directory
        // server must not be steerable outside its directory.
        let name = parts.next().unwrap_or("");
        let legal = !name.is_empty()
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-');
        if !legal {
            return simple(StatusCode::NOT_FOUND);
        }
        // A segment of a conversion that is not made yet is waited for (and the encoder moved to it
        // when it is far), so the receiver sees a film that is all there. A `HEAD` only asks: it
        // waits for what the encoder is making and never moves it.
        if let (Some(conversion), Some(index)) = (&live, super::convert::segment_index(name)) {
            let ready = if req.method() == Method::HEAD { conversion.probe_segment(index).await } else { conversion.wait_segment(index).await };
            if !ready {
                return simple(StatusCode::SERVICE_UNAVAILABLE);
            }
        }
        (base.join(name), hls_mime(name))
    } else {
        (base, base_mime)
    };
    shared.hits.fetch_add(1, Ordering::Relaxed);

    let Ok(mut file) = tokio::fs::File::open(&file_path).await else {
        return simple(StatusCode::NOT_FOUND);
    };
    let Ok(meta) = file.metadata().await else {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let total = meta.len();

    let mut res = with_cors(
        Response::builder()
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_TYPE, mime)
            // **A DLNA renderer decides whether it may seek from these two
            // headers, not from `Accept-Ranges`.** Measured on the LG: without
            // them the TV accepts a `Seek` action, reports the target position
            // once, then carries on from where it was and never issues a single
            // Range request — a seek that fails while answering "OK". Cast
            // ignores both headers, so they cost the other transport nothing.
            // `DLNA.ORG_OP=01` is "byte-range seek yes, time-seek no", which
            // is exactly what this server can do; the flags are the standard
            // streaming set (streaming transfer mode, DLNA v1.5). Advertising
            // `11` was tried — the LG asked for neither a Range nor a
            // `TimeSeekRange` afterwards, so claiming a time-seek we have not
            // implemented buys nothing and would mislead a stricter renderer.
            .header("transferMode.dlna.org", "Streaming")
            .header(
                "contentFeatures.dlna.org",
                "DLNA.ORG_OP=01;DLNA.ORG_CI=0;\
                 DLNA.ORG_FLAGS=01700000000000000000000000000000",
            ),
    );

    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| super::util::parse_range(v, total));

    let (status, start, len) = match range {
        Some(Some((start, end_inclusive))) => {
            res = res.header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end_inclusive}/{total}"),
            );
            (StatusCode::PARTIAL_CONTENT, start, end_inclusive - start + 1)
        }
        Some(None) => {
            return with_cors(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}")),
            )
            .body(empty())
            .unwrap()
        }
        None => (StatusCode::OK, 0, total),
    };

    let mut res = res.status(status).header(header::CONTENT_LENGTH, len);
    if let Some(url) = &caption_header {
        res = res.header("CaptionInfo.sec", url.as_str());
    }
    if req.method() == Method::HEAD {
        return res.body(empty()).unwrap();
    }

    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let body = StreamBody::new(
        ReaderStream::with_capacity(file.take(len), STREAM_CHUNK).map(|r| r.map(Frame::data)),
    );
    res.body(BoxBody::new(body)).unwrap()
}

/// `cast_mime` by path, for callers outside this module.
pub(crate) fn cast_mime_for(file: &std::path::Path) -> &'static str {
    cast_mime(&file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Requests the LAN server has answered for the current registration. Zero
/// after a load the device accepted is the firewall signature, and that test is
/// the same whichever transport asked it to fetch.
pub(crate) fn server_hits(service: &Arc<CastService>) -> u64 {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.hits.load(Ordering::Relaxed))
        .unwrap_or(0)
}

/// Requests for the current file from anybody but this machine: AirPlay's question.
pub(crate) fn server_remote_hits(service: &Arc<CastService>) -> u64 {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.remote_hits.load(Ordering::Relaxed))
        .unwrap_or(0)
}

/// Serve a whole flat directory behind one fresh token — an HLS rendition,
/// whose playlists name their segments by bare file name. The directory
/// server answers one path component and nothing with a leading dot, so the
/// token reaches nothing outside it. AirPlay's rendition; `load` registers the Cast one itself.
pub(crate) async fn serve_dir(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    dir: &std::path::Path,
    entry: &str,
) -> Result<String, String> {
    let (ip, port, shared) = ensure_server(service, device_ip).await?;
    let token = format!("{:032x}", rand::random::<u128>());
    let url = format!("http://{ip}:{port}/c/{token}/{entry}");
    let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    *reg = Some(Registered {
        token,
        path: dir.to_path_buf(),
        mime: "application/x-mpegURL",
        dir: true,
        caption: None,
        torrent: None,
    });
    shared.hits.store(0, Ordering::Relaxed);
    shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
    shared.remote_hits.store(0, Ordering::Relaxed);
    Ok(url)
}

/// The addresses that have sent a request to the LAN server for the current file: AirPlay names its
/// receiver by it.
pub(crate) fn server_peers(service: &Arc<CastService>) -> Vec<IpAddr> {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clone())
        .unwrap_or_default()
}

/// Serve a subtitle file beside whatever is registered now, under a token of
/// its own, and hand back its URL — the external subtitle a DLNA renderer is
/// told about alongside the video. Always named by its token, whatever the
/// file is called: the renderer reads the format off the extension and has no
/// use for the name, which therefore never leaves the machine.
pub(crate) fn attach_caption(service: &Arc<CastService>, file: &std::path::Path) -> Option<String> {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let server = inner.server.as_ref()?;
    let mut reg = server.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    let r = reg.as_mut()?;
    let token = format!("{:032x}", rand::random::<u128>());
    // The extension goes into a URL, and the URL into a response header (`CaptionInfo.sec`) and into
    // the metadata: letters and digits only, or it is not one a renderer reads anyway.
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 8 && e.bytes().all(|b| b.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "srt".into());
    let url = format!("http://{}:{}/c/{token}/{token}.{ext}", server.ip, server.port);
    r.caption = Some(Caption { token, path: file.to_path_buf(), url: url.clone() });
    Some(url)
}

/// The subtitle formats a renderer is handed, by the types DLNA servers
/// announce them under.
pub(crate) fn caption_mime(file: &std::path::Path) -> &'static str {
    match file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
        Some("smi") | Some("sami") => "smi/caption",
        Some("vtt") => "text/vtt",
        _ => "text/srt",
    }
}

/// Content types inside an HLS session directory.
fn hls_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "m3u8" => "application/x-mpegURL",
        "ts" => "video/mp2t",
        "m4s" => "video/iso.segment",
        "mp4" => "video/mp4",
        "vtt" => "text/vtt",
        _ => "application/octet-stream",
    }
}

/// Content type the receiver probes by: the direct-play list for Cast, and a
/// real type for every common container besides, because the same server
/// feeds DLNA and AirPlay. A DLNA load passes the type it negotiated with the
/// renderer instead (`serve_one_file`); this is what everything else gets, and
/// `application/octet-stream` only for what is not a known container.
pub(super) fn cast_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" | "mov" => "video/mp4",
        // Never reachable through Cast (the verdict prepares or refuses an MKV
        // long before this), but the same server feeds the DLNA path, where a
        // renderer that advertises video/x-matroska takes the file untouched.
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "divx" => "video/divx",
        "ts" | "m2ts" | "mts" => "video/mp2t",
        "mpg" | "mpeg" | "mpe" | "vob" => "video/mpeg",
        "wmv" => "video/x-ms-wmv",
        "asf" => "video/x-ms-asf",
        "flv" => "video/x-flv",
        "3gp" => "video/3gpp",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

/// Bind the LAN server (if it is not up already), register one file behind a
/// fresh token and hand back the URL a device on `device_ip`'s subnet can fetch
/// it from. The Cast path does this inline in `cast_load` with its own privacy
/// and HLS rules; this is the same three steps for anything else that hands a
/// television a URL — DLNA and AirPlay.
///
/// `mime` is the `Content-Type` the file is served with; `None` is
/// `cast_mime`'s answer for its name. A DLNA load passes what it put in the
/// DIDL, so the metadata and the answer to the fetch name one type.
pub(crate) async fn serve_one_file(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    file: &std::path::Path,
    hidden: bool,
    mime: Option<&'static str>,
) -> Result<String, String> {
    let (ip, port, shared) = ensure_server(service, device_ip).await?;
    let basename = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "video".into());
    let mime = mime.unwrap_or_else(|| cast_mime(&basename));
    let token = format!("{:032x}", rand::random::<u128>());
    // The privacy rule travels with the server, not with the transport: a file
    // under a private root is served under its token plus the extension, so the
    // name never reaches the wire or the television's screen. DLNA made this
    // the sixth enforcement point the day it started using this function.
    let url_name = if hidden {
        let ext = basename.rsplit('.').next().unwrap_or("mp4").to_ascii_lowercase();
        format!("{token}.{ext}")
    } else {
        super::util::urlencode(&basename)
    };
    let url = format!("http://{ip}:{port}/c/{token}/{url_name}");
    {
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        *reg = Some(Registered {
            token,
            path: file.to_path_buf(),
            mime,
            dir: false,
            caption: None,
            torrent: None,
        });
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
    }
    Ok(url)
}

/// Register a running conversion behind a fresh token and answer its URL: the playlist of a Cast
/// conversion (a directory, as a rendition is), or the DLNA stream, named by its token alone.
pub(crate) async fn serve_conversion(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    conversion: Arc<super::convert::Conversion>,
    mime: &'static str,
) -> Result<String, String> {
    use super::convert::{Target, PLAYLIST, STREAM};
    // A listener bound for a conversion a newer start has replaced meanwhile does not take the
    // newer one's place: see `commit_server`.
    let wanted = || super::convert::current(service).is_some_and(|c| Arc::ptr_eq(&c, &conversion));
    let (ip, port, shared) = ensure_server_for(service, device_ip, wanted).await?;
    let token = format!("{:032x}", rand::random::<u128>());
    let hls = conversion.info.target == Target::Hls;
    let (path, url) = if hls {
        (conversion.dir.clone(), format!("http://{ip}:{port}/c/{token}/{PLAYLIST}"))
    } else {
        (conversion.dir.join(STREAM), format!("http://{ip}:{port}/c/{token}/{token}.ts"))
    };
    // Registered only while it is still the current conversion: one a newer start replaced while
    // the server was being bound (its directory already gone) must not take the newer one's place.
    let owner = conversion.clone();
    super::convert::while_current(service, &owner, || {
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        *reg = Some(Registered { token: token.clone(), path, mime, dir: hls, caption: None, torrent: None });
        *shared.live.lock().unwrap_or_else(|p| p.into_inner()) = Some((token, conversion));
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
    })
    .ok_or("canceled")?;
    Ok(url)
}

/// What a growing stream's answer says about itself: streamed, not seekable by bytes (`OP=00`),
/// converted content (`CI=1`).
pub(crate) const LIVE_FEATURES: &str = "DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000";

/// The DLNA stream while it is encoded: no length, since there is none yet, and a body that waits
/// for the file to grow until the encoder has finished.
///
/// - `bytes=0-` (or no range) is the whole stream: `200`, no `Content-Length`, a body that follows
///   the encoder to the end of the encode.
/// - `bytes=a-` or `bytes=a-b` (a renderer reconnecting part-way) is a `206` whose body is exactly
///   the bytes its `Content-Range` names, with their `Content-Length`: from `a` to `b`, or to the
///   last byte written when the answer starts. A `206` cannot say "to an end not yet known" (RFC
///   9110, 14.4: the range describes the bytes enclosed), so a reader that wants more asks again
///   from the next byte. The complete length is `*` while the encode runs and the real one once
///   it has finished. A start that is not there yet is waited for while the encoder may reach it.
///
/// The end of the body says how the encode ended: a clean end only after a run that finished; a
/// run that failed or stalled ends the body with an error, so the renderer sees a broken stream and
/// not the end of the film.
async fn serve_growing(
    conversion: Arc<super::convert::Conversion>,
    file: PathBuf,
    mime: &'static str,
    req: &Request<hyper::body::Incoming>,
) -> Response<Body> {
    use super::convert::Phase;
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(parse_live_range);
    let builder = with_cors(
        Response::builder()
            .header(header::CONTENT_TYPE, mime)
            .header("transferMode.dlna.org", "Streaming")
            .header("contentFeatures.dlna.org", LIVE_FEATURES),
    );
    // A start past what exists is waited for while the encoder may still reach it.
    let wanted = range.map_or(0, |(a, _)| a);
    let mut have = conversion.stream_len();
    if wanted > 0 && wanted >= have && req.method() != Method::HEAD {
        let until = std::time::Instant::now() + LIVE_WAIT;
        while have <= wanted && conversion.phase() == Phase::Running && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            have = conversion.stream_len();
        }
    }
    // `None`: to the end of the stream, whenever that is.
    let (builder, start, limit) = match range {
        Some((0, None)) | None => (builder.status(StatusCode::OK), 0, None),
        Some((start, end)) => {
            // Finished: the length is known, and read after the phase so no last bytes are missed.
            let phase = conversion.phase();
            let done = phase == Phase::Done;
            if done {
                have = conversion.stream_len();
            }
            let complete = if done { have.to_string() } else { "*".to_string() };
            let last = end.unwrap_or(u64::MAX).min(have.saturating_sub(1));
            if start >= have || last < start {
                return match phase {
                    // Past the end of a finished stream: unsatisfiable, with its length.
                    Phase::Done => with_cors(
                        Response::builder()
                            .status(StatusCode::RANGE_NOT_SATISFIABLE)
                            .header(header::CONTENT_RANGE, format!("bytes */{have}")),
                    )
                    .body(empty())
                    .unwrap(),
                    // Not written yet: a `416` would need a length there is not (`bytes */*` is not
                    // one, RFC 9110, 14.4) and would say the bytes will never be there. Asked again
                    // later, they may be.
                    Phase::Running => with_cors(Response::builder().status(StatusCode::SERVICE_UNAVAILABLE).header(header::RETRY_AFTER, "1"))
                        .body(empty())
                        .unwrap(),
                    // Nothing more is coming, and how long it would have been is not known.
                    Phase::Failed => simple(StatusCode::INTERNAL_SERVER_ERROR),
                };
            }
            let len = last - start + 1;
            let builder = builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{last}/{complete}"))
                .header(header::CONTENT_LENGTH, len);
            (builder, start, Some(len))
        }
    };
    if req.method() == Method::HEAD {
        return builder.body(empty()).unwrap();
    }
    let Ok(mut handle) = tokio::fs::File::open(&file).await else {
        return simple(StatusCode::NOT_FOUND);
    };
    if start > 0 && handle.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    }
    // (file, bytes left to send if bounded, when the file last grew)
    let state = (handle, limit, std::time::Instant::now(), conversion);
    let body = futures_util::stream::unfold(state, |(mut handle, left, mut grew, conversion)| async move {
        let mut buf = vec![0u8; STREAM_CHUNK];
        loop {
            if left == Some(0) {
                return None;
            }
            let want = left.map_or(STREAM_CHUNK, |l| l.min(STREAM_CHUNK as u64) as usize);
            match handle.read(&mut buf[..want]).await {
                Ok(0) => {
                    let phase = conversion.phase();
                    // The encoder's last bytes may have landed after the read above.
                    // A failed read here is not the end of the film.
                    if phase != Phase::Running {
                        match handle.read(&mut buf[..want]).await {
                            Ok(0) => {}
                            Ok(n) => {
                                buf.truncate(n);
                                return Some((Ok(Frame::data(Bytes::from(buf))), (handle, left.map(|l| l - n as u64), grew, conversion)));
                            }
                            Err(e) => return Some((Err(e), (handle, Some(0), grew, conversion))),
                        }
                    }
                    match phase {
                        Phase::Done => return None,
                        Phase::Failed => {
                            let e = std::io::Error::other("the conversion failed");
                            return Some((Err(e), (handle, Some(0), grew, conversion)));
                        }
                        // The encoder's own watchdog ends a stuck run; this is the server's, for a
                        // stream that stops growing with nothing reporting it.
                        Phase::Running if grew.elapsed() > LIVE_WAIT * 2 => {
                            let e = std::io::Error::other("the conversion stopped growing");
                            return Some((Err(e), (handle, Some(0), grew, conversion)));
                        }
                        Phase::Running => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
                    }
                }
                Ok(n) => {
                    grew = std::time::Instant::now();
                    buf.truncate(n);
                    return Some((Ok(Frame::data(Bytes::from(buf))), (handle, left.map(|l| l - n as u64), grew, conversion)));
                }
                Err(e) => return Some((Err(e), (handle, Some(0), grew, conversion))),
            }
        }
    });
    builder.body(BoxBody::new(StreamBody::new(body))).unwrap()
}

/// How long a reader of the growing stream waits for bytes that are not there yet before it is
/// answered without them.
const LIVE_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// `bytes=a-` or `bytes=a-b` of a stream whose length is not known: `(a, b)`. A suffix range
/// (`bytes=-n`) needs the length and is not one.
fn parse_live_range(value: &str) -> Option<(u64, Option<u64>)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    let (a, b) = spec.split(',').next()?.split_once('-')?;
    let start = a.trim().parse().ok()?;
    let end = match b.trim() {
        "" => None,
        b => Some(b.parse().ok()?),
    };
    Some((start, end))
}

pub(super) async fn ensure_server(
    service: &Arc<CastService>,
    device_ip: IpAddr,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    ensure_server_for(service, device_ip, || true).await
}

/// `ensure_server` for a caller that may stop being wanted while the listener is bound (`wanted`,
/// asked when it is committed).
async fn ensure_server_for(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    wanted: impl Fn() -> bool,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    let lan_ip = lan_ip_for(device_ip).ok_or("no usable network interface")?;

    {
        let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        match inner.server.as_ref() {
            Some(server) if server.ip == lan_ip => {
                return Ok((server.ip, server.port, server.shared.clone()));
            }
            Some(_) => {
                // Bound for a device on another subnet; that listener is of no
                // use to this TV.
                if let Some(server) = inner.server.take() {
                    server.halt();
                }
            }
            None => {}
        }
    }

    // This is the moment the Windows Defender prompt can appear — the first
    // non-loopback listen. It happens on picking a device, never at startup,
    // and the frontend warns before calling here.
    let listener = TcpListener::bind((lan_ip, 0))
        .await
        .map_err(|e| format!("cannot bind {lan_ip}: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("cannot read bound port: {e}"))?
        .port();

    let shared = Arc::new(ServeShared::new(lan_ip));
    let serve_shared = shared.clone();
    let task = crate::net_runtime::spawn(async move {
        // The connections belong to this task: when the server is stopped (the task aborted), the
        // set is dropped and every connection with it. Left to themselves they would live for as
        // long as a receiver kept them open, answering 404 for a token that is gone.
        let mut connections = tokio::task::JoinSet::new();
        loop {
            let Ok((stream, peer)) = listener.accept().await else {
                // A listener that cannot accept (out of descriptors) must not spin.
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                continue;
            };
            while connections.try_join_next().is_some() {}
            let shared = serve_shared.clone();
            connections.spawn(async move {
                let io = TokioIo::new(stream);
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(
                        io,
                        service_fn(move |req| {
                            let shared = shared.clone();
                            async move {
                                // An error, not an answer: hyper closes the connection unanswered.
                                if shared.stopped.load(Ordering::SeqCst) {
                                    return Err("stopped");
                                }
                                Ok(serve_cast(shared, req, peer.ip()).await)
                            }
                        }),
                    )
                    .await;
            });
        }
    });

    let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    commit_server(&mut inner.server, Server { ip: lan_ip, port, shared, task }, wanted)
}

/// Install a listener bound outside the lock, under it. Another call may have installed one while
/// this one was binding, and the slot is never simply overwritten — that would leave the other
/// caller's URL behind a listener nobody can reach to stop:
/// - one on the same address serves this caller too, and the new listener goes;
/// - a caller no longer wanted (a conversion a newer start replaced) installs nothing;
/// - otherwise the new listener replaces the old one, which is stopped.
fn commit_server(
    slot: &mut Option<Server>,
    candidate: Server,
    wanted: impl Fn() -> bool,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    if let Some(existing) = slot.as_ref().filter(|s| s.ip == candidate.ip) {
        candidate.halt();
        return Ok((existing.ip, existing.port, existing.shared.clone()));
    }
    if !wanted() {
        candidate.halt();
        return Err("canceled".into());
    }
    if let Some(old) = slot.take() {
        old.halt();
    }
    let answer = (candidate.ip, candidate.port, candidate.shared.clone());
    *slot = Some(candidate);
    Ok(answer)
}

/// Take the LAN server down and let go of what it was serving.
///
/// Factored out because **the DLNA transport ends through its own disconnect**
/// and used to leave this running: the token stayed valid and the file stayed
/// fetchable on the LAN after the session was over, which is precisely the
/// promise the one-file-behind-a-token design makes. Every transport that
/// borrows this server has to release it the same way.
pub(super) fn stop_server(server: Option<Server>) {
    let Some(server) = server else { return };
    server.halt();
    let reg = server
        .shared
        .reg
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take();
    // A conversion dies with the server that served it: no encoder goes on for nobody.
    // Taken out first: `stop` waits for ffmpeg, and the lock is not held through it.
    let live = server.shared.live.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some((_, conversion)) = live {
        conversion.stop();
    }
    // HLS segments are transient by contract — they die with the session, and
    // so does a subtitle converted for a DLNA renderer (never the viewer's own
    // file, which is served from where it lies).
    if let Some(reg) = reg {
        if reg.dir {
            let _ = std::fs::remove_dir_all(&reg.path);
        }
        if let Some(c) = reg.caption {
            if is_converted_caption(&c.path) {
                let _ = std::fs::remove_file(&c.path);
            }
        }
    }
}

/// Converted subtitles live under this dot-dir of the casting cache, like the
/// HLS sessions, and like them are transient: one session's worth at a time.
pub(crate) const CAPTION_DIR: &str = ".subs";

fn is_converted_caption(path: &std::path::Path) -> bool {
    path.parent()
        .and_then(|p| p.file_name())
        .is_some_and(|n| n == CAPTION_DIR)
}

/// Which of our addresses a device on `device_ip` would fetch from — the same
/// answer `ensure_server` binds to, exposed for the diagnosis, where "no
/// interface shares a subnet with it" is the whole explanation for a cast that
/// never starts.
pub(crate) fn lan_ip_for_device(device_ip: IpAddr) -> Option<IpAddr> {
    lan_ip_for(device_ip)
}

/// Release the LAN server on behalf of a transport with its own disconnect
/// path (DLNA). One entry point rather than handing out the private `Server`.
pub(crate) fn release_server(service: &Arc<CastService>) {
    let server = {
        let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.server.take()
    };
    stop_server(server);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idle_server(ip: IpAddr, port: u16) -> Server {
        let shared = Arc::new(ServeShared::new(ip));
        Server { ip, port, shared, task: crate::net_runtime::spawn(std::future::pending::<()>()) }
    }

    /// Two starts bind at once: the listener the later commit brings never replaces the one already
    /// installed for the same address, and one bound for a conversion that was replaced installs
    /// nothing at all.
    #[test]
    fn a_listener_bound_meanwhile_does_not_replace_the_installed_one() {
        let ip: IpAddr = "127.0.0.1".parse().unwrap();
        let other: IpAddr = "127.0.0.2".parse().unwrap();
        let mut slot = Some(idle_server(ip, 1000));
        // The stale start's listener, same address: the installed one answers for both.
        let (_, port, _) = commit_server(&mut slot, idle_server(ip, 2000), || false).unwrap();
        assert_eq!(port, 1000);
        assert_eq!(slot.as_ref().map(|s| s.port), Some(1000));
        // Another address, no longer wanted: canceled, and the installed one stays.
        assert_eq!(commit_server(&mut slot, idle_server(other, 3000), || false).err().as_deref(), Some("canceled"));
        assert_eq!(slot.as_ref().map(|s| s.port), Some(1000));
        // Another address, still wanted: it replaces the old one.
        let (_, port, _) = commit_server(&mut slot, idle_server(other, 4000), || true).unwrap();
        assert_eq!(port, 4000);
        assert_eq!(slot.as_ref().map(|s| s.port), Some(4000));
    }

    #[test]
    fn lan_ip_prefers_matching_subnet() {
        let candidates = [
            // A VPN TUN with a /32-ish mask that matches nothing.
            ("10.8.0.2".parse().unwrap(), "255.255.255.255".parse().unwrap()),
            // The real LAN interface.
            ("192.0.2.10".parse().unwrap(), "255.255.255.0".parse().unwrap()),
        ];
        let picked = pick_lan_ip(&candidates, "192.0.2.48".parse().unwrap());
        assert_eq!(picked, Some("192.0.2.10".parse().unwrap()));
        // No subnet matches: fall back to the first candidate rather than
        // refusing outright.
        let picked = pick_lan_ip(&candidates, "172.16.0.9".parse().unwrap());
        assert_eq!(picked, Some("10.8.0.2".parse().unwrap()));
    }

    /// What a receiver is told a file is, before it fetches a byte of it — a
    /// Cast receiver or a DLNA renderer refuses or mis-plays on a wrong type.
    /// By the extension, in any case; an unknown one is octet-stream.
    #[test]
    fn content_types_by_extension() {
        assert_eq!(cast_mime("Film.MP4"), "video/mp4");
        assert_eq!(cast_mime("clip.mov"), "video/mp4");
        assert_eq!(cast_mime("show.mkv"), "video/x-matroska");
        assert_eq!(cast_mime("song.opus"), "audio/ogg");
        assert_eq!(cast_mime("archive.rar"), "application/octet-stream");
        assert_eq!(cast_mime("Old.AVI"), "video/x-msvideo");
        assert_eq!(cast_mime("old.divx"), "video/divx");
        assert_eq!(cast_mime("rec.m2ts"), "video/mp2t");
        assert_eq!(cast_mime("dvd.vob"), "video/mpeg");
        assert_eq!(cast_mime_for(std::path::Path::new("/x/y/Z.M4V")), "video/mp4");

        assert_eq!(hls_mime("master.m3u8"), "application/x-mpegURL");
        assert_eq!(hls_mime("seg00012.ts"), "video/mp2t");
        assert_eq!(hls_mime("sub_ru.vtt"), "text/vtt");

        // DLNA's caption types: SAMI by its two extensions, WebVTT, and SubRip
        // for everything else, which is what a renderer that takes one takes.
        assert_eq!(caption_mime(std::path::Path::new("a.SMI")), "smi/caption");
        assert_eq!(caption_mime(std::path::Path::new("a.vtt")), "text/vtt");
        assert_eq!(caption_mime(std::path::Path::new("a.srt")), "text/srt");
        assert_eq!(caption_mime(std::path::Path::new("a")), "text/srt");
    }
}
