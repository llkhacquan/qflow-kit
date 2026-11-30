package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"qflow/internal/sidebarstate"
)

// TestRefreshPaneStateClearsDone — when the focus event lands on a Claude
// pane that's flagged "done" or "needs-input", the helper must reset it to
// idle. Mirrors the cmdOnFocus contract in sidebar-go.
func TestRefreshPaneStateClearsDone(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	dir := sidebarstate.Dir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	stateFile := filepath.Join(dir, "pane-%42.json")
	seed := `{"pane_id":"%42","app":"claude","status":"done","updated_at":1}`
	if err := os.WriteFile(stateFile, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	refreshPaneState("%42", "Some Title")

	got, err := os.ReadFile(stateFile)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(got, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if m["status"] != "idle" {
		t.Errorf("status not cleared: got %v", m["status"])
	}
}

// TestRefreshPaneStateLeavesIdle — never overwrite status when it's already
// at a benign value. Otherwise we'd churn the file every focus event and
// burn fsnotify wakeups across every sidebar.
func TestRefreshPaneStateLeavesIdle(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	dir := sidebarstate.Dir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	stateFile := filepath.Join(dir, "pane-%42.json")
	seed := `{"pane_id":"%42","app":"claude","status":"running","updated_at":1}`
	if err := os.WriteFile(stateFile, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	refreshPaneState("%42", "Some Title")

	got, _ := os.ReadFile(stateFile)
	if string(got) != seed {
		t.Errorf("file mutated unexpectedly: %s", got)
	}
}

// TestRefreshPaneStateSeedsOnStatusTitle — a brand-new pane whose title
// already advertises a status suffix gets an idle record seeded. Without
// this, the leader's first scan sees no record and the badge briefly
// disappears mid-prompt.
func TestRefreshPaneStateSeedsOnStatusTitle(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	stateFile := filepath.Join(sidebarstate.Dir(), "pane-%42.json")

	refreshPaneState("%42", "claude code: done")

	got, err := os.ReadFile(stateFile)
	if err != nil {
		t.Fatalf("expected seeded file: %v", err)
	}
	if !contains(got, `"status":"idle"`) {
		t.Errorf("seeded record missing idle status: %s", got)
	}
}

// TestRefreshPaneStateRejectsBadID — a malformed paneID must NOT create a
// state file. Without this, an attacker (or accidental hook) could pollute
// the state dir with arbitrary filenames.
func TestRefreshPaneStateRejectsBadID(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	for _, bad := range []string{"abc", "42", "%abc", "%4 2", "../etc"} {
		refreshPaneState(bad, "claude code: done")
	}

	entries, err := os.ReadDir(sidebarstate.Dir())
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() != "" {
			t.Errorf("unexpected file created: %s", e.Name())
		}
	}
}

// TestPatchCursorActiveIntegration — the helper's main mutation path. Wraps
// PatchCursorActive + WriteRaw with the sidebar-notify locking semantics
// and verifies the doc gets a real cursor/active update. Empty state (no rows)
// is the cold-start path: a non-sidebar title is treated as a card.
func TestPatchCursorActiveIntegration(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	patchFocus("%42", "@7", "")

	doc, err := sidebarstate.ReadRaw()
	if err != nil {
		t.Fatalf("expected shared-state to be created: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(doc, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if m["cursor"] != "%42" || m["active"] != "%42" {
		t.Errorf("cursor/active not set: %v", m)
	}
	if m["active_window"] != "@7" {
		t.Errorf("active_window not set: %v", m)
	}
}

// TestPatchFocusRepointsSidebarToWindowCard — the core bug fix. Focus landing
// on a non-card pane (sidebar) in a different window must repoint active to
// that window's claude card, not skip the update. Title-agnostic: detection is
// by rows membership, so the sidebar's title is irrelevant here.
func TestPatchFocusRepointsSidebarToWindowCard(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	// Seed state: active claude card %10 in window @1; window @2 holds card %20.
	seed := `{"active":"%10","cursor":"%10","active_window":"@1","rows":[` +
		`{"kind":"location","pane_id":"%10","window":"@1"},` +
		`{"kind":"location","pane_id":"%20","window":"@2"}]}`
	if err := sidebarstate.WriteRaw([]byte(seed)); err != nil {
		t.Fatal(err)
	}

	// Switch to @2 landing on the sidebar pane %99 (not a card).
	patchFocus("%99", "@2", "Sidebar")

	doc, _ := sidebarstate.ReadRaw()
	var m map[string]any
	if err := json.Unmarshal(doc, &m); err != nil {
		t.Fatal(err)
	}
	if m["active"] != "%20" || m["active_window"] != "@2" {
		t.Errorf("expected repoint to %%20/@2, got active=%v window=%v", m["active"], m["active_window"])
	}
	if m["last_active"] != "%10" {
		t.Errorf("expected last_active=%%10, got %v", m["last_active"])
	}
}

// TestPatchFocusSidebarSameWindowNoop — focusing a non-card pane in the window
// that's already active (prefix+t into the sidebar) must NOT change active.
func TestPatchFocusSidebarSameWindowNoop(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())

	seed := `{"active":"%10","cursor":"%10","active_window":"@1","rows":[` +
		`{"kind":"location","pane_id":"%10","window":"@1"}]}`
	if err := sidebarstate.WriteRaw([]byte(seed)); err != nil {
		t.Fatal(err)
	}

	patchFocus("%99", "@1", "Sidebar") // sidebar in the already-active window

	doc, _ := sidebarstate.ReadRaw()
	var m map[string]any
	_ = json.Unmarshal(doc, &m)
	if m["active"] != "%10" || m["active_window"] != "@1" {
		t.Errorf("active should be unchanged, got active=%v window=%v", m["active"], m["active_window"])
	}
}

func contains(haystack []byte, needle string) bool {
	if len(needle) > len(haystack) {
		return false
	}
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if string(haystack[i:i+len(needle)]) == needle {
			return true
		}
	}
	return false
}
