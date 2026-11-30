// sidebar-notify — lean tmux on-focus helper.
//
// Replaces the `qflow on-focus` invocation in tmux focus hooks. The fat
// binary boots in ~50–100ms (Go runtime + lipgloss/bubbletea init); this one
// targets ~15–25ms by linking only stdlib + sidebarstate. tmux fires 5 hooks
// per pane switch, each forking the helper, so every saved millisecond
// multiplies.
//
// Responsibilities (focus path only):
//
//  1. Resolve the active claude/codex card from the focused pane. When the
//     focused pane is a tracked card it becomes active. When it isn't (sidebar,
//     editor, shell) but focus moved to a different window — the prefix+<n>
//     case where tmux remembers a non-card as the window's active pane — the
//     active highlight is repointed to that window's card so it follows the
//     switch. Authority is rows membership, not the pane title.
//  2. Patch shared-state {cursor, active, active_window, last_active, ts} via
//     flock + RMW. sidebarstate.WriteRaw fans out a UDS doorbell to every peer
//     sidebar for free. activePaneID() in sidebar-go now reads sharedState.Active
//     first (with the legacy tmux option as cold-start fallback), so we no
//     longer fork tmux on the focus path.
//  3. Refresh pane-<paneID>.json — clear lingering needs-input/done badges
//     when the user finally focuses the pane. File IO only, no forks.
//
// Usage from tmux: sidebar-notify <pane_id> <window_id> <pane_title>
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"qflow/internal/sidebarstate"
)

// Sidebar pane titles that must NOT be tracked as the active main pane —
// focusing the sidebar shouldn't make the sidebar itself "the active pane."
// Kept in sync with sidebar-go/config.go's sidebarTitles map.
var sidebarTitles = map[string]bool{
	"Sidebar":      true,
	"tmux-sidebar": true,
}

// paneIDRe matches tmux pane IDs like %42. Defensive — argv from tmux should
// already be well-formed, but a malformed value reaching the JSON file path
// would create garbage state files we'd never clean up.
var paneIDRe = regexp.MustCompile(`^%\d+$`)

// stateRow is the minimal shape of a shared-state row needed to decide which
// pane is the active claude/codex card. Mirrors sidebar-go's Row JSON tags;
// "location" is its kindLocation — the one row carrying a pane's identity.
type stateRow struct {
	Kind   string `json:"kind"`
	PaneID string `json:"pane_id"`
	Window string `json:"window"`
	Active bool   `json:"active"`
}

// sharedDoc is the subset of shared-state this helper reads to resolve focus.
type sharedDoc struct {
	Cursor       string     `json:"cursor"`
	Active       string     `json:"active"`
	ActiveWindow string     `json:"active_window"`
	Rows         []stateRow `json:"rows"`
}

// paneIsCard reports whether paneID is a tracked claude/codex card. Membership
// in the daemon's rows is authoritative — independent of the pane title, which
// the app can rewrite and which races sidebar setup. Kept in sync with
// sidebar-go/helpers.go claudePaneInRows.
func paneIsCard(rows []stateRow, paneID string) bool {
	if paneID == "" {
		return false
	}
	for _, r := range rows {
		if r.Kind == "location" && r.PaneID == paneID {
			return true
		}
	}
	return false
}

// windowCard returns the claude/codex card to treat as active for a window —
// the tmux-active one if present, else the first in row order. "" when the
// window holds no card. Kept in sync with sidebar-go/helpers.go claudePaneInWindow.
func windowCard(rows []stateRow, windowID string) string {
	if windowID == "" {
		return ""
	}
	first := ""
	for _, r := range rows {
		if r.Kind != "location" || r.Window != windowID || r.PaneID == "" {
			continue
		}
		if r.Active {
			return r.PaneID
		}
		if first == "" {
			first = r.PaneID
		}
	}
	return first
}

// titleStatusFmtRe matches Claude/Codex pane titles ending in a status
// suffix (": done", ": needs-input", ": error"). Mirrors the regex in
// sidebar-go/commands.go — only such panes get a state file seeded.
var titleStatusFmtRe = regexp.MustCompile(`:\s*(done|needs-input|error)\s*$`)

func main() {
	paneID := argAt(1)
	windowID := argAt(2)
	paneTitle := argAt(3)

	if paneID == "" {
		return
	}

	// Zero tmux forks on the focus path: every reader in sidebar-go now
	// resolves the active pane through sharedState.Active (driven by the
	// patch below + UDS doorbell). User-action writers (cmdToggle,
	// cmdSwitchLast, switchByOffset, cmdJumpTo) keep set-option in place
	// as a defensive dual-write for any external consumers of the option.
	patchFocus(paneID, windowID, paneTitle)
	// Pane-state badge clearing only applies to claude/codex panes; a sidebar
	// or editor pane has no status badge to reset.
	if !sidebarTitles[paneTitle] {
		refreshPaneState(paneID, paneTitle)
	}
}

// patchFocus serializes the {cursor, active, active_window, last_active, ts}
// merge across every sidebar-* process via flock, mirroring the contract in
// sidebar-go's cmdOnFocus. The focused pane becomes active when it's a tracked
// card; otherwise (sidebar/editor/shell) a window switch repoints active to the
// destination window's card so the highlight follows prefix+<n>.
func patchFocus(paneID, windowID, paneTitle string) {
	sidebarstate.WithLock(func() {
		doc, err := sidebarstate.ReadRaw()
		if err != nil && !os.IsNotExist(err) {
			fmt.Fprintf(os.Stderr, "sidebar-notify: read shared-state: %v\n", err)
			return
		}
		var s sharedDoc
		_ = json.Unmarshal(doc, &s) // empty/invalid doc → zero value

		// Rows membership is authoritative. On cold start (no rows yet) fall
		// back to the title heuristic so first-focus still tracks.
		isCard := paneIsCard(s.Rows, paneID)
		if len(s.Rows) == 0 {
			isCard = !sidebarTitles[paneTitle]
		}

		cursor, active, window := paneID, paneID, windowID
		if !isCard {
			if windowID == "" || windowID == s.ActiveWindow {
				// Same window: a deliberate move into a non-card pane (e.g.
				// prefix+t / prefix+Up/Down into the sidebar). Keep the active
				// card untouched.
				return
			}
			// Window switch landed on a non-card pane. Point active at this
			// window's card; if it has none, only advance active_window so the
			// in-window frame still tracks the user's current window.
			if mp := windowCard(s.Rows, windowID); mp != "" {
				cursor, active = mp, mp
			} else {
				cursor, active = s.Cursor, s.Active
			}
		}

		merged, changed, ok := sidebarstate.PatchCursorActive(doc, cursor, active, window)
		if !ok || !changed {
			return
		}
		if err := sidebarstate.WriteRaw(merged); err != nil {
			fmt.Fprintf(os.Stderr, "sidebar-notify: write shared-state: %v\n", err)
		}
	})
}

// refreshPaneState clears a lingering needs-input/done badge when the user
// finally focuses the pane, or seeds an idle entry if the pane is brand-new.
// Mirrors the per-pane state logic in sidebar-go/commands.go cmdOnFocus —
// kept here so updating sidebar.tmux to point at sidebar-notify doesn't
// regress badge clearing.
func refreshPaneState(paneID, paneTitle string) {
	if !paneIDRe.MatchString(paneID) {
		return
	}
	dir := sidebarstate.Dir()
	stateFile := filepath.Join(dir, "pane-"+paneID+".json")

	if _, err := os.Stat(stateFile); err == nil {
		clearTerminalPaneState(stateFile)
		return
	}
	if !titleStatusFmtRe.MatchString(paneTitle) {
		return
	}
	// Seed an initial idle record for newly-discovered panes that already
	// advertise a status suffix in their title.
	_ = os.MkdirAll(dir, 0o755)
	state := fmt.Sprintf(`{"pane_id":"%s","app":"claude","status":"idle","updated_at":%d}`,
		paneID, time.Now().Unix())
	tmp := stateFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(state), 0o644); err == nil {
		_ = os.Rename(tmp, stateFile)
	}
}

// clearTerminalPaneState resets needs-input/done status to idle. Copy of the
// helper in sidebar-go/commands.go; kept duplicated to avoid bringing the
// whole sidebar-go package main into the lean binary's link graph.
//
// Intentionally unlocked: the leader sidebar in sidebar-go/tree.go writes
// the same file and could race us. Worst case is a one-tick badge flicker
// (we set idle → leader re-asserts done on next loadTree). Adding a flock
// here would serialize the focus path against the leader's hot loop with
// no user-visible win — accepted as documented behavior.
func clearTerminalPaneState(stateFile string) {
	data, err := os.ReadFile(stateFile)
	if err != nil {
		return
	}
	var state map[string]any
	if json.Unmarshal(data, &state) != nil {
		return
	}
	status, _ := state["status"].(string)
	if status != "needs-input" && status != "done" {
		return
	}
	state["status"] = "idle"
	newData, err := json.Marshal(state)
	if err != nil {
		return
	}
	tmp := stateFile + ".tmp"
	if os.WriteFile(tmp, newData, 0o644) == nil {
		_ = os.Rename(tmp, stateFile)
	}
}

func argAt(i int) string {
	if i < len(os.Args) {
		return strings.TrimSpace(os.Args[i])
	}
	return ""
}
