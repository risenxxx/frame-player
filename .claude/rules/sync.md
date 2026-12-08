---
paths:
  - "src/lib/sync/**"
  - "services/**"
  - "shared/**"
  - "go.work"
  - "src/lib/components/RoomDialog.svelte"
---

# sync — the short form

The short form of [`docs/rules/sync.md`](../../docs/rules/sync.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

## Modules

| Path | What lives there |
|---|---|
| `src/lib/sync/` | Watching together, in a handful of pieces with a direction that is load-bearing. `protocol.ts` is the wire and a **leaf** (its field lists are compiler-proved complete and compared against `shared/sync-protocol.txt`); `clock.ts` is the offset estimate; `wire.svelte.ts` is the socket, the room and `publish()` — also a leaf, which is what lets `playback` and `seek` publish without a cycle; `content.ts` says what is playing and is the **only** place a `ContentRef` is built (hence the privacy gate); `drift.ts` is the three correction bands; `quality.ts` is the dot beside each member — how well they keep up, judged by themselves from the clock loop's pings and the reconciler's disruptions, pure and tested; `ready.ts` is whether this player is holding the room up, pure and tested because both ways of being wrong are silent — a member stuck "loading" freezes the film, one who claims to be ready while nothing is on their screen is left behind; `apply.svelte.ts` sits **above everything** and is what applies an arriving timeline, opens the room's content and runs the reconciler. Publishing goes down into the leaf, applying goes up — see `docs/watch-together.md` |
| `services/` | The Go services, one directory each, deployed apart and developed together behind the root `go.work`. `relay/` is watching together; `tmdb/` is the metadata proxy the catalog reads (README there for the capacity numbers and why the key lives in it) |
| `services/relay/` | The relay: rooms, a shared timeline, nothing else. Go, one dependency, no database, nothing written to disk. Content travels as opaque JSON and is never parsed there, so a new kind of source never means a redeploy. `cmd/probe` is a headless peer, which is how this is tested without a second machine |

## Rules

- **Watching together is one shared timeline and nothing else, and the shape of the wire is the whole design.** What travels is a **snapshot of the state after a change** — `{content, paused, position, speed, at, rev, by}` — never … → [sync](../../docs/rules/sync.md)
- **The readiness grace runs from progress, not from the join, letting a member go is said out loud, and it lasts until the film changes.** `readyGrace` (45 s) was counted from the join and was shorter than the 90 s magnet resolve, so a guest still finding peers was dropped in silence; a … → [sync](../../docs/rules/sync.md)
- **A lost connection is not leaving, and only `bye` is.** `welcome.resume` is a token the player sends back in `hello.resume`; within two minutes the relay restores the same member — id, order, host role — and closes their older socket; meanwhile they are `away` ("reconnecting"), hold nobody up, and `leave`/`drop` compare the connection, not the id. The last connected member out pauses a playing film as a person's pause; `hello.recreate` remakes a room a restart forgot … → [sync](../../docs/rules/sync.md)
- **The protocol grows by announcement, not by version, because a new field and a new message type fail differently.** An older relay ignores an unknown field but answers an unknown message type with `bad_message`, so `wait`/`host` are sent only when `welcome.caps` lists them; … → [sync](../../docs/rules/sync.md)
- **The player's half of a lost connection: a watchdog, `present`, and the honest word.** Three unanswered pings (sped up after one) or a wake from sleep reconnect at once with the resume token; the room's surfaces read `wire.present`, publishing reads `wire.on`; `no_room` on a reconnect is "the room closed: the server restarted"; member rows are name + status, the dot, then a quiet "⋯" menu … → [sync](../../docs/rules/sync.md)
- **At the end of a film the reconciler stands still, and moving on is the driver's.** `atEnd` neither unpauses nor seeks; the first driver there publishes a pause at the length; only `!roomHoldsAdvance()` runs the end screen's countdown; a page link without yt-dlp is the room's failure at once, a room film mpv fails to load after the 2.5 s grace … → [sync](../../docs/rules/sync.md)
- **What a not-ready member says is specific, and how far along they are travels with it.** `swarmReason` names `no-peers` / `no-connect` / `slow`, `resolving` covers a magnet's metadata, and `progressOf` is the counter — bytes, cache fill, or a 15 s step while a resolve runs (it has a deadline of its own); … → [sync](../../docs/rules/sync.md)
- **A film of a member's own is theirs, and the room is asked rather than assumed.** `wire.elsewhere` unlocks its controls in a host-only room, stops publishing its position as the room's and reports `elsewhere` while ready; opening another film asks "Show to everyone / Just me" unless the answer is obvious; … → [sync](../../docs/rules/sync.md)
- **The room's film keeps the loading plate until its first frame** (`sync.awaitingStart`, `roomPlate()`), and "peers seen, none connect" offers port forwarding in one click — off by default, and the film is reopened after the session rebuild; … → [sync](../../docs/rules/sync.md)
- **A room's magnet leaves out every tracker that looks like it names its member** (`shareableMagnet`, `trackerIsPersonal` — a heuristic, with a documented gap); the issue report's room and torrent sections are states and counts, never names, codes or addresses. … → [sync](../../docs/rules/sync.md)
- **The default relay has a mirror, the same relay by another road, and the relay believes an address only from a proxy it was told to trust.** `relayTargets` gives the default then `MIRROR_RELAY` (a relay of one's own alone, never rewritten); `open(index)` moves to the next road after `DIAL_MS` (3 s, one more per round of the retry ladder up to `DIAL_MAX_MS` 15 s, so a slow but reachable default is not cut off every round) or a close before opening; an opened socket that brings no `welcome` within `WELCOME_MS` (10 s) is closed, and a mirror that did that stops being preferred; `viaMirror` is session memory, set when the mirror opens after the default was passed over or after `LOSSES_BEFORE_MIRROR` (2) losses of an opened default socket. `addrOf`: `X-Frame-Player-Visitor-IP` only with `RELAY_MIRROR_KEY` matched in constant time; `RELAY_TRUST_PROXY` empty → the connection's own address (a matched key still wins); `cloudflare` → `CF-Connecting-IP`; other non-empty values → the **last** `X-Forwarded-For` entry, never the client-written first. … → [sync](../../docs/rules/sync.md)
