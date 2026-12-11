---
paths:
  - "src/lib/history.svelte.ts"
  - "src/lib/source.ts"
  - "src/lib/report*.ts"
  - "src/lib/redact.ts"
  - "src/lib/console-log.ts"
  - "src/lib/trash.ts"
  - "src/lib/components/ReportDialog.svelte"
  - "src/lib/components/StartScreen.svelte"
  - "src/lib/components/start/**"
  - "src-tauri/src/logs.rs"
  - "src-tauri/src/install_count.rs"
  - "src-tauri/src/shell_handler.rs"
  - "src-tauri/src/trash.rs"
  - "src-tauri/src/lib.rs"
  - "src-tauri/tauri.conf.json"
  - "site/installs/**"
  - "src-skathi/app/src/lib/history.svelte.ts"
  - "src-skathi/app/src/lib/recents.ts"
  - "src-skathi/app/src/lib/source.ts"
  - "src-skathi/app/src/lib/report*.ts"
  - "src-skathi/app/src/lib/redact.ts"
  - "src-skathi/app/src/lib/console-log.ts"
  - "src-skathi/app/src/lib/trash.ts"
  - "src-skathi/app/src/lib/components/ReportDialog.svelte"
  - "src-skathi/app/src/lib/components/StartScreen.svelte"
  - "src-skathi/app/src/lib/components/start/**"
  - "src-skathi/src/announce.rs"
  - "src-skathi/app/src/lib/announce.svelte.ts"
  - "src-skathi/app/src/lib/announce/**"
  - "src-skathi/app/src/lib/components/announce/**"
  - "shared/announce/**"
---

# sources-and-privacy — the short form

The short form of [`docs/rules/sources-and-privacy.md`](../../docs/rules/sources-and-privacy.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** What a source is, the watch history and the privacy enforcement points in the page hold for both. The Rust side (`logs.rs`, `install_count.rs`, `shell_handler.rs`, the file associations' registration) is version 1's; the list of video and audio extensions is `src-tauri/tauri.conf.json`'s `fileAssociations` in version 1 and the page's own in version 2 (`src-skathi/app/src/lib/player/files.ts`, a copy: an extension added to one is added to the other by hand). The paths in the tables below are version 1's; version 2's file has the same name under `src-skathi/app/src/`. A change made in one page is not made in the other by itself (`CLAUDE.md`, "Two generations").

## Modules

| Path | What lives there |
|---|---|
| `src/lib/history.svelte.ts` | Watch positions, "continue watching", privacy roots, the update-resume snapshot |
| `src-tauri/src/logs.rs` + `src/lib/report.svelte.ts`, `report-text.ts`, `redact.ts`, `console-log.ts` | The issue report. `logs.rs` is the verbose flag (`logs::verbose()`, every protocol log reads it), stderr captured into a ring and passed through, the mpv log's path and tail, the OS, and the names this process has learned that a report must not carry (`logs::remember`). `console-log.ts` is the frontend's ring, installed by `+layout.ts` before anything logs — a leaf. `report.svelte.ts` gathers, `report-text.ts` lays out (pure), and `redact.ts` takes out paths, links, addresses, identifiers and names from the **finished** text (pure, tested against real wire-log lines). See the ninth enforcement point in [rules/sources-and-privacy](../../docs/rules/sources-and-privacy.md) |
| `src-tauri/src/install_count.rs` + `site/installs/` | The installation count on the landing page: the player's one report of its first launch (platform only, no identifier, before the window so an older installation can tell itself apart by `mpv.conf`), and the counter worker — a Durable Object behind the site's worker, separate because a worker with one gets no preview addresses. See the line in [rules/sources-and-privacy](../../docs/rules/sources-and-privacy.md) |
| `src-tauri/src/shell_handler.rs` | The Windows shell registration for every kind of copy: the file types, the `magnet:` candidate and (for a portable copy) the `frameplayer://` protocol. The installer runs it as `--register-shell` / `--unregister-shell`, an installation updated in place rewrites it at start when its marker is older than `SCHEME`, a portable copy's switch takes and gives it back. Keeps what it displaces (`<ProgId>_backup`, `fp-previous-command`) and gives it back, so a portable copy taking the association does not cost an installed one its own |

## Rules

- **A network source is not a file, and a surprising amount of the player assumes otherwise.** `isNetworkSource()` gates the three that matter: the thumbnail storyboard (it decodes the *whole* file in the background — over a stream … → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **File types on Windows are one ProgId per extension, written by the player, not by Tauri's template.** The template gives every extension of an association one ProgId named after it (`Video`), so Explorer described and sorted all sixteen as one type, and nothing put the player under Settings → Default apps (issue #76). `tauri.windows.conf.json` empties `fileAssociations`; `shell_handler.rs` writes `FramePlayer.<ext>` ("MKV video file"), `OpenWithProgids` and `Capabilities\FileAssociations` from the base file's list, and an association with `rank: Alternate` (audio) is offered but never takes the extension's default. A change to what it writes raises `SCHEME`, which is how copies updated in place, which no installer ran for, pick it up. The same lists are `VIDEO_EXTENSIONS`/`AUDIO_EXTENSIONS` (imported from the configuration, not restated): FFmpeg-demuxable formats only, each a valid ProgId tail.
- **File associations on macOS need UTIs, not extensions**: `bundle.fileAssociations[].contentTypes` → `LSItemContentTypes`. Without it only mp4/mov/avi worked, because modern LaunchServices matches by UTI and `CFBundleTypeExtensions` is a legacy fallback. `public.movie` is the supertype that covers formats declared by other apps (mkv); the explicit UTIs next to it are belt-and-braces. Tauri's association schema is `additionalProperties: false` — no comment keys.
- **Opening files ("Open with", associations)**: two delivery paths that must both work — `argv`/single-instance on Windows, an Apple Event (`RunEvent::Opened`) on macOS — and both funnel into `deliver_files()`, a buffer the frontend drains with `take_pending_files` on the event *and* on window focus. A file argument comes out absolute (joined to the *launcher's* directory) and without `\\?\`. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **A link from outside is offered, never obeyed.** `frameplayer://join/<code>` raises the room dialog and a `magnet:` the link box, each with the link typed in — any page can fire a scheme, and a magnet opened on arrival stops the film and announces this machine to a swarm the page chose. `magnet` is never in the deep-link plugin's `schemes`, which the Windows installer writes over the viewer's torrent client: macOS declares it in `Info.plist`, Windows enters the player as a *candidate* (`RegisteredApplications` → `Capabilities\URLAssociations` → `FramePlayer.Magnet`, written by shell_handler.rs for every copy — the installer runs it with `--register-shell`) and delivers it through `deliver_deep_links` / `take_launch_magnet`. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **What a source *is* is not how the player reaches it.** Everything remembered about a video — position, chosen tracks, title — is filed under `sourceId()` (source.ts), not under the path. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **A video's name is asked for only when it is not already free, and only from the site serving it.** mpv supplies `media-title` for anything that plays (yt-dlp resolves the page), so that is recorded into one cache keyed by … → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **The start screen shows the title the player showed, not the file name.** A path is written for sorting, not for reading, and for a link it is a video id with a tracking query attached — so `frameplayer.positions` carries the … → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **The issue report is the ninth privacy enforcement point, and redaction runs over the assembled text, never over known fields.** So no source of lines can reach the output around it; names come in as literals (`logs::remember` where discovery reads them), a device model is kept and its owner's name is not, and nothing leaves until the viewer has seen the exact string — the issue link carries only the version and the OS. The verbose log is one `AtomicBool`, read at every call site, switched at runtime and forgotten at restart; stderr is captured with a passthrough, and the capture's reader must never write to stderr. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **Watch history & privacy**: a file enters the history only once playback passes `min(15 s, 5 % of duration)` and leaves it again past 97 % (v2: or in the closing credits, `finishedAt`) — the relative half of that floor is not optional, a flat 15 s made anything shorter than … → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **The installation count is one request in the life of an installation, carrying the platform and nothing else.** `install_count.rs` runs before the main window, because an installation older than the counter is in the site's starting number and knows itself by the `mpv.conf` the frontend writes on every first start. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **Sending the playing file to the trash acts only on a local file, only to the trash, and only after mpv has let go of it.** Unbound by default; refused for streams, torrents, casting and rooms out loud; `playlist-remove current` → wait for `path` to move → `trash_file` → `forgetRecent`; nothing falls back to a permanent delete (Windows refuses non-fixed drives, where the shell would). → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **The announcement feed is one signed file read with nothing that identifies the installation, and the switch turns off the request, not the drawing.** Same host and headers as the update check, at start and every 6 h, only while *News and invitations* is on; targeting (rollout draw, v2 installed, version, dates) is decided here and never sent. Not a tenth enforcement point because nothing about a file is in it — an identifier, a "shown" ping or an impression count would make it one. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)

## Version 2 only

- **The pins are a store like the others, in a key of their own.** `frameplayer.pins` (`src-skathi/app/src/lib/history.svelte.ts`) names what was watched as plainly as a position does: it is in `IDENTIFIED_STORES`, nothing private is written to it, `loadRecent` drops what has become private by its id and by how it is opened, and clearing the "continue watching" list clears it too. The positions' format is version 1's and stays: version 1's data is imported into it, so anything new goes into a new key (`frameplayer.home` is the screen's own preference and is about no video).
- **"Send" in the issue report posts exactly what the dialog shows, and only when pressed.** The viewer's words, an optional email and, for a problem, the redacted report — an idea carries none — go as one body built by `feedbackBody` (`report-text.ts`) to `frameplayer.app/api/feedback` (`src-skathi/src/feedback.rs`: gzip, post, nothing added, nothing retried later); the intake (`site/feedback/`) keeps it privately and answers with an id the dialog shows. A second path by which the report leaves the machine, under the same ninth enforcement point: the redaction stays the page's last step over the assembled text, and nothing about the playing file is added on the way. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
- **A removal is done at once and can be taken back from memory.** Each store's `purge` returns what puts its entries back; nothing is kept on disk for it, it never overwrites what was written since, and excluding a folder, switching the history off or clearing it forgets it (`forgetUndo`). "Locate" (`relocateRecent`) files a moved file's records under its new path, and its missing neighbours' when they are there too, and changes nothing when the new place is one nothing may be recorded about.
- **Version 2 reads the feed as `player: "v2"`.** `src-skathi/src/announce.rs` behind `native:catalog`, the page's `announce.svelte.ts`; the payload's version is passed in, an invitation to install Frame Player 2 is never shown in it, and a video in a post plays in the player (a file) or the browser (YouTube), never in the page. → [sources-and-privacy](../../docs/rules/sources-and-privacy.md)
