package main

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"

	"frameplayer/relay/internal/wire"
)

// ---- a lost connection, and the way back -------------------------------------

// A dropped connection is somebody on a bad network, not somebody who left:
// they stay in the room, as themselves, and the host keeps the role.
func TestALostConnectionIsAwayNotGone(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.drop(a, now)

	if r.host != a.id {
		t.Fatalf("host = %s — the role went with a Wi-Fi blink", r.host)
	}
	if !memberFlag(t, b, a.id, "away") {
		t.Fatal("the others were not told the host is reconnecting")
	}
	if r.snapshot().Paused {
		t.Fatal("somebody is still here, so the film goes on")
	}
}

func TestResumeIsTheSameMember(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a, b := testClient(h, "a"), testClient(h, "b")
	wa, _ := r.join(a, 16, now)
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	if wa.Resume == "" {
		t.Fatal("welcome carried no token")
	}
	idA := a.id
	r.drop(a, now)

	a2 := testClient(h, "a")
	w, err := r.join(a2, 16, now.Add(30*time.Second), wa.Resume)
	if err != nil {
		t.Fatal(err)
	}
	if w.Me != idA || a2.id != idA {
		t.Fatalf("came back as %s, was %s", w.Me, idA)
	}
	if w.Host != idA {
		t.Fatalf("host = %s — the role was not restored", w.Host)
	}
	if w.Resume != wa.Resume {
		t.Fatal("the token changed, so a second drop would lose the member")
	}
	if r.size() != 2 {
		t.Fatalf("%d members — resuming added somebody", r.size())
	}
	if memberFlag(t, b, idA, "away") {
		t.Fatal("still shown as reconnecting after coming back")
	}
	// The old connection's clean-up, arriving late, must not remove them.
	r.leave(a, now.Add(31*time.Second))
	if r.size() != 2 {
		t.Fatal("the replaced connection's goodbye took the member with it")
	}
}

// A connection that is still alive when the same member comes back on another
// is closed: one member, one socket.
func TestResumeEvictsTheOldConnection(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	killed := false
	a := testClient(h, "a")
	a.cancel = func() { killed = true }
	wa, _ := r.join(a, 16, now)

	a2 := testClient(h, "a")
	if _, err := r.join(a2, 16, now, wa.Resume); err != nil {
		t.Fatal(err)
	}
	if !killed {
		t.Fatal("the old connection was left open beside the new one")
	}
	r.drop(a, now)
	if memberFlag(t, a2, a2.id, "away") {
		t.Fatal("the evicted connection's drop marked the new one away")
	}
}

func TestAfterTheWindowTheTokenIsNobodys(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	token := r.tokens[a.id]
	idA := a.id
	r.drop(a, now)
	r.tick(now.Add(ResumeWindow + time.Second))

	if r.size() != 1 {
		t.Fatalf("%d members — a member gone past the window is still here", r.size())
	}
	if r.host != b.id {
		t.Fatalf("host = %s, want the member who is still here", r.host)
	}
	c := testClient(testHub(), "a")
	w, err := r.join(c, 16, now.Add(ResumeWindow+2*time.Second), token)
	if err != nil {
		t.Fatal(err)
	}
	if w.Me == idA {
		t.Fatal("an expired token brought the old member back")
	}
}

// Somebody away holds no one up: the room was waiting for them to be ready,
// and they cannot say so until they are back.
func TestAnAwayMemberIsNotWaitedFor(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("not frozen for the newcomer")
	}
	r.drop(c, now.Add(time.Second))
	if r.snapshot().Paused {
		t.Fatal("the room went on waiting for a member whose connection is gone")
	}
}

// When the host's connection is lost and they do not come back, the role goes
// to somebody who is here rather than to another dropped connection.
func TestSuccessionSkipsTheAway(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.drop(b, now)
	r.leave(a, now)
	if r.host != c.id {
		t.Fatalf("host = %s, want %s (the one still connected)", r.host, c.id)
	}
}

// ---- the empty room ------------------------------------------------------------

// Everybody gone while it played: the film stops where it was, and stays
// stopped until somebody presses play.
func TestTheLastOneOutPausesTheFilm(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.leave(a, now.Add(10*time.Second))
	r.drop(b, now.Add(20*time.Second))

	tl := r.snapshot()
	if !tl.Paused {
		t.Fatal("an empty room went on playing")
	}
	if tl.Position < 19.9 || tl.Position > 20.1 {
		t.Fatalf("paused at %v, want where it had reached (20)", tl.Position)
	}
	if r.autoPaused {
		t.Fatal("the pause is the relay's, so the next ready member would resume it")
	}

	// The one who comes back, and reports ready, finds it still paused.
	b2 := testClient(testHub(), "b")
	if _, err := r.join(b2, 16, now.Add(40*time.Second), r.tokens[b.id]); err != nil {
		t.Fatal(err)
	}
	r.setReady(b2.id, true, "", "", 0, now.Add(41*time.Second))
	if !r.snapshot().Paused {
		t.Fatal("coming back resumed a film nobody pressed play on")
	}
}

// A freeze the relay put on for a loader must not thaw itself once nobody is
// connected — "nobody to wait for" is not "play".
func TestAFreezeOverAnEmptyRoomIsNotLifted(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.setReady(b.id, false, "buffering", "", 0, now)
	if !r.snapshot().Paused || !r.autoPaused {
		t.Fatal("not frozen for the buffering member")
	}
	r.drop(a, now)
	r.drop(b, now)
	if !r.snapshot().Paused {
		t.Fatal("the relay's own freeze lifted itself over an empty room")
	}
}

// ---- late is sticky -------------------------------------------------------------

// Measured: a member let go is behind, is moved to where the room is the
// moment they are briefly ready, stalls on data they do not have and reports
// not-ready again — and every one of those froze the room for another grace.
func TestALateMemberStaysLateUntilTheFilmChanges(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.setReady(b.id, false, "slow", "", 0, now)
	at := now.Add(readyGrace + time.Second)
	r.tick(at)
	if r.snapshot().Paused {
		t.Fatal("not let go after the grace")
	}

	// Briefly ready, then stalled again: the room must not wait a second time.
	r.setReady(b.id, true, "", "", 0, at.Add(time.Second))
	if memberFlag(t, a, b.id, "late") {
		t.Fatal("late while watching")
	}
	r.setReady(b.id, false, "buffering", "", 0, at.Add(2*time.Second))
	if r.snapshot().Paused {
		t.Fatal("a member the room went on without froze it again")
	}
	if !memberFlag(t, a, b.id, "late") {
		t.Fatal("the others are not told the room is playing without them")
	}

	// A different film is a fresh start.
	other := wire.Timeline{Content: json.RawMessage(`{"kind":"url","url":"y"}`), Speed: 1}
	if err := r.setTimeline(a.id, other, at.Add(3*time.Second)); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("on a new film the room did not wait for a member who is not ready")
	}
}

func TestKeepWaitingEndsLate(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.setReady(b.id, false, "slow", "", 0, now)
	at := now.Add(readyGrace + time.Second)
	r.tick(at)
	r.setReady(b.id, true, "", "", 0, at)

	// Ready at the moment the host chooses to wait — the next stall is waited for.
	if err := r.keepWaiting(a.id, b.id, at); err != nil {
		t.Fatal(err)
	}
	r.setReady(b.id, false, "buffering", "", 0, at.Add(time.Second))
	if !r.snapshot().Paused {
		t.Fatal("the host said to wait for them, and the room did not")
	}
}

// The grace is 45 seconds, not "45 to 60": the sweep that notices it runs every
// second.
func TestTheSweepIsFrequentEnoughToBePrecise(t *testing.T) {
	t.Setenv("RELAY_SWEEP", "")
	if got := defaultConfig().SweepInterval; got > time.Second {
		t.Fatalf("sweep every %v — the grace would really be up to %v", got, readyGrace+got)
	}
}

// ---- recreate --------------------------------------------------------------------

func TestRecreateMakesTheRoomUnderItsCode(t *testing.T) {
	h := newHub(defaultConfig())
	now := time.Now()
	r, err := h.getOrCreate("ABC123", now)
	if err != nil || r.code != "ABC123" {
		t.Fatalf("got %v, %v", r, err)
	}
	again, err := h.getOrCreate("ABC123", now)
	if err != nil || again != r {
		t.Fatal("a second member back made a second room")
	}
	if _, err := h.getOrCreate("no", now); err != errNoRoom {
		t.Fatalf("a malformed code became a room: %v", err)
	}
}

// ---- over the wire -------------------------------------------------------------

func (p *peer) helloWith(msg wire.ClientMsg) map[string]any {
	p.t.Helper()
	msg.T, msg.Ver = "hello", wire.ProtocolVersion
	if msg.Caps == nil {
		msg.Caps = []string{"resume"}
	}
	p.send(msg)
	w := p.next("welcome")
	p.me, _ = w["me"].(string)
	p.room, _ = w["room"].(string)
	return w
}

// awayOf reads the next `members` until `id`'s `away` flag is `want`.
func (p *peer) awaitAway(id string, want bool) {
	p.t.Helper()
	for {
		m := p.next("members")
		rows, _ := m["members"].([]any)
		for _, row := range rows {
			r, _ := row.(map[string]any)
			if r["id"] == id {
				away, _ := r["away"].(bool)
				if away == want {
					return
				}
			}
		}
	}
}

func TestResumeOverTheWire(t *testing.T) {
	_, url := startRelay(t, func(c *Config) { c.PingInterval = 200 * time.Millisecond; c.WriteTimeout = 200 * time.Millisecond })
	host := dial(t, url)
	w := host.helloWith(wire.ClientMsg{Name: "host"})
	token, _ := w["resume"].(string)
	if token == "" {
		t.Fatal("welcome carried no resume token")
	}
	caps, _ := w["caps"].([]any)
	if !containsAny(caps, "resume") || !containsAny(caps, "recreate") {
		t.Fatalf("caps = %v", caps)
	}
	guest := dial(t, url)
	guest.hello(host.room, "guest")

	// The host's socket dies without a goodbye.
	_ = host.conn.CloseNow()
	guest.awaitAway(host.me, true)

	back := dial(t, url)
	w2 := back.helloWith(wire.ClientMsg{Room: host.room, Resume: token})
	if w2["me"] != host.me || w2["host"] != host.me {
		t.Fatalf("came back as %v with host %v, was %s", w2["me"], w2["host"], host.me)
	}
	guest.awaitAway(host.me, false)

	// The same token on yet another socket closes this one.
	third := dial(t, url)
	third.helloWith(wire.ClientMsg{Room: host.room, Resume: token})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		if _, _, err := back.conn.Read(ctx); err != nil {
			break
		}
	}
	if ctx.Err() != nil {
		t.Fatal("the replaced connection was left open")
	}
}

// A goodbye is leaving: the others see the member go, at once.
func TestByeIsLeaving(t *testing.T) {
	_, url := startRelay(t, nil)
	host := dial(t, url)
	host.hello("", "host")
	// A guest that can come back, so a close without the goodbye would keep
	// their row (away) and only `bye` takes it at once.
	guest := dial(t, url)
	guest.helloWith(wire.ClientMsg{Room: host.room, Name: "guest"})
	guest.send(wire.ClientMsg{T: "bye"})
	_ = guest.conn.Close(websocket.StatusNormalClosure, "")
	for {
		m := host.next("members")
		rows, _ := m["members"].([]any)
		if len(rows) == 1 {
			return
		}
	}
}

func TestRecreateOverTheWire(t *testing.T) {
	_, url := startRelay(t, nil)
	p := dial(t, url)
	w := p.helloWith(wire.ClientMsg{Room: "ABC123", Recreate: true, Resume: "from-a-relay-that-is-gone"})
	if w["room"] != "ABC123" {
		t.Fatalf("room = %v", w["room"])
	}
	// Without the flag, the same code for a room that is not there is no_room.
	q := dial(t, url)
	q.send(wire.ClientMsg{T: "hello", Ver: wire.ProtocolVersion, Room: "DEF456"})
	if got := q.next("error"); got["code"] != "no_room" {
		t.Fatalf("code = %v", got["code"])
	}
}

func containsAny(list []any, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

// ---- review follow-ups ----------------------------------------------------------

// A player that did not say it can resume reconnects as somebody new, so its
// seat — and in a host-only room the controls — is not held for it.
func TestAPlayerThatCannotResumeIsGoneAtOnce(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	old, b := legacyClient(h, "old"), testClient(h, "b")
	r.join(old, 16, now)
	r.join(b, 16, now)
	r.drop(old, now)
	if r.size() != 1 || r.host != b.id {
		t.Fatalf("size %d, host %s — a legacy player's seat was held for it", r.size(), r.host)
	}
}

// With everybody away, the host's role waits for whoever is back first rather
// than sitting with another dropped connection.
func TestWithEverybodyAwayTheFirstBackIsHost(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.drop(b, now)
	r.leave(a, now)
	if r.host != "" {
		t.Fatalf("host = %s — the role went to a dropped connection", r.host)
	}
	c := testClient(testHub(), "c")
	w, _ := r.join(c, 16, now)
	if w.Host != c.id {
		t.Fatalf("host = %s, want the newcomer", w.Host)
	}
}

func TestTheRoleIsNotHandedToADroppedConnection(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.drop(b, now)
	if err := r.transferHost(a.id, b.id, now); err != nil || r.host != a.id {
		t.Fatalf("err %v, host %s", err, r.host)
	}
}

// The window is the token's, not the sweep's.
func TestAnExpiredTokenIsRefusedBeforeTheSweep(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	token, idA := r.tokens[a.id], a.id
	r.drop(a, now)
	c := testClient(testHub(), "a")
	w, err := r.join(c, 16, now.Add(ResumeWindow+time.Second), token)
	if err != nil {
		t.Fatal(err)
	}
	if w.Me == idA {
		t.Fatal("an expired token came back as the member")
	}
}

// A new film restarts the wait of somebody still not ready whose wait had run
// out, rather than letting them go again on the old clock.
func TestANewFilmRestartsAnExpiredWait(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	r.setReady(b.id, false, "slow", "", 0, now)
	at := now.Add(readyGrace + time.Second)
	r.tick(at)
	other := wire.Timeline{Content: json.RawMessage(`{"kind":"url","url":"y"}`), Speed: 1}
	if err := r.setTimeline(a.id, other, at); err != nil {
		t.Fatal(err)
	}
	r.tick(at.Add(time.Second))
	if !r.snapshot().Paused {
		t.Fatal("the new film let the member go on the old clock")
	}
}

// A room the sweeper closed cannot be joined through a pointer found before.
func TestAClosedRoomCannotBeJoined(t *testing.T) {
	cfg := defaultConfig()
	cfg.RoomTTL = time.Minute
	h := newHub(cfg)
	now := time.Now()
	r, _ := h.create(now)
	h.sweep(now.Add(2 * time.Minute))
	if _, err := r.join(testClient(h, "late"), 16, now.Add(2*time.Minute)); err != errNoRoom {
		t.Fatalf("err = %v, want no_room", err)
	}
}

// What the replaced connection had already read when the member came back on
// another is not the member's to send: the check sits under the same lock as
// the change, so it cannot pass a moment before the resume lands.
func TestTheReplacedConnectionCannotActAsTheMember(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, err := r.join(a, 16, now)
	if err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	if _, err := r.join(a2, 16, now.Add(time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	before := r.tl.Rev
	if err := r.setTimeline(a.id, playing(42), now.Add(2*time.Second), a); err != nil {
		t.Fatal(err)
	}
	if r.tl.Rev != before {
		t.Fatal("the displaced connection moved the room")
	}
	if err := r.setTimeline(a2.id, playing(42), now.Add(2*time.Second), a2); err != nil {
		t.Fatal(err)
	}
	if r.tl.Rev == before {
		t.Fatal("the member's own connection was refused")
	}
}

// Ready again after the grace ran out but before the sweep saw it: the wait is
// still over, and the next stall does not pause the room for a new one.
func TestAWaitThatRanOutStaysOverWhenReadyComesFirst(t *testing.T) {
	now := time.Now()
	r, _, b := roomWithTwo(t, now)
	r.setReady(b.id, false, "buffering", "", 0, now)
	later := now.Add(readyGrace + time.Second)
	r.setReady(b.id, true, "", "", 0, later)
	r.setReady(b.id, false, "buffering", "", 0, later.Add(time.Second))
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.readyLocked(b.id, later.Add(time.Second)) {
		t.Fatal("a member let go once is waited for again")
	}
}

// A resumed connection that fails before its welcome goes out keeps the window
// the member first went away in; it does not start a new two minutes.
func TestAFailedWelcomeDoesNotRestartTheWindow(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, _ := r.join(a, 16, now)
	b := testClient(h, "b")
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	if _, err := r.join(a2, 16, now.Add(90*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	r.drop(a2, now.Add(91*time.Second), a2.awaySince)
	r.tick(now.Add(ResumeWindow + time.Second))
	if r.size() != 1 {
		t.Fatal("the failed welcome gave the seat a fresh two minutes")
	}
}

// Two resumes overlapping, both of whose welcomes fail: the second still
// carries the time the member first went away.
func TestOverlappingResumesKeepTheWindow(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, _ := r.join(a, 16, now)
	b := testClient(h, "b")
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	a3 := testClient(h, "a")
	if _, err := r.join(a2, 16, now.Add(60*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	if _, err := r.join(a3, 16, now.Add(61*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	r.drop(a2, now.Add(62*time.Second), a2.awaySince)
	r.drop(a3, now.Add(90*time.Second), a3.awaySince)
	r.tick(now.Add(ResumeWindow + time.Second))
	if r.size() != 1 {
		t.Fatal("overlapping resumes gave the seat a fresh window")
	}
}

// A resume whose welcome has not been recorded yet is still inside the window
// the member first went away in: a second resume presented after that window
// does not get the seat, however recently the first one arrived. Nor does it
// take the seat away from the pending one — that welcome may already have
// reached the player, which saved the member and the token from it — or come
// in as somebody new: it is refused, as an attempt to try again.
func TestAPendingResumeKeepsTheDeadline(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, _ := r.join(a, 16, now)
	b := testClient(h, "b")
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	killed := false
	a2.cancel = func() { killed = true }
	if _, err := r.join(a2, 16, now.Add(90*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	// a2's welcome is written but not yet recorded when a third connection
	// arrives, past the window.
	a3 := testClient(h, "a")
	if _, err := r.join(a3, 16, now.Add(ResumeWindow+time.Second), wa.Resume); err != errRateLimited {
		t.Fatalf("err = %v — a resume past the window was not refused while another was pending", err)
	}
	if killed {
		t.Fatal("the late connection closed the pending resume")
	}
	if r.members[a.id] != a2 {
		t.Fatal("the late connection took the pending resume's seat away")
	}
	if r.byToken[wa.Resume] != a.id {
		t.Fatal("the late connection revoked the token the pending welcome handed out")
	}
	if r.size() != 2 {
		t.Fatalf("size = %d — the late connection came in as somebody new", r.size())
	}
	r.welcomed(a2)
	if _, pending := r.resuming[a.id]; pending || r.isAway(a.id) {
		t.Fatal("the pending resume is not back after its welcome")
	}
}

// The pending resume's welcome fails: the seat is away again with its original
// absence, and an expired token frees it at once — even in a full room, before
// the sweep — rather than finding the stale pending mark and refusing.
func TestAFailedPendingResumeStillExpires(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, _ := r.join(a, 2, now)
	b := testClient(h, "b")
	if _, err := r.join(b, 2, now); err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	if _, err := r.join(a2, 2, now.Add(90*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	late := now.Add(ResumeWindow + time.Second)
	r.drop(a2, late, a2.awaySince)
	a3 := testClient(h, "a")
	w, err := r.join(a3, 2, late, wa.Resume)
	if err != nil {
		t.Fatalf("err = %v — an expired seat whose resume failed still held the slot", err)
	}
	if w.Me == a.id {
		t.Fatal("a resume past the window came back as the member")
	}
	if _, ok := r.byToken[wa.Resume]; ok {
		t.Fatal("an expired seat's token is still good")
	}
}

// Inside the window a second resume overlapping a pending one is still the
// member — the deadline check must not refuse it.
func TestAPendingResumeCanBeOvertakenInsideTheWindow(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	wa, _ := r.join(a, 16, now)
	b := testClient(h, "b")
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	r.drop(a, now)
	a2 := testClient(h, "a")
	if _, err := r.join(a2, 16, now.Add(60*time.Second), wa.Resume); err != nil {
		t.Fatal(err)
	}
	a3 := testClient(h, "a")
	w, err := r.join(a3, 16, now.Add(ResumeWindow-time.Second), wa.Resume)
	if err != nil {
		t.Fatal(err)
	}
	if w.Me != a.id {
		t.Fatal("a resume inside the window was refused because another was pending")
	}
	if !a3.awaySince.Equal(now) {
		t.Fatalf("awaySince = %v — the window moved", a3.awaySince)
	}
}
