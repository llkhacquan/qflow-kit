package main

import (
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	reloadingOption  = "@tmux_sidebar_reloading"
	reloadFlagMaxAge = time.Minute
)

var (
	reloadCanaryWait = 3 * time.Second
	reloadPaneGap    = 500 * time.Millisecond
)

// reloadFlagFresh reports whether the reloading flag holds a unix time not
// older than reloadFlagMaxAge. A stale flag (reload killed mid-run) must not
// disable crash respawn forever.
func reloadFlagFresh(val string, now time.Time) bool {
	sec, err := strconv.ParseInt(strings.TrimSpace(val), 10, 64)
	if err != nil {
		return false
	}
	age := now.Sub(time.Unix(sec, 0))
	return age >= -reloadFlagMaxAge && age <= reloadFlagMaxAge
}

// selectReloadPanes picks the sidebar panes to respawn and the canary.
// optsOut is `show-options -g` output; panesOut is list-panes -a lines of
// pane_id, window_active, session_attached. Only registered panes that are
// live count. Canary = a sidebar in the active window of an attached session,
// else the first. Order is stable (by option name).
func selectReloadPanes(optsOut, panesOut string) (canary string, panes []string) {
	type live struct{ active bool }
	livePanes := map[string]live{}
	for line := range strings.SplitSeq(panesOut, "\n") {
		f := tmuxFields(line, 3)
		if len(f) < 3 || f[0] == "" {
			continue
		}
		attached, _ := strconv.Atoi(f[2])
		livePanes[f[0]] = live{active: f[1] == "1" && attached > 0}
	}

	type reg struct{ name, pane string }
	var regs []reg
	prefix := sidebarWindowOption("pane", "@")
	for line := range strings.SplitSeq(optsOut, "\n") {
		name, val, ok := strings.Cut(strings.TrimSpace(line), " ")
		if !ok || !strings.HasPrefix(name, prefix) {
			continue
		}
		val = strings.Trim(strings.TrimSpace(val), `"'`)
		if _, ok := livePanes[val]; ok {
			regs = append(regs, reg{name, val})
		}
	}
	sort.Slice(regs, func(i, j int) bool { return regs[i].name < regs[j].name })

	seen := map[string]bool{}
	for _, r := range regs {
		if seen[r.pane] {
			continue
		}
		seen[r.pane] = true
		panes = append(panes, r.pane)
	}
	for _, p := range panes {
		if livePanes[p].active {
			canary = p
			break
		}
	}
	if canary == "" && len(panes) > 0 {
		canary = panes[0]
	}
	return canary, panes
}

// paneProc returns pane_pid and pane_dead for a pane; ok=false when the pane
// no longer exists.
func paneProc(pane string) (pid string, dead bool, ok bool) {
	out, err := runTmux("list-panes", "-a", "-F", tmuxFormat("#{pane_id}", "#{pane_pid}", "#{pane_dead}"))
	if err != nil {
		return "", false, false
	}
	for line := range strings.SplitSeq(out, "\n") {
		f := tmuxFields(line, 3)
		if len(f) == 3 && f[0] == pane {
			return f[1], f[2] == "1", true
		}
	}
	return "", false, false
}

// cmdReload restarts every registered sidebar pane through tmux so no binary
// re-execs itself (an in-place exec looks like malware to EDR). Runs in the
// foreground: EDR kills setsid/detached helpers. Returns the exit code.
func cmdReload() int {
	opts, err := runTmux("show-options", "-g")
	if err != nil {
		return 0 // no tmux server
	}
	panesOut, err := runTmux("list-panes", "-a", "-F",
		tmuxFormat("#{pane_id}", "#{window_active}", "#{session_attached}"))
	if err != nil {
		return 0
	}
	canary, panes := selectReloadPanes(opts, panesOut)
	if len(panes) == 0 {
		return 0
	}

	runTmux("set-option", "-g", reloadingOption, strconv.FormatInt(time.Now().Unix(), 10))
	defer runTmux("set-option", "-gu", reloadingOption)

	if err := reloadCanary(canary); err != nil {
		msg := fmt.Sprintf("sidebar reload: canary %s failed: %v; other sidebars untouched", canary, err)
		fmt.Fprintln(os.Stderr, msg)
		debugLog("%s", msg)
		return 1
	}
	n := 1
	for _, p := range panes {
		if p == canary {
			continue
		}
		time.Sleep(reloadPaneGap)
		if _, err := runTmux("respawn-pane", "-k", "-t", p); err != nil {
			debugLog("reload: respawn %s: %v", p, err)
			fmt.Fprintf(os.Stderr, "sidebar reload: respawn %s: %v\n", p, err)
			continue
		}
		n++
	}
	fmt.Printf("reloaded %d sidebars\n", n)
	debugLog("reload: reloaded %d sidebars (canary %s)", n, canary)
	return 0
}

// reloadCanary respawns one pane and checks the new process survived.
func reloadCanary(pane string) error {
	before, _, ok := paneProc(pane)
	if !ok {
		return fmt.Errorf("pane gone before respawn")
	}
	if _, err := runTmux("respawn-pane", "-k", "-t", pane); err != nil {
		return fmt.Errorf("respawn-pane: %w", err)
	}
	time.Sleep(reloadCanaryWait)
	after, dead, ok := paneProc(pane)
	switch {
	case !ok:
		return fmt.Errorf("pane gone after respawn")
	case dead:
		return fmt.Errorf("pane dead after respawn")
	case after == before:
		return fmt.Errorf("pane pid unchanged (%s)", after)
	}
	return nil
}
