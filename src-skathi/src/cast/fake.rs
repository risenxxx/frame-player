//! A Cast receiver for the tests, on loopback: TLS with a throwaway self-signed certificate
//! (`fixtures/`, made for this and good for nothing else), the four namespaces, LAUNCH, LOAD,
//! status, the heartbeat, volume, STOP and CLOSE, and the ways a real receiver fails. Like a real
//! one it **fetches the URL it is given**: a HEAD, a ranged GET and the whole file, and after a
//! SEEK a range from the matching offset; what it asked and what it got is in its log.
//!
//! Nothing here is on any network but loopback, and nothing here is a television.
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::rustls;

use super::castv2::wire;

const NS_CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
const NS_HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const NS_RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const NS_MEDIA: &str = "urn:x-cast:com.google.cast.media";
const APP: &str = "CC1AD845";
const TRANSPORT: &str = "web-1";
const SESSION: &str = "session-1";

/// How this receiver misbehaves.
#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) enum Fault {
    #[default]
    None,
    /// LAUNCH is answered with LAUNCH_ERROR.
    Launch,
    /// LOAD is answered with LOAD_FAILED, nothing fetched.
    Load,
    /// LOAD is accepted and nothing is ever fetched: a blocked media port.
    NoFetch,
    /// The connection is dropped right after LOAD.
    Vanish,
}

/// One request the receiver made of the URL it was given.
#[derive(Clone, Debug, serde::Serialize)]
pub(crate) struct Fetch {
    pub method: String,
    pub range: Option<String>,
    pub status: u16,
    pub content_range: Option<String>,
    pub content_length: Option<u64>,
    pub content_type: Option<String>,
    pub bytes: usize,
    /// FNV-1a of the body, so a test compares what arrived with the file without keeping it.
    pub hash: u64,
}

#[derive(Default, serde::Serialize)]
pub(crate) struct Log {
    /// Every message type received, in order (`receiver:LAUNCH`, `media:LOAD`…), heartbeats left out.
    pub messages: Vec<String>,
    pub loads: Vec<Value>,
    pub fetches: Vec<Fetch>,
    pub seeks: Vec<f64>,
    pub pings: u32,
    pub closed: bool,
}

pub(crate) struct FakeReceiver {
    pub addr: SocketAddr,
    pub log: Arc<Mutex<Log>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for FakeReceiver {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl FakeReceiver {
    /// The device as the picker would hand it to `connect`.
    pub fn device(&self) -> super::CastDeviceInfo {
        serde_json::from_value(json!({
            "id": "fake-cast", "name": "Test receiver", "model": "Fake",
            "ip": self.addr.ip().to_string(), "port": self.addr.port(), "video": true,
        }))
        .expect("a device")
    }

    pub fn messages(&self) -> Vec<String> {
        self.log.lock().unwrap().messages.clone()
    }

    pub fn fetches(&self) -> Vec<Fetch> {
        self.log.lock().unwrap().fetches.clone()
    }
}

pub(crate) fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0000_0100_0000_01b3))
}

/// One request as a receiver makes it, recorded.
pub(crate) async fn fetch(method: &str, url: &str, range: Option<&str>, headers: &[(&str, &str)]) -> Fetch {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = CLIENT.get_or_init(|| reqwest::Client::builder().no_proxy().build().expect("client"));
    let mut req = client.request(reqwest::Method::from_bytes(method.as_bytes()).expect("method"), url);
    if let Some(range) = range {
        req = req.header("Range", range);
    }
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut out = Fetch {
        method: method.into(),
        range: range.map(String::from),
        status: 0,
        content_range: None,
        content_length: None,
        content_type: None,
        bytes: 0,
        hash: 0,
    };
    let Ok(res) = req.timeout(std::time::Duration::from_secs(10)).send().await else {
        return out;
    };
    let text = |name: &str| res.headers().get(name).and_then(|v| v.to_str().ok()).map(String::from);
    out.status = res.status().as_u16();
    out.content_range = text("content-range");
    out.content_length = text("content-length").and_then(|v| v.parse().ok());
    out.content_type = text("content-type");
    let body = res.bytes().await.unwrap_or_default();
    out.bytes = body.len();
    out.hash = fnv(&body);
    out
}

fn tls() -> tokio_rustls::TlsAcceptor {
    let cert = rustls::pki_types::CertificateDer::from(include_bytes!("fixtures/fake-receiver-cert.der").to_vec());
    let key = rustls::pki_types::PrivateKeyDer::Pkcs8(include_bytes!("fixtures/fake-receiver-key.der").to_vec().into());
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("protocols")
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .expect("certificate");
    tokio_rustls::TlsAcceptor::from(Arc::new(config))
}

struct Player {
    launched: bool,
    volume: f64,
    muted: bool,
    /// The loaded media: its URL, its length in bytes, where it is, whether it plays.
    url: Option<String>,
    total: u64,
    time: f64,
    playing: bool,
}

const DURATION: f64 = 100.0;

pub(crate) async fn start(fault: Fault) -> FakeReceiver {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind loopback");
    let addr = listener.local_addr().expect("address");
    let log: Arc<Mutex<Log>> = Arc::default();
    let acceptor = tls();
    let sink = log.clone();
    let task = tokio::spawn(async move {
        loop {
            let Ok((tcp, _)) = listener.accept().await else { continue };
            let acceptor = acceptor.clone();
            let log = sink.clone();
            tokio::spawn(async move {
                // A probe that only connects (the device check's port test) ends here.
                let Ok(stream) = acceptor.accept(tcp).await else { return };
                serve(stream, fault, log.clone()).await;
                log.lock().unwrap().closed = true;
            });
        }
    });
    FakeReceiver { addr, log, task }
}

async fn send<W: AsyncWriteExt + Unpin>(wr: &mut W, source: &str, namespace: &str, payload: Value) -> bool {
    let frame = wire::encode(source, "sender-0", namespace, &payload.to_string());
    let mut msg = (frame.len() as u32).to_be_bytes().to_vec();
    msg.extend_from_slice(&frame);
    wr.write_all(&msg).await.is_ok() && wr.flush().await.is_ok()
}

fn receiver_status(p: &Player, request: &Value) -> Value {
    let apps = if p.launched {
        json!([{ "appId": APP, "sessionId": SESSION, "transportId": TRANSPORT, "displayName": "Default Media Receiver" }])
    } else {
        json!([])
    };
    json!({
        "type": "RECEIVER_STATUS", "requestId": request,
        "status": { "applications": apps, "volume": { "controlType": "attenuation", "level": p.volume, "muted": p.muted } },
    })
}

fn media_status(p: &Player, request: &Value, idle: Option<&str>) -> Value {
    let state = match idle {
        Some(_) => "IDLE",
        None if p.playing => "PLAYING",
        None => "PAUSED",
    };
    let mut entry = json!({
        "mediaSessionId": 1, "playerState": state, "currentTime": p.time, "playbackRate": 1,
        "media": { "contentId": p.url, "duration": DURATION },
    });
    if let Some(reason) = idle {
        entry["idleReason"] = json!(reason);
    }
    json!({ "type": "MEDIA_STATUS", "requestId": request, "status": [entry] })
}

async fn serve(stream: tokio_rustls::server::TlsStream<tokio::net::TcpStream>, fault: Fault, log: Arc<Mutex<Log>>) {
    let (mut rd, mut wr) = tokio::io::split(stream);
    let mut p = Player { launched: false, volume: 0.5, muted: false, url: None, total: 0, time: 0.0, playing: false };
    loop {
        let mut len = [0u8; 4];
        if rd.read_exact(&mut len).await.is_err() {
            return;
        }
        let mut buf = vec![0u8; u32::from_be_bytes(len) as usize];
        if rd.read_exact(&mut buf).await.is_err() {
            return;
        }
        let Some(msg) = wire::decode(&buf) else { continue };
        let payload: Value = serde_json::from_str(&msg.payload).unwrap_or(Value::Null);
        let kind = payload["type"].as_str().unwrap_or("").to_string();
        let request = payload["requestId"].clone();
        let short = msg.namespace.rsplit('.').next().unwrap_or("").to_string();
        if msg.namespace != NS_HEARTBEAT {
            log.lock().unwrap().messages.push(format!("{short}:{kind}"));
        }
        let ok = match (msg.namespace.as_str(), kind.as_str()) {
            (NS_HEARTBEAT, "PING") => {
                log.lock().unwrap().pings += 1;
                send(&mut wr, "receiver-0", NS_HEARTBEAT, json!({ "type": "PONG" })).await
            }
            (NS_CONNECTION, "CLOSE") if msg.destination == "receiver-0" => return,
            (NS_RECEIVER, "GET_STATUS") => send(&mut wr, "receiver-0", NS_RECEIVER, receiver_status(&p, &request)).await,
            (NS_RECEIVER, "LAUNCH") => {
                if fault == Fault::Launch {
                    send(&mut wr, "receiver-0", NS_RECEIVER, json!({ "type": "LAUNCH_ERROR", "requestId": request, "reason": "NOT_FOUND" })).await
                } else {
                    p.launched = true;
                    send(&mut wr, "receiver-0", NS_RECEIVER, receiver_status(&p, &request)).await
                }
            }
            (NS_RECEIVER, "SET_VOLUME") => {
                if let Some(level) = payload["volume"]["level"].as_f64() {
                    p.volume = level;
                }
                if let Some(muted) = payload["volume"]["muted"].as_bool() {
                    p.muted = muted;
                }
                send(&mut wr, "receiver-0", NS_RECEIVER, receiver_status(&p, &request)).await
            }
            (NS_RECEIVER, "STOP") => {
                p.launched = false;
                p.url = None;
                send(&mut wr, "receiver-0", NS_RECEIVER, receiver_status(&p, &request)).await
            }
            (NS_MEDIA, "LOAD") => {
                log.lock().unwrap().loads.push(payload.clone());
                let url = payload["media"]["contentId"].as_str().unwrap_or("").to_string();
                match fault {
                    Fault::Load => {
                        send(&mut wr, TRANSPORT, NS_MEDIA, json!({ "type": "LOAD_FAILED", "requestId": request })).await
                    }
                    Fault::Vanish => return,
                    Fault::NoFetch => {
                        p.url = Some(url);
                        p.playing = false;
                        let mut status = media_status(&p, &request, None);
                        status["status"][0]["playerState"] = json!("BUFFERING");
                        send(&mut wr, TRANSPORT, NS_MEDIA, status).await
                    }
                    _ => {
                        // What a receiver does with a URL: asks what it is, reads the head, reads it all.
                        let head = fetch("HEAD", &url, None, &[]).await;
                        p.total = head.content_length.unwrap_or(0);
                        let first = fetch("GET", &url, Some("bytes=0-99"), &[]).await;
                        let whole = fetch("GET", &url, None, &[]).await;
                        let failed = whole.status != 200;
                        log.lock().unwrap().fetches.extend([head, first, whole]);
                        p.url = Some(url);
                        p.time = payload["currentTime"].as_f64().unwrap_or(0.0);
                        p.playing = !failed;
                        if failed {
                            send(&mut wr, TRANSPORT, NS_MEDIA, json!({ "type": "LOAD_FAILED", "requestId": request })).await
                        } else {
                            send(&mut wr, TRANSPORT, NS_MEDIA, media_status(&p, &request, None)).await
                        }
                    }
                }
            }
            (NS_MEDIA, "GET_STATUS") if p.url.is_some() && fault != Fault::NoFetch => {
                send(&mut wr, TRANSPORT, NS_MEDIA, media_status(&p, &request, None)).await
            }
            (NS_MEDIA, "PLAY") | (NS_MEDIA, "PAUSE") => {
                p.playing = kind == "PLAY";
                send(&mut wr, TRANSPORT, NS_MEDIA, media_status(&p, &request, None)).await
            }
            (NS_MEDIA, "SEEK") => {
                p.time = payload["currentTime"].as_f64().unwrap_or(0.0);
                log.lock().unwrap().seeks.push(p.time);
                if let Some(url) = p.url.clone() {
                    // A seek is a new range from the matching offset, as on a television.
                    let from = ((p.time / DURATION).clamp(0.0, 0.99) * p.total as f64) as u64;
                    let got = fetch("GET", &url, Some(&format!("bytes={from}-")), &[]).await;
                    log.lock().unwrap().fetches.push(got);
                }
                send(&mut wr, TRANSPORT, NS_MEDIA, media_status(&p, &request, None)).await
            }
            (NS_MEDIA, "STOP") => {
                p.playing = false;
                send(&mut wr, TRANSPORT, NS_MEDIA, media_status(&p, &request, Some("CANCELED"))).await
            }
            _ => true,
        };
        // An answer that could not be sent (the sender has hung up) ends nothing: what it still
        // sent is read to the end.
        let _ = ok;
    }
}
