package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsnotify"
)

var globalQboard atomic.Pointer[QboardWatcher]

const qboardDebounce = 150 * time.Millisecond

// QboardWatcher counts open questions per Claude session from the qboard mod's
// boards ($HOME/.local/state/qboard/<session id>.json). Read-only: the mod owns
// the dir and its files. Fail-open: a nil watcher is tolerated by all callers.
type QboardWatcher struct {
	mu       sync.RWMutex
	open     map[string]int
	parked   map[string]int
	watcher  *fsnotify.Watcher
	dir      string
	notify   chan<- struct{}
	stop     chan struct{}
	debounce *time.Timer
}

func NewQboardWatcher(notify chan<- struct{}) (*QboardWatcher, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return newQboardWatcherDir(filepath.Join(home, ".local", "state", "qboard"), notify)
}

// newQboardWatcherDir watches dir's parent so dir may appear after start.
func newQboardWatcherDir(dir string, notify chan<- struct{}) (*QboardWatcher, error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	if err := w.Add(filepath.Dir(dir)); err != nil {
		w.Close()
		return nil, err
	}
	qw := &QboardWatcher{
		open:    map[string]int{},
		watcher: w,
		dir:     dir,
		notify:  notify,
		stop:    make(chan struct{}),
	}
	qw.debounce = time.AfterFunc(time.Hour, qw.signal)
	qw.debounce.Stop()
	if _, err := os.Stat(dir); err == nil && !qw.addDirAndLoad() {
		qw.debounce.Stop()
		w.Close()
		return nil, fmt.Errorf("qboard watcher: cannot watch %s", dir)
	}
	safeGo("qboard.watcher", qw.loop)
	return qw, nil
}

func (qw *QboardWatcher) Stop() {
	close(qw.stop)
	qw.debounce.Stop()
	qw.watcher.Close()
}

func (qw *QboardWatcher) signal() {
	select {
	case qw.notify <- struct{}{}:
	default:
	}
}

// Open counts questions that wait for the user; a parked (Later) card is not one.
func (qw *QboardWatcher) Open(sid string) int {
	if qw == nil || sid == "" {
		return 0
	}
	qw.mu.RLock()
	defer qw.mu.RUnlock()
	return qw.open[sid]
}

func (qw *QboardWatcher) Parked(sid string) int {
	if qw == nil || sid == "" {
		return 0
	}
	qw.mu.RLock()
	defer qw.mu.RUnlock()
	return qw.parked[sid]
}

func (qw *QboardWatcher) addDirAndLoad() bool {
	if _, err := os.Stat(qw.dir); err != nil {
		return false
	}
	if err := qw.watcher.Add(qw.dir); err != nil {
		debugLog("qboard watcher: add %s: %v", qw.dir, err)
		return false
	}
	entries, err := os.ReadDir(qw.dir)
	if err != nil {
		return false
	}
	next, nextParked := map[string]int{}, map[string]int{}
	for _, e := range entries {
		if sid, ok := qboardSessionID(e.Name()); ok && !e.IsDir() {
			n, parked := qboardOpenCount(filepath.Join(qw.dir, e.Name()))
			if n > 0 {
				next[sid] = n
			}
			if parked > 0 {
				nextParked[sid] = parked
			}
		}
	}
	qw.mu.Lock()
	qw.open, qw.parked = next, nextParked
	qw.mu.Unlock()
	return true
}

func (qw *QboardWatcher) loop() {
	for {
		select {
		case <-qw.stop:
			return
		case ev, ok := <-qw.watcher.Events:
			if !ok {
				return
			}
			if qw.handle(ev) {
				qw.debounce.Reset(qboardDebounce)
			}
		case err, ok := <-qw.watcher.Errors:
			if !ok {
				return
			}
			debugLog("qboard watcher: error: %v", err)
			if qw.addDirAndLoad() {
				qw.debounce.Reset(qboardDebounce)
			}
		}
	}
}

// only the event's file is re-read: a dir rescan per event multiplies EDR-scanned opens
func (qw *QboardWatcher) handle(ev fsnotify.Event) bool {
	// chmod-only = kqueue NOTE_ATTRIB, no content change; reacting to it looped git_watch under EDR
	if ev.Op == fsnotify.Chmod {
		return false
	}
	if ev.Name == qw.dir {
		if ev.Has(fsnotify.Create) {
			return qw.addDirAndLoad()
		}
		return false
	}
	if filepath.Dir(ev.Name) != qw.dir {
		return false
	}
	sid, ok := qboardSessionID(filepath.Base(ev.Name))
	if !ok {
		return false
	}
	n, parked := qboardOpenCount(ev.Name)
	qw.mu.Lock()
	defer qw.mu.Unlock()
	changed := setCount(&qw.open, sid, n)
	if setCount(&qw.parked, sid, parked) {
		changed = true
	}
	return changed
}

func setCount(m *map[string]int, sid string, n int) bool {
	if *m == nil {
		*m = map[string]int{}
	}
	if (*m)[sid] == n {
		return false
	}
	if n == 0 {
		delete(*m, sid)
	} else {
		(*m)[sid] = n
	}
	return true
}

func qboardSessionID(name string) (string, bool) {
	sid, ok := strings.CutSuffix(name, ".json")
	return sid, ok && sid != ""
}

// qboardOpenCount reads only items[].status and items[].later: the mod adds
// fields freely. Open cards split into waiting and parked; a missing or
// unparsable file counts 0.
func qboardOpenCount(path string) (open, parked int) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, 0
	}
	var board struct {
		Items []struct {
			Status string          `json:"status"`
			Later  json.RawMessage `json:"later"`
		} `json:"items"`
	}
	if err := json.Unmarshal(b, &board); err != nil {
		return 0, 0
	}
	for _, it := range board.Items {
		switch {
		case it.Status != "open":
		case len(it.Later) > 0 && string(it.Later) != "null":
			parked++
		default:
			open++
		}
	}
	return open, parked
}

func qboardOpenForPane(paneID string) int {
	return globalQboard.Load().Open(paneSessionID(paneID))
}
