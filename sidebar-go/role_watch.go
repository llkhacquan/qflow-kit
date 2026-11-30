package main

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/fsnotify/fsnotify"

	"qflow/internal/ckcontext"
	"qflow/internal/role"
)

var globalRoleWatcher atomic.Pointer[RoleWatcher]

type roleEntry struct {
	role  string
	group string
}

// RoleWatcher mirrors the role state dir ($HOME/.local/state/qrole): which
// Claude session leads or follows which group. `qflow role` owns the dir; this never
// creates it. Fail-open: a nil watcher is tolerated by all callers.
type RoleWatcher struct {
	mu      sync.RWMutex
	roles   map[string]roleEntry
	watcher *fsnotify.Watcher
	dir     string
	notify  chan<- struct{}
	stop    chan struct{}
}

func NewRoleWatcher(notify chan<- struct{}) (*RoleWatcher, error) {
	dir, err := roleStateDir()
	if err != nil {
		return nil, err
	}
	return newRoleWatcherDir(dir, notify)
}

func roleStateDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".local", "state", "qrole"), nil
}

// newRoleWatcherDir watches dir's parent so dir (and members/, groups/) may
// appear after start.
func newRoleWatcherDir(dir string, notify chan<- struct{}) (*RoleWatcher, error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	if err := w.Add(filepath.Dir(dir)); err != nil {
		w.Close()
		return nil, err
	}
	rw := &RoleWatcher{
		roles:   map[string]roleEntry{},
		watcher: w,
		dir:     dir,
		notify:  notify,
		stop:    make(chan struct{}),
	}
	rw.addWatches()
	rw.roles = loadRoles(dir)
	safeGo("role.watcher", rw.loop)
	return rw, nil
}

func (rw *RoleWatcher) Stop() {
	close(rw.stop)
	rw.watcher.Close()
}

func (rw *RoleWatcher) signal() {
	select {
	case rw.notify <- struct{}{}:
	default:
	}
}

// ForSession returns the role ("leader" or "follower") and group of a Claude
// session id, or empty strings when it has none.
func (rw *RoleWatcher) ForSession(sid string) (role, group string) {
	if rw == nil || sid == "" {
		return "", ""
	}
	rw.mu.RLock()
	defer rw.mu.RUnlock()
	e := rw.roles[sid]
	return e.role, e.group
}

// addWatches is idempotent; paths that do not exist yet are skipped and
// retried on the next parent-dir event.
func (rw *RoleWatcher) addWatches() {
	for _, p := range []string{rw.dir, filepath.Join(rw.dir, "members"), filepath.Join(rw.dir, "groups")} {
		if _, err := os.Stat(p); err == nil {
			if err := rw.watcher.Add(p); err != nil {
				debugLog("role watcher: add %s: %v", p, err)
			}
		}
	}
}

func (rw *RoleWatcher) reload() {
	rw.addWatches()
	next := loadRoles(rw.dir)
	rw.mu.Lock()
	changed := !maps.Equal(rw.roles, next)
	rw.roles = next
	rw.mu.Unlock()
	if changed {
		rw.signal()
	}
}

func (rw *RoleWatcher) loop() {
	for {
		select {
		case <-rw.stop:
			return
		case ev, ok := <-rw.watcher.Events:
			if !ok {
				return
			}
			if !rw.relevant(ev.Name) {
				continue
			}
			rw.reload()
		case _, ok := <-rw.watcher.Errors:
			if !ok {
				return
			}
		}
	}
}

func (rw *RoleWatcher) relevant(name string) bool {
	if name == rw.dir {
		return true
	}
	if filepath.Dir(name) == filepath.Dir(rw.dir) {
		return false
	}
	return strings.HasSuffix(name, ".json") || filepath.Dir(name) == rw.dir
}

// readStateDir reads every <key>.json in dir with read; missing, empty and
// corrupt files are skipped.
func readStateDir[T any](dir string, read func(path string) (T, bool, error), accept func(T) bool) map[string]T {
	out := map[string]T{}
	files, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	for _, f := range files {
		v, ok, err := read(f)
		if err != nil {
			debugLog("role watcher: %v", err)
			continue
		}
		if !ok || !accept(v) {
			continue
		}
		out[strings.TrimSuffix(filepath.Base(f), ".json")] = v
	}
	return out
}

// loadRoles: the group file is the lock, so a session is leader only when its
// group file names it; a member file claiming leader without that is ignored.
func loadRoles(dir string) map[string]roleEntry {
	members := readStateDir(filepath.Join(dir, "members"), role.ReadMember, func(m role.Member) bool { return m.V == 1 })
	groups := readStateDir(filepath.Join(dir, "groups"), role.ReadGroup, func(g role.Group) bool { return g.V == 1 })
	roles := map[string]roleEntry{}
	for sid, m := range members {
		if m.Role == "follower" && m.Group != "" {
			roles[sid] = roleEntry{role: "follower", group: m.Group}
		}
	}
	for g, gf := range groups {
		if gf.LeaderSID != "" {
			roles[gf.LeaderSID] = roleEntry{role: "leader", group: g}
		}
	}
	return roles
}

func paneRolesFor(rows []Row) map[string]PaneRole {
	rw := globalRoleWatcher.Load()
	if rw == nil {
		return nil
	}
	var out map[string]PaneRole
	seen := map[string]bool{}
	for _, r := range rows {
		if r.PaneID == "" || seen[r.PaneID] {
			continue
		}
		seen[r.PaneID] = true
		role, group := rw.ForSession(paneSessionID(r.PaneID))
		if role == "" {
			continue
		}
		if out == nil {
			out = map[string]PaneRole{}
		}
		out[r.PaneID] = PaneRole{Role: role, Group: group}
	}
	return out
}

// addRollupRows puts one rollup row before the bottom border of each leader
// card whose group has a follower pane anywhere in rows. Rust fills the text.
func addRollupRows(rows []Row, roleOf func(paneID string) (role, group string)) []Row {
	followers := map[string]int{}
	seen := map[string]bool{}
	for _, r := range rows {
		if r.PaneID == "" || seen[r.PaneID] {
			continue
		}
		seen[r.PaneID] = true
		if role, group := roleOf(r.PaneID); role == "follower" {
			followers[group]++
		}
	}
	if len(followers) == 0 {
		return rows
	}
	out := make([]Row, 0, len(rows)+len(followers))
	cur := ""
	for _, r := range rows {
		switch {
		case r.Kind == kindBorderTop:
			cur = ""
		case r.PaneID != "" && cur == "":
			cur = r.PaneID
		case r.Kind == kindBorderBot && cur != "":
			if role, group := roleOf(cur); role == "leader" && followers[group] > 0 {
				out = append(out, Row{Kind: kindRollup, PaneID: cur})
			}
			cur = ""
		}
		out = append(out, r)
	}
	return out
}

type Rollup struct {
	Followers int `json:"followers"`
	Asking    int `json:"asking,omitempty"`
	Working   int `json:"working,omitempty"`
	Waiting   int `json:"waiting,omitempty"`
	Idle      int `json:"idle,omitempty"`
	Open      int `json:"open,omitempty"`
}

// rollupsFor counts each leader's followers by state, asking before working
// before waiting. Keyed by leader pane; a leader with no follower pane gets none.
func rollupsFor(rows []Row, roles map[string]PaneRole) map[string]Rollup {
	intent := map[string]Row{}
	for _, r := range rows {
		if r.Kind == kindIntent && r.PaneID != "" {
			if _, ok := intent[r.PaneID]; !ok {
				intent[r.PaneID] = r
			}
		}
	}
	groups := map[string]Rollup{}
	for pane, role := range roles {
		if role.Role != "follower" {
			continue
		}
		c := groups[role.Group]
		c.Followers++
		switch r := intent[pane]; {
		case r.Asking:
			c.Asking++
		case r.Status == "running":
			c.Working++
		case r.Status == "waiting":
			c.Waiting++
		default:
			c.Idle++
		}
		groups[role.Group] = c
	}
	var out map[string]Rollup
	for pane, role := range roles {
		c, ok := groups[role.Group]
		if role.Role != "leader" || !ok {
			continue
		}
		c.Open = intent[pane].OpenQ
		if out == nil {
			out = map[string]Rollup{}
		}
		out[pane] = c
	}
	return out
}

func paneCounts(rows []Row) (busy, total int) {
	seen := map[string]bool{}
	running := map[string]bool{}
	for _, r := range rows {
		if r.PaneID == "" {
			continue
		}
		seen[r.PaneID] = true
		if r.Status == "running" {
			running[r.PaneID] = true
		}
	}
	return len(running), len(seen)
}

// followersUnderLeaders moves each follower pane right after its leader's
// window, so the group draws as one block whatever the tmux window order.
// Followers keep their relative order; a group with no leader pane stays put.
func followersUnderLeaders(panes []RawPane, roleOf func(paneID string) (role, group string)) []RawPane {
	type leader struct{ group, window string }
	var leaders []leader
	leaderWin := map[string]string{}
	groups := make([]string, len(panes))
	for i, p := range panes {
		role, g := roleOf(p.PaneID)
		switch role {
		case "leader":
			if _, ok := leaderWin[g]; !ok {
				leaderWin[g] = p.WindowID
				leaders = append(leaders, leader{g, p.WindowID})
			}
		case "follower":
			groups[i] = g
		}
	}
	moved := map[string][]RawPane{}
	rest := make([]RawPane, 0, len(panes))
	for i, p := range panes {
		if w, ok := leaderWin[groups[i]]; ok && groups[i] != "" && w != p.WindowID {
			moved[groups[i]] = append(moved[groups[i]], p)
			continue
		}
		rest = append(rest, p)
	}
	if len(moved) == 0 {
		return panes
	}
	out := make([]RawPane, 0, len(panes))
	for i, p := range rest {
		out = append(out, p)
		if i+1 < len(rest) && rest[i+1].WindowID == p.WindowID {
			continue
		}
		for _, l := range leaders {
			if l.window == p.WindowID {
				out = append(out, moved[l.group]...)
				delete(moved, l.group)
			}
		}
	}
	return out
}

func paneRoleOf() func(paneID string) (role, group string) {
	rw := globalRoleWatcher.Load()
	if rw == nil {
		return nil
	}
	return func(paneID string) (string, string) {
		return rw.ForSession(paneSessionID(paneID))
	}
}

// loadPaneRoleSources gives a one-shot CLI process (switch-next/prev) the
// session registry and roles the daemon keeps live, so its pane order matches
// the drawn one. One read, no watchers: fsnotify on macOS opens an fd per file
// and the members dir holds hundreds of lock files (+27ms p50 per press).
func loadPaneRoleSources() {
	if globalSessionRegistry.Load() == nil {
		if dir := ckcontext.SessionsDir(); dir != "" {
			rw := &SessionRegistryWatcher{bySession: map[string]*ckcontext.SessionEntry{}, byPid: map[int]string{}, dir: dir}
			rw.loadAll()
			globalSessionRegistry.Store(rw)
		}
	}
	if globalRoleWatcher.Load() == nil {
		if dir, err := roleStateDir(); err == nil {
			globalRoleWatcher.Store(&RoleWatcher{roles: loadRoles(dir), dir: dir})
		}
	}
}

func groupFollowerPanes(panes []RawPane) []RawPane {
	if roleOf := paneRoleOf(); roleOf != nil {
		return followersUnderLeaders(panes, roleOf)
	}
	return panes
}
