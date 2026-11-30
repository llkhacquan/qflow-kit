package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeAtomic(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	tmp := path + ".tmp123"
	if err := os.WriteFile(tmp, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
}

func memberBody(role, group string, v int) string {
	return `{"rev":1,"v":` + string(rune('0'+v)) + `,"role":"` + role + `","group":"` + group + `","since":1}`
}

func groupBody(leader string, v int) string {
	return `{"rev":1,"v":` + string(rune('0'+v)) + `,"leader_sid":"` + leader + `","since":1,"via":"lead"}`
}

func TestLoadRoles(t *testing.T) {
	dir := t.TempDir()
	m := filepath.Join(dir, "members")
	g := filepath.Join(dir, "groups")
	writeAtomic(t, filepath.Join(g, "qflow.json"), groupBody("A", 1))
	writeAtomic(t, filepath.Join(m, "A.json"), memberBody("leader", "qflow", 1))
	writeAtomic(t, filepath.Join(m, "B.json"), memberBody("follower", "qflow", 1))
	writeAtomic(t, filepath.Join(m, "C.json"), memberBody("leader", "qflow", 1))
	writeAtomic(t, filepath.Join(m, "E.json"), memberBody("follower", "qflow", 2))
	writeAtomic(t, filepath.Join(m, "F.json"), "{not json")
	writeAtomic(t, filepath.Join(m, "G.lock"), "")
	writeAtomic(t, filepath.Join(m, "H.json.tmp9"), memberBody("follower", "qflow", 1))
	writeAtomic(t, filepath.Join(g, "other.json"), groupBody("D", 1))
	writeAtomic(t, filepath.Join(g, "bad.json"), groupBody("Z", 2))

	roles := loadRoles(dir)
	tests := []struct {
		sid, role, group string
	}{
		{"A", "leader", "qflow"},
		{"B", "follower", "qflow"},
		{"C", "", ""},
		{"D", "leader", "other"},
		{"E", "", ""},
		{"F", "", ""},
		{"G", "", ""},
		{"H", "", ""},
		{"Z", "", ""},
	}
	for _, tc := range tests {
		e := roles[tc.sid]
		if e.role != tc.role || e.group != tc.group {
			t.Errorf("%s: got %+v want %s/%s", tc.sid, e, tc.role, tc.group)
		}
	}
}

func TestLoadRolesMissingDir(t *testing.T) {
	if got := loadRoles(filepath.Join(t.TempDir(), "nope")); len(got) != 0 {
		t.Fatalf("want empty, got %v", got)
	}
}

func waitRole(t *testing.T, rw *RoleWatcher, notify <-chan struct{}, sid, want string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		if role, _ := rw.ForSession(sid); role == want {
			return
		}
		select {
		case <-notify:
		case <-deadline:
			t.Fatalf("session %s never became %q", sid, want)
		}
	}
}

func TestRoleWatcherNotifiesOnWrite(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qrole")
	writeAtomic(t, filepath.Join(dir, "members", "A.json"), memberBody("follower", "qflow", 1))
	if err := os.MkdirAll(filepath.Join(dir, "groups"), 0o755); err != nil {
		t.Fatal(err)
	}
	notify := make(chan struct{}, 1)
	rw, err := newRoleWatcherDir(dir, notify)
	if err != nil {
		t.Fatal(err)
	}
	defer rw.Stop()
	if role, group := rw.ForSession("A"); role != "follower" || group != "qflow" {
		t.Fatalf("initial: %s/%s", role, group)
	}
	writeAtomic(t, filepath.Join(dir, "members", "B.json"), memberBody("follower", "qflow", 1))
	waitRole(t, rw, notify, "B", "follower")
}

func TestRoleWatcherDirCreatedLater(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "qrole")
	notify := make(chan struct{}, 1)
	rw, err := newRoleWatcherDir(dir, notify)
	if err != nil {
		t.Fatal(err)
	}
	defer rw.Stop()
	if _, err := os.Stat(dir); err == nil {
		t.Fatal("watcher created the qrole dir")
	}
	writeAtomic(t, filepath.Join(dir, "groups", "qflow.json"), groupBody("L", 1))
	waitRole(t, rw, notify, "L", "leader")
	writeAtomic(t, filepath.Join(dir, "members", "F.json"), memberBody("follower", "qflow", 1))
	waitRole(t, rw, notify, "F", "follower")
}

func TestAddRollupRows(t *testing.T) {
	card := func(pane string) []Row {
		return []Row{
			{Kind: kindBorderTop},
			{Kind: kindIntent, PaneID: pane},
			{Kind: kindLocation, PaneID: pane},
			{Kind: kindBorderBot},
		}
	}
	roles := map[string]PaneRole{
		"%1": {Role: "leader", Group: "g"},
		"%2": {Role: "follower", Group: "g"},
		"%3": {Role: "follower", Group: "g"},
		"%4": {Role: "leader", Group: "solo"},
		"%5": {Role: "leader", Group: "g"},
	}
	roleOf := func(p string) (string, string) { return roles[p].Role, roles[p].Group }
	count := func(rows []Row) int {
		n := 0
		for _, r := range rows {
			if r.Kind == kindRollup {
				n++
			}
		}
		return n
	}

	cases := []struct {
		name  string
		panes []string
		want  int
	}{
		{"leader alone", []string{"%1"}, 0},
		{"one follower", []string{"%1", "%2"}, 1},
		{"two followers", []string{"%1", "%2", "%3"}, 1},
		{"follower listed before leader", []string{"%2", "%1"}, 1},
		{"leader of other group has no followers", []string{"%4", "%2"}, 0},
		{"non-leader gets none", []string{"%2", "%3"}, 0},
		{"two leaders same group", []string{"%1", "%5", "%2"}, 2},
	}
	for _, c := range cases {
		var rows []Row
		for _, p := range c.panes {
			rows = append(rows, card(p)...)
		}
		got := addRollupRows(rows, roleOf)
		if n := count(got); n != c.want {
			t.Errorf("%s: %d rollup rows, want %d", c.name, n, c.want)
		}
		if c.want == 0 && len(got) != len(rows) {
			t.Errorf("%s: rows changed", c.name)
		}
		for i, r := range got {
			if r.Kind != kindRollup {
				continue
			}
			if got[i+1].Kind != kindBorderBot || got[i-1].PaneID != r.PaneID {
				t.Errorf("%s: rollup at %d not last row before its border", c.name, i)
			}
			if role, _ := roleOf(r.PaneID); role != "leader" {
				t.Errorf("%s: rollup on non-leader %s", c.name, r.PaneID)
			}
		}
	}
}

func TestRollupsFor(t *testing.T) {
	intent := func(pane, status string, asking bool, openQ int) Row {
		return Row{Kind: kindIntent, PaneID: pane, Status: status, Asking: asking, OpenQ: openQ}
	}
	rows := []Row{
		{Kind: kindBorderTop},
		intent("%1", "", false, 2),
		{Kind: kindRollup, PaneID: "%1"},
		intent("%2", "done", true, 5),
		intent("%3", "running", true, 0),
		intent("%4", "running", false, 0),
		intent("%5", "waiting", false, 0),
		intent("%6", "done", false, 0),
		intent("%7", "running", false, 0),
		intent("%8", "", false, 0),
	}
	roles := map[string]PaneRole{
		"%1": {"leader", "g"},
		"%2": {"follower", "g"},
		"%3": {"follower", "g"},
		"%4": {"follower", "g"},
		"%5": {"follower", "g"},
		"%6": {"follower", "g"},
		"%7": {"follower", "other"},
		"%8": {"leader", "solo"},
	}
	m := rollupsFor(rows, roles)
	want := Rollup{Followers: 5, Asking: 2, Working: 1, Waiting: 1, Idle: 1, Open: 2}
	if m["%1"] != want {
		t.Errorf("leader rollup = %+v, want %+v", m["%1"], want)
	}
	if _, ok := m["%8"]; ok {
		t.Error("a leader with no follower got a rollup")
	}
	if len(m) != 1 {
		t.Errorf("rollups = %v, want only the leader of g", m)
	}
}

func TestRollupsForCountsAFollowerWithNoRowsAsIdle(t *testing.T) {
	roles := map[string]PaneRole{"%1": {"leader", "g"}, "%2": {"follower", "g"}}
	m := rollupsFor([]Row{{Kind: kindIntent, PaneID: "%1"}}, roles)
	if want := (Rollup{Followers: 1, Idle: 1}); m["%1"] != want {
		t.Errorf("rollup = %+v, want %+v", m["%1"], want)
	}
}

func TestPaneCountsDedupeRowsOfTheSamePane(t *testing.T) {
	rows := []Row{
		{Kind: kindRollup, PaneID: "%1"},
		{Kind: kindIntent, PaneID: "%1", Status: "running"},
		{Kind: kindIntent, PaneID: "%2", Status: "idle"},
		{Kind: kindIntent, PaneID: "%3", Status: "running"},
		{Kind: kindIntent, Status: "running"},
	}
	if busy, total := paneCounts(rows); busy != 2 || total != 3 {
		t.Errorf("paneCounts = %d/%d, want 2/3", busy, total)
	}
}

func TestFollowersUnderLeaders(t *testing.T) {
	roles := map[string]PaneRole{
		"%L": {Role: "leader", Group: "g"},
		"%a": {Role: "follower", Group: "g"},
		"%b": {Role: "follower", Group: "g"},
		"%o": {Role: "follower", Group: "orphan"},
		"%M": {Role: "leader", Group: "h"},
		"%m": {Role: "follower", Group: "h"},
	}
	roleOf := func(p string) (string, string) { return roles[p].Role, roles[p].Group }
	pane := func(id, win string) RawPane { return RawPane{PaneID: id, WindowID: win} }

	cases := []struct {
		name  string
		panes []RawPane
		want  string
	}{
		{"stranger between followers", []RawPane{pane("%L", "@1"), pane("%a", "@2"), pane("%x", "@3"), pane("%b", "@4")}, "%L %a %b %x"},
		{"follower before its leader", []RawPane{pane("%a", "@2"), pane("%x", "@3"), pane("%L", "@1")}, "%x %L %a"},
		{"after the leader's last pane", []RawPane{pane("%L", "@1"), pane("%y", "@1"), pane("%x", "@3"), pane("%a", "@2")}, "%L %y %a %x"},
		{"follower in the leader's window stays", []RawPane{pane("%a", "@1"), pane("%L", "@1"), pane("%x", "@3")}, "%a %L %x"},
		{"follower with no leader pane stays", []RawPane{pane("%L", "@1"), pane("%x", "@3"), pane("%o", "@5")}, "%L %x %o"},
		{"leader window listed twice (linked)", []RawPane{pane("%L", "@1"), pane("%x", "@3"), pane("%L", "@1"), pane("%a", "@2")}, "%L %a %x %L"},
		{"two groups", []RawPane{pane("%m", "@6"), pane("%L", "@1"), pane("%M", "@5"), pane("%a", "@2")}, "%L %a %M %m"},
	}
	for _, c := range cases {
		var ids []string
		for _, p := range followersUnderLeaders(c.panes, roleOf) {
			ids = append(ids, p.PaneID)
		}
		if got := strings.Join(ids, " "); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
