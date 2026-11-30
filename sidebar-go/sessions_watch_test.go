package main

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"qflow/internal/ckcontext"
)

// deadPid returns a pid that is (almost certainly) not alive. Very high pids
// are not assigned on macOS/Linux in practice.
const deadPid = 2000000000

func writeSessionFile(t *testing.T, dir string, pid int, sid, status string) {
	t.Helper()
	body := `{"pid":` + strconv.Itoa(pid) + `,"sessionId":"` + sid +
		`","status":"` + status + `","version":"2.1.207"}`
	if err := os.WriteFile(filepath.Join(dir, strconv.Itoa(pid)+".json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestReadSessionEntry(t *testing.T) {
	dir := t.TempDir()
	writeSessionFile(t, dir, 4242, "sess-abc", "busy")
	e := ckcontext.ReadSessionEntry(filepath.Join(dir, "4242.json"))
	if e == nil {
		t.Fatal("ReadSessionEntry returned nil for valid file")
	}
	if e.SessionID != "sess-abc" || e.Status != "busy" || e.Pid != 4242 {
		t.Fatalf("parsed wrong: %+v", e)
	}

	// Malformed JSON -> nil.
	bad := filepath.Join(dir, "1.json")
	os.WriteFile(bad, []byte("{not json"), 0o644)
	if ckcontext.ReadSessionEntry(bad) != nil {
		t.Error("expected nil for malformed JSON")
	}

	// Missing sessionId -> nil.
	nosid := filepath.Join(dir, "2.json")
	os.WriteFile(nosid, []byte(`{"pid":2,"status":"busy"}`), 0o644)
	if ckcontext.ReadSessionEntry(nosid) != nil {
		t.Error("expected nil when sessionId empty")
	}
}

func TestSessionRegistryFileHelpers(t *testing.T) {
	cases := []struct {
		name  string
		isReg bool
		pid   int
	}{
		{"12345.json", true, 12345},
		{"1.json", true, 1},
		{"notes-abc.json", false, 0},
		{"12345.txt", false, 0},
		{".json", false, 0},
	}
	for _, tt := range cases {
		if got := ckcontext.IsSessionRegistryFile(tt.name); got != tt.isReg {
			t.Errorf("IsSessionRegistryFile(%q)=%v want %v", tt.name, got, tt.isReg)
		}
		if got := ckcontext.SessionRegistryPid(tt.name); got != tt.pid {
			t.Errorf("SessionRegistryPid(%q)=%d want %d", tt.name, got, tt.pid)
		}
	}
}

func TestPidAlive(t *testing.T) {
	if !ckcontext.PidAlive(os.Getpid()) {
		t.Error("PidAlive(self) should be true")
	}
	if ckcontext.PidAlive(deadPid) {
		t.Error("PidAlive(dead) should be false")
	}
}

// newTestRegistry builds a watcher directly (no fsnotify) and runs loadAll so
// we exercise the dead-pid prune + join logic without spawning goroutines.
func newTestRegistry(t *testing.T, dir string) *SessionRegistryWatcher {
	t.Helper()
	rw := &SessionRegistryWatcher{
		bySession: make(map[string]*ckcontext.SessionEntry),
		byPid:     make(map[int]string),
		dir:       dir,
	}
	rw.loadAll()
	return rw
}

func TestLoadAllPrunesDeadPid(t *testing.T) {
	dir := t.TempDir()
	writeSessionFile(t, dir, os.Getpid(), "sess-live", "busy") // alive
	writeSessionFile(t, dir, deadPid, "sess-dead", "busy")      // stale (EDR-killed)
	// Non-registry file must be ignored.
	os.WriteFile(filepath.Join(dir, "notes-x.json"), []byte(`{"paneId":"%1"}`), 0o644)

	rw := newTestRegistry(t, dir)

	if e := rw.BySession("sess-live"); e == nil {
		t.Error("live session should load")
	}
	if e := rw.BySession("sess-dead"); e != nil {
		t.Error("dead-pid session should be pruned")
	}
}

func TestBySessionJoin(t *testing.T) {
	dir := t.TempDir()
	writeSessionFile(t, dir, os.Getpid(), "sess-join", "idle")
	rw := newTestRegistry(t, dir)
	e := rw.BySession("sess-join")
	if e == nil || e.Status != "idle" {
		t.Fatalf("BySession join failed: %+v", e)
	}
	if rw.BySession("") != nil || rw.BySession("nope") != nil {
		t.Error("BySession should be nil for empty/unknown id")
	}
}

func TestPrune(t *testing.T) {
	dir := t.TempDir()
	writeSessionFile(t, dir, os.Getpid(), "sess-live", "busy")
	rw := newTestRegistry(t, dir)
	// Inject a stale entry that never emitted a Remove (EDR SIGKILL case).
	rw.store(&ckcontext.SessionEntry{SessionID: "sess-stale", Pid: deadPid, Status: "busy"})

	if n := rw.Prune(); n != 1 {
		t.Fatalf("Prune dropped %d, want 1", n)
	}
	if rw.BySession("sess-stale") != nil {
		t.Error("stale entry should be pruned")
	}
	if rw.BySession("sess-live") == nil {
		t.Error("live entry must survive prune")
	}
}

// TestWatcherEventLoop drives the real fsnotify watcher on a temp dir: a Create
// then a status-change Write should surface through BySession, and removing the
// file should drop it. Exercises loop/store/dropByPid/signal under -race.
func TestWatcherEventLoop(t *testing.T) {
	dir := t.TempDir()
	notify := make(chan struct{}, 8)
	rw, err := newSessionRegistryWatcherDir(dir, notify)
	if err != nil {
		t.Fatalf("watcher: %v", err)
	}
	t.Cleanup(rw.Stop)

	waitSignal := func(what string) {
		select {
		case <-notify:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for %s signal", what)
		}
	}
	waitFor := func(what string, cond func() bool) {
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			if cond() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s", what)
	}

	pid := os.Getpid()
	writeSessionFile(t, dir, pid, "sess-evt", "busy")
	waitSignal("create")
	waitFor("entry busy", func() bool {
		e := rw.BySession("sess-evt")
		return e != nil && e.Status == "busy"
	})

	writeSessionFile(t, dir, pid, "sess-evt", "idle")
	waitSignal("write")
	waitFor("entry idle", func() bool {
		e := rw.BySession("sess-evt")
		return e != nil && e.Status == "idle"
	})

	os.Remove(filepath.Join(dir, strconv.Itoa(pid)+".json"))
	waitSignal("remove")
	waitFor("entry dropped", func() bool { return rw.BySession("sess-evt") == nil })
}

// TestSessionRegistryStatusTier verifies the status precedence: registry busy
// -> running when no hook/pane-state, hook wins when present, idle registry
// entry stays quiet (falls through).
func TestSessionRegistryStatusTier(t *testing.T) {
	const paneID = "%77"
	const sid = "sess-tier"

	setReg := func(status string) {
		globalSessionRegistry.Store(&SessionRegistryWatcher{
			bySession: map[string]*ckcontext.SessionEntry{
				sid: {SessionID: sid, Pid: os.Getpid(), Status: status, Tmux: "s:@1." + paneID},
			},
			byPid: map[int]string{os.Getpid(): sid},
		})
	}
	t.Cleanup(func() { globalSessionRegistry.Store(nil) })

	// No capture data -> claudeTerminalStatus returns "" so registry is the
	// deciding tier.
	seedCapture(paneID, "")

	setReg("busy")
	if got := effectivePaneStatus(paneID, "claude", "", nil); got != "running" {
		t.Errorf("registry busy: got %q want running", got)
	}

	setReg("waiting")
	if got := effectivePaneStatus(paneID, "claude", "", nil); got != "needs-input" {
		t.Errorf("registry waiting: got %q want needs-input", got)
	}

	setReg("idle")
	if got := effectivePaneStatus(paneID, "claude", "", nil); got != "" {
		t.Errorf("registry idle: got %q want empty", got)
	}

	setReg("shell")
	if got := effectivePaneStatus(paneID, "claude", "", nil); got != "waiting" {
		t.Errorf("registry shell: got %q want waiting", got)
	}

	// needs-input from the terminal must beat registry busy: the registry has
	// no approval signal and flips to busy just before a permission box renders.
	box := "╭─────────────╮\n│ Allow?      │\n╰─────────────╯\n  Esc to cancel\n"
	seedCapture(paneID, box)
	setReg("busy")
	if got := effectivePaneStatus(paneID, "claude", "", nil); got != "needs-input" {
		t.Errorf("registry busy + terminal box: got %q want needs-input", got)
	}
	// Same for the pane-state idle branch (state.Status == "idle").
	if got := effectivePaneStatus(paneID, "claude", "", &PaneState{App: "claude", Status: "idle"}); got != "needs-input" {
		t.Errorf("idle-branch registry busy + box: got %q want needs-input", got)
	}
	seedCapture(paneID, "") // reset for the helper checks below

	// Direct helper: unknown pane / nil registry -> "".
	if sessionRegistryStatus("%does-not-exist") != "" {
		t.Error("unknown pane should yield empty status")
	}
	globalSessionRegistry.Store(nil)
	if sessionRegistryStatus(paneID) != "" {
		t.Error("nil registry should yield empty status")
	}
}

// TestRegistryAgentDetection covers the detection tier that outranks the
// command/title sniff. A pane running `zsh -c 'claude; exec zsh'` (wt respawn)
// reports pane_current_command=zsh, which the sniff not only misses but
// actively vetoes via nonAgentCommands - the registry join is the only thing
// that sees the live claude behind the wrapper.
func TestRegistryAgentDetection(t *testing.T) {
	const paneID = "%88"
	const sid = "sess-detect"
	// What tmux reports for a wrapped pane: shell command, claude's own title.
	const wrapCmd = "zsh"
	const wrapTitle = "✳ Continue handoff tasks"

	setReg := func(pid int) {
		globalSessionRegistry.Store(&SessionRegistryWatcher{
			bySession: map[string]*ckcontext.SessionEntry{
				sid: {SessionID: sid, Pid: pid, Status: "idle", Tmux: "s:@1." + paneID},
			},
			byPid: map[int]string{pid: sid},
		})
	}
	t.Cleanup(func() { globalSessionRegistry.Store(nil) })

	setReg(os.Getpid())
	if got := liveAgentApp(paneID, wrapCmd, wrapTitle, nil); got != "claude" {
		t.Errorf("live session behind wrapper: got %q want claude", got)
	}

	// Stale <pid>.json (SIGKILLed session) must not keep the card alive: the
	// pane is a plain shell now, and no rival entry exists for newest-wins to
	// discard.
	setReg(deadPid)
	if got := liveAgentApp(paneID, wrapCmd, wrapTitle, nil); got != "" {
		t.Errorf("dead pid: got %q want empty", got)
	}

	// Registry absent -> sniff tier decides, unchanged.
	globalSessionRegistry.Store(nil)
	if got := liveAgentApp(paneID, wrapCmd, wrapTitle, nil); got != "" {
		t.Errorf("no registry + shell command: got %q want empty", got)
	}
	if got := liveAgentApp(paneID, "claude", "", nil); got != "claude" {
		t.Errorf("no registry + claude command: got %q want claude", got)
	}
	if got := liveAgentApp("", "codex", "", nil); got != "codex" {
		t.Errorf("empty paneID + codex: got %q want codex", got)
	}

	// Codex must not be relabeled claude by a live claude pid elsewhere: the
	// registry tier only speaks for the pane its tmux field names.
	if got := registryAgentApp("%does-not-exist"); got != "" {
		t.Errorf("unknown pane: got %q want empty", got)
	}
}

func TestPidAliveCacheProbesOncePerTTL(t *testing.T) {
	now := time.Unix(1000, 0)
	alive := map[int]bool{42: true}
	calls := map[int]int{}
	c := newPidAliveCache(pidAliveTTL, func(pid int) bool {
		calls[pid]++
		return alive[pid]
	}, func() time.Time { return now })

	for range 5 {
		if !c.alive(42) {
			t.Fatal("pid 42 should be alive")
		}
	}
	if calls[42] != 1 {
		t.Fatalf("probes within one TTL = %d, want 1", calls[42])
	}

	alive[42] = false
	now = now.Add(pidAliveTTL - time.Millisecond)
	if !c.alive(42) {
		t.Fatal("memo inside TTL should still say alive")
	}

	now = now.Add(time.Millisecond)
	if c.alive(42) {
		t.Fatal("dead pid must be seen once the TTL ends")
	}
	if calls[42] != 2 {
		t.Fatalf("probes after TTL = %d, want 2", calls[42])
	}
}

func TestPidAliveCacheResetForcesProbe(t *testing.T) {
	alive := true
	calls := 0
	c := newPidAliveCache(pidAliveTTL, func(int) bool {
		calls++
		return alive
	}, func() time.Time { return time.Unix(1000, 0) })

	if !c.alive(42) {
		t.Fatal("pid 42 should be alive")
	}
	alive = false
	c.reset()
	if c.alive(42) {
		t.Fatal("dead pid must be seen on the first check after reset, even inside the TTL")
	}
	if calls != 2 {
		t.Fatalf("probes = %d, want 2", calls)
	}
}

func TestSessionEntryTmuxPane(t *testing.T) {
	cases := map[string]string{
		"acme:@20.%56": "%56",
		"":             "",
		"acme:@20":     "",
		"a.b:@1.%7":    "%7",
	}
	for in, want := range cases {
		if got := (&ckcontext.SessionEntry{Tmux: in}).TmuxPane(); got != want {
			t.Errorf("TmuxPane(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPaneSessionIDJoinsRegistryTmuxFirst(t *testing.T) {
	readPathPidAlive.reset()
	t.Cleanup(readPathPidAlive.reset)
	useFeed(t, &FeedEntry{SessionID: "feed-sess", PaneID: "%1", Status: "idle", UpdatedAt: 1})
	useRegistry(t,
		&ckcontext.SessionEntry{SessionID: "reg-old", Pid: os.Getppid(), Tmux: "s:@1.%1", StartedAt: 1},
		&ckcontext.SessionEntry{SessionID: "reg-new", Pid: os.Getpid(), Tmux: "s:@1.%1", StartedAt: 2},
		&ckcontext.SessionEntry{SessionID: "reg-dead", Pid: deadPid, Tmux: "s:@1.%2", StartedAt: 3},
		&ckcontext.SessionEntry{SessionID: "interactive", Pid: os.Getppid(), Tmux: "s:@2.%4", StartedAt: 1, Entrypoint: "cli"},
		&ckcontext.SessionEntry{SessionID: "headless-child", Pid: os.Getpid(), Tmux: "s:@2.%4", StartedAt: 2, Entrypoint: "sdk-cli"},
	)

	cases := []struct {
		name, paneID, want string
	}{
		{"live registry pane beats feed, newest start wins", "%1", "reg-new"},
		{"interactive session beats a newer headless child on its pane", "%4", "interactive"},
		{"dead registry entry and no feed", "%2", ""},
		{"unknown pane", "%3", ""},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if got := paneSessionID(tt.paneID); got != tt.want {
				t.Errorf("paneSessionID(%s) = %q, want %q", tt.paneID, got, tt.want)
			}
		})
	}
}

func TestStoreDropsOldSessionOfSamePid(t *testing.T) {
	rw := newTestRegistry(t, t.TempDir())
	readPathPidAlive.reset()
	t.Cleanup(readPathPidAlive.reset)
	pid := os.Getpid()
	rw.store(&ckcontext.SessionEntry{SessionID: "before-clear", Pid: pid, Tmux: "s:@1.%1", StartedAt: 5})
	rw.store(&ckcontext.SessionEntry{SessionID: "after-clear", Pid: pid, Tmux: "s:@1.%1", StartedAt: 5})

	if rw.BySession("before-clear") != nil {
		t.Error("old session of the pid still stored")
	}
	if e := rw.ByPane("%1"); e == nil || e.SessionID != "after-clear" {
		t.Errorf("ByPane(%%1) = %+v, want after-clear", e)
	}
}

func TestPruneKeepsSessionResumedByNewPid(t *testing.T) {
	rw := newTestRegistry(t, t.TempDir())
	rw.store(&ckcontext.SessionEntry{SessionID: "s", Pid: deadPid, StartedAt: 1})
	rw.store(&ckcontext.SessionEntry{SessionID: "s", Pid: os.Getpid(), StartedAt: 2})

	rw.Prune()
	if e := rw.BySession("s"); e == nil || e.Pid != os.Getpid() {
		t.Errorf("BySession(s) = %+v, want the live pid's entry", e)
	}
	rw.dropByPid(deadPid)
	if rw.BySession("s") == nil {
		t.Error("dropByPid of the old pid removed the resumed entry")
	}
}
