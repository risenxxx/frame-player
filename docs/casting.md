# Casting to a television

The player hands the television a **URL and lets it fetch the file itself**. Our
machine serves bytes over the local network; the TV decodes. Nothing is
mirrored, and a picture is re-encoded only in version 2, only when the
television cannot decode it, and only when the viewer accepts
("Converting the picture" below).

That is the only model compatible with how the player renders — mpv draws into a
child view, so there are no frames to capture and no OS casting API that could
be fed from it — and it happens to be the model that produces the best result
anyway: the television uses its own decoder, at its own bitrate, with its own
HDR pipeline.

While a session runs, the player window is a **remote control**: mpv sits paused
on the file it handed over, so tracks, chapters, duration and the hover
storyboard keep feeding the interface, and disconnecting is a seek to the
television's position plus unpause rather than a reopen.

## Two transports, and why both

| | Google Cast | DLNA (UPnP AV) |
|---|---|---|
| Reaches | Chromecast, Android TV, sets with Chromecast built in | Most smart TVs, media renderers |
| Discovery | mDNS `_googlecast._tcp` | SSDP |
| Control | CASTV2 (protobuf over TLS, port 8009) | SOAP over HTTP |
| Plays | what the receiver's app can decode | what the **television** can decode |
| Preparation | often required | usually none |

The second row of that table is the whole story. A Cast receiver is an
application: on the progressive path it hands the URL to the platform player,
but the container and codec set it accepts is narrower than the set the same
television can play, and anything outside it has to be repacked first. A DLNA
renderer *is* the television's own player, so a release it already handles plays
untouched — a 4K HEVC HDR MKV with Dolby audio goes over as it is, seeking
included, with no repacking, no cache copy and no wait.

Neither is redundant. A Chromecast dongle has no DLNA; plenty of renderers are
audio-only; and the two are announced by different protocols, so a device may be
found by one and not the other.

## How the transport is chosen

Auto prefers DLNA whenever the renderer's own format list (`GetProtocolInfo`)
contains the file's container and the source is a local file. Otherwise Cast.
The viewer can pin either per device — the choice is remembered under the most
stable identifier the device has, with its name and model as a fallback, because
an address is a DHCP lease and would lose the setting silently.

Two rules keep the picker honest:

**It reasons about the resolved source, not the open file.** A completed torrent
is a loopback URL to the player and a file on disk to the cast pipeline; asking
the URL made "is this a network source?" true and auto answered Chromecast for a
release that in fact goes over DLNA untouched — the row contradicting what
clicking it does. A UI that predicts an action has to run the same resolution
the action runs, or it is a second implementation of the decision.

**Each row states a consequence, not a protocol.** "Plays as it is", "Prepared
before it starts", "Streamed · stereo sound", "Still downloading: needs the
whole file" — computed once per opening from the file's verdict. Protocol names
live under a per-device gear for whoever went looking for them. And a row does
not pass judgement while it is still discovering: SSDP answers seconds after
mDNS does, so a device whose DLNA half has not arrived is not a device without
DLNA.

## The Cast ladder

Applied per file from what mpv already reports — container, video format, audio
codec, channel count:

1. **Direct play** — MP4/WebM with a receiver-decodable codec set. Serve the
   original. Zero preparation, native Range seeking, zero disk.
2. **Prepare** — remux into MP4 with `+faststart`, video always stream-copied,
   audio copied when the receiver can take it and re-encoded otherwise. A
   container-only remux of a film is ~10 s; with an audio transcode ~30 s.
3. **Refuse, naming the offender** — incompatible *video*. Version 1 stops
   here. **Version 2 then offers a conversion** (below): the owner's decision of
   2026-12-06, limited to what a hardware encoder does faster than real time —
   up to 1080p, SDR, 8-bit — and never started without the viewer's yes.

Measured on a 120 s 1080p test file with video stream-copied throughout:

| operation | speed | CPU per 120 s of content |
|---|---|---|
| DTS 5.1 → E-AC-3 640k → MP4 | 276× realtime | 0.47 s |
| DTS 5.1 → Opus 5.1 384k → MP4 | 73× | 1.84 s |
| DTS 5.1 → AAC 5.1 384k → MP4 | 43× | 2.97 s |
| remux only, `-c copy` MKV → MP4 | 970× (I/O-bound) | 0.05 s |

Those numbers decided the seeking strategy. **The whole file is prepared before
playback starts**, because at 276× the wait is seconds, and after it the server
is a plain Range server on a real file: no state machine, no time-to-byte
mapping, native seeking, and the TV may buffer as aggressively as it likes.
Prepared copies are cached (keyed by path, size, mtime, track and rung) and
LRU-pruned, so re-casting the same film is instant.

Rejected with reasons: **restart-the-encode-at-the-offset** makes every seek a
visible reload; **serve-while-growing** cannot work with `+faststart`, whose
index is written by rewriting the file at the end.

## HLS, and why it stopped being a choice

Segmented streaming was built for the one case the prepare rung cannot serve — a
source that is not fully on disk. Then it was measured against a real receiver,
one rendition per cell:

| container | video | audio | result |
|---|---|---|---|
| TS | H.264 | AAC stereo | plays |
| fMP4 | H.264 | AAC stereo | plays |
| TS | H.264 | AAC 5.1 | starts, then the receiver app dies |
| TS / fMP4 | H.264 | E-AC-3 | refused |
| TS | H.264 | AC-3 | refused |
| fMP4 | HEVC | AAC | refused |
| either, with a master playlist declaring `CODECS` | HEVC or E-AC-3 | — | refused **before fetching a segment** |

The last row is the one that settles it: with the codecs declared in text, the
refusal arrives before any media is fetched, so it is the codec being turned
down and not the packaging. The explanation is architectural — a progressive
file reaches the television's own decoder, while HLS goes through the receiver's
browser pipeline, where the codec set is the browser's and passthrough of a
Dolby bitstream has no route at all.

So HLS carries H.264 with stereo. Both halves of the job it was built for went
elsewhere (DLNA carries a release untouched; a direct-play file streams over
Cast as it is), which left it strictly worse than the default on everything it
could carry and unable to carry the rest. It is no longer offered as a setting;
the code path remains for a receiver with no DLNA and a source that is not
complete, and as a debugging knob.

Two things learned while getting it to work at all, both worth keeping:

**`hlsSegmentFormat` is the format of an HLS *audio* segment.** Sending it
beside a muxed A/V stream made the receiver reject the load outright — a bare
failure with no reason, after it had already fetched the playlist, the
initialization segment and segment zero. Only `hlsVideoSegmentFormat` belongs
there. The bug hid behind an unrelated one for two rounds, because every fMP4
test was also HEVC.

**HEVC in fMP4 must be tagged `hvc1`.** Without the tag ffmpeg writes `hev1`,
which Cast, Safari and every Apple-HLS consumer refuse. The progressive path had
always passed the tag; the segmenter had not, and the two renditions of one file
must be built from one set of decisions.

## What a DLNA renderer will and will not do

Read from the device's own service descriptions rather than discovered by
failing. On the set the transport was developed against:

**It plays what the television plays.** Its `GetProtocolInfo` lists 32 MIME
types including `video/x-matroska`; a 4K HEVC Main-10 HDR MKV with E-AC-3 5.1
plays with no preparation of any kind.

**Seekability is declared in the metadata, not in HTTP headers.** With a bare
`<res>` element the television grays out its own seek buttons before fetching a
byte and answers a sender `Seek` with "not available". With the DLNA flags in
`protocolInfo`, plus `size` and `duration`, it reads the container's index
itself and range-requests the offset. An HTTP-level capability advertisement
does not reach a decision made at the control layer.

**`Stop` goes before every `SetAVTransportURI`.** A renderer that is already
playing refuses a new URI with UPnP 701, and it will be playing more often than
not — the previous session, a session that did not end cleanly, another sender.

**Accepting a URI is not being ready for a command.** The first `Play` after a
set is answered by a dropped connection while the television brings its player
up; retry rather than believe it.

**An optimistic state must be armed before the round trip, not after.** A SOAP
call takes a few hundred milliseconds and the interface polls twice a second:
set the state afterwards and a poll lands in the gap, reads the old value, and
the button flips to the new icon, back, and forward again.

**A paused renderer may refuse to seek** (UPnP 501) and keeps reporting the
position it had before the seek until playback resumes. The remedy is the
classic one — resume, seek, pause again — and the reported position has to be
outranked by the target for a while, or the knob springs back and a seek that
worked looks like it failed.

**Audio tracks are the television's to choose.** The renderer's AVTransport
declares no action for them — and the vendor extensions present for subtitles
and 3D are what make that conclusive rather than an omission. The file goes over
with every track in it and the set picks; the player says so instead of showing
a selection it cannot vouch for.

**A subtitle next to the file has to be announced; one inside it does not.**
The television lists a container's own subtitle tracks and switches between
them itself, but an `.srt` beside the video exists only on this disk. Reported
by a viewer on a Samsung: embedded subtitles showed and switched, the external
file never appeared. There is no action for adding one to a session that is
already playing, so the subtitle travels in the load: the LAN server serves it
under a token of its own beside the video, and the metadata names it twice —
as a second `<res>` of type `text/srt` after the video's (the generic form) and
as Samsung's `sec:CaptionInfoEx` — while a Samsung that sends
`getcaptionInfo.sec: 1` with its request for the video also finds the URL in a
`CaptionInfo.sec` header on the answer. Only the external subtitle chosen in
the player goes, since the set already offers the rest; picking another one
mid-session sends the file again from the television's position. SubRip and
SAMI go byte for byte, as the set would read them off a USB stick; ASS, WebVTT
and the other text formats become plain SubRip first (ffmpeg's `text` encoder,
because its `srt` one carries an ASS style over as `<font size>` in the
script's own coordinates), and that copy lives only as long as the session.
Not yet measured against either television at the time of writing.

**Volume may be declared and not honoured.** One television answers `GetVolume`
with a valid `0` while playing at almost full, and refuses the action to another
client outright. A level is therefore trusted only once a non-zero one has been
seen; until then the slider and the mute button are disabled and the keys
explain where volume lives.

## When a transport fails

Auto can be wrong about DLNA in three ways that look identical from the sender:
the container is listed but the codec inside is not decodable, the device
advertises less than it can, or it is a renderer-only device that cannot take
this file. Rather than reason about which, **the failure is the evidence**: a
DLNA start that fails falls back to the Cast ladder, which names its own
refusals, and the container is remembered as refused for that device *for this
run* — a season stops retrying, a fresh launch tries again.

Three detectors feed it, and the third is the one that matters:

- the load call returns an error;
- the renderer stops before it ever played (for it, "finished" and "failed to
  start" are one state);
- **it fetched bytes and never started playing** — the failure that used to be
  perfectly silent, no error frame and no state change.

That last one only became detectable once the load stopped ending in an
optimistic "playing": claiming playback the renderer had not confirmed blinded
every check downstream. Zero fetches is deliberately *not* a fallback case —
nothing was read, so the file is not the problem, and the other transport is
served by the same blocked server. That stays the firewall message.

**Errors are distinct facts and get distinct sentences**: the device could not
be reached, the receiver app would not launch, the load was rejected, or the
load was accepted and nothing was ever fetched. The last is the firewall
signature, and the picker warns about the platform's network prompt before the
first bind rather than after the failure.

## Converting the picture (version 2)

The rung after "refuse": a picture the television cannot decode — MPEG-4 Part 2
in AVI is the common one, a renderer that lists `video/x-msvideo` and then
cannot open XviD the case that started it — re-encoded on this machine while the
television plays it. **It is offered, never taken by itself**: "Convert for the
TV?" says why the file does not play, what is converted, and what it costs: the
computer at full load, a temporary copy about the size of the film, and the
computer serving the television for as long as the film runs. Two ways lead to it: the Cast ladder refuses
for the video codec, or a DLNA renderer took the file and could not open it and
the Cast ladder refuses too. In the second case the session first **ends like any
other** (`endCast`: local playback back where the television was, the storyboard
released, the record closed) with the reason named — "The TV could not open this
file (MPEG-4 in AVI)" — and the offer comes after; before this, the fallback
disconnected and said it was "preparing a compatible copy" that nothing made.

**What it makes.** H.264 High, 8-bit 4:2:0 — the one picture every Cast receiver
and every DLNA renderer decodes — from a **hardware encoder only**: no
GPL encoder may ship in an LGPL build, so libx264 is out, and a software encoder
is the one that would fall behind real time anyway. On macOS
`h264_videotoolbox -allow_sw 0`; on Windows the first of `h264_nvenc`,
`h264_qsv`, `h264_amf`, `h264_mf` that the bundled ffmpeg lists **and** that
encodes two frames in a trial (a listed encoder without its GPU or driver fails
there, not in front of the television). The trial is bounded (15 s, then the
encoder is killed and counted as failed), only a success is remembered for the
run, and an encoder that passed the trial but fails to start the real encode,
with nothing written, is skipped for the next one in the list. The bitrate is by
size (2.5 Mbit/s to 576 lines, 5 to 720p, 8 above; peak 1.5×, buffer 2×), the
level 4.1, or 4.2 where the frame rate needs it (`-level 41`/`42` for QSV, which
takes no dotted form). AMF is given `-forced_idr 1`, because a keyframe forced
on the 4 s grid has to be an IDR for a segment to begin with one. Interlaced sources are
deinterlaced (`bwdif`, only the frames flagged interlaced). Larger than 1080p, HDR
(PQ, HLG) or more than 8 bits is refused, by the page before the offer and by the
host again: an 8-bit SDR encode would ruin it, and 4K is where a hardware encoder
stops being faster than real time on ordinary machines.

**Sound.** A copied sound track does not start where the picture does: with
`-ss` before the input, the picture is decoded from the keyframe before the
target and cut at the target, while copied audio packets start at the keyframe
— measured on a clip with a keyframe every 10 s, a conversion from 9.4 s began
its picture at 9.4 and its copied sound at 1.4. So the sound is **encoded
whenever the conversion does not start at zero**, and copied only from the very
start. HLS encodes it always, because every restart is such a start: AAC
stereo 192k (ffmpeg's native `aac`, LGPL) with the same 5.1 downmix as the HLS
rendition. The DLNA stream copies AAC, AC-3, E-AC-3, MP3 or MP2 from zero; from
anywhere else AC-3 and E-AC-3 become AC-3 5.1 at 448k, and the rest AAC (up to
six channels at 384k). `a_conversion_from_the_middle_starts_its_sound_with_its_picture`
holds the two first timestamps within one frame in both shapes.

**Which stream, and how long.** The picture is the stream `av_find_best_stream`
picks among those that are not a cover (`ATTACHED_PIC`), and the command maps
that same index (`-map 0:<n>`), so the probe and the encode never describe two
different streams (an MKV with two angles, an MP4 with a cover). The film's
length is that stream's own end, not the container's — a file whose sound runs
four seconds past its picture otherwise got a playlist of segments that would
never be written — read from the stream's duration, or by reading the last
minute's packets when the container does not record it; `-t` holds the encode
to it. A length that cannot be read at all is refused (`no_duration`): a VOD
playlist cannot be written without one.

**Two shapes, one per transport.**

- **Cast: HLS as a VOD that is still being written.** The playlist is the whole
  film — `#EXT-X-PLAYLIST-TYPE:VOD`, every 4 s segment, `#EXT-X-ENDLIST` —
  written before the first frame is encoded, so the receiver sees a seekable
  film of its full length from the start. Keyframes are forced on the 4 s grid
  (`expr:gte(t,n_forced*4)`), so segment *n* covers the same seconds whichever
  run made it. A request for a segment that does not exist yet waits for it
  (25 s at most, then 503); one behind the run's start, more than six segments
  past what is written, or after a run that ended without it **restarts the
  encoder there** (`-ss`, `-start_number`, `-output_ts_offset`), which is what a
  seek far ahead costs: a few seconds of "buffering", not a reload. The decision
  is taken once per run under the conversion's lock (the requests waiting for
  segments of the same run do not each restart it), the run it compares with is
  the current one, and a restart **stops at the first segment that already
  exists** (`-t` to it), so a seek back fills the gap and does not encode again
  what was made. Measured: the joins between a restarted run and the segments
  around it are up to ~41.5 ms apart, one frame at 23.976 fps — close to a
  frame, not inside one; the tests hold them to one frame.
  `temp_file` makes a segment's existence mean it is complete. The receiver is
  given the playlist with `hlsVideoSegmentFormat: ts`, the cell measured to play.
- **DLNA: one MPEG-TS from the playhead, served while it grows.** No length
  (chunked), a part-way range answered with what exists, the DIDL says `DLNA.ORG_OP=00`
  (no seeking by the renderer) with `DLNA.ORG_CI=1` (converted) and the
  remaining duration, and the MIME is the renderer's own spelling of TS. Its
  clock begins at zero where the conversion began, so the remote adds the start;
  **a seek starts the conversion again at the target** and reloads the renderer
  — the "restart at the offset" rejected above for prepared copies, accepted
  here because a renderer cannot seek a stream that is still being made.

- **The growing stream** answers the whole stream (`bytes=0-`, or no range)
  with `200`, no length and a body that follows the encoder to the end of the
  encode. A range from part-way (`bytes=a-`) gets `206` with
  `bytes a-<written>/*` and a body of exactly those bytes, with their
  `Content-Length`; the renderer asks again from the next byte, and once the
  encode has finished the range carries the real length. An earlier version sent
  the same header with a body that ran on to the end of the encode: no
  `Content-Range` can say "to an end not yet known", and RFC 9110 has the
  range describe the bytes enclosed, so a receiver may stop at the named last
  byte or take the extra bytes for an error. A renderer that reconnects
  part-way has not been seen yet (`OP=00` asks it not to seek by bytes); the
  framing is the one the standard allows. A range starting past what exists
  waits up to 30 s for it. When the file stops growing, the body ends cleanly
  only if the encode finished; an encode that failed, or one that wrote nothing
  for a minute, ends the body with an error, so the renderer sees a broken stream
  and not a film that ended early.

**Who owns an encode.** One conversion at a time, behind an epoch: a start takes
a new number **before it probes**, and checks it again before it installs its
run and after it spawns ffmpeg, so a start that a newer one or a stop overtook
kills what it made and installs nothing. `stop` bumps the number too. Restarts
of one conversion are serialised under its lock (the replaced ffmpeg is killed
and reaped before the next is spawned). A disconnect, quitting the player and a
new conversion stop it and remove its directory; the start of the player sweeps
the `conv-*` directories a crash left. The sweeps of the cast cache (a new
prepare, "Clear cache") leave the live conversion's directory alone, the DLNA
one included, which is served from a path the HLS sweep did not know. The page
side is the same rule: every start has an attempt number compared after each
wait (`beginAttempt`/`live` in `lib/cast/session.ts`), so a start, a poll or a
failure that a newer session replaced says and ends nothing.

**What it costs, and why there is no `-readrate`.** The encoder runs as fast as
the hardware allows — several times real time — rather than at the film's pace:
the HLS restart rule ("more than six segments past what is written") and a DLNA
renderer's buffer both depend on it being ahead, and a paced encoder would turn
every seek ahead into a restart and every stall of the encoder into a stall on
screen. The price is a burst of full load at the start and a temporary copy
that grows to the size of the converted film (about 1.2 GB an hour at 576 lines,
3.7 GB at 1080p), which the dialog says. Before an encode starts the free space
is checked against the estimate for the rest of the film plus 512 MiB
(`no_space`); while it runs a watchdog kills it when the disk falls under half
that margin, when the directory outgrows its budget (twice the estimate for the
whole film, plus 64 MiB), or when ffmpeg writes nothing for 30 s. ffmpeg's stderr goes to the log with paths replaced by
`<path>`, and the page gets a stable code (`unreadable`, `no_video`,
`no_duration`, `no_space`, `stalled`, `encoder_failed`, …): the ones a viewer can
act on have a sentence of their own, the rest the general "could not be
converted".

**Tracks.** Subtitles are not sent with a converted picture: choosing one while
a conversion plays says so instead of sending the original file to the
television. Another sound track begins the conversion again at the current
position with that track. The issue report records the conversion — encoder,
size, bitrate, shape, start, audio, and the encoder's speed as ffmpeg reports
it. A DLNA renderer that refuses a load (`SetAVTransportURI` or `Play`) answers
`refused:<phase>:<mime>:<what it said>`, which the page tells from a failure of
its own: the record says where and as what, and a refused original goes on to
the offer.

Measured on this development Mac (Apple silicon, VideoToolbox, the whole HLS run
including AAC):

| source | content | wall time | speed |
|---|---|---|---|
| 704×400 XviD + AC-3 5.1 | 5 s | 0.24 s | ~21× |
| 704×400 XviD | 300 s | 6.06 s | ~49× |
| 1920×1080 MPEG-4 Part 2 | 120 s | 13.39 s | ~9× |
| the same, restarted at 60 s | 60 s | 3.76 s | ~16× |

Not measured yet: a real television playing either shape (the tests play them
to loopback receivers that check the requests, the bytes and the codecs) — in
particular how a renderer takes an open range answered without a length — and
any of the four Windows encoders: the QSV level, AMF's forced IDR and whether
Media Foundation makes a forced keyframe an IDR are written from the encoders'
documentation, and only the free-space call of the Windows code has been
compiled for Windows.

## The device check

Every question above costs an investigation when a cast fails on a device
nobody has tested. The picker therefore carries a per-device check that runs
them on demand and writes the answers down: our address on the device's subnet,
the Cast port and handshake, the renderer's description, its accepted formats,
whether it offers `Seek` at all, and what it says about volume — with a copy
button, because the report exists to be pasted into a bug report.

It deliberately stops short of launching anything on the television. The check
that would need it — hand the device a file and see whether it fetches — is the
firewall test, and it belongs behind an announced, separate action.

## Privacy

Casting is a path by which facts about a file leave the machine, and it is
treated as one:

- The server answers for **exactly one registered file** behind a random 128-bit
  token, never a directory. An unknown token is a 404 and the token dies with
  the session — every transport that borrows the server has to release it.
- A file under a private root is cast **with its name withheld**: the URL
  basename becomes the token plus the extension (the extension is load-bearing —
  receivers probe by it) and the load carries no title, so neither the wire nor
  the television's screen names it.
- Discovery is browse-only. The player never advertises a service of its own.
  The unicast sweep (below) is browse-only too: nothing is announced, and
  what it connects to it only asks for a name.
- Nothing opens at startup: discovery runs while the picker is open, the server
  binds when a device is picked, and both stop on disconnect.

## Networking

The server binds **the interface whose subnet contains the chosen device**,
computed from interface netmasks — never loopback, never all interfaces. That
handles multi-homed machines (VPN tunnels, virtual adapters, a disconnected
adapter with a self-assigned address) by construction rather than by guessing at
the default route.

SSDP has to *leave* by a named interface for the same reason, and that one bites
only on some machines: the outgoing interface for a multicast datagram is chosen
by the routing table, and a machine with virtualisation or VPN adapters has
virtual interfaces that win it — the query leaves into a switch nobody is
listening on and discovery reports an empty network. One socket per usable
interface, with the multicast interface set explicitly, fixes it.

**Discovery has to survive being denied.** The permission prompt and any
firewall prompt are answered *after* the search has started, and sockets refused
in the meantime stay refused — re-sending queries on them changes nothing. So
discovery is rebuilt from scratch after a few fruitless polls, and the panel
never announces failure while it is still looking: saying "no devices found" six
seconds in lands exactly when the prompt is still on screen waiting to be
answered, and the viewer's only visible way forward is to close the panel and
open it again.

Worth knowing when discovery finds nothing on macOS: since macOS 15 a process
without Local Network permission has its multicast silently dropped, and the
system's own resolver is exempt. A command-line probe will report an empty
network whatever is on it, so anything discovery-shaped has to be measured from
inside the application.

**Multicast may not cross the router, and unicast usually does.** The case this
is for: a machine on a cable or on 5 GHz, a television on 2.4 GHz, one subnet,
and the picker empty. It is a precaution, not a measured fix — the one report
that prompted it turned out to be a television on another network entirely,
and the multicast search found it once both were on the same one; no router
that drops multicast between bands has been tested against yet. Plenty of routers and mesh systems do not carry group
traffic between those segments — IGMP snooping, multicast turned into unicast
on one band, a backhaul that forwards only what it has seen joined — while
routing ordinary datagrams between them as usual. Everything after discovery
is unicast (the CASTV2 connection, the SOAP calls, the television fetching from
our server), so only being *found* fails.

So each address is also asked directly, for as long as the picker is open
(`lan_sweep.rs` for the address list, the protocol halves in cast/discovery.rs
and dlna/discovery.rs):

- **Cast: `:8009` accepts a connection, then `GET :8008/setup/eureka_info`**
  for the name (`name`, `ssdp_udn`). A device whose 8008 is closed is still
  admitted if 8009 completes a TLS handshake, and is listed under its address.
- **DLNA: unicast `M-SEARCH`** to `host:1900` (UPnP 1.1). A 1.0 renderer may
  ignore it; that one is simply not found this way.

The obvious Cast route was measured first and is dead: an mDNS PTR query
aimed at the device's own address (RFC 6762 §5.5 says a responder *should*
answer one). A Cast soundbar that answered ping and served `eureka_info` stayed
silent to it from an ephemeral port, from 5353, with and without the QU bit,
while the router on the same network answered the identical packet — so it is
the Cast responder listening on the group only, not the probe.

Which hosts: the addresses a television was seen at before (the frontend keeps
the last eight in `frameplayer.tv-hosts`), then every host of each private LAN
subnet — whole up to a /22, only the /24 around our own address beyond that,
because a /16 is a scan rather than a question. Tunnels and virtual switches are
skipped by interface name (a VPN's address is private too; a VM bridge holds no
television). A round is bounded by how many dead addresses wait out the 3 s
connect at once: measured on a /24, 18 s at 48 in flight, 6 s at 128. The 3 s is
itself measured — a soundbar on Wi-Fi power save missed a 1.5 s connect once and
answered every one after. Remembered addresses go first, so a known device is
found in the first wave. Repeated every twelve seconds; a swept device that
stops answering leaves after thirty, because nothing announces its departure.
When multicast finds the same device too (same id or same address), the
multicast entry wins.

**A refused datagram must not stop the search.** On macOS over Wi-Fi a burst
of 32 sends is answered with `EAGAIN` from the nineteenth on — measured on two
networks, the same datagram every run, and not a full send buffer, since a UDP
datagram never sits in one. tokio's `send_to` reads that as "not writable" and
waits for kqueue to say otherwise; on one network that came late, on another (a
/22 behind a mesh router) never, and the sweep stopped for good. Since the SSDP
search waited for it, a television that had already answered the multicast
search never reached the picker. Sweep datagrams therefore go out as plain
syscalls, eight to a burst (none refused, a /24 in under 0.2 s), a refused one
gets one retry, and the search stops waiting for the sweep after twice its
round.

**The slowest device must cost only itself.** The fix above made the search
finish, and the picker still showed no renderer on a network with a NAS that
advertises an interface the LAN cannot reach. A round was the search, then a
description fetch and a `GetProtocolInfo` per LOCATION *in turn*, 5 s of
timeout each, published at the end; the picker rebuilt discovery after nine
empty polls (about seven seconds), which aborted the round, so one LOCATION that
never answered kept every renderer out for good — whenever no Cast device made
the polls non-empty. Two changes, either of which would have done it: every
LOCATION is read as soon as it is heard and all of them at once, each renderer
reaching the picker the moment its own reads are done (a loopback test with a
LOCATION that accepts and never replies: the live renderer is shown after
~0.1 s, the round ends at 5 s); and the rebuild no longer touches DLNA, which
opens fresh sockets every round and so never needed it — the rebuild exists
for a Local Network permission granted after mDNS's sockets were opened.

What it cannot fix: a network that refuses unicast between clients as well —
guest networks, AP/client isolation, a VLAN behind a firewall. There the
television could not fetch the file from us even if we found it.

## Deliberately not done

- **Pixel streaming / screen mirroring** — impossible with this embedding model
  and the wrong product.
- **Miracast** — the same, plus it needs Wi-Fi Direct and an encoder for the
  screen; no support on macOS at all.
- **AirPlay on Windows** — Apple publishes no sender for it, so it would be a
  reimplementation of a closed, unlicensed protocol with no specification, a
  single independent implementation of the path that works on current tvOS, and
  an audience that is tiny (an Apple TV fed from a Windows machine; most sets
  with AirPlay also speak DLNA). Its legal standing was not assessed, which is a
  further reason not to start. On the Mac it ships through the system's own
  `AVPlayer` and route picker — see
  [airplay.md](airplay.md).
- **A custom Cast receiver** — same hardware decoders, so no codec gain; it
  would buy a styled interface and codec probing at the cost of an app id and a
  hosted page.
- **DIAL** — launches pre-installed apps only, vendor-gated.
