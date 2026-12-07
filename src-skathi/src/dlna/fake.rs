//! A UPnP MediaRenderer for the tests, on loopback: the device description, `GetProtocolInfo`,
//! AVTransport (`SetAVTransportURI`, `Play`, `Pause`, `Stop`, `Seek`, the two status actions) and
//! RenderingControl, with the habits of the television the rules were measured on switched on by
//! `Habits`. Like a real one it **fetches the URL it is given** the moment it is set: a HEAD, a
//! ranged GET and the whole file, the subtitle named in the metadata, and after a `Seek` a range
//! from the matching offset; what it asked and what it got is in its log.
//!
//! Nothing here is on any network but loopback, and nothing here is a television.
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::net::TcpListener;

use super::xml::{tag, unescape};
use crate::cast::fake::{fetch, Fetch};

/// What this renderer does that the plain protocol does not ask for.
#[derive(Clone, Copy, Default)]
pub(crate) struct Habits {
    /// `Play` is refused with 701 this many times while the renderer reports `TRANSITIONING`.
    pub play_refusals: u32,
    /// `Seek` while paused is refused with 501.
    pub no_paused_seek: bool,
    /// `REL_TIME` is refused with 710; `ABS_TIME` works.
    pub abs_time_only: bool,
    /// `SetAVTransportURI` is refused with 714.
    pub refuse_uri: bool,
    /// `GetVolume` is refused with 606.
    pub closed_volume: bool,
    /// The paths of the Samsung Tizen set: the description at `/dmr/description.xml`, the
    /// controls at `/upnp/control/AVTransport1` and its siblings. Nothing in the control URL
    /// says where the description is.
    pub samsung_paths: bool,
}

#[derive(Default, serde::Serialize)]
pub(crate) struct Log {
    /// Every action received, in order (`Seek REL_TIME 0:00:50` carries its arguments).
    pub actions: Vec<String>,
    pub uris: Vec<String>,
    /// The metadata of each load, unescaped once: the DIDL as the renderer's parser gets it.
    pub didl: Vec<String>,
    pub fetches: Vec<Fetch>,
    pub captions: Vec<Fetch>,
    /// `CaptionInfo.sec` of the video's answer to a request that asked for it.
    pub caption_header: Option<String>,
}

struct State {
    habits: Habits,
    transport: &'static str,
    uri: Option<String>,
    total: u64,
    time: f64,
    duration: f64,
    volume: u32,
    refusals_left: u32,
}

pub(crate) struct FakeRenderer {
    pub addr: SocketAddr,
    habits: Habits,
    pub log: Arc<Mutex<Log>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for FakeRenderer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl FakeRenderer {
    pub fn location(&self) -> String {
        let path = if self.habits.samsung_paths { "/dmr/description.xml" } else { "/desc.xml" };
        format!("http://{}{path}", self.addr)
    }

    /// A description of a MediaServer with no renderer in it: found, readable, nothing to push to.
    pub fn server_location(&self) -> String {
        format!("http://{}/server.xml", self.addr)
    }

    /// The device as the picker would hand it to `connect`.
    pub fn device(&self) -> super::DlnaDeviceInfo {
        super::DlnaDeviceInfo {
            id: "fake-dlna".into(),
            name: "Test renderer".into(),
            model: "Fake".into(),
            ip: self.addr.ip().to_string(),
            location: self.location(),
            control_url: format!("http://{}{}", self.addr, if self.habits.samsung_paths { "/upnp/control/AVTransport1" } else { "/av" }),
            rendering_url: Some(format!("http://{}{}", self.addr, if self.habits.samsung_paths { "/upnp/control/RenderingControl1" } else { "/rc" })),
            mimes: vec!["video/mp4".into(), "video/x-mkv".into()],
        }
    }

    pub fn actions(&self) -> Vec<String> {
        self.log.lock().unwrap().actions.clone()
    }
}

const DESCRIPTION: &str = r#"<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Test renderer</friendlyName><manufacturer>Fake</manufacturer><modelName>Loopback</modelName>
<UDN>uuid:fake-dlna</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL><SCPDURL>/av.xml</SCPDURL></service>
<service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/cm</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
</serviceList></device></root>"#;

/// The same renderer as a Samsung writes it: the description under `/dmr/`, the controls under
/// `/upnp/control/`, relative to the root.
const SAMSUNG_DESCRIPTION: &str = r#"<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Test renderer</friendlyName><manufacturer>Fake</manufacturer><modelName>Loopback</modelName>
<UDN>uuid:fake-dlna</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/RenderingControl1</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/upnp/control/ConnectionManager1</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/AVTransport1</controlURL><SCPDURL>/dmr/AVTransport1.xml</SCPDURL></service>
</serviceList></device></root>"#;

/// A MediaServer alone: a description that reads, and no AVTransport in it.
const SERVER_DESCRIPTION: &str = r#"<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
<friendlyName>Test server</friendlyName><UDN>uuid:fake-server</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><controlURL>/cd</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/cm</controlURL></service>
</serviceList></device></root>"#;

const SCPD: &str = "<scpd><actionList><action><name>SetAVTransportURI</name></action><action><name>Play</name></action>\
<action><name>Pause</name></action><action><name>Stop</name></action><action><name>Seek</name></action></actionList></scpd>";

const SINK: &str = "http-get:*:video/mp4:*,http-get:*:video/x-mkv:*,http-get:*:audio/mpeg:*";

fn hms(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    format!("{}:{:02}:{:02}", total / 3600, (total % 3600) / 60, total % 60)
}

fn answer(action: &str, service: &str, body: &str) -> Response<Full<Bytes>> {
    let xml = format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:{action}Response xmlns:u="{service}">{body}</u:{action}Response></s:Body></s:Envelope>"#
    );
    Response::builder().header("Content-Type", "text/xml").body(Full::new(Bytes::from(xml))).unwrap()
}

fn fault(code: u32, description: &str) -> Response<Full<Bytes>> {
    let xml = format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>{code}</errorCode><errorDescription>{description}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>"#
    );
    Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Full::new(Bytes::from(xml))).unwrap()
}

fn plain(status: StatusCode, body: &'static str) -> Response<Full<Bytes>> {
    Response::builder().status(status).header("Content-Type", "text/xml").body(Full::new(Bytes::from(body))).unwrap()
}

pub(crate) async fn start(habits: Habits) -> FakeRenderer {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind loopback");
    let addr = listener.local_addr().expect("address");
    let log: Arc<Mutex<Log>> = Arc::default();
    let state = Arc::new(Mutex::new(State {
        habits,
        transport: "NO_MEDIA_PRESENT",
        uri: None,
        total: 0,
        time: 0.0,
        duration: 0.0,
        volume: 30,
        refusals_left: habits.play_refusals,
    }));
    let sink = log.clone();
    let task = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { continue };
            let (state, log) = (state.clone(), sink.clone());
            tokio::spawn(async move {
                let service = service_fn(move |req| {
                    let (state, log) = (state.clone(), log.clone());
                    async move { Ok::<_, std::convert::Infallible>(handle(req, state, log).await) }
                });
                let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
            });
        }
    });
    FakeRenderer { addr, habits, log, task }
}

async fn handle(req: Request<hyper::body::Incoming>, state: Arc<Mutex<State>>, log: Arc<Mutex<Log>>) -> Response<Full<Bytes>> {
    let path = match req.uri().path() {
        // Samsung's control paths are the same services under other names.
        "/upnp/control/AVTransport1" => "/av".to_string(),
        "/upnp/control/ConnectionManager1" => "/cm".to_string(),
        "/upnp/control/RenderingControl1" => "/rc".to_string(),
        other => other.to_string(),
    };
    if req.method() == hyper::Method::GET {
        return match path.as_str() {
            "/desc.xml" => plain(StatusCode::OK, DESCRIPTION),
            "/dmr/description.xml" => plain(StatusCode::OK, SAMSUNG_DESCRIPTION),
            "/server.xml" => plain(StatusCode::OK, SERVER_DESCRIPTION),
            "/av.xml" | "/dmr/AVTransport1.xml" => plain(StatusCode::OK, SCPD),
            // An error page, as a television's web server writes one: a body that is not a description.
            _ => plain(StatusCode::NOT_FOUND, "<html><body><h1>404 Not Found</h1></body></html>"),
        };
    }
    let header = req.headers().get("SOAPAction").and_then(|v| v.to_str().ok()).unwrap_or("").trim_matches('"').to_string();
    let (service, action) = header.split_once('#').map(|(s, a)| (s.to_string(), a.to_string())).unwrap_or_default();
    let body = req.into_body().collect().await.map(|b| b.to_bytes()).unwrap_or_default();
    let body = String::from_utf8_lossy(&body).into_owned();
    let arg = |name: &str| tag(&body, name).map(unescape).unwrap_or_default();

    let mut line = action.clone();
    if action == "Seek" {
        line = format!("Seek {} {}", arg("Unit"), arg("Target"));
    }
    if action == "SetVolume" {
        line = format!("SetVolume {}", arg("DesiredVolume"));
    }
    log.lock().unwrap().actions.push(line);

    match (path.as_str(), action.as_str()) {
        ("/cm", "GetProtocolInfo") => answer(&action, &service, &format!("<Source></Source><Sink>{SINK}</Sink>")),
        ("/av", "SetAVTransportURI") => {
            if state.lock().unwrap().habits.refuse_uri {
                return fault(714, "Illegal MIME-type");
            }
            let uri = arg("CurrentURI");
            let didl = arg("CurrentURIMetaData");
            let duration = didl
                .split("duration=\"")
                .nth(1)
                .and_then(|d| d.split('"').next())
                .and_then(super::avtransport::parse_hms)
                .unwrap_or(0.0);
            // The subtitle the metadata names, and the one a Samsung asks the video's answer for.
            let caption = tag(&didl, "CaptionInfoEx").map(unescape);
            {
                let mut l = log.lock().unwrap();
                l.uris.push(uri.clone());
                l.didl.push(didl);
            }
            // What a renderer does with a URI: asks what it is, reads the head, reads it all.
            let head = fetch("HEAD", &uri, None, &[]).await;
            let total = head.content_length.unwrap_or(0);
            let first = fetch("GET", &uri, Some("bytes=0-99"), &[("getcaptionInfo.sec", "1")]).await;
            let whole = fetch("GET", &uri, None, &[]).await;
            let asked = reqwest::Client::builder().no_proxy().build().expect("client").head(&uri).header("getcaptionInfo.sec", "1").send().await.ok();
            let caption_header = asked.and_then(|r| r.headers().get("CaptionInfo.sec").and_then(|v| v.to_str().ok()).map(String::from));
            let sub = match &caption {
                Some(url) => Some(fetch("GET", url, None, &[]).await),
                None => None,
            };
            {
                let mut l = log.lock().unwrap();
                l.fetches.extend([head, first, whole]);
                l.captions.extend(sub);
                l.caption_header = caption_header;
            }
            let mut s = state.lock().unwrap();
            s.uri = Some(uri);
            s.total = total;
            s.time = 0.0;
            s.duration = duration;
            s.transport = "TRANSITIONING";
            answer(&action, &service, "")
        }
        ("/av", "Play") => {
            let mut s = state.lock().unwrap();
            if s.uri.is_none() {
                return fault(701, "Transition not available");
            }
            if s.refusals_left > 0 {
                s.refusals_left -= 1;
                return fault(701, "Transition not available");
            }
            s.transport = "PLAYING";
            answer(&action, &service, "")
        }
        ("/av", "Pause") => {
            state.lock().unwrap().transport = "PAUSED_PLAYBACK";
            answer(&action, &service, "")
        }
        ("/av", "Stop") => {
            let mut s = state.lock().unwrap();
            s.transport = if s.uri.is_some() { "STOPPED" } else { "NO_MEDIA_PRESENT" };
            answer(&action, &service, "")
        }
        ("/av", "Seek") => {
            let (uri, from) = {
                let mut s = state.lock().unwrap();
                if s.habits.no_paused_seek && s.transport == "PAUSED_PLAYBACK" {
                    return fault(501, "Action Failed");
                }
                if s.habits.abs_time_only && arg("Unit") == "REL_TIME" {
                    return fault(710, "Seek mode not supported");
                }
                s.time = super::avtransport::parse_hms(&arg("Target")).unwrap_or(0.0);
                let share = if s.duration > 0.0 { (s.time / s.duration).clamp(0.0, 0.99) } else { 0.0 };
                (s.uri.clone(), (share * s.total as f64) as u64)
            };
            if let Some(uri) = uri {
                // A seek is a new range from the matching offset, as on a television.
                let got = fetch("GET", &uri, Some(&format!("bytes={from}-")), &[]).await;
                log.lock().unwrap().fetches.push(got);
            }
            answer(&action, &service, "")
        }
        ("/av", "GetTransportInfo") => {
            let s = state.lock().unwrap();
            answer(&action, &service, &format!(
                "<CurrentTransportState>{}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus><CurrentSpeed>1</CurrentSpeed>",
                s.transport
            ))
        }
        ("/av", "GetPositionInfo") => {
            let s = state.lock().unwrap();
            answer(&action, &service, &format!(
                "<Track>1</Track><TrackDuration>{}</TrackDuration><RelTime>{}</RelTime><AbsTime>NOT_IMPLEMENTED</AbsTime>",
                hms(s.duration), hms(s.time)
            ))
        }
        ("/rc", "GetVolume") => {
            let s = state.lock().unwrap();
            if s.habits.closed_volume {
                return fault(606, "Action not authorized");
            }
            answer(&action, &service, &format!("<CurrentVolume>{}</CurrentVolume>", s.volume))
        }
        ("/rc", "SetVolume") => {
            state.lock().unwrap().volume = arg("DesiredVolume").parse().unwrap_or(0);
            answer(&action, &service, "")
        }
        ("/rc", "SetMute") => answer(&action, &service, ""),
        _ => fault(401, "Invalid Action"),
    }
}
