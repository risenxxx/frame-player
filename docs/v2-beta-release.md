# Shipping Frame Player 2 beside version 1

A proposal: how version 2 (the interface on Skathi, [ROADMAP-v2.md](ROADMAP-v2.md))
reaches viewers while version 1 keeps shipping, how it updates itself, how a
viewer's state crosses over, and how version 1 tells its viewers that it exists.
[ROADMAP-v2.md](ROADMAP-v2.md) V2-2 decides Velopack; its "Moving version 1
installations" (the bridge that replaces version 1 in place) is **superseded by
this file** since 2026-12-01: there are two players, and version 2 never takes
version 1's identity.

Every claim carries its source:

- **[src: file:line]** — read in the source (version 1 at `main`, release
  1.49.0; the Skathi checkout under the prototype; the prototype itself);
- **[doc: URL]** — read in a project's documentation;
- **[measured]** — looked at on a real installation (file names and sizes
  only, never contents);
- **[inferred]** — follows from the above, not checked;
- **[not checked]** — said so that nobody takes it as known.

Placeholders: `<v2-bucket>` is the new storage bucket, `<v2-updates-host>` its
public address, `<v1-updates-host>` today's update host, `<site>` the landing
page. No real name of a bucket, account or machine belongs in this file.

## Decided

The owner's answers of 2026-11-23 to the five questions the first draft left
open. Everything below follows from them.

1. *(Replaced by decision 11.)* **The beta identity is temporary.** After graduation, changes go straight
   to stable, as they do for version 1 today. A permanent preview edition
   would fall behind stable and cost CI time to keep in step. At graduation the
   beta hands its viewers to stable version 2 and retires; any later
   pre-release is the `beta` channel of the stable package.
2. **Version 2 reads version 1's data itself, during onboarding.** There is no
   export from version 1. The Windows LevelDB reader stays the main risk.
3. **Torrents**: the choice was between a shared download folder and moving the
   selected torrents during onboarding. This file evaluates both and
   recommends the move (see "Torrents").
4. **No Windows code-signing certificate for now.** The beta ships unsigned on
   Windows; macOS stays signed and notarised.
5. **Version 2 lives in this repository on a separate branch** until it
   becomes the stable version, with its own release workflow.

Answers of 2026-11-23 to the first revision's open questions:

6. **If the Windows LevelDB reader fails, the beta still ships on Windows**,
   importing files and torrents only. History and settings follow in a later
   beta update, through the repeat import.
7. *(See decision 11.)* **At graduation, stable keeps the `Frame Player 2` subfolder** inside a
   chosen root as one of its roots. Torrents are not moved back.
8. **Opting into later pre-releases is a settings switch only.** A separate
   download link exists only for the beta, before stable version 2 ships.
9. **The release workflow copies version 2's release notes to `main`**, so
   the site never reads the `v2` branch.
10. **The two optional version 1 torrent fixes go to `docs/v1-backports.md`.**
    They are items 6 and 7 of [v1-backports.md](v1-backports.md).

Answers of 2026-12-01, which **replace decisions 1, 7 and 8** where they differ:

11. **Version 2 is a separate application, "Frame Player 2", for good.** "Beta"
    is a state of a version (`2.0.0-beta.N`, a tag in About, on the site and in
    the announcement), never part of a name, an identifier, a folder or a feed.
    Version 2.0.0 is an ordinary update. There is no hand-off from a beta to a
    stable application, no second import and no replacement of version 1 in
    place. Decision 7 keeps its effect: the `Frame Player 2` subfolder in a
    chosen root stays.
12. **The word "beta" stays visible until parity.** Version 2's host still lacks
    features version 1 has (`app/src/host/unavailable.ts` is the list), and a
    release without the word would be judged as a finished replacement.
13. **One feed from the first release**: the stable channel carries
    `2.0.0-beta.N` and then `2.0.0`. A channel cannot be renamed, so it gets its
    final name now. A separate pre-release channel appears only after 2.0.0,
    and only as a settings switch.
14. **The announcement is one entry of a general announcement feed** read by
    both versions (see "The announcement feed"), and replaces
    `v1-beta-offer.json` and `beta-status.json`.
15. **The look changes before the first public build**: an amber logo, amber as
    the primary colour, Onest as the interface face (see "The look").
16. **Announcement surfaces**: in version 1 the title-bar button is the amber ring
    over a dark fill with a large "Beta" pill; in version 2 a neutral button with
    a fill. Both fills are near-opaque, so the button reads over a bright frame.
    The start screen shows a badge over the name; a post has its media on top.
17. **A feed entry has no kind.** Whom, where, when and how to show, and a post of
    blocks and actions; a new use needs no new release.
18. **Publishing is done by an agent in a chat**, as a signed file, after the owner
    has seen the previews (see "Publishing").
19. The feed sits beside `catalog.json`; video is in a bucket of its own; "News and
    invitations" is on by default.
20. **The announcement is a post with a permanent address**:
    `<site>/blog/frame-player-2`, `/ru/…`, `/zh/…` [the site already builds an
    address from a file of the `pages` collection, src: site/src/pages/[...slug].astro].
    The home page changes only at the full move to version 2.
21. **Room invitations**: version 2 declares a scheme of its own, `frameplayer2://`
    (the player's half is done, see "Room invitations").

## The recommended shape, in one paragraph

Version 2 is installed as **"Frame Player 2"**, a second application that stays
one: bundle ID `app.frameplayer2`, Velopack package ID `FramePlayer2`, data
folder `app.frameplayer2`. Velopack installs and updates it from **its own
bucket**, on one stable channel from the first beta. It does not become the
default for anything by itself, and leaves `frameplayer://` to version 1. **Its onboarding finds version 1** (installed
or portable), shows what it found and imports it. Importing only copies;
version 1's data is never written, apart from the torrent folders the viewer
chooses to **move**. Version 1 announces version 2 through the announcement
feed. At parity `2.0.0` ships as an ordinary update, the "beta" tag goes from
the feed and from About, and the last version 1 release offers version 2's
installer. Version 1 stays where it is until the viewer removes it.

## What version 1 is today

### Hosting and the update manifest

- The manifest is one `latest.json` at `<v1-updates-host>/latest.json`, named
  in the bundle configuration [src: src-tauri/tauri.conf.json:26] and signed
  with minisign [src: src-tauri/tauri.conf.json:27]. The private key is the
  repository secret `TAURI_SIGNING_PRIVATE_KEY`, passwordless
  [src: .github/workflows/release.yml:256]; it exists nowhere else (project
  memory, and [src: docs/rules/build-and-release.md], the "Releases" line).
- The bucket is Cloudflare R2, written with the AWS CLI against the R2 S3
  endpoint; the bucket name and public URL are repository *variables*
  (`R2_BUCKET_UPDATES`, `R2_PUBLIC_URL_UPDATES`), the credentials secrets
  [src: .github/workflows/release.yml:629-657]. Binaries go up first and
  `latest.json` last, with `no-cache` [src: .github/workflows/release.yml:647-657],
  then the bucket is pruned to five versions
  [src: .github/workflows/release.yml:689-702]. Release assets are kept on the
  GitHub Release forever [src: .github/workflows/release.yml:706-707].
- Manifest keys: `darwin-aarch64` (macOS is Apple Silicon only
  [src: .github/workflows/release.yml:83-96]), `windows-x86_64`,
  `windows-aarch64` (NSIS installers) and `windows-x86_64-zip`,
  `windows-aarch64-zip` (the in-place payload)
  [src: .claude/rules/build-and-release.md, the Windows architecture line].
- The release is gated on the version in `tauri.conf.json` changing
  [src: .github/workflows/release.yml:38-42]; notes come from
  `changelog/<version>.md`, written by `set-version` from `.changeset/`
  [src: docs/rules/build-and-release.md, the release-notes line].
- The site's download buttons are resolved from `latest.json` at build time
  and it shows only releases the manifest says are out
  [src: site/src/releases.ts:13-21; .github/workflows/release.yml:781-782].

### Signing

- **macOS**: Developer ID Application certificate, hardened runtime,
  notarised and stapled; the native libraries are signed *before* the build,
  the updater archive repacked after stapling, the disk image built with
  `dmgbuild` and notarised separately [src: docs/distribution.md:13-32;
  .github/workflows/release.yml:261-385]. Six optional secrets; without them
  the build is ad-hoc [src: docs/rules/build-and-release.md, "Releases" line].
- **Windows**: **no Authenticode signature** — `release.yml` signs nothing but
  the update payload with minisign [src: .github/workflows/release.yml:425;
  grep for `signtool` finds nothing]. SmartScreen reputation is discussed and
  not bought [src: docs/distribution.md:151-170].

### Identity

| | Version 1 | Source |
|---|---|---|
| Bundle identifier | `app.frameplayer` | [src: src-tauri/tauri.conf.json:5], mirrored as `APP_IDENTIFIER` [src: src-tauri/src/lib.rs:237] |
| Product name / macOS bundle | `Frame Player`, `Frame Player.app` | [src: src-tauri/tauri.conf.json:3] |
| Windows install folder | `%LOCALAPPDATA%\Frame Player` (NSIS, per user, folder choosable) | [src: .claude/rules/build-and-release.md, the `-CompareWith` command] |
| URL scheme | `frameplayer` (deep-link plugin) | [src: src-tauri/tauri.conf.json:18-23] |
| `magnet:` | a *candidate*, never the scheme list: `Info.plist` on macOS, `RegisteredApplications` → `FramePlayer.Magnet` on Windows | [src: .claude/rules/sources-and-privacy.md:45] |
| Windows file types | one ProgId per extension, `FramePlayer.<ext>`, capabilities at `Software\FramePlayer\Capabilities`, registered as "Frame Player"; markers at `Software\FramePlayer\Associations` | [src: src-tauri/src/shell_handler.rs:153-186] |
| Single instance | `tauri-plugin-single-instance`, keyed on the identifier; `FP_NO_SINGLE_INSTANCE` skips it | [src: src-tauri/src/lib.rs:1310-1325] |
| Keychain / Credential Manager | service `app.frameplayer.opensubtitles` | [src: src-tauri/src/opensubtitles.rs:536-555] |
| Autostart | none | [src: grep for `autostart` in `src-tauri/` finds nothing] |

### Where version 1 keeps its state

Every base directory goes through `portable::{config,data,cache}_dir`
[src: src-tauri/src/portable.rs:128-145], which for an ordinary installation
is Tauri's directory for the identifier and for a portable copy
`.data/{config,data,cache}` beside the executable
[src: src-tauri/src/portable.rs:20-31]. The web view's store is the platform
default for an installation — Tauri forces `LocalData/<identifier>` when no
data directory is passed [src: src-tauri/src/lib.rs:966-971] — and
`.data/webview` for a portable copy [src: src-tauri/src/lib.rs:990-992].

| Store | Windows (installed) | macOS | Format |
|---|---|---|---|
| Web view store (all `frameplayer.*` keys) | `%LOCALAPPDATA%\app.frameplayer\EBWebView\Default\Local Storage\leveldb\` | `~/Library/WebKit/app.frameplayer/WebsiteData/Default/<salt>/<salt>/LocalStorage/localstorage.sqlite3` | Windows: Chromium LevelDB [inferred: the standard WebView2 layout; the `EBWebView` folder is [src: docs/distribution.md:315]]; macOS: SQLite, one table `ItemTable(key TEXT UNIQUE, value BLOB)`, values UTF-16LE [measured: schema and value lengths] |
| `mpv.conf` | `%APPDATA%\app.frameplayer\mpv.conf` | `~/Library/Application Support/app.frameplayer/mpv.conf` | text, `key=value` [src: src-tauri/src/lib.rs:609-615; docs/distribution.md:312] |
| `install-count` | config dir | same | one word [src: src-tauri/src/install_count.rs:23-40] |
| Subtitle fonts | `%LOCALAPPDATA%\app.frameplayer\subtitle-fonts\` | `~/Library/Application Support/app.frameplayer/subtitle-fonts/` | font files [src: src-tauri/src/subtitle_fonts.rs:30-33] [measured: macOS folder present] |
| Own OpenSubtitles API key (optional) | data dir `opensubtitles.key` | same | text [src: src-tauri/src/opensubtitles.rs:60-66] |
| OpenSubtitles login | Credential Manager | login keychain | service `app.frameplayer.opensubtitles` [src: src-tauri/src/opensubtitles.rs:536-567] |
| yt-dlp | data dir `bin/` | same | binary [src: src-tauri/src/lib.rs:414] |
| Torrent session | cache dir `torrents/` (librqbit JSON persistence with fastresume, `.roots.json` naming the chosen root and every root seen) | `~/Library/Caches/app.frameplayer/torrents/` | JSON + content [src: src-tauri/src/torrent/session.rs:186-211; src-tauri/src/torrent/dirs.rs:48,75-95] |
| Torrent content | the chosen root, default the cache dir above | same | files; 128 GB on one Windows machine [src: docs/distribution.md:313] |
| Caches | cache dir `thumbs/`, `posters/`, `cast/`, `shaders/`, `subtitles/`, `logs/` | `~/Library/Caches/app.frameplayer/…` | regenerable [src: thumb_service.rs:686,1615; cast/mod.rs:466; lib.rs:577; opensubtitles.rs:1061; logs.rs:647] |

The **localStorage keys** in use at 1.49.0 [src: grep of `src/` for
`'frameplayer.*'`; [measured]: 24 of them present on one macOS installation]:

| Group | Keys | Defined at |
|---|---|---|
| History & privacy | `history` (enabled + excluded folders), `positions`, `resume`, `titles`, `links`, `torrents`, `subs` | history.svelte.ts:39-42,175,239,282-285 |
| Track memory | `tracks`, `tracks.folder`, `picture`, `audioOffsets` | history.svelte.ts:42,351,512; report.svelte.ts:236 |
| Hotkeys | `keys` (overrides only, on top of `ACTIONS`) | keys.svelte.ts:466 |
| Playback prefs | `volume`, `loop`, `amplify`, `normalise`, `sdrcolor`, `frameStep`, `seek`, `playlist`, `thumbs`, `subLift`, `sub2Place` | player/commands.ts:25,78,116; player/filters.ts:20,58; frame-step.svelte.ts:56; seek-steps.svelte.ts:27; playlist.svelte.ts:61; thumbs.svelte.ts:46; sub-shift.svelte.ts:68; tracks.svelte.ts:365 |
| Interface | `locale`, `window`, `timeRemaining`, `seekbarThickness` | i18n.svelte.ts:34; window-prefs.svelte.ts:52; seekbar.svelte.ts:84,123 |
| Torrents | `torrent` (network prefs) | torrent/prefs.svelte.ts:13 |
| Catalog | `catalog`, `indexer`, `indexerApiKey`, `tmdb`, `tmdbCdn`, `releaseSort`, `releaseHideDead`, `releaseFloor` | catalog.svelte.ts:87-99 |
| Casting | `castMode`, `castCacheCap`, `tv-hosts`, `tv-devices`, `airplay-mode`, `airplay-refusals` | cast/prefs.ts:5-6; cast/discovery.ts:101; report.svelte.ts:223; airplay-choice.ts:19-20 |
| Watch together | `relay`, `syncName` | sync/wire.svelte.ts:65-66 |
| Shell | `handler` (portable copy's registration switch) | portable.svelte.ts:22 |
| Other | `app` | redact.ts:49 |

(All paths under `src/lib/`. The names are in the code without the
`frameplayer.` prefix here only for width.)

### The pitfall issue #81 shows

A portable copy's main window is given `.data/webview`, but the hidden `veil`
window is not, so every portable launch writes into
`%LOCALAPPDATA%\app.frameplayer\EBWebView` — the installed player's profile
[src: issue #81; src-tauri/src/lib.rs:1008]. The lesson for this proposal:
**every path the beta touches must come from one function**, and a test must
hash version 1's folders before and after a beta run (see "Verification").

## What version 2 does with data today

- Skathi keeps `localStorage` as **one JSON file per area**,
  `localStorage.json` — `{"format": "vue-native/storage", "version": 1,
  "entries": [[key, value], …]}` — rewritten whole by rename
  [src: sk-master/crates/sk-storage/src/file.rs:1-45]. Optionally sealed
  (`localStorage.sealed`): DPAPI on Windows, a per-app key in the login
  keychain on macOS; encryption is sticky once on
  [src: sk-master/crates/sk-storage/src/crypt.rs:1-14; src/lib.rs:5-13].
- Default folder: `%LOCALAPPDATA%\<app name>\storage` on Windows, the app name
  being `SK_APP_NAME`, the name given at install, or the exe's stem
  [src: sk-master/crates/sk-storage/src/lib.rs:5-7]; `~/Library/Application
  Support/<name>/storage` on macOS [src: ui-port/REPORT.md:131]. The embedder
  can set the whole profile root with `Builder::data_dir` (absolute; `SK_DATA_DIR`
  overrides) [src: sk-master/crates/sk-app/src/embed.rs:366-371]; the prototype
  sets it to `./data` [src: childlayer/mac-ui14/src/main.rs:373].
- `Builder::prepare_data_dir` runs **after single-instance handling, before
  any storage or VM initialisation**, and an error or panic there **stops
  startup** [src: sk-master/crates/sk-app/src/embed.rs:378-386]. That is the
  migration's natural home — and why the migration must swallow its own errors.
- Two writers on one folder are last-writer-wins
  [src: sk-master/crates/sk-storage/src/lib.rs:11-12].
- The prototype's bundle ID is a placeholder, `com.example.fpui`
  [src: childlayer/mac-ui14/app/sk.config.json].
- **The interface is the same Svelte code**, so version 2 reads and writes the
  same `frameplayer.*` keys [src: ui-port/REPORT.md:131, "works; existing users'
  WebKit storage would need a migration"]. That is what makes the migration
  mostly a *copy* rather than a translation.
- V2-3 moves settings off `localStorage` into an application-owned, versioned
  file [src: docs/ROADMAP-v2.md:167-171]. The migration therefore writes two
  targets: settings into V2-3's file (only values that differ from the default,
  since V2-3 keeps "only what the viewer actually changed"), everything else
  into Skathi's `localStorage.json` under the same key.

## Identity: two players on one machine, for a while

### The decision

| | Version 1 (unchanged) | Version 2 |
|---|---|---|
| Display name | Frame Player | **Frame Player 2** |
| macOS bundle ID | `app.frameplayer` | `app.frameplayer2` |
| macOS bundle | `Frame Player.app` | `Frame Player 2.app` |
| Velopack `packId` | — | `FramePlayer2` |
| Velopack channels | — | `win-x64-stable`, `osx-arm64-stable`; a pre-release channel after 2.0.0 |
| Windows install folder | `%LOCALAPPDATA%\Frame Player` | `%LOCALAPPDATA%\FramePlayer2` [doc: https://docs.velopack.io/packaging/installer] |
| Data folder | `…\app.frameplayer` | `…\app.frameplayer2` (never inside the install folder) |
| Single-instance key | `app.frameplayer` | `app.frameplayer2` |
| Windows ProgIds | `FramePlayer.<ext>`, `FramePlayer.Magnet` | `FramePlayer2.<ext>`, `FramePlayer2.Magnet` |
| Registered application | "Frame Player" | "Frame Player 2" |
| URL scheme | `frameplayer://` | `frameplayer2://` (proposed) |
| Keychain service | `app.frameplayer.opensubtitles` | `app.frameplayer2.opensubtitles` |
| Icon | today's | the amber mark |

**Why not version 1's identity.** Everything keyed on `app.frameplayer` would
belong to two programs that write it differently: the data folders, the
single-instance guard, the keychain entry, and Launch Services' idea of which
app is which [inferred from the identity table under "What version 1 is
today"]. Skathi's storage is last-writer-wins on a shared folder
[src: sk-storage/src/lib.rs:11-12].

**Why not a temporary beta identity.** It needed a hand-off: a signed status
file shipped in beta.1, an "ended" screen, a second importer source with merge
rules, the beta's own uninstall, and on the other side a journalled replacement
of version 1 in place. A viewer of the beta also lost the Dock item, the file
associations and the macOS permissions at the moment it became stable.

**What a separate application costs.**

- Version 1's viewers do not move by themselves; some stay on version 1. The
  announcement feed and the last version 1 release are the only means.
- Once per viewer: file associations, the Local Network permission on macOS,
  possibly the OpenSubtitles login.
- The default-player registration has to be moved on request, and given back
  when version 2 is uninstalled.
- The digit stays in the name. A version 3 can change the display name; the
  identifiers do not have to follow.

**When.** Before the first public build. No 2.0 tag or release exists on GitHub
as of 2026-12-01 [measured: `git ls-remote --tags`, `gh release list`]. The
name is in 9 files under `src-skathi/` on `v2-unified` [measured: `git grep`].
Existing test installations need one manual copy of the `app.frameplayer.beta`
folder; that copy is not a product feature.

### What version 2 must not do

- **Never become a default by itself.** On Windows it registers
  `FramePlayer2.*` ProgIds and a `RegisteredApplications` entry, so it
  appears in *Open with* and Default apps. It never writes
  `HKCU\Software\Classes\.<ext>` defaults [inferred: version 1's own candidacy
  scheme, src: src-tauri/src/shell_handler.rs:1-60]. These keys are written in
  Velopack's after-install hook and removed in its before-uninstall hook,
  because Velopack does not register associations itself [doc:
  https://github.com/velopack/velopack/issues/29]. On macOS version 2 declares
  document types with `LSHandlerRank` `Alternate` [inferred; the rank v1 uses
  for audio, src: src-tauri/tauri.conf.json:78].
- **Never declare `frameplayer://`.** It stays version 1's. Two bundles declaring
  one scheme leave the opened app undefined [doc:
  https://developer.apple.com/forums/thread/769441], and setting the default by
  code may ask the viewer [not checked]. Version 2's own scheme is
  `frameplayer2://` (see "Room invitations").
- **`magnet:`** stays a candidate on Windows, as in version 1
  [src: .claude/rules/sources-and-privacy.md:45]. On macOS the beta does not
  declare it.
- **It touches version 1's folders only through onboarding.** That means reading,
  plus renaming the torrent folders the viewer selected (see "Torrents"). No
  shared cache, no shared torrent root.
- **The install count** reports a version 2 installation as its own event, with
  the platform and the major version only [inferred from
  src: src-tauri/src/install_count.rs:23-40].

### The Windows portable copy

`vpk pack` also produces a portable zip that updates itself
[src: docs/ROADMAP-v2.md:60-63], offered as a second download as version 1
does. It keeps its state in `FramePlayer2-data` at the portable root, outside
the `current/` an update replaces, never in version 1's `.data/` (ROADMAP-v2,
V2-29). Issue #81's lesson applies from the first commit: one function resolves
every path, and verification hashes `%LOCALAPPDATA%` before and after a run.
It registers itself for file types only when the viewer turns that on.

For the import from a version 1 portable copy: torrents on another drive than
version 2's cache go through copy, verify, then delete the original, never a
move without the verification.

## Hosting

### Buckets and layout

A new R2 bucket, `<v2-bucket>`, served at `<v2-updates-host>`, with its own
credentials. Version 1's bucket, manifest, key and pruning are not touched.

```
<v2-bucket>/
├── win-x64/                          # one folder per platform
│   ├── releases.win-x64-stable.json      # 2.0.0-beta.N, then 2.0.0
│   ├── releases.win-x64-stable.json.sig  # our ed25519 signature (V2-2)
│   ├── FramePlayer2-2.0.0-beta.N-full.nupkg / -delta.nupkg
│   ├── FramePlayer2-win-Setup.exe
│   └── FramePlayer2-win-Portable.zip
├── win-arm64/ …                          # only if version 2 ships ARM64
└── osx-arm64/
    ├── releases.osx-arm64-stable.json(.sig)
    ├── FramePlayer2-2.0.0-beta.N-full.nupkg / -delta.nupkg
    └── Frame Player 2.dmg                # dmgbuild, as today; no .pkg (--noInst)
```

The announcement feed is not here: see "The announcement feed". The exact file
names are Velopack's [not checked here; see "Velopack"]. One folder per OS/arch
keeps pruning simple.

**Retention**: keep the last *N* full packages per feed plus their deltas;
Velopack needs the previous release present to build a delta (V2-2) — CI
fetches it back from the bucket before `vpk pack` [inferred; `vpk download`,
see "Velopack"]. Every release also goes to a GitHub Release marked
*pre-release*, which keeps the files forever, as version 1 does.

### Channels

- **One channel per OS and architecture from the first beta**:
  `win-x64-stable` and `osx-arm64-stable` under `FramePlayer2`. Velopack wants
  one channel name per OS/arch, and a channel cannot be renamed, only copied
  [doc: https://docs.velopack.io/packaging/channels]. SemVer orders
  `2.0.0-beta.N` below `2.0.0`, so 2.0.0 is an ordinary update [inferred; to be
  confirmed with a throwaway feed in step 0].
- **Later pre-releases**, after 2.0.0: `<os>-<arch>-pre` of the same package,
  opted into with a settings switch only. A copy that opted in checks **both**
  feeds and takes the higher version, so a stable release reaches it without
  being published twice [inferred: two `UpdateManager`s]. Switching is
  `UpdateOptions { ExplicitChannel, AllowVersionDowngrade }` [doc:
  https://docs.velopack.io/integrating/switching-channels].

### The manifest and its signature

Velopack's own feed (`releases.<channel>.json`) is the manifest; we add no
second one for the updater. V2-2 already decides to sign that feed with
**a new ed25519 key** and verify it in our code before Velopack reads it
[src: docs/ROADMAP-v2.md:109-117]. This proposal agrees and adds two things:

- **A new key, not version 1's minisign key.** Different format, different
  blast radius; a leak of one does not reach the other.
- **The key gets an offline backup** (an encrypted copy outside GitHub; decided,
  and ROADMAP-v2.md V2-2 now says the same). Version
  1's key exists only as a GitHub secret (project memory), and losing it would
  strand every installed player; the beta is the moment to not repeat that.

### The release pipeline

What step 5 built (2026-12-05), and where it differs from the plan above. The workflow is
`.github/workflows/release-v2.yml`; the client is `src-skathi/src/update.rs`.

**Bucket.** A bucket of its own, `<v2-bucket>`, at `<v2-updates-host>` (the address is `FEED_BASE`
in `update.rs`), not a prefix in version 1's: an R2 API token can be scoped to one bucket, so the
credentials CI holds for version 2 cannot touch version 1's manifest, and the two prunes never meet.
The secrets are `R2_V2_ACCESS_KEY_ID` and `R2_V2_SECRET_ACCESS_KEY` (`R2_ACCOUNT_ID` is shared), the
variables `R2_BUCKET_V2` and `R2_PUBLIC_URL_V2`. Until all of them and `V2_FEED_SIGNING_KEY` exist, the
gate prints what is missing and releases nothing, so the workflow can land on `v2` before the bucket.

**Layout**, one folder per platform, the channel `<folder>-stable`:

```
<v2-bucket>/osx-arm64/   releases.osx-arm64-stable.json(.sig)   FramePlayer2-<v>-osx-arm64-stable-full.nupkg / -delta.nupkg
                         Frame Player 2.dmg   Frame Player 2.pkg
<v2-bucket>/win-x64/     releases.win-x64-stable.json(.sig)     FramePlayer2-<v>-win-x64-stable-full.nupkg / -delta.nupkg
                         FramePlayer2-win-Setup.exe   FramePlayer2-win-Portable.zip
```

The macOS `.pkg` exists after all (the tree under "Buckets and layout" says `--noInst`): since
2.0.0-beta.4 the betas ship vpk's package made per-user (`pkg-per-user.sh`), beside the disk image.
vpk's own `RELEASES-*` and `assets.*.json` are not uploaded; no client reads them.

**The signature.** ed25519 over `"FramePlayer2 feed v1\n" + channel + "\n" + the feed's bytes`, in
`releases.<channel>.json.sig` as 128 hex digits. The channel is inside the signed message so that one
platform's feed cannot be served as the other's. The public keys are `src-skathi/update-keys.txt`,
compiled into the host (`include_str!`); more than one line is a rotation. Before Velopack sees a feed,
`SignedHttpSource` (a Velopack `UpdateSource`) fetches the feed and its signature, verifies, refuses a
feed whose file names leave the folder (velopack#1135) or name another package, and only then parses
it; the packages are then checked by Velopack against the feed's SHA-256. `FPUI_UPDATE_FEED` and
`FPUI_UPDATE_KEY` point a copy at a throwaway feed and key; a local folder is read unverified. The
private key is the `V2_FEED_SIGNING_KEY` secret (PKCS#8 PEM) with an encrypted copy offline;
`scripts/feed-sign.mjs sign` refuses to write a signature that `update-keys.txt` would not verify, so
a wrong secret stops a release before anything is uploaded. Not covered: freshness. An attacker who
can write the bucket can serve an older signed feed, which only withholds an update (Velopack does not
downgrade); a timestamp in the signed message would close that and is not worth it yet.

**The jobs.** `check` (the tag gate, `src-skathi/VERSION`, the configuration) → `build`, a matrix of
`osx-arm64` on `macos-26` and `win-x64` on `windows-latest`, each: libraries, page gates (macOS),
build with `FP_VERSION` (no clippy and no tests: `rust-v2.yml` runs both on each platform for every change to the crate, and `windows-libs-v2.yml` against a new Windows set), the previous release
(`vpk download http`, after its feed's signature verified, and the downloaded package matched against
it), `vpk pack`, the installers → `publish`, on Linux, only when both built: trim each feed to its
newest three versions, sign, upload packages (`immutable`, a year), installers (`no-cache`), feeds and
signatures last (`no-cache`), read the public feeds back and verify them, the GitHub pre-release with
the dmg, the pkg, Setup.exe, this version's `.nupkg` packages and `SHA256SUMS.txt` (which creates the tag), and the prune.
An installed copy downloads each package from that release (`RELEASES_BASE`/`v<version>`/the
feed's file name) and from the bucket, one after the other, every attempt held to the signed feed's size
and SHA-256: some networks cut long transfers from the bucket's host while the feed, a few kilobytes,
gets through. Which goes first is the site's hint: each check of the built-in feed asks
`https://frameplayer.app/api/update-source` (`HINT_URL`, never by the site's mirror, which would answer
by the mirror's own country), within 2.5 s, and gets `{"first":"github"}` or
`{"first":"bucket"}` by the request's country. Only an exact `"bucket"` puts the bucket first — the
bucket is faster and steadier where both get through (19–36 MB/s against GitHub's 4–29 MB/s with
stalls); no answer, an error status, bad JSON or another value keeps GitHub first, which is also what a
copy does until the site serves the hint. The hint is not signed and need not be: a wrong one picks the
slower host, never other bytes. Through the mirror the worker sees the mirror, not the viewer, so a
country decided there is the mirror's unless the mirror passes the viewer on. The feed stays in the bucket — its address is compiled in, and file names in it may not
be URLs (velopack#1135) — so a copy built before this change keeps downloading from the bucket. Both
hosts go through the same downloader (`update_fetch`: connect and stall timeouts, resume). The first
of the two, whichever it is (`first_limits`), gets two attempts instead of five, six failed requests in
all, and a budget of a minute plus the package at 128 KiB/s (`release_budget_ms`), so a transfer that
hangs, crawls or is cut gives way to the other host rather than holding the update, and the other host
resumes the `.partial` the first left; a file that does not match the feed is discarded and the other
host starts over. The last host (`last_limits`) stops after twenty failed requests in all. If it
fails, a first host that only ran out of its share (`fetch_or_ran_out`: the deadline, the attempts or
the failures in all — bytes or none, a few 503s included — not a refusal or a mismatch) resumes once more with the last host's limits — so a
package the bucket serves only slowly still arrives when the bucket goes first and GitHub then fails,
as it did when the bucket was always the last host: the order can cost time, never an update. A release whose GitHub assets are missing or incomplete is
not repaired by the workflow — the next push sees the tag and skips. A missing or mismatched file is a
failed first attempt and the copy downloads from the bucket as it did before this change — which is no
update at all on a network that cuts the bucket's transfers, the very case the release path is for. So
such a release does need repairing: upload the bucket's packages for that version
(the bytes the signed feed already names) with `gh release upload v<version> <files> --clobber`.
Only the built-in feed address (`FEED_BASE`/`<platform>`, exactly, trailing slashes ignored, `is_built_in`) asks the hint and tries the release at all — whether it
came from the default or from an `FPUI_UPDATE_FEED` that names that same address. Any other override,
even another folder on the same host, downloads from its own folder only. Nothing is
uploaded until both platforms built, so a failed platform leaves the bucket and the tags as they were.

Where it differs from "CI" above:

- **"Sign the libraries" is vpk's deep signing.** Version 1 signs its dylibs before Tauri copies them
  in; here `bundle-macos.sh` lays out the bundle unsigned (ad-hoc where it edits a Mach-O) and
  `vpk pack --signAppIdentity` signs every Mach-O inside with the hardened runtime, as every hand-made
  beta was.
- **The macOS runner is `macos-26`**, not the libraries' floor: version 2's library set is built from
  source for `MACOSX_DEPLOYMENT_TARGET` whatever the machine, and checked file by file at the end, so
  only the app's SDK depends on the runner. Skathi's Metal shaders need Xcode's Metal toolchain, which
  the job downloads when it is missing.
- **The libraries** are published once under the hash of what decides them, in the libs bucket beside
  version 1's sets (`scripts/libs-v2.mjs`, names `v2-macos-arm64-<hash>` and `v2-win-x64-<hash>`). A
  macOS set nobody published is built by the release and published, as version 1's release does. The
  Windows set is built by its own workflow, `windows-libs-v2.yml` (`src-skathi/scripts/build-windows-libs.ps1`
  over the recipe and pins in `src-skathi/patches/windows-libmpv.txt` and `windows/libs.lock`): libmpv-2.dll,
  FFmpeg as DLLs beside it with `ffmpeg.exe`, and the FFmpeg SDK the thumbnail decoder compiles against,
  so the release fetches nothing else for FFmpeg. That workflow runs on a push that changes the set's
  inputs, lists what its FFmpeg can encode and mux, runs `ffmpeg.exe` through what casting asks of it and
  libmpv through playback with no window and no sound, runs the host's clippy and tests against it, and
  packs the app with it and with the set it replaces, for the sizes. **When all of that is green it
  publishes the set itself** (its `publish` job): the artifact's name must be the one `libs-v2.mjs key
  windows` prints for that commit and its checksum must match the archive; a set already published is
  left alone, since a name is a content hash and is never overwritten; then the archive goes up first and
  the checksum second, as the macOS step does, and the job fetches it back through `libs-v2.mjs fetch
  windows`. It uses the release's credentials for the libs bucket (variables `R2_BUCKET_LIBS`,
  `R2_PUBLIC_URL_LIBS`; secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`), and only on a
  push to this repository's own branches (`v2-win-ffmpeg*`, `v2-win-libs-*`, `v2`) or a manual run, never
  for a pull request. So a branch that changes the set has it published before it is merged, and the
  release finds it. Its `publish` asks the bucket itself whether the checksum is there and stops on any
  answer but yes or not found, and both of its writes are conditional: it never writes over an archive it
  has not seen (one left without a checksum by a publish cut short is replaced by its ETag) nor over a
  checksum, and it fetches the set back at the end, so a pair it finds being written by another upload
  stays that upload's. On `v2` the workflow runs too, but a first job asks whether this commit's set is
  published and ends the run when it is: a push to `v2` that touches only the host costs a minute, and
  only a set whose inputs changed on `v2` itself is built (hours) and published there. A release whose
  Windows set is missing stops, never builds it, and names the `windows-libs-v2.yml` run for its commit
  that will publish it. A manual run with `publish_run_id` set to an earlier green run publishes that
  run's `windows-libs-set` artifact without building again (the same checks; a workflow listed only on a
  branch other than the default one may not offer a manual run, in which case a push is the way).
  **By hand**, as the fallback when the workflow cannot publish (the bucket's keys are not in the
  repository's secrets, and its `publish` job fails for want of them): download the `windows-libs-set`
  artifact of a run whose `libs` and `app` jobs passed (`v2-win-x64-<hash>.tar.gz`
  and `.sha256`, the name `libs-v2.mjs key windows` prints for that commit), check it with
  `sha256sum -c`, make sure no run of the workflow is publishing the same name, and upload the archive
  first and the checksum second:
  `aws s3 cp v2-win-x64-<hash>.tar.gz s3://$R2_BUCKET_LIBS/` and the same for `.tar.gz.sha256`, with
  `--endpoint-url https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com` and the bucket's keys; then
  `FP_LIBS_URL=$R2_PUBLIC_URL_LIBS node src-skathi/scripts/libs-v2.mjs exists windows` says whether it is
  there. When `windows/libs.lock` is empty the workflow resolves (takes the newest of every subproject the
  recipe does not pin), publishes nothing (the set is named after a lock nobody committed) and leaves the
  lock it wrote as the `windows-libs-lock` artifact: commit it, and the next run builds and publishes the
  set.
- **No release notes copy to `main` and no site rebuild** (decision 9's step): the site's side is
  another piece of work. The workflow reads `changelog-v2/<version>.md` when it exists and passes it to
  `vpk pack --releaseNotes`, which is what the update button's tooltip shows.
- **The version** is `src-skathi/VERSION`, one line; the payload, `vpk pack -v` and the tag all take it.

**The client.** An installed copy reads `<v2-updates-host>/<platform>` (a development build reads
nothing). The page checks 3 s after the start and every 6 hours (`boot.ts`); the title bar's button
says "Update <version>", then "Downloading N%" (the host's `updateState`, polled), then "Restart to
update", which writes the resume snapshot, starts Velopack's updater and closes the window. A macOS
copy run from the disk image or translocated is told to move to Applications instead of being offered
an update it cannot apply. Version 1 downloaded and installed in one press; here the download and the
restart are two, so a film keeps playing.

**In the background** (2026-12-09). A release the check finds is downloaded at once, with nothing in
the title bar while it downloads (no percent over a film), and only then does the button appear, saying
"Restart to update". Not pressed, the update is applied as the player quits: the quit paths of
`{macos,windows}/app.rs` call `update::apply_on_quit`, which starts Velopack's updater with
`wait_exit_then_apply_updates(silent, restart = false)`, so the next start is the new version with
nothing to wait for (otherwise Velopack would apply it at that start, a restart the viewer sees). The
background download is skipped, and the button offers the release as before (a press downloads, a
second restarts), when Settings → About, "Download updates automatically" (`frameplayer.update-auto`,
on by default) is off, when `skathi:network` says the connection is metered, roaming or over its
limit, and for a Windows portable copy (`portable` in the state: Velopack calls every macOS copy
portable, so it is read on Windows only). A macOS copy that cannot replace itself (run from the disk
image, translocated) downloads nothing either way: its button says to move the player to Applications
and returns, and nothing is applied at quit. `FPUI_UPDATE_APPLY=0` keeps a downloaded package from
being applied at quit as well. A background download
that fails says nothing: the button offers the release, and the next check tries again. The page checks
again when the network comes back or stops being metered (`watchConnection`), besides 3 s after the
start and every 6 hours.

**What's new.** The update button's tooltip is the release's summary and the headlines of its changes
(`release-notes.ts`). After an update, the first start of the new version says "Updated to X" once (an
OSD), and the home screen's announcement place (`NewsBadge`, over the name) offers "What's new in X"
for that run; it opens a small panel (`WhatsNewDialog`) with the summary, the headlines and "Full
changelog", the release on GitHub. The notes are the installed package's own (`releaseNotes` of its
Velopack manifest, `update::installed_notes`), so no network is needed. The version seen last is
`frameplayer.last-seen-version`; with none kept yet, only a start Velopack restarted into the version
(`on_restarted`) announces it, so a fresh install says nothing.

**The download** (2026-12-09) is the host's own, not Velopack's `HttpSource`: that one sets no
timeout (`TimeoutMilliseconds: 0` is "never", velopack `download.rs`), truncates the `.partial` on
each attempt, does not retry and reports in 5 % steps — a connection that died without a reset left
the button at "Downloading" for good, and `check` returns early in that state. `SignedHttpSource`
downloads every package with `update_fetch.rs` on the network runtime: 15 s to connect, 30 s without a
byte ends an attempt, five failed attempts in a row (1, 2, 4, 8 s apart; an attempt that brought bytes
resets the count) end the download, `Range` resumes the `.partial` (a `200` or a range from elsewhere
starts over), and the size and SHA-256 are checked before Velopack checks them again. A `.partial` is
resumed only when `<partial>.resume` beside it names that file's SHA-256 and size, because Velopack's
delta patcher writes the full package's `.partial` too; a resumed file that fails the hash is
downloaded once more from zero. Velopack collects `*.partial` for deletion only after a download
succeeds, so a failed one stays for the next attempt, in this run or the next. The download runs on a
thread of its own (`start_download`; the page polls `updateState`) rather than a Skathi worker. The
percent is by the byte across every file of the plan, never back (a fallback to the full package adds
its size without lowering the number) and at most 99 until ready; once the last byte is in, the phase
is `preparing` ("Preparing update…"): Velopack applies the deltas with `Update patch` and checks the
package, with no progress of its own (on the 63–75 MB package that was the long wait at "70 %").

**Deltas.** Velopack's plan takes every delta newer than the local base package
(`create_delta_update_strategy`) without asking what each was built over. A delta is built over the
release before it, so the host keeps the plan only when its deltas are exactly the feed's releases after
the installed version up to the target, the installed version is one of the feed's releases and the
local base package is that version (`delta_chain_ok`); otherwise it downloads the full package alone
(`usable_plan`). Without this a copy two versions behind a feed holding one delta downloaded it, failed
the patch and then downloaded the full package from 5 %. A macOS copy installed from the pkg or the disk
image has no base package, so it always takes the full one. Velopack checks every delta it downloads,
but not the full package `Update patch` writes from them, and a hash cannot: the patcher rebuilds the
zip, so a correct patch's SHA-256 differs from the feed's full package (measured on a local two-version
feed, 2026-12-09). A check of the patched package against `TargetFullRelease.SHA256` would fail every
delta update.

**For the owner, not done here:** Cloudflare does not cache `.nupkg` by default (`cf-cache-status:
DYNAMIC` on the packages, which are `immutable` already). A Cache Rule on the updates host making
`*.nupkg` eligible for cache would serve them from the edge; the feeds and their `.sig` must stay
uncached, as they are (`no-cache`).

**Retention.** Each feed lists the newest three versions; the prune deletes the packages neither the
new feed nor the one it replaced lists (a copy that read the old feed a moment earlier can still
download). Every version stays on its GitHub release.

### CI: a workflow on the v2 branch

Version 2 lives in this repository on its own branch (called `v2` here) until
2.0.0 (decision 5).

- **`release-v2.yml` exists only on the `v2` branch** and triggers on
  `push: branches: [v2]`. A push event runs the workflow file of the pushed
  commit [doc: https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#push,
  not re-read this session], so `main` carries nothing of it. Version 1's
  `release.yml`, `checks.yml` and `site.yml` trigger on `branches: [main]`
  [src: .github/workflows/release.yml:3-6; checks.yml:21-23; site.yml:6-8], so
  a push to `v2` never starts a version 1 release. The `v2` branch replaces
  `rust.yml` with its own gates (`rust-v2.yml`; `checks.yml` runs on `v2` too, with a `page-v2` job).
- **The gate is "the tag for this version does not exist yet"**, version 1's
  `check-version` rule [src: .github/workflows/release.yml:12-13,44]. It is
  checked on every push to `v2`, which costs one Ubuntu job of seconds. A
  release that failed on a compile error is retried by the commit that fixes
  it, with no version burned. A dead runner is retried with "Re-run failed
  jobs". `workflow_dispatch` is not relied on: GitHub lists it only for
  workflows on the default branch [doc: same page, `workflow_dispatch`, not
  re-read].
- **Tags**: version 1 tags `v1.x.y` [src: .github/workflows/release.yml:669;
  `git tag`]. Version 2 tags `v2.0.0-beta.N`, then `v2.0.0`. The major number
  keeps the two apart without a prefix. **Every beta GitHub Release is marked
  pre-release**, because the site's "all releases" link is `/releases/latest`
  [src: site/src/release.ts:35], and GitHub leaves pre-releases out of "latest"
  [inferred]. The first v2 release that is not a pre-release is stable 2.0.0,
  and it is meant to become "latest".
- **Concurrency group** `release-v2`, so a v2 and a v1 release can run at once
  but not two of either. The two publish to different buckets.
- **Matrix**: `osx-arm64` on `macos-26`, `win-x64` on `windows-latest`, and
  `win-arm64` only if version 2 targets it. Each job runs: build → sign the
  libraries (macOS, today's script) → `vpk download` the previous release →
  `vpk pack` (macOS signing and notarisation through `vpk`; Windows unsigned) →
  sign the feed with the ed25519 key → upload packages, then the feed last
  with `no-cache` → prune. `vpk` needs the .NET 8 SDK on every runner [doc:
  https://docs.velopack.io/getting-started/rust].
- **Secrets**: the Apple ones are reused (same team, same Developer ID). New:
  `V2_FEED_SIGNING_KEY`, and R2 credentials scoped to `<v2-bucket>`. Variables:
  `R2_BUCKET_V2`, `R2_PUBLIC_URL_V2`.
- **The site lives on `main`** and builds from `main`
  [src: .github/workflows/site.yml:6-11]. The `/beta` page is a change to `main`.
  `release-v2.yml` first copies the release notes to `main` (below), then asks
  for a rebuild with `gh workflow run site.yml --ref main`.
  It must name `main` explicitly: version 1's step passes `GITHUB_REF_NAME`
  [src: .github/workflows/release.yml:786-791], which on `v2` would build the
  site from the wrong tree.
- **No Homebrew cask for the beta.** Version 1's release bumps one
  [src: .github/workflows/release.yml:776-779]. A beta cask can come later, if
  asked for.

**Changesets and changelog.** On `v2`: `.changeset-v2/` and `changelog-v2/`.
`changelog.mjs notes <version> --dir changelog-v2` writes a release's notes
as the packages (`vpk pack --releaseNotes`) and the GitHub release carry them:
the summary as a lead, then the sections, without the frontmatter, which the
player would otherwise show as it is (2.0.0-beta.85 and .86 were packed with
it, so the player's `parseReleaseNotes` also reads past a leading `---`
block). The format is `.changeset/README.md`'s, unchanged. Version 1's
`.changeset/` files that arrive through merges are ignored by v2's tooling. A
version 1 fix that v2 viewers will notice gets its own v2 changeset. After a successful
v2 release, `release-v2.yml` **copies** `changelog-v2/<version>.md` to `main`
(a commit touching only `changelog-v2/`, made with the workflow's token) and
then asks for the site rebuild, so the site builds from `main` alone and
never reads the `v2` branch (decision 9). Merges of `main` into `v2` then
carry the same file back unchanged [inferred]. `changelog:check` on `main`
must accept the folder without a matching version 1 version [inferred].
At 2.0.0, `changelog-v2/` merges into `changelog/` and `.changeset/`
becomes v2's again.

**How `main`'s fixes reach `v2`.** Merge `main` into `v2` after every version 1
release. Merge, never rebase: the project does not rewrite pushed history
(project rule). Files `v2` deleted (`update.rs`, `installer-hooks.nsh`,
`webview2.rs`, the Tauri configuration) produce modify/delete conflicts, and
those are resolved by keeping the deletion. A fix in code both versions share
(the Svelte interface, the torrent and casting crates) therefore arrives without
being written twice. Nothing goes from `v2` back to `main` before 2.0.0,
with **one explicit exception**: the release workflow's copy of
`changelog-v2/<version>.md` to `main` (decision 9), which touches nothing but
that folder;
improvements that version 1 could also use are written down in
[v1-backports.md](v1-backports.md) (project decision of 2026-11-23). At 2.0.0 `v2` is
merged into `main`, and `main`'s workflows become v2's.

### CI cost of the whole lifecycle

Measured on version 1's last successful release: about **12 minutes** of wall
clock, with three build jobs of about 10 minutes each (macOS arm64, Windows x64,
Windows arm64) plus a 1-minute publish [measured: `gh run view` of the run of
2026-11-20]. Version 2 adds the .NET SDK and `vpk pack` to each job, a few
minutes [inferred]. Standard GitHub-hosted runners are free for a public
repository [doc: https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions,
not re-read], so the cost is queue time and wall clock, not money.

| Phase | Per release | Packages built |
|---|---|---|
| Until 2.0.0 | one v2 release (`FramePlayer2`, the stable channel, `2.0.0-beta.N`); version 1's own releases as today | **1 per platform** |
| 2.0.0 | the same, version `2.0.0`. Version 1 gets its last release, which offers the installer | **1 per platform** |
| After | stable releases, and pre-releases on their own channel | **1 per platform** |

### Download page and URLs

- `<site>/blog/frame-player-2` (and `/ru/…`, `/zh/…`) on `main` (decision 20). Its buttons are resolved at build time from
  `<v2-updates-host>/<platform>/releases.<platform>-stable.json`, the way the
  home page reads `latest.json` [src: site/src/releases.ts:13-21]. It also
  carries the unsigned-Windows text below.
- Version 1's download URLs stay exactly as they are.
- Direct links, stable across releases:
  `<v2-updates-host>/win-x64/FramePlayer2-win-Setup.exe`,
  `…/win-x64/FramePlayer2-win-Portable.zip`, `…/osx-arm64/Frame Player 2.dmg`
  [inferred: Velopack names Setup without a version; to be confirmed in step 0].

## Velopack

What it does for this plan, read in its documentation and crate source in
November 2026. V2-2 read its source earlier; where the two agree this does not
repeat V2-2.

**Maturity and license.** MIT, a Rust rewrite of Clowd.Squirrel, ~2.5k stars,
one principal maintainer [doc: https://github.com/velopack/velopack;
https://github.com/clowd/Clowd.Squirrel]. The crate's latest stable is
**1.2.161** (2026-09-29), first published 2024-02-04
[doc: https://crates.io/api/v1/crates/velopack].

**Packaging a Rust app.** `vpk pack -u <packId> -v <version> -p <dir> -e <exe>`,
plus `--packTitle`, `--icon`, `--bundleId`/`--plist` on macOS
[doc: https://docs.velopack.io/getting-started/rust;
https://docs.velopack.io/reference/cli/content/vpk-osx]. `vpk` is a .NET tool:
**CI needs the .NET 8 SDK** although the app is Rust (same page). **macOS
packages can only be built on a Mac** [doc:
https://docs.velopack.io/packaging/cross-compiling]. `--packDir` accepts a
finished `.app` [doc: macOS page above], so the libmpv dylibs travel inside it
as today; nothing in the docs covers bundled dylibs beyond deep signing
[not checked]. Universal binaries are not documented [not checked]; moot while
macOS ships arm64 only [src: .github/workflows/release.yml:83-96].

**In the app.** `VelopackApp::build().run()` first thing in `main` (it may exit
or restart the process); `on_first_run` and `on_restarted` work on every OS;
`UpdateManager::new(source, options, locator)`, `check_for_updates`,
`download_updates(&info, progress)`, `wait_exit_then_apply_updates` (the
recommended quiet path) or `apply_updates_and_restart`; auto-apply on startup
is on by default; no async API [doc:
https://docs.rs/velopack/latest/velopack/struct.VelopackApp.html;
https://docs.rs/velopack/latest/velopack/struct.UpdateManager.html]. Skathi's
host is our own `main` [src: childlayer/mac-ui14/src/main.rs:368-373], so this
fits before `skathi::Builder`.

**Two kinds of hook, and only one of them is cross-platform.** The hooks page
describes **command-line hooks** (`--veloapp-install`, `--veloapp-obsolete`,
`--veloapp-updated`, `--veloapp-uninstall`, with 30 s / 15 s / 15 s / 30 s to
exit) and environment-variable hooks (`VELOPACK_FIRSTRUN`, `VELOPACK_RESTART`)
as cross-platform. It also says the convenience **fast callbacks** that wrap
them are Windows-only and are no-ops on macOS and Linux [doc:
https://docs.velopack.io/integrating/hooks]. The Rust crate agrees:
`on_after_install_fast_callback`, `on_after_update_fast_callback`,
`on_before_update_fast_callback` and `on_before_uninstall_fast_callback` are
`#[cfg(target_os = "windows")]` [doc:
https://docs.rs/crate/velopack/1.2.161/source/src/app.rs]. There is no
conflict between the page and the source; an earlier draft of this file said
there was, and it was wrong. Whether Velopack's macOS installer actually invokes
the command-line hooks is not stated beyond that sentence [not checked]. No hook
can show UI or cancel. **So the migration does not live in a hook** — it lives in
`prepare_data_dir`, as above.

**File associations and URL schemes are not Velopack's.** Issue #29, open
since February 2024: "Velopack does not yet support this"; the suggested
workaround is to write `HKCU\Software\Classes` in the after-install callback
and remove it in the before-uninstall one [doc:
https://github.com/velopack/velopack/issues/29]. That suits this plan:
`shell_handler.rs` already writes and undoes its own registration for the
portable copy [src: src-tauri/src/shell_handler.rs:1-60], so the beta reuses it
with its own names, from those two callbacks. On macOS the declarations come
from `Info.plist` (`--plist`) [inferred]. Shortcuts (Desktop, Start menu) are
Velopack's and are removed on uninstall [doc:
https://docs.velopack.io/integrating/shortcuts].

**Channels.** The default channel is the OS name; **each OS/arch needs its own
channel name** (e.g. `win-x64-stable`, `osx-arm64-stable`), the feed is
`releases.<channel>.json`, and a channel cannot be renamed, only copied [doc:
https://docs.velopack.io/packaging/channels]. Switching an installed copy's
channel is `UpdateOptions { ExplicitChannel, AllowVersionDowngrade }`, and the
app must apply such an update itself [doc:
https://docs.velopack.io/integrating/switching-channels]. This plan uses switching only for
later pre-releases (see "Channels").

**Deltas.** Built when the previous release is in the output directory; CI
runs `vpk download` first; the client falls back to a full package after 10
deltas by default [doc: https://docs.velopack.io/packaging/deltas;
https://docs.rs/velopack/latest/velopack/struct.UpdateOptions.html].

**Hosting.** `vpk upload s3 --endpoint … --bucket … --prefix …
--keepMaxReleases N` for S3-compatible stores (the documented example is
Backblaze B2); R2 is not named [doc:
https://docs.velopack.io/distributing/deploy-cli] — expected to work as a
generic S3 endpoint [inferred], and version 1 already writes R2 with the AWS
CLI, which can stay. The client reads it with `HttpSource` [doc:
https://docs.rs/velopack/latest/velopack/sources/index.html].

**Signing.** Windows: `--signParams` (signtool), `--signTemplate` for other
tools, `--azureTrustedSignFile` without signtool "since 1.3", which is a
pre-release today [doc: https://docs.velopack.io/packaging/signing]. macOS:
`--signAppIdentity`, `--signInstallIdentity` (only for the `.pkg`),
`--signEntitlements` (pass ours — today's `entitlements.plist` exists for
libmpv's needs [src: src-tauri/tauri.macos.conf.json]), `--notaryProfile`,
`--keychain`; deep signing is the default and `--signDisableDeep` is for
pre-signed contents [doc: same page]. Notarisation with an API key directly is
an open issue (#762) [doc: https://github.com/velopack/velopack/issues/762],
hence V2-2's keychain profile built from the existing API key.

**Install location and uninstall.** Windows Setup: per user, one click, into
`%LocalAppData%\<packId>`, `--installto` on the command line; machine-wide only
through `--msi` [doc: https://docs.velopack.io/packaging/installer;
https://docs.velopack.io/packaging/operating-systems/windows]. **Uninstall
deletes the whole `%LocalAppData%\<packId>`** [doc:
https://docs.velopack.io/integrating/uninstalling]; data that must survive goes
elsewhere [doc: https://docs.velopack.io/integrating/preserved-files]. Hence
version 2's data folder is `app.frameplayer2`, never the `FramePlayer2`
install folder — and **the data directory is set explicitly**, because Skathi's
default `%LOCALAPPDATA%\<exe stem>\storage` [src: sk-storage/src/lib.rs:5-7]
would land inside the install folder if the exe were named after the package.
macOS: no uninstaller, the viewer trashes the app [doc: uninstall page].

**Living beside the NSIS installation.** Not documented; migration guides exist
only for ClickOnce and Squirrel [doc:
https://docs.velopack.io/category/migrating]. A different package ID gives a
different folder, uninstall entry and shortcuts, so no collision is expected
[inferred] — to verify in the hello-world.

**Open issues worth tracking** [doc:
https://github.com/velopack/velopack/issues?q=is%3Aissue+is%3Aopen+macos]:
#975 (macOS: the new bundle's signature is not checked before apply — our feed
signature plus a `codesign --verify` of the downloaded bundle closes it),
#1135 (path traversal in `download_updates` — another reason to verify the feed
before Velopack sees it), #1103 (a restart brings the app to the front),
#1102 (an interrupted delta falls back to the full download).

## Windows without a signature

Decision 4: no certificate for now. Version 1 is unsigned on Windows today
[src: .github/workflows/release.yml, no `signtool`], so this changes nothing for
the people who already run it. It does matter more for a beta, because the beta
asks them to run a new, unknown executable.

**What the viewer sees.**

1. The browser may warn that the file "isn't commonly downloaded". Edge, for
   example, then offers *Keep* and *Keep anyway* [not checked: the exact
   wording depends on the browser and version].
2. Running `Setup.exe` from Downloads shows SmartScreen's "Windows protected
   your PC". The viewer clicks *More info*, then *Run anyway* [inferred: the
   file carries the Mark of the Web, and reputation follows the hash and the
   publisher, src: docs/distribution.md:151-170].
3. **Smart App Control blocks it, with no override.** When the cloud service has
   no confident verdict, an unsigned app is blocked, and there is no per-app
   exception; the only way past it is to turn Smart App Control off [doc:
   https://support.microsoft.com/windows/smart-app-control-faq-285ea03d-fa88-4d56-882e-6698afdb7003].
   Version 1 has the same problem today [inferred].

**Does Velopack work unsigned?** Signing is something `vpk pack` does when it
is given `--signParams`, `--signTemplate` or `--azureTrustedSignFile`
[doc: https://docs.velopack.io/packaging/signing]. Nothing in the documentation
makes it a requirement [not checked beyond that page]. Integrity of an update
does not depend on Authenticode either: Velopack checks every package against
the feed's SHA-256, or its SHA-1 when the feed has no SHA-256, and the size
[doc: https://docs.rs/crate/velopack/1.2.161/source/src/manager.rs], and we sign
the feed itself with ed25519.

**What an unsigned build risks for auto-update.**

- **SmartScreen, probably not.** `Update.exe` downloads the packages itself,
  not through a browser, so the new files carry no Mark of the Web, and the
  SmartScreen prompt is a Mark-of-the-Web check [inferred; to confirm in step
  0 by looking for a `Zone.Identifier` stream after an update].
- **Smart App Control, yes, if it is on.** It judges every executable when it
  runs, not only downloaded ones, so an update could be blocked as well
  [inferred from the FAQ above]. It can only be on if it was on when the
  viewer installed the beta, which would have blocked the install anyway.
  Microsoft has since allowed turning it back on [doc: same FAQ].
- **Antivirus heuristics.** An unsigned program in `%LOCALAPPDATA%` that
  downloads executables and replaces itself is a pattern antivirus heuristics
  flag [not checked]. If it happens: file a false-positive report with the
  vendor, and publish SHA-256 sums so a viewer can check the file.

**What the download page says** (proposed, en; ru and zh follow the site's
dictionaries):

> **Windows will warn you.** The beta is not signed with a code-signing
> certificate yet, so Windows does not know who published it. If SmartScreen
> says "Windows protected your PC", click **More info**, then **Run anyway**.
> If Smart App Control is on, Windows will not let you install unsigned
> programs at all. You can wait for a signed release, or use the macOS
> version. The installer's SHA-256 is below; the source is on GitHub.

## Alternatives

- **Tauri's updater format with a separate endpoint.** `latest.json` with a
  minisign signature per platform, no channels — a channel is another endpoint
  [doc: https://v2.tauri.app/plugin/updater/]. Outside Tauri, the same model is
  `cargo-packager-updater` (with `cargo-packager` for dmg/NSIS/MSI) [doc:
  https://docs.rs/cargo-packager-updater/latest/cargo_packager_updater/;
  https://github.com/crabnebula-dev/cargo-packager]. It keeps today's key and
  knowledge but brings back NSIS, the in-place swap and its rules, and has no
  deltas — the ~1 900 lines V2-2 wants to retire [src:
  docs/ROADMAP-v2.md:50-57]. Rejected.
- **Sparkle + WinSparkle.** The most mature macOS updater: EdDSA-signed
  appcast, deltas, real channels (`sparkle:channel`), phased rollout [doc:
  https://sparkle-project.org/documentation/publishing/]; WinSparkle runs
  whatever installer we ship [doc: https://winsparkle.org/]. Two libraries
  behind Objective-C/C FFI (one community crate) and still no Windows installer
  of its own. Strong on macOS alone; a worse whole than Velopack.
- **cargo-dist.** CLI-oriented: shell/PowerShell/MSI/Homebrew installers, no
  `.app`/dmg yet, and its updater only updates what its shell installers put
  down [doc: https://axodotdev.github.io/cargo-dist/book/installers/index.html;
  https://axodotdev.github.io/cargo-dist/book/installers/updater.html]. Not a
  fit for a GUI app with dylibs.
- **Plain GitHub Releases with an in-app check.** No dependency, but signature
  checks, apply, restart and deltas are ours to write. Useful only as the beta's
  very first week if Velopack's hello-world fails; Velopack's `GithubSource`
  reads the same releases [doc: sources link above].

## Migration

### Where it stands (2026-12-11)

Built, as onboarding's import step and Settings → General → "Import from Frame Player 1":

- **Found**: the installed copy on both systems; on Windows also a portable copy, by the magnet
  candidacy's command or a folder the viewer chooses. The version is not read, so the screen says
  "Frame Player 1". Whether a source holds anything is found by reading it.
- **Running**: macOS by bundle identifier; Windows by the store's `LOCK`, which the web view keeps
  open (an open that shares nothing fails), so it is the store that is asked and not a process list.
- **Read**: the web view's store from a copy that is deleted afterwards. macOS through the system's
  `libsqlite3`; Windows through `rusty-leveldb`, tested against a store Chromium itself wrote
  (`src-skathi/src/import-fixture/`) and **not yet against a WebView2 profile of a real version 1**.
- **Merged**: by the rules under "Merging two sources", with these differences. V2-3's settings file
  does not exist yet, so everything goes into the page's `localStorage`, and "still the default" is
  decided per key against a table of this player's defaults (`RULES`, `lib/import-v1/merge.ts`), and
  per field for a setting that is an object: a `seek.short` changed here does not keep version 1's
  `seek.long` out.
  The merge runs at the next start, before the page reads its stores, and the import step restarts
  the player for it (`src-skathi/src/relaunch.rs`: Skathi's `app.restart` is not an embedder's, so the
  host starts itself again and the new process waits for the old one to end). Tombstones are a time per forgotten video, filed under a hash of its identity,
  and the time of the last clear (`frameplayer.forgotten`).
- **Files**: subtitle fonts, mpv.conf's active lines this player's file does not set (as options
  written into version 2's own file, not as a copied file), less the options about version 1's own window and
  folders (`wid`, `vo`, `gpu-api`, `gpu-context`, `log-file`, and `include` and `input-conf`, which
  pull in another file) and those that run something, listen or write a file of the configuration's
  choosing (`script`, `scripts`, `script-opts`, `input-commands`, `input-ipc-server`, the links'
  program, `o`, `stream-record`, and the filter chains `vf`, `af` and `lavfi-complex`, whose
  filters can be told to write a file — so a filter set in version 1 is set again here), and
  mpv's own records of what is played (`save-watch-history`, `watch-history-path`,
  `watch-later-dir`) and `use-filedir-conf`, and any line that is not an option's plain name (`--name`, or a list action such as
  `sub-file-paths-append`, which mpv refuses at its start together with every other option): a copy the viewer
  pointed at is somebody's folder, the viewer's own OpenSubtitles key.

Not taken, against "What migrates": the window's geometry and `remember`; `thumbs` (the exact
preview's default changed sides, and version 1 stored its default); `tv-devices`; `handler`.

Not built: **the torrents** (the remembered list and the move, "Torrents" below; the screen says
they stay in version 1), the OpenSubtitles sign-in (the viewer signs in again on both systems),
version 1's version number on the screen, the watch for version 1 starting during a move (nothing
is moved yet).

### Version 2 reads version 1's data itself

From here to "Privacy" is the plan as it was written before the import was built. It is kept for
its reasoning and its sources; where it and "Where it stands" differ (how a copy is found, the
order of the checks around a read, what is and is not moved), "Where it stands" and the code it
names are what runs.

Decision 2. There is no export from version 1. The importer reads:

- **macOS**: the WebKit SQLite store. The format is measured (above).
- **Windows**: WebView2's LevelDB. Chromium's key/value encoding is to be
  read from Chromium's source; the blocks are Snappy-compressed. **This remains
  the main risk of the migration** [not checked].
- **Files** (`mpv.conf`, fonts, the API key).

**Version 1 must not be running, and the importer opens only a copy.**

- Opening a WAL database, even read-only, can create the `-wal` and `-shm`
  files in the source directory, or fail when it cannot [doc:
  https://sqlite.org/wal.html#read_only_databases]. The importer must leave
  nothing behind in version 1's folders, including new files.
- A LevelDB directory copied while it is written can mix a `CURRENT`, a
  `MANIFEST` and table files from different moments [doc:
  https://github.com/google/leveldb/blob/main/doc/impl.md#files].
- So the importer first confirms version 1 is not running (bundle ID among
  running applications on macOS; on Windows the plan was "no `frameplayer.exe`
  running from a detected installation or portable folder" [inferred], and what
  was built asks the store itself: its `LOCK` file, which a running copy holds). It then copies the
  store's whole directory (the SQLite file **with** any `-wal`/`-shm` beside it,
  or the whole LevelDB folder) into version 2's own scratch space
  (`<v2 data>/import/<timestamp>/`), and confirms that version 1 did not start
  during the copy. Only after that does it open the copy, and only the copy. A
  LevelDB copy must also pass a consistency check: `CURRENT` names a `MANIFEST`
  that is present, and every table that manifest lists is present. If the check
  fails, the importer takes the copy again. (That check and the second copy were the plan; as
  built the copy is taken once and opened, and a copy that cannot be read is an error the screen
  shows, with the import still there to ask again.) Files are copied, never opened in
  place.
- While version 1 is running, the screen says so and waits ("Quit Frame Player
  to import"). It never ends version 1. Nothing is imported from a live store.

The presence of `%LOCALAPPDATA%\app.frameplayer\EBWebView` is **not** evidence
that version 1 is installed. Issue #81 shows a portable copy creating it even on
a machine with no installation [src: issue #81]. The evidence is a Local Storage
database containing `frameplayer.*` keys.

### Onboarding: finding version 1 and offering the import

**When.** On the first start of version 2, inside V2-9's welcome screen
[src: docs/ROADMAP-v2.md:330-356], as its first step when version 1 is found.
The detection itself runs in `prepare_data_dir`, before storage loads
[src: sk-app/src/embed.rs:378-381]. Because an error there stops startup, it
catches everything and turns failures into a line on the screen. The import is
**not** a Velopack hook: Velopack's install hooks exist only on Windows [doc:
https://docs.rs/crate/velopack/1.2.161/source/src/app.rs], and a copy dragged
out of a disk image, or a portable copy, never runs one.

**Detection.**

| Kind | How it is found | Source |
|---|---|---|
| Installed, Windows | the uninstall entry under `HKCU\…\Uninstall` whose `InstallLocation` holds `frameplayer.exe`, its `DisplayVersion`; then a Local Storage database with `frameplayer.*` keys under `%LOCALAPPDATA%\app.frameplayer\EBWebView` | [src: src-tauri/src/portable.rs:175-235 — version 1 reads the same entry] |
| Installed, macOS | Launch Services for `app.frameplayer`, its `CFBundleShortVersionString`; the WebKit store under `~/Library/WebKit/app.frameplayer` | [measured: path above] |
| Portable, Windows | the command of `FramePlayer.Magnet` or any `FramePlayer.<ext>` ProgId → the executable's folder → a `.portable` marker beside it → `.data/` | [src: .claude/rules/sources-and-privacy.md:45 — every copy writes the magnet candidacy; src-tauri/src/portable.rs:20-31] |
| Anything else | "Choose a folder…": a portable copy's folder, or a `.data` folder | — |

**What the screen shows.** A list of groups, each with its count and a
checkbox, all checked by default:

- Watch history: "N videos to continue, N positions". This group is absent
  when version 1's history was off.
- Track and picture choices: N.
- Hotkeys: N changed.
- Settings: N changed (only values that differ from the default, per V2-3).
- Subtitle fonts: N (size).
- Downloaded torrents: N (size), expandable to one row per torrent, plus
  "Remove them from the old version's folder", **on by default**
  (see "Torrents").
- OpenSubtitles account. The plan was to import it on Windows; as built it is
  not moved on either system, and the viewer signs in again (see "Where it
  stands").

If version 1 is running, the whole import waits: "Quit Frame Player to
import", with a live state that turns into the Import button once the process
is gone. The importer never quits or kills version 1. Reading a live store is
not safe (see "Version 2 reads version 1's data itself"), and neither is
moving a live torrent.

**"Import later"** closes the step without importing. Settings → General →
"Import from Frame Player 1…" opens the same screen at any time. That entry
also runs a repeat import, as a **merge** (rules under "Merging two sources").

**Merging two sources.** The importer may run more than once, partially, or
from two sources (an installed and a portable version 1), so the merge rules
are explicit:

- **The destination's privacy settings win.** With history off in version 2,
  nothing history-shaped is imported from any source. Version 2's excluded
  folders filter every identified store, and so do the source's own.
- **Per entry, newest timestamp wins.** Positions, recent items and track
  choices carry `ts` [src: src/lib/history.svelte.ts:56,78,116]. A version 1
  position newer than version 2's is kept, so progress made in version 1 after an
  earlier import is not lost. An entry with no timestamp is taken only when the
  destination has none.
- **Deletions are remembered.** Version 2 keeps a tombstone for every entry the
  viewer forgets (`sourceId` and time) and a "history cleared at" time.
  `clearHistory` and `forgetRecent` write them. A merge never brings back an
  entry older than its tombstone or the clear time, so deleting something in
  version 2 is not undone by a later import from version 1. A tombstone is kept
  only as long as the entry it covers could still arrive, and it holds the id,
  not the title or path [inferred design].
- **Settings**: a source value is applied only where the destination still has
  the default (V2-3 knows which layer a value came from).
- **The import records what it took**: per source, the time of the last import
  and which groups.

**One-way, and version 1 is never written.** The one exception is the torrent
folders the viewer moved. There is no continuous sync: two writers with
diverging schemas, and last-writer-wins storage underneath
[src: sk-storage/src/lib.rs:11-12]. **Switching back** means starting version 1.
Its state is as it was at the import, minus the moved torrents; progress made
in version 2 does not flow back, and the screen says so in one line.

**Proposed strings.** Keys under `onboard.import.*`. The zh column is a draft,
to be written against [zh-glossary.md](zh-glossary.md).

| Key | en | ru | zh (draft) |
|---|---|---|---|
| `title` | Bring over what you had | Перенесите то, что было | 导入原有内容 |
| `found` | Found Frame Player {version} on this computer. | На этом компьютере найден Frame Player {version}. | 在此电脑上找到 Frame Player {version}。 |
| `found_portable` | Found a portable Frame Player in {folder}. | Найдена портативная копия Frame Player в {folder}. | 在 {folder} 中找到便携版 Frame Player。 |
| `history` | Watch history: {videos} to continue, {positions} positions | История: продолжить — {videos}, позиций — {positions} | 观看记录：{videos} 个可继续观看，{positions} 个播放位置 |
| `tracks` | Track and picture choices: {n} | Выбор дорожек и картинки: {n} | 音轨与画面选择：{n} |
| `keys` | Hotkeys you changed: {n} | Изменённые горячие клавиши: {n} | 已修改的快捷键：{n} |
| `settings` | Settings you changed: {n} | Изменённые настройки: {n} | 已修改的设置：{n} |
| `fonts` | Subtitle fonts: {n} ({size}) | Шрифты субтитров: {n} ({size}) | 字幕字体：{n}（{size}） |
| `torrents` | Downloaded torrents: {n} ({size}) | Скачанные торренты: {n} ({size}) | 已下载的种子：{n}（{size}） |
| `torrents_move` | Remove them from the old version's folder | Убрать их из папки старой версии | 从旧版本的文件夹中移除 |
| `torrents_move_hint` | They are moved, not copied, so they take no extra space. The old version will no longer list them. | Они переносятся, а не копируются, поэтому место не удваивается. Старая версия перестанет их показывать. | 种子会被移动而非复制，不会额外占用空间。旧版本将不再显示它们。 |
| `running` | Quit Frame Player to import. | Закройте Frame Player, чтобы перенести данные. | 请退出 Frame Player 以导入数据。 |
| `account_relogin` | OpenSubtitles: you will be asked to sign in again. | OpenSubtitles: нужно будет войти снова. | OpenSubtitles：需要重新登录。 |
| `privacy` | Excluded folders stay excluded. Nothing leaves this computer. | Исключённые папки остаются исключёнными. Ничего не покидает этот компьютер. | 已排除的文件夹仍保持排除。所有数据都不会离开此电脑。 |
| `one_way` | What you watch here does not go back to the old version. | То, что вы посмотрите здесь, в старую версию не вернётся. | 在此观看的进度不会同步回旧版本。 |
| `import` | Import | Перенести | 导入 |
| `later` | Import later | Перенести позже | 稍后导入 |
| `choose` | Choose a folder… | Выбрать папку… | 选择文件夹… |
| `settings_entry` | Import from Frame Player 1… | Перенести из Frame Player 1… | 从 Frame Player 1 导入… |

### What migrates

| Item | v1 location (Win / macOS) | Format | v2 target | Notes |
|---|---|---|---|---|
| Watch positions, continue-watching | localStorage `positions`, `resume` | JSON in web store | Skathi localStorage, same keys | Filtered through `history.excluded` and `history.enabled` again on the way in; `resume` (the update snapshot) is **not** carried — it is a one-shot for v1's own relaunch [src: history.svelte.ts:41] |
| History prefs and privacy roots | `history` | JSON | V2-3 settings | Imported **first**, so the filter above uses them |
| Titles, recent links | `titles`, `links` | JSON | localStorage | Skipped entirely when `history.enabled` is false |
| Remembered tracks, folder tracks, picture, audio offsets | `tracks`, `tracks.folder`, `picture`, `audioOffsets` | JSON | localStorage | Keyed by `sourceId()`, which version 2 shares [src: .claude/rules/sources-and-privacy.md:46] |
| Downloaded subtitle list | `subs` | JSON (paths) | localStorage | Paths point next to videos, outside v1's folders, so they stay valid |
| Hotkeys | `keys` | JSON, overrides only | V2-3 settings | Drop overrides for actions version 2 no longer has; keep `e.code` values as they are |
| Playback and interface prefs | the "Playback prefs", "Interface" rows above | strings/JSON | V2-3 settings | Only non-default values (V2-3). `window` geometry: carried, but clamped to a visible screen and to v2's minimum size |
| Locale | `locale` | string | V2-3 settings | — |
| Catalog, indexer | `catalog`, `indexer`, `tmdb`, `tmdbCdn`, `release*` | JSON | V2-3 settings | `indexerApiKey` is a credential: carried, but stored where v2 keeps secrets if that differs |
| Casting | `castMode`, `castCacheCap`, `tv-hosts`, `airplay-*` | JSON | localStorage | `tv-devices` is a diagnostic trace, skip |
| Watch together | `relay`, `syncName` | strings | V2-3 settings | — |
| Torrent network prefs | `torrent` | JSON | V2-3 settings | — |
| Torrent list | `torrents` + `.meta` in `torrents/` | JSON, metadata bytes | v2's own session | Only the torrents moved (see "Torrents"); added from `.meta`, one re-hash on first open |
| Torrent content | v1's root (default cache `torrents/`) | folders `<Name> [<hash>]` | v2's root | **Moved** (renamed) when selected, never shared; see "Torrents" |
| `mpv.conf` | `%APPDATA%\app.frameplayer\` / `~/Library/Application Support/app.frameplayer/` | text | v2's config dir | Copied as a file; options version 2 does not honour are left in place and reported |
| Subtitle fonts | data `subtitle-fonts/` | font files | v2's data dir | Copied (small); APFS clone on macOS [inferred: `clonefile` costs no space] |
| OpenSubtitles API key | data `opensubtitles.key` | text | v2's data dir | Copied |
| OpenSubtitles login | Credential Manager / keychain `app.frameplayer.opensubtitles` | secret | v2's own entry | Windows: readable, copy [inferred: Credential Manager has no per-app ACL]. macOS: reading another app's item prompts the viewer [inferred: keychain ACLs name the creating app] — **ask once, or simply ask to sign in again** |
| Shell registration choice | `handler` (portable only) | string | — | Not migrated: the beta never registers by default |
| yt-dlp | data `bin/` | binary | — | Not migrated: re-downloaded on demand, as a fresh v1 does |
| Thumbnails, posters, cast, shaders, logs | cache dir | files | — | Not migrated: regenerable caches |
| `install-count` | config dir | word | — | Not migrated (see "Identity") |
| Unknown keys | `frameplayer.*` | — | — | **Not copied.** The importer works from an allowlist of keys **and fields**: each row above names what it takes, and anything else is dropped and counted (by key name, never by value) in the import log. A key version 1 adds later arrives only once the importer learns it. That is the price of the privacy promise: a new store of watched paths must not slip through unfiltered |

### Torrents

Version 1's torrent store, read from source:

- Three different things live under "the torrent directory". **`state`** (the
  app cache's `torrents/`) holds librqbit's session store, the `.meta`
  metadata cache and `.roots.json`. **`root`** is where new torrents go,
  `state` unless the viewer chose a folder. **`roots`** is every place data may
  already be [src: docs/rules/torrents-core.md:18;
  src-tauri/src/torrent/dirs.rs:48,55-100].
- Each torrent is a folder `<Name> [<infohash>]`, and the disk is the source
  of truth [src: docs/rules/torrents-core.md:19].
- **`is_ours` decides what version 1 may delete.** Inside `state` it is
  anything. In any other root it is only a direct child whose name parses back
  to an info hash. `list`, `forget` and `torrent_clear_cache` all go through it
  [src: src-tauri/src/torrent/dirs.rs:151-162; storage.rs:36-54].
- **At startup, `prune_orphaned_store` drops from librqbit's session store
  every torrent whose `output_folder` no longer exists**, together with its
  `<hash>.torrent` and `<hash>.bitv`, before the session restores anything
  [src: src-tauri/src/torrent/session.rs:180-182,480-552].
- A restore otherwise **recreates the folder**: `FileStorage::init` creates every
  file [src: session.rs:480-490]. That is how a deleted torrent used to come
  back as an empty copy of itself, and it is why the prune exists.
- **The remembered-torrent list drops entries whose data is gone, when it is
  read** [src: src/lib/torrent/remembered.ts:36-38].
- **The descriptor budget**: librqbit holds one descriptor per file of every
  torrent in the session. On macOS the soft limit is 256, so `torrent_storage.rs`
  opens files lazily within a process-wide budget [src:
  docs/rules/torrents-core.md:12].
- **Renaming under a live torrent**: on Windows it fails, because the files
  are open. On macOS it succeeds and leaves librqbit writing through handles to
  a path that no longer exists [src: docs/rules/torrents-core.md:19].

#### (a) One download folder shared by both versions

- **Both running, each with its own session.** Two librqbit sessions would
  write the same files, each with its own fastresume `.bitv`. A piece written by
  one is "missing" to the other, which fetches it again; that is harmless but
  wasteful [inferred]. **Deletion is not harmless.** "Delete" or "delete
  watched episodes" in version 1 removes a folder through `forget`, and a
  version 1 cache clear removes every recognised folder in `state`
  [src: docs/rules/torrents-core.md:18]. On macOS the unlink succeeds while
  version 2's session holds the files, so version 2 goes on writing into
  unlinked inodes and loses the data silently. On Windows the delete fails or
  stays pending [inferred]. The next restore of the deleted torrent in version 2
  recreates it as an empty copy [src: session.rs:480-490].
- **Both own the session/resume state.** Each keeps its own `session.json` in
  its own `state`, so neither knows the other changed the disk. Version 1's
  prune catches only a *missing folder*, not changed contents [src:
  session.rs:505-532].
- **Can version 2 own the files while version 1 only loses its entries?** Not
  with the folder shared. Version 1 lists every recognised folder in every root
  straight from disk [src: storage.rs:39-54], so it cannot lose the entries
  while the folders stay in its roots. It also has no "forget but keep files"
  operation for another program's data. Making it safe needs a version 1 change
  (a "foreign" marker that `is_ours` refuses), and every version 1 copy older
  than that change stays dangerous.
- **What version 1's cleanup deletes**: anything inside `state`, and in a
  chosen root only the hash-named folders [src: dirs.rs:151-162]. A shared root
  is therefore exactly the set version 1 is allowed to delete.

**Verdict: no.** It needs a version 1 change to be safe, and old version 1 copies
would never be safe.

#### (b) Onboarding moves the selected torrents (recommended)

- **The unit is a whole torrent folder**, never single files. Moving the
  folder is what makes version 1's next start drop the torrent cleanly through
  the prune. A folder left behind with some files missing would instead be
  restored, and the missing files recreated empty [src: session.rs:480-490,
  505-532].
- **Where they go, chosen so that the move is a rename.**
  - If the torrent is in version 1's `state` (the default), it is renamed into
    version 2's own torrent root. That root is version 2's cache directory, on
    the same volume as version 1's (both under `~/Library/Caches` or
    `%LOCALAPPDATA%`) [inferred].
  - If the torrent is in a root the viewer chose, it is renamed into a
    `Frame Player 2` folder inside that same root, and that folder becomes a
    version 2 root. The torrent stays on the drive the viewer picked, and the
    move is still a rename. Nothing is moved back (decision 7).
  - **The destination is validated against version 1's own deletion rule.**
    `is_ours` accepts **anything** directly under `state`, and in any other root
    a direct child whose name parses to an info hash. Roots are compared
    canonically [src: src-tauri/src/torrent/dirs.rs:151-162]. So the move
    reads version 1's `.roots.json` (`root` and every `seen` entry) and its
    `state` [src: dirs.rs:48,75-100], canonicalises all of them, and refuses a
    destination `D` (the `Frame Player 2` folder or version 2's own root) when:
    - `D` is a version 1 root, or inside one at any depth other than the
      `Frame Player 2` child of a chosen root;
    - `D`'s parent is version 1's `state` (anything directly under `state` is
      deletable);
    - `D` is or contains version 1's `state`;
    - `D`'s name parses to an info hash.

    Only then is the claim true that version 1 never lists or deletes it: its
    name parses to no hash, so `list` and `forget` skip it, and the torrents
    inside it have a parent that is no version 1 root [src: dirs.rs:151-162;
    storage.rs:39-54]. A path that cannot be canonicalised is refused, the
    rule version 1 itself uses [src: dirs.rs:164-175]. If no destination on the
    same volume passes, the torrent is not moved, and the row says why.
  - Same-volume is checked by device ID (macOS) or volume serial number
    (Windows) before renaming [inferred]. A rename is instant and needs no
    space.
- **Copy-then-delete only across volumes**, which happens only when the viewer
  picks another drive. It starts with a space check against the **allocated**
  size. That is blocks on macOS, where librqbit's files are sparse; on Windows
  it is `len()` unless the file is sparse, and version 1 now marks files sparse
  [src: docs/rules/torrents-core.md:19; torrent_storage.rs:36-40]. The copy
  keeps the holes (`SEEK_HOLE`/`SEEK_DATA` on macOS, allocated ranges on
  Windows) [inferred]. **The source is kept until the destination is verified
  and registered**: every file present with the same length, the downloaded
  pieces re-hashed against the torrent's metadata, the metadata copied, and the
  torrent added to version 2's session and its store written. Only then is the
  source deleted, and only after re-checking that version 1 is not running. If
  version 1 started in between, the source stays and the deletion waits for
  the next start of version 2.
- **The metadata comes along as a copy.** Version 2 adds each torrent from
  version 1's cached `.meta` bytes, so there is no network lookup. It does not
  take over version 1's `.bitv`, which is tied to version 1's session and path.
  The cost is one re-hash on the first open: about 3.2 s for a 7.5 GB season
  [src: docs/rules/torrents-core.md:19].
- **The remembered magnets, positions and catalog links** come through the
  localStorage import. Positions are keyed by `sourceId`, so "continue
  watching" finds the moved files [src: .claude/rules/sources-and-privacy.md:46].
- **With "Remove them from the old version's folder" off**, the torrent is
  copied (an APFS clone on macOS, at no space cost [inferred]), or left in place
  and re-fetched by version 2. Version 1 keeps its copy.
- **If version 1 is running, the move is refused and waits.** On macOS a
  rename under a live torrent leaves librqbit writing through stale handles; on
  Windows it fails [src: docs/rules/torrents-core.md:19]. Version 1 is
  detected by bundle ID among running applications (macOS), or by a running
  `frameplayer.exe` from a detected installation or portable folder (Windows)
  [inferred]. The screen waits for it to exit and never ends it.
- **Version 1 starting during the move.** Version 1 honours no lock or marker
  of ours, and copies already installed never will. So the move cannot be made
  airtight from outside. It narrows the window instead:
  - the process check runs again **immediately before each rename**, and on
    macOS the move also watches for `app.frameplayer` launching
    (`NSWorkspace` notification) and stops between two folders;
  - each folder is one rename, so each torrent is either moved or not.

  **The residual risk, stated plainly:** version 1 can start in the
  milliseconds between a check and a rename. Its startup prunes the session
  store *before* it restores torrents [src: session.rs:180-182]. A folder
  renamed after the prune but before the restore is recreated by the restore
  as an empty copy in version 1's folder [src: session.rs:480-490]. The
  viewer's data is already in version 2's folder, so nothing is lost, but
  version 1 shows a 0 MB row until its next start prunes it. On Windows a
  rename that meets an open file fails, and the journal retries it later.
  Restored torrents are paused and their files are opened only on a read
  [src: session.rs:198,317; torrent_storage.rs:21-26], so version 1 holds no
  handle to a folder nobody is playing [inferred].
- **The move is journalled before either side is touched.** The journal
  `<v2 data>/import/torrent-moves.json` is written with a temporary file and a
  rename, like librqbit's store [src: session.rs:537-545]. It holds one record
  per torrent: info hash, source path, destination path, method (rename or
  copy), and state: `planned` → `renamed` | `copying` → `copied` → `verified` →
  `registered` → `source-removed` → `done`. The record is written *before* each
  step and updated after it. At every start, version 2 reads the journal and
  finishes or rolls back each unfinished record:
  - `planned`, with the source still in place: nothing happened yet; drop the
    record.
  - `renamed`, or a rename whose destination exists and source is gone: go on to
    registration.
  - `copying`: delete the partial destination and copy again. The source was
    never touched.
  - `copied` or `verified`, but not registered: verify again, then register.
  - `registered`: remove the source, after the process check.

  A rollback is offered on the onboarding screen for records that cannot go
  forward (destination missing, source present). It renames back or deletes
  the partial copy. Nothing on the source side is removed until the record says
  `registered`.
- **Consent.** "Remove them from the old version's folder" stays on by default
  (decision 3). The onboarding checkbox, with its hint and the per-torrent
  rows, is the viewer's explicit consent. The move runs only after "Import" is
  pressed.

**What version 1 does on its next start** [src]: the prune removes the moved
torrents from the session store, along with their `.torrent`/`.bitv`
(session.rs:505-552). `list` no longer finds the folders (storage.rs:39-54). The
remembered-torrent list drops them when it is read (remembered.ts:36-38). It
does not crash and does not re-download. A "continue watching" card for an
episode still exists, keyed by its source. Opening it re-adds the torrent from
the remembered magnet, if that is still kept, and **downloads again into version
1's folder**, as any re-opened torrent does [inferred from the same files].
**Version 1 needs no change to be correct.** Two optional improvements are
items 6 and 7 of [v1-backports.md](v1-backports.md).

### Privacy

From [docs/rules/sources-and-privacy.md](rules/sources-and-privacy.md) and its
short form:

- The importer is local: nothing it reads leaves the machine; no request is
  made on its behalf.
- `history.enabled = false` means positions, titles, links, `subs` and the
  folder track memory are not imported at all; excluded folders filter every
  identified store, using the same `sourceId`/`pathUnder` test version 1 uses
  [src: .claude/rules/sources-and-privacy.md:46,50].
- Thumbnail storyboards are not migrated, so a private folder cannot leak one
  through the copy [src: history.svelte.ts:1-9 — privacy is enforced in Rust
  for thumbnails].
- The issue report's redaction (the ninth enforcement point) must learn the
  beta's folder names; the import's own log lines carry counts, never paths
  [src: .claude/rules/sources-and-privacy.md:49].
- If the beta turns on Skathi's at-rest encryption, the importer writes
  through Skathi's storage, not into `localStorage.json` by hand, or the first
  boot seals plaintext the import left behind and the two disagree
  [src: sk-storage/src/lib.rs:5-13; sk-app/src/embed.rs:360-367].

## The announcement feed

One signed feed feeds both players. The design, with a live mock of every
surface and the open choices, is the "Анонсы и бета" artifact of 2026-12-01.

- **Where**: `<v1-updates-host>/announce/feed.json` and `.sig`, beside
  `catalog.json`; media under content-hashed names, video in a bucket of its
  own. Not `latest.json`: the Tauri updater hands the app a manifest only when
  it announces a newer version [inferred from src: src/lib/updater.svelte.ts:86-96].
- **Published** by an agent from a chat (see "Publishing"); the feed is signed with
  a key of its own (not the update key) and carries a growing `serial`, so an old
  signed feed cannot be served again: a player refuses a lower one than it has
  seen.
- **Read** by a Rust command a few seconds after the start and every six hours,
  verified, cached; no cookies and no identifiers. A missing file, a bad
  signature or an unknown `format` mean nothing is drawn, so the first release
  that carries the code shows nothing.
- **Links** are accepted only on an allow-listed set of hosts, compiled in. An
  update package is never named here; the player opens a page in the browser.
- **Surfaces**: the title-bar button, the start screen, and `auto`, which shows
  itself (`as`: a notification or the post; `when`: launch, after an update, the
  start screen; `delay`; `autoClose` in seconds, 0 for never; `times`). The post is
  an ordered list of blocks (`text`, `list`, `image`, `video`) and up to two
  actions. An unknown block is skipped.
- **The film's title comes first**: when the button leaves it no room, the button
  becomes the mark alone; the update button stays whole.
- **The feed never carries a colour or a font.** It says `accent` or `quiet`,
  and each player answers in its own look. The same entry is an amber ring in
  version 1, and in an amber version 2 it must not be, because there amber is the
  primary and the update button already wears it.
- **The name and the tag are separate fields.** The button says
  "Frame Player 2"; `tag: "Beta"` is removed at parity by editing the feed,
  with no version 1 release.
- **Targeting**: player (`v1`, `v2`), platform, `minVersion`, dates, and a
  rollout share drawn on the device. Entries about getting version 2 are not
  shown where it is already installed (Windows: its uninstall entry; macOS:
  Launch Services knows `app.frameplayer2`) [inferred].
- **Never** at a start with a file, in fullscreen or the mini player, while
  casting, in a room, during onboarding, or on the very first start.
- A settings switch, "News and invitations", turns off the request itself, and
  the privacy chapter lists it.

### Where version 2 stands (2026-12-11)

Version 2 reads the feed as `player: "v2"` (`src-skathi/src/announce.rs` behind `native:catalog`,
`src-skathi/app/src/lib/announce.svelte.ts`), with the same contract and the same vectors as version
1: the verified cache before the first frame, a read five seconds after the start and every six
hours, one more five minutes after a refused pair, nothing at all with "News and invitations" off
(Settings → General). Its surfaces are its own look: a neutral filled button in the title bar (the
mark alone while a film is open, so the title keeps its room; an `accent` entry only rings in the
accent, the update button keeps the fill), the badge over the name (`NewsBadge`, after "What's new",
which is this copy's own and goes once opened), a notification at the bottom right, and the post in
the player's dialog shell. Not drawn in a launch that opened onboarding, in fullscreen or the mini
player, while casting or in a room. Left: a test publish read by a development build
(`FP_ANNOUNCE_URL`), then the entry for version 2 itself.

### Publishing

The owner writes what is wanted; the agent runs a few commands and shows the
result; nothing reaches viewers before the owner says so.

- `announce new`, `check` (schema, three languages and their lengths, dates, hosts,
  subtitles), `preview` (pictures in both players and three languages, for the
  chat), `publish --to test` (a feed only a developer build reads), `publish --to
  live`, `off <id>`.
- **Drafts and the workflow are in a separate private repository** (decided):
  this one is public, and a draft in it is the announcement. The schema and the
  players' code stay here.
- **The key** (decided) is an Actions secret there with an encrypted offline copy; the agent
  starts the workflow and never holds the key. Stricter and not chosen: a key in
  the login keychain that asks for a press every time, which ties publishing to
  one Mac.
- Media goes up first under hashed names, the feed last; then the workflow reads
  the feed back from the host and verifies it.

### Room invitations

- The invitation page exists: the relay serves `/j/<code>` and offers
  `frameplayer://join/<code>` [src: services/relay/page.go:342].
- Version 2 would share `/j/<code>?v=2`, and the page would offer both buttons,
  the link's own version first. A relay that does not know the parameter ignores
  it and serves today's page [inferred], which a separate page at a new path would
  not give a self-hosted relay.
- Done in the player (2026-12-11): the scheme is declared in the macOS bundle
  (`CFBundleURLTypes`) and registered for the user by an installed copy on Windows
  (Skathi's `appLaunch.registerProtocol`, not `"protocols"`, which a portable copy would register too; the Velopack uninstall hook takes it out), a link reaches
  the page on both systems and raises the room dialog, and the invitation copied is
  `/j/<code>?v=2`. The relay's page does not offer version 2's button yet.
- To research: rooms with both versions in them (the wire contract is
  `shared/sync-protocol.txt`), registering the scheme on both systems (Skathi's
  `protocols` and the Velopack hooks), and what version 1 does with a link that
  names version 2.

### Video in a post

| Way | Version 1 | Version 2 |
|---|---|---|
| YouTube | A direct embed from `tauri://localhost` in WKWebView answers "Error 153" because no Referer is sent; the same embed inside a page served over HTTP plays [measured: a WKWebView harness, 2026-12-01, macOS]. So a wrapper page on `<site>`. WebView2 and Tauri itself [not checked] | Skathi's `<iframe>` (the `webview` feature, off today). Drawn under the page through a hole: no opacity or transform, no fullscreen on macOS [doc: Skathi 0.10, elements/iframe]. Created only after a press on the poster |
| A file from R2 | `<video>`, MP4 H.264/AAC by range requests, subtitles as VTT through a blob `<track>` [measured: a 40 MB file played, sought and showed its cue in WKWebView from `tauri://localhost`, 2026-12-01] | Skathi's `<video>` (the `video` feature, off today); our own controls and our own subtitles, since `<track>` children are ignored [doc: Skathi 0.10, elements/video] |
| In the player itself | Later: an ephemeral source that stays out of the history and the resume snapshot, with a way back to the post; from the start screen only | **Done (2026-12-11)**: with neither `<video>` nor `<iframe>` switched on, this is version 2's only way. A file source plays in the player with the viewer's subtitles beside it and stays out of the history and the resume snapshot (`announce/played.ts`); a YouTube one opens `<site>/embed` in the browser. No way back to the post yet |

A post lists its sources in order; when YouTube does not answer, the file plays.

**Nothing is saved.** In the same probe no video file appeared under the caches or
temporary folders of the WebKit process, and headless Chrome's cache was the same
size with `no-store` and with a cacheable response [measured]. The media is served
`no-store` all the same. This is what the engines did, not a promise of theirs
under memory pressure. WebView2 and Skathi [not checked]. Subtitles are one VTT per
language, fetched by the host and handed to the page, so no CORS is needed. On
YouTube the captions are YouTube's (`cc_load_policy`, `cc_lang_pref`).

## The look

Recorded here because the announcement is seen in both looks at once.

- **Logo: amber.** The same mark as version 1's, the corners in an amber gradient
  around a pale play triangle.
- **Primary colour: amber.** Version 2's page has 74 literals of the indigo pair in
  26 files [measured: `git grep` on `v2-unified`]; they become tokens first, in one
  change that draws the same picture, and the colour changes after. White on amber
  `#f0903c` has a contrast of 2.4:1 and dark `#241003` 7.6:1 [measured: WCAG
  formula], so text on the primary turns dark. Amber sits next to the error red
  (`#f0a0a0`, `#f87171`) and next to any warning, and the catalog's gradient ring
  goes from indigo to violet: all three are looked at again. The seekbar stays
  white (decided 2026-11-28).
- **Font: Onest.** Rubik is named 23 times in 5 files, and `shell/fonts.ts` loads it
  by that name. Widths measured against Rubik are measured again: the settings tab
  row in Russian, the title bar's cluster, the start screen's three buttons. The
  `unicode-range` subsets, the Han punctuation face and the notices
  (`licenses/manifest.json`) follow the face. Tabular digits for the times
  [not checked].
- **Order**: before the first public build, since the site,
  the screenshots and the announcement's pictures are made from it.

## From beta to 2.0.0, and version 1's end

1. **2.0.0 is an ordinary update** on the channel every copy already follows.
   The gate is parity: `app/src/host/unavailable.ts` holds no `missing` row a
   viewer of version 1 would notice, or each remaining one is accepted by name.
2. The tag goes: from About (the version has no pre-release part), from the
   site, from the feed.
3. **Version 1's last releases** announce version 2 as the player to move to.
   The last one can download and open version 2's installer on request, with the
   size and SHA-256 from the signed feed checked before anything runs. It does
   not uninstall or replace itself.
4. Version 2's settings offer "Remove Frame Player 1" only when its import has
   succeeded: on Windows by running version 1's own uninstall entry, on macOS by
   moving the bundle to the Trash. Version 1's data folder stays. [not checked:
   version 1's uninstaller deletes `$INSTDIR\.portable`, and `.data` when its box
   is set, src: src-tauri/installer-hooks.nsh:129-151, so a portable copy is
   never removed this way.]
5. Version 1's bucket and manifest stay online.

The staged replacement of version 1 in place (journal, staging, NSIS retirement,
rollback) and the beta's hand-off, which stood here until 2026-12-01, are gone
with decision 11; git history has them.

## How others did it

- **1Password 7 → 8**, a rewrite: separate app and data; the version 8
  installer moved version 7 to the Trash and left a zipped backup; staff
  advised against running both because both talked to the browser extension
  [doc: https://1password.community/discussion/129914/1password-8-automatically-moves-1password-7-to-the-trash;
  https://1password.community/discussion/127283/can-i-have-both-1password-7-and-8-installed-at-the-same-time].
  Lesson: never touch version 1 automatically during the beta; the shared
  resource that would clash here is the default-player registration.
- **Firefox** since 67: one profile per installation, so Nightly, Beta and
  Release run side by side; data went to the first install opened after the
  change; downgrading can damage a profile [doc:
  https://blog.nightly.mozilla.org/2019/01/14/moving-to-a-profile-per-install-architecture/;
  https://support.mozilla.org/kb/understanding-depth-profile-installation].
  Lesson: separate data and a one-way import, never shared writes.
- **VS Code Insiders** "runs next to the Stable build" [doc:
  https://code.visualstudio.com/insiders/]; **Discord PTB/Canary** are separate
  apps [doc: https://support.discord.com/hc/en-us/articles/360035675191]. Their
  separate data folders are not stated on official pages [not checked]. Their
  shape is a permanent preview edition; this plan deliberately does **not**
  copy that: there is one version 2, and its pre-releases are a channel.

## Risks

1. **Reading WebView2's LevelDB on Windows** remains the main unknown of the
   migration, and there is no export to fall back on. Mitigation: it is step 1
   of the work, against copies of real profiles. If it fails, the Windows beta
   ships anyway, importing files and torrents only; history and settings follow
   in a later beta update (decision 6). Until then the onboarding screen lists
   those two groups as "not yet available on Windows" rather than hiding them.
2. **Unsigned on Windows.** SmartScreen asks once per download. Smart App
   Control blocks it with no override [doc: Smart App Control FAQ above].
   Antivirus false positives are possible.
3. **Velopack on macOS.** An update of a bundle in `/Applications` from a
   standard account has not been tried (V2-2's open question). Issue #975: the
   new bundle's signature is not checked before apply. Notarisation works only
   through a keychain profile (#762).
4. **Two players fighting over the system**: associations, `magnet:`,
   `frameplayer://`, single instance, the keychain. Mitigated by the identity
   table; verified with both installed.
5. **Leaking into version 1's folders**, the shape of issue #81. Mitigation: one
   path function, and the hash check in "Order of work". The torrent move is the
   one write the check expects.
6. **The torrent move.** It is the only step that changes version 1's disk, and
   it runs over tens of gigabytes. Mitigations: whole folders only, rename
   only on the same volume, a destination validated against version 1's
   `is_ours`, a journal written before each step, refuse while version 1 runs
   (with the residual start-up race stated under "Torrents"), and delete across
   volumes only after the copy is verified and registered. Each rule is to be tested against the
   `a_chosen_root_protects_what_it_did_not_create` pattern
   [src: docs/rules/torrents-core.md:18].
7. **Viewers who stay on version 1.** There is no in-place move. Mitigation: the
   announcement feed, shipped in version 1 well before 2.0.0.
8. **The feed key** could end up existing only in GitHub, like version 1's.
   Mitigation: an offline backup from day one.
9. **Branch drift.** Merging `main` into `v2` after every v1 release keeps
   conflicts small; skipping merges makes 2.0.0 one large merge.
10. **Velopack's bus factor**: one principal maintainer. The feed is static
   files, so leaving Velopack later means replacing a client, not the hosting.

## Order of work

Rough effort for one person who knows the code.

| # | Step | Effort | Gate |
|---|---|---|---|
| 0 | **Velopack hello-world of the Skathi app.** macOS: signed, notarised, dmg, then **two** updates (A → B → C) from a static R2 prefix, a standard account, `/Applications`: the first update after a dmg install is a full download, because only Windows installs ship a local base package [doc: https://docs.velopack.io/integrating/overview#delta-fallback-rules], so deltas are judged on the second. Windows, **unsigned**: Setup through SmartScreen, a delta update with no prompt (check for a `Zone.Identifier` on the updated files), uninstall leaving the data folder, all beside an NSIS-installed version 1. Also: `2.0.0-beta.N` → `2.0.0` on one channel | 2–3 days | Go/no-go for Velopack |
| 1 | **Readers for version 1's stores**: macOS SQLite (small); Windows LevelDB against copies of real profiles, taken with version 1 running and not | 2–4 days | Not a release gate: without it Windows imports files and torrents only (decision 6) |
| 2 | Identity: bundle ID, package ID, data dir set explicitly, single-instance key, keychain service, rename in 9 files from the beta's names, shell registration under version 2's names from the Windows hooks | 2–3 days | Checklist run with both installed |
| 3 | Onboarding import: detection, the screen, the groups, privacy filtering, merge on repeat, the settings entry | 4–6 days | Version 1's folders unchanged before/after (hash) |
| 4 | Torrent move: whole folders, same-volume rename, cross-volume copy with a space check, wait for version 1 to exit | 3–4 days | Version 1 starts cleanly after a move, and nothing outside the moved folders changed |
| 5 | The `v2` branch's `release-v2.yml`, `<v2-bucket>`, feed signing and verification, retention, pre-releases on GitHub (built 2026-12-05, "The release pipeline"; not yet run) | 3–4 days | Windows: beta.1 → beta.2 by delta. macOS: beta.1 → beta.2 full (expected, see step 0), then beta.2 → beta.3 by delta |
| 6 | `<site>/blog/frame-player-2` on `main` in three languages, with the unsigned-Windows text and SHA-256 | 1–2 days | — |
| 7 | The look, before the public build: colour tokens (1 day), amber (1 day), the font with its widths measured again (1–2 days), screenshots | 3–4 days | The same picture after the tokens, then a page-by-page look |
| 8 | The announcement feed: checks (1), publishing (3), version 1 (6–7), version 2 (6–7), the post and switching on (1.5); shipped with no feed on the host | 17.5–19.5 days | A test feed on a test host; nothing drawn without one |
| 9 | 2.0.0: parity, the tag, version 1's last release | separate plan | — |

**Verification for every step.** List and hash every file, recursively, under
`%APPDATA%\app.frameplayer`, `%LOCALAPPDATA%\app.frameplayer` and
`%LOCALAPPDATA%\Frame Player`, and under every **portable profile** used in the
test (a portable copy's folder with its `.data`). On macOS, do the same for
`~/Library/{Application Support,Caches,WebKit}/app.frameplayer`. Do it before
and after installing, running, importing, updating and uninstalling the beta,
and compare the two **file lists** as well as the hashes. No file may be
changed, **created** (for example an SQLite `-wal`/`-shm` beside the WebKit
store, or a LevelDB `LOG`) or deleted. The one exception is the torrent folders
a move took away, as recorded in the move journal. Issue #81 shows this test was
missing; it showed changed files, and the test must also catch new ones.

## Open questions

1. The research under "Room invitations".

## Appendix: version 1 changes

The two optional version 1 torrent changes that were listed here have moved
to [v1-backports.md](v1-backports.md), items 6 and 7, beside the other
improvements version 2's work found for version 1. The measurements behind
version 2 itself are in [native-frames.md](native-frames.md).
