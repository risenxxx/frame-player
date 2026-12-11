# The announcement feed, format 1

One signed file tells every installed player — version 1 and Frame Player 2 —
what to announce, to whom, where and when. It is the contract both
players and the publishing tools keep, and the only one: the schema
(`feed.schema.json`), the limits (`limits.json`), the public keys (`keys.json`)
and the test vectors (`vectors/`) are read by the Rust tests, the TypeScript
tests and `scripts/announce/`.

## Where it is

- `https://updates.frameplayer.app/announce/feed.json` and `feed.json.sig`,
  beside `catalog.json` on the update host. Media under
  `announce/media/<name>.<sha256 prefix>.<ext>`, uploaded **before** the feed
  that names them.
- A developer build reads another address when `FP_ANNOUNCE_URL` is set
  (`announce/test/feed.json` is where a test publish goes). A release build has
  no override.

## Signature

- **Ed25519 over the exact bytes of `feed.json`.** `feed.json.sig` is the
  64-byte signature in standard base64, one line. Nothing is canonicalised: the
  bytes served are the bytes signed, so the player verifies before it parses.
- The key is the feed's own, never the update key. `keys.json` carries the
  public half: `live` is a list of up to two keys (a second during a rotation),
  `test` is accepted **only by debug builds**. `test-key.pem` is the test key's
  private half, committed on purpose so the vectors can be rebuilt
  (`bun scripts/announce/vectors.ts`); nothing a release build trusts is signed
  with it.
- `serial` is a positive integer that grows with every publish. A player keeps
  the highest serial it has verified, per feed address, and refuses a lower one
  — an old signed feed served again cannot bring back what was taken off.

What a player does with each answer:

| The host answers | Drawn | The cache |
|---|---|---|
| A feed that verifies, `format` 1, serial ≥ the highest seen | its entries | replaced |
| 404 (no feed published, or taken down) | nothing | removed (the serial stays) |
| A bad or missing signature, an unknown `format`, a body that does not parse | nothing | removed |
| A lower serial | the cache, as it was | kept |
| No answer (offline, timeout, 5xx) | the cache, verified again from disk | kept |

A refused pair is read once more five minutes later. Publishing uploads the
signature and then the feed, so a read that falls between the two sees a new
signature over the old body for a few seconds; without the second read that
player would draw nothing until the next read, six hours on.

The cache draws the button and the badge from the first frame; the automatic
surface waits for the launch's first read (about five seconds), and its
`delay` counts from there. Otherwise an entry taken down since the last launch
would show itself once more from the cache, and count the showing.

## The file

```jsonc
{
  "format": 1,                       // integer; any other value draws nothing
  "serial": 42,                      // grows with every publish
  "published": "2026-12-10T09:00:00Z",
  "entries": [ /* at most 16 */ ]
}
```

### An entry

An entry has **no kind**. It says whom, where, when and how to show, and
carries a post; an invitation, a news item with a video and a survey are the
same shape.

| Field | Meaning |
|---|---|
| `id` | `[a-z0-9-]{1,64}`, stable: what a player remembers having shown and dismissed |
| `priority` | integer, higher first; one entry per surface (default 0) |
| `for.player` | `["v1"]`, `["v2"]` or both. Required — an entry names its players |
| `for.platform` | `["macos", "windows"]`; absent = every platform |
| `for.minVersion`, `for.maxVersion` | inclusive, `x.y.z` (a pre-release part is compared per semver) |
| `for.from`, `for.until` | ISO 8601 with a zone; `until` is exclusive |
| `for.rollout` | 0–100, the share of devices that see it. Each player draws one number once, on the device, and never sends it |
| `for.notIfInstalled` | `"frameplayer2"`: hidden where Frame Player 2 is installed (Windows: its uninstall entry, Velopack package id `FramePlayer2`; macOS: Launch Services knows `app.frameplayer2`) |
| `show.titlebar` | `{ "emphasis": "accent" \| "quiet" }` — the button in the title bar |
| `show.start` | `{ "emphasis": "accent" \| "quiet" }` — the badge over the name on the start screen |
| `show.auto` | `{ "as": "notification" \| "post", "when": "launch" \| "after-update" \| "start-screen", "delay": seconds, "autoClose": seconds (0 = never), "times": n }` |
| `label` | localised; the name on the button (`"Frame Player 2"`) |
| `tag` | localised, optional; the pill beside the name (`"Beta"`). Removing it is an edit of the feed, not a release |
| `short` | localised; one line — the start-screen badge and the notification |
| `post` | the post the surfaces open: `layout` (`"media-top"`), `title`, `blocks`, `actions` |

A surface an entry does not name is not drawn for it. An entry with no
surface at all is ignored.

**Localised** means an object keyed by language — `{"en": …, "ru": …, "zh": …}`
— with `en` required and used for a language the entry does not carry. A
localised `url` may also be a plain string.

**The feed never carries a colour or a font.** `emphasis` says `accent` or
`quiet`, and each player answers in its own look.

### Blocks

| `type` | Fields |
|---|---|
| `text` | `md`: localised limited Markdown — `**bold**`, `*italic*`, `[text](https://…)` and paragraphs (a blank line). Nothing else is markup; HTML is text. A link to a host off the list below is drawn as its text |
| `list` | `items`: localised array of strings (plain text, at most 6) |
| `image` | `src`, `sha256` (hex, required — the player checks the bytes), `alt` (localised), optional `width`/`height` |
| `video` | `poster` + `posterSha256`, `sources`: an ordered list, the first that plays wins. `{ "type": "youtube", "id": "<11 chars>" }` plays through `https://frameplayer.app/embed` (youtube-nocookie, created only after a press); `{ "type": "file", "src": "…mp4", "subtitles": { "<lang>": "…vtt" } }` plays in the page, H.264/AAC, by range requests |

An unknown block `type` is skipped, and so is an unknown field. A block whose
media is off the list is skipped.

### Actions

At most two. `{ "kind": "open", "label": …, "url": … }` opens a page **in the
browser** — the player never downloads or runs anything a feed names; `{ "kind":
"dismiss", "label"?: … }` closes the post and the entry's notification and
start-screen badge for good (the title-bar button stays as the quiet way back).
The first action is drawn with the accent.

## Hosts

Compiled into each player, never read from the feed:

- **Links** (`open` actions, Markdown links): `frameplayer.app`,
  `www.frameplayer.app`, `github.com`.
- **Media** (images, posters, video files, subtitles): `frameplayer.app` and
  its subdomains, `https` only. A relative path is resolved against the feed's
  own address.
- **YouTube**: only by id, only through the site's `/embed` page.

## Limits

Lengths are in units — a Latin or Cyrillic character 1, a Han character 2 — and
come from the narrowest surface each text is drawn on: the title-bar button at
the player's minimum width (`label` + `tag`), the start-screen badge in one
line at 480 px (`short`), the post at its 600 px width. `limits.json` holds the
numbers; `scripts/announce/check.ts` refuses a draft over them, and a player
draws what it gets (it cuts nothing, it was checked before signing).

## When a player shows nothing

Whatever the feed says, neither player draws an announcement surface:

- with the setting "News and invitations" off — and then it makes **no request**;
- at a start with a file, in fullscreen, in the mini player, while casting, in
  a watch-together room;
- on the very first start of the app (version 2: a launch that opens onboarding).

The automatic one (`show.auto`) shows once per `times` and never while the
viewer is doing something else on screen; a dismissed entry keeps only its
title-bar button.

## Test vectors

`vectors/` holds feeds signed with the test key and `expect.json`, which says
what a player must conclude from each: `valid` (verified, two entries),
`tampered` (a byte changed after signing → refused), `lower-serial` (verified,
but lower than `valid` → refused after `valid`), `unknown-block` (verified, the
unknown block skipped and the rest drawn), `unknown-format` (verified, `format`
2 → nothing). `bun scripts/announce/vectors.ts` rebuilds them.
