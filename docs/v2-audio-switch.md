# Switching the audio track, measured (macOS)

Steps 1 and 2 of [ROADMAP-v2.md](ROADMAP-v2.md) V2-18: how long a switch of the audio track takes, version 2's mpv
against version 1's, and where the time goes. Measured on 2026-12-07 on macOS only; Windows is still planned.

**The short answer.** Switching is not slower in version 2 overall. Over 280 switches each, the median is 103 ms in
version 1 and 104 ms in version 2, and the slowest is 245 ms against 246 ms. Cell by cell the medians differ more:
by up to 37 ms, in both directions. 18 of the 28 cells are within 10 ms; of the other 10, version 2 is faster in 5
and slower in 5. The slower ones lean one way: all 5 are cold or empty-cache cells, and with levelling off and right
after a seek version 2's median is 19–31 ms slower in 4 of the 7 cells (and 26 ms faster in one). Pooled, the
reopened switches with levelling off have a median of 126 ms in version 2 against 109 ms, with the p90 at 143
against 146 ms. A cell is 10 switches that mix kept and reopened outputs, too few to tell whether that lean is real;
more switches per cell in those conditions would settle it. The time is mpv's own and the same in both builds:

- about 1–2 ms to select the track in the demuxer and open the decoder;
- about 45 ms to close the old audio output, when the new track decodes to another channel layout or sample rate;
- 30–40 ms of the output's own latency before the first sample is heard.

The open question, *should a switch while paused seek to refresh audio*: **no.** mpv already prepares the new
track while paused, and it plays in sync on unpause. A seek sent right after the switch is harmful: on a local file
it lands on the next keyframe, not on the exact frame.

## Setup

- **Machine.** A MacBook Pro (M3 Max), macOS 26.5. Output through its built-in speakers (stereo, 48 kHz), the
  system's default device. Playback was muted through mpv (`mute=yes`, `volume=0`); the system volume was not
  touched.
- **Builds.** Version 1: the libmpv shipped in 1.52.0, mpv 0.41.0. Version 2: the libmpv of the current beta
  build, mpv 0.42.0. Both have FFmpeg 8.1.2. Each runs in its own process, so the two never share a library.
- **Harness.** A small client calling libmpv's C API directly, in process, with no window. It uses `vo=null` and
  the real audio output (`coreaudio`, chosen by mpv's default list as in the app), because reopening the output is
  one of the costs being measured. The options are the ones the app sets that bear on audio: `hr-seek=yes`,
  `keep-open=always`, `audio-file-auto=fuzzy`, and `demuxer-max-back-bytes` of 50 MiB for a local file and 512 MiB
  for a link. Neither version's page sets `cache`, `video-sync` or any `audio-*` buffer option. Version 2's host
  adds `video-sync=audio`, which is mpv's default.
- **Levelling** is the app's own filter: `af add @fpnorm:lavfi=[dynaudnorm=f=250:g=15:p=0.9]`, the same string in
  both versions.
- **What is timed.** The clock starts just before the `aid` write (`mpv_set_property_string`), which returned in under 5 ms
  in 99 % of the 686 trials (once 35 ms, in version 2 on the MP4). Two marks are taken:
  - **start**: mpv's `starting audio playback` line in the log at `v`;
  - **audible**: the first time `audio-pts` advances after that line, extrapolated back to when it began moving.
    `audio-pts` is the timestamp at the output, after the device's latency, so this is when the new track's first
    sample leaves the speakers. mpv notifies the property about every 40 ms, once per frame of 24 fps video, which
    is why the extrapolation is needed.

  Every switch reached audio; none timed out.

### Files

All are synthetic, made with FFmpeg: 150 s of 1280×720 H.264 at 24 fps, 6 Mb/s, a keyframe every 2 s, with a
different sine tone on each audio track.

| Source | Audio tracks |
|---|---|
| MKV | AC-3 5.1 · AC-3 2.0 · E-AC-3 5.1 · DTS 5.1 · AAC 2.0 at 44.1 kHz |
| MP4 | AAC 2.0 · AAC 2.0 · AAC 5.1 · AAC 2.0 at 44.1 kHz |
| MP4, audio far from video | The same file rewritten as fragmented MP4 with 30 s fragments: the audio for a moment sits about 22 MB after the video for that moment |
| External | MKV with one AC-3 5.1 track, plus two audio files beside it picked up by `audio-file-auto`: AAC 2.0 at 44.1 kHz and E-AC-3 5.1 |
| Link | The three files inside served over HTTP from a server on the loopback interface that answers range requests |

Each run steps through the tracks in a cycle. Some steps keep the decoded format, for instance 5.1 to 5.1. Others
change it: the channel layout (5.1 to 2.0) or the sample rate (48 to 44.1 kHz). A torrent was not measured. Version
2 plays one through the host's local HTTP stream, so it is the link case for as long as the pieces it needs have
arrived; a switch that needs pieces still downloading waits for them.

### Conditions

| Condition | Meaning |
|---|---|
| warm (local) | 2.5 s of steady playback since the last switch. mpv's cache is off for local files by default (`cache=auto`), so only its readahead holds data. |
| cold (local) | 150 ms after an absolute seek to a new place has restarted playback. |
| full (link) | After the cache has filled (`demuxer-cache-idle`), then 2.5 s between switches. |
| empty (link) | 150 ms after a seek to a new place. |
| levelling | The `@fpnorm` filter on or off. |
| paused | Pause, switch, wait 1.5 s, unpause. Compared with an unpause and no switch, and with a switch followed at once by a seek to the current time. |

Each playing condition ran 10 switches per version. In total: 560 switches while playing and 126 paused trials.

## Results

### Playing: aid write to the first audible sample, ms

| Source | Levelling | Cache | v1 median | v1 max | v2 median | v2 max |
|---|---|---|---|---|---|---|
| MKV | off | warm | 97 | 128 | 97 | 105 |
| MKV | off | cold | 90 | 142 | 92 | 144 |
| MKV | on | warm | 115 | 145 | 98 | 140 |
| MKV | on | cold | 126 | 176 | 125 | 165 |
| MP4 | off | warm | 97 | 130 | 98 | 143 |
| MP4 | off | cold | 107 | 147 | 132 | 142 |
| MP4 | on | warm | 110 | 153 | 110 | 176 |
| MP4 | on | cold | 134 | 158 | 135 | 150 |
| MP4, far | off | warm | 105 | 155 | 102 | 148 |
| MP4, far | off | cold | 132 | 154 | 142 | 148 |
| MP4, far | on | warm | 95 | 187 | 105 | 154 |
| MP4, far | on | cold | 145 | 158 | 110 | 152 |
| External | off | warm | 93 | 135 | 93 | 130 |
| External | off | cold | 108 | 145 | 127 | 136 |
| External | on | warm | 102 | 175 | 101 | 161 |
| External | on | cold | 104 | 140 | 102 | 152 |
| Link MKV | off | full | 89 | 205 | 95 | 184 |
| Link MKV | off | empty | 139 | 190 | 113 | 242 |
| Link MKV | on | full | 115 | 155 | 93 | 180 |
| Link MKV | on | empty | 96 | 155 | 133 | 141 |
| Link MP4 | off | full | 94 | 139 | 87 | 123 |
| Link MP4 | off | empty | 93 | 136 | 124 | 136 |
| Link MP4 | on | full | 107 | 143 | 106 | 162 |
| Link MP4 | on | empty | 128 | 141 | 129 | 143 |
| Link MP4, far | off | full | 103 | 151 | 105 | 190 |
| Link MP4, far | off | empty | 91 | 131 | 117 | 132 |
| Link MP4, far | on | full | 181 | 245 | 175 | 246 |
| Link MP4, far | on | empty | 188 | 224 | 166 | 228 |

Each median mixes switches that keep the output format with switches that change it: 3 or 4 of every 5 steps in a
cycle reopen the output, which is most of the spread. The next table separates them.

### Split by whether the output is reopened (all sources and caches), ms

| | Levelling | n | v1 median | v1 p90 | v2 median | v2 p90 |
|---|---|---|---|---|---|---|
| Output kept (same layout and rate) | off | 46 | 39 | 77 | 40 | 79 |
| Output kept | on | 46 | 50 | 78 | 52 | 74 |
| Output reopened | off | 94 | 109 | 146 | 126 | 143 |
| Output reopened | on | 94 | 138 | 187 | 134 | 178 |

### Where the time goes

Medians, levelling off, from the `aid` write:

| Step | v1 | v2 | What it is |
|---|---|---|---|
| Write returns | 0–2 | 0–2 | The command is synchronous; mpv's core usually takes it at once (under 5 ms in 99 % of trials, the worst 35 ms) |
| Demuxer refresh and decoder open | 0–2 | 0–3 | mpv deselects the old track and selects the new one, then seeks the demuxer to just before the current position to fetch the new track's packets (`refresh seek`). Local MKV and MP4 need one seek of the file. The far MP4 needs 150 jumps inside the file locally and 470–620 over the link, and is still done in under 3 ms locally |
| Filter chain built | 1–5 if the output is kept; 46–62 if not | the same | When the decoded format differs from what the output was opened with, mpv closes the old output and opens a new one. In a trace-level log nothing is logged for about 45 ms after the filter chain's last line, and opening the new output takes 3 ms. The 45 ms is most likely closing the old output (inferred from mpv's code: `uninit_audio_out` runs there and logs nothing) |
| `starting audio playback` | 6 / 56 | 7 / 58 | Kept / reopened |
| Audible | +32 / +42 | +33 / +73 | The output's own latency (the built-in speakers report 13.7 ms of device latency and a 1312-sample buffer, which add up to about 41 ms). A freshly opened output sometimes takes one more notification interval |

**Levelling** adds about 11 ms to the median when the output is kept, and up to 70 ms on a link whose audio is far
from the video. `dynaudnorm` needs a window of audio before its first output, so more packets are decoded before
playback starts. On the far file over the link that means more seeks: 850 instead of 565.

**Cache.** Cold or empty adds a median of 4 ms when the output is kept (46 against 42 ms). Including reopens it is
126 ms against 100 ms; the difference is the reopen landing on a demuxer that is still filling.

### Keeping the output open (an mpv option, not a fix)

mpv reopens the output because its default `gapless-audio=weak` keeps an output only for an unchanged format. Two
options were measured on the MKV, warm, levelling off, 3 switches per step per version:

| Step | Default | `audio-channels=stereo` | `gapless-audio=yes` |
|---|---|---|---|
| 5.1 → 5.1, different codec | 32–39 | 33–47 | 36–41 |
| 5.1 → 2.0 | 85–89 | 32–33 | 30–33 |
| 2.0 at 48 kHz → 2.0 at 44.1 kHz | 89–97 | 87–94 | 31–35 |
| 2.0 at 44.1 kHz → 5.1 at 48 kHz | 125–126 | 106–108 | 32–36 |

(The ranges are the v1 and v2 medians; the two versions agree.) `gapless-audio=yes` keeps the output for every
switch, with no reopen in 30 of 30. That puts every switch at 30–40 ms, but it has costs:

- the output keeps the first format it was opened with for the whole session, so a 5.1 file after a stereo one
  plays as stereo on a multichannel device, and every later file is resampled to the first rate;
- it changes how a playlist and an album play from one file to the next.

`audio-channels=stereo` would end 5.1 output for everyone.

### Paused

Each case ran 3 trials per source per version. Times are from unpausing to the first audible sample, in ms.

| Source | No switch, v1 / v2 | Switch, v1 / v2 | Switch then seek, v1 / v2 | Seek landed off by, s |
|---|---|---|---|---|
| MKV | 36 / 34 | 61 / 62 | 34 / 28 | +1.83 to +1.88, every trial |
| MP4 | 30 / 31 | 30 / 36 | 62 / 62 | +1.83 to +1.88, every trial |
| MP4, far | 32 / 30 | 35 / 36 | 63 / 63 | +1.83 to +1.92, every trial |
| External | 31 / 29 | 62 / 62 | 63 / 65 | +1.50 to +1.54, 1 trial of 3 |
| Link MKV | 33 / 32 | 62 / 61 | 36 / 36 | 0 |
| Link MP4 | 32 / 30 | 46 / 31 | 64 / 62 | 0 |
| Link MP4, far | 34 / 31 | 34 / 34 | 63 / 61 | 0 |

- **mpv refreshes the track while paused.** The new track's audio is decoded and ready 2–77 ms after the write,
  while still paused (mpv logs `audio ready`).
- **It plays in sync on unpause.** Its first timestamp matches the paused position, 0 ms apart, in all 41 paused
  switches that reported one. The unpause takes about as long as one without a switch: 30–36 ms, or about 62 ms
  when the output is reopened.
- **A seek straight after the switch lands on the next keyframe.** This happens with any seek mode sent within a
  moment of the `aid` write, while paused or playing, in both versions. Repeated with a seek to the current time
  at five places in each file:

  | Case | Seek landed off by, s |
  |---|---|
  | MKV and MP4 while paused | +0.67 to +1.50 |
  | MKV and MP4 while playing | +0.38 to +1.21 |
  | Over the link | 0.00 to +0.04 |
  | Sent 300 ms after the write | 0.00 |

  The new track's refresh seek is still pending in the demuxer, and the two seeks merge into one that lands on a
  keyframe at or after the target.

## Recommendation for step 3

**Accept today's behaviour on macOS; nothing to fix in our build or options, and `gapless-audio` is not set.** There
is no regression overall: over 280 switches each, version 2's mpv 0.42 has the median and the slowest switch of
version 1's 0.41 within 1 ms. The cells that differ by 17–37 ms go either way, with a possible lean of 19–31 ms
against version 2 right after a seek with levelling off that 10 switches a cell cannot confirm (see the short
answer); on switches of 100–140 ms it does not change the decision. Both are under a quarter of a second at worst. What the time is spent on belongs to mpv and the output device:

- closing and reopening the output when the format changes (about 45 + 3 ms);
- the output's latency (30–40 ms);
- the levelling filter's window (10–70 ms).

The one workaround that removes the reopen, `gapless-audio=yes`, keeps one format for the whole session. That is
worse than 60–90 ms saved, so it is not set as a standing option. Setting it only around a switch would leave the
new track in the old track's format, a stereo output for a 5.1 track on a surround device, so it is not set there
either.

If a switch still feels slow in the app, the cause is outside what was measured here. The candidates, none of them
measured:

- **An output other than the built-in speakers.** A Bluetooth or AirPlay device has much higher latency and may
  take longer to reopen. This is the first thing to measure when a device is available.
- **A torrent whose pieces have not arrived.**
- **Windows**, where the output is WASAPI; that measurement stays planned.

The page's side was not timed here. The `aid` write itself returned in under 5 ms in 99 % of trials in process.

**Answer to the open question: a switch while paused should not seek.** mpv already refreshes the new track while
paused and plays it in sync on unpause: as fast as an ordinary unpause (30–36 ms) when the new track keeps the
output, and about 62 ms, some 25–30 ms more, when its format reopens it (the MKV and the external file
locally, the MKV over the link). A seek sent with the switch moves the
picture to the next keyframe, up to a whole keyframe interval forward. That is also a rule for anything else: **no
seek may follow an `aid` write until the switch's own refresh has finished** (300 ms was enough in every trial).
