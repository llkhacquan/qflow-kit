package main

import (
	"os"
	"path/filepath"
	"testing"

	"qflow/internal/ckcontext"
)

func TestDesktopSessionsFromFeedDir(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{
		"desk-run":   `{"sessionId":"desk-run","paneId":"","surface":"desktop","cwd":"/w","status":"running","verb":"Crafting","title":"fix it","tool":{"name":"Bash","target":"ls","subagentType":""},"context":{"percent":80,"window":200000}}`,
		"desk-asked": `{"sessionId":"desk-asked","paneId":"","surface":"desktop","status":"idle","asked":true,"context":{"percent":10,"window":1000000}}`,
		"desk-ended": `{"sessionId":"desk-ended","paneId":"","surface":"desktop","status":"ended"}`,
		"desk-dead":  `{"sessionId":"desk-dead","paneId":"","surface":"desktop","status":"running"}`,
		"tmux-run":   `{"sessionId":"tmux-run","paneId":"%1","surface":"terminal","status":"running"}`,
	}
	for sid, body := range files {
		if err := os.WriteFile(filepath.Join(dir, sid+".json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	fw, _ := newTestFeed(t, dir)
	useRegistry(t,
		&ckcontext.SessionEntry{SessionID: "desk-run", Pid: os.Getpid()},
		&ckcontext.SessionEntry{SessionID: "desk-asked", Pid: os.Getpid()},
		&ckcontext.SessionEntry{SessionID: "desk-ended", Pid: os.Getpid()},
		&ckcontext.SessionEntry{SessionID: "tmux-run", Pid: os.Getpid()},
	)

	got := desktopSessionsFor(fw.Desktop())

	want := []DesktopSession{
		{SessionID: "desk-asked", Asking: true, ContextUsed: 100000},
		{
			SessionID: "desk-run", Title: "fix it", Cwd: "/w", Status: "running", Verb: "Crafting",
			Tool: FeedTool{Name: "Bash", Target: "ls"}, ContextUsed: 160000, ContextTier: contextTierYellow,
		},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d sessions %+v, want %d", len(got), got, len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("session %d:\n got %+v\nwant %+v", i, got[i], want[i])
		}
	}
}
