package main

import (
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsnotify"
	"qflow/internal/ckcontext"
)

// globalSessionRegistry publishes the live SessionRegistryWatcher. Set by the
// daemon engine (and by --dump-render for one-shot parity); read from
// effectivePaneStatus on concurrent loadTree workers. atomic.Pointer makes the
// publication race-free.
var globalSessionRegistry atomic.Pointer[SessionRegistryWatcher]

// SessionRegistryWatcher watches ~/.claude/sessions for Claude Code's
// first-party <pid>.json status registry (busy/idle/shell, self-written by
// Claude, no hook). Watches the dir (not per-file FDs - macOS kqueue),
// reloads on change, prunes dead-pid files.
type SessionRegistryWatcher struct {
	mu        sync.RWMutex
	bySession map[string]*ckcontext.SessionEntry // sessionID -> entry
	byPid     map[int]string                     // pid -> sessionID (for Remove events)
	watcher   *fsnotify.Watcher
	dir       string
	notify    chan<- struct{}
	stop      chan struct{}
}

// NewSessionRegistryWatcher creates a watcher on ~/.claude/sessions. Sends on
// notify (non-blocking) when registry data changes. Fail-open: a nil watcher
// (dir missing, kqueue exhausted) is tolerated by all callers.
func NewSessionRegistryWatcher(notify chan<- struct{}) (*SessionRegistryWatcher, error) {
	dir := ckcontext.SessionsDir()
	if dir == "" {
		return nil, os.ErrNotExist
	}
	return newSessionRegistryWatcherDir(dir, notify)
}

// newSessionRegistryWatcherDir is the dir-parameterized core (tests point it at
// a temp dir).
func newSessionRegistryWatcherDir(dir string, notify chan<- struct{}) (*SessionRegistryWatcher, error) {
	// Dir may not exist yet if Claude never ran. Create it so the watch
	// succeeds and picks up sessions the moment they appear.
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	if err := w.Add(dir); err != nil {
		w.Close()
		return nil, err
	}
	rw := &SessionRegistryWatcher{
		bySession: make(map[string]*ckcontext.SessionEntry),
		byPid:     make(map[int]string),
		watcher:   w,
		dir:       dir,
		notify:    notify,
		stop:      make(chan struct{}),
	}
	rw.loadAll()
	safeGo("sessions.watcher", rw.loop)
	return rw, nil
}

// Stop shuts down the watcher goroutine.
func (rw *SessionRegistryWatcher) Stop() {
	close(rw.stop)
	rw.watcher.Close()
}

// signal sends a non-blocking wake-up.
func (rw *SessionRegistryWatcher) signal() {
	select {
	case rw.notify <- struct{}{}:
	default:
	}
}

// BySession returns the registry entry for a Claude sessionID, or nil.
func (rw *SessionRegistryWatcher) BySession(id string) *ckcontext.SessionEntry {
	if id == "" {
		return nil
	}
	rw.mu.RLock()
	defer rw.mu.RUnlock()
	return rw.bySession[id]
}

// ByPane returns the live entry whose tmux pane is paneID, or nil. A reused
// pane can keep a SIGKILLed claude's entry until Prune; newest StartedAt wins.
// An interactive entry beats any headless child sharing the pane.
func (rw *SessionRegistryWatcher) ByPane(paneID string) *ckcontext.SessionEntry {
	if paneID == "" {
		return nil
	}
	rw.mu.RLock()
	defer rw.mu.RUnlock()
	var best *ckcontext.SessionEntry
	for _, e := range rw.bySession {
		if e.TmuxPane() != paneID || !readPathPidAlive.alive(e.Pid) {
			continue
		}
		if best == nil || ownsPaneOver(e, best) {
			best = e
		}
	}
	return best
}

func ownsPaneOver(a, b *ckcontext.SessionEntry) bool {
	if a.Headless() != b.Headless() {
		return b.Headless()
	}
	return a.StartedAt > b.StartedAt
}

// store records an entry under its sessionID + pid. Caller holds no lock.
// claude rewrites <pid>.json with a new sessionId on /clear and /resume =>
// the pid's old sid is dropped, else two entries share one pane.
func (rw *SessionRegistryWatcher) store(e *ckcontext.SessionEntry) {
	rw.mu.Lock()
	if old, ok := rw.byPid[e.Pid]; ok && old != e.SessionID {
		rw.dropSessionOf(e.Pid, old)
	}
	rw.bySession[e.SessionID] = e
	rw.byPid[e.Pid] = e.SessionID
	rw.mu.Unlock()
}

// dropByPid removes the entry for a dead/removed pid. Caller holds no lock.
func (rw *SessionRegistryWatcher) dropByPid(pid int) {
	rw.mu.Lock()
	if sid, ok := rw.byPid[pid]; ok {
		rw.dropSessionOf(pid, sid)
		delete(rw.byPid, pid)
	}
	rw.mu.Unlock()
}

// dropSessionOf deletes sid's entry only while pid owns it: a resume can move
// sid to a new pid before the old pid's file goes. Caller holds rw.mu.
func (rw *SessionRegistryWatcher) dropSessionOf(pid int, sid string) {
	if cur := rw.bySession[sid]; cur != nil && cur.Pid == pid {
		delete(rw.bySession, sid)
	}
}

// loadAll scans the dir on startup, pruning dead-pid files.
func (rw *SessionRegistryWatcher) loadAll() {
	entries, err := os.ReadDir(rw.dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		pid := ckcontext.SessionRegistryPid(name)
		if pid == 0 || !ckcontext.PidAlive(pid) {
			continue // skip non-registry files and stale (EDR-killed) sessions
		}
		if se := ckcontext.ReadSessionEntry(filepath.Join(rw.dir, name)); se != nil {
			rw.store(se)
		}
	}
}

// Prune drops entries whose pid is no longer alive. EDR-SIGKILLed sessions
// leave <pid>.json stale with no Remove event, so their entries never leave the
// map via the watch loop. Called periodically by the daemon reaper to bound map
// growth. Returns the number of entries dropped.
func (rw *SessionRegistryWatcher) Prune() int {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	dropped := 0
	for pid, sid := range rw.byPid {
		if !ckcontext.PidAlive(pid) {
			rw.dropSessionOf(pid, sid)
			delete(rw.byPid, pid)
			dropped++
		}
	}
	return dropped
}

// loop processes fsnotify events until stopped.
func (rw *SessionRegistryWatcher) loop() {
	for {
		select {
		case <-rw.stop:
			return
		case event, ok := <-rw.watcher.Events:
			if !ok {
				return
			}
			name := filepath.Base(event.Name)
			pid := ckcontext.SessionRegistryPid(name)
			if pid == 0 {
				continue
			}
			if event.Has(fsnotify.Write) || event.Has(fsnotify.Create) {
				// Prune stale files left by an EDR SIGKILL, else store fresh.
				if !ckcontext.PidAlive(pid) {
					rw.dropByPid(pid)
					rw.signal()
					continue
				}
				if se := ckcontext.ReadSessionEntry(event.Name); se != nil {
					rw.store(se)
					rw.signal()
				}
			}
			if event.Has(fsnotify.Remove) || event.Has(fsnotify.Rename) {
				// A Rename can mean atomic-rename-into-place (Claude replaced the
				// file) rather than the session ending. If the pid is still alive
				// and a file is present, re-read instead of dropping a live entry.
				if ckcontext.PidAlive(pid) {
					if se := ckcontext.ReadSessionEntry(event.Name); se != nil {
						rw.store(se)
						rw.signal()
						continue
					}
				}
				rw.dropByPid(pid)
				rw.signal()
			}
		case _, ok := <-rw.watcher.Errors:
			if !ok {
				return
			}
		}
	}
}

// read-path alive checks share one kill(pid,0) per pid within one tree load
// (reset at loadTree start) and at most pidAliveTTL between loads; the same pid
// is asked 3+ times per pane per loadTree and kill(2) was ~40% of daemon CPU.
const pidAliveTTL = 500 * time.Millisecond

type pidAliveMemo struct {
	alive bool
	at    time.Time
}

type pidAliveCache struct {
	mu    sync.Mutex
	ttl   time.Duration
	probe func(int) bool
	now   func() time.Time
	seen  map[int]pidAliveMemo
}

func newPidAliveCache(ttl time.Duration, probe func(int) bool, now func() time.Time) *pidAliveCache {
	return &pidAliveCache{ttl: ttl, probe: probe, now: now, seen: make(map[int]pidAliveMemo)}
}

func (c *pidAliveCache) alive(pid int) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if m, ok := c.seen[pid]; ok && now.Sub(m.at) < c.ttl {
		return m.alive
	}
	a := c.probe(pid)
	c.seen[pid] = pidAliveMemo{alive: a, at: now}
	return a
}

func (c *pidAliveCache) reset() {
	c.mu.Lock()
	clear(c.seen)
	c.mu.Unlock()
}

var readPathPidAlive = newPidAliveCache(pidAliveTTL, ckcontext.PidAlive, time.Now)

// EDR SIGKILL leaves <pid>.json stale with no fsnotify event => check kill(pid,0) on every read (memoized per tree load)
func liveSessionEntry(sessionID string) *ckcontext.SessionEntry {
	reg := globalSessionRegistry.Load()
	if reg == nil {
		return nil
	}
	e := reg.BySession(sessionID)
	if e == nil || !readPathPidAlive.alive(e.Pid) {
		return nil
	}
	return e
}

// sessionRegistryStatus returns the pane status from the first-party sessions
// registry, or "" when it has no opinion: "busy" is running, "waiting" (a
// dialog is open) is needs-input, "shell" (turn over, a background shell still
// running) is waiting, idle falls through to the terminal scan. Join is
// paneSessionID.
func sessionRegistryStatus(paneID string) string {
	e := liveSessionEntry(paneSessionID(paneID))
	if e == nil {
		return ""
	}
	switch e.Status {
	case "busy":
		return "running"
	case "waiting":
		return "needs-input"
	case "shell":
		return "waiting"
	}
	return ""
}

func registryShellOnly(paneID string) bool {
	e := liveSessionEntry(paneSessionID(paneID))
	return e != nil && e.Status == "shell"
}

// registryAgentApp reports "claude" when the first-party sessions registry has
// a LIVE session pinned to this pane, else "". Detection by identity Claude
// publishes about itself, not by the string tmux happens to report: a pane
// running `zsh -c 'claude; exec zsh'` reports pane_current_command=zsh, which
// no name sniff can see through. Same join and same kill(pid,0) staleness guard
// as sessionRegistryStatus - a SIGKILLed session leaves <pid>.json behind, and
// without the liveness check its pane would keep rendering a card forever.
func registryAgentApp(paneID string) string {
	reg := globalSessionRegistry.Load()
	if reg == nil {
		return ""
	}
	sid := paneSessionID(paneID)
	if sid == "" {
		return ""
	}
	e := reg.BySession(sid)
	if e == nil || !readPathPidAlive.alive(e.Pid) {
		return ""
	}
	return "claude"
}

// paneSessionID resolves a tmux paneID to its Claude sessionID via the
// registry's tmux pane, else the live feed entry. Empty if unknown.
func paneSessionID(paneID string) string {
	if reg := globalSessionRegistry.Load(); reg != nil {
		if e := reg.ByPane(paneID); e != nil {
			return e.SessionID
		}
	}
	if fe := feedForPane(paneID); fe != nil {
		return fe.SessionID
	}
	return ""
}
