package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"qflow/internal/sidebarstate"
)

const sidebarPaneTitle = "Sidebar"

// windowKeyForID converts @123 → w123.
func windowKeyForID(windowID string) string {
	return strings.Replace(windowID, "@", "w", 1)
}

// sidebarWindowOption builds a per-window option name.
func sidebarWindowOption(suffix, windowID string) string {
	return fmt.Sprintf("@tmux_sidebar_%s_%s", suffix, windowKeyForID(windowID))
}

// sidebarFocusRequestOption builds the focus request option name.
func sidebarFocusRequestOption(windowID string) string {
	return sidebarWindowOption("focus", windowID)
}

// optionIsEnabled checks if a tmux option value is truthy.
func optionIsEnabled(value, defaultValue string) bool {
	if value == "" {
		value = defaultValue
	}
	switch strings.ToLower(value) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// SidebarPane represents a sidebar pane found via list-panes.
type SidebarPane struct {
	PaneID   string
	WindowID string
}

// listSidebarPanes returns all panes with sidebar titles. Uses tmuxQuery so
// the daemon's focus path (syncSidebarWidth) rides the control conn with no
// fork; subcommand callers transparently fall back to a one-shot.
func listSidebarPanes() []SidebarPane {
	raw, err := tmuxQuery("list-panes", "-a", "-F",
		tmuxFormat("#{pane_id}", "#{pane_title}", "#{window_id}"))
	if err != nil {
		return nil
	}
	var result []SidebarPane
	for line := range strings.SplitSeq(raw, "\n") {
		parts := tmuxFields(line, 3)
		if len(parts) < 3 {
			continue
		}
		if sidebarTitles[parts[1]] {
			result = append(result, SidebarPane{PaneID: parts[0], WindowID: parts[2]})
		}
	}
	return result
}

// listSidebarPanesInWindow returns sidebar panes in a specific window.
func listSidebarPanesInWindow(windowID string) []SidebarPane {
	var result []SidebarPane
	for _, sp := range listSidebarPanes() {
		if sp.WindowID == windowID {
			result = append(result, sp)
		}
	}
	return result
}

// claudePaneInRows reports whether paneID is a tracked claude/codex card.
// Membership in the daemon's rows is authoritative for "is this a claude
// pane" - unlike the pane title, which the app can rewrite and which races
// sidebar setup.
func claudePaneInRows(rows []Row, paneID string) bool {
	if paneID == "" {
		return false
	}
	for _, r := range rows {
		if r.PaneID == paneID && (r.Kind == kindIntent || r.Kind == kindLocation) {
			return true
		}
	}
	return false
}

// attachedTerminalWindow returns the window_id the real attached terminal is
// viewing — the authoritative "window the user is looking at". Control-mode
// clients (the sidebar's own tmux -C conns + orphans from prior re-execs) are
// excluded: a focus hook firing in a control client's context would otherwise
// pin ActiveWindow to a window the user isn't viewing. That window stays
// window_active in its own session, so the per-session membership check can't
// tell it apart from the right one and never corrects it — the visible sidebar
// then sees windowActive=false and freezes. Most-recently-active wins when
// several real terminals are attached. "" when none are (all-detached).
func attachedTerminalWindow() string {
	_, window := attachedTerminalPane()
	return window
}

func attachedTerminalPane() (pane, window string) {
	raw, err := tmuxQuery("list-clients", "-F",
		tmuxFormat("#{client_activity}", "#{client_control_mode}", "#{window_id}", "#{pane_id}", "#{client_flags}"))
	if err != nil {
		return "", ""
	}
	return parseAttachedTerminal(raw)
}

// parseAttachedTerminal picks the most-recently-active real terminal's pane
// and window from `list-clients` output formatted as
// "activity FS control_mode FS window_id FS pane_id FS flags" per line. Pure for testability.
func parseAttachedTerminal(raw string) (pane, window string) {
	var bestActivity int64 = -1
	for line := range strings.SplitSeq(raw, "\n") {
		parts := tmuxFields(line, 5)
		if len(parts) < 5 {
			continue
		}
		if parts[1] != "0" || !strings.Contains(parts[4], "attached") {
			continue // control-mode client, or not attached
		}
		act, _ := strconv.ParseInt(parts[0], 10, 64)
		if act > bestActivity {
			bestActivity = act
			window, pane = parts[2], parts[3]
		}
	}
	return pane, window
}

// paneInWindow reports whether paneID has a card in the given window.
func paneInWindow(rows []Row, paneID, windowID string) bool {
	if paneID == "" || windowID == "" {
		return false
	}
	for _, r := range rows {
		if r.PaneID == paneID && r.Window == windowID {
			return true
		}
	}
	return false
}

// claudePaneInWindow returns the claude/codex card to treat as active for a
// window — the tmux-active one if present, else the first card in row order
// (stable list-panes ordering). "" when the window holds no claude card.
func claudePaneInWindow(rows []Row, windowID string) string {
	if windowID == "" {
		return ""
	}
	first := ""
	for _, r := range rows {
		if r.Window != windowID || r.PaneID == "" {
			continue
		}
		if r.Kind != kindIntent && r.Kind != kindLocation {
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

// windowNonSidebarPanesCSV returns sorted CSV of non-sidebar pane IDs in a window.
func windowNonSidebarPanesCSV(windowID string) string {
	raw, err := runTmux("list-panes", "-a", "-F",
		tmuxFormat("#{pane_id}", "#{pane_title}", "#{window_id}"))
	if err != nil {
		return ""
	}
	var panes []string
	for line := range strings.SplitSeq(raw, "\n") {
		parts := tmuxFields(line, 3)
		if len(parts) < 3 {
			continue
		}
		if parts[2] == windowID && !sidebarTitles[parts[1]] {
			panes = append(panes, parts[0])
		}
	}
	sort.Strings(panes)
	return strings.Join(panes, ",")
}

// saveSidebarWindowSnapshot saves window layout and pane list for restoration.
func saveSidebarWindowSnapshot(windowID, targetPane string) {
	layoutOption := sidebarWindowOption("layout", windowID)
	panesOption := sidebarWindowOption("panes", windowID)

	layoutTarget := windowID
	if targetPane != "" {
		layoutTarget = targetPane
	}

	layout, err := runTmux("display-message", "-p", "-t", layoutTarget, "#{window_layout}")
	if err == nil && strings.TrimSpace(layout) != "" {
		runTmux("set-option", "-g", layoutOption, strings.TrimSpace(layout))
	} else {
		runTmux("set-option", "-g", "-u", layoutOption)
	}

	panes := windowNonSidebarPanesCSV(windowID)
	if panes != "" {
		runTmux("set-option", "-g", panesOption, panes)
	} else {
		runTmux("set-option", "-g", "-u", panesOption)
	}
}

// clearSidebarWindowSnapshot removes saved layout/panes for a window.
func clearSidebarWindowSnapshot(windowID string) {
	runTmux("set-option", "-g", "-u", sidebarWindowOption("layout", windowID))
	runTmux("set-option", "-g", "-u", sidebarWindowOption("panes", windowID))
}

// restoreSidebarWindowSnapshot restores layout if panes haven't changed.
func restoreSidebarWindowSnapshot(windowID string) {
	layoutOption := sidebarWindowOption("layout", windowID)
	panesOption := sidebarWindowOption("panes", windowID)

	savedLayout := tmuxOption(layoutOption)
	savedPanes := tmuxOption(panesOption)
	currentPanes := windowNonSidebarPanesCSV(windowID)

	if savedLayout != "" && savedPanes != "" && currentPanes == savedPanes {
		runTmux("select-layout", "-t", windowID, savedLayout)
	}
	clearSidebarWindowSnapshot(windowID)
}

// clearSidebarStateOptions removes all per-window sidebar state options.
func clearSidebarStateOptions() {
	raw, err := runTmux("show-options", "-g")
	if err != nil {
		return
	}
	re := regexp.MustCompile(`^(@tmux_sidebar_(?:pane|creating|layout|panes|focus)_w\S+)`)
	for line := range strings.SplitSeq(raw, "\n") {
		if m := re.FindStringSubmatch(line); m != nil {
			runTmux("set-option", "-g", "-u", m[1])
		}
	}
}

// clearSidebarWindowStateOptions removes state options for a specific window.
func clearSidebarWindowStateOptions(windowID string) {
	runTmux("set-option", "-g", "-u", sidebarWindowOption("pane", windowID))
	runTmux("set-option", "-g", "-u", sidebarWindowOption("creating", windowID))
	runTmux("set-option", "-g", "-u", sidebarWindowOption("focus", windowID))
	clearSidebarWindowSnapshot(windowID)
}

type PaneRole struct {
	Role  string `json:"role"`
	Group string `json:"group"`
}

// sharedState holds all data synced across sidebar instances via shared file.
type sharedState struct {
	Cursor string `json:"cursor"`
	Active string `json:"active"`
	// ActiveWindow is the tmux window_id of the focused pane. Lets the
	// sidebar quiet-blue a Claude card that shares the live window even when
	// the focused pane is a non-Claude console (so the card isn't Active but
	// still sits in the window the user is working in).
	ActiveWindow string          `json:"active_window,omitempty"`
	LastActive   string          `json:"last_active,omitempty"`
	Rows         []Row           `json:"rows,omitempty"`
	PaneRows     []Row           `json:"pane_rows,omitempty"`
	Scrolloff    int             `json:"scrolloff"`
	UnreadPanes  map[string]bool `json:"unread,omitempty"`
	// DonePanes tracks panes that just transitioned running→idle and haven't
	// been visited yet. Set by the leader on transition; cleared by
	// cmdOnFocus when the user actually switches to the pane. Lives in
	// shared state (not just the leader's memory) so the sticky bit
	// survives leader switches and so the focus hook — which runs as a
	// separate sidebar-go invocation — can clear it directly.
	// Value is the unix-millis timestamp of the transition; used by the
	// "Nm ago" border label. Map presence still means "this pane is done".
	DonePanes map[string]int64    `json:"done_panes,omitempty"`
	PaneRoles map[string]PaneRole `json:"pane_roles,omitempty"`

	Rollup     map[string]Rollup `json:"rollup,omitempty"`
	PanesBusy  int               `json:"panes_busy,omitempty"`
	PanesTotal int               `json:"panes_total,omitempty"`

	DesktopSessions []DesktopSession `json:"desktop_sessions,omitempty"`

	// AskedPanes tracks panes where the last assistant message was a
	// question. Subset of DonePanes — both maps have the same timestamp.
	// The border label shows "asked 2m ago" instead of "done 2m ago".
	// Cleared alongside DonePanes by cmdOnFocus / active-state transitions.
	AskedPanes map[string]int64 `json:"asked_panes,omitempty"`
	// RunningPanes tracks the running-start unix-millis timestamp per
	// pane so the working border label can show the elapsed duration
	// ("crafting (2m) ⠋"). Set on first observation of Status=="running"
	// and cleared the moment the pane leaves running — flicker (running
	// → "" → running) intentionally resets the clock; debounce later if
	// it shows up in practice. Mirrors DonePanes' map-presence semantics.
	RunningPanes map[string]int64 `json:"running_panes,omitempty"`
	// ViewYOffset / ViewPinned: scroll position shared across sidebar
	// instances so switching tmux session/window doesn't snap the user to
	// a different viewable region. Only meaningful while ViewPinned=true
	// (user actively wheel-scrolled / Ctrl+D/U); a normal cursor nav
	// flips ViewPinned=false and every instance resumes cursor-tracking.
	ViewYOffset int  `json:"view_y_offset,omitempty"`
	ViewPinned  bool `json:"view_pinned,omitempty"`
	// ViewXOffset is the horizontal pan, in columns. The display wraps cards
	// to pane width + this offset and shows the window starting at it, so
	// panning right reveals text the pane width cut off. Shared for the same
	// reason as ViewYOffset; unlike it, cursor nav never resets it.
	ViewXOffset int `json:"view_x_offset,omitempty"`
	// HiddenSessions are tmux sessions the user hid from the sidebar via the
	// right-click workspace menu. View-only: filtered out of each instance's
	// rendered rows, but their panes/daemon refresh/hooks keep running. Seeded
	// from @tmux_sidebar_hidden_sessions at daemon boot; toggles update both.
	HiddenSessions []string `json:"hidden_sessions,omitempty"`
	// HiddenPanes are individual Claude panes the user hid via the right-click
	// pane menu. Same view-only semantics as HiddenSessions but keyed by tmux
	// pane id (%N). Persisted to @tmux_sidebar_hidden_panes and pruned of dead
	// ids on reload — in-server pane ids are monotonic, so a dropped id never
	// returns. Cleared globally by the pane menu's "Unhide all".
	HiddenPanes []string `json:"hidden_panes,omitempty"`
	// CollapsedPanes are Claude panes the user collapsed via the top-left card
	// button or right-click menu. Like HiddenPanes but the card stays in the
	// view as a one-line header instead of vanishing; the Rust display does the
	// actual collapse rendering. Persisted to @tmux_sidebar_collapsed_panes and
	// pruned of dead ids at boot the same way.
	CollapsedPanes []string `json:"collapsed_panes,omitempty"`
	// group name => "compact" | "hidden"; normal is never stored
	FollowerViews map[string]string `json:"follower_views,omitempty"`
	GroupWindows  *bool             `json:"group_windows,omitempty"`
	Timestamp     int64             `json:"ts"`
}

// readSharedState reads full shared state from disk.
func readSharedState() sharedState {
	data, err := sidebarstate.ReadRaw()
	if err != nil {
		return sharedState{}
	}
	var s sharedState
	if json.Unmarshal(data, &s) != nil {
		return sharedState{}
	}
	return s
}

// writeSharedState atomically writes full shared state and fans out a UDS
// doorbell to every peer listener. The doorbell is what makes fsnotify the
// *fallback* path: every existing writer (writeSharedCursorActive,
// publishRowsCmd, persistDonePanes, ...) goes through here, so peers wake
// in <1ms instead of waiting for kqueue (which drops bursty events on macOS).
// See docs/ipc-uds-notify.md.
func writeSharedState(s sharedState) {
	s.Timestamp = time.Now().UnixMilli()
	data, err := json.Marshal(s)
	if err != nil {
		return
	}
	_ = sidebarstate.WriteRaw(data)
}

// withSharedStateLock serializes read-modify-write of shared-state across
// every sidebar-* process AND every goroutine within one process. Without
// this, three known RMW sites (writeSharedCursorActive, persistDonePanes,
// publishRowsCmd) interleave and clobber each other — leader publishes
// fresh Rows, persistDonePanes reads pre-publish state, persistDonePanes
// writes back with stale Rows + new DonePanes, leader's fresh Rows lost.
func withSharedStateLock(fn func()) { sidebarstate.WithLock(fn) }

// writeSharedCursorActive writes cursor + active without overwriting rows.
// Skips the write entirely when both fields already match — every write
// triggers fsnotify in every peer sidebar, which wakes their Update loop.
// During a pane switch, tmux fires 5+ focus hooks; without this dedupe each
// hook would write identical values and storm the watcher channel.
//
// Also tracks LastActive: when active genuinely transitions (old != new and
// old non-empty), the prior active is promoted to LastActive. This is the
// single source of truth for the "◂ last active" hint — peer sidebars no
// longer derive it from local active-pane transitions, which used to diverge
// across instances depending on startup order and missed updates.
// activeWindow is the focused pane's tmux window_id; "" leaves the stored
// value untouched (callers reacting to a sidebar nav action don't know it).
func writeSharedCursorActive(cursor, active, activeWindow string) {
	withSharedStateLock(func() {
		s := readSharedState()
		winSame := activeWindow == "" || s.ActiveWindow == activeWindow
		if s.Cursor == cursor && s.Active == active && winSame {
			return
		}
		if active != s.Active && s.Active != "" {
			s.LastActive = s.Active
		}
		debugLog("writeActive[%s pid=%d]: active %s -> %s last=%s win=%s", argAt(1), os.Getpid(), s.Active, active, s.LastActive, activeWindow)
		s.Cursor = cursor
		s.Active = active
		if activeWindow != "" {
			s.ActiveWindow = activeWindow
		}
		writeSharedState(s)
	})
}

// runningSubagents returns the types of subagents in flight for the claude
// session in paneID, read from claude's own per-agent meta files
// (<project>/<sessionId>/subagents/agent-<id>.meta.json; `finished` appears
// when the agent ends). A dead session has none, so nothing outlives it.
// Scans only busy sessions: a running subagent keeps its parent `busy`.
func runningSubagents(paneID string) []string {
	sid := paneSessionID(paneID)
	if sid == "" {
		return nil
	}
	e := liveSessionEntry(sid)
	if e == nil || e.Cwd == "" || e.Status != "busy" {
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	dir := filepath.Join(home, ".claude", "projects", claudeProjectSlug(e.Cwd), sid, "subagents")
	return subagentMetas.running(dir, time.Now())
}

var nonAlnum = regexp.MustCompile(`[^A-Za-z0-9]`)

// claudeProjectSlug is claude's transcript dir name for a cwd: every
// non-alphanumeric byte becomes '-'.
func claudeProjectSlug(cwd string) string {
	return nonAlnum.ReplaceAllString(cwd, "-")
}

// subagentTTL drops an unfinished agent whose transcript went quiet this long:
// a crashed agent never writes `finished`.
const subagentTTL = 30 * time.Minute

// subagentMetaCache remembers finished meta files (they never change again),
// so a tick re-reads only the agents still running.
type subagentMetaCache struct {
	mu       sync.Mutex
	finished map[string]bool
}

var subagentMetas = &subagentMetaCache{finished: map[string]bool{}}

func (c *subagentMetaCache) running(dir string, now time.Time) []string {
	f, err := os.Open(dir)
	if err != nil {
		return nil
	}
	names, _ := f.Readdirnames(-1)
	f.Close()
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []string
	for _, name := range names {
		if !strings.HasSuffix(name, ".meta.json") {
			continue
		}
		path := filepath.Join(dir, name)
		if c.finished[path] {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var m struct {
			AgentType string `json:"agentType"`
			Finished  bool   `json:"finished"`
		}
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		if m.Finished {
			c.finished[path] = true
			continue
		}
		transcript := strings.TrimSuffix(path, ".meta.json") + ".jsonl"
		if info, err := os.Stat(transcript); err == nil && now.Sub(info.ModTime()) > subagentTTL {
			continue
		}
		if endsInterrupted(transcript) {
			continue
		}
		if m.AgentType != "" {
			out = append(out, m.AgentType)
		}
	}
	return out
}

// endsInterrupted reports whether a subagent transcript's last line is claude's
// interrupt marker. A stopped agent (TaskStop, Esc) writes that line and never
// sets `finished` in its meta. Not cached: a stopped agent can be resumed.
func endsInterrupted(transcript string) bool {
	f, err := os.Open(transcript)
	if err != nil {
		return false
	}
	defer f.Close()
	const tail = 4096
	info, err := f.Stat()
	if err != nil {
		return false
	}
	off := max(info.Size()-tail, 0)
	buf := make([]byte, info.Size()-off)
	if _, err := f.ReadAt(buf, off); err != nil {
		return false
	}
	buf = bytes.TrimRight(buf, "\n")
	last := buf[bytes.LastIndexByte(buf, '\n')+1:]
	return bytes.Contains(last, []byte(`"[Request interrupted by user`))
}

func (c *subagentMetaCache) reset() {
	c.mu.Lock()
	c.finished = map[string]bool{}
	c.mu.Unlock()
}

// livePaneSet returns the set of pane_ids tmux currently knows about. Empty
// when tmux is down or the query failed — callers must treat empty as "no
// evidence" and reap nothing.
func livePaneSet() map[string]bool {
	live := make(map[string]bool)
	out, err := runTmux("list-panes", "-a", "-F", "#{pane_id}")
	if err != nil {
		return live
	}
	for line := range strings.SplitSeq(out, "\n") {
		if line != "" {
			live[line] = true
		}
	}
	return live
}

// writtenAfter reports whether the dir entry was last written after t. An entry
// we cannot stat is treated as fresh — losing a live pane's state file is worse
// than leaving an orphan for one more tick.
func writtenAfter(e os.DirEntry, t time.Time) bool {
	info, err := e.Info()
	return err != nil || info.ModTime().After(t)
}

// clearSharedDone removes a pane from the shared done set. Reached from the
// clear_done intent, i.e. a daemon goroutine racing reloadTree's row publish:
// the read and the write must sit inside one lock or the write lands with rows
// read before the publish and silently reverts them.
func clearSharedDone(paneID string) {
	withSharedStateLock(func() {
		s := readSharedState()
		if _, ok := s.DonePanes[paneID]; !ok {
			return
		}
		delete(s.DonePanes, paneID)
		delete(s.AskedPanes, paneID)
		writeSharedState(s)
	})
}

// activePaneID returns the currently-active main pane, preferring shared
// state over the legacy tmux option. The UDS doorbell makes shared state
// the source of truth on the focus path; the option lookup is kept as a
// cold-start fallback (cmdToggle and the various user-action writers still
// keep it populated, so it works before the first focus event lands).
//
// Hot path was a tmux fork (~50ms); now it's a single file read (~1ms).
// Across the five reader sites that used to call this every render tick,
// that's the difference between sidebar refresh feeling instant and lagging.
func activePaneID() string {
	if a := readSharedState().Active; a != "" {
		return a
	}
	return tmuxOption("@tmux_sidebar_main_pane")
}

// writeSharedCursor moves the cursor and leaves the active pane alone. Active
// must be re-read inside the lock: reading it first and passing it back in
// (what the cursor intent used to do) republishes a stale active pane whenever
// a focus event lands between the read and the write.
func writeSharedCursor(cursor string) {
	withSharedStateLock(func() {
		s := readSharedState()
		if s.Cursor == cursor {
			return
		}
		s.Cursor = cursor
		writeSharedState(s)
	})
}
