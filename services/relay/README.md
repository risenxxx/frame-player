# Watch-together relay

A room holds a **timeline** — what is playing, whether it is paused, where in it
and at what speed — and nothing else. The players fetch the film themselves,
from a disk, a website or a swarm, so no media passes through here and none ever
will. There is no database, nothing is written to disk, and a room ceases to
exist a few minutes after the last person leaves.

That is the whole design, and the rest of this file is consequences of it.

```bash
go run ./services/relay                 # :8080
go test -race frameplayer/relay/...
```

## Run your own with Docker

The image is `ghcr.io/frameplayer/frameplayer-relay` — public, amd64 and arm64,
about 8 MB. `latest` is the newest build; every build is also tagged
`sha-<commit>`, for pinning a version or going back to one. It is rebuilt only
when this directory changes (`.github/workflows/relay-image.yml`), not with
every release of the player: the two are versioned apart, and since content
is opaque to the relay a new player rarely needs a new one.

What you need: a server with Docker, and a domain (a subdomain is fine) whose
DNS `A` record points at it. The player only talks to a relay over `https`, so
the domain is not optional.

### On a bare server

`compose.caddy.yml` runs the relay with [Caddy](https://caddyserver.com) in
front, which gets a Let's Encrypt certificate for the domain and renews it.
Ports 80 and 443 must be open.

```bash
mkdir frameplayer-relay && cd frameplayer-relay
curl -fsSLo compose.yml \
  https://raw.githubusercontent.com/frameplayer/frame-player/main/services/relay/compose.caddy.yml
echo "RELAY_DOMAIN=relay.example.com" > .env
docker compose up -d
```

The first start takes a few seconds longer while the certificate is issued
(`docker compose logs caddy` shows it). Don't use this file next to another
reverse proxy — two of them cannot both have ports 80 and 443.

### In Dokploy, Coolify or behind your own proxy

Use `compose.yml`, which is the relay alone:

1. Create a **Compose** service and paste `compose.yml` into it (or point it at
   this repository with the path `services/relay/compose.yml`).
2. Set `RELAY_PUBLIC_URL` to `https://<your domain>`.
3. Delete the `ports:` block — the platform's proxy reaches the container over
   its own network, and publishing 8080 would also expose the relay without TLS.
4. Attach the domain to the `relay` service, port **8080**, with HTTPS on.
   Websockets need no extra setting in either of them.

Behind nginx or anything else of your own: bind the port to loopback
(`127.0.0.1:8080:8080`) — or to a private network only the proxy is on — proxy
the domain to that port with the websocket `Upgrade`/`Connection` headers
passed through, and keep `RELAY_TRUST_PROXY`. Never publish 8080 where anybody
else can reach it: it is plaintext, and with `RELAY_TRUST_PROXY` set the relay
believes whatever `X-Forwarded-For` a direct caller sends, which defeats the
join rate limit.

Behind Cloudflare (the domain's proxy switched on), set
`RELAY_TRUST_PROXY=cloudflare` instead: Cloudflare adds its own address to
`X-Forwarded-For`, and a proxy after it adds another, so the viewer's address
there is Cloudflare's `CF-Connecting-IP`. The origin must then accept
connections from Cloudflare only, or a caller going around it sets that header
too.

### Check it and use it

```bash
curl https://relay.example.com/healthz     # → ok
```

Then in the player: **Settings → General → Room server**, enter the domain
(`relay.example.com` is enough). Everybody in a room has to use the same
server — a room exists on one relay only, so send the address along with the
code. Clearing the field goes back to the default server.

To update: `docker compose pull && docker compose up -d`. Rooms live in memory,
so a restart forgets the ones in progress; players that were in one make it
again under the same code when they reconnect (`recreate`), with the film where
it was, but whoever is back first is its host — update when nobody is watching
if you can. Any other variable from the table below goes into
`environment:`.

## Running it

```bash
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o frameplayer-relay ./services/relay
```

A static binary of a few megabytes with no runtime dependencies. Put a TLS
terminator in front of it — the player will refuse a plaintext `ws://` address
that is not on loopback — and set `RELAY_TRUST_PROXY` so the join rate limit
keys on the viewer's address rather than on the proxy's. The relay's own
listener stays on loopback or a private network only that terminator reaches.

Shipped builds point at **`relay.frameplayer.app`** by default
(`DEFAULT_RELAY` in `src/lib/sync/wire.svelte.ts`). Anything below is what it
takes to run your own instead: the address is a field in the player's settings
(«Основные») rather than a build-time constant, so self-hosting is a setting and
not a fork. Leaving it empty restores the default rather than turning the
feature off.

`Dockerfile` builds the same binary onto `scratch`;
`frameplayer-relay.service` runs it under systemd with everything locked down
that a process keeping no state can afford to lose.

| Variable | Default | |
|---|---|---|
| `RELAY_ADDR` | `:8080` | listening address |
| `RELAY_PUBLIC_URL` | — | what `/j/<code>` prints as the address to share |
| `RELAY_ORIGINS` | `*` | allowed `Origin` patterns — see below |
| `RELAY_TRUST_PROXY` | off | whose word to take for the viewer's address: `cloudflare` reads `CF-Connecting-IP`, any other value the **last** `X-Forwarded-For` entry (the one your proxy wrote — the first is the client's own and can be anything) |
| `RELAY_MIRROR_KEY` | — | the project's own relay only: the secret its mirror (a proxy for networks that cut connections to Cloudflare) sends in `X-Frame-Player-Mirror-Key`; when it matches, `X-Frame-Player-Visitor-IP` is the viewer's address. Leave unset on your own relay |
| `RELAY_DOWNLOAD_WIN` · `_MAC` | — | direct installer for the visitor's platform, offered on the invitation page |
| `RELAY_DOWNLOAD_PAGE` | the project's releases page | fallback for any other platform, or when no direct installer is set; set it empty to offer nothing |
| `RELAY_MAX_ROOMS` | 5000 | |
| `RELAY_MAX_MEMBERS` | 16 | per room |
| `RELAY_ROOM_TTL` | 5m | how long an empty room waits for somebody to come back |
| probe limit | 30 burst, 1/s | how often one address may be told whether a room exists |
| `RELAY_PING` | 10s | liveness: a dead connection is noticed within this plus the 10 s write timeout |
| `RELAY_SWEEP` | 1s | how precisely the readiness grace and the resume window end |

`GET /healthz` and `GET /metrics` (plain text) are there for a monitor.

The invitation page says whether the room is still there — a code that answers
to nothing means the room has ended, which is worth saying rather than handing
somebody a code that will fail inside the player. That makes the page an oracle
for walking the code space, so it is a courtesy withdrawn under abuse: past the
probe budget the check is simply not made and the plain invitation renders. A
script gets a burst of truths and then noise; a person refreshing never notices
there was a limit.

It answers in Russian or English from `Accept-Language`, and offers the
installer for the platform in the `User-Agent` where one is configured — a download does not take the tab with it, so the code stays on
screen behind it. It is a document: no script, no framework, nothing that runs.
Its one external dependency is the typeface, from Google Fonts. Embedding a copy
was the first version and was dropped: the privacy discipline that shapes the
*relay* is about the room and what is being watched in it, and applying it to a
webfont on a public invitation page bought nothing but a second copy of a font
to keep in step with the player's.

`RELAY_DOWNLOAD_PAGE` has a default on purpose. The one visitor this page exists
for is the one who does **not** have the player, and while every download
variable was optional they were shown a code and nothing to do with it. It
points at the releases page rather than a site, because that is the address that
exists and carries both platforms. Point it at your own once you have one, or
set it empty to offer nothing.

**`RELAY_ORIGINS` defaults to `*` on purpose.** The room code is the only secret
here; there are no cookies, no credentials and no ambient authority of any kind,
so an `Origin` check defends against nothing — while a wrong one would refuse
the desktop app, whose origin is `tauri://localhost` on macOS and
`http://tauri.localhost` on Windows. Set it if you want the relay reachable only
from a page of your own.

## Capacity

A room is a few hundred bytes and a socket per viewer, and it is silent between
gestures — a paused film sends nothing for an hour. The traffic is a ping every
thirty seconds per client plus a message whenever somebody presses something.
One small VPS is not the constraint; file descriptors are.

The bounds that matter are all refusals rather than truncations, because a
message that does not fit is a bug or an attack and keeping half of it is how
the second becomes the first: 8 KiB a frame, 4 KiB of content, 16 members,
20 messages a second per connection, 10 joins per address and one more every six
seconds.

## What it does not understand

**Content is opaque.** What is playing travels as raw JSON and is never parsed
here — the sender writes a `ContentRef`, the receivers read one, and the relay
only bounds its size. So a new kind of source (a new protocol, a new identity
scheme) is a change to the player and never a redeploy of this.

The one thing the relay *does* decide is **readiness**. A member who is
buffering or still opening a file holds the room: it stamps a timeline that is
paused at the position playback had reached, and lifts that pause when everyone
is ready again. Freezing as a real timeline change rather than a flag beside one
is what keeps every client's projection working unmodified — a viewer who joins
mid-wait sees the same state as everybody else. A pause a *person* asked for is
never lifted this way, and a member who makes no progress for 45 seconds is
counted as ready (and marked `late`), so one stuck client cannot hold an
evening. The 45 seconds run from the member's last sign of progress — a new
reason, or a `progress` counter that grew — not from the join, for at most five
minutes of one wait, and the host can restart them by hand (`wait`). A member
let go **stays** let go until the film changes or the host says `wait`: one who
is behind stalls again every time they catch up, and each of those used to be a
new 45-second freeze for the whole room.

**A lost connection is not leaving.** `welcome.resume` is a token; a socket that
dies without a `bye` leaves its member in the room, marked `away`, for two
minutes, and a `hello` carrying the token back within that window is the same
member — id, place, host role — while a connection of theirs that is somehow
still open is closed. A member who is away holds nobody up. When the last
connected member goes, a playing film is paused where it had reached, as a
person's pause, so whoever comes back presses play. And because a restart
forgets every room, a `hello` with `recreate` makes a room under a code that no
longer exists — the members come back to the code they all still have.

Two more things the relay decides, both the host's: `wait` (keep waiting for a
member it had let go) and `host` (hand the role to another member). Both are
announced in `welcome.caps` (beside `resume` and `recreate`, which are fields), which is how a player knows it may send them — an
older relay answers an unknown message type with `bad_message`.

## Protocol

`internal/wire` is the whole of it, and `../shared/sync-protocol.txt` is the
contract it shares with `src/lib/sync/protocol.ts` — a list of field names that
both test suites read, so a rename on either side turns the other red. That file
exists because JSON decoding does not complain about a field it did not find: it
leaves a zero, and what you get is a room where somebody presses pause and
nothing happens, with no error on either machine.

The timeline travels as a **snapshot of the state after a change, never a
delta**. That is what makes it idempotent, survivable across a dropped message,
and directly readable by the drift correction each player runs. `at`, `rev` and
`by` are the relay's to fill in; a client that sets them is overwritten, which is
what keeps revisions monotonic however many people press space at once.

Clock offset is a ping whose payload is the client's own reading, echoed
untouched: `rtt = now − c`, `offset = s + rtt/2 − now`, median of the fastest
half of the last eight samples.

## Testing it without a second computer

The player is single-instance, so a second `npm run tauri dev` signals the first
rather than starting one — which would make "does this still sync" cost a second
machine, and in practice mean it never gets checked. `cmd/probe` is the other end
of a room:

```bash
go run ./services/relay &
go run ./services/relay/cmd/probe -play -drive          # creates a room, prints the code
go run ./services/relay/cmd/probe -room ABC123 -drive    # joins the player's room
go run ./services/relay/cmd/probe -room ABC123 -skew 300ms   # a clock that is wrong on purpose
go run ./services/relay/cmd/probe -room ABC123 -hold 20s     # freeze the room, on purpose
```

It prints the timeline it received and, once a second, where it thinks playback
is — so the real player can be driven by hand and watched from a terminal.
`-skew` is the only way to see drift correction working as something other than
a coincidence, and `-hold` is how the waiting overlay gets exercised.
