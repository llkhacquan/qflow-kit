package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	ghEventsMaxBytes = 1 << 20
	ghEventsKeep     = 3
)

type ghEvent struct {
	ID       int64     `json:"id"`
	TS       time.Time `json:"ts"`
	Repo     string    `json:"repo"`
	PR       int       `json:"pr,omitempty"`
	Branch   string    `json:"branch,omitempty"`
	SHA      string    `json:"sha,omitempty"`
	Kind     string    `json:"kind"`
	From     string    `json:"from,omitempty"`
	To       string    `json:"to,omitempty"`
	Type     string    `json:"type,omitempty"`
	Author   string    `json:"author,omitempty"`
	Body     string    `json:"body,omitempty"`
	Path     string    `json:"path,omitempty"`
	Line     int       `json:"line,omitempty"`
	URL      string    `json:"url,omitempty"`
	Failed   []string  `json:"failed,omitempty"`
	Pending  []string  `json:"pending,omitempty"`
	Workflow string    `json:"workflow,omitempty"`
	RunID    int64     `json:"run_id,omitempty"`
	Event    string    `json:"event,omitempty"`
	LogTail  string    `json:"log_tail,omitempty"`
}

const (
	ghKindState   = "state"
	ghKindPush    = "push"
	ghKindChecks  = "checks"
	ghKindReview  = "review"
	ghKindComment = "comment"
	ghKindRun     = "run"
)

func ghEventsPath() string { return filepath.Join(stateDir(), "gh-events.jsonl") }

type ghEventLog struct {
	path   string
	mu     sync.Mutex
	last   int64
	seeded bool
}

func newGHEventLog(path string) *ghEventLog { return &ghEventLog{path: path} }

func ghMaxEventID(path string) int64 {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	var last int64
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64<<10), ghEventMaxLine)
	for sc.Scan() {
		var e struct {
			ID int64 `json:"id"`
		}
		if json.Unmarshal(sc.Bytes(), &e) == nil {
			last = max(last, e.ID)
		}
	}
	return last
}

func (l *ghEventLog) append(events []ghEvent) error {
	if len(events) == 0 {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.seeded {
		l.last = max(l.last, ghMaxEventID(l.path), ghMaxEventID(l.path+".1"))
		l.seeded = true
	}
	if err := l.rotateIfFull(); err != nil {
		return err
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	now := time.Now()
	var buf []byte
	for i := range events {
		l.last = max(l.last+1, now.UnixNano())
		events[i].ID = l.last
		if events[i].TS.IsZero() {
			events[i].TS = now
		}
		line, err := json.Marshal(events[i])
		if err != nil {
			return err
		}
		buf = append(append(buf, line...), '\n')
	}
	_, err = f.Write(buf)
	return err
}

func (l *ghEventLog) rotateIfFull() error {
	st, err := os.Stat(l.path)
	if err != nil || st.Size() < ghEventsMaxBytes {
		return nil
	}
	for i := ghEventsKeep - 1; i >= 1; i-- {
		src := l.path
		if i > 1 {
			src = fmt.Sprintf("%s.%d", l.path, i-1)
		}
		if err := os.Rename(src, fmt.Sprintf("%s.%d", l.path, i)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}
