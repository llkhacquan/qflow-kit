package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// Row kinds for the flat card layout.
const (
	kindSession    = "session"
	kindIntent     = "intent"
	kindIntentCont = "intent_cont"
	kindLocation   = "location"
	kindGit        = "git"
	kindSpacer     = "spacer"
	kindBorderTop  = "border_top" // ╭───╮
	kindBorderMid  = "border_mid" // ├───┤
	kindBorderBot  = "border_bot" // ╰───╯
	kindPreview    = "preview"    // last output preview line
	kindRollup     = "rollup"     // leader card: follower counts, text drawn client-side
)

// isCardRow returns true for row kinds that belong to a card (inside borders).
func isCardRow(kind string) bool {
	return kind == kindIntent || kind == kindIntentCont || kind == kindLocation || kind == kindGit || kind == kindPreview || kind == kindRollup
}



// Row represents a single display row in the sidebar.
type Row struct {
	Kind    string `json:"kind"`
	Text    string `json:"text"`
	PaneID  string `json:"pane_id,omitempty"`
	Session string `json:"session,omitempty"`
	Window  string `json:"window,omitempty"`
	// set on intent rows only: the Rust pill reads the follower's task name and PR line there
	WindowName string `json:"window_name,omitempty"`
	PR         string `json:"pr,omitempty"`
	Active  bool   `json:"active,omitempty"`
	Status  string `json:"status,omitempty"`
	// Asked is true when status is "done" or "waiting" but the last assistant message
	// was a question. Border label shows "asked 2m ago" instead of "2m ago".
	Asked bool `json:"asked,omitempty"`
	// Verb is Claude's live status word ("Crafting…", "Pondering…", …)
	// captured at load time. Render reads it off the location row to draw
	// the border label.
	Verb string `json:"verb,omitempty"`
	// StatusSince is the unix-millis timestamp when the current Status
	// was first observed, so the border label can show "Nm ago" relative
	// to now. Currently populated for Status=="done" (running→idle
	// transition); the field is general so future states (running start
	// time, needs-input asking duration) can reuse it. Zero when unknown.
	StatusSince int64 `json:"status_since,omitempty"`
	AgentsOnly  bool  `json:"agents_only,omitempty"`
	// Title is the short card title on border rows ("<ws icon> repo · worktree"),
	// for display modes that do not want the path in Text. Empty outside git.
	Title string `json:"title,omitempty"`
	OpenQ int    `json:"open_q,omitempty"`
	// Asking, ContextUsed and ContextTier are set on the intent row only.
	Asking      bool   `json:"asking,omitempty"`
	ContextUsed int    `json:"context_used,omitempty"`
	ContextTier string `json:"context_tier,omitempty"`
}

func turnEnded(prev, status string) bool {
	return prev == "running" && (status == "" || status == "waiting")
}

// lastActiveWindows is set by loadTree to the set of window_ids with
// window_active=1 (one per attached session). The daemon's reloadTree
// uses it to detect and correct stale ActiveWindow after focus-hook races.
var lastActiveWindows map[string]bool

// RawPane holds data from tmux list-panes.
type RawPane struct {
	Session      string
	WindowID     string
	WindowIndex  int
	WindowName   string
	PaneID       string
	Command      string
	Title        string
	Active       bool
	Path         string
	ProgramState string
	State        *PaneState
	App          string
}

func sessionIcon(name string) string {
	if icon, ok := Cfg().Icons.Sessions[name]; ok {
		return icon
	}
	return ""
}

const (
	intentPrefix     = "  󰧑 "
	intentContPrefix = "    "
	previewPrefix    = "  "
)


// paneCapture holds cached capture-pane output for a single pane.
type paneCapture struct {
	short string // -S -6 (status bar)
	long  string // -S -100 (status detection)
}

// capturedPanes is the current batch of captured pane content.
//
// Concurrency: prefetchPaneCaptures replaces the whole map at the top of
// loadTree, then getCapturedPane reads it from the same loadTree pass.
// Two loadTree goroutines can overlap (slow tick + next tick) — without
// the mutex the swap-vs-read pair triggers Go's "concurrent map read and
// map write" fatal trap, identical shape to the claudeSignalsCache crash
// we caught in production. RWMutex: read-heavy on getCapturedPane.
var (
	capturedPanes   map[string]*paneCapture
	capturedPanesMu sync.RWMutex
)

// prefetchPaneCaptures runs capture-pane for all pane IDs in parallel.
// Single capture per pane (-S -100); short view derived by taking last 6 lines.
func prefetchPaneCaptures(paneIDs []string) {
	result := make(map[string]*paneCapture, len(paneIDs))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, id := range paneIDs {
		wg.Add(1)
		pid := id
		safeGo("tree.prefetchPaneCapture", func() {
			defer wg.Done()
			pc := &paneCapture{}
			if out, err := tmuxQuery("capture-pane", "-pt", pid, "-S", "-20", "-J"); err == nil {
				out = trimTrailingBlankLines(out)
				pc.long = out
				pc.short = lastNLines(out, 6)
			}
			mu.Lock()
			result[pid] = pc
			mu.Unlock()
		})
	}
	wg.Wait()
	capturedPanesMu.Lock()
	capturedPanes = result
	capturedPanesMu.Unlock()
}

// Claude draws inline, so a tall pane with short output leaves blank rows
// under the UI; untrimmed, every bottom-N window lands on those blanks.
func trimTrailingBlankLines(s string) string {
	lines := strings.Split(s, "\n")
	end := len(lines)
	for end > 0 && strings.TrimSpace(lines[end-1]) == "" {
		end--
	}
	return strings.Join(lines[:end], "\n")
}

func lastNLines(s string, n int) string {
	s = strings.TrimRight(s, "\n")
	if s == "" {
		return ""
	}
	lines := strings.Split(s, "\n")
	if len(lines) <= n {
		return s
	}
	return strings.Join(lines[len(lines)-n:], "\n")
}

// getCapturedPane returns cached capture for a pane, or empty.
func getCapturedPane(paneID string) *paneCapture {
	capturedPanesMu.RLock()
	defer capturedPanesMu.RUnlock()
	if capturedPanes == nil {
		return nil
	}
	return capturedPanes[paneID]
}

// hasPaneCapture reports whether this refresh has non-empty capture content
// for a pane. Callers use it to tell "poll saw a blank screen" (real signal)
// apart from "poll had no data" (capture failed) before acting on the scan.
func hasPaneCapture(paneID string) bool {
	pc := getCapturedPane(paneID)
	return pc != nil && (pc.long != "" || pc.short != "")
}

// truncatePath shortens a path from the left to fit maxLen.
// ~/work/org/repo/worktree/fast → …/repo/worktree/fast
// shortTitle names a git checkout by repo, plus the worktree name for a `wt`
// worktree (<repo>/worktree/<name>), led by its workspace icon.
func shortTitle(gitRoot string) string {
	repo, wt := filepath.Base(gitRoot), ""
	if parent := filepath.Dir(gitRoot); filepath.Base(parent) == "worktree" {
		repo, wt = filepath.Base(filepath.Dir(parent)), filepath.Base(gitRoot)
	}
	title := repo
	if ws := Cfg().MatchWorkspace(resolvePath(gitRoot)); ws != nil {
		if icon := strings.TrimPrefix(ws.Icon, "~/"); icon != "" {
			title = icon + " " + repo
		}
	}
	if wt != "" {
		title += " · " + wt
	}
	return title
}

func truncatePath(path string, maxLen int) string {
	parts := strings.Split(path, "/")

	// Collapse workspace prefix to its icon.
	// path may be tilde-prefixed (~/work/...) so resolve before matching.
	absPath := resolvePath(expandHome(path))
	if ws := Cfg().MatchWorkspace(absPath); ws != nil && ws.Icon != "" {
		prefix := resolvePath(expandHome(ws.Path))
		if after, ok := strings.CutPrefix(absPath, prefix); ok {
			trimmed := strings.TrimPrefix(after, "/")
			if trimmed != "" {
				parts = append([]string{ws.Icon}, strings.Split(trimmed, "/")...)
			} else {
				parts = []string{ws.Icon}
			}
		}
	}
	// Always collapse /worktree/ to a git-branch icon
	for i, p := range parts {
		if p == "worktree" {
			parts[i] = "\ue725" // nerd font: git-branch
		}
	}
	collapsed := strings.Join(parts, "/")
	if len([]rune(collapsed)) <= maxLen {
		return collapsed
	}

	// Try removing leading segments until it fits. i is the first segment kept,
	// so i=1 sheds exactly one.
	for i := 1; i < len(parts); i++ {
		candidate := "…/" + strings.Join(parts[i:], "/")
		if len([]rune(candidate)) <= maxLen {
			return candidate
		}
	}
	// Last resort: the last segment alone, ellipsis dropped if even that
	// doesn't fit.
	return parts[len(parts)-1]
}

// wrapText word-wraps plain text to fit a given width.
//
// Widths are measured in terminal columns, not runes: a CJK rune draws two.
// Counting runes packed twice the budget onto a line and ran it under the card
// wall. Mirrors the Rust client's visible_width.
func wrapText(text string, maxWidth int) []string {
	if maxWidth <= 0 {
		return []string{text}
	}
	words := strings.Fields(text)
	var lines []string
	var current string
	for _, word := range words {
		if current == "" {
			current = word
		} else if lipgloss.Width(current)+1+lipgloss.Width(word) <= maxWidth {
			current += " " + word
		} else {
			lines = append(lines, current)
			current = word
		}
	}
	if current != "" {
		lines = append(lines, current)
	}
	return lines
}

// wrapIntent word-wraps intent text to fit sidebar width. Widths are terminal
// columns, not runes — see wrapText.
func wrapIntent(intent string, sidebarWidth int) []string {
	firstMax := sidebarWidth - lipgloss.Width(intentPrefix)
	contMax := sidebarWidth - lipgloss.Width(intentContPrefix)
	if firstMax <= 0 || contMax <= 0 {
		return []string{intentPrefix + intent}
	}

	words := strings.Fields(intent)
	var lines []string
	var current string
	maxLen := firstMax

	for _, word := range words {
		if current == "" {
			current = word
		} else if lipgloss.Width(current)+1+lipgloss.Width(word) <= maxLen {
			current = current + " " + word
		} else {
			prefix := intentPrefix
			if len(lines) > 0 {
				prefix = intentContPrefix
			}
			lines = append(lines, prefix+current)
			current = word
			maxLen = contMax
		}
	}
	if current != "" {
		prefix := intentPrefix
		if len(lines) > 0 {
			prefix = intentContPrefix
		}
		lines = append(lines, prefix+current)
	}
	if len(lines) == 0 {
		return []string{intentPrefix + intent}
	}
	return lines
}

// loadTree loads all Claude panes and builds flat card rows.
func loadTree() []Row {
	readPathPidAlive.reset()
	// Taken before the pane list: a pane born after this point is absent from
	// livePanes, and loadPaneStates must not delete the state file it just
	// wrote. Same guard reapOrphanStateFiles uses.
	snapshotAt := time.Now()
	raw, err := tmuxQuery(
		"list-panes", "-a", "-F",
		tmuxFormat("#{session_name}", "#{window_id}", "#{window_index}", "#{window_name}",
			"#{pane_id}", "#{pane_current_command}", "#{pane_title}", "#{pane_active}",
			"#{pane_current_path}", "#{window_active}", "#{pane_program_state}"),
	)
	if err != nil {
		return nil
	}

	livePanes := make(map[string]bool)
	var allPanes []RawPane
	activeWindows := make(map[string]bool)

	for line := range strings.SplitSeq(raw, "\n") {
		if line == "" {
			continue
		}
		parts := tmuxFields(line, 11)
		if len(parts) < 8 {
			continue
		}
		panePath := ""
		if len(parts) > 8 {
			panePath = parts[8]
		}
		winIdx, _ := strconv.Atoi(parts[2])
		paneID := parts[4]
		paneActive := parts[7] == "1"
		windowActive := len(parts) > 9 && parts[9] == "1"
		programState := ""
		if len(parts) > 10 {
			programState = parts[10]
		}
		livePanes[paneID] = true

		if windowActive {
			activeWindows[parts[1]] = true
		}

		// Skip sidebar panes
		if sidebarTitles[parts[6]] {
			continue
		}

		allPanes = append(allPanes, RawPane{
			Session:      parts[0],
			WindowID:     parts[1],
			WindowIndex:  winIdx,
			WindowName:   parts[3],
			PaneID:       paneID,
			Command:      parts[5],
			Title:        parts[6],
			Active:       paneActive,
			Path:         panePath,
			ProgramState: programState,
		})
	}
	lastActiveWindows = activeWindows

	// Load pane state files
	paneStates := loadPaneStates(livePanes, snapshotAt)

	// Filter to Claude/Codex panes only
	var filtered []RawPane
	for i := range allPanes {
		state := paneStates[allPanes[i].PaneID]
		app := liveAgentApp(allPanes[i].PaneID, allPanes[i].Command, allPanes[i].Title, state)
		if app == "claude" || app == "codex" {
			allPanes[i].State = state
			allPanes[i].App = app
			filtered = append(filtered, allPanes[i])
		}
	}

	// Capture is about to be re-prefetched, so any cached terminal
	// signals from the previous pass are stale.
	resetClaudeSignalsCache()

	// Prefetch git info + pane captures in parallel.
	//
	// Paths must be the same effectivePath the card reads below (claudeCwd for
	// both): prefetching pane_current_path while rendering Claude's cwd is a
	// guaranteed cache miss, which renders 0/0 counts and drops gitInfo into a
	// serial fork per card.
	paths := make([]string, len(filtered))
	paneIDs := make([]string, len(filtered))
	for i, p := range filtered {
		paths[i] = claudeCwd(p.PaneID, p.Path)
		paneIDs[i] = p.PaneID
	}
	// Run git info, git-status, and capture-pane prefetches concurrently.
	// safeGo: a panic in any prefetch (e.g. cache map race) would otherwise
	// kill the whole sidebar process — bubbletea's Cmd recover doesn't
	// reach inner goroutines spawned from a Cmd. Recovery + log instead.
	var prefetchWg sync.WaitGroup
	prefetchWg.Add(3)
	safeGo("tree.prefetchGitInfo", func() { defer prefetchWg.Done(); prefetchGitInfo(paths) })
	safeGo("tree.prefetchGitStatusCounts", func() {
		defer prefetchWg.Done()
		dirtyPaths := filterDirtyGitPaths(paths)
		if len(dirtyPaths) > 0 {
			prefetchGitStatusCounts(dirtyPaths)
		}
	})
	safeGo("tree.prefetchPaneCaptures", func() { defer prefetchWg.Done(); prefetchPaneCaptures(paneIDs) })
	prefetchWg.Wait()

	// GH PR prefetch: fire-and-forget. Gated on ShowPR — the read path below is
	// too, and fetching what nobody renders just burns API quota.
	if Cfg().Card.ShowPR {
		safeGo("tree.prefetchGHPR", func() {
			var refs []BranchRef
			for _, p := range paths {
				root := gitRootFor(p)
				_, branch := gitInfo(p)
				if root != "" && branch != "" {
					refs = append(refs, BranchRef{Root: root, Branch: branch})
				}
			}
			prefetchGHPR(refs)
		})
	}

	// Sort by session order, then window index
	order := configuredSessionOrder()
	orderMap := make(map[string]int, len(order))
	for i, name := range order {
		orderMap[name] = i
	}
	fallback := len(order)
	slices.SortFunc(filtered, func(a, b RawPane) int {
		ai, aok := orderMap[a.Session]
		if !aok {
			ai = fallback
		}
		bi, bok := orderMap[b.Session]
		if !bok {
			bi = fallback
		}
		if ai != bi {
			return ai - bi
		}
		if a.Session != b.Session {
			return strings.Compare(a.Session, b.Session)
		}
		return a.WindowIndex - b.WindowIndex
	})
	filtered = groupFollowerPanes(filtered)

	// Build card rows — each card is an independent box.
	//
	// Rows carry ONE logical field each, unwrapped: the daemon serves every
	// display client at once and they can have different pane widths, so it
	// cannot pick a wrap width that is right for all of them. Clients wrap to
	// their own viewport (Rust: ui/wrap.rs; --dump-render: wrapRows below).
	var rows []Row

	// Path cap for the card's border label. Not a wrap width — truncatePath
	// only needs a bound loose enough to keep its collapse rules (~/work/<org>
	// → icon, /worktree → branch glyph, …/ shortening) from pre-trimming the
	// branch tail. The client's marquee handles real overflow at draw time.
	pathCap := configuredSidebarWidth() * 4

	// Read last Claude pane for "(last)" indicator
	// ⏎ glyph marks the previously-active Claude pane. Reads
	// sharedState.LastActive (same source as the ◂ body glyph) so the two
	// markers stay in sync. The old @tmux_sidebar_last_claude_pane option
	// drifted because focusCursorPaneCmd's early-return guard prevented
	// cmdOnFocus from updating it on cursor-driven Enters.
	ss := readSharedState()
	lastClaudePane := ss.LastActive

	// Sticky "done" plumbing.
	//
	// prevStatus comes from previously-published rows so we can spot the
	// running→idle edge. Sourcing prev from shared rows (instead of a
	// per-process map) keeps detection alive across leader switches —
	// the perf change moved loadTree to whichever sidebar's window is
	// active, so per-process state would reset on every window-switch.
	//
	// donePanes is the actual sticky set, also in shared state. It's
	// cleared by cmdOnFocus (the focus hook runs as a separate sidebar-go
	// invocation, so it needs a shared mutation point — not a leader
	// in-memory map). This separation is what makes the badge survive
	// the user being on the pane during the transition: pane.Active is
	// no longer treated as an auto-clear.
	prevStatus := map[string]string{}
	for _, r := range ss.Rows {
		if r.PaneID != "" && (r.Kind == kindLocation || r.Kind == kindIntent) && r.Status != "" {
			prevStatus[r.PaneID] = r.Status
		}
	}
	donePanes := ss.DonePanes
	if donePanes == nil {
		donePanes = map[string]int64{}
	}
	askedPanes := ss.AskedPanes
	if askedPanes == nil {
		askedPanes = map[string]int64{}
	}
	runningPanes := ss.RunningPanes
	if runningPanes == nil {
		runningPanes = map[string]int64{}
	}
	// The maps above are an unlocked snapshot taken ~half a second before the
	// write-back, so writing them whole would revert a clear_done that landed
	// meanwhile (the badge would re-stick with no focus event left to clear it).
	// Only this pass's own edits are persisted.
	sticky := newStickyDelta()
	sticky.dropDead(livePanes, donePanes, askedPanes, runningPanes)

	paneGHKeys := make(map[string]string, len(filtered))
	for _, pane := range filtered {
		// Top border with path (shortened with ~ then truncated to fit).
		// Prefer Claude's project directory (from the feed entry) over
		// tmux pane_current_path - the shell CWD can differ when claude
		// was launched from a different repo than it's working in.
		effectivePath := claudeCwd(pane.PaneID, pane.Path)
		_, branch := gitInfo(effectivePath)
		gitRoot := ""
		if branch != "" {
			gitRoot = gitRootFor(effectivePath)
			paneGHKeys[pane.PaneID] = ghCacheKey(gitRoot, branch)
		}
		displayPath := effectivePath
		if home, err := os.UserHomeDir(); err == nil && strings.HasPrefix(displayPath, home) {
			displayPath = "~" + displayPath[len(home):]
		}
		borderLabel := ""
		if displayPath != "" {
			// Only show marker for "last claude" pane; no folder icon.
			prefix := ""
			if pane.PaneID == lastClaudePane {
				prefix = "⏎ "
			}
			displayPath = truncatePath(displayPath, pathCap)
			borderLabel = " " + prefix + displayPath + " "
		}
		title := ""
		if gitRoot != "" {
			title = shortTitle(gitRoot)
			if pane.PaneID == lastClaudePane {
				title = "⏎ " + title
			}
		}
		rows = append(rows, Row{Kind: kindBorderTop, Text: borderLabel, Title: title})

		// Compute status up front — used for the location badge below and
		// to swap the intent line for a whimsical verb while running.
		fe := feedForPane(pane.PaneID)
		status := programPaneStatus(pane.ProgramState, pane.PaneID)
		if status == "" {
			status = paneStatusWithFeed(fe, pane.PaneID, pane.Command, pane.Title, pane.State)
		}

		// Sticky "done" — when a pane transitions running→idle we flag it
		// so the user notices the turn finished (✅ badge + yellow band).
		// The flag clears on cmdOnFocus when the user actually switches
		// to the pane. Active claude states (running/needs-input/error)
		// also clear it — claude resumed, no point flagging "done".
		// The map value is the transition timestamp (unix-millis), used
		// by the border label to render "Nm ago" relative to now.
		prev := prevStatus[pane.PaneID]
		if turnEnded(prev, status) {
			now := time.Now().UnixMilli()
			donePanes[pane.PaneID] = now
			sticky.set(sticky.done, pane.PaneID, now)
			if fe != nil && fe.Asked {
				askedPanes[pane.PaneID] = now
				sticky.set(sticky.asked, pane.PaneID, now)
			}
		}
		if status == "running" || status == "needs-input" || status == "error" {
			if _, ok := donePanes[pane.PaneID]; ok {
				delete(donePanes, pane.PaneID)
				sticky.del(sticky.done, pane.PaneID)
			}
			if _, ok := askedPanes[pane.PaneID]; ok {
				delete(askedPanes, pane.PaneID)
				sticky.del(sticky.asked, pane.PaneID)
			}
		}
		if status == "" {
			if _, isDone := donePanes[pane.PaneID]; isDone {
				status = "done"
			}
		}

		// Surface Claude's live status verb ("Crafting…", "Pondering…",
		// "Combobulating…") when the pane is mid-response. Try first
		// regardless of status: newer Claude versions stopped printing
		// "esc to interrupt" so the legacy running-detection paths miss
		// the active state, but the verb-with-tokens line is itself a
		// reliable "actively generating" signal — promote to running
		// whenever we find a verb.
		verb := ""
		if fe != nil {
			verb = fe.Verb
		} else if verb = extractClaudeWorkingVerb(pane.PaneID); verb != "" && status == "" {
			status = "running"
		}
		agentsOnly := status == "running" && fe != nil && fe.Status == "idle"

		// Sticky running-start timestamp — set on first observation,
		// cleared the moment the pane leaves running. Drives the
		// "(2m)" suffix on the working border label.
		if status == "running" {
			if _, ok := runningPanes[pane.PaneID]; !ok {
				now := time.Now().UnixMilli()
				runningPanes[pane.PaneID] = now
				sticky.set(sticky.running, pane.PaneID, now)
			}
		} else if _, ok := runningPanes[pane.PaneID]; ok {
			delete(runningPanes, pane.PaneID)
			sticky.del(sticky.running, pane.PaneID)
		}
		// Two dynamic card lines, swapped by render position:
		//  * headline (bold, top): the live tool action ("⚡ …") = current
		//    job, when the pane is running. Falls back to the task title
		//    when idle (no live action to show).
		//  * task title ("brain" / last user task): the user's actual task.
		//    Sources tried in order, first non-empty wins:
		//      1. AI-summarized title (sidebar-feed mod)
		//      2. Claude Code's pane_title (frozen at boot, stale after /clear)
		//      3. Agent name — last resort.
		//    When a live job takes the headline, the title drops to the
		//    preview slot below (see secondaryTitle further down).
		// Data sources are unchanged — this is purely a render-order swap.
		intent := sessionTitle(fe) // task title ("brain" / last user task)
		jobLine := ""                           // live tool action ("⚡ …" / current job)
		if Cfg().Card.ShowIntent {
			jobLine = cardJobLine(status, agentsOnly, fe)
		}
		if intent == "" {
			intent = extractClaudeIntent(pane.Title)
		}
		if intent == "" {
			intent = Cfg().Agent.Name
		}
		// The title reaches Row.Text raw now that the daemon no longer wraps it
		// (wrapIntent's strings.Fields used to eat control runes). cmdWindowName
		// pipes Row.Text into a tmux window name, where a newline is a break.
		intent = sanitizeIntentBody(intent)
		// Swap: current job takes the headline when present; the task title
		// drops to the preview slot rendered below git/context.
		secondaryTitle := ""
		if jobLine != "" {
			// Job headline already carries its own ⚡ icon — emit directly, no
			// wrapIntent (which would prepend the brain glyph, doubling up as
			// "🧠 ⚡ …"). previewPrefix aligns it to the card body indent.
			rows = append(rows, Row{
				Kind:    kindIntent,
				Text:    previewPrefix + jobLine,
				PaneID:  pane.PaneID,
				Session: pane.Session,
				Window:  pane.WindowID,
				WindowName: pane.WindowName,
			})
			secondaryTitle = intent // task title drops below, keeps the brain glyph
		} else {
			// Idle: the task title is the headline, brain-prefixed as before.
			rows = append(rows, Row{
				Kind:    kindIntent,
				Text:    intentPrefix + intent,
				PaneID:  pane.PaneID,
				Session: pane.Session,
				Window:  pane.WindowID,
				WindowName: pane.WindowName,
			})
		}

		cardCfg := Cfg().Card

		var gitParts []string
		if cardCfg.ShowGit {
			if branch != "" {
				gitParts = append(gitParts, "🌿 "+branch)
			}
			_, unpushed := gitStatusCounts(effectivePath)
			if unpushed > 0 {
				gitParts = append(gitParts, fmt.Sprintf("%d unpushed", unpushed))
			}
		}

		prLine := ""
		if cardCfg.ShowPR {
			prLine = ghCardPRLine(gitRoot, branch)
		}
		var prParts []string
		if prLine != "" {
			prParts = append(prParts, prLine)
		}

		for _, lineParts := range [][]string{gitParts, prParts} {
			if len(lineParts) == 0 {
				continue
			}
			rows = append(rows, Row{
				Kind:    kindPreview,
				Text:    previewPrefix + strings.Join(lineParts, " · "),
				PaneID:  pane.PaneID,
				Session: pane.Session,
				Window:  pane.WindowID,
			})
		}

		if fe != nil {
			if ctxLine := contextRowText(fe); cardCfg.ShowContext && ctxLine != "" {
				rows = append(rows, Row{
					Kind:    kindPreview,
					Text:    previewPrefix + ctxLine,
					PaneID:  pane.PaneID,
					Session: pane.Session,
					Window:  pane.WindowID,
				})
			}

			// Swapped lower slot: the task title, demoted here because the
			// live job took the headline above. Keeps the brain glyph so
			// the line still reads as the task. Empty when idle — the
			// title already occupies the headline.
			if secondaryTitle != "" {
				rows = append(rows, Row{
					Kind:    kindPreview,
					Text:    intentPrefix + secondaryTitle,
					PaneID:  pane.PaneID,
					Session: pane.Session,
					Window:  pane.WindowID,
				})
			}

			if cardCfg.ShowShells {
				if shells := extractClaudeShells(pane.PaneID); shells > 0 {
					noun := "shells"
					if shells == 1 {
						noun = "shell"
					}
					badge := fmt.Sprintf("🐚 %d %s", shells, noun)
					rows = append(rows, Row{
						Kind:    kindPreview,
						Text:    previewPrefix + badge,
						PaneID:  pane.PaneID,
						Session: pane.Session,
						Window:  pane.WindowID,
					})
				}
			}

			if cardCfg.ShowSubagents {
				if agents := runningSubagents(pane.PaneID); len(agents) > 0 {
					badge := fmt.Sprintf("🤖 %d: %s", len(agents), strings.Join(agents, ", "))
					rows = append(rows, Row{
						Kind:    kindPreview,
						Text:    previewPrefix + badge,
						PaneID:  pane.PaneID,
						Session: pane.Session,
						Window:  pane.WindowID,
					})
				}
			}
		}

		var statusSince int64
		switch status {
		case "done":
			statusSince = donePanes[pane.PaneID]
		case "running":
			statusSince = runningPanes[pane.PaneID]
		}
		_, isAsked := askedPanes[pane.PaneID]

		// Attach status metadata to the first intent row (always present)
		// so border rendering sees it regardless of which optional lines
		// are enabled. Scan backward from current position to find it.
		for j := len(rows) - 1; j >= 0; j-- {
			if rows[j].PaneID == pane.PaneID && rows[j].Kind == kindIntent {
				rows[j].Active = pane.Active
				rows[j].Status = status
				rows[j].Asked, rows[j].Asking = askState(status, isAsked)
				rows[j].ContextUsed = feedContextUsed(fe)
				rows[j].ContextTier = contextTier(rows[j].ContextUsed)
				rows[j].Verb = verb
				rows[j].AgentsOnly = agentsOnly
				rows[j].StatusSince = statusSince
				rows[j].OpenQ = qboardOpenForPane(pane.PaneID)
				rows[j].PR = prLine
				break
			}
		}

		if cardCfg.ShowLocation {
			icon := sessionIcon(pane.Session)
			bdg := badgeForStatus(status)
			location := fmt.Sprintf("  %s %s:%s", icon, pane.Session, pane.WindowName)
			if bdg != "" {
				location += "  " + bdg
			}
			rows = append(rows, Row{
				Kind:    kindLocation,
				Text:    location,
				PaneID:  pane.PaneID,
				Session: pane.Session,
				Window:  pane.WindowID,
			})
		}

		// Bottom border
		rows = append(rows, Row{Kind: kindBorderBot})
	}

	// Persist DonePanes/RunningPanes mutations. publishRowsCmd writes Rows
	// separately; keeping these as a one-off write here means we don't
	// have to thread the sets through rowsLoadedMsg. One lock + one write
	// covers both maps — every shared-state write storms fsnotify on peer
	// sidebars, so coalescing them halves the wakeup count.
	persistStickyTimestamps(sticky)
	setGHPaneKeys(paneGHKeys)

	if roleOf := paneRoleOf(); roleOf != nil {
		rows = addRollupRows(rows, roleOf)
	}

	if isGroupWindows() {
		rows = groupWindowBorders(rows)
	}

	return rows
}

// stickyEdits are one loadTree pass's changes to a sticky map: entries to write
// and entries to remove, applied to whatever the map holds at write time.
type stickyEdits struct {
	set map[string]int64
	del map[string]bool
}

type stickyDelta struct {
	done    *stickyEdits
	asked   *stickyEdits
	running *stickyEdits
}

func newStickyDelta() stickyDelta {
	mk := func() *stickyEdits {
		return &stickyEdits{set: map[string]int64{}, del: map[string]bool{}}
	}
	return stickyDelta{done: mk(), asked: mk(), running: mk()}
}

func (stickyDelta) set(e *stickyEdits, pane string, ts int64) {
	e.set[pane] = ts
	delete(e.del, pane)
}

func (stickyDelta) del(e *stickyEdits, pane string) {
	e.del[pane] = true
	delete(e.set, pane)
}

// dropDead removes entries for panes tmux no longer lists. tmux reuses pane ids
// after a server restart, so a kept entry would show a new pane as done.
func (d stickyDelta) dropDead(live map[string]bool, done, asked, running map[string]int64) {
	for _, p := range []struct {
		m map[string]int64
		e *stickyEdits
	}{{done, d.done}, {asked, d.asked}, {running, d.running}} {
		for pane := range p.m {
			if !live[pane] {
				delete(p.m, pane)
				d.del(p.e, pane)
			}
		}
	}
}

func (d stickyDelta) empty() bool {
	for _, e := range []*stickyEdits{d.done, d.asked, d.running} {
		if len(e.set) > 0 || len(e.del) > 0 {
			return false
		}
	}
	return true
}

// apply merges the edits into m, returning the map (allocated on demand) and
// whether anything actually changed.
func (e *stickyEdits) apply(m map[string]int64) (map[string]int64, bool) {
	changed := false
	for k, v := range e.set {
		if cur, ok := m[k]; ok && cur == v {
			continue
		}
		if m == nil {
			m = map[string]int64{}
		}
		m[k] = v
		changed = true
	}
	for k := range e.del {
		if _, ok := m[k]; ok {
			delete(m, k)
			changed = true
		}
	}
	return m, changed
}

// persistStickyTimestamps applies this pass's done + asked + running edits to
// shared state in one RMW. Skips the write when nothing changed — every
// shared-state write fans out a fsnotify+UDS doorbell to every peer sidebar,
// so the common "nothing transitioned this tick" case must be a no-op or peers
// churn pointlessly.
func persistStickyTimestamps(d stickyDelta) {
	if d.empty() {
		return
	}
	withSharedStateLock(func() {
		s := readSharedState()
		done, doneChanged := d.done.apply(s.DonePanes)
		asked, askedChanged := d.asked.apply(s.AskedPanes)
		running, runChanged := d.running.apply(s.RunningPanes)
		if !doneChanged && !askedChanged && !runChanged {
			return
		}
		s.DonePanes = done
		s.AskedPanes = asked
		s.RunningPanes = running
		writeSharedState(s)
	})
}

// loadTreeFast returns Claude panes in sidebar order without git/terminal capture.
// Used for fast operations like switch-next/prev where we only need pane IDs.
func loadTreeFast() []Row {
	readPathPidAlive.reset()
	raw, err := runTmux(
		"list-panes", "-a", "-F",
		tmuxFormat("#{session_name}", "#{window_id}", "#{window_index}", "#{window_name}",
			"#{pane_id}", "#{pane_current_command}", "#{pane_title}", "#{pane_active}"),
	)
	if err != nil {
		return nil
	}

	var allPanes []RawPane
	for line := range strings.SplitSeq(raw, "\n") {
		if line == "" {
			continue
		}
		parts := tmuxFields(line, 8)
		if len(parts) < 8 {
			continue
		}
		if sidebarTitles[parts[6]] {
			continue
		}
		winIdx, _ := strconv.Atoi(parts[2])
		allPanes = append(allPanes, RawPane{
			Session:     parts[0],
			WindowID:    parts[1],
			WindowIndex: winIdx,
			WindowName:  parts[3],
			PaneID:      parts[4],
			Command:     parts[5],
			Title:       parts[6],
			Active:      parts[7] == "1",
		})
	}

	// Filter to Claude/Codex only (no state files — just command/title detection)
	var filtered []RawPane
	for _, pane := range allPanes {
		app := liveAgentApp(pane.PaneID, pane.Command, pane.Title, nil)
		if app == "claude" || app == "codex" {
			filtered = append(filtered, pane)
		}
	}

	// Sort by session order
	order := configuredSessionOrder()
	orderMap := make(map[string]int, len(order))
	for i, name := range order {
		orderMap[name] = i
	}
	fallback := len(order)
	slices.SortFunc(filtered, func(a, b RawPane) int {
		ai, aok := orderMap[a.Session]
		if !aok { ai = fallback }
		bi, bok := orderMap[b.Session]
		if !bok { bi = fallback }
		if ai != bi { return ai - bi }
		if a.Session != b.Session { return strings.Compare(a.Session, b.Session) }
		return a.WindowIndex - b.WindowIndex
	})
	filtered = groupFollowerPanes(filtered)

	// Return minimal rows with pane ID, session, window
	var rows []Row
	for _, pane := range filtered {
		rows = append(rows, Row{
			Kind:    kindIntent,
			PaneID:  pane.PaneID,
			Session: pane.Session,
			Window:  pane.WindowID,
		})
	}
	return rows
}

// loadPaneStates reads pane state JSON files, cleaning up stale ones.
func loadPaneStates(livePanes map[string]bool, snapshotAt time.Time) map[string]*PaneState {
	states := make(map[string]*PaneState)
	dir := stateDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return states
	}
	for _, e := range entries {
		base := e.Name()
		if !strings.HasPrefix(base, "pane-") || !strings.HasSuffix(base, ".json") {
			continue
		}
		path := filepath.Join(dir, base)
		pid := strings.TrimPrefix(strings.TrimSuffix(base, ".json"), "pane-")
		if !livePanes[pid] {
			// Written after the pane list was taken = a pane we never saw, not
			// an orphan.
			if !writtenAfter(e, snapshotAt) {
				os.Remove(path)
			}
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var s PaneState
		if json.Unmarshal(data, &s) == nil {
			states[pid] = &s
		}
	}
	return states
}

// truncateLine truncates a line to width, adding "…" if needed.
// truncateLine clamps a line to width terminal columns, marking the cut with an
// ellipsis. Columns, not runes: a CJK rune draws two, and this is the last clamp
// before the card wall for text the word wrapper cannot break.
func truncateLine(line string, width int) string {
	if width <= 0 {
		return ""
	}
	if lipgloss.Width(line) <= width {
		return line
	}
	if width == 1 {
		return "…"
	}
	// Reserve the final column for the ellipsis. A wide rune that would straddle
	// the boundary is dropped: half a glyph cannot be drawn, and padding out to
	// the wall is the renderer's job.
	budget := width - 1
	var b strings.Builder
	used := 0
	for _, r := range line {
		w := lipgloss.Width(string(r))
		if used+w > budget {
			break
		}
		b.WriteRune(r)
		used += w
	}
	return b.String() + "…"
}


// dumpRender outputs the non-interactive text render to stdout.
func dumpRender() {
	notify := make(chan struct{}, 1)
	if rw, err := NewSessionRegistryWatcher(notify); err == nil {
		globalSessionRegistry.Store(rw)
		defer rw.Stop()
	}
	if rl, err := NewRoleWatcher(notify); err == nil {
		globalRoleWatcher.Store(rl)
		defer rl.Stop()
	}
	if qw, err := NewQboardWatcher(notify); err == nil {
		globalQboard.Store(qw)
		defer qw.Stop()
	}
	if fw, err := NewFeedWatcher(notify); err == nil {
		globalFeed.Store(fw)
		defer fw.Stop()
	}
	selected := activePaneID()
	width := configuredSidebarWidth() - 1
	rows := wrapRows(loadTree(), width)
	// Beauty is the only renderer post-bubbletea. The classic ASCII path was
	// dropped along with tcell — anyone still depending on it should pipe
	// through `sed` to remap glyphs.
	lines := renderRowsBeauty(rows, selected, selected, width, 0, nil)
	fmt.Println(strings.Join(lines, "\n"))
}

// paneRowsFor returns one row per unique pane (first row with pane_id).
func paneRowsFor(rows []Row) []Row {
	seen := make(map[string]bool)
	var result []Row
	for _, row := range rows {
		if row.PaneID != "" && !seen[row.PaneID] {
			result = append(result, row)
			seen[row.PaneID] = true
		}
	}
	return result
}

func askState(status string, lastMsgAsked bool) (asked, asking bool) {
	asked = lastMsgAsked && (status == "done" || status == "waiting")
	return asked, asked || status == "needs-input"
}

func feedContextUsed(fe *FeedEntry) int {
	if fe == nil || fe.Context.Window <= 0 || fe.Context.Percent < 0 {
		return 0
	}
	return fe.Context.Window * int(fe.Context.Percent) / 100
}

func contextRowText(fe *FeedEntry) string {
	if fe.Context.Window <= 0 || fe.Context.Percent < 0 {
		return ""
	}
	cc := &ClaudeContext{Percent: int(fe.Context.Percent), Size: fe.Context.Window}
	if fe.Model != "" {
		cc.ModelName = feedModelName(fe.Model)
		cc.Effort = fe.Effort
	}
	return formatContextLine(cc)
}
