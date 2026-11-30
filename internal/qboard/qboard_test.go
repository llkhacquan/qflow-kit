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

const sid = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"

func TestSendValidation(t *testing.T) {
	cases := []struct {
		name, sid, line string
		ok              bool
	}{
		{"option", sid, `{"id":"Q1","option":2}`, true},
		{"text", sid, `{"id":"Q12","text":"hi"}`, true},
		{"decline", sid, `{"id":"Q3","decline":true}`, true},
		{"ask", sid, `{"id":"Q3","ask":"why"}`, true},
		{"explain", sid, `{"id":"Q3","explain":true}`, true},
		{"discuss", sid, `{"id":"Q3","discuss":true,"explain":true}`, true},
		{"undo", sid, `{"id":"Q3","undo":true}`, true},
		{"undo false", sid, `{"id":"Q3","undo":false}`, false},
		{"undo without id", sid, `{"undo":true}`, false},
		{"dismiss", sid, `{"id":"Q3","dismiss":true}`, true},
		{"dismiss false", sid, `{"id":"Q3","dismiss":false}`, false},
		{"later", sid, `{"id":"Q3","later":true}`, true},
		{"unpark", sid, `{"id":"Q3","later":false}`, true},
		{"later null", sid, `{"id":"Q3","later":null}`, false},
		{"later without id", sid, `{"later":true}`, false},
		{"unlink", sid, `{"unlink":"/home/q/plans/x/plan.html"}`, true},
		{"empty unlink", sid, `{"unlink":""}`, false},
		{"unlink with id", sid, `{"id":"Q1","unlink":"/x.html"}`, false},
		{"unlink with option", sid, `{"unlink":"/x.html","option":1}`, false},
		{"handoff", sid, `{"handoff":true}`, true},
		{"handoff false", sid, `{"handoff":false}`, false},
		{"handoff with id", sid, `{"id":"Q1","handoff":true}`, false},
		{"relink", sid, `{"relink":{"target":"/x.html","label":"x","at":"2026-11-25T05:33:05Z","index":1}}`, true},
		{"relink without label", sid, `{"relink":{"target":"/x.html","index":0}}`, true},
		{"relink empty target", sid, `{"relink":{"target":"","label":"x"}}`, false},
		{"relink negative index", sid, `{"relink":{"target":"/x.html","label":"x","index":-1}}`, false},
		{"relink unknown field", sid, `{"relink":{"target":"/x.html","label":"x","y":1}}`, false},
		{"relink string", sid, `{"relink":"/x.html"}`, false},
		{"panel section", sid, `{"panel":{"title":"t","status":"in_progress","section":{"id":"p","type":"steps","items":[]}}}`, true},
		{"panel future type", sid, `{"panel":{"section":{"id":"p","type":"sparkline"}}}`, true},
		{"panel clear", sid, `{"panel":{"clear":true}}`, true},
		{"panel remove", sid, `{"panel":{"remove":"p"}}`, true},
		{"panel empty", sid, `{"panel":{}}`, false},
		{"panel bad status", sid, `{"panel":{"status":"done"}}`, false},
		{"panel section without id", sid, `{"panel":{"section":{"type":"kv"}}}`, false},
		{"panel title null", sid, `{"panel":{"title":null}}`, false},
		{"panel title number", sid, `{"panel":{"title":3}}`, false},
		{"panel section id over 64 chars", sid, `{"panel":{"section":{"id":"` + strings.Repeat("a", 65) + `","type":"kv"}}}`, false},
		{"panel section id of 64 chars", sid, `{"panel":{"section":{"id":"` + strings.Repeat("a", 64) + `","type":"kv"}}}`, true},
		{"panel section without type", sid, `{"panel":{"section":{"id":"p"}}}`, false},
		{"panel remove empty", sid, `{"panel":{"remove":""}}`, false},
		{"panel clear false", sid, `{"panel":{"clear":false}}`, false},
		{"panel clear with title", sid, `{"panel":{"clear":true,"title":"x"}}`, false},
		{"panel blank section id", sid, `{"panel":{"section":{"id":"  ","type":"kv"}}}`, false},
		{"panel unknown key", sid, `{"panel":{"patch":[]}}`, false},
		{"panel view and data", sid, `{"panel":{"view":"demo","data":{"items":[],"progress":null}}}`, true},
		{"panel view null", sid, `{"panel":{"view":null}}`, true},
		{"panel view null with data", sid, `{"panel":{"view":null,"data":{"k":1}}}`, false},
		{"panel data only", sid, `{"panel":{"data":{"k":1}}}`, true},
		{"panel bad view name", sid, `{"panel":{"view":"Demo View"}}`, false},
		{"panel view not a string", sid, `{"panel":{"view":3}}`, false},
		{"panel data not an object", sid, `{"panel":{"data":[1]}}`, false},
		{"panel data pretty printed under 16 KB", sid, `{"panel":{"data":{"k":   "` + strings.Repeat("x", 16*1024-20) + `"   }}}`, true},
		{"panel data escaped CJK counts as UTF-8", sid, `{"panel":{"data":{"k":"` + strings.Repeat(`\u4e2d`, 3000) + `"}}}`, true},
		{"panel data line separators count as UTF-8", sid, `{"panel":{"data":{"k":"` + strings.Repeat("\u2028", 5000) + `"}}}`, true},
		{"panel data escaped CJK over 16 KB as UTF-8", sid, `{"panel":{"data":{"k":"` + strings.Repeat(`\u4e2d`, 5500) + `"}}}`, false},
		{"panel data proto key", sid, `{"panel":{"data":{"__proto__":{"x":1}}}}`, false},
		{"panel data null", sid, `{"panel":{"data":null}}`, false},
		{"panel data over 16 KB", sid, `{"panel":{"data":{"k":"` + strings.Repeat("x", 16*1024) + `"}}}`, false},
		{"panel string", sid, `{"panel":"x"}`, false},
		{"panel with id", sid, `{"panel":{"clear":true},"id":"Q1"}`, false},
		{"action", sid, `{"action":"retry-ci"}`, true},
		{"action upper case", sid, `{"action":"Retry"}`, false},
		{"action bad name", sid, `{"action":"retry ci; rm"}`, false},
		{"action with option", sid, `{"action":"retry-ci","option":1}`, false},
		{"relink with unlink", sid, `{"relink":{"target":"/x.html","label":"x"},"unlink":"/x.html"}`, false},
		{"bad uuid", "ABCD", `{"id":"Q1","option":1}`, false},
		{"upper uuid", strings.ToUpper(sid), `{"id":"Q1","option":1}`, false},
		{"traversal", "../x", `{"id":"Q1","option":1}`, false},
		{"bad id", sid, `{"id":"q1","option":1}`, false},
		{"zero id", sid, `{"id":"Q0","option":1}`, false},
		{"missing id", sid, `{"option":1}`, false},
		{"unknown key", sid, `{"id":"Q1","option":1,"x":1}`, false},
		{"at key", sid, `{"id":"Q1","option":1,"at":"now"}`, false},
		{"option zero", sid, `{"id":"Q1","option":0}`, false},
		{"option float", sid, `{"id":"Q1","option":1.5}`, false},
		{"option string", sid, `{"id":"Q1","option":"1"}`, false},
		{"empty text", sid, `{"id":"Q1","text":""}`, false},
		{"text number", sid, `{"id":"Q1","text":1}`, false},
		{"decline false", sid, `{"id":"Q1","decline":false}`, false},
		{"explain string", sid, `{"id":"Q1","explain":"true"}`, false},
		{"empty object", sid, `{}`, false},
		{"id only", sid, `{"id":"Q1"}`, false},
		{"null", sid, `null`, false},
		{"array", sid, `[1]`, false},
		{"two lines", sid, "{\"id\":\"Q1\",\"option\":1}\n{\"id\":\"Q2\",\"option\":1}", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "qboard")
			err := Send(dir, c.sid, c.line, time.Now())
			if (err == nil) != c.ok {
				t.Fatalf("err = %v, want ok=%v", err, c.ok)
			}
			if !c.ok {
				if _, serr := os.Stat(dir); serr == nil {
					t.Fatalf("rejected line created %s", dir)
				}
			}
		})
	}
}

func TestSendAppends(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	at := time.Date(2026, 11, 24, 1, 2, 3, 0, time.UTC)
	for _, l := range []string{`{"id":"Q1","option":2}`, `{"id":"Q2","text":"yes\nand more"}`} {
		if err := Send(dir, sid, l, at); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, sid+".inbox.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasSuffix(data, []byte("\n")) {
		t.Fatal("missing trailing newline")
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("got %d lines: %q", len(lines), data)
	}
	for i, l := range lines {
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("line %d: %v", i, err)
		}
		if m["at"] != "2026-11-24T01:02:03Z" {
			t.Fatalf("line %d at = %v", i, m["at"])
		}
	}
	fi, _ := os.Stat(filepath.Join(dir, sid+".inbox.jsonl"))
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", fi.Mode().Perm())
	}
}

func TestRunExitCodes(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	now := func() time.Time { return time.Unix(0, 0) }
	var errBuf bytes.Buffer
	if got := run(dir, []string{"send", sid, `{"id":"Q1","option":1}`}, now, &errBuf); got != 0 {
		t.Fatalf("ok exit %d: %s", got, errBuf.String())
	}
	for _, args := range [][]string{nil, {"send"}, {"send", "bad", `{"id":"Q1","option":1}`}, {"send", sid, `{}`}} {
		errBuf.Reset()
		if got := run(dir, args, now, &errBuf); got != 2 || errBuf.Len() == 0 {
			t.Fatalf("args %v: exit %d stderr %q", args, got, errBuf.String())
		}
	}
	blocker := filepath.Join(t.TempDir(), "file")
	os.WriteFile(blocker, nil, 0o600)
	errBuf.Reset()
	if got := run(filepath.Join(blocker, "sub"), []string{"send", sid, `{"id":"Q1","option":1}`}, now, &errBuf); got != 1 {
		t.Fatalf("io exit %d", got)
	}
}

func TestRunPanel(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "qboard")
	now := func() time.Time { return time.Unix(0, 0) }
	var errBuf bytes.Buffer
	update := `{"section":{"id":"phases","type":"steps","items":[{"label":"code","status":"in_progress"}]}}`
	if got := runPanel(dir, []string{"send", update}, sid, now, &errBuf); got != 0 {
		t.Fatalf("ok exit %d: %s", got, errBuf.String())
	}
	data, err := os.ReadFile(filepath.Join(dir, sid+".inbox.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var line map[string]json.RawMessage
	if err := json.Unmarshal(data, &line); err != nil {
		t.Fatal(err)
	}
	if string(line["panel"]) != update || len(line) != 2 {
		t.Fatalf("line %s", data)
	}
	for _, c := range []struct {
		args []string
		sid  string
	}{
		{nil, sid},
		{[]string{"send"}, sid},
		{[]string{"send", update}, ""},
		{[]string{"send", update}, "bad"},
		{[]string{"send", `{}`}, sid},
		{[]string{"send", `{"title":"x"},"id":"Q1","option":1`}, sid},
		{[]string{"send", `"title"`}, sid},
	} {
		errBuf.Reset()
		if got := runPanel(dir, c.args, c.sid, now, &errBuf); got != 2 || errBuf.Len() == 0 {
			t.Fatalf("args %v sid %q: exit %d stderr %q", c.args, c.sid, got, errBuf.String())
		}
	}
}
