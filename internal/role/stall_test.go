package role

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStallWatchStep(t *testing.T) {
	dead := map[string]string{"a": "a dead"}
	none := map[string]string{}
	for _, tc := range []struct {
		name  string
		scans []map[string]string
		want  []string
	}{
		{"new stall needs two scans", []map[string]string{none, dead, dead}, []string{"", "", "a dead"}},
		{"one-scan gap is ignored", []map[string]string{none, dead, none, none}, []string{"", "", "", ""}},
		{"stall at start is old news", []map[string]string{dead, dead, dead}, []string{"", "", ""}},
		{"old stall clears then comes back", []map[string]string{dead, none, dead, dead}, []string{"", "", "", "a dead"}},
		{"old stall changes kind", []map[string]string{dead, {"a": "a waits"}, {"a": "a waits"}}, []string{"", "", "a waits"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var w stallWatch
			for i, m := range tc.scans {
				if got := w.step(m); got != tc.want[i] {
					t.Fatalf("scan %d: got %q, want %q", i, got, tc.want[i])
				}
			}
		})
	}
}

func writeStatus(t *testing.T, s Store, sid, status string, at time.Time) {
	t.Helper()
	pid := os.Getppid()
	start, err := ProcStart(pid)
	if err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"pid":%d,"sessionId":%q,"procStart":%q,"updatedAt":2,"name":"live-name","status":%q,"statusUpdatedAt":%d}`,
		pid, sid, start, status, at.UnixMilli())
	if err := os.WriteFile(filepath.Join(s.Home, ".claude", "sessions", fmt.Sprintf("%d.json", pid)), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestStalls(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name   string
		status string
		since  time.Duration
		want   string
	}{
		{"busy", "busy", time.Hour, ""},
		{"dialog under limit", "waiting", 9 * time.Minute, ""},
		{"dialog over limit", "waiting", 11 * time.Minute, "follower t1 waits on a dialog"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
			WriteMember(e.s.MemberPath("fdead"), 0, &Member{V: 1, Role: "follower", Group: "g", Since: 1})
			WriteMember(e.s.MemberPath("fother"), 0, &Member{V: 1, Role: "follower", Group: "h", Since: 1})
			writeStatus(t, e.s, "flive", tc.status, now.Add(-tc.since))
			c := &cmd{s: e.s, out: &strings.Builder{}, errOut: &strings.Builder{}, getenv: func(string) string { return "" }}
			got := c.stalls("g", 10*time.Minute, 15*time.Minute, now, nil)
			if got["flive"] != tc.want {
				t.Fatalf("flive: got %q, want %q", got["flive"], tc.want)
			}
			if got["fdead"] != "follower fdead has no live claude" {
				t.Fatalf("fdead: got %q", got["fdead"])
			}
			if _, ok := got["fother"]; ok {
				t.Fatal("follower of another group reported")
			}
		})
	}
}

func writeBoard(t *testing.T, s Store, sid, items string) {
	t.Helper()
	dir := filepath.Join(s.Home, ".local", "state", "qboard")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, sid+".json"), []byte(`{"items":[`+items+`]}`), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestStallsOpenBoardQuestion(t *testing.T) {
	now := time.Now()
	q := func(id, status string, ago time.Duration) string {
		return fmt.Sprintf(`{"kind":"q","id":%q,"status":%q,"at":%q}`, id, status, now.Add(-ago).UTC().Format(time.RFC3339Nano))
	}
	for _, tc := range []struct {
		name  string
		items string
		want  string
	}{
		{"no board", "", ""},
		{"open under limit", q("Q3", "open", 14*time.Minute), ""},
		{"answered long ago", q("Q3", "answered", time.Hour), ""},
		{"at limit", q("Q3", "open", 15*time.Minute), "follower t1 asks on its board"},
		{"old answered, new open", q("Q2", "answered", time.Hour) + "," + q("Q3", "open", 5*time.Minute), ""},
		{"no at skipped", `{"id":"Q1","status":"open"},` + q("Q3", "open", 20*time.Minute), "follower t1 asks on its board"},
		{"no at only", `{"id":"Q1","status":"open"}`, ""},
		{"bad at skipped", `{"id":"Q1","status":"open","at":"x"}`, ""},
		{"parked only", fmt.Sprintf(`{"id":"Q3","status":"open","at":%q,"later":{"at":%q}}`, now.Add(-time.Hour).UTC().Format(time.RFC3339Nano), now.Add(-30*time.Minute).UTC().Format(time.RFC3339Nano)), ""},
		{"parked and old open", fmt.Sprintf(`{"id":"Q2","status":"open","at":%q,"later":{"at":"x"}},`, now.Add(-3*time.Hour).UTC().Format(time.RFC3339Nano)) + q("Q3", "open", 20*time.Minute), "follower t1 asks on its board"},
		{"dialog wins", q("Q3", "open", time.Hour), "follower t1 waits on a dialog"},
		{"reopened late", fmt.Sprintf(`{"id":"Q3","status":"open","at":%q,"reopenedAt":%q}`, now.Add(-time.Hour).UTC().Format(time.RFC3339Nano), now.Add(-5*time.Minute).UTC().Format(time.RFC3339Nano)), ""},
		{"reopened long ago", fmt.Sprintf(`{"id":"Q3","status":"open","at":%q,"reopenedAt":%q}`, now.Add(-2*time.Hour).UTC().Format(time.RFC3339Nano), now.Add(-time.Hour).UTC().Format(time.RFC3339Nano)), "follower t1 asks on its board"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
			status := "idle"
			if tc.name == "dialog wins" {
				status = "waiting"
			}
			writeStatus(t, e.s, "flive", status, now.Add(-time.Hour))
			if tc.items != "" {
				writeBoard(t, e.s, "flive", tc.items)
			}
			c := &cmd{s: e.s, out: &strings.Builder{}, errOut: &strings.Builder{}, getenv: func(string) string { return "" }}
			if got := c.stalls("g", 10*time.Minute, 15*time.Minute, now, nil)["flive"]; got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestStallsMalformedBoardKeepsPrevBoardVerdict(t *testing.T) {
	e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	writeStatus(t, e.s, "flive", "idle", time.Now())
	dir := filepath.Join(e.s.Home, ".local", "state", "qboard")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "flive.json"), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, prev, want string
	}{
		{"no prev", "", ""},
		{"prev board verdict", "follower t1 asks on its board", "follower t1 asks on its board"},
		{"prev other verdict", "follower t1 has no live claude", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			errOut := &strings.Builder{}
			c := &cmd{s: e.s, out: &strings.Builder{}, errOut: errOut, getenv: func(string) string { return "" }}
			if got := c.stalls("g", 10*time.Minute, 15*time.Minute, time.Now(), map[string]string{"flive": tc.prev})["flive"]; got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
			if !strings.Contains(errOut.String(), "stall-wait: board of t1:") {
				t.Fatalf("errOut %q", errOut.String())
			}
		})
	}
}

func TestStallWaitTornBoardReadDoesNotRefire(t *testing.T) {
	e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	writeStatus(t, e.s, "flive", "idle", time.Now())
	open := fmt.Sprintf(`{"id":"Q3","status":"open","at":%q}`, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano))
	writeBoard(t, e.s, "flive", open)
	c := &cmd{s: e.s, out: &strings.Builder{}, errOut: &strings.Builder{}, getenv: func(string) string { return "" }}
	path := filepath.Join(e.s.Home, ".local", "state", "qboard", "flive.json")
	var w stallWatch
	for i, torn := range []bool{false, true, false, false} {
		if torn {
			if err := os.WriteFile(path, []byte(`{"items":[{"id":"Q3","sta`), 0o644); err != nil {
				t.Fatal(err)
			}
		} else {
			writeBoard(t, e.s, "flive", open)
		}
		if why := w.step(c.stalls("g", 10*time.Minute, 15*time.Minute, time.Now(), w.prev)); why != "" {
			t.Fatalf("scan %d: got %q", i, why)
		}
	}
}

func TestStallWaitAskFlag(t *testing.T) {
	e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	writeStatus(t, e.s, "flive", "idle", time.Now())
	go func() {
		time.Sleep(30 * time.Millisecond)
		writeBoard(t, e.s, "flive", fmt.Sprintf(`{"id":"Q3","status":"open","at":%q}`, time.Now().Add(-5*time.Minute).UTC().Format(time.RFC3339Nano)))
	}()
	code, out, msg := e.run("stall-wait", "--every", "10ms", "--ask", "1m", "--max", "2s")
	if code != 0 || out != "stall: follower t1 asks on its board\n" {
		t.Fatalf("exit %d out %q err %q", code, out, msg)
	}
}

func TestStallWaitMaxReached(t *testing.T) {
	e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	code, out, msg := e.run("stall-wait", "--max", "0s")
	if code != 0 || out != "no stall in 0s\n" {
		t.Fatalf("exit %d out %q err %q", code, out, msg)
	}
}

func TestStallWaitNeedsLeader(t *testing.T) {
	e := roleEnv{t, tempStore(t), "f1"}
	e.run("follow", "g")
	if code, _, _ := e.run("stall-wait", "--max", "0s"); code != 1 {
		t.Fatalf("exit %d, want 1", code)
	}
}
