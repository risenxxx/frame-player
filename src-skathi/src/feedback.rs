//! Sending a problem report or a feature request to the player's own intake,
//! `frameplayer.app/api/feedback` (the site's worker, `site/feedback/` in the repository).
//!
//! The page builds the body from what the viewer read in the report dialog and pressed Send on —
//! their words, an optional email, and for a problem the issue report already redacted over its
//! assembled text (`redact.ts`) — and nothing here adds to it, reads it or filters it: one place
//! redacts, and it is the page's. This side only packs it (gzip: a report is mostly log) and posts
//! it. Nothing is sent that the viewer did not press Send on, and nothing is retried later.
//!
//! The answer is the intake's short id, which the dialog shows so the viewer can quote it; an
//! error is a short word the page tells apart (`too_many`, `too_large`, `refused`, `unreachable`,
//! `unconfirmed`).
use std::io::Write;
use std::time::Duration;

use flate2::write::GzEncoder;
use flate2::Compression;

const URL: &str = "https://frameplayer.app/api/feedback";

/// The whole request, from the first byte to the answer's last. A report is at most a couple of
/// megabytes once packed (the intake's cap); 45 s is 45 KB/s for that, and the page waits a little
/// longer than this for the answer (`host/catalog.ts`), so the host's word comes first.
const TIMEOUT: Duration = Duration::from_secs(45);
/// A server that cannot even be reached is said at once rather than after the whole timeout.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Where reports go. `FP_FEEDBACK_URL` points a development build at a local `wrangler dev`; a
/// release build ignores it, so the dialog's promise of where the words go holds whatever the
/// environment a copy was started with.
fn url() -> String {
    if cfg!(debug_assertions) {
        if let Some(u) = std::env::var("FP_FEEDBACK_URL").ok().filter(|u| !u.is_empty()) {
            return u;
        }
    }
    URL.to_string()
}

fn gzip(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(body.len() / 8), Compression::default());
    encoder.write_all(body).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

/// The error word for an answer that is not a 201.
fn refusal(status: u16) -> &'static str {
    match status {
        429 => "too_many",
        413 => "too_large",
        _ => "refused",
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Sent {
    pub id: String,
}

pub async fn send(body: String) -> Result<Sent, String> {
    send_to(&url(), body, TIMEOUT, CONNECT_TIMEOUT).await
}

/// Every outcome is one line of the log, with its reason; what was sent, and the reference, never
/// are: the log goes into the next report.
async fn send_to(url: &str, body: String, timeout: Duration, connect: Duration) -> Result<Sent, String> {
    // On the sending thread (catalog_module.rs), which waits for nothing else.
    let packed = gzip(body.as_bytes()).map_err(|e| {
        eprintln!("[feedback] not sent: could not pack it: {e}");
        e
    })?;
    eprintln!("[feedback] sending: {} KiB, {} KiB packed", body.len().div_ceil(1024), packed.len().div_ceil(1024));
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(timeout)
        .connect_timeout(connect)
        // A redirect would carry the body somewhere the dialog did not name.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| {
            eprintln!("[feedback] not sent: no client: {e}");
            e.to_string()
        })?;
    let res = client
        .post(url)
        .header("content-type", "application/json")
        .header("content-encoding", "gzip")
        .body(packed)
        .send()
        .await
        .map_err(|e| {
            let word = failure(e.is_connect(), e.is_timeout());
            eprintln!("[feedback] not sent ({word}): {e}");
            word.to_string()
        })?;
    let status = res.status().as_u16();
    if status != 201 {
        let why = res.text().await.unwrap_or_default();
        eprintln!("[feedback] refused: {status} {}", why.chars().take(80).collect::<String>());
        return Err(refusal(status).into());
    }
    // A 201 is the intake's word that it kept the report. An answer that cannot be read after it
    // is still a delivery, so the viewer is not sent to send it again: an empty id says "sent,
    // with no reference".
    let sent = res.json::<Sent>().await.unwrap_or_else(|e| {
        eprintln!("[feedback] sent, but the answer was unreadable: {e}");
        Sent { id: String::new() }
    });
    // The reference stays out of the log: the log goes into the next report, and the id is the
    // viewer's to quote or not.
    eprintln!("[feedback] sent");
    Ok(sent)
}

/// The error word for a request that got no answer. A connection never made sent nothing; a
/// timeout after it may come after the body went out — the intake may have kept it, and the viewer
/// is told so rather than told to send it again.
fn failure(connect: bool, timeout: bool) -> &'static str {
    if timeout && !connect {
        "unconfirmed"
    } else {
        "unreachable"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_packed_body_unpacks_to_itself() {
        let body = "x".repeat(100_000);
        let packed = gzip(body.as_bytes()).unwrap();
        assert!(packed.len() < 1_000, "log-like text packs small: {}", packed.len());
        let mut out = String::new();
        flate2::read::GzDecoder::new(&packed[..]).read_to_string(&mut out).unwrap();
        assert_eq!(out, body);
    }

    #[test]
    fn a_connection_never_made_is_unreachable_and_a_late_answer_unconfirmed() {
        assert_eq!(failure(true, true), "unreachable");
        assert_eq!(failure(false, true), "unconfirmed");
        assert_eq!(failure(false, false), "unreachable");
    }

    /// A server that takes the request and never answers (the endless "Sending…" of a report that
    /// did not arrive): the send ends at its timeout, with the word the page tells apart.
    #[test]
    fn a_server_that_never_answers_ends_at_the_timeout() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let held = std::thread::spawn(move || {
            // Read what comes and say nothing, until the client gives up and closes.
            let (mut s, _) = listener.accept().unwrap();
            // Bounded, so that the test cannot hang on its own server.
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buf = [0u8; 4096];
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let t0 = std::time::Instant::now();
        let r = rt.block_on(send_to(
            &format!("http://{addr}/api/feedback"),
            "test payload, not a report".into(),
            Duration::from_millis(600),
            Duration::from_millis(300),
        ));
        assert_eq!(r.err().as_deref(), Some("unconfirmed"));
        assert!(t0.elapsed() < Duration::from_secs(5), "{:?}", t0.elapsed());
        // The given-up connection lives in the runtime's tasks: dropping it closes the socket.
        drop(rt);
        held.join().unwrap();
    }

    #[test]
    fn refusals_are_words_the_page_knows() {
        assert_eq!(refusal(429), "too_many");
        assert_eq!(refusal(413), "too_large");
        assert_eq!(refusal(400), "refused");
        assert_eq!(refusal(500), "refused");
    }
}
