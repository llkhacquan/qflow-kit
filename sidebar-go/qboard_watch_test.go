package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/fsnotify/fsnotify"
)

const boardTwoOpen = `{"session":"S","next":5,"items":[
 {"kind":"q","id":"Q1","status":"open","notes":["x"],"thread":{"a":1}},
 {"id":"Q2","status":"answered","answer":{"option":1}},
 {"id":"Q3","status":"closed"},
 {"id":"Q4","status":"open","future":[1,2,3]}
]}`

func TestQboardOpenCount(t *testing.T) {
	dir := t.TempDir()
	tests := []struct {
		name, body string
		want       int
		parked     int
	}{
		{"open counted, answered and closed not, unknown fields ignored", boardTwoOpen, 2, 0},
		{"parked card leaves the open count", `{"items":[{"status":"open"},{"status":"open","later":{"at":"2026-11-29T00:00:00Z"}},{"status":"answered","later":{"at":"x"}}]}`, 1, 1},
		{"later null is not parked", `{"items":[{"status":"open","later":null}]}`, 1, 0},
		{"none open", `{"items":[{"status":"answered"},{"status":"closed"}]}`, 0, 0},
		{"empty board", `{"session":"S","next":1,"items":[]}`, 0, 0},
		{"broken json", `{"items":[{"status":"open"}`, 0, 0},
		{"items not a list", `{"items":{"status":"open"}}`, 0, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := filepath.Join(dir, "b.json")
			if err := os.WriteFile(p, []byte(tt.body), 0o600); err != nil {
				t.Fatal(err)
			}
			got, parked := qboardOpenCount(p)
			if got != tt.want || parked != tt.parked {
				t.Fatalf("got %d open %d parked, want %d open %d parked", got, parked, tt.want, tt.parked)
			}
		})
	}
	if got, parked := qboardOpenCount(filepath.Join(dir, "missing.json")); got != 0 || parked != 0 {
		t.Fatalf("missing file: got %d/%d, want 0/0", got, parked)
	}
}

func waitSignal(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(3 * time.Second):
		t.Fatal("no signal")
	}
}

func noSignal(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
		t.Fatal("unexpected signal")
	case <-time.After(3 * qboardDebounce):
	}
}

func TestQboardWatcherLive(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	ch := make(chan struct{}, 1)
	qw, err := newQboardWatcherDir(dir, ch)
	if err != nil {
		t.Fatal(err)
	}
	defer qw.Stop()

	writeAtomic(t, filepath.Join(dir, "S.json"), boardTwoOpen)
	waitSignal(t, ch)
	if got := qw.Open("S"); got != 2 {
		t.Fatalf("after create: got %d, want 2", got)
	}

	writeAtomic(t, filepath.Join(dir, "S.json"), boardTwoOpen)
	noSignal(t, ch)

	writeAtomic(t, filepath.Join(dir, "S.json"), `{"items":[{"status":"answered"}]}`)
	waitSignal(t, ch)
	if got := qw.Open("S"); got != 0 {
		t.Fatalf("after answer: got %d, want 0", got)
	}

	writeAtomic(t, filepath.Join(dir, "T.json"), `{"items":[{"status":"open"}]}`)
	waitSignal(t, ch)
	if err := os.Remove(filepath.Join(dir, "T.json")); err != nil {
		t.Fatal(err)
	}
	waitSignal(t, ch)
	if got := qw.Open("T"); got != 0 {
		t.Fatalf("after remove: got %d, want 0", got)
	}
}

func TestQboardWatcherInitialScan(t *testing.T) {
	dir := t.TempDir()
	writeAtomic(t, filepath.Join(dir, "A.json"), boardTwoOpen)
	writeAtomic(t, filepath.Join(dir, "B.json"), "{broken")
	qw, err := newQboardWatcherDir(dir, make(chan struct{}, 1))
	if err != nil {
		t.Fatal(err)
	}
	defer qw.Stop()
	if got := qw.Open("A"); got != 2 {
		t.Fatalf("A: got %d, want 2", got)
	}
	if got := qw.Open("B"); got != 0 {
		t.Fatalf("B: got %d, want 0", got)
	}
}

func TestQboardWatcherParkedApart(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	ch := make(chan struct{}, 1)
	qw, err := newQboardWatcherDir(dir, ch)
	if err != nil {
		t.Fatal(err)
	}
	defer qw.Stop()
	writeAtomic(t, filepath.Join(dir, "P.json"), `{"items":[{"status":"open","later":{"at":"t"}}]}`)
	waitSignal(t, ch)
	if qw.Open("P") != 0 || qw.Parked("P") != 1 {
		t.Fatalf("parked only: open %d parked %d, want 0/1", qw.Open("P"), qw.Parked("P"))
	}
	writeAtomic(t, filepath.Join(dir, "P.json"), `{"items":[{"status":"open"}]}`)
	waitSignal(t, ch)
	if qw.Open("P") != 1 || qw.Parked("P") != 0 {
		t.Fatalf("unparked: open %d parked %d, want 1/0", qw.Open("P"), qw.Parked("P"))
	}
}

func TestQboardHandleIgnoresNoise(t *testing.T) {
	dir := t.TempDir()
	writeAtomic(t, filepath.Join(dir, "A.json"), boardTwoOpen)
	qw := &QboardWatcher{open: map[string]int{}, dir: dir}
	for _, ev := range []fsnotify.Event{
		{Name: filepath.Join(dir, "A.json"), Op: fsnotify.Chmod},
		{Name: filepath.Join(dir, "A.json.tmp1"), Op: fsnotify.Create},
		{Name: filepath.Join(filepath.Dir(dir), "other.json"), Op: fsnotify.Write},
	} {
		if qw.handle(ev) {
			t.Fatalf("%v: reported a change", ev)
		}
	}
	if !qw.handle(fsnotify.Event{Name: filepath.Join(dir, "A.json"), Op: fsnotify.Write | fsnotify.Chmod}) {
		t.Fatal("write+chmod: want a change")
	}
}

func TestQboardOpenNilWatcher(t *testing.T) {
	var qw *QboardWatcher
	if got := qw.Open("S"); got != 0 {
		t.Fatalf("got %d, want 0", got)
	}
}

func TestRowOpenQWire(t *testing.T) {
	b, err := json.Marshal(Row{Kind: kindIntent, OpenQ: 2})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"open_q":2`) {
		t.Fatalf("got %s", b)
	}
	b, _ = json.Marshal(Row{Kind: kindIntent})
	if strings.Contains(string(b), "open_q") {
		t.Fatalf("0 open must omit the key: %s", b)
	}
}

func TestRowWindowNameWire(t *testing.T) {
	b, _ := json.Marshal(Row{Kind: kindIntent, WindowName: "pill-task-name"})
	if !strings.Contains(string(b), `"window_name":"pill-task-name"`) {
		t.Fatalf("got %s", b)
	}
	b, _ = json.Marshal(Row{Kind: kindIntent})
	if strings.Contains(string(b), "window_name") {
		t.Fatalf("empty name must omit the key: %s", b)
	}
}

func TestWrapRowsKeepsWindowNameOnLeadRow(t *testing.T) {
	row := Row{Kind: kindIntent, Text: intentPrefix + "alpha bravo charlie delta echo foxtrot", PaneID: "%1", WindowName: "task"}
	got := wrapRows([]Row{row}, 24)
	if got[0].WindowName != "task" {
		t.Fatalf("lead intent row lost window_name: %+v", got[0])
	}
}

func TestQboardWatcherFailsWhenDirCannotBeWatched(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	if err := os.Mkdir(dir, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o755) })
	if _, err := newQboardWatcherDir(dir, make(chan struct{}, 1)); err == nil {
		t.Fatal("unwatchable dir: want an error so the health tick retries")
	}
}
