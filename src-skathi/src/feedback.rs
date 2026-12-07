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

/// A report can be a few megabytes before it is packed; on a slow upload that is seconds.
const TIMEOUT: Duration = Duration::from_secs(60);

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
    let packed = crate::net_runtime::spawn_blocking(move || gzip(body.as_bytes()))
        .await
        .map_err(|e| e.to_string())??;
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        // A redirect would carry the body somewhere the dialog did not name.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post(url())
        .header("content-type", "application/json")
        .header("content-encoding", "gzip")
        .body(packed)
        .send()
        .await
        .map_err(|e| {
            eprintln!("[feedback] not sent: {e}");
            // A timeout may come after the body went out: the intake may have kept it, and the
            // viewer is told so rather than told to send it again.
            if e.is_timeout() { "unconfirmed" } else { "unreachable" }.to_string()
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
    fn refusals_are_words_the_page_knows() {
        assert_eq!(refusal(429), "too_many");
        assert_eq!(refusal(413), "too_large");
        assert_eq!(refusal(400), "refused");
        assert_eq!(refusal(500), "refused");
    }
}
