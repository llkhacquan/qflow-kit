package main

import (
	"maps"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

var (
	semverRe       = regexp.MustCompile(`^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`)
	titleStatusRe  = regexp.MustCompile(`:\s*([a-z_-]+)\s*$`)
	brailleStartRe = regexp.MustCompile(`^[\x{2800}-\x{28FF}]`)
	// Strip braille spinners and decorative symbols from intent
	intentPrefixRe = regexp.MustCompile(`^[\x{2800}-\x{28FF}✳\s]+`)
	codexRunningRe = regexp.MustCompile(`(?m)^\s*[•·]\s+Working \([^)]*esc to interrupt\)\s*$`)
	// Claude footer shells indicator. Examples:
	//   "  -- INSERT -- ⏵⏵ auto mode on · 4 shells"
	//   "  -- NORMAL -- ⏵⏵ accept edits on · 1 shell"
	// Anchored to the "· N shell(s)" suffix; the leading mode/edit text
	// varies between Claude versions and modes. Bounded to 4 digits — any
	// shell count we'd ever realistically render fits.
	shellsLineRe = regexp.MustCompile(`·\s+(\d{1,4})\s+shells?\b`)
)

// nonAgentCommands are shell/editor commands that are never Claude/Codex.
var nonAgentCommands = map[string]bool{
	"": true, "ash": true, "bash": true, "fish": true, "htop": true,
	"ksh": true, "less": true, "nano": true, "nvim": true, "sh": true,
	"ssh": true, "tail": true, "tmux": true, "top": true, "vi": true,
	"vim": true, "yazi": true, "zsh": true,
}

// cfgBadges returns badge defaults from the config file.
func cfgBadges() map[string]string {
	b := Cfg().Badges
	return map[string]string{
		"running":     b.Running,
		"needs-input": b.NeedsInput,
		"done":        b.Done,
		"error":       b.Error,
	}
}

// badgeOptionKeys maps status to tmux option name.
var badgeOptionKeys = map[string]string{
	"running":     "@tmux_sidebar_badge_running",
	"needs-input": "@tmux_sidebar_badge_needs_input",
	"done":        "@tmux_sidebar_badge_done",
	"error":       "@tmux_sidebar_badge_error",
}

// badgeCache is built once from tmux options, then read-only. sync.Once
// guarantees a single initializer wins under concurrent loadTree goroutines
// — without it, two simultaneous first-callers both see nil, both `make`
// + write, and trip Go's concurrent-map-write fatal trap.
var (
	badgeCache     map[string]string
	badgeCacheOnce sync.Once
)

// badgeForStatus returns the emoji badge for a status string.
func badgeForStatus(status string) string {
	badgeCacheOnce.Do(func() {
		badgeCache = make(map[string]string)
		maps.Copy(badgeCache, cfgBadges())
		for status, opt := range badgeOptionKeys {
			if custom := tmuxOption(opt); custom != "" {
				badgeCache[status] = custom
			}
		}
	})
	return badgeCache[status]
}

// normalizeToken lowercases and strips leading path components.
func normalizeToken(value string) string {
	token := strings.TrimSpace(strings.ToLower(value))
	if i := strings.LastIndex(token, "/"); i >= 0 {
		token = token[i+1:]
	}
	return token
}

func looksLikeClaude(value string) bool {
	token := normalizeToken(value)
	if token == "claude" || strings.HasPrefix(token, "claude-") || strings.HasPrefix(token, "claude_") {
		return true
	}
	return agentDetectRegexp().MatchString(value)
}

func looksLikeCodex(value string) bool {
	return strings.HasPrefix(normalizeToken(value), "codex")
}

func looksLikeSemver(value string) bool {
	return semverRe.MatchString(normalizeToken(value))
}

func shouldPreserveLiveLabel(command, title string) bool {
	cmd := normalizeToken(command)
	ttl := normalizeToken(title)
	return (cmd != "" && nonAgentCommands[cmd]) || (ttl != "" && nonAgentCommands[ttl])
}

// PaneState represents a pane's state JSON file content.
type PaneState struct {
	App    string `json:"app"`
	Status string `json:"status"`
}

// stateAgentApp checks state file to determine agent app.
func stateAgentApp(command, title string, state *PaneState) string {
	if state == nil {
		return ""
	}
	app := strings.TrimSpace(strings.ToLower(state.App))
	status := strings.TrimSpace(strings.ToLower(state.Status))
	if app != "claude" && app != "codex" {
		return ""
	}
	if shouldPreserveLiveLabel(command, title) {
		return ""
	}
	if app == "claude" && (looksLikeSemver(command) || looksLikeSemver(title)) {
		return "claude"
	}
	if status != "" && status != "idle" {
		return app
	}
	return ""
}

// liveAgentApp detects if a pane is running claude or codex.
//
// Tiers, most authoritative first:
//  1. sessions registry - Claude's own pid/sessionId/paneId files. Immune to
//     wrapper processes, which is why it outranks every string check below.
//  2. command/title sniff - the only tier codex (and any agent that writes no
//     registry file) has.
//
// paneID may be empty: callers with no pane context get tier 2 only.
func liveAgentApp(paneID, command, title string, state *PaneState) string {
	if paneID != "" {
		if app := registryAgentApp(paneID); app != "" {
			return app
		}
	}
	if looksLikeCodex(command) || looksLikeCodex(title) {
		return "codex"
	}
	if looksLikeClaude(command) || looksLikeClaude(title) {
		return "claude"
	}
	if looksLikeSemver(command) && !shouldPreserveLiveLabel(command, title) {
		return "claude"
	}
	return stateAgentApp(command, title, state)
}

// claudeTitleStatus extracts status from pane title suffix.
func claudeTitleStatus(title string) string {
	trimmed := strings.TrimSpace(strings.ToLower(title))
	if m := titleStatusRe.FindStringSubmatch(trimmed); m != nil {
		switch m[1] {
		case "done", "error", "needs-input", "running":
			return m[1]
		}
		return ""
	}
	if brailleStartRe.MatchString(strings.TrimSpace(title)) {
		return "running"
	}
	return ""
}

// Terminal-based status detection for Claude Code panes.
//
// Claude Code CLI doesn't expose a status API, so we infer state by scanning
// the terminal content via `tmux capture-pane`. Uses structural detection
// (inspired by github.com/nielsgroen/claude-tmux) — checks UI structure
// first (prompt markers, borders), then falls back to content patterns.
//
// Detection hierarchy:
//   1. Check structural markers: ❯ (prompt) + ─ (border above prompt)
//   2. If prompt found + "ctrl+c to interrupt" → RUNNING
//   3. If prompt found + permission/question patterns → NEEDS-INPUT
//   4. If prompt found + no patterns → IDLE (no badge)
//   5. Braille spinner in pane title → RUNNING
//   6. Star (✳) in pane title → IDLE
//
// This is inherently heuristic — patterns may change with Claude Code updates.

// claudeSignals is everything we can infer from a single pass over a Claude
// pane's terminal capture. Lets callers (status detection, intent
// extraction, future token/elapsed parsing) share one bottom-line walk
// instead of each scanning the same buffer independently.
type claudeSignals struct {
	status string // "running" / "needs-input" / ""
	verb   string // current rotating word ("Crafting…"), or ""
	shells int    // count of background shells from "· N shells" footer (0 = none)
}

// claudeSignalsCache memoizes scan results within a single loadTree pass so
// claudeTerminalStatus and extractClaudeWorkingVerb don't each kick off
// their own bottom-line walk on the same capture. Cleared by
// resetClaudeSignalsCache() at the top of loadTree (capture data
// changes per refresh, so the cache must too).
//
// Concurrency: loadTree runs on bubbletea's worker pool. Two ticks can
// overlap (a slow loadTree + the next 1s tick) and both touch this map,
// triggering Go's runtime "concurrent map read and map write" detector
// — fatal, NOT recoverable. Caught two real crashes in production logs
// before this guard. The mutex is read/write because the hot path is
// the cache hit.
var (
	claudeSignalsCache   map[string]claudeSignals
	claudeSignalsCacheMu sync.RWMutex
)

// resetClaudeSignalsCache wipes the per-refresh memo. Called at the start
// of loadTree alongside the capture-pane prefetch.
func resetClaudeSignalsCache() {
	claudeSignalsCacheMu.Lock()
	claudeSignalsCache = nil
	claudeSignalsCacheMu.Unlock()
}

// scanClaudeTerminal does the single bottom-line walk. Detection layers, in
// priority order:
//  1. Verb line ("Word… (... tokens ...)")          → running, capture verb
//  2. ctrl+c / esc to interrupt (legacy form)       → running
//  3. Permission / [y/n] / box-dialog patterns       → needs-input
//  4. None of the above                              → ""
//
// Verb-first because newer Claude versions stopped printing the interrupt
// suffix; the verb line is the only signal left for "actively generating".
func scanClaudeTerminal(paneID string) claudeSignals {
	if paneID == "" {
		return claudeSignals{}
	}
	claudeSignalsCacheMu.RLock()
	cached, ok := claudeSignalsCache[paneID]
	claudeSignalsCacheMu.RUnlock()
	if ok {
		return cached
	}
	sig := scanClaudeTerminalUncached(paneID)
	claudeSignalsCacheMu.Lock()
	if claudeSignalsCache == nil {
		claudeSignalsCache = make(map[string]claudeSignals)
	}
	claudeSignalsCache[paneID] = sig
	claudeSignalsCacheMu.Unlock()
	return sig
}

// a mod that draws a panel beside the transcript pads every pane line to full width and ends it with "│"
func cutSidePanel(line string) string {
	if i := strings.Index(line, "  │"); i > 0 {
		return line[:i]
	}
	return line
}

// scanClaudeTerminalUncached holds the actual scan logic. Split out so
// scanClaudeTerminal can wrap it with the per-refresh memo without
// littering every return statement with a cache write.
func scanClaudeTerminalUncached(paneID string) claudeSignals {
	var out string
	if pc := getCapturedPane(paneID); pc != nil {
		// Use long capture — new Claude layout pushes verb and question
		// lines well above bottom (recap + dual separator + status bar eat
		// the bottom 6-7 lines, and multi-line tool output above the verb
		// pushes it further). The bottom-N trim below keeps the scan tight.
		out = pc.long
		if out == "" {
			out = pc.short
		}
	} else {
		var err error
		out, err = tmuxQuery("capture-pane", "-pt", paneID, "-S", "-25", "-J")
		if err != nil {
			return claudeSignals{}
		}
		out = trimTrailingBlankLines(out)
	}
	if out == "" {
		return claudeSignals{}
	}

	allLines := strings.Split(out, "\n")
	bottomLines := allLines
	// 25, not 15: heavy tool output between the verb line and the bottom
	// status bar can push the live verb past 15 lines up, which dropped the
	// running signal. matchVerbLine stays anchored (verb… + known meta) so a
	// wider window doesn't pick up prose.
	if len(bottomLines) > 25 {
		bottomLines = bottomLines[len(bottomLines)-25:]
	}

	// Single pass over the bottom slice. Every line gets classified into
	// one of: verb-line / interrupt-line / permission-marker / none.
	var (
		verb               string
		shells             int
		hasInterrupt       bool
		hasEscCancel       bool
		hasPermission      bool
		hasYesNo           bool
		hasNumberedOptions bool
		hasBoxDialog bool
	)
	for i := len(bottomLines) - 1; i >= 0; i-- {
		line := bottomLines[i]
		lower := strings.ToLower(line)
		body := cutSidePanel(line)

		// Verb line — newest match wins (loop runs bottom-up).
		if verb == "" {
			if v := matchVerbLine(line); v != "" {
				verb = v
			}
		}
		// Legacy "actively generating" marker.
		if !hasInterrupt && strings.Contains(lower, "ctrl+c") && strings.Contains(lower, "interrupt") {
			hasInterrupt = true
		}
		if strings.Contains(lower, "esc to cancel") {
			hasEscCancel = true
		}
		// Permission prompt — must be the line's main content, not prose.
		if (strings.Contains(body, "Do you want to proceed?") ||
			strings.Contains(body, "Would you like to proceed?")) && len(strings.TrimSpace(body)) < 60 {
			hasPermission = true
		}
		// [y/n] prompt — short, near end of line.
		if (strings.Contains(body, "[y/n]") || strings.Contains(body, "[Y/n]")) && len(strings.TrimSpace(body)) < 80 {
			hasYesNo = true
		}
		// Permission dialog options ("   1. Yes" / "   2. No") — short,
		// indented. Must NOT match Claude's regular numbered lists.
		trimmed := strings.TrimSpace(body)
		if len(trimmed) > 2 && len(trimmed) < 40 &&
			(trimmed[0] == '1' || trimmed[0] == '2' || trimmed[0] == '3') &&
			trimmed[1] == '.' &&
			len(line) > 0 && (line[0] == ' ' || line[0] == '\t') {
			hasNumberedOptions = true
		}
		if strings.Contains(line, "╭") && strings.Contains(line, "─") {
			hasBoxDialog = true
		}
		// Background shells footer ("· N shells"). Bottommost match wins —
		// the footer is rewritten in place each render, so any earlier
		// match further up the buffer is stale.
		if shells == 0 {
			if m := shellsLineRe.FindStringSubmatch(line); m != nil {
				if n, err := strconv.Atoi(m[1]); err == nil {
					shells = n
				}
			}
		}
	}

	// Decide status. Verb-line and interrupt-line are running signals;
	// permission patterns are needs-input. Running takes precedence —
	// Claude can't simultaneously be generating AND awaiting input.
	// Only structured prompts (numbered options, [y/n], permission
	// dialogs) count as needs-input — not open-ended questions.
	switch {
	case verb != "" || hasInterrupt:
		return claudeSignals{status: "running", verb: verb, shells: shells}
	case hasPermission && (hasEscCancel || hasNumberedOptions):
		debugLog("needs-input %s: permission+esc/numbered", paneID)
		return claudeSignals{status: "needs-input", shells: shells}
	case hasYesNo:
		debugLog("needs-input %s: [y/n] prompt", paneID)
		return claudeSignals{status: "needs-input", shells: shells}
	case hasBoxDialog && hasEscCancel:
		debugLog("needs-input %s: box+esc", paneID)
		return claudeSignals{status: "needs-input", shells: shells}
	case hasNumberedOptions && hasEscCancel:
		debugLog("needs-input %s: numbered+esc", paneID)
		return claudeSignals{status: "needs-input", shells: shells}
	}
	return claudeSignals{shells: shells}
}

// matchVerbLine returns the verb token from a Claude status line of the
// shape "<glyph> Verb… (<meta>)", or "" if the line doesn't match. Anchor on
// the "… (" shape plus a known meta token in the parens — robust against prose.
// The meta is "token"(s) once counting starts, but at the very start of a turn
// (before any token/elapsed shows) it is just "esc to interrupt"; accepting
// "esc to" keeps that first frame from reading as idle. Prose won't carry
// "Word… (esc to …)" or "Word… (… tokens …)", so this stays tight.
func matchVerbLine(line string) string {
	paren := strings.Index(line, "… (")
	if paren < 0 {
		return ""
	}
	closeP := strings.IndexByte(line[paren:], ')')
	if closeP < 0 {
		return ""
	}
	parens := strings.ToLower(line[paren : paren+closeP])
	if !strings.Contains(parens, "token") && !strings.Contains(parens, "esc to") {
		return ""
	}
	head := strings.TrimSpace(line[:paren+len("…")])
	if j := strings.LastIndex(head, " "); j >= 0 {
		head = head[j+1:]
	}
	if !strings.HasSuffix(head, "…") || len(head) <= len("…") {
		return ""
	}
	return head
}

// claudeTerminalStatus is the legacy entry point — thin wrapper around
// scanClaudeTerminal for callers that only care about status.
func claudeTerminalStatus(paneID string) string {
	return scanClaudeTerminal(paneID).status
}

// codexTerminalStatus checks terminal capture for codex running state.
func codexTerminalStatus(paneID string) string {
	if paneID == "" {
		return ""
	}
	var out string
	if pc := getCapturedPane(paneID); pc != nil {
		out = pc.long
	} else {
		var err error
		out, err = tmuxQuery("capture-pane", "-pt", paneID)
		if err != nil {
			return ""
		}
	}
	if out == "" {
		return ""
	}
	// codexRunningRe is pre-compiled at package level
	if codexRunningRe.MatchString(out) {
		return "running"
	}
	return ""
}

// idle/done => "" so the feed/registry chain still owns the done transition and agents_only
// upstream: claude reports "working" ("1 shell still running") while idle with only a background shell; registry says "shell"
func programPaneStatus(state, paneID string) string {
	switch state {
	case "working":
		if registryShellOnly(paneID) {
			return ""
		}
		return "running"
	case "blocked":
		return "needs-input"
	case "error":
		return "error"
	}
	return ""
}

// effectivePaneStatus determines the final display status for a pane.
// Priority: sidebar-feed mod (in-process events) > terminal scan (heuristic).
func effectivePaneStatus(paneID, command, title string, state *PaneState) string {
	return paneStatusWithFeed(feedForPane(paneID), paneID, command, title, state)
}

func paneStatusWithFeed(fe *FeedEntry, paneID, command, title string, state *PaneState) string {
	app := liveAgentApp(paneID, command, title, state)
	if app == "" {
		return ""
	}

	if fe != nil {
		return feedPaneStatus(fe, paneID, app)
	}

	status := ""
	if state != nil {
		status = strings.TrimSpace(strings.ToLower(state.Status))
	}

	if app == "codex" {
		switch status {
		case "running", "needs-input", "error", "done":
			return status
		}
		if ts := codexTerminalStatus(paneID); ts != "" {
			return ts
		}
		return ""
	}

	// Claude: terminal scan fallback (no session file).
	// The sessions-registry tier (busy->running, waiting->needs-input,
	// first-party, fork-free) sits between pane-state and the terminal scan: it
	// outranks the regex scan but stays below a positive pane-state.
	if status == "idle" {
		return claudeRegistryOrScan(paneID)
	}
	if ts := claudeTitleStatus(title); ts != "" {
		return ts
	}
	switch status {
	case "running", "needs-input", "error", "done":
		return status
	}
	return claudeRegistryOrScan(paneID)
}

// claudeRegistryOrScan resolves the running/idle floor when no session file or positive
// pane-state applies. Ordering, and why:
//   1. terminal-scan "needs-input" wins - Claude's registry status is still
//      "busy" for a moment while a permission box renders, and a Claude that
//      writes no "waiting" status stays "busy" for the whole dialog, so trusting
//      registry busy here would mask a live ❓ prompt.
//   2. registry "waiting" (needs-input) or "busy" (running) - first-party +
//      fork-free, outranks the regex scan.
//   3. terminal-scan result (running) - last-resort heuristic.
func claudeRegistryOrScan(paneID string) string {
	ts := claudeTerminalStatus(paneID)
	if ts == "needs-input" {
		return ts
	}
	rs := sessionRegistryStatus(paneID)
	final := ts
	if rs != "" {
		final = rs
	}
	// When the result is idle ("") there's a working-shown-as-idle risk. Log
	// which signal missed (scan vs registry) so a live repro pins the hole:
	// scan="" means verb off-screen / unmatched; reg="" means join failed or
	// Claude marked the session idle. Debug-gated, no cost when off.
	if final == "" {
		debugLog("registry-or-scan %s idle: scan=%q reg=%q sid=%q", paneID, ts, rs, paneSessionID(paneID))
	}
	return final
}

// extractClaudeIntent strips braille spinners and default title from pane title.
func extractClaudeIntent(title string) string {
	cleaned := strings.TrimSpace(intentPrefixRe.ReplaceAllString(title, ""))
	lower := strings.ToLower(cleaned)
	agentLower := strings.ToLower(Cfg().Agent.Name)
	if lower == agentLower {
		return ""
	}
	if parts := strings.Fields(agentLower); len(parts) > 1 && lower == parts[0] {
		return ""
	}
	return cleaned
}

// extractClaudeWorkingVerb returns Claude's live status verb (the rotating
// "Crafting…" / "Pondering…" / "Combobulating…" word) for a pane. Thin
// wrapper around scanClaudeTerminal; kept as a separate function so tests
// can target verb extraction in isolation. New code should prefer
// scanClaudeTerminal directly to amortize the bottom-line scan.
func extractClaudeWorkingVerb(paneID string) string {
	return scanClaudeTerminal(paneID).verb
}

// extractClaudeShells returns the count of background shells Claude is
// tracking on this pane (parsed from the "· N shells" footer). Returns 0
// when no footer match — either no shells active or pane couldn't be
// captured. Same memo as the verb scan.
func extractClaudeShells(paneID string) int {
	return scanClaudeTerminal(paneID).shells
}
