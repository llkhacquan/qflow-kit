package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"qflow/internal/ckcontext"
)

func writeFeedFile(t *testing.T, dir, sid, paneID, status string, updatedAt int64) {
	t.Helper()
	body := fmt.Sprintf(`{"sessionId":%q,"paneId":%q,"status":%q,"asked":false,"verb":"","updatedAt":%d}`+"\n",
		sid, paneID, status, updatedAt)
	if err := os.WriteFile(filepath.Join(dir, sid+".json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func newTestFeed(t *testing.T, dir string) (*FeedWatcher, chan struct{}) {
	t.Helper()
	notify := make(chan struct{}, 1)
	fw, err := newFeedWatcherDir(dir, notify)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(fw.Stop)
	return fw, notify
}

func (fw *FeedWatcher) bySessionStatus(sid string) string {
	fw.mu.RLock()
	defer fw.mu.RUnlock()
	if e := fw.bySession[sid]; e != nil {
		return e.Status
	}
	return ""
}

func useFeed(t *testing.T, entries ...*FeedEntry) {
	t.Helper()
	fw := &FeedWatcher{bySession: map[string]*FeedEntry{}}
	for _, e := range entries {
		fw.bySession[e.SessionID] = e
	}
	globalFeed.Store(fw)
	t.Cleanup(func() { globalFeed.Store(nil) })
}

func useRegistry(t *testing.T, entries ...*ckcontext.SessionEntry) {
	t.Helper()
	rw := &SessionRegistryWatcher{bySession: map[string]*ckcontext.SessionEntry{}, byPid: map[int]string{}}
	for _, e := range entries {
		rw.bySession[e.SessionID] = e
		rw.byPid[e.Pid] = e.SessionID
	}
	globalSessionRegistry.Store(rw)
	t.Cleanup(func() { globalSessionRegistry.Store(nil) })
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestFeedLoadAllSkipsUnreadableFiles(t *testing.T) {
	dir := t.TempDir()
	writeFeedFile(t, dir, "sess-ok", "%1", "running", 10)
	os.WriteFile(filepath.Join(dir, "sess-cut.json"), []byte(`{"sessionId":"sess-cut","pane`), 0o644)
	os.WriteFile(filepath.Join(dir, "sess-empty.json"), nil, 0o644)
	os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o644)

	fw, _ := newTestFeed(t, dir)

	if e := fw.ForPane("%1"); e == nil || e.SessionID != "sess-ok" {
		t.Fatalf("ForPane(%%1) = %+v, want sess-ok", e)
	}
	if len(fw.bySession) != 1 {
		t.Errorf("loaded %d entries, want 1", len(fw.bySession))
	}
}

func TestFeedForPaneNewestSessionWins(t *testing.T) {
	dir := t.TempDir()
	writeFeedFile(t, dir, "sess-old", "%4", "running", 100)
	writeFeedFile(t, dir, "sess-new", "%4", "idle", 200)
	writeFeedFile(t, dir, "sess-other", "%5", "running", 300)

	fw, _ := newTestFeed(t, dir)

	if e := fw.ForPane("%4"); e == nil || e.SessionID != "sess-new" {
		t.Fatalf("ForPane(%%4) = %+v, want sess-new", e)
	}
	writeFeedFile(t, dir, "sess-old", "%4", "ended", 400)
	waitFor(t, "ended write", func() bool { return fw.bySessionStatus("sess-old") == "ended" })
	if e := fw.ForPane("%4"); e == nil || e.SessionID != "sess-new" {
		t.Fatalf("an older session ending later must not hide the open one: %+v", e)
	}
	if fw.ForPane("") != nil || fw.ForPane("%99") != nil {
		t.Error("ForPane should be nil for empty/unknown pane")
	}
}

func TestFeedWatcherKeepsLastGoodOnHalfWrittenFile(t *testing.T) {
	dir := t.TempDir()
	fw, notify := newTestFeed(t, dir)

	writeFeedFile(t, dir, "sess-a", "%2", "running", 10)
	waitFor(t, "create", func() bool { e := fw.ForPane("%2"); return e != nil && e.Status == "running" })
	<-notify

	path := filepath.Join(dir, "sess-a.json")
	if err := os.WriteFile(path, []byte(`{"sessionId":"sess-a","paneId":"%2","status":"need`), 0o644); err != nil {
		t.Fatal(err)
	}
	writeFeedFile(t, dir, "sess-after", "%6", "idle", 11)
	waitFor(t, "event after the half-written one", func() bool { return fw.ForPane("%6") != nil })
	if e := fw.ForPane("%2"); e == nil || e.Status != "running" {
		t.Fatalf("after half-written file: %+v, want last good running", e)
	}

	writeFeedFile(t, dir, "sess-a", "%2", "needs-input", 20)
	waitFor(t, "full rewrite", func() bool { e := fw.ForPane("%2"); return e != nil && e.Status == "needs-input" })

	os.Remove(path)
	waitFor(t, "remove", func() bool { return fw.ForPane("%2") == nil })
}

func TestFeedStoreSignalsOnlyOnStateChange(t *testing.T) {
	fw := &FeedWatcher{bySession: map[string]*FeedEntry{}}
	if !fw.store(&FeedEntry{SessionID: "s", PaneID: "%1", Status: "running", UpdatedAt: 1}) {
		t.Error("first store should report a change")
	}
	if fw.store(&FeedEntry{SessionID: "s", PaneID: "%1", Status: "running", UpdatedAt: 2}) {
		t.Error("same state with a newer updatedAt should not report a change")
	}
	if !fw.store(&FeedEntry{SessionID: "s", PaneID: "%1", Status: "running", Verb: "Crafting", UpdatedAt: 3}) {
		t.Error("new verb should report a change")
	}
}

func TestFeedForPaneLiveness(t *testing.T) {
	entry := func(status string) *FeedEntry {
		return &FeedEntry{SessionID: "sess-live", PaneID: "%3", Status: status, UpdatedAt: 5}
	}
	cases := []struct {
		name     string
		status   string
		registry []*ckcontext.SessionEntry
		useReg   bool
		wantNil  bool
	}{
		{name: "no registry watcher trusts the feed", status: "running"},
		{name: "live pid in registry", status: "running", useReg: true,
			registry: []*ckcontext.SessionEntry{{SessionID: "sess-live", Pid: os.Getpid()}}},
		{name: "dead pid in registry", status: "running", useReg: true, wantNil: true,
			registry: []*ckcontext.SessionEntry{{SessionID: "sess-live", Pid: deadPid}}},
		{name: "session missing from registry", status: "running", useReg: true, wantNil: true},
		{name: "ended session", status: "ended", wantNil: true},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			useFeed(t, entry(tt.status))
			if tt.useReg {
				useRegistry(t, tt.registry...)
			}
			if got := feedForPane("%3"); (got == nil) != tt.wantNil {
				t.Errorf("feedForPane = %+v, wantNil=%v", got, tt.wantNil)
			}
		})
	}
}

func TestFeedForPaneNilWithoutWatcher(t *testing.T) {
	globalFeed.Store(nil)
	if feedForPane("%3") != nil {
		t.Error("feedForPane should be nil with no watcher")
	}
}

func TestEffectivePaneStatusPrefersFeed(t *testing.T) {
	const paneID = "%8"
	box := "╭─────────────╮\n│ Which one?  │\n╰─────────────╯\n  Esc to cancel\n"
	spinner := "✦ Crafting… (2s · ↑ 40 tokens · esc to interrupt)\n❯ \n"

	permission := " Bash command\n sleep 20; git push origin master\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n"

	var paneledPermission string
	for _, line := range strings.Split(strings.TrimSuffix(permission, "\n"), "\n") {
		paneledPermission += fmt.Sprintf("%-160s│\n", line)
	}

	cases := []struct {
		name    string
		feed    string
		toolAt  int64
		tool    string
		reg     string
		regAt   int64
		capture string
		want    string
	}{
		{name: "registry waiting keeps needs-input with a mod panel beside the dialog", feed: "needs-input", tool: "Bash", reg: "waiting", regAt: 99, capture: paneledPermission, want: "needs-input"},
		{name: "registry waiting keeps needs-input with a spinner on screen", feed: "needs-input", tool: "Bash", reg: "waiting", regAt: 99, capture: spinner, want: "needs-input"},
		{name: "registry busy after the ask is running with the dialog text still on screen", feed: "needs-input", tool: "Bash", reg: "busy", regAt: 101, capture: permission, want: "running"},
		{name: "registry busy keeps an AskUserQuestion needs-input", feed: "needs-input", tool: "AskUserQuestion", reg: "busy", regAt: 101, capture: spinner, want: "needs-input"},
		{name: "registry waiting after the tool call turns a running feed into needs-input", feed: "running", toolAt: 100, tool: "Bash", reg: "waiting", regAt: 101, capture: permission, want: "needs-input"},
		{name: "registry waiting from a subagent dialog beats a newer sibling tool call", feed: "running", toolAt: 100, tool: "Bash", reg: "waiting", regAt: 50, capture: spinner, want: "needs-input"},
		{name: "feed idle with registry waiting is needs-input for a background subagent dialog", feed: "idle", reg: "waiting", regAt: 50, capture: "❯ \n", want: "needs-input"},
		{name: "registry busy keeps the feed running", feed: "running", toolAt: 100, tool: "Bash", reg: "busy", regAt: 101, capture: spinner, want: "running"},
		{name: "feed running beats idle screen", feed: "running", capture: "❯ \n", want: "running"},
		{name: "feed needs-input with the permission dialog on screen", feed: "needs-input", tool: "Bash", capture: permission, want: "needs-input"},
		{name: "feed needs-input with the dialog gone and the tool running is running", feed: "needs-input", tool: "Bash", capture: spinner, want: "running"},
		{name: "feed needs-input from AskUserQuestion ignores the screen", feed: "needs-input", tool: "AskUserQuestion", capture: spinner, want: "needs-input"},
		{name: "feed needs-input with no capture stays needs-input", feed: "needs-input", tool: "Bash", capture: "", want: "needs-input"},
		{name: "feed idle beats box on screen", feed: "idle", capture: box, want: ""},
		{name: "feed idle beats spinner on screen", feed: "idle", capture: spinner, want: ""},
		{name: "feed idle with registry busy is running while background subagents work", feed: "idle", reg: "busy", regAt: 50, capture: "❯ \n", want: "running"},
		{name: "feed idle with registry shell is waiting on a background shell", feed: "idle", reg: "shell", regAt: 50, capture: "❯ \n", want: "waiting"},
		{name: "feed running with registry shell stays running", feed: "running", toolAt: 100, tool: "Bash", reg: "shell", regAt: 50, capture: spinner, want: "running"},
		{name: "feed idle with registry idle stays idle", feed: "idle", reg: "idle", regAt: 50, capture: spinner, want: ""},
		{name: "ended feed falls back to scan", feed: "ended", capture: spinner, want: "running"},
		{name: "no feed falls back to scan", capture: spinner, want: "running"},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if tt.feed != "" {
				useFeed(t, &FeedEntry{SessionID: "sess-8", PaneID: paneID, Status: tt.feed, Tool: FeedTool{Name: tt.tool}, UpdatedAt: 1, toolSince: tt.toolAt})
			}
			if tt.reg != "" {
				useRegistry(t, &ckcontext.SessionEntry{SessionID: "sess-8", Pid: os.Getpid(), Status: tt.reg, StatusUpdatedAt: tt.regAt})
			}
			seedCapture(paneID, tt.capture)

			if got := effectivePaneStatus(paneID, "claude", "", nil); got != tt.want {
				t.Errorf("effectivePaneStatus = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestReapOrphanFeedFiles(t *testing.T) {
	state := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", state)
	dir := filepath.Join(state, "session")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFeedFile(t, dir, "sess-live", "%1", "idle", 1)
	writeFeedFile(t, dir, "sess-ended", "%1", "ended", 2)
	writeFeedFile(t, dir, "sess-gone-pane", "%9", "running", 3)
	os.WriteFile(filepath.Join(dir, "sess-cut.json"), []byte(`{"sess`), 0o644)

	live := map[string]bool{"%1": true}

	if n := reapOrphanFeedFiles(live, time.Now().Add(-time.Minute)); n != 0 {
		t.Fatalf("files written after the pane snapshot must survive, reaped %d", n)
	}
	if n := reapOrphanFeedFiles(map[string]bool{}, time.Now().Add(time.Minute)); n != 0 {
		t.Fatalf("empty pane set must reap no pane file, reaped %d", n)
	}
	if n := reapOrphanFeedFiles(live, time.Now().Add(time.Minute)); n != 2 {
		t.Fatalf("reaped %d, want 2", n)
	}
	for name, want := range map[string]bool{
		"sess-live.json": true, "sess-cut.json": true,
		"sess-ended.json": false, "sess-gone-pane.json": false,
	} {
		_, err := os.Stat(filepath.Join(dir, name))
		if (err == nil) != want {
			t.Errorf("%s exists=%v, want %v", name, err == nil, want)
		}
	}
}

func TestReapTitleLogFollowsItsFeedFile(t *testing.T) {
	state := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", state)
	sess := filepath.Join(state, "session")
	logs := filepath.Join(state, "title-log")
	for _, d := range []string{sess, logs} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFeedFile(t, sess, "sess-live", "%1", "idle", 1)
	writeFeedFile(t, sess, "sess-ended", "%1", "ended", 2)
	for _, name := range []string{"sess-live.jsonl", "sess-ended.jsonl", "sess-long-gone.jsonl", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(logs, name), []byte("{}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	live := map[string]bool{"%1": true}

	if n := reapOrphanFeedFiles(live, time.Now().Add(-time.Minute)); n != 0 {
		t.Fatalf("files written after the pane snapshot must survive, reaped %d", n)
	}
	if n := reapOrphanFeedFiles(live, time.Now().Add(time.Minute)); n != 3 {
		t.Fatalf("reaped %d, want the ended session file and two title logs", n)
	}
	for name, want := range map[string]bool{
		"sess-live.jsonl": true, "notes.txt": true,
		"sess-ended.jsonl": false, "sess-long-gone.jsonl": false,
	} {
		_, err := os.Stat(filepath.Join(logs, name))
		if (err == nil) != want {
			t.Errorf("%s exists=%v, want %v", name, err == nil, want)
		}
	}
}

func TestReapFeedFileOfDeadSessionInLivePane(t *testing.T) {
	state := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", state)
	dir := filepath.Join(state, "session")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	live := map[string]bool{"%1": true}
	age := func(sid string, d time.Duration) {
		old := time.Now().Add(-d)
		if err := os.Chtimes(filepath.Join(dir, sid+".json"), old, old); err != nil {
			t.Fatal(err)
		}
	}
	writeFeedFile(t, dir, "sess-alive", "%1", "running", 1)
	writeFeedFile(t, dir, "sess-killed", "%1", "running", 2)
	writeFeedFile(t, dir, "sess-just-started", "%1", "idle", 3)
	for _, sid := range []string{"sess-cut-alive", "sess-cut-killed", "sess-cut-just-started"} {
		if err := os.WriteFile(filepath.Join(dir, sid+".json"), []byte(`{"sessionId":"`+sid+`","pane`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, sid := range []string{"sess-alive", "sess-killed", "sess-cut-alive", "sess-cut-killed"} {
		age(sid, time.Hour)
	}

	if n := reapOrphanFeedFiles(live, time.Now().Add(time.Second)); n != 0 {
		t.Fatalf("no registry watcher must reap nothing in a live pane, reaped %d", n)
	}

	useRegistry(t,
		&ckcontext.SessionEntry{SessionID: "sess-alive", Pid: os.Getpid()},
		&ckcontext.SessionEntry{SessionID: "sess-cut-alive", Pid: os.Getpid()},
	)
	if n := reapOrphanFeedFiles(live, time.Now().Add(time.Second)); n != 2 {
		t.Fatalf("reaped %d, want 2", n)
	}
	for name, want := range map[string]bool{
		"sess-alive.json": true, "sess-just-started.json": true, "sess-killed.json": false,
		"sess-cut-alive.json": true, "sess-cut-just-started.json": true, "sess-cut-killed.json": false,
	} {
		_, err := os.Stat(filepath.Join(dir, name))
		if (err == nil) != want {
			t.Errorf("%s exists=%v, want %v", name, err == nil, want)
		}
	}
}

func TestReapPanelessFeedFilesWithoutPaneSet(t *testing.T) {
	state := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", state)
	dir := filepath.Join(state, "session")
	logs := filepath.Join(state, "title-log")
	for _, d := range []string{dir, logs} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFeedFile(t, dir, "desk-alive", "", "idle", 1)
	writeFeedFile(t, dir, "desk-dead", "", "running", 2)
	writeFeedFile(t, dir, "desk-just-started", "", "idle", 3)
	writeFeedFile(t, dir, "tmux-dead", "%1", "running", 4)
	if err := os.WriteFile(filepath.Join(logs, "long-gone.jsonl"), []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	for _, sid := range []string{"desk-alive", "desk-dead", "tmux-dead"} {
		if err := os.Chtimes(filepath.Join(dir, sid+".json"), old, old); err != nil {
			t.Fatal(err)
		}
	}
	useRegistry(t, &ckcontext.SessionEntry{SessionID: "desk-alive", Pid: os.Getpid()})

	if n := reapOrphanFeedFiles(map[string]bool{}, time.Now().Add(time.Second)); n != 2 {
		t.Fatalf("reaped %d, want the dead paneless file and the title log", n)
	}
	for name, want := range map[string]bool{
		"session/desk-alive.json": true, "session/desk-just-started.json": true, "session/tmux-dead.json": true,
		"session/desk-dead.json": false, "title-log/long-gone.jsonl": false,
	} {
		_, err := os.Stat(filepath.Join(state, name))
		if (err == nil) != want {
			t.Errorf("%s exists=%v, want %v", name, err == nil, want)
		}
	}
}

func TestFeedSuppliesPaneSessionAndCwd(t *testing.T) {
	useFeed(t,
		&FeedEntry{SessionID: "feed-sess", PaneID: "%1", Cwd: "/feed", Status: "idle", UpdatedAt: 1},
		&FeedEntry{SessionID: "feed-dead", PaneID: "%2", Cwd: "/feed-dead", Status: "running", UpdatedAt: 1},
	)
	useRegistry(t, &ckcontext.SessionEntry{SessionID: "feed-sess", Pid: os.Getpid()})

	cases := []struct {
		name    string
		paneID  string
		wantSID string
		wantCwd string
	}{
		{name: "live feed entry supplies session and cwd", paneID: "%1", wantSID: "feed-sess", wantCwd: "/feed"},
		{name: "dead feed session keeps the pane path", paneID: "%2", wantSID: "", wantCwd: "/pane"},
		{name: "unknown pane keeps the pane path", paneID: "%3", wantSID: "", wantCwd: "/pane"},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if got := paneSessionID(tt.paneID); got != tt.wantSID {
				t.Errorf("paneSessionID = %q, want %q", got, tt.wantSID)
			}
			if got := claudeCwd(tt.paneID, "/pane"); got != tt.wantCwd {
				t.Errorf("claudeCwd = %q, want %q", got, tt.wantCwd)
			}
		})
	}
}

func TestFeedStoreStampsToolStart(t *testing.T) {
	fw := &FeedWatcher{bySession: map[string]*FeedEntry{}}
	bash := FeedTool{Name: "Bash", Target: "make test"}
	steps := []struct {
		name      string
		tool      FeedTool
		updatedAt int64
		wantSince int64
	}{
		{name: "first tool", tool: bash, updatedAt: 100, wantSince: 100},
		{name: "same tool, later publish keeps the start", tool: bash, updatedAt: 250, wantSince: 100},
		{name: "new tool restarts the clock", tool: FeedTool{Name: "Read", Target: "/a.go"}, updatedAt: 300, wantSince: 300},
	}
	for _, s := range steps {
		fw.store(&FeedEntry{SessionID: "s", PaneID: "%1", Status: "running", Tool: s.tool, UpdatedAt: s.updatedAt})
		if got := fw.ForPane("%1").toolSince; got != s.wantSince {
			t.Errorf("%s: toolSince = %d, want %d", s.name, got, s.wantSince)
		}
	}
}

func TestReadFeedEntryNullToolIsEmpty(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.json")
	os.WriteFile(path, []byte(`{"sessionId":"s","paneId":"%1","status":"idle","tool":null,"updatedAt":1}`), 0o644)
	if e := readFeedEntry(path); e == nil || e.Tool != (FeedTool{}) {
		t.Fatalf("null tool: %+v", e)
	}
	os.WriteFile(path, []byte(`{"sessionId":"s","paneId":"%1","status":"running","tool":{"name":"Bash","target":"ls"},"updatedAt":2}`), 0o644)
	if e := readFeedEntry(path); e == nil || e.Tool != (FeedTool{Name: "Bash", Target: "ls"}) {
		t.Fatalf("tool: %+v", e)
	}
}

func TestContextRowText(t *testing.T) {
	cases := []struct {
		name string
		fe   *FeedEntry
		want string
	}{
		{name: "measured feed draws model, effort and numbers", fe: &FeedEntry{Model: "claude-sonnet-5-5", Effort: "low", Context: FeedContext{Percent: 40, Window: 1_000_000}},
			want: "Sonnet 5.5 ○ · 🔴 400k/1M"},
		{name: "model without effort", fe: &FeedEntry{Model: "claude-haiku-4-5-20251001", Context: FeedContext{Percent: 10, Window: 200_000}},
			want: "Haiku 4.5 · 🟢 20k/200k"},
		{name: "no model draws numbers only", fe: &FeedEntry{Context: FeedContext{Percent: 10, Window: 200_000}}, want: "🟢 20k/200k"},
		{name: "not measured yet draws nothing", fe: &FeedEntry{Model: "claude-sonnet-5-5"}, want: ""},
		{name: "unknown percent draws nothing", fe: &FeedEntry{Model: "claude-sonnet-5-5", Context: FeedContext{Percent: feedPercentUnknown, Window: 200_000}}, want: ""},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if got := contextRowText(tt.fe); got != tt.want {
				t.Errorf("context row = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestFeedModelName(t *testing.T) {
	cases := []struct {
		name string
		id   string
		want string
	}{
		{name: "family then version", id: "claude-opus-5-5", want: "Opus 5.5"},
		{name: "date suffix dropped", id: "claude-haiku-4-5-20251001", want: "Haiku 4.5"},
		{name: "context suffix dropped", id: "claude-opus-5-5[1m]", want: "Opus 5.5"},
		{name: "version before family", id: "claude-3-5-sonnet-20241022", want: "Sonnet 3.5"},
		{name: "vertex date suffix dropped", id: "claude-sonnet-4-5@20250929", want: "Sonnet 4.5"},
		{name: "latest suffix dropped", id: "claude-3-5-sonnet-latest", want: "Sonnet 3.5"},
		{name: "single version number", id: "claude-sonnet-5", want: "Sonnet 5"},
		{name: "not a claude id stays as is", id: "qwen3.7-flash", want: "qwen3.7-flash"},
		{name: "no family stays as is", id: "claude-5", want: "claude-5"},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if got := feedModelName(tt.id); got != tt.want {
				t.Errorf("feedModelName(%q) = %q, want %q", tt.id, got, tt.want)
			}
		})
	}
}

func TestReadFeedEntryContext(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.json")
	os.WriteFile(path, []byte(`{"sessionId":"s","paneId":"%1","status":"idle","context":{"percent":12.6,"window":200000},"costUsd":0.42,"measuredAt":7,"updatedAt":9}`), 0o644)
	e := readFeedEntry(path)
	if e == nil || e.Context != (FeedContext{Percent: 13, Window: 200000}) || e.CostUSD != 0.42 || e.MeasuredAt != 7 {
		t.Fatalf("measured context: %+v", e)
	}
	os.WriteFile(path, []byte(`{"sessionId":"s","paneId":"%1","status":"idle","context":null,"costUsd":null,"updatedAt":1}`), 0o644)
	if e := readFeedEntry(path); e == nil || e.Context.Window != 0 || e.CostUSD != 0 {
		t.Fatalf("null context: %+v", e)
	}
	os.WriteFile(path, []byte(`{"sessionId":"s","paneId":"%1","status":"idle","context":{"percent":null,"window":200000},"updatedAt":1}`), 0o644)
	e = readFeedEntry(path)
	if e == nil || e.Context != (FeedContext{Percent: feedPercentUnknown, Window: 200000}) {
		t.Fatalf("null percent: %+v", e)
	}
}
