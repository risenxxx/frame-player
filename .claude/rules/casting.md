---
paths:
  - "src-tauri/src/cast/**"
  - "src-tauri/src/dlna/**"
  - "src-tauri/src/lan_sweep.rs"
  - "src-tauri/src/airplay*.rs"
  - "src-skathi/src/cast/**"
  - "src-skathi/src/dlna/**"
  - "src-skathi/src/lan_sweep.rs"
  - "src-skathi/src/cast_module.rs"
  - "src-skathi/src/airplay*.rs"
  - "src-skathi/src/airplay/**"
  - "src-skathi/src/macos/airplay.*"
  - "src-skathi/src/macos/net_route.rs"
  - "src-skathi/app/src/host/cast.ts"
  - "src-skathi/app/src/lib/cast/**"
  - "src/lib/cast.svelte.ts"
  - "src/lib/cast/**"
  - "src/lib/cast-diagnosis.svelte.ts"
  - "src/lib/airplay-choice.ts"
  - "src/lib/components/Cast*.svelte"
---

# casting — the short form

The short form of [`docs/rules/casting.md`](../../docs/rules/casting.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** All three transports are in both. Version 2's host has its own copies of `cast/`, `dlna/` and `lan_sweep.rs` (`src-skathi/src/`), without Tauri, behind `native:cast` (`src-skathi/src/cast_module.rs`), and its page carries a copy of the page side that reaches them through `src-skathi/app/src/host/cast.ts`. Every rule below holds for both, and a fix to one of those files is made in both generations, each time against the code as it is there. **AirPlay in version 2 is laid out differently**: the session's rules (`connecting` before there is a television, `not_started`, the held seek, the end, a fresh replace as `loading`) are `src-skathi/src/airplay.rs` over a `Backend`, tested with a scripted one; the backend on a Mac is `macos/airplay.m` behind `macos/airplay.rs` (the player, the picker as a subview of the window's content view at the page's anchor, the detector, the names); `airplay_hls.rs` is the rendition and `net_route.rs` (`lan_ip`) the way out past a VPN. A torrent that is still downloading is cast as in version 1 (`serve_torrent` registers it, the LAN server reads it through the process's one torrent service, `torrent::service()`). What version 2 does not have: the headless drivers (`FP_DLNA_PROBE`, `FP_DLNA_PLAY`, `FP_AIRPLAY_PLAY`). What version 2 does that version 1 does not: a stopped server takes its open connections with it, quitting ends a live session of any transport (the receiver is told, the server and ffmpeg go), an AirPlay disconnect releases the LAN server, a second prepare ends the first, a session that ends shuts its side of the connection and reads until the receiver hangs up (dropped with an answer unread, the socket is reset on Windows and the goodbyes behind the first are lost), on Windows every ffmpeg is in a job that ends with the player however the player ends, and its ffmpeg tool is at `Contents/Helpers/ffmpeg` in the macOS bundle. Its tests cast to receivers of their own on loopback (`cast/fake.rs`, `dlna/fake.rs`) and drive AirPlay's session without AVFoundation: `cargo test --locked` in `src-skathi`. **No test or development run looks for or speaks to a real device, and none presses the route picker**: `FPUI_CAST_DEVICES` lists loopback devices in place of any discovery, AirPlay's detection and its name browse included.

## Modules

| Path | What lives there |
|---|---|
| `src-tauri/src/lan_sweep.rs` | Finding a television multicast does not reach: the sweep's address list (remembered hosts, then the private LAN subnets, tunnels and VM switches skipped) and the paced datagram send DLNA's unicast `M-SEARCH` uses. The Cast half (`probe_cast`: `:8009`, then `eureka_info`) lives in cast/discovery.rs |
| `src-tauri/src/cast/` | Casting to TV (Google Cast): mDNS browse (`mdns-sd`, on-demand; `discovery.rs`), a hand-rolled CASTV2 client (TLS to the device's 8009, 4-byte-BE-framed protobuf envelopes with JSON payloads, tokio `select!` pump + dedicated reader task; `castv2.rs`), and the LAN file server (one registered file behind a random token, bound to the interface on the device's subnet; `server.rs`). The ffmpeg prepare is `prepare.rs`; the service state and every Tauri command are in `mod.rs`. Frontend half in `src/lib/cast.svelte.ts` and `src/lib/cast/` (the row below); see "Casting" below and `casting.md` |
| `src-tauri/src/dlna/` | DLNA, the second way to a television: SSDP search over multicast and the unicast sweep (`discovery.rs`), the device description (`description.rs`) read with the string-scanning XML of `xml.rs`, SOAP to AVTransport and RenderingControl (`control.rs`, `avtransport.rs`), DIDL-Lite and the MIME negotiation (`metadata.rs`), the subtitle beside the stream (`caption.rs`), and the two ways to drive it without the window, `FP_DLNA_PROBE` and `FP_DLNA_PLAY` (`headless.rs`). The service, its state and every Tauri command are in `mod.rs` |
| `src-tauri/src/airplay.rs` | AirPlay, macOS only: an `AVPlayer` given the casting server's URL and AVKit's route picker, invisible over the bar's cast button and pressed from the menu's AirPlay row, so the system's own list chooses the television (there is no public API that lists or picks one). `airplay_open/replace/status/control/disconnect` mirror the other two transports' commands; `FP_AIRPLAY_PLAY=<file>` drives one session through them, logged. Frontend half in `castOverAirPlay` in `src/lib/cast/session.ts` and the copy/rendition in `src/lib/cast/airplay.ts`. No Windows half, on purpose — see `docs/airplay.md` |
| `src/lib/cast.svelte.ts` + `src/lib/cast/` | The frontend half of all three transports. `cast.svelte.ts` is only the public face every importer uses — it re-exports, and nothing outside imports `cast/` directly. The code is one module per seam, each importing only those listed before it: `state.svelte.ts` (the types, the reactive `cast` mirror, and `session` — the plain per-session bookkeeping several of the modules write), `prefs`, `record` (the session as the issue report gives it), `devices` (profiles, what a renderer takes, a row's kind, transport and summary), `diagnosis`, `ladder` (`castVerdict`/`airplayVerdict`, the source, the picker's plan), `discovery`, `prepare`, `controls`, `handback` (`endCast`), `airplay` (copy or rendition, its fallback, its track switch), `session` (each transport's start, the poll, the queue — one module because they call one another in a circle) and `tracks`. `playback` imports this, so none of it may import `playback` |
| `src/lib/cast-diagnosis.svelte.ts` | The device check the cast menu offers: the dialog's state, running `diagnoseDevice` and copying the result |
| `src-tauri/src/airplay_hls.rs` + `src/lib/airplay-choice.ts` | AirPlay's HLS rendition: every audio track and text subtitle in one ffmpeg run, WebVTT cut on the video's segments, the master declaring size, range and frame rate (`airplay_hls_prepare`); and the pure decisions around it — the mode (auto / tracks / original), which picture kinds each receiver has refused, when silence after the master is a refusal (`hlsRefused`), and the tracks plan. See the AirPlay bullet in [rules/casting](../../docs/rules/casting.md) |

## Rules

- **Casting (Google Cast) is a URL handoff, and while it runs the window is a remote control.** The TV fetches the file from a LAN HTTP server in cast/server.rs and decodes it itself; mpv stays **paused with the file loaded**, so tracks, … → [casting](../../docs/rules/casting.md)
- **Discovery is multicast, and a router may not carry multicast between the machine and the television — so every search is also a unicast sweep.** Wired/5 GHz vs 2.4 GHz is the case it is for (a precaution — not yet measured against such a router); `lan_sweep.rs` asks remembered addresses, then each LAN host, directly. → [casting](../../docs/rules/casting.md)
- **DLNA is the second way to a television, and the one that asks the least.** A UPnP MediaRenderer *is* the TV's own player, so a release it already decodes plays untouched — measured on the real set: a 6.3 GB 4K HEVC Main-10 … → [casting](../../docs/rules/casting.md)
- **Everything DLNA knows about a television has to be read off that television, because the next one is a different make.** Every rule above was measured against one set, and the failure mode of measuring against one device is … → [casting](../../docs/rules/casting.md)
- **The tolerance of the string-scanning XML lives in one function, and it is the price of not taking a parser.** `tag`/`chunks` compare a **local** name against everything up to the first whitespace, so an attribute … → [casting](../../docs/rules/casting.md)
- **Version 2 converts a picture the television cannot decode — offered, never by itself, though the viewer may allow it once for a television, or for a kind of file on it.** H.264 8-bit from a hardware encoder only (VideoToolbox; NVENC, QSV, AMF, Media Foundation tried in that order on Windows — no libx264), up to 1080p SDR; HLS written as a whole VOD playlist for Cast, one growing MPEG-TS for DLNA (`cast/convert.rs`, `lib/cast/conversion.ts`). A DLNA failure that Cast refuses too ends through `endCast` with the real reason, then offers it (a renderer's refusal crosses as `refused:<phase>:<mime>:…`). One owner per encode, host and page: an epoch taken before the probe, an attempt number compared after every wait; the sound is encoded unless the conversion starts at zero; no `-readrate`, with a free-space check and a watchdog instead. A yes given with the dialog's "convert without asking" set to **all files** is remembered under the television's key alone (never its name and model) and covers whatever it cannot show (an unknown size too); set to **files like this**, it is remembered under the television (its key, or its name and model when both are known — never a name alone) and the conversion's signature (refusal, codec, container for a renderer's refusal, shape, size class: SD to 1024×576, 720p to 1280×720, 1080p above — never the file; `lib/cast/convert-memory.ts`), a larger size class (not merely a larger picture inside one), an unknown size (a file with several pictures included) or a different conversion asks again — through the queue of a session that began from such a yes as well, while a yes in the dialog still covers the rest of its cast, larger and unknown sizes included; a seek or a track switch restarts only the file the conversion began for — a no is never remembered, and Settings → TV forgets them. → [casting](../../docs/rules/casting.md)
- **Version 2: the television is told the title of what it plays, and only that.** The title is read with the path a start admitted, before its first wait (`receiverTitle`, nothing for a private source or for a player no longer on that path), and kept on the session (`castTitle`) for every reload inside it; a start or a track switch compares its attempt after every wait; each host load (Cast and DLNA) takes a number when it is asked for and an older one sends nothing once a newer one exists (`superseded`), DLNA's loads one at a time and a disconnect superseding them all.; Now Playing names nothing while a private file is cast (`nowPlayingVeiled`, its inputs only through the facade's `castPrivacy`), and only then — local playback keeps its title; a downloading torrent is private by the folder its data is written to (the file's path, else `torrentFolder`), and private outright when that folder cannot be learned. → [casting](../../docs/rules/casting.md)
- **Version 2: while a television plays, the casting screen is the picture — for the pointer, and in that nothing of the local picture shows.** `CastScreen.svelte` is a `data-drag-surface` (its box too, its words `pointer-events: none`): a press on it drags the window exactly as on the picture (`onVideoPointerDown`, the same 5px, never a pan of a zoom left from before), and the click a drag ends with is not a pause sent to the television (`onCastScreenClick` reads `suppressNextClick`). A double click is the root's `onVideoDblClick`, never a handler of the card's own: two asked for fullscreen twice, in and straight back out. The card is opaque and static, and its ground is one rule drawn in three places, so neither an old frame of mpv's nor a flat step of light is seen for the length of the session: `.cast-ground` (app.css: the accent at 26 %, white's 12 %, as a radial glow about the middle over a near-black radial, #15151c to #0a0a0e) on the card, under the interface outside `.sk-ui` (`sk-cast-ground`, shell/Root.svelte), which a fullscreen change's mask does not take away (Windows keeps the page drawn through its transition), and on macOS the same two radials as `CAGradientLayer`s over an opaque base, sublayers of the video layer (`windowPictureCovered` with the accent's fill and strength → child.rs `set_covered`; its `BASE_*`/`GLOW_*` and bridge's `CAST_GLOW` change with the rule), because a transition there hides the page's view and shows the video layer alone; all three follow `cast.remote` and the accent (bridge.svelte.ts `initCastFollow`), so the hand-back shows the picture again. → [casting](../../docs/rules/casting.md)
- **Version 2: the mini player is the window's own mode, and casting takes nothing from it.** `mini: 'local'` in `CAST_BEHAVIOR` (playback.svelte.ts): the key, the menu rows and the corner enter it during a cast, the poll goes on through the macOS panel swap, the cover follows `cast.remote` there too. In the mini player the casting screen has a layout of its own (`{#if mini.on}` in `CastScreen.svelte`, the `cs-mini` rules): at rest the television in a chip in the corners' own shape (30px high, 10px in from the top and the left, radius 8, their plate) and the title over the state bottom left; under the pointer the chip stands right of the way back as a third piece of that row (faded under 160px of height), the two lines give way to the seekbar (lifted over its times from 250px), ending the cast is the free top right corner; nothing it draws meets a corner, play, the times or the finer drag's hint; play and pause, the way back and the seekbar stay the mini player's (`MiniButton.svelte`). Version 1's casting build refused the mode (2026-08-07, among the "local-only" actions) for no reason it recorded; version 1 still does. → [casting](../../docs/rules/casting.md)
- **AirPlay is the system's, on the Mac only, and the session starts before there is a television.** One menu row opens the system's list (an invisible `AVRoutePickerView` over the bar's cast button, pressed — the system picks the side, so the anchor is what decides it); the session is `connecting` with an `AVPlayer` muted beside mpv until the route goes external, and a television with AirPlay switched off — or a list closed without a pick — tells the Mac nothing, so `not_started` ends it. **Tracks and subtitles go as an HLS rendition and the original picture as an MP4 copy**: auto tries HLS, reads a refusal from our own server (the receiver asked for nothing past the master), falls back to the copy *fresh* (item away first) and remembers the refusal per receiver and picture kind. → [casting](../../docs/rules/casting.md)

## Commands

The verbose log — the Cast wire and discovery, DLNA, the LAN server's request
log, AirPlay's state changes — is a switch in Settings → Report a problem and in
the report itself, live and forgotten at restart. `FP_CAST_DEBUG=1` still turns
it on from the first line, which is the only way to have it for anything that
happens before the window exists. Either way it lands in the terminal *and* in
the ring the issue report reads:

```bash
FP_CAST_DEBUG=1 bun run tauri dev
```

Casting smoke test against whatever Cast devices the LAN has (browse + TLS +
receiver GET_STATUS; deliberately never launches an app on the device):

```bash
cd src-tauri && FP_TEST_CAST=1 cargo test --lib cast::tests::discover_smoke -- --nocapture
```

The unicast half of discovery, no multicast involved — one address, or one whole
round over the LAN with its timing (`sweep`, or an address instead of it):

```bash
cd src-tauri && FP_TEST_CAST_IP=sweep cargo test --lib cast::tests::unicast_probe_smoke -- --nocapture
```

A DLNA round against one LOCATION that never answers (loopback only, apart from
the one LAN sweep every round makes) — the live renderer must be shown long
before the round ends:

```bash
cd src-tauri && FP_TEST_DLNA_SLOW=1 cargo test --lib dlna::discovery_tests::slow_location_smoke -- --nocapture
```

AirPlay (macOS only) against a real receiver: the system's AirPlay list opens in
the window's top-left corner, you pick a television, and the session is scripted
from there — play, pause, resume, a seek forward and one back, stop — with one
log line per change of state. It runs inside the app, through the same functions
the cast menu calls, because the picker is a view in the window:

```bash
FP_AIRPLAY_PLAY=/abs/path/to/file.mp4 FP_CAST_DEBUG=1 bun run tauri dev 2>&1 | grep -E '\[airplay\]|\[cast\] http'
```
