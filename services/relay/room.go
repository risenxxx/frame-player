// A room: the shared timeline, who is in it, and who is holding it up.
//
// **A mutex, not an actor.** The obvious shape for this is one goroutine per
// room reading a command channel, and it was rejected: its whole advantage is
// that a broadcast cannot deadlock and that ordering is total, and both of
// those hold here anyway — every send into a member's queue is non-blocking, so
// nothing can block while the lock is held, and the lock itself makes ordering
// total. What the actor adds on top is a lifecycle (start, stop, the race
// between the hub handing over a client and the room having exited) that has to
// be got right for nothing. Hold times here are microseconds and a room is at
// most sixteen people.
//
// The one rule that keeps that true: **never do I/O under `mu`**. A member's
// outbox is a buffered channel and a full one costs that member their
// connection, never the room its progress.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"frameplayer/relay/internal/wire"
)

var (
	errRoomFull   = errors.New("room_full")
	errNotAllowed = errors.New("not_allowed")
)

// How long a member may hold the room frozen *without getting anywhere* before
// it gives up on them.
//
// Without this one stuck client — a player that died mid-buffer, a laptop shut
// while the socket stayed open — pauses everybody else for good, and the room
// has no way to say why. Past the grace they are counted as ready (and marked
// `late`, so the others can say they are playing without them); if they were
// genuinely still buffering, their own drift correction catches up when they
// return.
//
// **It is counted from the last sign of progress, not from the join.** Counted
// from the join it was shorter than the player's own magnet resolve timeout
// (90 s), so a guest whose torrent was still finding peers was dropped from the
// wait in silence while they were doing nothing wrong. Now a not-ready report
// whose reason changed, or whose `progress` counter grew, restarts it — see
// `setReady` — and the host can restart it by hand (`keepWaiting`).
const readyGrace = 45 * time.Second

// The longest one wait may last on progress alone.
//
// Progress is the member's own report, and a counter is cheap to grow: without
// a ceiling one guest could hold a room paused for as long as they liked by
// sending larger numbers. A genuine wait this long is better decided by a
// person, so past it progress no longer extends the grace and the room goes on
// with them `late` — and the host's `wait` (which restarts this as well) is
// how it waits on.
const readyHoldMax = 5 * time.Minute

// How long a member whose connection was lost stays in the room as themselves,
// waiting to come back with their `resume` token.
//
// A laptop lid, a train tunnel, a router restarting: the relay notices a dead
// socket only at its next ping, and the player reconnects the moment the
// network is back — but it used to come back as a *new* member, with a new id,
// at the end of the join order and without the host's role it had a minute
// before. Two minutes covers every blip worth covering; a member gone for
// longer has, as far as anybody in the room can tell, left.
const ResumeWindow = 2 * time.Minute

type room struct {
	code string

	mu      sync.Mutex
	members map[string]*client
	order   []string // join order: stable display, and host succession
	host    string
	// The room's own rules, as opposed to where it is in the film. All three
	// belong to the host for one reason: the host owns the room's rules, and a
	// panel where one switch answers to a different person than the two beside
	// it is a panel nobody can predict.
	hostOnly bool
	// Whether a track choice made by anybody applies to everybody. Audio on,
	// subtitles off — a room is watching one film and listening to one
	// soundtrack, while one viewer needing subtitles and another not is the
	// ordinary case, and sharing that choice would turn them *off* for somebody
	// who cannot follow the film without them.
	shareAudio bool
	shareSubs  bool

	tl  wire.Timeline
	rev int64
	// The current pause is the relay's own (somebody is buffering), so it may
	// be lifted by the relay. A pause a person asked for never is.
	autoPaused bool
	// Members whose connection was lost without a `bye`, and since when. They
	// stay in `members` (with the dead connection) and in `order`, keep the
	// host's role if they had it, and do not hold the room up; `ResumeWindow`
	// after this they are removed as if they had left.
	away map[string]time.Time
	// When a member being resumed first went away, kept until a welcome
	// reaches them (`welcomed`). A resume removes the `away` entry at once, so
	// without this a second resume overlapping the first would find no time
	// to carry, and a failed welcome would start the window afresh.
	resuming map[string]time.Time
	// Each member's resume token, and the way back from a token to the member.
	tokens  map[string]string // id → token
	byToken map[string]string // token → id
	// Members the room has gone on without — their wait expired — and who stay
	// that way until the film changes or the host says to wait for them again.
	//
	// **Sticky, because the alternative was measured to stop a room all
	// evening.** A member let go is behind; the moment they are briefly ready
	// their reconciler moves them to where the room is, which is data they do
	// not have yet, so they stall and report not-ready again — and if that
	// counted as a new wait, the room froze for another 45 s, every few
	// minutes, for as long as the film lasted. Being ready clears `late` on the
	// wire (they are watching), not this.
	released map[string]bool
	// When each member stopped being ready, for `readyGrace`.
	notReadySince map[string]time.Time
	// What each member last said they were doing, for the others to read.
	//
	// Stored rather than interpreted: the vocabulary belongs to the client, so
	// a new one costs no redeploy here. Only non-empty entries are kept, so a
	// member who is simply ready has nothing in it.
	reason map[string]string
	// How well each member says they are keeping up. The same arrangement as
	// `reason`: stored, never read, and only non-empty entries kept.
	link map[string]string
	// The last `progress` counter each not-ready member sent, so a larger one
	// can be recognised as progress.
	progress map[string]float64
	// When each member's current wait began — `readyHoldMax` is counted from
	// here, `readyGrace` from the last progress.
	waitBegan map[string]time.Time
	// Who handed the host's role to the current host, if it was handed rather
	// than inherited. Should the new host leave — including a member whose
	// `welcome` never reached them, removed again by the handshake — the role
	// goes back to whoever gave it, not down the join order to a third person.
	handedBy string
	// The latest moment any call has brought into the room. Callers read the
	// clock before they take `mu`, so a report stamped a moment *before* the
	// sweeper let its member go can arrive after it did; measured against its
	// own stamp it would find the grace still running and restart it, freezing
	// the room again with nobody having asked. Every locked entry point moves
	// its `now` up to this (`clockLocked`), so each decision is made against the
	// room's own order of events.
	latest time.Time

	// Taken out of the hub's registry by the sweeper. Set under `mu`, so a
	// handshake that found the room just before cannot join it after.
	closed bool

	// Zero while anyone is here; the moment the last member left otherwise.
	// The hub sweeps on it.
	emptySince time.Time

	// What the last `members` broadcast said the room was waiting for.
	//
	// Everything else that changes the member list is an event somebody caused,
	// and broadcasts where it happens. `readyGrace` expiring is not: it is a
	// clock reaching a number, with no message to hang a broadcast off. So the
	// sweeper compares against this and tells the room when the answer has
	// changed — without it a member who never reported stayed "loading" on
	// everybody's screen for ever, and in a room with nothing playing there was
	// not even a timeline change to carry the correction.
	lastWaiting string
}

func newRoom(code string, now time.Time) *room {
	return &room{
		code:          code,
		shareAudio:    true,
		members:       map[string]*client{},
		notReadySince: map[string]time.Time{},
		reason:        map[string]string{},
		link:          map[string]string{},
		progress:      map[string]float64{},
		waitBegan:     map[string]time.Time{},
		away:          map[string]time.Time{},
		resuming:      map[string]time.Time{},
		tokens:        map[string]string{},
		byToken:       map[string]string{},
		released:      map[string]bool{},
		emptySince:    now,
		tl:            wire.Timeline{Speed: 1, At: now.UnixMilli()},
	}
}

// clockLocked is `now`, or the latest moment the room has already seen if
// that is later. See `latest`.
func (r *room) clockLocked(now time.Time) time.Time {
	if now.Before(r.latest) {
		return r.latest
	}
	r.latest = now
	return now
}

// ---- membership -------------------------------------------------------------

// join adds `c` to the room — or, when `resume` is the token of somebody
// already in it, makes `c` that member again (see `resumeLocked`).
func (r *room) join(c *client, maxMembers int, now time.Time, resume ...string) (wire.Welcome, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	// The sweeper took this room out of the registry between the handshake
	// finding it and getting here: joining it would be joining a room nobody
	// else can reach — and, with `recreate`, a second room under one code.
	if r.closed {
		return wire.Welcome{}, errNoRoom
	}
	if len(resume) > 0 && resume[0] != "" {
		if id, ok := r.byToken[resume[0]]; ok {
			// The window is enforced here, not only by the sweep that
			// removes the member: a token is good for `ResumeWindow`, however
			// late the sweep runs. A resume still waiting for its welcome has
			// no `away` entry, so the window it is inside is `resuming`'s —
			// otherwise a token presented while another resume is pending
			// would never expire.
			if since, gone := r.awaySinceLocked(id); gone && now.Sub(since) > ResumeWindow {
				// Too late for the seat. While another resume of theirs is
				// pending — let in inside the window, its welcome perhaps
				// already written and the member and token saved from it,
				// only not yet recorded (`welcomed`) — the seat is that
				// connection's, and this one is refused rather than let in as
				// somebody new: it is the same player (or its seat release),
				// and a fresh member would be announced, freeze the room and
				// hold a slot. `rate_limited` is the refusal the player reads
				// as "of the attempt, not of the seat": it keeps the token and
				// tries again, by when the pending welcome has either been
				// recorded or failed into `away`. A failed one is `away` again
				// (with its original absence) even though `resuming` is still
				// set, and an `away` seat past the window goes here.
				if _, away := r.away[id]; !away {
					return wire.Welcome{}, errRateLimited
				}
				r.removeLocked(id, now)
			} else {
				return r.resumeLocked(c, id, now), nil
			}
		}
	}
	// Somebody away still holds their place: they are in the room, and the
	// slot is theirs to come back to.
	if len(r.members) >= maxMembers {
		return wire.Welcome{}, errRoomFull
	}
	r.members[c.id] = c
	r.order = append(r.order, c.id)
	r.emptySince = time.Time{}
	if r.host == "" {
		r.host = c.id
	}
	token := wire.NewToken()
	r.tokens[c.id], r.byToken[token] = token, c.id
	// A member is not ready until they say so: they have a file to open before
	// they can be. Joining therefore freezes the room, which is the correct
	// behaviour — the others should wait for the person who just arrived — and
	// `readyGrace` is what stops it lasting for ever if they never report.
	r.notReadySince[c.id] = now
	r.waitBegan[c.id] = now

	w := r.welcomeLocked(c.id, now)
	// Everyone else hears about the arrival, and about the freeze it caused.
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
	return w, nil
}

// resumeLocked puts a new connection in the place of member `id`.
//
// Everything that made them *them* stays: the id, the place in the join order,
// the host's role, whether the room was waiting for them. A connection of
// theirs that is somehow still alive — the relay had not noticed it die, or
// the same player opened a second one — is closed: one member, one socket, and
// the newest is the one that can still hear. Its own clean-up then finds a
// different connection in its place and leaves the member alone (`leave` and
// `drop` compare the connection, not the id).
//
// Readiness is kept rather than reset to "just joined": the film was playing
// on their screen a moment ago, and resetting it would freeze the room for
// everybody every time one person's Wi-Fi blinked. Their player restates it in
// its first message anyway.
func (r *room) resumeLocked(c *client, id string, now time.Time) wire.Welcome {
	old := r.members[id]
	c.id = id
	r.members[id] = c
	if t, ok := r.away[id]; ok {
		if _, pending := r.resuming[id]; !pending {
			r.resuming[id] = t
		}
	}
	c.awaySince = r.resuming[id]
	delete(r.away, id)
	r.emptySince = time.Time{}
	// The role went nowhere while everybody was away (`removeLocked`): the
	// first one back has it.
	if r.host == "" {
		r.host = id
	}
	if old != nil && old != c {
		old.kill()
	}
	w := r.welcomeLocked(id, now)
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
	return w
}

func (r *room) welcomeLocked(id string, now time.Time) wire.Welcome {
	return wire.Welcome{
		T:          "welcome",
		Ver:        wire.ProtocolVersion,
		Room:       r.code,
		Me:         id,
		Host:       r.host,
		HostOnly:   r.hostOnly,
		ShareAudio: r.shareAudio,
		ShareSubs:  r.shareSubs,
		Members:    r.membersLocked(now),
		Timeline:   r.tl,
		Waiting:    r.waitingLocked(now),
		Caps:       wire.RelayCaps,
		Resume:     r.tokens[id],
		Now:        now.UnixMilli(),
	}
}

// leave removes a member who said goodbye, and reports whether the room is now
// empty.
//
// `c` is the connection that is leaving, and it must still be the member's: a
// connection replaced by a resumed one is not the member any more, and its
// goodbye — or its clean-up — must not take the member who replaced it along.
func (r *room) leave(c *client, now time.Time) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.members[c.id] != c {
		return len(r.members) == 0
	}
	return r.removeLocked(c.id, now)
}

// drop is a connection lost without a goodbye: the member stays, `away`, for
// `ResumeWindow`, so the player that reconnects comes back as the same member.
//
// The difference from `leave` is the whole of the resume feature: a `bye` is a
// person deciding to go, and the others see them leave; a dead socket is a
// network, and the others see "reconnecting" — the host still the host.
// `since`, when given, is when the member first went away — for a connection
// that resumed and failed before its welcome went out, so the failure does not
// restart the resume window.
func (r *room) drop(c *client, now time.Time, since ...time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.members[c.id] != c {
		return
	}
	if _, already := r.away[c.id]; already {
		return
	}
	// Only a player that said it can come back is kept for it. An older one
	// reconnects as somebody new, so keeping its seat would only hold a slot
	// in a full room — and, in a host-only one, the controls — for a member
	// who will never return.
	if !c.canResume() {
		r.removeLocked(c.id, now)
		return
	}
	r.away[c.id] = now
	if len(since) > 0 && !since[0].IsZero() && since[0].Before(now) {
		r.away[c.id] = since[0]
	}
	if r.connectedLocked() == 0 {
		r.pauseEmptyLocked(now)
	}
	// Their absence may be exactly what unfreezes the room: an away member is
	// not waited for.
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
}

// awaySinceLocked is when member `id` went away, and whether they are away
// at all — counting a resume whose welcome has not reached them yet, which has
// taken them out of `away` without bringing them back.
func (r *room) awaySinceLocked(id string) (time.Time, bool) {
	if t, ok := r.away[id]; ok {
		return t, true
	}
	t, ok := r.resuming[id]
	return t, ok
}

// welcomed: the welcome reached `c`, so a later drop of this member is a new
// absence with a window of its own.
func (r *room) welcomed(c *client) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.members[c.id] == c {
		delete(r.resuming, c.id)
	}
}

// replacedLocked: the message came from a connection (`conn`, when the caller
// passes one) that is no longer the member's — a resumed connection replaced
// it. Checked under the same lock as the change it guards, so a command the
// displaced socket had already read cannot act as the member, not even between
// a check and the change. Tests that drive a room by member id pass none.
func (r *room) replacedLocked(id string, conn []*client) bool {
	return len(conn) > 0 && r.members[id] != conn[0]
}

// connectedLocked counts members with a live connection.
func (r *room) connectedLocked() int {
	return len(r.members) - len(r.away)
}

// pauseEmptyLocked stops the film when nobody is left to watch it.
//
// An empty room used to go on "playing" for its five minutes: the timeline's
// position kept advancing with nobody in front of it, and whoever came back
// first landed minutes past where everybody had stopped. So the last person
// out stops it, where it had reached — and as a *person's* pause, not the
// relay's (`autoPaused` stays false), because nothing should resume it but
// somebody pressing play.
func (r *room) pauseEmptyLocked(now time.Time) {
	// A freeze that was the relay's becomes nobody's: with nobody connected,
	// "nobody is waited for any more" must not be read as "play".
	r.autoPaused = false
	if r.tl.Content == nil || r.tl.Paused {
		return
	}
	next := r.tl
	next.Position = r.tl.PositionAt(now.UnixMilli())
	next.Paused = true
	r.autoPaused = false
	r.stampLocked(next, "", now)
}

// removeLocked takes a member out of the room for good.
func (r *room) removeLocked(id string, now time.Time) bool {
	if tok, ok := r.tokens[id]; ok {
		delete(r.byToken, tok)
		delete(r.tokens, id)
	}
	delete(r.away, id)
	delete(r.resuming, id)
	delete(r.released, id)
	delete(r.members, id)
	delete(r.notReadySince, id)
	delete(r.reason, id)
	delete(r.link, id)
	delete(r.progress, id)
	delete(r.waitBegan, id)
	for i, m := range r.order {
		if m == id {
			r.order = append(r.order[:i], r.order[i+1:]...)
			break
		}
	}
	if r.host == id {
		// Succession by join order rather than by nothing: with `hostOnly` on,
		// a room whose host left and whose host field stayed behind is a room
		// where the controls belong to a member id that no longer exists.
		// Clients notice the change by comparing `host` between broadcasts,
		// which is how the handover reaches everybody as a notice: the same
		// field changes whether the host left or gave the role away.
		//
		// Somebody who is here before somebody who is `away`: a role handed to
		// a dropped connection is a room nobody can drive until it comes back.
		r.host = ""
		if _, ok := r.members[r.handedBy]; ok && !r.isAway(r.handedBy) {
			r.host = r.handedBy
		} else {
			// Nobody connected: the role waits for whoever comes back or
			// arrives first (`join`, `resumeLocked`) rather than going to a
			// dropped connection that would then keep it from them.
			for _, m := range r.order {
				if !r.isAway(m) {
					r.host = m
					break
				}
			}
		}
		r.handedBy = ""
	}
	if len(r.members) == 0 {
		r.emptySince = now
		r.pauseEmptyLocked(now)
		return true
	}
	if r.connectedLocked() == 0 {
		r.pauseEmptyLocked(now)
	}
	// Their leaving may be exactly what unfreezes the room.
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
	return false
}

func (r *room) membersLocked(now time.Time) []wire.Member {
	out := make([]wire.Member, 0, len(r.order))
	for _, id := range r.order {
		c, ok := r.members[id]
		if !ok {
			continue
		}
		out = append(out, wire.Member{
			ID:     id,
			Name:   c.name(),
			Ready:  r.readyLocked(id, now),
			Away:   r.isAway(id),
			Reason: r.reason[id],
			Link:   r.link[id],
			Late:   r.lateLocked(id, now),
			App:    c.app,
			Caps:   c.caps,
		})
	}
	return out
}

func (r *room) isAway(id string) bool {
	_, ok := r.away[id]
	return ok
}

// A member counts as ready when they said so, when they have held the room up
// for longer than anyone should have to wait (and stay let go, `released`), or
// while their connection is lost — a room does not wait for somebody who
// cannot tell it they are ready.
func (r *room) readyLocked(id string, now time.Time) bool {
	_, notReady := r.notReadySince[id]
	return !notReady || r.released[id] || r.isAway(id) || r.expiredLocked(id, now)
}

// expiredLocked: a not-ready member's wait is over — no progress for
// `readyGrace`, or the whole wait past `readyHoldMax`. The second bounds the
// *end* of the wait, not only which reports may extend it: a renewal accepted
// just inside the ceiling would otherwise hold the room for one more grace.
func (r *room) expiredLocked(id string, now time.Time) bool {
	since := r.notReadySince[id]
	return now.Sub(since) > readyGrace || now.Sub(r.waitBegan[id]) > readyHoldMax
}

// Not ready by their own report, and past the grace: the room plays on without
// them, and says so.
func (r *room) lateLocked(id string, now time.Time) bool {
	_, notReady := r.notReadySince[id]
	return notReady && !r.isAway(id) && (r.released[id] || r.expiredLocked(id, now))
}

func (r *room) waitingLocked(now time.Time) []string {
	out := []string{}
	for _, id := range r.order {
		if _, ok := r.members[id]; ok && !r.readyLocked(id, now) {
			out = append(out, id)
		}
	}
	return out
}

// ---- the timeline -----------------------------------------------------------

// stampLocked makes `next` the room's timeline and tells everyone.
//
// `At`, `Rev` and `By` are written here and nowhere else: a client that fills
// them in is simply overwritten, which is what keeps the revision monotonic
// however many people are pressing space at once.
func (r *room) stampLocked(next wire.Timeline, by string, now time.Time) {
	r.rev++
	next.Rev = r.rev
	next.At = now.UnixMilli()
	next.By = by
	r.tl = next
	r.sendAllLocked(wire.NewTimelineMsg(r.tl))
}

func (r *room) setTimeline(from string, next wire.Timeline, now time.Time, conn ...*client) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.replacedLocked(from, conn) {
		return nil
	}
	if r.hostOnly && from != r.host {
		// Refused, and then corrected: the guest changed their own player
		// optimistically before sending, so leaving them on their own value
		// would show a room that disagrees with itself. Re-sending the current
		// timeline is what pulls them back.
		r.sendLocked(from, wire.NewTimelineMsg(r.tl))
		return errNotAllowed
	}
	// A person deciding the pause state takes it out of the relay's hands. If
	// somebody is still buffering, `reconcileReadyLocked` below immediately
	// freezes it again and marks *that* pause as the relay's — so "resume while
	// a guest is loading" correctly means "resume when they are done".
	r.autoPaused = false
	// A different film is a fresh start for everybody the room had gone on
	// without: what they were behind on is not what is playing now.
	//
	// Compared as bytes because the relay does not read content: a film
	// re-stated with a title that arrived late counts as a change here, which
	// costs at most one more wait for somebody who was behind.
	//
	// And a fresh start means a fresh wait: a member still not ready whose
	// wait had run out (released or merely expired) has it restarted from
	// now, or the expired clock would let them go again at once.
	changed := !bytes.Equal(next.Content, r.tl.Content)
	forgiven := changed && len(r.released) > 0
	if changed {
		for id := range r.notReadySince {
			if r.released[id] || r.expiredLocked(id, now) {
				r.notReadySince[id] = now
				r.waitBegan[id] = now
			}
		}
		clear(r.released)
	}
	r.stampLocked(next, from, now)
	r.reconcileReadyLocked(now)
	if forgiven {
		r.broadcastMembersLocked(now)
	}
	return nil
}

func (r *room) setReady(id string, ready bool, reason, link string, progress float64, now time.Time, conn ...*client) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.replacedLocked(id, conn) {
		return
	}
	if _, ok := r.members[id]; !ok {
		return
	}
	was, wasLate := r.readyLocked(id, now), r.lateLocked(id, now)
	if ready {
		// A wait that ran out before the sweep noticed is still a wait that
		// ran out: latched here, or forgetting its timers would let the next
		// stall start a fresh one and pause the room again.
		if _, waiting := r.notReadySince[id]; waiting && !r.isAway(id) && r.expiredLocked(id, now) {
			r.released[id] = true
		}
		delete(r.notReadySince, id)
		delete(r.progress, id)
		delete(r.waitBegan, id)
	} else if _, already := r.notReadySince[id]; !already {
		r.notReadySince[id] = now
		r.waitBegan[id] = now
		r.progress[id] = progress
	} else {
		// **The grace runs from the last sign of progress.** A new reason
		// (looking for peers → downloading) or a counter that grew restarts
		// it, so a guest who is getting somewhere is waited for however long
		// that takes, and one who is stuck is let go 45 s after they stopped
		// moving rather than 45 s after they arrived.
		//
		// Only while they are still waited for: once the room has gone on
		// without them, progress does not stop it again. A slow download
		// would otherwise freeze and release the room over and over, every
		// time a few more bytes arrived; bringing them back into the wait is
		// a decision for a person — the host's `keepWaiting`.
		//
		// And not past `readyHoldMax` of one wait: progress is a number the
		// member reports, so it may keep a room waiting for a while but not
		// for ever.
		//
		// **A counter is compared with the last one the member sent, and only
		// one that was sent.** No counter (0 — an omitted field reads the
		// same) says nothing and keeps the baseline, or `100`, nothing,
		// `100` would count the second `100` as growth. A *smaller* counter
		// is the client counting a new thing — another file, the resolve
		// after a download — and is a sign of progress like a larger one:
		// compared with the old, larger number it would renew nothing until
		// it passed it, and a phase that began just before the grace ran out
		// would be let go while it was moving.
		moved := reason != r.reason[id]
		if progress != 0 && progress != r.progress[id] {
			moved = true
			r.progress[id] = progress
		}
		if moved && !r.released[id] && !r.expiredLocked(id, now) {
			r.notReadySince[id] = now
		}
	}
	changed := was != r.readyLocked(id, now) || wasLate != r.lateLocked(id, now)
	// **What they are doing travels even when the answer to "are you ready"
	// has not changed.** A guest goes from looking for the torrent to
	// downloading it without ever becoming ready in between, and that is
	// precisely the transition the others need to see: it is the difference
	// between a room that is making progress and one that is stuck. A client
	// only sends this when its own answer changes, so there is no traffic here
	// that somebody's player did not just do.
	if setOrDelete(r.reason, id, reason) {
		changed = true
	}
	// The quality word rides on the same message and changes nothing about
	// readiness; it is broadcast for the same reason the reason is. The client
	// holds a better word back for a while before sending it, so a connection
	// sitting on a threshold does not cost the room a member list every second.
	if setOrDelete(r.link, id, link) {
		changed = true
	}
	if !changed {
		return
	}
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
}

// keepWaiting is the host saying "wait for them": the member's grace starts
// again from now, so the room freezes for them as it did when they arrived.
//
// Host-only for the reason `setMode` is — it pauses everybody — and a no-op
// for a member who is not holding anything up (ready by their own report, or
// gone): the button it answers may have been pressed a moment too late.
func (r *room) keepWaiting(from, id string, now time.Time, conn ...*client) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.replacedLocked(from, conn) {
		return nil
	}
	if from != r.host {
		return errNotAllowed
	}
	if _, ok := r.members[id]; !ok {
		return nil
	}
	// Waiting for them again is the end of `released`, whether or not they are
	// holding anything up at this moment — the next stall is waited for.
	wasReleased := r.released[id]
	delete(r.released, id)
	if _, notReady := r.notReadySince[id]; !notReady {
		if wasReleased {
			r.broadcastMembersLocked(now)
		}
		return nil
	}
	r.notReadySince[id] = now
	r.waitBegan[id] = now
	r.reconcileReadyLocked(now)
	r.broadcastMembersLocked(now)
	return nil
}

// transferHost hands the host's role to another member.
//
// Only the host can, for the same reason only the host changes the room's
// rules: the role *is* those rules. A member who left in the meantime, or the
// host naming themselves, is a no-op rather than an error — the member list
// the button was drawn from may simply be a moment old.
func (r *room) transferHost(from, to string, now time.Time, conn ...*client) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.replacedLocked(from, conn) {
		return nil
	}
	if from != r.host {
		return errNotAllowed
	}
	// Nor to somebody whose connection dropped since the list was drawn: a
	// role handed to a dead socket is a room nobody can drive.
	if _, ok := r.members[to]; !ok || to == r.host || r.isAway(to) {
		return nil
	}
	r.handedBy, r.host = from, to
	r.broadcastMembersLocked(now)
	return nil
}

// setMode changes whichever of the room's rules the message names.
//
// One entry point for all three, because they are one kind of thing — what this
// room does, as opposed to where it is — and because they answer to the same
// person. Only the host: a guest able to hand control away could lock everyone
// out, the host included, and a panel where the switches obey different people
// is a panel nobody can predict.
func (r *room) setMode(from string, msg *wire.ClientMsg, now time.Time, conn ...*client) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	if r.replacedLocked(from, conn) {
		return nil
	}
	if from != r.host {
		return errNotAllowed
	}
	before := [3]bool{r.hostOnly, r.shareAudio, r.shareSubs}
	if msg.HostOnly != nil {
		r.hostOnly = *msg.HostOnly
	}
	if msg.ShareAudio != nil {
		r.shareAudio = *msg.ShareAudio
	}
	if msg.ShareSubs != nil {
		r.shareSubs = *msg.ShareSubs
	}
	if before == [3]bool{r.hostOnly, r.shareAudio, r.shareSubs} {
		return nil
	}
	r.broadcastMembersLocked(now)
	return nil
}

// reconcileReadyLocked freezes the room while anyone is buffering, and lifts
// its own freeze when nobody is.
//
// Freezing is a real timeline change rather than a flag beside it, and that is
// the whole point: every client already projects the position from `paused`,
// `position` and `at`, so a frozen room needs no special case anywhere — a
// viewer who joins mid-wait sees the same state as everyone else, and drift
// correction keeps working through it.
func (r *room) reconcileReadyLocked(now time.Time) {
	// A wait that has run out is over for this film, not only for this stall.
	// See `released`.
	for id := range r.notReadySince {
		if !r.released[id] && !r.isAway(id) && r.expiredLocked(id, now) {
			r.released[id] = true
		}
	}
	// Nothing is playing: there is no timeline to hold still.
	if r.tl.Content == nil {
		return
	}
	waiting := len(r.waitingLocked(now)) > 0
	switch {
	case waiting && !r.tl.Paused:
		next := r.tl
		next.Position = r.tl.PositionAt(now.UnixMilli())
		next.Paused = true
		r.stampLocked(next, "", now)
		r.autoPaused = true
	case !waiting && r.autoPaused && r.tl.Paused && r.connectedLocked() > 0:
		next := r.tl
		next.Paused = false
		r.stampLocked(next, "", now)
		r.autoPaused = false
	}
}

// tick is the sweeper's call: the only thing that can change without an event
// is a member ageing out of `readyGrace`.
func (r *room) tick(now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now = r.clockLocked(now)
	before := r.rev
	gone := false
	for id, since := range r.away {
		if now.Sub(since) > ResumeWindow {
			r.removeLocked(id, now)
			gone = true
		}
	}
	if len(r.members) == 0 {
		return
	}
	// Idempotent, so there is nothing to check first: it changes the room only
	// when somebody has just aged past the grace.
	r.reconcileReadyLocked(now)
	// Compared against what was last *said*, not against what the timeline did.
	// A room with nothing playing has no timeline to change, and that is exactly
	// where the stale badge never went away.
	if gone || r.rev != before || waitingKey(r.waitingLocked(now)) != r.lastWaiting {
		r.broadcastMembersLocked(now)
	}
}

// setOrDelete records `v` under `id`, keeping only non-empty values, and
// reports whether anything changed.
func setOrDelete(m map[string]string, id, v string) bool {
	if m[id] == v {
		return false
	}
	if v == "" {
		delete(m, id)
	} else {
		m[id] = v
	}
	return true
}

func waitingKey(ids []string) string { return strings.Join(ids, ",") }

// ---- sending ----------------------------------------------------------------

func (r *room) broadcastMembersLocked(now time.Time) {
	// Recorded on every path, not only the sweeper's, or the comparison in `tick`
	// would be against whatever the last tick happened to see.
	r.lastWaiting = waitingKey(r.waitingLocked(now))
	r.sendAllLocked(wire.MembersMsg{
		T:          "members",
		Members:    r.membersLocked(now),
		Host:       r.host,
		HostOnly:   r.hostOnly,
		ShareAudio: r.shareAudio,
		ShareSubs:  r.shareSubs,
		Waiting:    r.waitingLocked(now),
	})
}

// Encoded once for the whole room. With sixteen members that is fifteen
// marshals saved, but the reason is correctness rather than cost: everyone
// must receive the same bytes, and a per-member encode is a place for them to
// differ.
func (r *room) sendAllLocked(v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		return
	}
	for _, c := range r.members {
		c.send(raw)
	}
}

func (r *room) sendLocked(id string, v any) {
	c, ok := r.members[id]
	if !ok {
		return
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return
	}
	c.send(raw)
}

// ---- read-only views (for tests and /metrics) --------------------------------

func (r *room) size() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.members)
}

func (r *room) snapshot() wire.Timeline {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.tl
}
