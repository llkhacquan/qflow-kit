package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsnotify"
)

var globalFeed atomic.Pointer[FeedWatcher]

// FeedEntry is one Claude session's facts as published by the sidebar-feed mod
// in session/<sid>.json.
type FeedEntry struct {
	V          int         `json:"v"`
	SessionID  string      `json:"sessionId"`
	PaneID     string      `json:"paneId"`
	Surface    string      `json:"surface"`
	HCTerminal string      `json:"hcTerminal"`
	Cwd        string      `json:"cwd"`
	Status     string      `json:"status"`
	Asked      bool        `json:"asked"`
	Auth       string      `json:"auth"`
	Verb       string      `json:"verb"`
	Model      string      `json:"model"`
	Effort     string      `json:"effort"`
	Title      string      `json:"title"`
	WaitingOn  string      `json:"waitingOn"`
	Tool       FeedTool    `json:"tool"`
	Context    FeedContext `json:"context"`
	CostUSD    float64     `json:"costUsd"`
	MeasuredAt int64       `json:"measuredAt"`
	UpdatedAt  int64       `json:"updatedAt"`

	toolSince int64
}

const feedPercentUnknown = -1

// FeedContext is a session's context window use; Window 0 or a negative
// Percent means not measured yet.
type FeedContext struct {
	Percent float64 `json:"percent"`
	Window  int     `json:"window"`
}

// FeedTool is the tool call a session is running; the zero value means none.
type FeedTool struct {
	Name         string `json:"name"`
	Target       string `json:"target"`
	SubagentType string `json:"subagentType"`
}

func sessionTitle(fe *FeedEntry) string {
	if fe == nil {
		return ""
	}
	return fe.Title
}

// FeedWatcher watches the session dir the sidebar-feed mod writes one file per
// session into.
type FeedWatcher struct {
	mu        sync.RWMutex
	bySession map[string]*FeedEntry
	watcher   *fsnotify.Watcher
	dir       string
	notify    chan<- struct{}
	stop      chan struct{}
}

func sessionDir() string { return filepath.Join(stateDir(), "session") }

// NewFeedWatcher watches the session dir and sends on notify when a session's state changes.
func NewFeedWatcher(notify chan<- struct{}) (*FeedWatcher, error) {
	return newFeedWatcherDir(sessionDir(), notify)
}

func newFeedWatcherDir(dir string, notify chan<- struct{}) (*FeedWatcher, error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		w.Close()
		return nil, err
	}
	if err := w.Add(dir); err != nil {
		w.Close()
		return nil, err
	}
	fw := &FeedWatcher{
		bySession: make(map[string]*FeedEntry),
		watcher:   w,
		dir:       dir,
		notify:    notify,
		stop:      make(chan struct{}),
	}
	fw.loadAll()
	safeGo("feed.watcher", fw.loop)
	return fw, nil
}

// Stop shuts down the watcher goroutine.
func (fw *FeedWatcher) Stop() {
	close(fw.stop)
	fw.watcher.Close()
}

func (fw *FeedWatcher) signal() {
	select {
	case fw.notify <- struct{}{}:
	default:
	}
}

// ForPane returns the newest entry of a session still open in a pane, or nil.
func (fw *FeedWatcher) ForPane(paneID string) *FeedEntry {
	if paneID == "" {
		return nil
	}
	fw.mu.RLock()
	defer fw.mu.RUnlock()
	var newest *FeedEntry
	for _, e := range fw.bySession {
		if e.PaneID == paneID && e.Status != "ended" && (newest == nil || e.UpdatedAt > newest.UpdatedAt) {
			newest = e
		}
	}
	return newest
}

func feedSessionID(name string) string {
	if !strings.HasSuffix(name, ".json") {
		return ""
	}
	return strings.TrimSuffix(name, ".json")
}

// upstream: the mod's $.fs.write is not atomic, so a read can land on an empty
// or cut-off file; nil then means "keep the last good entry"
func readFeedEntry(path string) *FeedEntry {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	e := FeedEntry{Context: FeedContext{Percent: feedPercentUnknown}}
	if json.Unmarshal(b, &e) != nil || e.SessionID == "" {
		return nil
	}
	e.Context.Percent = math.Round(e.Context.Percent)
	return &e
}

func feedModelName(id string) string {
	rest, ok := strings.CutPrefix(id, "claude-")
	if !ok {
		return id
	}
	if i := strings.IndexAny(rest, "[@"); i >= 0 {
		rest = rest[:i]
	}
	var family string
	var version []string
	for _, part := range strings.Split(rest, "-") {
		switch {
		case part == "":
		case strings.Trim(part, "0123456789") != "":
			if family == "" {
				family = strings.ToUpper(part[:1]) + part[1:]
			}
		case len(part) < 8:
			version = append(version, part)
		}
	}
	if family == "" {
		return id
	}
	return strings.TrimSpace(family + " " + strings.Join(version, "."))
}

func (fw *FeedWatcher) store(e *FeedEntry) (changed bool) {
	fw.mu.Lock()
	defer fw.mu.Unlock()
	prev := fw.bySession[e.SessionID]
	e.toolSince = e.UpdatedAt
	if prev != nil && prev.Tool == e.Tool {
		e.toolSince = prev.toolSince
	}
	fw.bySession[e.SessionID] = e
	if prev == nil {
		return true
	}
	a, b := *prev, *e
	a.UpdatedAt, b.UpdatedAt = 0, 0
	return a != b
}

func (fw *FeedWatcher) drop(sessionID string) (changed bool) {
	fw.mu.Lock()
	defer fw.mu.Unlock()
	if _, ok := fw.bySession[sessionID]; !ok {
		return false
	}
	delete(fw.bySession, sessionID)
	return true
}

func (fw *FeedWatcher) loadAll() {
	entries, err := os.ReadDir(fw.dir)
	if err != nil {
		return
	}
	for _, de := range entries {
		if feedSessionID(de.Name()) == "" {
			continue
		}
		if e := readFeedEntry(filepath.Join(fw.dir, de.Name())); e != nil {
			fw.store(e)
		}
	}
}

func (fw *FeedWatcher) loop() {
	for {
		select {
		case <-fw.stop:
			return
		case event, ok := <-fw.watcher.Events:
			if !ok {
				return
			}
			sid := feedSessionID(filepath.Base(event.Name))
			if sid == "" {
				continue
			}
			if e := readFeedEntry(event.Name); e != nil {
				if fw.store(e) {
					fw.signal()
				}
				continue
			}
			if event.Has(fsnotify.Remove) || event.Has(fsnotify.Rename) {
				if fw.drop(sid) {
					fw.signal()
				}
			}
		case _, ok := <-fw.watcher.Errors:
			if !ok {
				return
			}
		}
	}
}

func feedForPane(paneID string) *FeedEntry {
	fw := globalFeed.Load()
	if fw == nil {
		return nil
	}
	e := fw.ForPane(paneID)
	if e == nil {
		return nil
	}
	if feedSessionDead(e.SessionID) {
		return nil
	}
	return e
}

func claudeCwd(paneID, panePath string) string {
	if fe := feedForPane(paneID); fe != nil && fe.Cwd != "" {
		return fe.Cwd
	}
	return panePath
}

func feedSessionDead(sessionID string) bool {
	reg := globalSessionRegistry.Load()
	if reg == nil {
		return false
	}
	se := reg.BySession(sessionID)
	return se == nil || !readPathPidAlive.alive(se.Pid)
}

func (e *FeedEntry) paneStatus() string {
	switch e.Status {
	case "running", "needs-input":
		return e.Status
	}
	return ""
}

// main turn idle but registry busy => background subagents still running
func (e *FeedEntry) backgroundBusy(app string) bool {
	if e.Status != "idle" || app != "claude" {
		return false
	}
	se := liveSessionEntry(e.SessionID)
	return se != nil && se.Status == "busy"
}

func (e *FeedEntry) backgroundShell(app string) bool {
	if app != "claude" {
		return false
	}
	se := liveSessionEntry(e.SessionID)
	return se != nil && se.Status == "shell"
}

func (e *FeedEntry) waitingOnDialog(app string) bool {
	if app != "claude" {
		return false
	}
	se := liveSessionEntry(e.SessionID)
	return se != nil && se.Status == "waiting"
}

// mod gets no event when a permission dialog is approved => feed stays needs-input until the tool returns
// mod gets no event for a hook "ask" dialog, and a subagent's dialog is masked by sibling subagents' newer tool calls => registry waiting wins over any feed status
func feedPaneStatus(fe *FeedEntry, paneID, app string) string {
	status := fe.paneStatus()
	if fe.waitingOnDialog(app) {
		return "needs-input"
	}
	if fe.backgroundBusy(app) {
		return "running"
	}
	if status == "" && fe.backgroundShell(app) {
		return "waiting"
	}
	if status != "needs-input" || app != "claude" || fe.Tool.Name == "AskUserQuestion" {
		return status
	}
	if se := liveSessionEntry(fe.SessionID); se != nil {
		if se.Status == "busy" {
			return "running"
		}
		return status
	}
	if !hasPaneCapture(paneID) || claudeTerminalStatus(paneID) == "needs-input" {
		return status
	}
	return "running"
}

// a new session's feed file can land before the registry loads its pid file
const feedDeadSessionGrace = time.Minute

// empty livePanes => pane set unknown (no tmux): only paneless files are reaped
func reapOrphanFeedFiles(livePanes map[string]bool, snapshotAt time.Time) int {
	return reapOrphanFeedDir(sessionDir(), livePanes, snapshotAt) + reapOrphanTitleLogs(snapshotAt)
}

func reapOrphanFeedDir(dir string, livePanes map[string]bool, snapshotAt time.Time) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	reaped := 0
	for _, de := range entries {
		sid := feedSessionID(de.Name())
		if sid == "" || writtenAfter(de, snapshotAt) {
			continue
		}
		path := filepath.Join(dir, de.Name())
		e := readFeedEntry(path)
		if e != nil && e.PaneID != "" && len(livePanes) == 0 {
			continue
		}
		if e == nil || e.PaneID == "" || (e.Status != "ended" && livePanes[e.PaneID]) {
			if !feedSessionDead(sid) || writtenAfter(de, snapshotAt.Add(-feedDeadSessionGrace)) {
				continue
			}
		}
		if os.Remove(path) == nil {
			reaped++
		}
	}
	return reaped
}

func reapOrphanTitleLogs(snapshotAt time.Time) int {
	dir := filepath.Join(stateDir(), "title-log")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	reaped := 0
	for _, de := range entries {
		sid, ok := strings.CutSuffix(de.Name(), ".jsonl")
		if !ok || writtenAfter(de, snapshotAt) {
			continue
		}
		if feedFileExists(sessionDir(), sid) {
			continue
		}
		if os.Remove(filepath.Join(dir, de.Name())) == nil {
			reaped++
		}
	}
	return reaped
}

func feedFileExists(dir, sid string) bool {
	_, err := os.Stat(filepath.Join(dir, sid+".json"))
	return !os.IsNotExist(err)
}
