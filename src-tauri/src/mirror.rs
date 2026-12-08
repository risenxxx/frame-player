//! The project's own services by another road.
//!
//! Some networks cut every connection to the services' front (Cloudflare):
//! outright, or after the first few kilobytes, which from here looks like a
//! response whose body stops arriving. For those there is a mirror of each — a
//! proxy that forwards to the same service under the original name, so it is
//! the **same** service, not a second one: the same metadata cache, the same
//! counter.
//!
//! A request to one of them tries the road that worked last, and the other one
//! when it fails *as a network* — no connection within `CONNECT`, a pause of
//! `READ` with nothing arriving, a body cut short. A service that answers, even
//! with an error, has answered; the other road would reach the same service and
//! get the same answer. Which road worked is remembered for the session only:
//! a laptop that moves to another network asks again next launch, at the price
//! of one `CONNECT` or `READ`.
//!
//! Only the project's own addresses have a mirror. A self-hosted proxy goes
//! where its setting says and nowhere else.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

/// How long a connection may take before the other road is tried.
const CONNECT: Duration = Duration::from_secs(3);
/// How long a response may go without a byte arriving. Longer than `CONNECT`
/// because the metadata proxy may be asking TMDB for an answer it has not
/// cached, which is a round trip of its own.
const READ: Duration = Duration::from_secs(6);
/// The whole of one attempt.
const TOTAL: Duration = Duration::from_secs(15);

struct Pair {
    primary: &'static str,
    mirror: &'static str,
    /// The mirror first, for the rest of the session.
    via_mirror: AtomicBool,
}

static PAIRS: [Pair; 2] = [
    Pair {
        primary: "https://frameplayer.app",
        mirror: "https://mirror.frameplayer.app",
        via_mirror: AtomicBool::new(false),
    },
    Pair {
        primary: "https://tmdb.frameplayer.app",
        mirror: "https://tmdb-mirror.frameplayer.app",
        via_mirror: AtomicBool::new(false),
    },
];

fn pair_of(base: &str) -> Option<&'static Pair> {
    let base = base.trim_end_matches('/');
    PAIRS.iter().find(|p| p.primary == base || p.mirror == base)
}

/// The bases to try for `base`, in order: itself alone when it has no mirror,
/// otherwise the road that worked last first.
pub fn roads(base: &str) -> Vec<&str> {
    match pair_of(base) {
        None => vec![base],
        Some(p) if p.via_mirror.load(Ordering::Relaxed) => vec![p.mirror, p.primary],
        Some(p) => vec![p.primary, p.mirror],
    }
}

/// The base the next request to `base` would try first — what the frontend
/// builds a poster's address from, so an `<img>` takes the road the metadata
/// took.
pub fn preferred(base: &str) -> String {
    roads(base)[0].to_string()
}

fn settle(base: &str, used: &str) {
    if let Some(p) = pair_of(base) {
        let mirror = used == p.mirror;
        if p.via_mirror.swap(mirror, Ordering::Relaxed) != mirror {
            eprintln!("[mirror] {} now goes by {used}", p.primary);
        }
    }
}

/// The client for these requests: `CONNECT` and `READ` are what turn "the
/// network cut it" into an error quickly enough to try the other road.
pub fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
            .connect_timeout(CONNECT)
            .read_timeout(READ)
            .timeout(TOTAL)
            .build()
            .unwrap_or_default()
    })
}

/// One request to `base`, by whichever road reaches it: `build` makes the
/// request for a given base. The answer is the status and the whole body — read
/// here, because a body cut partway is exactly the failure this exists for.
pub async fn fetch<F>(base: &str, build: F) -> Result<(reqwest::StatusCode, Vec<u8>), String>
where
    F: Fn(&str) -> reqwest::RequestBuilder,
{
    by_roads(base, build, true).await
}

/// As `fetch`, for a request that must not arrive twice (a count): the other
/// road is tried only when the first one never connected. Once a connection
/// was made the request may have been delivered with only its answer lost, and
/// sending it again by the mirror would count it twice; the caller's own retry
/// (next launch) is the way back from that.
pub async fn fetch_once<F>(base: &str, build: F) -> Result<(reqwest::StatusCode, Vec<u8>), String>
where
    F: Fn(&str) -> reqwest::RequestBuilder,
{
    by_roads(base, build, false).await
}

async fn by_roads<F>(base: &str, build: F, repeatable: bool) -> Result<(reqwest::StatusCode, Vec<u8>), String>
where
    F: Fn(&str) -> reqwest::RequestBuilder,
{
    let mut last = String::new();
    for road in roads(base) {
        match attempt(build(road)).await {
            Ok(answer) => {
                settle(base, road);
                return Ok(answer);
            }
            Err(Failure { message, connected }) => {
                last = message;
                if connected && !repeatable {
                    break;
                }
            }
        }
    }
    Err(last)
}

struct Failure {
    message: String,
    /// Whether a connection was made before it failed, i.e. whether the
    /// request may have reached the service.
    connected: bool,
}

async fn attempt(request: reqwest::RequestBuilder) -> Result<(reqwest::StatusCode, Vec<u8>), Failure> {
    let response = request.send().await.map_err(|e| Failure {
        connected: !e.is_connect(),
        message: e.to_string(),
    })?;
    let status = response.status();
    let body = response.bytes().await.map_err(|e| Failure {
        message: e.to_string(),
        connected: true,
    })?;
    Ok((status, body.to_vec()))
}

/// Where a poster or anything else the frontend loads itself should go for
/// `base` this session.
#[tauri::command]
pub fn mirror_preferred(base: String) -> String {
    preferred(&base)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_addresses_have_a_mirror() {
        assert_eq!(roads("https://tmdb.example"), vec!["https://tmdb.example"]);
        assert_eq!(roads("https://frameplayer.app.evil.example"), vec!["https://frameplayer.app.evil.example"]);
    }

    #[test]
    fn the_road_that_worked_goes_first() {
        let tmdb = "https://tmdb.frameplayer.app";
        let mirror = "https://tmdb-mirror.frameplayer.app";
        assert_eq!(roads(&format!("{tmdb}/")), vec![tmdb, mirror]);
        settle(tmdb, mirror);
        assert_eq!(roads(tmdb), vec![mirror, tmdb]);
        assert_eq!(preferred(tmdb), mirror);
        settle(tmdb, tmdb);
        assert_eq!(roads(tmdb), vec![tmdb, mirror]);
    }
}
