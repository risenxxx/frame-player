//! Subtitle search and download through the OpenSubtitles REST API.
//!
//! **Began as version 1's `src-tauri/src/opensubtitles.rs`** and is version 2's own since. What
//! differs: no Tauri (the work runs on `net_runtime.rs` and is answered by `subtitles_module.rs`);
//! one HTTP client with the `User-Agent` on it instead of one per request; the paths are version 2's
//! (`commands::data_dir` for the replacement key, `commands::cache_dir` for a subtitle with nowhere
//! else to go, `.opensubtitles-key` beside this crate for a developer's key); the account is kept by
//! `credentials.rs` under version 2's own identifier, so version 1's keychain items are never read;
//! the file hash is `commands::movie_hash`, the one a room compares copies by; and `release_hash`
//! stays in `commands.rs`, where `native:mpv` answered it before this port.
//!
//! Everything here follows what the live API actually answered on 2026-08-03,
//! not what the documentation implies — several details differ and each one
//! changes the code:
//!
//! * **The rate limit is 5 requests per second**, not the 1/s our research
//!   assumed (`ratelimit-limit: 5`, with `ratelimit-remaining` counting down
//!   and `ratelimit-reset: 1`). That is why a search may safely make a second
//!   request when the first one comes back empty.
//! * **Searching is not quota'd at all; downloading is.** Anonymous callers get
//!   5 downloads per 24 h per IP, an account 10–1000 — and a consumer marked
//!   *Under Development* gets 100/day with **no user authentication whatsoever**
//!   (measured: an anonymous `POST /download` returned 200 with
//!   `remaining: 99`). So the download button works before anybody signs in,
//!   and signing in is what raises the ceiling rather than what unlocks the
//!   feature.
//! * A hash search marks its results with `moviehash_match`, which is the only
//!   trustworthy "this is for your exact file" signal — a text query is fuzzy
//!   enough that searching "interstellar" puts a documentary *about* the film
//!   first.
//! * The `User-Agent` must name the application and version; the `Api-Key`
//!   header goes on every request, search included.
//!
//! The API key identifies the *application*, never the user: OpenSubtitles bans
//! apps that make their users register their own keys. It is therefore shipped
//! with the binary, cannot be a secret, and is deliberately replaceable without
//! a release — see `api_key`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

const API: &str = "https://api.opensubtitles.com/api/v1";
const TIMEOUT: Duration = Duration::from_secs(15);

/// The application and its version, as the API asks: the version of the build (`FP_VERSION`, which
/// the build scripts export to cargo as well), the crate's without one.
fn user_agent() -> String {
    format!("FramePlayer v{}", option_env!("FP_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")))
}

/// One client for every conversation with the API and its download links. HTTPS only, redirects
/// included: the requests carry the key and the account's token, and the answers are files mpv opens.
fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(user_agent())
            .timeout(TIMEOUT)
            .https_only(true)
            .build()
            .unwrap_or_else(|_| reqwest::Client::builder().https_only(true).build().unwrap_or_default())
    })
}

/// `work` on the blocking pool: the keychain (which may prompt) and the disk.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    crate::net_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

/// The application's API key, looked up in the order that lets it be replaced
/// without shipping a new build.
///
/// 1. `<data folder>/opensubtitles.key` — where a key delivered through the same
///    signed channel as the update feed would land. A leaked key costs
///    *availability* (abuse gets it revoked and the feature dies for everyone at
///    once), so being able to swap it in an afternoon is the whole mitigation.
/// 2. The developer's own key next to the crate (`src-skathi/.opensubtitles-key`),
///    debug builds only — it is not in the repository and must never reach one.
/// 3. Compiled in from the CI secret (`FP_OPENSUBTITLES_KEY`). This is what a
///    release actually carries.
fn api_key() -> Option<String> {
    let dev = cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".opensubtitles-key"));
    key_from(&crate::commands::data_dir(), dev.as_deref(), option_env!("FP_OPENSUBTITLES_KEY"))
}

fn key_from(data: &Path, dev: Option<&Path>, built_in: Option<&str>) -> Option<String> {
    let cleaned = |s: &str| {
        let s = s.trim();
        (!s.is_empty()).then(|| s.to_string())
    };
    let read = |path: &Path| std::fs::read_to_string(path).ok().and_then(|k| cleaned(&k));
    read(&data.join("opensubtitles.key"))
        .or_else(|| dev.and_then(read))
        .or_else(|| built_in.and_then(cleaned))
}

const NO_KEY: &str = "no API key";

#[derive(serde::Serialize, Debug)]
pub struct SubtitleHit {
    file_id: i64,
    file_name: String,
    language: String,
    release: String,
    /// The film or episode this belongs to, as OpenSubtitles knows it.
    movie: String,
    year: Option<i64>,
    /// For an episode: the series it belongs to, and which episode it is. The
    /// `title` of an episode result is usually just "Episode 3", so without the
    /// parent title a list of them says nothing at all.
    parent: String,
    season: Option<i64>,
    episode: Option<i64>,
    downloads: i64,
    /// Matched by the file's own hash — the same release, already in sync.
    hash_match: bool,
    hearing_impaired: bool,
    from_trusted: bool,
    /// Machine output. Shown because it is usually worth avoiding, not hidden,
    /// because for a rare language it may be all there is.
    ai_translated: bool,
    fps: Option<f64>,
    uploader: String,
}

#[derive(serde::Serialize, Debug)]
pub struct SearchResult {
    items: Vec<SubtitleHit>,
    /// `"hash"` — these are matches for this exact file. `"title"` — they are
    /// not, whatever the request contained.
    ///
    /// Derived from the results rather than from what was sent, and that
    /// distinction is the whole fix for the first version's worst behavior:
    /// **the API answers a hash-and-query request with the union of both**
    /// (measured: hash alone 11 results, all matching; the same hash with an
    /// unrelated query 50 results, still 11 matching), so "we sent a hash"
    /// says nothing about what came back. It claimed a file match over a list
    /// of unrelated films.
    match_kind: &'static str,
    /// The file's hash was looked up and matched nothing. This is the
    /// interesting negative: it means OpenSubtitles has nothing for this exact
    /// release, which is worth saying rather than quietly showing title guesses.
    hash_tried: bool,
    /// Suppressed because the file sits in a private folder: the hash names
    /// what is being watched as surely as a stored position does.
    hash_blocked: bool,
    total: i64,
}

fn parse_hits(body: &Value) -> Vec<SubtitleHit> {
    let Some(data) = body.get("data").and_then(|d| d.as_array()) else {
        return Vec::new();
    };
    data.iter()
        .filter_map(|item| {
            let a = item.get("attributes")?;
            // Multi-CD releases exist and the second file is the second half of
            // the film, not an alternative — take the first and let the release
            // name say what it is.
            let file = a.get("files")?.as_array()?.first()?;
            let feature = a.get("feature_details");
            let name = |v: Option<&Value>, k: &str| {
                v.and_then(|v| v.get(k)).and_then(|v| v.as_str()).unwrap_or_default().to_string()
            };
            let flag = |k: &str| a.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
            let number = |k: &str| feature.and_then(|f| f.get(k)).and_then(|v| v.as_i64());
            Some(SubtitleHit {
                file_id: file.get("file_id")?.as_i64()?,
                file_name: name(Some(file), "file_name"),
                language: name(Some(a), "language"),
                release: name(Some(a), "release"),
                movie: {
                    let title = name(feature, "movie_name");
                    if title.is_empty() {
                        name(feature, "title")
                    } else {
                        title
                    }
                },
                year: number("year"),
                parent: name(feature, "parent_title"),
                season: number("season_number"),
                episode: number("episode_number"),
                downloads: a.get("download_count").and_then(|v| v.as_i64()).unwrap_or(0),
                hash_match: flag("moviehash_match"),
                hearing_impaired: flag("hearing_impaired"),
                from_trusted: flag("from_trusted"),
                ai_translated: flag("ai_translated") || flag("machine_translated"),
                fps: a.get("fps").and_then(|v| v.as_f64()).filter(|f| *f > 0.0),
                uploader: name(a.get("uploader"), "name"),
            })
        })
        .collect()
}

/// A failed request, kept structured until the last moment.
///
/// The daily download allowance is spent is **HTTP 406** — measured, by
/// exhausting a production key: five downloads answer 200 with `remaining`
/// counting down, and the sixth returns 406 with `remaining: -1`, a
/// human-readable `message` and `reset_time`. The rate limit is a different
/// thing entirely (5 requests a second, its own `RateLimit-*` headers), so the
/// two must not be collapsed into one "request failed".
#[derive(Debug)]
struct ApiFailure {
    status: u16,
    /// The API's own words when it has any, and it usually does — including
    /// when the quota renews, which is the one thing worth telling the viewer.
    message: String,
    reset: Option<String>,
}

impl ApiFailure {
    fn is_quota(&self) -> bool {
        self.status == 406
    }
}

/// For the paths that still speak in strings.
impl From<ApiFailure> for String {
    fn from(failure: ApiFailure) -> Self {
        if failure.message.is_empty() {
            failure.status.to_string()
        } else {
            format!("{}: {}", failure.status, failure.message)
        }
    }
}

/// What the page is told when a call fails. `kind` is what the download's
/// handler branches on: a spent quota is not an error to apologize for, it is a
/// state with a way out (wait, or sign in for a larger allowance). Every other
/// call's handler reads `message` alone.
#[derive(Debug, PartialEq)]
pub struct SubsError {
    pub kind: &'static str,
    pub message: String,
    pub reset: Option<String>,
}

impl From<ApiFailure> for SubsError {
    fn from(failure: ApiFailure) -> Self {
        SubsError {
            kind: if failure.is_quota() { "quota" } else { "other" },
            reset: failure.reset.clone(),
            message: String::from(failure),
        }
    }
}

impl From<String> for SubsError {
    fn from(message: String) -> Self {
        SubsError { kind: "other", message, reset: None }
    }
}

impl From<&str> for SubsError {
    fn from(message: &str) -> Self {
        SubsError::from(message.to_string())
    }
}

/// A failure of ours rather than the server's — no status, no reset time.
fn local_failure(message: String) -> ApiFailure {
    ApiFailure { status: 0, message, reset: None }
}

/// Turn a failed response into something the UI can show. The API puts a
/// human-readable reason in `message` or `errors` often enough to be worth
/// preferring over a bare status code.
fn api_error(status: u16, body: &str) -> ApiFailure {
    let parsed = serde_json::from_str::<Value>(body).ok();
    let text = |v: &Value, key: &str| v.get(key).and_then(|m| m.as_str()).map(|s| s.trim().to_string());
    let message = parsed
        .as_ref()
        .and_then(|v| {
            text(v, "message").or_else(|| {
                let errors = v.get("errors")?.as_array()?;
                let joined: Vec<_> = errors.iter().filter_map(|e| e.as_str()).collect();
                (!joined.is_empty()).then(|| joined.join("; "))
            })
        })
        .unwrap_or_default();
    ApiFailure { status, message, reset: parsed.as_ref().and_then(|v| text(v, "reset_time")) }
}

/// The answer's body as JSON, or the API's refusal.
async fn read_json(response: reqwest::Response) -> Result<Value, ApiFailure> {
    let status = response.status();
    let body = response.text().await.map_err(|e| local_failure(e.to_string()))?;
    if !status.is_success() {
        return Err(api_error(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|e| local_failure(e.to_string()))
}

async fn get_json(key: &str, params: &[(&str, String)]) -> Result<Value, ApiFailure> {
    let url = reqwest::Url::parse_with_params(&format!("{API}/subtitles"), params)
        .map_err(|e| local_failure(e.to_string()))?;
    let response = http()
        .get(url)
        .header("Api-Key", key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| local_failure(e.to_string()))?;
    read_json(response).await
}

async fn post_json(key: &str, base: &str, path: &str, token: Option<&str>, body: &Value) -> Result<Value, ApiFailure> {
    let mut request = http()
        .post(format!("{base}{path}"))
        .header("Api-Key", key)
        .header("Accept", "application/json")
        .json(body);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request.send().await.map_err(|e| local_failure(e.to_string()))?;
    read_json(response).await
}

/// What the page searches by.
#[derive(serde::Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub languages: String,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
}

/// The request by the file's hash: that alone, with `moviehash_match=only`.
fn hash_params(languages: &str, hash: u64) -> Vec<(&'static str, String)> {
    let mut params = language_param(languages);
    params.push(("moviehash", format!("{hash:016x}")));
    // Belt and braces on top of asking by hash alone: `only` tells the API
    // to drop anything that is not a match for this file.
    params.push(("moviehash_match", "only".into()));
    params
}

/// The request by the typed title.
fn title_params(languages: &str, query: &str, season: Option<i64>, episode: Option<i64>) -> Vec<(&'static str, String)> {
    let mut params = language_param(languages);
    params.push(("query", query.to_string()));
    // The numbers are what reach a series at all. Measured: "the day of the
    // jackal" alone returns the 1973 FILM, and with season/episode it returns
    // 122 subtitles for the 2024 series — the same query, a different work.
    // `year` is not a substitute: tried, and it answered with 10 000 results of
    // "Empty Movie (SubScene)".
    if let (Some(season), Some(episode)) = (season, episode) {
        params.push(("season_number", season.to_string()));
        params.push(("episode_number", episode.to_string()));
    }
    params
}

/// An empty language filter means "any" and has to be *absent*: sending
/// `languages=` is a malformed value rather than a wildcard.
fn language_param(languages: &str) -> Vec<(&'static str, String)> {
    if languages.is_empty() {
        Vec::new()
    } else {
        vec![("languages", languages.to_string())]
    }
}

/// `"hash"` when any result is a match for the file, whatever was asked.
fn match_kind(items: &[SubtitleHit]) -> &'static str {
    if items.iter().any(|i| i.hash_match) {
        "hash"
    } else {
        "title"
    }
}

/// What a hash search found for the file, and how many: only the hits flagged as a match, whatever
/// `moviehash_match=only` was supposed to leave out. None flagged is the empty answer, and the
/// title search follows it as it follows an empty one.
fn hash_hits(body: &Value) -> (Vec<SubtitleHit>, i64) {
    let mut items = parse_hits(body);
    let all = items.len();
    items.retain(|i| i.hash_match);
    items.sort_by_key(|i| std::cmp::Reverse(i.downloads));
    let total = if items.len() == all { body.get("total_count").and_then(|v| v.as_i64()).unwrap_or(0) } else { items.len() as i64 };
    (items, total)
}

/// Search by the file's hash, by a typed query, or both.
///
/// The hash is only computed for a local file that is **not** in a private
/// folder: sending it names what is being watched to a third party just as
/// surely as storing a position does, which makes this one of the places the
/// privacy roots have to be enforced (beside the position store, the resume
/// snapshot and the thumbnail cache). A typed query is the user's own words and
/// stays available there — what is refused is the automatic part.
pub async fn subs_search(q: SearchQuery) -> Result<SearchResult, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;

    let local = q.path.filter(|p| !p.contains("://"));
    let hash_blocked = local.as_deref().is_some_and(crate::thumbs::is_private);
    let hash = match local {
        Some(p) if !hash_blocked => blocking(move || crate::commands::movie_hash(Path::new(&p)).ok().map(|(h, _)| h))
            .await
            .ok()
            .flatten(),
        _ => None,
    };

    let query = q.query.map(|q| q.trim().to_string()).filter(|q| !q.is_empty());
    if hash.is_none() && query.is_none() {
        return Err("nothing to search by".into());
    }

    // The two searches are deliberately **sequential and separate**, never one
    // request carrying both. Sent together the API returns the union, so the
    // answer cannot be attributed: a hash matching 11 subtitles plus an
    // unrelated query came back as 50 results with no way to tell, from the
    // request, that 39 of them were about a different film entirely.
    let mut hash_tried = false;
    if let Some(h) = hash {
        hash_tried = true;
        let body = get_json(&key, &hash_params(&q.languages, h)).await?;
        let (items, total) = hash_hits(&body);
        if !items.is_empty() {
            return Ok(SearchResult { match_kind: match_kind(&items), items, hash_tried, hash_blocked, total });
        }
    }

    // Nothing for this exact file — which is the normal case for anything but a
    // well-known release. The typed title is the fallback, and the UI is told
    // plainly that this is what happened.
    let Some(text) = query else {
        return Ok(SearchResult { items: Vec::new(), match_kind: "hash", hash_tried, hash_blocked, total: 0 });
    };
    let body = get_json(&key, &title_params(&q.languages, &text, q.season, q.episode)).await?;
    let mut items = parse_hits(&body);
    let total = body.get("total_count").and_then(|v| v.as_i64()).unwrap_or(0);

    // The API's own relevance order is not usable as-is: "interstellar" puts a
    // documentary *about* the film above subtitles for the film.
    items.sort_by_key(|i| std::cmp::Reverse(i.downloads));

    // Derived from what came back, not from what was asked. A stray
    // `moviehash_match` here would be the API's doing and is still the truth.
    Ok(SearchResult { match_kind: match_kind(&items), items, hash_tried, hash_blocked, total })
}

// ---- The account ----------------------------------------------------------
//
// Signing in is an *upgrade*, never a gate: measured, downloading works with no
// account at all (5 a day per IP, 100 for a consumer in development). What an
// account buys is the ceiling — 10 to 1000 a day depending on rank — so the
// panel works signed out and says what signing in would change.
//
// What is stored, and where, follows from what it costs to lose. The **token**
// goes into the system's credential store by default: it expires by itself, can
// be revoked from the site, and without it the viewer signs in again for
// practically every film, since it lasts 24 h with no refresh endpoint. The
// **password** is stored only when explicitly asked for, because it is the most
// sensitive thing this application will ever hold and is very likely reused
// elsewhere; what it buys is silent re-login once the token expires.
//
// Neither ever touches localStorage or a file of ours.

/// The credential store's service: `app.frameplayer2.opensubtitles` (`credentials.rs`), two items.
const STORE: &str = "opensubtitles";
const STORE_SESSION: &str = "session";
const STORE_PASSWORD: &str = "password";

#[derive(Clone, serde::Serialize, serde::Deserialize, Debug, PartialEq)]
struct Session {
    username: String,
    token: String,
    /// VIP accounts are answered by a different host, handed to us at login.
    /// Ignoring it works until someone with a VIP account wonders why their
    /// 1000 downloads behave like 20.
    #[serde(default)]
    base_url: Option<String>,
}

/// The session as this run knows it. `loaded` turns true once the store was read, so a caller that
/// comes while the first read runs waits for it on the lock (rather than going out anonymously);
/// `generation` counts every change of the session, so a renewal or a 401 that began under one
/// session cannot write over, or clear, the one a sign-in or a sign-out put there since.
struct SessionState {
    loaded: bool,
    session: Option<Session>,
    generation: u64,
}

static STATE: std::sync::Mutex<SessionState> = std::sync::Mutex::new(SessionState { loaded: false, session: None, generation: 0 });

fn state() -> std::sync::MutexGuard<'static, SessionState> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The session, from memory or — once per run — from the credential store, and the generation it
/// belongs to.
///
/// Blocking: on macOS a keychain read can put a prompt on screen, and the lock is held across it so
/// that every other caller waits for the answer. Callers run it on the blocking pool.
fn session_now() -> (Option<Session>, u64) {
    let mut st = state();
    if !st.loaded {
        st.session = crate::credentials::get(STORE, STORE_SESSION)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Session>(&raw).ok());
        st.loaded = true;
    }
    (st.session.clone(), st.generation)
}

/// Keeps `session`, unless it was renewed from generation `from` and the session has changed since
/// (a sign-out, a sign-in): then nothing is written and the answer is `None`. Otherwise whether the
/// store took it. A refusal is not fatal — the session still works until the app quits — but it
/// must be reported rather than silently turning "stay signed in" into a lie.
fn remember_session(session: &Session, from: Option<u64>) -> Option<bool> {
    let mut st = state();
    if from.is_some_and(|g| g != st.generation) {
        return None;
    }
    st.session = Some(session.clone());
    st.loaded = true;
    st.generation += 1;
    let kept = serde_json::to_string(session).is_ok_and(|raw| crate::credentials::set(STORE, STORE_SESSION, &raw).is_ok());
    if !kept {
        // The one stored before (another account's, perhaps) must not be what the next launch
        // restores: dropped as best it can be, and the refusal is `keychain_failed` either way.
        let _ = crate::credentials::delete(STORE, STORE_SESSION);
    }
    Some(kept)
}

/// Drops the session, in memory and in the store; with `from`, only if it is still the session of
/// that generation (a 401 on a token a sign-in has replaced since clears nothing).
fn forget_session(from: Option<u64>) -> Result<(), String> {
    let mut st = state();
    if from.is_some_and(|g| g != st.generation) {
        return Ok(());
    }
    st.session = None;
    st.loaded = true;
    st.generation += 1;
    crate::credentials::delete(STORE, STORE_SESSION)
}

/// The remembered password, kept together with the account it is for: one left behind by an
/// earlier account (a sign-in interrupted between its two writes, a deletion the store refused) is
/// never sent with another account's name.
#[derive(serde::Serialize, serde::Deserialize)]
struct StoredPassword {
    username: String,
    password: String,
}

fn stored_password(username: &str) -> Option<String> {
    let raw = crate::credentials::get(STORE, STORE_PASSWORD).ok().flatten()?;
    let stored = serde_json::from_str::<StoredPassword>(&raw).ok()?;
    (stored.username == username).then_some(stored.password)
}

fn keep_password(username: &str, password: &str) -> bool {
    let stored = StoredPassword { username: username.to_string(), password: password.to_string() };
    serde_json::to_string(&stored).is_ok_and(|raw| crate::credentials::set(STORE, STORE_PASSWORD, &raw).is_ok())
}

fn forget_password() -> Result<(), String> {
    crate::credentials::delete(STORE, STORE_PASSWORD)
}

/// The host to talk to. VIP accounts are served by their own, and the login
/// response is the only place that is announced.
fn base_for(session: Option<&Session>) -> String {
    session
        .and_then(|s| s.base_url.clone())
        .map(|host| {
            // Always HTTPS: the token goes to this host. An `http://` it was given is asked over HTTPS.
            let host = host.trim_end_matches('/');
            let host = host.strip_prefix("https://").or_else(|| host.strip_prefix("http://")).unwrap_or(host);
            format!("https://{host}/api/v1")
        })
        .unwrap_or_else(|| API.to_string())
}

#[derive(serde::Serialize, Default, Debug, PartialEq)]
pub struct AccountInfo {
    signed_in: bool,
    username: Option<String>,
    /// A password is in the store, so an expired token renews itself.
    remembered_password: bool,
    /// Downloads a day this account is entitled to, and how many are left.
    allowed_downloads: Option<i64>,
    remaining_downloads: Option<i64>,
    level: Option<String>,
    /// The store refused to keep the session: it lasts until the app quits.
    /// Said out loud rather than discovered at the next launch.
    keychain_failed: bool,
}

/// The session a `/login` answer carries, for `username`.
fn session_from_login(username: &str, body: &Value) -> Option<Session> {
    Some(Session {
        username: username.to_string(),
        token: body.get("token")?.as_str()?.to_string(),
        base_url: body.get("base_url").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

/// The allowance and level of an account, from a `/login` answer's `user` or `/infos/user`'s `data`.
fn fill_allowance(info: &mut AccountInfo, user: Option<&Value>) {
    let field = |k: &str| user.and_then(|u| u.get(k));
    info.allowed_downloads = field("allowed_downloads").and_then(|v| v.as_i64());
    info.remaining_downloads = field("remaining_downloads").and_then(|v| v.as_i64());
    info.level = field("level").and_then(|v| v.as_str()).map(|s| s.to_string());
}

/// Sign in. `remember_password` is the explicit opt-in described above; the
/// token is kept either way.
///
/// Note the endpoint's own rate limit is **1 request per second** (measured —
/// the search endpoint allows 5), so nothing here may retry in a loop.
pub async fn subs_login(username: String, password: String, remember_password: bool) -> Result<AccountInfo, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;
    let body = post_json(&key, API, "/login", None, &serde_json::json!({ "username": username, "password": password }))
        .await?;
    let session = session_from_login(&username, &body).ok_or("no token in the response")?;

    // A sign-in replaces whatever session there was: no generation to check.
    let (kept, password_kept, password_failed) = blocking({
        let session = session.clone();
        let username = username.clone();
        move || {
            let kept = remember_session(&session, None).unwrap_or(false);
            let (password_kept, password_failed) = if remember_password {
                let ok = keep_password(&username, &password);
                (ok, !ok)
            } else {
                match forget_password() {
                    Ok(()) => (false, false),
                    // Refused: what stays is said as it is — remembered when it is this account's.
                    Err(_) => (stored_password(&username).is_some(), true),
                }
            };
            (kept, password_kept, password_failed)
        }
    })
    .await
    .unwrap_or((false, false, true));

    // Said as the store answered: a password it refused to keep is not remembered, one it refused
    // to forget is, and either refusal is the same `keychain_failed` the token's is. The sign-in
    // itself stands either way.
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(username),
        remembered_password: password_kept,
        keychain_failed: !kept || password_failed,
        ..Default::default()
    };
    fill_allowance(&mut info, body.get("user"));
    Ok(info)
}

/// Sign out: tell the server to revoke the token, then drop both secrets.
///
/// The local half runs whatever the server says — a token we can no longer use
/// is exactly what "signed out" means, and leaving it in the store because the
/// network was down would be the wrong way round.
///
/// Both items are deleted whatever happens to the other, and the session is gone from memory at once;
/// a store that refused either is said as the failure, so the viewer still sees the account and can
/// sign out again, which retries the deletions.
pub async fn subs_logout() -> Result<AccountInfo, SubsError> {
    let (session, _) = blocking(session_now).await.unwrap_or((None, 0));
    if let (Some(key), Some(session)) = (api_key(), session.as_ref()) {
        let base = base_for(Some(session));
        let _ = post_json(&key, &base, "/logout", Some(&session.token), &serde_json::json!({})).await;
    }
    blocking(forget_both).await??;
    Ok(AccountInfo::default())
}

/// The sign-out's local half: both deletions attempted, the first refusal said.
fn forget_both() -> Result<(), String> {
    let session = forget_session(None);
    let password = forget_password();
    session.and(password).map_err(|e| format!("the sign-in could not be removed from the system's store: {e}"))
}

/// The current state, for the panel. With `refresh` it also asks the server for
/// the live quota — worth doing when the panel opens, and never worth a
/// download to find out.
pub async fn subs_account(refresh: bool) -> Result<AccountInfo, SubsError> {
    let (session, generation, has_password) = blocking(account_now).await.unwrap_or((None, 0, false));

    let Some(session) = session else {
        return Ok(AccountInfo::default());
    };
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(session.username.clone()),
        remembered_password: has_password,
        ..Default::default()
    };
    if !refresh {
        return Ok(info);
    }
    let Some(key) = api_key() else {
        return Ok(info);
    };

    let response = http()
        .get(format!("{}/infos/user", base_for(Some(&session))))
        .header("Api-Key", &key)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {}", session.token))
        .send()
        .await;
    let Ok(response) = response else { return Ok(info) };

    // An expired token is the expected end of every session: 24 h, no refresh
    // endpoint. With a remembered password that is invisible; without one the
    // panel simply shows the signed-out state again.
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Some((renewed, _)) = renew(&key, &session.username, generation).await {
            return Ok(renewed);
        }
        let _ = blocking(move || forget_session(Some(generation))).await;
        // A sign-in made meanwhile is the state now, not the expired one.
        let (now, _) = blocking(session_now).await.unwrap_or((None, 0));
        let mut info = AccountInfo::default();
        if let Some(now) = now {
            info.signed_in = true;
            info.username = Some(now.username);
        }
        return Ok(info);
    }
    let body = response.json::<Value>().await.ok();
    // A sign-out or a sign-in while the server answered: the account read is the session that was,
    // and the state now is said instead.
    let (now, now_generation, now_password) = blocking(account_now).await.unwrap_or((None, 0, false));
    if now_generation != generation {
        return Ok(AccountInfo {
            signed_in: now.is_some(),
            username: now.map(|s| s.username),
            remembered_password: now_password,
            ..Default::default()
        });
    }
    fill_allowance(&mut info, body.as_ref().and_then(|b| b.get("data")));
    Ok(info)
}

/// The session, its generation, and whether a password is remembered for its account. Blocking.
fn account_now() -> (Option<Session>, u64, bool) {
    let (session, generation) = session_now();
    let has_password = session.as_ref().is_some_and(|s| stored_password(&s.username).is_some());
    (session, generation, has_password)
}

/// Sign in again with the remembered password, if there is one. Returns `None`
/// when there is nothing to try, or when the session of generation `from` was
/// replaced or signed out while this ran (nothing is written then). With the
/// answer, the renewed session itself: the same account's, for a retry.
async fn renew(key: &str, username: &str, from: u64) -> Option<(AccountInfo, Session)> {
    let password = blocking({
        let username = username.to_string();
        move || stored_password(&username)
    })
    .await
    .ok()
    .flatten()?;
    let body = post_json(key, API, "/login", None, &serde_json::json!({ "username": username, "password": password }))
        .await
        .ok()?;
    let session = session_from_login(username, &body)?;
    let kept = blocking({
        let session = session.clone();
        move || remember_session(&session, Some(from))
    })
    .await
    .ok()
    .flatten()?;
    let mut info = AccountInfo {
        signed_in: true,
        username: Some(username.to_string()),
        remembered_password: true,
        keychain_failed: !kept,
        ..Default::default()
    };
    fill_allowance(&mut info, body.get("user"));
    Some((info, session))
}

#[derive(serde::Serialize, Debug)]
pub struct DownloadResult {
    /// Where it landed, for mpv's `sub-add`.
    path: String,
    /// Downloads left today. Anonymous callers get 5 per IP, an account 10–1000,
    /// and a consumer in development 100 — so this is worth showing rather than
    /// discovering when it runs out.
    remaining: Option<i64>,
    /// Human-readable time until the quota renews, straight from the API.
    reset: Option<String>,
    /// The file's SHA-256, lower-case hex: what `subs_delete_file` checks the
    /// file at `path` against, so a file the viewer put there since is not ours.
    sha256: String,
}

/// Fetch one subtitle file and put it next to the video.
///
/// Two steps, and the first is the one that is quota'd: `POST /download` does
/// not return the file, it returns a **short-lived link** to it. The file then
/// comes with a plain GET and no key at all — over HTTPS only, as everything here.
///
/// It is saved as `<video name>.<language>.<ext>` in the video's own folder,
/// which is what makes it stick: mpv's `sub-auto=fuzzy` picks up anything whose
/// name starts with the video's, so the subtitle is there by itself the next
/// time the episode is opened, with nothing remembered on our side. A folder
/// that cannot be written to (a read-only share, a mounted image) falls back to
/// our cache directory — the subtitle still loads, it just will not be found
/// again automatically.
///
/// A private folder is deliberately **not** special-cased here: downloading is
/// an explicit act, and putting the file where the viewer asked for it is the
/// point. What privacy governs is the automatic hash lookup in `subs_search`.
pub async fn subs_download(file_id: i64, video_path: Option<String>, language: String) -> Result<DownloadResult, SubsError> {
    let key = api_key().ok_or(NO_KEY)?;

    // Signed in, the download is charged to the account and its larger quota;
    // signed out it goes against the anonymous per-IP allowance. Both work,
    // which is why there is no check here for being signed in.
    let (session, generation) = blocking(session_now).await.unwrap_or((None, 0));
    let request = serde_json::json!({ "file_id": file_id });
    let attempt = post_json(&key, &base_for(session.as_ref()), "/download", session.as_ref().map(|s| s.token.as_str()), &request)
        .await;
    let ticket = match attempt {
        Ok(ticket) => ticket,
        // A token that expired mid-session: renew it once if a password is
        // remembered, otherwise fall back to the anonymous quota rather
        // than failing outright — the viewer asked for a subtitle, not for
        // a lecture about tokens.
        // Retried for the account it was asked for and no other: renewed, with that account's new
        // token; otherwise anonymously — a session a sign-in put there meanwhile is another
        // account, and its quota is not this download's to spend.
        Err(e) if e.status == 401 && session.is_some() => {
            let username = session.as_ref().map(|s| s.username.clone()).unwrap_or_default();
            let mut renewed = renew(&key, &username, generation).await.map(|(_, session)| session);
            if renewed.is_none() {
                // A renewal that ran alongside, for this same account, may have replaced it already:
                // that one is used. Any other session is left alone.
                let old = session.as_ref().map(|s| s.token.clone());
                let (now, _) = blocking(session_now).await.unwrap_or((None, 0));
                renewed = now.filter(|s| s.username == username && Some(&s.token) != old.as_ref());
                if renewed.is_none() {
                    let _ = blocking(move || forget_session(Some(generation))).await;
                }
            }
            post_json(&key, &base_for(renewed.as_ref()), "/download", renewed.as_ref().map(|s| s.token.as_str()), &request)
                .await?
        }
        Err(e) => return Err(e.into()),
    };

    let link = ticket.get("link").and_then(|v| v.as_str()).ok_or("no download link in the response")?;
    if !reqwest::Url::parse(link).is_ok_and(|url| url.scheme() == "https") {
        return Err("the download link is not HTTPS".into());
    }
    let remote_name = ticket.get("file_name").and_then(|v| v.as_str()).unwrap_or("subtitle.srt").to_string();

    let bytes = http()
        .get(link)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    let extension = download_extension(&remote_name);
    let language = name_part(&language, "sub");
    let cache = crate::commands::cache_dir().join("subtitles");
    let sha256 = sha256_hex(&bytes);
    let target = blocking(move || save(video_path.as_deref(), &language, &extension, &remote_name, &cache, &bytes)).await??;

    Ok(DownloadResult {
        path: target.to_string_lossy().to_string(),
        remaining: ticket.get("remaining").and_then(|v| v.as_i64()),
        reset: ticket.get("reset_time").and_then(|v| v.as_str()).map(|s| s.to_string()),
        sha256,
    })
}

/// The extension the saved file gets: the remote name's when it is a text subtitle format mpv
/// reads, `srt` (what the API converts to by default) otherwise — never one the system would open as
/// something else.
fn download_extension(remote_name: &str) -> String {
    const TEXT: [&str; 6] = ["srt", "ass", "ssa", "vtt", "sub", "smi"];
    Path::new(remote_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .filter(|e| TEXT.contains(&e.as_str()))
        .unwrap_or_else(|| "srt".to_string())
}

/// `text` (the provider's, never trusted as a path) as one piece of a file name: separators, the
/// characters Windows refuses and control characters become `_`, outer dots and spaces go, at most
/// 64 characters; `fallback` when nothing is left.
fn name_part(text: &str, fallback: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .take(64)
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

fn sha256_hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// Extensions this call will delete. Not a formality: the path comes from
/// the page, and a delete-by-path call that takes any path is a way to
/// remove the video itself by getting one argument wrong.
const SUBTITLE_EXTENSIONS: [&str; 8] = ["srt", "ass", "ssa", "sub", "vtt", "idx", "sup", "smi"];

/// Delete a subtitle file this player downloaded, if it is still the file it
/// downloaded: `sha256` is the download's (`DownloadResult`).
///
/// Only ever called for a path the page recorded as ours (see
/// `frameplayer.subs`), because a subtitle the viewer made or corrected is not
/// ours to remove. The extension check is the second lock on the same door, and
/// the content the third: a file the viewer put at that path since (a corrected
/// copy saved over it, another download moved there) answers `changed` and is
/// left where it is; the page then only detaches the track.
pub fn subs_delete_file(path: &str, sha256: &str) -> Result<(), String> {
    let file = Path::new(path);
    let ok = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .is_some_and(|e| SUBTITLE_EXTENSIONS.contains(&e.as_str()));
    if !ok {
        return Err("not a subtitle file".into());
    }
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    if !sha256.eq_ignore_ascii_case(&sha256_hex(&bytes)) {
        return Err(CHANGED.into());
    }
    std::fs::remove_file(file).map_err(|e| e.to_string())
}

/// What `subs_delete_file` answers for a file that is no longer the one downloaded.
pub const CHANGED: &str = "changed";

/// Writes the subtitle beside the video if that folder takes it, into `cache`
/// otherwise, and answers where. Every name is created exclusively, so nothing
/// is ever written over — a subtitle already sitting there may be one the viewer
/// made or corrected — and a name taken between the look and the write is simply
/// the next one. Creating the file is the test of the folder, too: a folder can
/// be listable and still refuse a file (a read-only mount, a share without write
/// permission), and the metadata does not always say so.
fn save(video: Option<&str>, language: &str, extension: &str, remote_name: &str, cache: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let local = video.filter(|p| !p.contains("://")).map(Path::new);
    if let Some(video) = local {
        if let (Some(dir), Some(stem)) = (video.parent(), video.file_stem()) {
            if !dir.as_os_str().is_empty() {
                let base = format!("{}.{}", stem.to_string_lossy(), language);
                if let Ok(path) = write_new(dir, &base, extension, bytes) {
                    return Ok(path);
                }
            }
        }
    }
    std::fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let base = Path::new(remote_name)
        .file_stem()
        .map(|s| name_part(&s.to_string_lossy(), "subtitle"))
        .unwrap_or_else(|| "subtitle".into());
    write_new(cache, &base, extension, bytes).map_err(|e| e.to_string())
}

/// `bytes` in a file of `dir` that did not exist: `base.ext`, then `base (2).ext` up to `(99)`.
fn write_new(dir: &Path, base: &str, extension: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write;
    for n in 1..100 {
        let name = if n == 1 { format!("{base}.{extension}") } else { format!("{base} ({n}).{extension}") };
        // Exactly one name inside `dir`, whatever the parts were: nothing is written anywhere else.
        if !matches!(Path::new(&name).components().collect::<Vec<_>>()[..], [std::path::Component::Normal(_)]) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a file name"));
        }
        let path = dir.join(name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "no free name for the subtitle"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-opensubtitles-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A search answer as the API sends it, trimmed to the fields read.
    fn answer() -> Value {
        json!({
            "total_count": 3,
            "data": [
                { "attributes": {
                    "language": "en", "release": "Show.S01E03.1080p", "download_count": 50,
                    "moviehash_match": true, "hearing_impaired": true, "fps": 23.976,
                    "uploader": { "name": "someone" },
                    "feature_details": { "title": "Episode 3", "parent_title": "Show", "season_number": 1, "episode_number": 3, "year": 2024 },
                    "files": [ { "file_id": 11, "file_name": "show.s01e03.srt" }, { "file_id": 12, "file_name": "cd2.srt" } ]
                } },
                { "attributes": {
                    "language": "ru", "release": "Film", "download_count": 900, "machine_translated": true, "fps": 0,
                    "feature_details": { "movie_name": "Film", "title": "ignored" },
                    "files": [ { "file_id": 21, "file_name": "film.srt" } ]
                } },
                { "attributes": { "language": "de", "files": [] } }
            ]
        })
    }

    #[test]
    fn a_hit_is_read_field_for_field_and_one_without_a_file_is_dropped() {
        let hits = parse_hits(&answer());
        assert_eq!(hits.len(), 2);
        let e = &hits[0];
        assert_eq!((e.file_id, e.file_name.as_str(), e.language.as_str()), (11, "show.s01e03.srt", "en"));
        assert_eq!((e.movie.as_str(), e.parent.as_str(), e.season, e.episode, e.year), ("Episode 3", "Show", Some(1), Some(3), Some(2024)));
        assert!(e.hash_match && e.hearing_impaired && !e.from_trusted && !e.ai_translated);
        assert_eq!((e.fps, e.uploader.as_str(), e.downloads), (Some(23.976), "someone", 50));
        let f = &hits[1];
        assert_eq!(f.movie, "Film", "movie_name wins over title");
        assert!(f.ai_translated, "machine translation counts as AI");
        assert_eq!(f.fps, None, "a zero fps is no fps");
        assert_eq!(f.uploader, "");
        assert!(parse_hits(&json!({})).is_empty());
    }

    #[test]
    fn the_hit_crosses_with_version_1s_field_names() {
        let hit = serde_json::to_value(&parse_hits(&answer())[0]).unwrap();
        for field in [
            "file_id", "file_name", "language", "release", "movie", "year", "parent", "season", "episode", "downloads", "hash_match",
            "hearing_impaired", "from_trusted", "ai_translated", "fps", "uploader",
        ] {
            assert!(hit.get(field).is_some(), "{field}");
        }
    }

    #[test]
    fn the_verdict_comes_from_the_results_not_from_the_request() {
        let mut hits = parse_hits(&answer());
        assert_eq!(match_kind(&hits), "hash");
        hits.retain(|h| !h.hash_match);
        assert_eq!(match_kind(&hits), "title");
        assert_eq!(match_kind(&[]), "title");
    }

    #[test]
    fn a_hash_answer_counts_only_its_flagged_hits() {
        let hit = |id: i64, flagged: bool| json!({ "attributes": { "language": "en", "moviehash_match": flagged, "download_count": id, "files": [{ "file_id": id, "file_name": "a.srt" }] } });
        let (items, total) = hash_hits(&json!({ "total_count": 2, "data": [hit(1, true), hit(2, false)] }));
        assert_eq!((items.iter().map(|i| i.file_id).collect::<Vec<_>>(), total), (vec![1], 1));
        let (items, total) = hash_hits(&json!({ "total_count": 1, "data": [hit(2, false)] }));
        assert_eq!((items.len(), total), (0, 0), "none flagged is the empty answer: the title search follows");
        assert_eq!(hash_hits(&json!({ "total_count": 7, "data": [hit(1, true)] })).1, 7);
    }

    #[test]
    fn the_hash_and_the_title_are_separate_requests() {
        let by_hash = hash_params("en,ru", 0xabc);
        assert_eq!(
            by_hash,
            vec![("languages", "en,ru".into()), ("moviehash", "0000000000000abc".into()), ("moviehash_match", "only".into())]
        );
        assert!(!by_hash.iter().any(|(k, _)| *k == "query"));
        // An empty filter is no parameter at all; the numbers only as a pair.
        assert_eq!(title_params("", "the day of the jackal", Some(1), None), vec![("query", "the day of the jackal".into())]);
        assert_eq!(
            title_params("en", "show", Some(1), Some(3)),
            vec![("languages", "en".into()), ("query", "show".into()), ("season_number", "1".into()), ("episode_number", "3".into())]
        );
    }

    #[test]
    fn a_spent_quota_is_its_own_kind_with_the_time_it_renews() {
        let quota = SubsError::from(api_error(406, r#"{"message":"You have downloaded your allowed 5 subtitles","reset_time":"23 hours"}"#));
        assert_eq!(quota.kind, "quota");
        assert_eq!(quota.reset.as_deref(), Some("23 hours"));
        assert_eq!(quota.message, "406: You have downloaded your allowed 5 subtitles");
        let limited = SubsError::from(api_error(429, r#"{"errors":["Throttle limit reached","Retry later"]}"#));
        assert_eq!((limited.kind, limited.message.as_str()), ("other", "429: Throttle limit reached; Retry later"));
        assert_eq!(SubsError::from(api_error(500, "<html>")).message, "500");
        assert_eq!(SubsError::from("no API key").kind, "other");
    }

    #[test]
    fn a_vip_account_is_answered_by_its_own_host() {
        let session = |base: Option<&str>| Session { username: "u".into(), token: "t".into(), base_url: base.map(String::from) };
        assert_eq!(base_for(None), API);
        assert_eq!(base_for(Some(&session(None))), API);
        assert_eq!(base_for(Some(&session(Some("vip-api.example/")))), "https://vip-api.example/api/v1");
        assert_eq!(base_for(Some(&session(Some("https://vip-api.example")))), "https://vip-api.example/api/v1");
        assert_eq!(base_for(Some(&session(Some("http://vip-api.example")))), "https://vip-api.example/api/v1");
    }

    #[test]
    fn a_login_answer_gives_the_session_and_the_allowance() {
        let body = json!({ "token": "tok", "base_url": "vip-api.example", "user": { "allowed_downloads": 20, "remaining_downloads": 12, "level": "Sub leecher" } });
        let session = session_from_login("me", &body).unwrap();
        assert_eq!(session, Session { username: "me".into(), token: "tok".into(), base_url: Some("vip-api.example".into()) });
        assert!(session_from_login("me", &json!({ "user": {} })).is_none());
        let mut info = AccountInfo::default();
        fill_allowance(&mut info, body.get("user"));
        assert_eq!((info.allowed_downloads, info.remaining_downloads, info.level.as_deref()), (Some(20), Some(12), Some("Sub leecher")));
    }


    /// The tests below share the one session state of the process, so they run as one.
    #[test]
    fn the_session_is_loaded_once_kept_and_never_brought_back_by_a_stale_renewal() {
        let session = |token: &str| Session { username: "me".into(), token: token.into(), base_url: None };
        // A run reads the store once, and a caller during that read waits for it.
        crate::credentials::set(STORE, STORE_SESSION, &serde_json::to_string(&session("stored")).unwrap()).unwrap();
        *state() = SessionState { loaded: false, session: None, generation: 0 };
        let readers: Vec<_> = (0..4).map(|_| std::thread::spawn(session_now)).collect();
        for r in readers {
            assert_eq!(r.join().unwrap().0, Some(session("stored")));
        }

        // A renewal begun under one generation writes nothing after a sign-out.
        let (_, from) = session_now();
        assert!(keep_password("me", "secret"));
        assert_eq!(stored_password("me").as_deref(), Some("secret"));
        assert_eq!(stored_password("someone else"), None, "a password is only ever its own account's");
        forget_both().unwrap();
        assert_eq!(remember_session(&session("renewed"), Some(from)), None);
        assert_eq!(session_now().0, None);
        assert_eq!(crate::credentials::get(STORE, STORE_SESSION).unwrap(), None);
        assert_eq!(stored_password("me"), None);

        // A sign-in always wins; a 401 on the session before it clears nothing.
        let (_, before) = session_now();
        assert_eq!(remember_session(&session("new"), None), Some(true));
        forget_session(Some(before)).unwrap();
        assert_eq!(session_now().0, Some(session("new")));
        // A renewal of the current generation is kept.
        let (_, now) = session_now();
        assert_eq!(remember_session(&session("renewed"), Some(now)), Some(true));
        assert_eq!(session_now().0, Some(session("renewed")));
        forget_session(None).unwrap();
        assert_eq!(session_now().0, None);
    }

    #[test]
    fn a_subtitle_goes_beside_the_video_and_never_over_a_file() {
        let dir = temp("dest");
        let cache = dir.join("cache");
        let video = dir.join("Show.S01E03.mkv");
        let video = video.to_str();
        let first = save(video, "en", "srt", "remote.srt", &cache, b"one").unwrap();
        assert_eq!(first, dir.join("Show.S01E03.en.srt"));
        let second = save(video, "en", "srt", "remote.srt", &cache, b"two").unwrap();
        assert_eq!(second, dir.join("Show.S01E03.en (2).srt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one", "the first file is untouched");
        // Every name taken: the cache, never a file written over.
        for n in 3..100 {
            std::fs::write(dir.join(format!("Show.S01E03.en ({n}).srt")), "x").unwrap();
        }
        assert_eq!(save(video, "en", "srt", "remote.srt", &cache, b"three").unwrap(), cache.join("remote.srt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read_dir(&dir).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with('.')).count(), 0, "no probe left behind");
        // A link has no folder of its own: the cache, under the remote name.
        assert_eq!(save(Some("https://a.example/v.mp4"), "en", "ass", "Remote Name.ass", &cache, b"a").unwrap(), cache.join("Remote Name.ass"));
        assert_eq!(save(None, "en", "srt", "", &cache, b"b").unwrap(), cache.join("subtitle.srt"));
        // And a cache with every name taken is an error, not an overwrite.
        for n in 2..100 {
            std::fs::write(cache.join(format!("subtitle ({n}).srt")), "x").unwrap();
        }
        assert!(save(None, "en", "srt", "", &cache, b"c").is_err());
        assert_eq!(std::fs::read(cache.join("subtitle.srt")).unwrap(), b"b");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_providers_names_stay_one_file_name_with_a_subtitle_extension() {
        assert_eq!(name_part("en", "sub"), "en");
        assert_eq!(name_part("pt-BR", "sub"), "pt-BR");
        assert_eq!(name_part("../../x", "sub"), "_.._x");
        assert_eq!(name_part("..\\evil", "sub"), "_evil");
        assert_eq!(name_part("..", "sub"), "sub");
        assert_eq!(name_part("C:a", "sub"), "C_a");
        assert_eq!(download_extension("a.SRT"), "srt");
        assert_eq!(download_extension("a.ass"), "ass");
        assert_eq!(download_extension("a.exe"), "srt");
        assert_eq!(download_extension("a.command"), "srt");
        assert_eq!(download_extension("a"), "srt");

        let dir = temp("confined");
        let video = dir.join("film.mkv");
        let cache = dir.join("cache");
        let lang = name_part("/../../escape", "sub");
        let saved = save(video.to_str(), &lang, "srt", "x.srt", &cache, b"s").unwrap();
        assert_eq!(saved.parent(), Some(dir.as_path()));
        assert!(write_new(&dir, "a/b", "srt", b"s").is_err(), "a name with a separator is refused");
        assert!(!dir.join("a").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_subtitle_file_downloaded_is_deleted() {
        let dir = temp("delete");
        let video = dir.join("film.mkv");
        let sub = dir.join("film.en.SRT");
        std::fs::write(&video, "v").unwrap();
        std::fs::write(&sub, "s").unwrap();
        let ours = sha256_hex(b"s");
        assert_eq!(ours, "043a718774c572bd8a25adbeb1bfcd5c0256ae11cecf9f9c3f925d0e52beaf89");
        assert_eq!(subs_delete_file(&video.to_string_lossy(), &sha256_hex(b"v")), Err("not a subtitle file".into()));
        assert!(video.exists());
        // The viewer saved a corrected copy over it: not ours any more.
        std::fs::write(&sub, "corrected").unwrap();
        assert_eq!(subs_delete_file(&sub.to_string_lossy(), &ours), Err(CHANGED.into()));
        assert!(sub.exists());
        std::fs::write(&sub, "s").unwrap();
        subs_delete_file(&sub.to_string_lossy(), &ours.to_uppercase()).unwrap();
        assert!(!sub.exists());
        assert!(subs_delete_file(&sub.to_string_lossy(), &ours).is_err(), "a file that is gone is said");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_key_is_looked_up_file_first_then_the_developers_then_the_built_in_one() {
        let data = temp("key");
        let dev = data.join("dev-key");
        assert_eq!(key_from(&data, Some(&dev), None), None);
        assert_eq!(key_from(&data, Some(&dev), Some("  ")), None, "blank is no key");
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("built"));
        std::fs::write(&dev, "dev\n").unwrap();
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("dev"));
        assert_eq!(key_from(&data, None, Some("built")).as_deref(), Some("built"), "a release build reads no developer key");
        std::fs::write(data.join("opensubtitles.key"), " replaced ").unwrap();
        assert_eq!(key_from(&data, Some(&dev), Some("built")).as_deref(), Some("replaced"));
        let _ = std::fs::remove_dir_all(&data);
    }



    #[test]
    fn the_user_agent_names_the_player_and_a_version() {
        assert!(user_agent().starts_with("FramePlayer v"));
        assert!(user_agent().len() > "FramePlayer v".len());
    }
}
