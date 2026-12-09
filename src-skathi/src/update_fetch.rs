//! One release file of the update, downloaded so that a bad connection costs time, not the download.
//!
//! Velopack's own `HttpSource` sets no timeout (`TimeoutMilliseconds: 0` is "never"), truncates the
//! `.partial` on every attempt, does not retry, and reports in steps of 5 %: a connection that dies
//! without a reset leaves the update "downloading" for ever, and one that drops at 60 MB starts again
//! at zero. [`fetch`] instead:
//!
//! - gives up on a connection after [`Limits::connect`], and on a transfer after [`Limits::idle`]
//!   without a byte (a per-read timeout, not one for the whole file: a slow line still finishes);
//! - tries again [`Limits::attempts`] times in a row with a doubling pause, the count starting over
//!   whenever an attempt brought bytes;
//! - resumes with `Range: bytes=N-` from what the `.partial` holds, and starts over when the server
//!   answers `200` (it ignored the range) or a `Content-Range` that does not start at N;
//! - resumes only a `.partial` it wrote itself for this very file: the marker beside it
//!   (`<partial>.resume`) names the file's SHA-256 and size. Velopack's delta patcher writes its output
//!   to the full package's `.partial` too, and that is not a prefix of anything;
//! - checks the size and the SHA-256 at the end, and starts over once if a resumed file does not match;
//! - reports every byte, so the page's percent moves smoothly and covers deltas as well.
//!
//! It runs on the host's network runtime (`net_runtime`), blocking the caller (Velopack's download,
//! on the update's own thread) until the file is whole or has failed.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long to wait and how often to try.
#[derive(Clone, Debug)]
pub struct Limits {
    pub connect: Duration,
    /// The longest a transfer may go without a byte.
    pub idle: Duration,
    /// Failed attempts in a row before the download fails.
    pub attempts: u32,
    /// The first pause between attempts; each next one doubles, up to [`MAX_BACKOFF`].
    pub backoff: Duration,
    /// Failed requests in all, progress or not, before the download fails: a host that keeps ending
    /// transfers after a few bytes each would otherwise be retried for as long as it trickles.
    pub total: u32,
    /// The longest the whole download may take, every attempt together; none: no bound. What came
    /// stays in the `.partial` with its marker, for another host or a later attempt to resume.
    pub deadline: Option<Duration>,
}

impl Default for Limits {
    fn default() -> Self {
        Self { connect: Duration::from_secs(15), idle: Duration::from_secs(30), attempts: 5, backoff: Duration::from_secs(1), total: u32::MAX, deadline: None }
    }
}

const MAX_BACKOFF: Duration = Duration::from_secs(16);

/// Times a download may throw away what it had and begin the file again (a server that ignores the
/// range, answers another one, or sends more than the file). Bytes won back after such a restart
/// reset the attempt count, so without this bound a server that does it every time would be retried
/// for ever.
const MAX_RESTARTS: u32 = 3;

/// What the file must be: its size (0: unknown) and its SHA-256 in hex (empty: not checked).
#[derive(Clone, Debug)]
pub struct Expect {
    pub size: u64,
    pub sha256: String,
}

impl Expect {
    fn key(&self) -> String {
        format!("{} {}", self.sha256.to_ascii_uppercase(), self.size)
    }
}

/// The marker that says a `.partial` is this downloader's, for this file.
pub fn marker_path(partial: &Path) -> PathBuf {
    let mut name = partial.file_name().unwrap_or_default().to_os_string();
    name.push(".resume");
    partial.with_file_name(name)
}

/// Forget a `.partial` and its marker (the delta patcher is about to write over it).
pub fn discard(partial: &Path) {
    let _ = std::fs::remove_file(partial);
    let _ = std::fs::remove_file(marker_path(partial));
}

/// How much of `partial` may be resumed: its length when the marker names this file and it is not
/// longer than the file should be, else 0.
fn resumable(partial: &Path, expect: &Expect) -> u64 {
    let Ok(marker) = std::fs::read_to_string(marker_path(partial)) else { return 0 };
    if marker.trim() != expect.key() {
        return 0;
    }
    match std::fs::metadata(partial) {
        Ok(m) if expect.size == 0 || m.len() <= expect.size => m.len(),
        _ => 0,
    }
}

/// The file's SHA-256, upper-case hex.
pub fn sha256_of(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        ctx.update(&buf[..n]);
    }
    Ok(ctx.finish().as_ref().iter().map(|b| format!("{b:02X}")).collect())
}

/// The whole file is there and is the one the feed names.
fn whole(partial: &Path, expect: &Expect) -> Result<bool, String> {
    let len = std::fs::metadata(partial).map_err(|e| e.to_string())?.len();
    if expect.size != 0 && len != expect.size {
        return Ok(false);
    }
    if expect.sha256.is_empty() {
        return Ok(true);
    }
    Ok(sha256_of(partial).map_err(|e| e.to_string())?.eq_ignore_ascii_case(&expect.sha256))
}

enum Failure {
    /// Worth another attempt (a timeout, a dropped connection, a 5xx).
    Again(String),
    /// Not (a 404, a full disk).
    Stop(String),
}

/// [`fetch_or_ran_out`] with the failure's words only: the tests' shorthand.
#[cfg(test)]
pub fn fetch(url: &str, partial: &Path, expect: &Expect, limits: &Limits, progress: &dyn Fn(u64)) -> Result<(), String> {
    fetch_or_ran_out(url, partial, expect, limits, progress).map_err(|f| f.0)
}

/// Downloads `url` into `partial`, resuming what an earlier attempt of this downloader left there.
/// `progress` gets the bytes of this file held so far, after every chunk. A failure says whether
/// the host only ran out of its share — the attempts, the
/// failures in all, or the deadline — rather than answering with something final (a refusal, a
/// file that does not match, endless restarts). One that ran out may well finish with more.
pub fn fetch_or_ran_out(
    url: &str,
    partial: &Path,
    expect: &Expect,
    limits: &Limits,
    progress: &dyn Fn(u64),
) -> Result<(), (String, bool)> {
    crate::net_runtime::block_on(async {
        match limits.deadline {
            None => fetch_async(url, partial, expect, limits, progress).await,
            Some(d) => tokio::time::timeout(d, fetch_async(url, partial, expect, limits, progress))
                .await
                .unwrap_or_else(|_| Err((format!("{url}: not done in {} s", d.as_secs()), true))),
        }
    })
}

async fn fetch_async(url: &str, partial: &Path, expect: &Expect, limits: &Limits, progress: &dyn Fn(u64)) -> Result<(), (String, bool)> {
    let final_ = |e: String| (e, false);
    let client = reqwest::Client::builder()
        .user_agent(concat!("FramePlayer2/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(limits.connect)
        .read_timeout(limits.idle)
        .build()
        .map_err(|e| final_(e.to_string()))?;

    let marker = marker_path(partial);
    let mut have = resumable(partial, expect);
    if have == 0 {
        discard(partial);
    }
    std::fs::write(&marker, expect.key()).map_err(|e| final_(format!("{}: {e}", marker.display())))?;
    progress(have);

    let mut checked_once = false;
    let mut fails = 0u32;
    let mut failed_in_all = 0u32;
    let mut restarts = 0u32;
    loop {
        let before = have;
        let done = if expect.size != 0 && have == expect.size {
            Ok(())
        } else {
            attempt(&client, url, partial, expect, &mut have, &mut restarts, progress).await
        };
        if restarts > MAX_RESTARTS {
            discard(partial);
            return Err(final_(format!("{url}: the server made the download start over {restarts} times")));
        }
        match done {
            Ok(()) => {
                if whole(partial, expect).map_err(final_)? {
                    let _ = std::fs::remove_file(&marker);
                    return Ok(());
                }
                if checked_once || before == 0 {
                    discard(partial);
                    return Err(final_(format!("{url}: the file does not match the feed")));
                }
                // A resumed file that does not match: whatever was there before was not a prefix of
                // this one after all. Once from the start.
                checked_once = true;
                discard(partial);
                std::fs::write(&marker, expect.key()).map_err(|e| final_(e.to_string()))?;
                have = 0;
                progress(0);
            }
            Err(Failure::Stop(e)) => return Err(final_(e)),
            Err(Failure::Again(e)) => {
                if have > before {
                    fails = 0;
                }
                fails += 1;
                failed_in_all += 1;
                if fails >= limits.attempts {
                    return Err((format!("{e} (after {fails} attempts)"), true));
                }
                if failed_in_all >= limits.total {
                    return Err((format!("{e} ({failed_in_all} failed requests in all)"), true));
                }
                let pause = limits.backoff.saturating_mul(1 << (fails - 1).min(8)).min(MAX_BACKOFF);
                tokio::time::sleep(pause).await;
            }
        }
    }
}

/// One request: from `*have` on, appended to `partial`.
async fn attempt(
    client: &reqwest::Client,
    url: &str,
    partial: &Path,
    expect: &Expect,
    have: &mut u64,
    restarts: &mut u32,
    progress: &dyn Fn(u64),
) -> Result<(), Failure> {
    let resumed = *have > 0;
    let mut req = client.get(url);
    if *have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={}-", *have));
    }
    let mut res = req.send().await.map_err(|e| Failure::Again(format!("{url}: {e}")))?;
    let status = res.status();
    let append = match status.as_u16() {
        206 => {
            let start = res
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("bytes "))
                .and_then(|v| v.split('-').next())
                .and_then(|v| v.trim().parse::<u64>().ok());
            if start != Some(*have) {
                // Not the range asked for: begin again, on the next attempt.
                *restarts += 1;
                *have = 0;
                truncate(partial)?;
                progress(0);
                return Err(Failure::Again(format!("{url}: answered a range from {start:?}, not {}", *have)));
            }
            true
        }
        200 => false,
        416 => {
            // Nothing after what is held: either it is all there (checked by the caller), or what is
            // held is longer than the file.
            if expect.size != 0 && *have >= expect.size {
                return Ok(());
            }
            *restarts += 1;
            *have = 0;
            truncate(partial)?;
            progress(0);
            return Err(Failure::Again(format!("{url}: 416")));
        }
        s if (500..600).contains(&s) || s == 408 || s == 429 => return Err(Failure::Again(format!("{url}: {status}"))),
        _ => return Err(Failure::Stop(format!("{url}: {status}"))),
    };
    if !append {
        if resumed {
            *restarts += 1;
        }
        *have = 0;
        progress(0);
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(partial)
        .map_err(|e| Failure::Stop(format!("{}: {e}", partial.display())))?;
    loop {
        match res.chunk().await {
            Ok(Some(bytes)) => {
                if expect.size != 0 && *have + bytes.len() as u64 > expect.size {
                    drop(file);
                    *restarts += 1;
                    *have = 0;
                    truncate(partial)?;
                    progress(0);
                    return Err(Failure::Again(format!("{url}: longer than the feed says")));
                }
                file.write_all(&bytes).map_err(|e| Failure::Stop(format!("{}: {e}", partial.display())))?;
                *have += bytes.len() as u64;
                progress(*have);
            }
            Ok(None) => break,
            Err(e) => {
                let _ = file.flush();
                return Err(Failure::Again(format!("{url}: {e}")));
            }
        }
    }
    file.flush().map_err(|e| Failure::Stop(e.to_string()))?;
    if expect.size != 0 && *have < expect.size {
        return Err(Failure::Again(format!("{url}: the connection ended at {} of {} bytes", *have, expect.size)));
    }
    Ok(())
}

fn truncate(partial: &Path) -> Result<(), Failure> {
    std::fs::File::create(partial).map(drop).map_err(|e| Failure::Stop(format!("{}: {e}", partial.display())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufRead;
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};

    /// What one connection of the test server does with the request.
    #[derive(Clone, Copy)]
    enum Serve {
        /// Honour a range; send the whole rest.
        Whole,
        /// Honour a range; send this many bytes of the rest, then close.
        Cut(usize),
        /// Honour a range; send this many bytes, then hold the connection without a byte.
        Stall(usize),
        /// Ignore the range: 200 and the whole file.
        IgnoreRange,
        /// Ignore the range: 200, then this many bytes, then close.
        IgnoreCut(usize),
        NotFound,
    }

    struct Server {
        url: String,
        /// The `Range` header of every request, in order (None: no header).
        ranges: Arc<Mutex<Vec<Option<String>>>>,
    }

    /// A one-file HTTP server on loopback: the n-th connection does `plan[n]` (the last one repeats).
    fn server(data: Vec<u8>, plan: Vec<Serve>) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file.nupkg", listener.local_addr().unwrap());
        let ranges = Arc::new(Mutex::new(Vec::new()));
        let seen = ranges.clone();
        std::thread::spawn(move || {
            for (i, conn) in listener.incoming().enumerate() {
                let Ok(conn) = conn else { continue };
                let how = plan[i.min(plan.len() - 1)];
                let range = read_request(&conn);
                seen.lock().unwrap().push(range.clone());
                let data = data.clone();
                std::thread::spawn(move || respond(conn, &data, range, how));
            }
        });
        Server { url, ranges }
    }

    fn read_request(conn: &TcpStream) -> Option<String> {
        let mut r = std::io::BufReader::new(conn.try_clone().unwrap());
        let mut range = None;
        loop {
            let mut line = String::new();
            if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                break;
            }
            if let Some(v) = line.to_ascii_lowercase().strip_prefix("range:") {
                range = Some(v.trim().to_string());
            }
        }
        range
    }

    fn respond(mut conn: TcpStream, data: &[u8], range: Option<String>, how: Serve) {
        let start = match (how, &range) {
            (Serve::IgnoreRange | Serve::IgnoreCut(_), _) | (_, None) => 0,
            (_, Some(r)) => r.trim_start_matches("bytes=").trim_end_matches('-').parse::<usize>().unwrap(),
        };
        if let Serve::NotFound = how {
            let _ = conn.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        }
        let rest = &data[start..];
        let head = if start > 0 {
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                rest.len(),
                start,
                data.len() - 1,
                data.len()
            )
        } else {
            format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", rest.len())
        };
        let _ = conn.write_all(head.as_bytes());
        match how {
            Serve::Cut(n) | Serve::IgnoreCut(n) => {
                let _ = conn.write_all(&rest[..n.min(rest.len())]);
                let _ = conn.flush();
                // Close without the rest: the client sees the body end early.
            }
            Serve::Stall(n) => {
                let _ = conn.write_all(&rest[..n.min(rest.len())]);
                let _ = conn.flush();
                std::thread::sleep(Duration::from_secs(5));
            }
            _ => {
                let _ = conn.write_all(rest);
            }
        }
    }

    fn data(n: usize) -> Vec<u8> {
        (0..n).map(|i| (i * 7 % 251) as u8).collect()
    }

    fn expect(d: &[u8]) -> Expect {
        let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
        ctx.update(d);
        Expect { size: d.len() as u64, sha256: ctx.finish().as_ref().iter().map(|b| format!("{b:02X}")).collect() }
    }

    fn fast() -> Limits {
        Limits { connect: Duration::from_secs(2), idle: Duration::from_millis(300), attempts: 4, backoff: Duration::from_millis(10), total: u32::MAX, deadline: None }
    }

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-update-fetch-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("FramePlayer2-full.partial")
    }

    fn progress_log() -> (Arc<Mutex<Vec<u64>>>, impl Fn(u64)) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let l = log.clone();
        (log, move |n| l.lock().unwrap().push(n))
    }

    #[test]
    fn a_connection_dropped_mid_file_is_resumed_from_where_it_ended() {
        let d = data(300_000);
        let s = server(d.clone(), vec![Serve::Cut(120_000), Serve::Whole]);
        let p = tmp("cut");
        let (log, progress) = progress_log();
        fetch(&s.url, &p, &expect(&d), &fast(), &progress).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
        let ranges = s.ranges.lock().unwrap().clone();
        assert_eq!(ranges, vec![None, Some("bytes=120000-".into())]);
        assert!(!marker_path(&p).exists(), "the marker goes once the file is whole");
        let log = log.lock().unwrap();
        assert!(log.windows(2).all(|w| w[0] <= w[1]), "progress never goes back: {log:?}");
        assert_eq!(*log.last().unwrap(), d.len() as u64);
    }

    #[test]
    fn a_stalled_transfer_times_out_and_resumes() {
        let d = data(200_000);
        let s = server(d.clone(), vec![Serve::Stall(50_000), Serve::Whole]);
        let p = tmp("stall");
        let t = std::time::Instant::now();
        fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap();
        assert!(t.elapsed() < Duration::from_secs(4), "the idle limit, not the server, ended the stall: {:?}", t.elapsed());
        assert_eq!(std::fs::read(&p).unwrap(), d);
        assert_eq!(s.ranges.lock().unwrap()[1].as_deref(), Some("bytes=50000-"));
    }

    #[test]
    fn a_deadline_ends_the_download_and_leaves_what_came_to_resume() {
        let d = data(200_000);
        // Bytes, then a stall inside the idle limit's reach would be retried; the deadline is shorter.
        let s = server(d.clone(), vec![Serve::Stall(60_000)]);
        let p = tmp("deadline");
        let e = expect(&d);
        let limits = Limits { idle: Duration::from_secs(10), deadline: Some(Duration::from_millis(500)), ..fast() };
        let t = std::time::Instant::now();
        let r = fetch(&s.url, &p, &e, &limits, &|_| {});
        assert!(r.is_err(), "{r:?}");
        assert!(t.elapsed() < Duration::from_secs(3), "{:?}", t.elapsed());
        assert_eq!(resumable(&p, &e), 60_000, "the bytes that came stay resumable");
        // Another host resumes them.
        let s2 = server(d.clone(), vec![Serve::Whole]);
        fetch(&s2.url, &p, &e, &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
        assert_eq!(*s2.ranges.lock().unwrap(), vec![Some("bytes=60000-".into())]);
    }

    #[test]
    fn a_partial_left_by_an_earlier_run_is_resumed() {
        let d = data(100_000);
        let e = expect(&d);
        let p = tmp("earlier");
        std::fs::write(&p, &d[..40_000]).unwrap();
        std::fs::write(marker_path(&p), e.key()).unwrap();
        let s = server(d.clone(), vec![Serve::Whole]);
        fetch(&s.url, &p, &e, &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
        assert_eq!(*s.ranges.lock().unwrap(), vec![Some("bytes=40000-".into())]);
    }

    #[test]
    fn a_partial_without_this_files_marker_is_not_resumed() {
        let d = data(100_000);
        let p = tmp("foreign");
        // What the delta patcher would leave: bytes that are no prefix of the file, and no marker.
        std::fs::write(&p, vec![0xAAu8; 30_000]).unwrap();
        let s = server(d.clone(), vec![Serve::Whole]);
        fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
        assert_eq!(*s.ranges.lock().unwrap(), vec![None]);
        // Another file's marker counts as none.
        std::fs::write(&p, &d[..10]).unwrap();
        std::fs::write(marker_path(&p), "ABCDEF 100000").unwrap();
        let s = server(d.clone(), vec![Serve::Whole]);
        fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap();
        assert_eq!(*s.ranges.lock().unwrap(), vec![None]);
    }

    #[test]
    fn a_resumed_file_that_does_not_match_is_downloaded_again_once() {
        let d = data(100_000);
        let e = expect(&d);
        let p = tmp("mismatch");
        std::fs::write(&p, vec![0x55u8; 40_000]).unwrap();
        std::fs::write(marker_path(&p), e.key()).unwrap();
        let s = server(d.clone(), vec![Serve::Whole]);
        fetch(&s.url, &p, &e, &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
        assert_eq!(*s.ranges.lock().unwrap(), vec![Some("bytes=40000-".into()), None]);
    }

    #[test]
    fn a_server_that_ignores_the_range_starts_the_file_over() {
        let d = data(100_000);
        let s = server(d.clone(), vec![Serve::Cut(30_000), Serve::IgnoreRange]);
        let p = tmp("ignore");
        fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
    }

    #[test]
    fn a_missing_file_fails_at_once_and_a_dead_server_after_the_attempts() {
        let d = data(1000);
        let s = server(d.clone(), vec![Serve::NotFound]);
        let p = tmp("missing");
        assert!(fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap_err().contains("404"));
        assert_eq!(s.ranges.lock().unwrap().len(), 1, "a 404 is not retried");

        // Every connection cut before a byte: the attempts run out.
        let s = server(d.clone(), vec![Serve::Cut(0)]);
        let err = fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap_err();
        assert!(err.contains("after 4 attempts"), "{err}");
        assert_eq!(s.ranges.lock().unwrap().len(), 4);
        // …which is running out, not an answer; a 404 is an answer.
        let s = server(d.clone(), vec![Serve::Cut(0)]);
        assert!(fetch_or_ran_out(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap_err().1, "attempts run out");
        let s = server(d.clone(), vec![Serve::NotFound]);
        assert!(!fetch_or_ran_out(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap_err().1, "a 404 is final");
    }

    #[test]
    fn a_server_that_always_makes_the_file_start_over_is_given_up_on() {
        // Each connection ignores the range and sends a little more than the last before it cuts:
        // every attempt brings bytes past the old mark (the attempt count starts over), and throws
        // the old ones away.
        let d = data(100_000);
        let plan = std::iter::once(Serve::Cut(30_000)).chain((4..10).map(|k| Serve::IgnoreCut(k * 10_000))).collect();
        let s = server(d.clone(), plan);
        let p = tmp("restarts");
        let err = fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap_err();
        assert!(err.contains("start over"), "{err}");
        assert!(s.ranges.lock().unwrap().len() <= 2 + MAX_RESTARTS as usize);
    }

    #[test]
    fn attempts_that_bring_bytes_do_not_use_up_the_count() {
        // Ten cuts of 10 kB each: far more failures than `attempts`, but each one moved forward.
        let d = data(100_000);
        let s = server(d.clone(), vec![Serve::Cut(10_000)]);
        let p = tmp("trickle");
        fetch(&s.url, &p, &expect(&d), &fast(), &|_| {}).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), d);
    }
}
