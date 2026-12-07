package main

import (
	"encoding/json"
	"testing"
	"time"

	"frameplayer/relay/internal/wire"
)

// A member with a deep outbox and no socket. `kill` is a no-op without a
// cancel func, which is what lets a test overflow the outbox on purpose. It
// says it can resume, as the current player does; `legacyClient` does not.
func testClient(h *hub, name string) *client {
	return &client{id: wire.NewID(), hub: h, nameStr: name, out: make(chan []byte, 256), caps: []string{"resume"}}
}

func legacyClient(h *hub, name string) *client {
	c := testClient(h, name)
	c.caps = nil
	return c
}

func testHub() *hub { return newHub(defaultConfig()) }

// Messages of one type, oldest first, drained from a member's outbox.
func drainOf(t *testing.T, c *client, kind string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for {
		select {
		case raw := <-c.out:
			var m map[string]any
			if err := json.Unmarshal(raw, &m); err != nil {
				t.Fatalf("bad JSON on the wire: %v", err)
			}
			if m["t"] == kind {
				out = append(out, m)
			}
		default:
			return out
		}
	}
}

func lastOf(t *testing.T, c *client, kind string) map[string]any {
	t.Helper()
	all := drainOf(t, c, kind)
	if len(all) == 0 {
		t.Fatalf("no %q reached %s", kind, c.id)
	}
	return all[len(all)-1]
}

var someContent = json.RawMessage(`{"kind":"url","url":"x"}`)

func playing(pos float64) wire.Timeline {
	return wire.Timeline{Content: someContent, Position: pos, Speed: 1}
}

// A room with two members, both ready, something playing. The state every test
// below starts from, because getting there is four calls of ceremony.
func roomWithTwo(t *testing.T, now time.Time) (*room, *client, *client) {
	t.Helper()
	h := testHub()
	r := newRoom("ABC123", now)
	a, b := testClient(h, "a"), testClient(h, "b")
	if _, err := r.join(a, 16, now); err != nil {
		t.Fatal(err)
	}
	if _, err := r.join(b, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(a.id, true, "", "", 0, now)
	r.setReady(b.id, true, "", "", 0, now)
	if err := r.setTimeline(a.id, playing(0), now); err != nil {
		t.Fatal(err)
	}
	drainOf(t, a, "timeline")
	drainOf(t, b, "timeline")
	return r, a, b
}

func TestTimelineIsStampedByTheRelay(t *testing.T) {
	now := time.Now()
	r, _, b := roomWithTwo(t, now)

	// A client filling these in must not be believed: two people pressing space
	// at once would otherwise produce two revision 5s and the room would settle
	// on whichever arrived last at each peer.
	lie := playing(30)
	lie.Rev = 9999
	lie.At = 1
	lie.By = "someone-else"
	if err := r.setTimeline(r.host, lie, now); err != nil {
		t.Fatal(err)
	}

	got := lastOf(t, b, "timeline")
	if got["rev"].(float64) >= 9999 {
		t.Errorf("rev = %v — the client's own value was believed", got["rev"])
	}
	if got["at"].(float64) != float64(now.UnixMilli()) {
		t.Errorf("at = %v, want the relay's clock %d", got["at"], now.UnixMilli())
	}
	if got["by"] != r.host {
		t.Errorf("by = %v, want %q", got["by"], r.host)
	}
}

func TestRevisionsOnlyGoUp(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	last := r.snapshot().Rev
	for i := range 5 {
		if err := r.setTimeline(a.id, playing(float64(i)), now); err != nil {
			t.Fatal(err)
		}
		rev := r.snapshot().Rev
		if rev <= last {
			t.Fatalf("rev went %d → %d", last, rev)
		}
		last = rev
	}
}

// ---- readiness --------------------------------------------------------------

func TestJoiningFreezesTheRoomUntilTheNewcomerIsReady(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)

	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("the room kept playing while somebody was still opening the file")
	}
	if !r.autoPaused {
		t.Fatal("the freeze must be marked as the relay's, or it will never be lifted")
	}
	// And the others are told who they are waiting for.
	members := lastOf(t, a, "members")
	waiting, _ := members["waiting"].([]any)
	if len(waiting) != 1 || waiting[0] != c.id {
		t.Fatalf("waiting = %v, want [%s]", members["waiting"], c.id)
	}

	r.setReady(c.id, true, "", "", 0, now)
	if r.snapshot().Paused {
		t.Fatal("the room stayed frozen after everyone was ready")
	}
}

// What a member is doing reaches the others, and it reaches them when it
// changes rather than only when their readiness does.
//
// Worth pinning because the failure is a silent one on somebody else's machine:
// a guest goes from looking for a torrent to downloading it without ever
// becoming ready in between, and without this the room shows one unchanging
// word for both — which is exactly the difference between a room that is making
// progress and one that has hung.
func TestWhatAMemberIsWaitingOnReachesTheOthers(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)

	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "opening", "", 0, now)
	if got := memberReason(t, a, c.id); got != "opening" {
		t.Fatalf("reason = %q, want %q", got, "opening")
	}

	// The readiness answer is the same on both sides of this; only the reason
	// moved, and that alone has to be broadcast.
	drainOf(t, a, "members")
	r.setReady(c.id, false, "buffering", "", 0, now)
	if got := memberReason(t, a, c.id); got != "buffering" {
		t.Fatalf("reason = %q, want %q", got, "buffering")
	}

	// And it is dropped when there is nothing left to say, rather than standing
	// next to a member the room is no longer waiting for.
	r.setReady(c.id, true, "", "", 0, now)
	if got := memberReason(t, a, c.id); got != "" {
		t.Fatalf("reason = %q after becoming ready, want it gone", got)
	}
}

// The reason `id` carries in the newest `members` message `c` received.
func memberReason(t *testing.T, c *client, id string) string {
	t.Helper()
	return memberField(t, c, id, "reason")
}

func TestFreezingKeepsThePositionItHadReached(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)

	// Ten seconds of playback, then somebody starts buffering.
	later := now.Add(10 * time.Second)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, later); err != nil {
		t.Fatal(err)
	}
	tl := r.snapshot()
	if !tl.Paused {
		t.Fatal("not frozen")
	}
	// The freeze must capture where playback had got to, not where the last
	// human gesture left it — otherwise every buffering hiccup rewinds the room.
	if tl.Position < 9.9 || tl.Position > 10.1 {
		t.Errorf("frozen at %v, want ~10", tl.Position)
	}
}

func TestAHumanPauseSurvivesTheThawing(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)

	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil { // freezes the room
		t.Fatal(err)
	}
	// Somebody deliberately pauses while the newcomer is still loading.
	paused := playing(5)
	paused.Paused = true
	if err := r.setTimeline(a.id, paused, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, true, "", "", 0, now)

	if !r.snapshot().Paused {
		t.Fatal("a pause somebody asked for was lifted by the relay when buffering ended")
	}
}

func TestResumingWhileSomebodyLoadsMeansResumeWhenTheyAreDone(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)

	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil { // freezes
		t.Fatal(err)
	}
	// The impatient case: somebody hits play while a guest is still opening.
	if err := r.setTimeline(a.id, playing(5), now); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("the room resumed while a member was still loading")
	}
	r.setReady(c.id, true, "", "", 0, now)
	if r.snapshot().Paused {
		t.Fatal("the room did not resume once everyone was ready")
	}
}

func TestAStuckMemberStopsHoldingTheRoomUp(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)

	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("not frozen")
	}
	// Nothing further arrives from them — a player that died mid-buffer, or a
	// laptop shut with the socket still open. Without the grace the others wait
	// for ever with nothing on screen able to explain it.
	r.tick(now.Add(readyGrace + time.Second))
	if r.snapshot().Paused {
		t.Fatal("a member who never reported held the room past the grace")
	}
}

func TestLeavingCanBeWhatUnfreezesTheRoom(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("not frozen")
	}
	r.leave(c, now)
	if r.snapshot().Paused {
		t.Fatal("the room stayed frozen for somebody who had left")
	}
}

func TestNothingPlayingIsNotFrozen(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	if _, err := r.join(a, 16, now); err != nil {
		t.Fatal(err)
	}
	// `a` has not reported ready, but there is no film to hold still — a freeze
	// here would stamp a revision saying a room with no content is paused.
	if r.snapshot().Rev != 0 {
		t.Errorf("an empty room stamped a timeline (rev %d)", r.snapshot().Rev)
	}
}

// ---- who may drive ----------------------------------------------------------

func TestHostOnlyRefusesAGuestAndCorrectsThem(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	if err := r.setMode(a.id, &wire.ClientMsg{T: "mode", HostOnly: ptrBool(true)}, now); err != nil { // a is the host
		t.Fatal(err)
	}
	drainOf(t, b, "timeline")

	err := r.setTimeline(b.id, playing(600), now)
	if err != errNotAllowed {
		t.Fatalf("guest's seek returned %v, want not_allowed", err)
	}
	if r.snapshot().Position == 600 {
		t.Fatal("the guest moved the room anyway")
	}
	// The guest already moved their own player before sending, so silence would
	// leave them somewhere the room is not.
	back := lastOf(t, b, "timeline")
	if back["position"].(float64) == 600 {
		t.Fatal("the correction sent back the guest's own position")
	}
}

func TestOnlyTheHostMayChangeTheMode(t *testing.T) {
	now := time.Now()
	r, _, b := roomWithTwo(t, now)
	if err := r.setMode(b.id, &wire.ClientMsg{T: "mode", HostOnly: ptrBool(true)}, now); err != errNotAllowed {
		t.Fatalf("a guest set the mode: %v", err)
	}
	// ...and the trap this guards: a guest locking everybody out, host included.
	if r.hostOnly {
		t.Fatal("hostOnly was set by a guest")
	}
}

func TestHostSuccession(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	if r.host != a.id {
		t.Fatalf("host = %s, want the first to join", r.host)
	}
	r.leave(a, now)
	if r.host != b.id {
		t.Fatalf("host = %q after the host left, want %s", r.host, b.id)
	}
	// The point of succession: with hostOnly on, a room whose host field named
	// somebody gone is a room nobody can drive.
	if err := r.setMode(b.id, &wire.ClientMsg{T: "mode", HostOnly: ptrBool(true)}, now); err != nil {
		t.Fatalf("the new host cannot set the mode: %v", err)
	}
}

func TestRoomFull(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	for range 2 {
		if _, err := r.join(testClient(h, "x"), 2, now); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.join(testClient(h, "y"), 2, now); err != errRoomFull {
		t.Fatalf("third join returned %v, want room_full", err)
	}
}

// ---- the outbox -------------------------------------------------------------

func TestASlowMemberCostsOnlyThemselves(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	fast := testClient(h, "fast")
	slow := &client{id: wire.NewID(), hub: h, nameStr: "slow", out: make(chan []byte, 1)}
	for _, c := range []*client{fast, slow} {
		if _, err := r.join(c, 16, now); err != nil {
			t.Fatal(err)
		}
		r.setReady(c.id, true, "", "", 0, now)
	}

	// The slow member's outbox fills immediately and stays full. The room must
	// keep making progress regardless — this is the property that lets it hold
	// a plain mutex.
	for i := range 50 {
		if err := r.setTimeline(fast.id, playing(float64(i)), now); err != nil {
			t.Fatal(err)
		}
	}
	if got := r.snapshot().Position; got != 49 {
		t.Fatalf("the room ended at %v, want 49 — a slow member blocked it", got)
	}
	if _, _, dropped := h.stats(); dropped == 0 {
		t.Error("the slow member was never counted as dropped")
	}
	if len(drainOf(t, fast, "timeline")) < 50 {
		t.Error("the healthy member lost messages because of the slow one")
	}
}

// The badge that would not go away.
//
// Everything else that changes the member list is an event somebody caused, and
// broadcasts where it happens. `readyGrace` expiring is a clock reaching a
// number — and in a room with nothing playing there is not even a timeline
// change to carry the correction, so the sweeper is the only thing that can say
// so. Reported from a real session: a member sat at "loading" for as long as the
// room was looked at, and only moved when somebody flipped an unrelated switch.
func TestAMemberAgeingOutOfTheGraceIsAnnounced(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	watcher, stuck := testClient(h, "watcher"), testClient(h, "stuck")
	if _, err := r.join(watcher, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(watcher.id, true, "", "", 0, now)
	if _, err := r.join(stuck, 16, now); err != nil {
		t.Fatal(err)
	}
	// Nothing is playing: the room cannot freeze, so a broadcast tied to the
	// timeline would never happen.
	if r.snapshot().Content != nil {
		t.Fatal("this test needs an idle room")
	}
	drainOf(t, watcher, "members")

	r.tick(now.Add(readyGrace + time.Second))

	last := drainOf(t, watcher, "members")
	if len(last) == 0 {
		t.Fatal("nobody was told the room had stopped waiting")
	}
	waiting, _ := last[len(last)-1]["waiting"].([]any)
	if len(waiting) != 0 {
		t.Errorf("waiting = %v, want empty", waiting)
	}
	for _, m := range last[len(last)-1]["members"].([]any) {
		if !m.(map[string]any)["ready"].(bool) {
			t.Errorf("a member is still reported as loading: %v", m)
		}
	}
}

// ...and the other half: the sweeper must not chatter. A room where nothing has
// changed sends nothing, or every idle room broadcasts to everybody every 15
// seconds for ever.
func TestASettledRoomIsNotSweptIntoBroadcasting(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	drainOf(t, a, "members")
	for i := range 5 {
		r.tick(now.Add(time.Duration(i) * time.Second))
	}
	if got := drainOf(t, a, "members"); len(got) != 0 {
		t.Errorf("a settled room broadcast %d times", len(got))
	}
}

func ptrBool(v bool) *bool { return &v }

// The room's rules are the room's, not each viewer's — the same shape as
// `hostOnly`, and for the same reason: a room where one person's audio choice
// applies to everybody and another's does not is a room whose own members
// disagree about what it does.
func TestSharingRulesBelongToTheRoom(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	drainOf(t, b, "members")

	// The defaults are the argument for having the switches at all.
	if !r.shareAudio || r.shareSubs {
		t.Fatalf("defaults are audio %v, subs %v — want true, false", r.shareAudio, r.shareSubs)
	}

	// Only the host, exactly like handing control away.
	if err := r.setMode(b.id, &wire.ClientMsg{T: "mode", ShareSubs: ptrBool(true)}, now); err != errNotAllowed {
		t.Fatalf("a guest changed a room rule: %v", err)
	}
	if r.shareSubs {
		t.Fatal("the guest's change was applied anyway")
	}

	// One message may carry several rules, and everybody is told.
	if err := r.setMode(a.id, &wire.ClientMsg{T: "mode", ShareSubs: ptrBool(true), ShareAudio: ptrBool(false)}, now); err != nil {
		t.Fatal(err)
	}
	if r.shareAudio || !r.shareSubs {
		t.Fatalf("audio %v, subs %v after the change", r.shareAudio, r.shareSubs)
	}
	last := lastOf(t, b, "members")
	if last["shareSubs"] != true || last["shareAudio"] != false {
		t.Errorf("the room was not told: %v", last)
	}

	// A change that changes nothing says nothing — otherwise every reopening of
	// the panel would broadcast to everybody.
	drainOf(t, b, "members")
	if err := r.setMode(a.id, &wire.ClientMsg{T: "mode", ShareSubs: ptrBool(true)}, now); err != nil {
		t.Fatal(err)
	}
	if got := drainOf(t, b, "members"); len(got) != 0 {
		t.Errorf("a no-op change broadcast %d times", len(got))
	}
}

// A joiner has to learn the rules from the handshake, or they would follow the
// room's audio choice only after somebody happened to change something.
func TestTheHandshakeCarriesTheRoomRules(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	if err := r.setMode(a.id, &wire.ClientMsg{T: "mode", ShareSubs: ptrBool(true)}, now); err != nil {
		t.Fatal(err)
	}
	w, err := r.join(testClient(testHub(), "c"), 16, now)
	if err != nil {
		t.Fatal(err)
	}
	if !w.ShareAudio || !w.ShareSubs || w.HostOnly {
		t.Errorf("welcome carried audio %v subs %v hostOnly %v", w.ShareAudio, w.ShareSubs, w.HostOnly)
	}
}

// How well a member is keeping up reaches the others on its own, without their
// readiness or their reason moving — and goes when they stop saying it.
func TestTheQualityWordReachesTheOthers(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)

	r.setReady(b.id, true, "", "fair-net", 0, now)
	if got := memberField(t, a, b.id, "link"); got != "fair-net" {
		t.Fatalf("link = %q, want %q", got, "fair-net")
	}

	drainOf(t, a, "members")
	r.setReady(b.id, true, "", "good", 0, now)
	if got := memberField(t, a, b.id, "link"); got != "good" {
		t.Fatalf("link = %q, want %q", got, "good")
	}

	r.setReady(b.id, true, "", "", 0, now)
	if got := memberField(t, a, b.id, "link"); got != "" {
		t.Fatalf("link = %q after it was cleared, want it gone", got)
	}
}

// A string field `id` carries in the newest `members` message `c` received.
func memberField(t *testing.T, c *client, id, field string) string {
	t.Helper()
	members, _ := lastOf(t, c, "members")["members"].([]any)
	for _, m := range members {
		row, _ := m.(map[string]any)
		if row["id"] == id {
			v, _ := row[field].(string)
			return v
		}
	}
	t.Fatalf("%s is not in the member list", id)
	return ""
}

// ---- readiness by progress, the host's "keep waiting", host transfer --------

// The member's flag as the newest `members` message `c` received has it.
func memberFlag(t *testing.T, c *client, id, field string) bool {
	t.Helper()
	members, _ := lastOf(t, c, "members")["members"].([]any)
	for _, m := range members {
		row, _ := m.(map[string]any)
		if row["id"] == id {
			v, _ := row[field].(bool)
			return v
		}
	}
	t.Fatalf("%s is not in the member list", id)
	return false
}

// A guest whose torrent is still finding peers outlived a grace counted from
// the join: the player's own resolve timeout is twice as long, so they were
// dropped from the wait while doing nothing wrong. Progress restarts it.
func TestProgressKeepsTheRoomWaiting(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "no-peers", "", 0, now)

	// A new reason forty seconds in restarts the clock…
	t1 := now.Add(40 * time.Second)
	r.setReady(c.id, false, "downloading", "", 0, t1)
	// …and a growing counter forty seconds after that restarts it again.
	t2 := t1.Add(40 * time.Second)
	r.setReady(c.id, false, "downloading", "", 1000, t2)
	r.tick(t2.Add(40 * time.Second))
	if !r.snapshot().Paused {
		t.Fatal("the room stopped waiting for a member who was still getting somewhere")
	}

	// The same counter again is not progress.
	t3 := t2.Add(30 * time.Second)
	r.setReady(c.id, false, "downloading", "", 1000, t3)
	r.tick(t2.Add(readyGrace + time.Second))
	if r.snapshot().Paused {
		t.Fatal("a counter that did not grow kept the room waiting")
	}
	if !memberFlag(t, a, c.id, "late") {
		t.Fatal("the others were not told the room is playing without them")
	}
}

// A report without a counter keeps the last one: `100`, nothing, `100` is
// not growth.
func TestAnOmittedCounterKeepsTheBaseline(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "downloading", "", 100, now)
	r.setReady(c.id, false, "downloading", "", 0, now.Add(20*time.Second))
	r.setReady(c.id, false, "downloading", "", 100, now.Add(40*time.Second))
	r.tick(now.Add(readyGrace + time.Second))
	if r.snapshot().Paused {
		t.Fatal("a counter that came back to the same number kept the room waiting")
	}
}

// A new phase counts from zero again. Its first, smaller counter is progress:
// compared with the old phase's larger one it would renew nothing, and a phase
// that began just before the grace ran out would be let go while moving.
func TestASmallerCounterIsANewPhase(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "downloading", "", 5000, now)
	t1 := now.Add(readyGrace - time.Second)
	r.setReady(c.id, false, "downloading", "", 3, t1)
	r.tick(t1.Add(30 * time.Second))
	if !r.snapshot().Paused {
		t.Fatal("a new phase's first counter did not renew the grace")
	}
	r.tick(t1.Add(readyGrace + time.Second))
	if r.snapshot().Paused {
		t.Fatal("a member who stopped moving was waited for past the grace")
	}
}

// Once the room has gone on without somebody, their progress does not stop it
// again: a slow download would otherwise freeze and release the room every
// time a few more bytes arrived.
func TestProgressAfterTheGraceDoesNotRefreezeTheRoom(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "slow", "", 10, now)
	late := now.Add(readyGrace + time.Second)
	r.tick(late)
	if r.snapshot().Paused {
		t.Fatal("not released after the grace")
	}
	r.setReady(c.id, false, "buffering", "", 5000, late.Add(time.Second))
	if r.snapshot().Paused {
		t.Fatal("a late member's progress froze the room again")
	}

	// Becoming ready clears `late`.
	drainOf(t, a, "members")
	r.setReady(c.id, true, "", "", 0, late.Add(2*time.Second))
	if memberFlag(t, a, c.id, "late") {
		t.Fatal("still late after reporting ready")
	}
}

func TestTheHostCanKeepWaiting(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "no-peers", "", 0, now)
	late := now.Add(readyGrace + time.Second)
	r.tick(late)
	if r.snapshot().Paused {
		t.Fatal("not released after the grace")
	}

	if err := r.keepWaiting(b.id, c.id, late); err != errNotAllowed {
		t.Fatalf("a guest kept the room waiting: err = %v", err)
	}
	if err := r.keepWaiting(a.id, c.id, late); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("the host asked to wait and the room played on")
	}
	if memberFlag(t, b, c.id, "late") {
		t.Fatal("still marked late after the host chose to wait")
	}
	// A member who is not holding anything up is a no-op, not an error.
	if err := r.keepWaiting(a.id, b.id, late); err != nil {
		t.Fatalf("waiting for a ready member: %v", err)
	}
}

func TestTheHostCanHandTheRoleOver(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)

	if err := r.transferHost(b.id, b.id, now); err != errNotAllowed {
		t.Fatalf("a guest made themselves host: err = %v", err)
	}
	if err := r.transferHost(a.id, b.id, now); err != nil {
		t.Fatal(err)
	}
	if r.host != b.id {
		t.Fatalf("host = %s, want %s", r.host, b.id)
	}
	if got := lastOf(t, a, "members")["host"]; got != b.id {
		t.Fatalf("broadcast host = %v, want %s", got, b.id)
	}
	// The old host is a guest now, and a host-only room treats them as one.
	if err := r.setMode(a.id, &wire.ClientMsg{T: "mode", HostOnly: ptr(true)}, now); err != errNotAllowed {
		t.Fatalf("the former host still changes the rules: err = %v", err)
	}
	// Naming somebody who already left changes nothing.
	if err := r.transferHost(b.id, "mgone", now); err != nil || r.host != b.id {
		t.Fatalf("transfer to a departed member: err = %v, host = %s", err, r.host)
	}
}

func TestMembersCarryTheirPlayer(t *testing.T) {
	now := time.Now()
	h := testHub()
	r := newRoom("ABC123", now)
	a := testClient(h, "a")
	a.app, a.caps = "fp1/1.0.0", []string{"torrent", "url"}
	w, err := r.join(a, 16, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Caps) == 0 {
		t.Fatal("welcome did not announce what the relay understands")
	}
	if w.Members[0].App != "fp1/1.0.0" || len(w.Members[0].Caps) != 2 {
		t.Fatalf("member = %+v", w.Members[0])
	}
}

// Progress is the member's own number, so it may extend one wait but not for
// ever: past `readyHoldMax` the room goes on, and only the host brings it back.
func TestProgressCannotHoldTheRoomForever(t *testing.T) {
	now := time.Now()
	r, a, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	// Renewing every 30 s and once more a second before the ceiling: the wait
	// must end at the ceiling itself, not one grace after the last renewal it
	// accepted.
	i := 1
	for at := now.Add(30 * time.Second); at.Sub(now) < readyHoldMax; at = at.Add(30 * time.Second) {
		r.setReady(c.id, false, "slow", "", float64(i), at)
		r.tick(at)
		i++
	}
	r.setReady(c.id, false, "slow", "", float64(i), now.Add(readyHoldMax-time.Second))
	r.tick(now.Add(readyHoldMax - time.Second))
	if !r.snapshot().Paused {
		t.Fatal("the room went on before the ceiling")
	}
	at := now.Add(readyHoldMax + time.Millisecond)
	r.tick(at)
	if r.snapshot().Paused {
		t.Fatal("a growing counter held the room past the ceiling")
	}
	if err := r.keepWaiting(a.id, c.id, at.Add(readyGrace+time.Second)); err != nil {
		t.Fatal(err)
	}
	if !r.snapshot().Paused {
		t.Fatal("the host's wait did not bring the room back to waiting")
	}
}

// A report read off the clock just before the sweeper let its member go, and
// applied just after, must not restart the grace: the room had already gone on.
func TestALateArrivingReportDoesNotRefreezeTheRoom(t *testing.T) {
	now := time.Now()
	r, _, _ := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	r.setReady(c.id, false, "slow", "", 1, now)
	r.tick(now.Add(readyGrace + time.Millisecond))
	if r.snapshot().Paused {
		t.Fatal("not released after the grace")
	}
	// Stamped before the release, processed after it.
	r.setReady(c.id, false, "slow", "", 2, now.Add(readyGrace-time.Millisecond))
	r.tick(now.Add(readyGrace + 2*time.Millisecond))
	if r.snapshot().Paused {
		t.Fatal("a report stamped before the release froze the room again")
	}
}

// A role handed over comes back to whoever handed it if the new host leaves,
// rather than going down the join order to somebody else.
func TestAHandedRoleReturnsWhenTheNewHostLeaves(t *testing.T) {
	now := time.Now()
	r, a, b := roomWithTwo(t, now)
	c := testClient(testHub(), "c")
	if _, err := r.join(c, 16, now); err != nil {
		t.Fatal(err)
	}
	if err := r.transferHost(a.id, b.id, now); err != nil {
		t.Fatal(err)
	}
	if err := r.transferHost(b.id, c.id, now); err != nil {
		t.Fatal(err)
	}
	r.leave(c, now)
	if r.host != b.id {
		t.Fatalf("host = %s, want %s (who handed it over)", r.host, b.id)
	}
}
