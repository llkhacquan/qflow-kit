package main

import (
	"sort"
	"strings"
)

// Per-workspace (tmux session) hide. Hidden workspaces vanish from the sidebar
// view only — their Claude panes, the daemon refresh, and every hook keep
// running untouched. State persists in the global tmux option below and rides
// the daemon snapshot (sharedState.HiddenSessions) so the whole sidebar fleet
// converges. Toggled from the right-click workspace menu (see tea_view.go).
const hiddenSessionsOption = "@tmux_sidebar_hidden_sessions"

// workspaceItem is one row in the right-click show/hide menu.
type workspaceItem struct {
	Name   string
	Count  int // visible cards (one per Claude pane) in this session
	Hidden bool
}

// loadHiddenSessions reads the persisted hidden set from the tmux option.
// One tmux fork — call at startup only, never on the hot path.
func loadHiddenSessions() map[string]bool {
	return hiddenCSVToSet(tmuxOption(hiddenSessionsOption))
}

// writeHiddenOption persists the hidden set to the global tmux option. An empty
// set unsets the option so a stale value never lingers.
func writeHiddenOption(list []string) {
	val := strings.Join(list, ",")
	if val == "" {
		runTmux("set-option", "-g", "-u", hiddenSessionsOption)
		return
	}
	runTmux("set-option", "-g", hiddenSessionsOption, val)
}

// seedHiddenSessions copies the persisted tmux option into shared state at
// daemon boot so the first snapshot already carries the hidden set. Later
// toggles update both (see applyIntent actionToggleHidden).
func seedHiddenSessions() {
	withSharedStateLock(func() {
		s := readSharedState()
		s.HiddenSessions = sortedHiddenSlice(loadHiddenSessions())
		writeSharedState(s)
	})
}

// Per-pane hide. Mirrors the workspace-hide store above but keyed by tmux pane
// id. State persists in the option below and rides sharedState.HiddenPanes so
// the sidebar fleet converges. Toggled from the right-click pane menu.
const hiddenPanesOption = "@tmux_sidebar_hidden_panes"

// loadHiddenPanes reads the persisted hidden pane set from the tmux option.
func loadHiddenPanes() map[string]bool {
	return hiddenCSVToSet(tmuxOption(hiddenPanesOption))
}

// writeHiddenPanesOption persists the hidden pane set. Empty unsets the option.
func writeHiddenPanesOption(list []string) {
	val := strings.Join(list, ",")
	if val == "" {
		runTmux("set-option", "-g", "-u", hiddenPanesOption)
		return
	}
	runTmux("set-option", "-g", hiddenPanesOption, val)
}

// seedHiddenPanes copies the persisted option into shared state at daemon boot,
// pruning ids with no live pane first. tmux resets pane ids per server, so a set
// persisted by a previous server can name ids that now map to unrelated panes;
// dropping the dead ones stops a stale %N from hiding the wrong pane. The prune
// is boot-only and checks ALL panes (list-panes -a, classification-independent),
// so it never loses a hide for a pane that merely isn't Claude-classified this
// instant — unlike a per-reload prune against the Claude-filtered tree. One fork
// on the cold path.
func seedHiddenPanes() {
	persisted := sortedHiddenSlice(loadHiddenPanes())
	// Only prune when tmux actually answered. An empty result means the query
	// failed, not that every pane is gone — keep the persisted set untouched.
	if live := livePaneIDs(); len(live) > 0 {
		kept := make([]string, 0, len(persisted))
		for _, id := range persisted {
			if live[id] {
				kept = append(kept, id)
			}
		}
		if len(kept) != len(persisted) {
			persisted = kept
			writeHiddenPanesOption(persisted)
		}
	}
	withSharedStateLock(func() {
		s := readSharedState()
		s.HiddenPanes = persisted
		writeSharedState(s)
	})
}

// Per-pane collapse. Mirrors the per-pane hide store above but the card stays
// visible as a one-line header (the Rust display renders the collapse). State
// persists in the option below and rides sharedState.CollapsedPanes so the
// fleet converges. Toggled from the card's top-left button or right-click menu.
const collapsedPanesOption = "@tmux_sidebar_collapsed_panes"

// loadCollapsedPanes reads the persisted collapsed pane set from the tmux option.
func loadCollapsedPanes() map[string]bool {
	return hiddenCSVToSet(tmuxOption(collapsedPanesOption))
}

// writeCollapsedPanesOption persists the collapsed pane set. Empty unsets it.
func writeCollapsedPanesOption(list []string) {
	val := strings.Join(list, ",")
	if val == "" {
		runTmux("set-option", "-g", "-u", collapsedPanesOption)
		return
	}
	runTmux("set-option", "-g", collapsedPanesOption, val)
}

// seedCollapsedPanes copies the persisted option into shared state at boot,
// pruning dead ids first. Same rationale as seedHiddenPanes: tmux resets pane
// ids per server, so a stale %N must not collapse an unrelated pane.
func seedCollapsedPanes() {
	persisted := sortedHiddenSlice(loadCollapsedPanes())
	if live := livePaneIDs(); len(live) > 0 {
		kept := make([]string, 0, len(persisted))
		for _, id := range persisted {
			if live[id] {
				kept = append(kept, id)
			}
		}
		if len(kept) != len(persisted) {
			persisted = kept
			writeCollapsedPanesOption(persisted)
		}
	}
	withSharedStateLock(func() {
		s := readSharedState()
		s.CollapsedPanes = persisted
		writeSharedState(s)
	})
}

// livePaneIDs returns every current pane id in one cheap server-side format
// (no per-pane subprocess). A dead pane is simply absent.
func livePaneIDs() map[string]bool {
	set := map[string]bool{}
	out, err := runTmux("list-panes", "-a", "-F", "#{pane_id}")
	if err != nil {
		return set
	}
	for line := range strings.SplitSeq(out, "\n") {
		if id := strings.TrimSpace(line); id != "" {
			set[id] = true
		}
	}
	return set
}

func hiddenCSVToSet(raw string) map[string]bool {
	set := make(map[string]bool)
	for name := range strings.SplitSeq(raw, ",") {
		if n := strings.TrimSpace(name); n != "" {
			set[n] = true
		}
	}
	return set
}

func hiddenSliceToSet(list []string) map[string]bool {
	set := make(map[string]bool, len(list))
	for _, n := range list {
		if n != "" {
			set[n] = true
		}
	}
	return set
}

func sortedHiddenSlice(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for name := range set {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// summarizeWorkspaces builds the menu list from the UNFILTERED rows so hidden
// sessions still appear (with Hidden=true) and can be toggled back on. One
// kindIntent row is emitted per pane, so counting them counts cards. Order
// follows first appearance, which already reflects the session sort order.
func summarizeWorkspaces(rows []Row, hidden map[string]bool) []workspaceItem {
	var order []string
	counts := make(map[string]int)
	for _, r := range rows {
		if r.Kind != kindIntent || r.Session == "" {
			continue
		}
		if _, seen := counts[r.Session]; !seen {
			order = append(order, r.Session)
		}
		counts[r.Session]++
	}
	out := make([]workspaceItem, 0, len(order))
	for _, name := range order {
		out = append(out, workspaceItem{Name: name, Count: counts[name], Hidden: hidden[name]})
	}
	return out
}

const followerViewsOption = "@tmux_sidebar_follower_views"

func setFollowerView(views map[string]string, group, view string) map[string]string {
	out := make(map[string]string, len(views)+1)
	for g, v := range views {
		out[g] = v
	}
	switch view {
	case "compact", "hidden":
		out[group] = view
	default:
		delete(out, group)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// applyFollowerView is setFollowerView plus its effect on the per-card
// collapse: compact collapses every follower of the group, leaving compact for
// normal expands them. Hide and show leave collapse alone.
func applyFollowerView(s *sharedState, group, view string) {
	prev := s.FollowerViews[group]
	s.FollowerViews = setFollowerView(s.FollowerViews, group, view)
	var collapse bool
	switch cur := s.FollowerViews[group]; {
	case cur == "compact":
		collapse = true
	case cur == "" && prev == "compact":
		collapse = false
	default:
		return
	}
	set := hiddenSliceToSet(s.CollapsedPanes)
	for pane, r := range s.PaneRoles {
		if r.Role == "follower" && r.Group == group {
			if collapse {
				set[pane] = true
			} else {
				delete(set, pane)
			}
		}
	}
	s.CollapsedPanes = sortedHiddenSlice(set)
}

// collapseNewFollowers collapses each follower of a compact group that seen
// does not list under that group. Only new ones: a follower the user expanded
// stays expanded.
func collapseNewFollowers(collapsed []string, seen map[string]string, cur map[string]PaneRole, views map[string]string) []string {
	var set map[string]bool
	for pane, r := range cur {
		if r.Role != "follower" || views[r.Group] != "compact" || seen[pane] == r.Group {
			continue
		}
		if set == nil {
			set = hiddenSliceToSet(collapsed)
		}
		set[pane] = true
	}
	if set == nil {
		return collapsed
	}
	return sortedHiddenSlice(set)
}

// nextSeenFollowers keeps a follower while its pane is still listed, so a tick
// that misses its role does not make it new again.
func nextSeenFollowers(seen map[string]string, cur map[string]PaneRole, live []Row) map[string]string {
	listed := make(map[string]bool, len(live))
	for _, r := range live {
		listed[r.PaneID] = true
	}
	out := map[string]string{}
	for pane, g := range seen {
		if listed[pane] {
			out[pane] = g
		}
	}
	for pane, r := range cur {
		if r.Role == "follower" {
			out[pane] = r.Group
		}
	}
	return out
}

func parseFollowerViews(raw string) map[string]string {
	var views map[string]string
	for pair := range strings.SplitSeq(raw, ",") {
		group, view, ok := strings.Cut(strings.TrimSpace(pair), "=")
		if ok && group != "" {
			views = setFollowerView(views, group, view)
		}
	}
	return views
}

func formatFollowerViews(views map[string]string) string {
	groups := make([]string, 0, len(views))
	for g := range views {
		groups = append(groups, g)
	}
	sort.Strings(groups)
	pairs := make([]string, len(groups))
	for i, g := range groups {
		pairs[i] = g + "=" + views[g]
	}
	return strings.Join(pairs, ",")
}

func writeFollowerViewsOption(views map[string]string) {
	if len(views) == 0 {
		runTmux("set-option", "-g", "-u", followerViewsOption)
		return
	}
	if _, err := runTmux("set-option", "-g", followerViewsOption, formatFollowerViews(views)); err != nil {
		debugLog("persist follower views: %v", err)
	}
}

func seedFollowerViews() {
	withSharedStateLock(func() {
		s := readSharedState()
		s.FollowerViews = parseFollowerViews(tmuxOption(followerViewsOption))
		writeSharedState(s)
	})
}
