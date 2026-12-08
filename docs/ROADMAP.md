# Roadmap

What has shipped, what is planned, and what is only being considered.

Numbers are stable: code comments refer to items by them ("ROADMAP 21"), so a
shipped item keeps its number for ever and new work continues the sequence.

The measure throughout is **value ÷ effort against what a viewer actually
does** — not feature parity with other players. Several of the entries below are
in the "considered" list precisely because they would be impressive and change
nothing about watching a film.

## Shipped

| # | Feature |
|---|---|
| 1 | Frame export — save or copy the current frame, through mpv so it keeps what the video output produced |
| 2 | Subtitle and audio delay, remembered per file |
| 3 | External subtitle and audio files, by drop or picker |
| 4 | Volume above 100 % |
| 5 | Preferred track languages, as an ordered list |
| 6 | The standard hotkey set, with an editor (18) |
| 7 | Chapters: list, navigation, marks on the seekbar, skip-intro/credits offers |
| 8 | Playlist panel and folder auto-queue around the opened file |
| 9 | A–B loop |
| 10 | Media info panel — a live readout, not a snapshot |
| 11 | Picture geometry: rotation, aspect override, pan-and-scan |
| 12 | Audio device selection |
| 13 | Volume leveling |
| 14 | Subtitle appearance: size, position, border style |
| 15 | Network streams via yt-dlp, with the binary managed by the player |
| 16 | Subtitle search and download from OpenSubtitles, by file hash first |
| 17 | Mini player — a small always-on-top window that floats over other applications' fullscreen |
| 18 | Keybinding editor |
| 19 | Per-file and per-folder track memory, matched by description rather than index |
| 20 | Source identity: one key per video, independent of how it is reached |
| 21 | Torrent streaming — piece priority from playback, buffered bands on the seekbar, season as a queue |
| 25 | Content languages beyond the two interface languages |
| 26 | Casting to a television — Google Cast and DLNA, including torrents |
| 32 | Watching together — a shared timeline over a small relay, with torrents picked up by the other players automatically |
| 33 | Catalog — browse and search films and series, then pick a release for one, with metadata through a proxy of our own so the player carries no API key |
| 28 | Subtitles lifted clear of the control bar while it is up |
| 34 | Black bars removed: measured across the whole file, or cut to a named shape; the choice holds for the whole playlist and each file is measured for itself |
| 35 | Seek steps the viewer sets, for the arrows and for J/L |
| 36 | Brightness, contrast, saturation, gamma and hue, per file, per playlist or for every file, set in a menu that turns see-through while a slider moves |
| 37 | AirPlay on the Mac, through the system's own player and list of receivers; deliberately not on Windows ([airplay.md](airplay.md)) |
| 38 | Upscaling by neural-network shaders, for one file or a whole playlist, saying when the size on screen makes it unnecessary |
| 39 | Audio files as music: the cover (in the file or beside it), the tags and `.lrc` lyrics on a screen of their own, an album queued in track order and played on without a gap, ReplayGain, and songs kept out of the watch history |

Details for the larger ones: [torrents.md](torrents.md), [casting.md](casting.md),
[watch-together.md](watch-together.md), [catalog.md](catalog.md).

Everything not listed — seekbar thumbnails, resume, watch history, zoom and pan,
window preferences, HDR handling, the updater, media keys, the macOS menu bar —
predates the roadmap and is described in [architecture.md](architecture.md).

## Planned

### 27. Subtitles on the television

Casting currently sends no subtitles of its own. Both transports have a path and
they are different sizes.

**Cast** takes a WebVTT track alongside the media: extract the chosen subtitle
track, serve it from the same server with cross-origin headers, and declare it
in the load message. Image subtitles (PGS, VobSub) are out of scope — they would
need the video transcode rung that does not exist.

**DLNA** is smaller and stranger. A release goes over whole, so the television
already has every subtitle track in the file and can select one with its own
remote; the vendor extension found on one renderer is an on/off switch, not a
track chooser — its allowed values are literally `UNKNOWN`, `ON`, `OFF`. Its
value is that the companion read-back exists, so a toggle in the player can show
the truth rather than a guess. An hour of work, and only where the device
declares the extension.


### 29. Playback speed on the remote

Both transports can carry it (the Cast media namespace has a playback rate; the
UPnP play action takes a speed). Currently the speed keys refuse while casting.
Small.

### 30. Free-space preflight before preparing

Preparing a compatible copy can fill the disk, and the failure surfaces as a
generic encoder error. Check first and say so.

### 31. Fetch in the background, watch when it is ready

A slow swarm is not a broken one, and the player has exactly one answer for both
today: sit on the loading overlay and count peers. When the rate is such that
playback cannot keep up — a torrent with two distant seeders at 40 KB/s is
ordinary, not pathological — the useful offer is the opposite of streaming:
go back to the start screen, leave the torrent fetching, and say when there is
enough to start.

The pieces already exist. `torrent_prefetch` is exactly "fetch this file with
nobody reading it", bounded to one file and already used for the next episode.
`torrent_buffered` is the map, and the start-screen row already polls and prints
a line. So the work is the *rule* and the *offer*, not the mechanism:

- **When to offer.** Not a timer: a stall that clears in eight seconds must not
  raise a dialog. The signal is a rate that cannot sustain playback — the file's
  own bitrate is knowable (`file-size / duration`) and the swarm's rate is in the
  status — held for long enough that it is the swarm rather than a cold seek.
- **What "ready" means.** A percentage is the wrong measure, because a lead that
  is enough for a 2 Mbit rip is nothing for a 4K remux. It is a *time* lead:
  contiguous bytes from the start, divided by the bitrate, against the remaining
  download at the observed rate. That is the same arithmetic the cast rung's
  `STREAM_LEAD_BYTES` makes by hand, and it should be shared rather than copied.
- **Where it says so.** The torrent row on the start screen is already the place
  a season is picked up from, and it already carries a line under the name. A
  fetching torrent belongs there, with its rate and its estimate, and it becomes
  clickable when the lead is there.
- **What it must not become.** A resident BitTorrent client. One file at a time,
  only ever a file the viewer asked for, and it stops when the app does — the
  same three bounds `prefetch` is written under.

Worth doing on its own merits and *not* as a workaround: the bug that prompted
it (a release with 24 seeders that would not download at all) was a
dead tracker announce, not a slow swarm — see the tracker section of
`torrents.md` and `src-tauri/vendor/README.md`.

### 40. Our own libmpv: direct bindings and a patch stack

Each item would replace a workaround the player carries today. **Step back
from a cache of frames already shown**, with no seek and no reversal buffer. **A
step that mpv queues instead of dropping** during an exact seek. **The hardware
decoder given back at a keyframe** during playback, instead of a resume that
costs up to 1.6 s. **An event when the reversal buffer overflows.** **Several
properties set in one frame**, which would retire `zoompan.lua`. **Hover
previews decoded inside libmpv**, in playback's own colour. **The keyframe
index as a property.** **An event per presented frame.**

It starts with something that needs no mpv build: replacing `libmpv-wrapper`
with direct bindings, which retires both crash rules at the top of
[architecture.md](architecture.md). Windows needs a libmpv build of our own
before any patch reaches it. Each patch, its cost, the build and the order are
in [mpv-patches.md](mpv-patches.md).

### 41. Clips from the A–B loop

The loop already marks a stretch of the film; saving it is the missing half. Two
kinds, because they are different jobs. **Without re-encoding** is instant and
keeps the original picture, but can only start on a keyframe, so the viewer is
told where it will really start. **For sharing** re-encodes to a small file that
a messenger plays, cut to the exact frame, with the chosen audio track and, if
asked, the subtitles burned in. Open: which encoder ships (what the bundled
FFmpeg builds carry, what their licences ask, and the hardware encoders), and
what a file still being downloaded may offer: only a stretch that is already
whole on the disk.

### 42. AnimeJaNai upscaling

A mode above "Anime" in the upscaling panel (item 38), for a strong graphics
card. Unlike ArtCNN and Anime4K these are ONNX models and not mpv shaders: they
need an inference engine inside the filter chain. The project runs them with
TensorRT on NVIDIA and DirectML on AMD and Intel, on Windows and Linux; its own
minimum for 1080p to 4K is an RTX 3060 for the lightest profile. So the engine
and the models are a download on request, never part of the installer.

**The licence comes first.** The project's repository is CC BY-NC-SA 4.0
(checked December 2026): no commercial use, derivatives under the same terms.
That does not fit inside a GPL-3.0 application, so the models cannot ship with
it. What is left to find out is whether their author agrees to other terms, and
failing that, whether the player may only run a model the viewer downloaded from
the author. Then: whether the frames can stay on the graphics card, how it meets
HDR and the renderer of version 2, and whether macOS has a way at all (Core ML).

### 43. Choosing the video track

A file can carry several pictures: SDR and HDR, two cuts, a camera angle. The
player counts video tracks and offers no choice. A menu that exists only when
there is more than one, with resolution, codec and range in the row, cover art
left out, and the choice remembered the way the audio choice is. Everything that
was worked out for the old picture follows the switch: the previews, the crop,
the upscaler, and what casting says the television will get.

### 44. Frames and clips in folders

Saved frames all land in one `Frame Player` folder in Pictures. An option, off by
default, puts them, and the clips of item 41, in a folder per series or film, and
per season under it. The name comes from the same release-name parsing the rest
of the player uses, and a file it cannot name stays in the common folder. A file
under a private root keeps the plain folder: a folder named after a film is a
record of having watched it.

### 45. Retiming subtitles by what is heard

Delay and the frame-rate stretch exist, and both ask for a number. The viewer
knows something else: which line is being said now. Pick a line from a short list
around the current moment, press "this is now", and the delay is what follows
from it. A second mark, far enough from the first, gives the delay and the
stretch together, which is what a drifting subtitle needs. Text tracks first; for
image tracks, where there are times but no words, the list can only show times.
Remembered for the file, undone in one press, and never written into the
subtitle file itself.

### 46. Skipping the intro and the ending without chapters

The skip button (item 7) appears only when a chapter is named as an intro or as
credits, and most series carry no chapters at all. What every episode of a
season shares is the same theme music, so compare the sound: an audio
fingerprint (Chromaprint, the method Jellyfin's Intro Skipper and the
fingerprint scripts for mpv use) of the first ~10 minutes and the last ~5–8
minutes of this episode against a neighbour from the playlist or the folder.
The longest common stretch over ~20 s at the start is the intro, at the end the
ending; both feed the existing button and its kinds, which do not change. No
model and no network. Estimated cost, not measured: a second or three of one
core for two episodes, done in the background while the opening plays, through
the same FFmpeg sidecar as the previews, and fingerprints of tens of kilobytes
cached per file. Measure that first, on real seasons.

What it cannot do: a film, a first episode with no neighbour, a cold open that
moves the theme, an opening that changes mid-season. **Torrents** are the hard
case: sound is interleaved with picture, so fingerprinting the next episode means
downloading its first ten minutes whole, hundreds of megabytes competing with
the episode playing. Only an episode already complete on the disk is compared.
Open: Chromaprint inside the bundled FFmpeg or a library of our own, and its
licence against what the notices already carry.

### 47. Skip times from TheIntroDB and AniSkip

Community databases of intro, recap, credits and preview times: TheIntroDB for
series and films by TMDB id (what Infuse reads), AniSkip for anime openings and
endings. Nearly free to run, and the only way to cover a film's credits without
analysis. The cost is privacy: the request tells an outside service what is being
watched, at the moment it is watched. So it is a setting, off by default, asked
only for a file the catalog (item 33) already identified, never for one under a
private root, and through the same proxy discipline as the catalog. A new kind of
request leaving the machine, so it is a new enforcement point in
[rules/sources-and-privacy](rules/sources-and-privacy.md) before it is code.
Behind item 46: local detection first, the database where it has nothing.
### 48. A slow torrent member is not sent where they have nothing

In a room, a member whose torrent downloads slower than the room plays is
corrected like anybody else: when they fall more than two seconds behind, the
reconciler seeks them to the room's position. On a torrent that position is
usually a stretch they have not downloaded, so the seek lands on a hole, the
player stalls on it, the room waits for them (or plays on without them, once
45 s pass with nothing arriving), and the next correction sends them further
ahead into another hole. The buffer map (`torrent.buffered`) already says what
has arrived; the reconciler does not read it. It says it in bytes, not in time:
on a variable-bitrate file a position read proportionally can look covered
while its bytes are missing, so the guard needs a time-to-byte mapping (the
demuxer's index, or mpv's `demuxer-cache-state` ranges) or has to be a
best-effort margin.

The plan: never seek a torrent member into a region their map does not cover.
What to do instead is the open question, with three candidates — **catch up by
speed** (play what they have, slightly fast, until the room's position is
inside downloaded data; cheap, but can take minutes and the room watches
somebody permanently behind), **wait** (hold them where their data ends, let
the piece priority follow the room's position, and seek once it has arrived;
needs the piece priority to be told about a position nobody is playing yet),
or **rejoin at the nearest downloaded point** (seek to the furthest downloaded
moment before the room's position and say how far behind they are). Which one
reads as watching *together* has to be tried with a real slow swarm and real
people. Where this lives: `reconcile()` in `src/lib/sync/apply.svelte.ts`, the
buffer map in `src/lib/torrent/state.svelte.ts`, piece priority in
`docs/torrents.md`.

## Under consideration

No firm plans. Each of these is either large, dependent on somebody else's
platform, or of unproven value — kept here with the reasoning so the next
evaluation does not start from zero.

### Shell integration on Windows: thumbnails and the preview pane

A folder of `.mkv` files in Explorer is a grid of identical icons. Two of the
three mechanisms behind the word "preview" cost nothing to run — a thumbnail
provider and a preview handler are both components the shell loads on demand and
drops again, with no background process. The work is COM registration, a
separate small binary, and the shell's caching behavior, which is
unforgiving of a slow or crashing provider.

### Quick Look on Space (Windows)

Separate from the above because it is the one part that **cannot be done without
a process running all the time**, which is a product decision rather than an
implementation detail. There is no extension point: Space toggles selection,
Windows has no built-in equivalent, and the shell offers no hook for "a key
opened a preview". Every utility that does this keeps a resident process.

### Miracast

Not hard so much as a different product: it is screen mirroring, so the sender
encodes the display and streams it over a peer-to-peer link. This player has no
frames to encode — the video is not in the compositing tree — and macOS has no
support for the protocol at all.

### Device calibration

An automated pass that plays a few probe files on a television and records what
worked, so the compatibility ladder becomes measured fact per device rather than
inference. Its value dropped sharply once DLNA landed: a renderer publishes its
own format list, and the device check in the picker already shows it. What is
left is the part a machine cannot judge — whether surround actually reached the
room — which is two questions to a listener, not a wizard.

### Durable storage beyond the webview

Preferences and history live in the webview's local storage, which is per
application identity and outside any browser's profile — so clearing a browser
cache does not touch it. Two risks remain: an identity change orphans everything
silently (this has already happened across renames), and cleaning utilities do
sweep the directory. The proportionate fix is a mirror, not a rewrite: write
through to a file in the application's own data directory and restore on startup
when a key is missing. The whole store is a few kilobytes, and every call site
stays synchronous — which a store-plugin migration would not allow.

### Segmented streaming for a receiver without DLNA

The one case neither shipped transport reaches: a Cast-only receiver and a
source that is not fully downloaded and would need repacking. The segmenter
exists and is wired to nothing. It would carry H.264 with stereo only, which is
why it is not a priority.

### Posters for ordinary files

The start screen decodes a frame from the file when it needs one. A capture
taken while the file plays already exists for torrents, and generalising it
would give every entry a picture that outlives a rename, a deletion or an
unplugged drive. Small, and only worth doing if those cases turn out to matter.

### A render-API presenter

Replacing the child-view embedding with our own surface and mpv's render API.
Frame-exact control, sub-5 ms stepping, perfect color agreement between the
video and what is drawn over it — at the cost of the hardest native work on both
platforms. The current architecture does not preclude it, which is the reason it
can stay on this list rather than being decided now.

### Finding the credits of a film

Low priority. Item 46 needs a second episode to compare with; a film has none.
What Plex does instead is a trained model over text in the frame, black frames
and undisclosed other signals. A cheaper version: the last ~15 minutes at one
frame a second, black frames (as `blackdetect` finds them) plus how much of the
frame is text, optionally a small text-detection or "credits or not" model of a
few to tens of megabytes through ONNX. Estimated: 5–15 s of decoding, done ahead
of time, and the model's weight in the installer. No open model trained for this
was found, so it would be ours to train; scenes during the credits and credits
over the film are where it goes wrong. Only ever a button, never an automatic
skip.

### The relay on Cloudflare Workers and Durable Objects

Today the relay is one container, and its rooms live in that process's memory:
a restart or a deploy ends every room in progress, and the one machine is the
whole of the uptime. A Durable Object per room fits the relay's shape — the room
code names the object, so everybody in a room reaches the same one wherever they
are; the object starts near whoever opened the room; an alarm replaces the sweep
that ends an empty room; a Worker in front takes the upgrade, the invitation
page and the "does this room exist" probe.

It is a rewrite in TypeScript, not a move, and three things change on the way.
The Hibernation API is required — without it an object is billed for as long as
any socket is open — and hibernation can evict the object from memory, so the
room (timeline, members, rules, readiness) has to live in the object's storage
or the sockets' attachments rather than in variables. Our `ping` carries the
relay's clock, which a fixed auto-response cannot, so every ping wakes the
object. A deploy no longer has to drop the sockets: code updates are deferred by
default (since 2026-10-30), and an object that hibernates before the deadline
(`max_delay`, 300 s unless set) takes the new code with its hibernatable sockets
still open. A room in play rarely hibernates, though — the pings wake it — so it
is reset at the deadline, and a runtime update can reset an object at any time.
With the room in storage the members reconnect and carry on, which is better than
today, where a restart loses the room. One client change comes with that: version
1's player retries the room it created with an empty code (`wantRoom` is not set
from `welcome` in `src/lib/sync/wire.svelte.ts`), which opens a new room instead;
version 2's page already goes back to the room's code.

Cost is not the question. At one ping per 10 s plus the occasional timeline,
a viewer sends ~400 messages an hour; WebSocket messages bill at 20:1, so the
plan's included million requests is ~50 000 viewer-hours a month, and each
million beyond it is $0.15. Duration with hibernation stays far inside the
included allowance. What it does cost is a second server to keep: the protocol contract
(`shared/sync-protocol.txt`) gains a third side, because the Go relay stays as
the image for anybody running their own. Reachability from Russia does not change either way: the relay's domain is
already behind Cloudflare's proxy, so the throttling Russian providers apply to
Cloudflare (connections cut after ~16 KB, since mid-2025) already applies to it.
