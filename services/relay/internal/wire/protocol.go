// The wire, and the whole of what the relay understands.
//
// Mirrored by `src/lib/sync/protocol.ts`. The two are kept honest by
// `shared/sync-protocol.txt`: the field names of every message, which both
// this package's tests and vitest assert on, so a field renamed on one side
// turns the other side red. That is the same device as `shared/path-under.txt`, and
// it exists for the same reason — a rename here costs no error anywhere, it
// costs a room where nothing happens.
//
// **The relay is deliberately content-agnostic.** What is playing travels as
// `json.RawMessage` and is never parsed here: the sender writes a `ContentRef`,
// the receivers read one, and the relay only bounds its size. So a new kind of
// source — a new protocol, a new identity scheme — is a frontend change and
// never a redeploy of this.
package wire

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"unicode/utf8"
)

// Protocol version. Bumped only for a change a peer cannot ignore; the relay
// refuses a client that speaks a different major.
const ProtocolVersion = 1

// What this relay understands beyond version 1 as it first shipped, announced
// in `welcome.caps`.
//
// **A feature is announced rather than versioned**, because the two ways of
// adding one fail differently. A new *field* costs nothing: an older relay
// ignores it. A new *message type* is answered by an older relay with
// `bad_message`, which a client would show for the rest of the session — so a
// client sends one only when the relay it is talking to listed it here, and a
// room whose relay has not been redeployed simply lacks the button. Bumping
// `ProtocolVersion` instead would have locked every installed player out of
// the new relay, which is the opposite of what an additive change should do.
//
//   - "ready-progress": `ready.progress` restarts a member's grace (see
//     `room.setReady`) and `members[].late` says who the room stopped waiting for.
//   - "wait": the host may send `{t:"wait", id}` to keep waiting for a member.
//   - "host": the host may send `{t:"host", to}` to hand the role over.
//   - "member-app": `hello.app`/`hello.caps` come back in every `members` entry.
//   - "resume": `welcome.resume` is a token; a `hello` that carries it back
//     within `ResumeWindow` of a lost connection gets the same member back —
//     id, place in the join order, the host's role — and `members[].away`
//     marks somebody whose connection was lost and who may still return.
//     Only for a player whose `hello.caps` lists "resume": an older one
//     reconnects as somebody new, so its seat is not held for it.
//   - "recreate": `hello.recreate` with a code re-creates a room that no longer
//     exists under that code (a relay restart forgets every room), instead of
//     answering `no_room`.
var RelayCaps = []string{"ready-progress", "wait", "host", "member-app", "resume", "recreate"}

// Bounds. Every one of these is a refusal rather than a truncation: a message
// that does not fit is a bug or an attack, and silently keeping half of it is
// how the second becomes the first.
const (
	// A whole frame. Content is the only variable-length part and is capped
	// below at a quarter of this, so the rest is fixed overhead.
	MaxFrameBytes = 8 << 10
	MaxContent    = 4 << 10
	MaxNameRunes  = 32
	// What a member says about their own build (`app`, `caps`): shown to the
	// others and read by their players, never by this relay. Bounded so the
	// member list stays a few hundred bytes however many people are in it.
	MaxAppRunes = 32
	MaxCaps     = 8
	MaxCapRunes = 24
	// A resume token as `NewToken` makes them, give or take — a bound on what
	// is compared, not a parse.
	MaxTokenBytes = 64
	// mpv accepts far more, but a shared timeline running at 8x is nobody's
	// idea of watching together, and an unbounded speed makes the projection
	// meaningless.
	MinSpeed = 0.25
	MaxSpeed = 4.0
	// A film longer than this is not a film. Guards the projection against a
	// position that would overflow into nonsense.
	MaxPosition = 24 * 60 * 60
)

// Timeline is what the room agrees on: what is playing, and where in it.
//
// It is a snapshot of the state *after* a change, never a delta — which is what
// makes it idempotent, survivable across a dropped message, and directly
// readable by drift correction. `At`, `Rev` and `By` are the relay's to fill;
// a client that sets them is ignored.
type Timeline struct {
	// What is playing, opaque here. `null` means nothing is.
	Content json.RawMessage `json:"content"`
	// How the room is playing it — which audio track, described rather than
	// numbered. Opaque for the same reason `Content` is: the relay has no
	// business knowing what a track descriptor looks like, and keeping it that
	// way means the *next* thing a room decides to share is a frontend change
	// and not a redeploy.
	Tracks json.RawMessage `json:"tracks"`
	Paused bool            `json:"paused"`
	// Seconds into the file at `At`.
	Position float64 `json:"position"`
	Speed    float64 `json:"speed"`
	// Relay clock, milliseconds, when this snapshot was stamped.
	At int64 `json:"at"`
	// Monotonic within a room. A client applies only a strictly higher one,
	// which is what makes reordering and duplication harmless.
	Rev int64 `json:"rev"`
	// Member who caused it, or "" for the relay itself (the readiness freeze).
	By string `json:"by"`
}

// Where the timeline says playback is at `nowMs`.
//
// The one piece of arithmetic both ends run, and the reason `At` is a relay
// timestamp rather than a local one: every client knows its own offset from
// this clock and nothing has to agree about wall time.
func (t Timeline) PositionAt(nowMs int64) float64 {
	if t.Paused || t.Content == nil {
		return t.Position
	}
	pos := t.Position + float64(nowMs-t.At)/1000*t.Speed
	if pos < 0 {
		return 0
	}
	return pos
}

// Member is one participant, as everyone else sees them.
type Member struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// False while this member is buffering or opening. A room with anyone not
	// ready is frozen — see `room.reconcileReady`.
	Ready bool `json:"ready"`
	// Their connection was lost without a goodbye, and they may still come
	// back as themselves (`resume`). Shown as "reconnecting" rather than as
	// somebody who left; a member who is away does not hold the room up.
	Away bool `json:"away,omitempty"`
	// What they last said they were doing, passed through untouched.
	//
	// The relay does not interpret it — the vocabulary is the client's and a
	// new one must not need a redeploy here, the same rule `Content` follows.
	// It exists because "not ready" on its own is a member who might be
	// buffering, might still be looking for the torrent, and might have given
	// up on it — three different situations that were showing as one word on
	// everybody else's screen, with no way to tell which.
	Reason string `json:"reason,omitempty"`
	// How well they are keeping up, as they judged it themselves — one word
	// from the client's vocabulary, passed through untouched for the same
	// reason `Reason` is. The relay could time its own pings, but only the
	// member knows whether their *playback* is keeping up, and that is half of
	// what the word says.
	Link string `json:"link,omitempty"`
	// Not ready by their own report, and no longer waited for: they made no
	// progress for `readyGrace`. Ready and late are both true at once on
	// purpose — "ready" is the relay's answer to "does the room wait", and
	// "late" is what lets everybody else say *playing without them* rather
	// than showing a member who silently stopped mattering.
	Late bool `json:"late,omitempty"`
	// Which player and version they run (`fp1/1.53.0`) and what it can do
	// (`torrent`, `url`, …), exactly as their `hello` said. Opaque here, like
	// `Reason`: a viewer's player reads them to warn before publishing
	// something a member cannot open, and the vocabulary is the clients'.
	App  string   `json:"app,omitempty"`
	Caps []string `json:"caps,omitempty"`
}

// ---- client → relay ---------------------------------------------------------

// ClientMsg is every inbound message in one shape.
//
// One struct rather than a discriminated decode because the alternative is two
// passes over the same bytes for a handful of fields. Which fields are
// meaningful depends on `T`, and `Validate` is where that is settled — once,
// before anything reaches a room.
type ClientMsg struct {
	T string `json:"t"`

	// hello
	Ver  int      `json:"ver,omitempty"`
	Room string   `json:"room,omitempty"`
	Name string   `json:"name,omitempty"`
	App  string   `json:"app,omitempty"`
	Caps []string `json:"caps,omitempty"`
	// The token a previous `welcome` handed out, to come back as the same
	// member after a lost connection. Unknown or expired is not an error: the
	// client simply joins as somebody new.
	Resume string `json:"resume,omitempty"`
	// With a code: if no room by that code exists any more, make one. What a
	// client sends when it was in that room a moment ago — the room was lost
	// with a relay restart, and its members are coming back to the same code.
	Recreate bool `json:"recreate,omitempty"`

	// timeline
	Timeline *Timeline `json:"timeline,omitempty"`

	// ready
	Ready  *bool  `json:"ready,omitempty"`
	Reason string `json:"reason,omitempty"`
	Link   string `json:"link,omitempty"`
	// A counter that grows while a not-ready member is getting somewhere —
	// bytes arrived, peers found, seconds buffered; what it counts is the
	// client's business. The relay compares it only with the previous one: a
	// different number restarts the member's grace — larger is growth, smaller
	// is the client counting a new phase — and none (0) keeps the previous
	// one. Optional, and an older relay ignores it.
	Progress float64 `json:"progress,omitempty"`

	// wait — the member the host keeps waiting for.
	ID string `json:"id,omitempty"`
	// host — the member the host hands the role to.
	To string `json:"to,omitempty"`

	// mode — the room's own rules, each present only when it is being changed.
	HostOnly   *bool `json:"hostOnly,omitempty"`
	ShareAudio *bool `json:"shareAudio,omitempty"`
	ShareSubs  *bool `json:"shareSubs,omitempty"`

	// ping — the client's own clock reading, echoed back untouched.
	C int64 `json:"c,omitempty"`
}

var (
	ErrBadMessage = errors.New("bad_message")
	ErrBadVersion = errors.New("bad_version")
)

// Validate rejects what a room must never see. Errors are protocol codes, so
// the client can say something specific instead of "connection failed".
func (m *ClientMsg) Validate() error {
	switch m.T {
	case "hello":
		if m.Ver != ProtocolVersion {
			return ErrBadVersion
		}
		m.Name = sanitizeName(m.Name)
		m.App = truncate(sanitizeName(m.App), MaxAppRunes)
		m.Caps = sanitizeCaps(m.Caps)
		// Too long to be ours is no token rather than a refusal: the member
		// is worth keeping even when their way back is not.
		if len(m.Resume) > MaxTokenBytes {
			m.Resume = ""
		}
		// Normalised rather than merely checked: the code arrives as a person
		// typed it, spacing, case, dashes and look-alike glyphs included, and
		// `NormalizeCode` is the one place that knows what those mean. An empty
		// field is "make me a room" and is not a failed code.
		if strings.TrimSpace(m.Room) != "" {
			if m.Room = NormalizeCode(m.Room); m.Room == "" {
				return ErrBadMessage
			}
		} else {
			m.Room = ""
		}
	case "timeline":
		if m.Timeline == nil {
			return ErrBadMessage
		}
		return m.Timeline.validate()
	case "ready":
		if m.Ready == nil {
			return ErrBadMessage
		}
		m.Reason = truncate(sanitizeName(m.Reason), 24)
		m.Link = truncate(sanitizeName(m.Link), 16)
		// A negative or non-finite counter is no progress rather than an
		// error: refusing the whole report would lose the readiness answer
		// beside it, which matters more.
		if math.IsNaN(m.Progress) || math.IsInf(m.Progress, 0) || m.Progress < 0 {
			m.Progress = 0
		}
	case "wait":
		if !plausibleID(m.ID) {
			return ErrBadMessage
		}
	case "host":
		if !plausibleID(m.To) {
			return ErrBadMessage
		}
	case "mode":
		// At least one rule, or the message asks for nothing.
		if m.HostOnly == nil && m.ShareAudio == nil && m.ShareSubs == nil {
			return ErrBadMessage
		}
	case "ping", "bye":
		// nothing to check
	default:
		return ErrBadMessage
	}
	return nil
}

func (t *Timeline) validate() error {
	if len(t.Content) > MaxContent || len(t.Tracks) > MaxContent {
		return ErrBadMessage
	}
	if isJSONNull(t.Tracks) {
		t.Tracks = nil
	}
	// A JSON `null` decodes into a 4-byte RawMessage rather than a nil one, and
	// the two mean the same thing here: nothing is playing. Collapsing them
	// once is what keeps every later `== nil` honest.
	if isJSONNull(t.Content) {
		t.Content = nil
	}
	if math.IsNaN(t.Position) || math.IsInf(t.Position, 0) ||
		t.Position < 0 || t.Position > MaxPosition {
		return ErrBadMessage
	}
	if math.IsNaN(t.Speed) || t.Speed < MinSpeed || t.Speed > MaxSpeed {
		return ErrBadMessage
	}
	return nil
}

// A member id as `NewID` makes them, give or take: only compared, never shown,
// so the check is a bound on what is stored rather than a parse.
func plausibleID(id string) bool {
	return id != "" && len(id) <= 2*IDLen
}

// Capabilities are short words, at most `MaxCaps` of them; anything else is
// cut rather than refused, for the reason a long name is — the rest of the
// `hello` is worth keeping.
func sanitizeCaps(in []string) []string {
	var out []string
	for _, c := range in {
		if len(out) == MaxCaps {
			break
		}
		if c = truncate(sanitizeName(c), MaxCapRunes); c != "" {
			out = append(out, c)
		}
	}
	return out
}

func isJSONNull(raw json.RawMessage) bool {
	return len(raw) == 0 || string(raw) == "null"
}

// A name is shown to other people, so it may not carry control characters that
// would let it impersonate the surrounding UI. Empty is legal — the frontend
// names an unnamed member itself, in the viewer's own language, which is
// something the relay cannot do.
func sanitizeName(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	return truncate(strings.TrimSpace(s), MaxNameRunes)
}

func truncate(s string, runes int) string {
	if utf8.RuneCountInString(s) <= runes {
		return s
	}
	out := []rune(s)
	return string(out[:runes])
}

// ---- relay → client ---------------------------------------------------------
//
// One struct per outbound message rather than the inbound catch-all, because
// here `omitempty` is a trap: a false `hostOnly` or a zero `rev` would vanish
// from the wire and the receiver would read a default that means something
// else. These marshal every field they declare.

type Welcome struct {
	T          string   `json:"t"`
	Ver        int      `json:"ver"`
	Room       string   `json:"room"`
	Me         string   `json:"me"`
	Host       string   `json:"host"`
	HostOnly   bool     `json:"hostOnly"`
	ShareAudio bool     `json:"shareAudio"`
	ShareSubs  bool     `json:"shareSubs"`
	Members    []Member `json:"members"`
	Timeline   Timeline `json:"timeline"`
	Waiting    []string `json:"waiting"`
	// `RelayCaps`: what this relay accepts beyond the first version. Always
	// present, so a client can tell "a relay with no extras" from "an older
	// relay" — the second sends no field at all.
	Caps []string `json:"caps"`
	// This member's way back after a lost connection — see `ClientMsg.Resume`.
	// Opaque to the client, valid only in this room and only for this relay
	// process's lifetime.
	Resume string `json:"resume"`
	// The relay's clock at the moment this was written, so a client has a
	// usable offset before its first ping round trip completes.
	Now int64 `json:"now"`
}

// TimelineMsg embeds the timeline so it marshals flat — `{"t":"timeline",
// "content":…,"paused":…}` — rather than nesting it under a key the receiver
// would have to reach through.
type TimelineMsg struct {
	T string `json:"t"`
	Timeline
}

type MembersMsg struct {
	T          string   `json:"t"`
	Members    []Member `json:"members"`
	Host       string   `json:"host"`
	HostOnly   bool     `json:"hostOnly"`
	ShareAudio bool     `json:"shareAudio"`
	ShareSubs  bool     `json:"shareSubs"`
	// Ids of members holding the room up. Ids rather than names so the
	// frontend can render them in its own way, and so a rename cannot desync
	// the two lists.
	Waiting []string `json:"waiting"`
}

type Pong struct {
	T string `json:"t"`
	// The client's own reading, echoed untouched: the round trip is measured
	// against it without the relay having to remember anything.
	C int64 `json:"c"`
	S int64 `json:"s"`
}

type ErrorMsg struct {
	T    string `json:"t"`
	Code string `json:"code"`
	// Present for a human reading a log. The frontend translates `Code` and
	// never shows this.
	Message string `json:"message"`
}

func NewTimelineMsg(t Timeline) TimelineMsg {
	return TimelineMsg{T: "timeline", Timeline: t}
}
