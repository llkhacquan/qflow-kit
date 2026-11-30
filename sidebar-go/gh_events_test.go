package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readGHEvents(t *testing.T, path string) []ghEvent {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []ghEvent
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 4*ghEventsMaxBytes)
	for sc.Scan() {
		var e ghEvent
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			t.Fatal(err)
		}
		out = append(out, e)
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestGHEventLogIDsStrictlyIncrease(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.jsonl")
	l := newGHEventLog(path)
	if err := l.append([]ghEvent{{Kind: "a"}, {Kind: "b"}}); err != nil {
		t.Fatal(err)
	}
	if err := l.append([]ghEvent{{Kind: "c"}}); err != nil {
		t.Fatal(err)
	}
	got := readGHEvents(t, path)
	if len(got) != 3 {
		t.Fatalf("got %d events", len(got))
	}
	for i := 1; i < len(got); i++ {
		if got[i].ID <= got[i-1].ID {
			t.Errorf("id %d not after %d", got[i].ID, got[i-1].ID)
		}
		if got[i].TS.IsZero() {
			t.Errorf("event %d has no ts", i)
		}
	}
}

func TestGHEventLogIDsContinuePastLogAfterRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.jsonl")
	ahead := time.Now().Add(time.Hour).UnixNano()
	writeEventLines(t, path, ghEvent{ID: ahead, Kind: "old"})

	if err := newGHEventLog(path).append([]ghEvent{{Kind: "new"}}); err != nil {
		t.Fatal(err)
	}
	got := readGHEvents(t, path)
	if len(got) != 2 || got[1].ID <= ahead {
		t.Fatalf("new id %d not after logged id %d", got[len(got)-1].ID, ahead)
	}
}

func TestGHEventLogRotatesKeepingThree(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.jsonl")
	l := newGHEventLog(path)
	big := strings.Repeat("x", ghEventsMaxBytes)
	for i := range 4 {
		if err := l.append([]ghEvent{{Kind: "k", Body: big[:ghEventsMaxBytes-i]}}); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{path, path + ".1", path + ".2"} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("missing %s", filepath.Base(p))
		}
	}
	if _, err := os.Stat(path + ".3"); err == nil {
		t.Error("kept a 4th file")
	}
	if n := len(readGHEvents(t, path)); n != 1 {
		t.Errorf("current file has %d events, want 1", n)
	}
}
