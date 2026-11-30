package qboard

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunProgress(t *testing.T) {
	cases := []struct {
		name  string
		args  []string
		panel string
	}{
		{"value and max", []string{"tlc", "37", "50"}, `{"section":{"id":"progress:tlc","label":"tlc","max":50,"type":"progress","value":37}}`},
		{"percent", []string{"build", "80.5"}, `{"section":{"id":"progress:build","label":"build","type":"progress","value":80.5}}`},
		{"no end known", []string{"-note", "9123 states", "tlc"}, `{"section":{"id":"progress:tlc","label":"tlc 9123 states","type":"progress"}}`},
		{"done", []string{"-done", "tlc"}, `{"section":{"id":"progress:tlc","label":"tlc","status":"complete","type":"progress"}}`},
		{"fail with value", []string{"-fail", "-note", "exit 3", "tlc", "4", "5"}, `{"section":{"id":"progress:tlc","label":"tlc exit 3","max":5,"status":"error","type":"progress","value":4}}`},
		{"clear", []string{"-clear", "tlc"}, `{"remove":"progress:tlc"}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			var errBuf bytes.Buffer
			if got := runProgress(dir, c.args, sid, func() time.Time { return time.Unix(0, 0) }, &errBuf); got != 0 {
				t.Fatalf("exit %d: %s", got, errBuf.String())
			}
			data, err := os.ReadFile(filepath.Join(dir, sid+".inbox.jsonl"))
			if err != nil {
				t.Fatal(err)
			}
			var line map[string]json.RawMessage
			if err := json.Unmarshal(data, &line); err != nil {
				t.Fatal(err)
			}
			if string(line["panel"]) != c.panel {
				t.Fatalf("panel %s, want %s", line["panel"], c.panel)
			}
		})
	}
}

func TestRunProgressRefuses(t *testing.T) {
	for _, c := range []struct {
		args []string
		sid  string
	}{
		{nil, sid},
		{[]string{" "}, sid},
		{[]string{"tlc", "1", "2", "3"}, sid},
		{[]string{"tlc", "many"}, sid},
		{[]string{"tlc", "NaN"}, sid},
		{[]string{"tlc", "1", "Inf"}, sid},
		{[]string{"-done", "-fail", "tlc"}, sid},
		{[]string{"-clear", "tlc", "3"}, sid},
		{[]string{"-clear", "-note", "x", "tlc"}, sid},
		{[]string{"-bogus", "tlc"}, sid},
		{[]string{strings.Repeat("a", 60)}, sid},
		{[]string{"tlc"}, ""},
	} {
		dir := t.TempDir()
		var errBuf bytes.Buffer
		if got := runProgress(dir, c.args, c.sid, time.Now, &errBuf); got != 2 || errBuf.Len() == 0 {
			t.Fatalf("args %q sid %q: exit %d stderr %q", c.args, c.sid, got, errBuf.String())
		}
		if _, err := os.Stat(filepath.Join(dir, sid+".inbox.jsonl")); err == nil {
			t.Fatalf("args %q wrote an inbox line", c.args)
		}
	}
}
