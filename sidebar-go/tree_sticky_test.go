package main

import (
	"testing"
)

// A clear_done that lands while loadTree is mid-pass must survive the write
// back: the pass persists its own edits, not the snapshot it started from.
func TestPersistStickyTimestampsKeepsConcurrentClear(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	withSharedStateLock(func() {
		s := readSharedState()
		s.DonePanes = map[string]int64{"%5": 111, "%6": 222}
		writeSharedState(s)
	})

	// loadTree started with both panes done...
	d := newStickyDelta()
	// ...and this pass only marked %7 done.
	d.set(d.done, "%7", 333)

	// Meanwhile the focus hook cleared %5.
	withSharedStateLock(func() {
		s := readSharedState()
		delete(s.DonePanes, "%5")
		writeSharedState(s)
	})

	persistStickyTimestamps(d)

	got := readSharedState().DonePanes
	if _, ok := got["%5"]; ok {
		t.Errorf("cleared pane %%5 came back: %v", got)
	}
	if got["%6"] != 222 {
		t.Errorf("untouched pane %%6 lost: %v", got)
	}
	if got["%7"] != 333 {
		t.Errorf("this pass's own edit missing: %v", got)
	}
}

func TestPersistStickyTimestampsDeletesAndSkipsEmpty(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	withSharedStateLock(func() {
		s := readSharedState()
		s.DonePanes = map[string]int64{"%1": 1}
		s.RunningPanes = map[string]int64{"%2": 2}
		writeSharedState(s)
	})

	empty := newStickyDelta()
	if !empty.empty() {
		t.Fatal("fresh delta should be empty")
	}
	persistStickyTimestamps(empty)
	if got := readSharedState().DonePanes["%1"]; got != 1 {
		t.Errorf("empty delta changed state: %v", got)
	}

	d := newStickyDelta()
	d.del(d.done, "%1")
	d.del(d.running, "%2")
	persistStickyTimestamps(d)

	s := readSharedState()
	if _, ok := s.DonePanes["%1"]; ok {
		t.Errorf("done pane not deleted: %v", s.DonePanes)
	}
	if _, ok := s.RunningPanes["%2"]; ok {
		t.Errorf("running pane not deleted: %v", s.RunningPanes)
	}
}

// set then del (and the reverse) on the same pane must not leave both edits.
func TestStickyDeltaLastEditWins(t *testing.T) {
	d := newStickyDelta()
	d.set(d.done, "%1", 10)
	d.del(d.done, "%1")
	if _, ok := d.done.set["%1"]; ok {
		t.Error("del did not drop the pending set")
	}

	d.set(d.done, "%1", 20)
	if d.done.del["%1"] {
		t.Error("set did not drop the pending del")
	}
	m, changed := d.done.apply(nil)
	if !changed || m["%1"] != 20 {
		t.Errorf("apply on a nil map: %v changed=%v", m, changed)
	}
}

func TestStickyDeltaDropDeadRemovesOnlyGonePanes(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	withSharedStateLock(func() {
		s := readSharedState()
		s.DonePanes = map[string]int64{"%1": 1, "%9": 9}
		s.AskedPanes = map[string]int64{"%9": 9}
		s.RunningPanes = map[string]int64{"%2": 2, "%8": 8}
		writeSharedState(s)
	})

	s := readSharedState()
	d := newStickyDelta()
	d.dropDead(map[string]bool{"%1": true, "%2": true}, s.DonePanes, s.AskedPanes, s.RunningPanes)

	if _, ok := s.DonePanes["%9"]; ok {
		t.Errorf("dead pane left in snapshot: %v", s.DonePanes)
	}
	persistStickyTimestamps(d)

	got := readSharedState()
	if len(got.DonePanes) != 1 || got.DonePanes["%1"] != 1 {
		t.Errorf("done = %v, want only live %%1", got.DonePanes)
	}
	if len(got.AskedPanes) != 0 {
		t.Errorf("asked = %v, want empty", got.AskedPanes)
	}
	if len(got.RunningPanes) != 1 || got.RunningPanes["%2"] != 2 {
		t.Errorf("running = %v, want only live %%2", got.RunningPanes)
	}
}

func TestTurnEndedIncludesWaitingOnAShell(t *testing.T) {
	cases := []struct {
		prev, status string
		want         bool
	}{
		{"running", "", true},
		{"running", "waiting", true},
		{"waiting", "", false},
		{"running", "running", false},
		{"running", "needs-input", false},
		{"", "waiting", false},
	}
	for _, c := range cases {
		if got := turnEnded(c.prev, c.status); got != c.want {
			t.Errorf("turnEnded(%q, %q) = %v, want %v", c.prev, c.status, got, c.want)
		}
	}
}
