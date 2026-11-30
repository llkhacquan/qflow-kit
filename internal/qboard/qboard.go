// Package qboard appends answer lines to a qboard session inbox under
// $HOME/.local/state/qboard. The Claude mod reads these files directly.
package qboard

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	usage      = "usage: qflow qboard send <session id> <json line>"
	panelUsage = "usage: qflow panel send <json panel update: title, status, section, remove, clear, view, data>"
)

var (
	sidRE    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	idRE     = regexp.MustCompile(`^Q[1-9][0-9]*$`)
	actionRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
)

type validationError struct{ msg string }

func (e validationError) Error() string { return e.msg }

func invalid(format string, a ...any) error {
	return validationError{fmt.Sprintf(format, a...)}
}

// StateDir returns the inbox directory for the current user.
func StateDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".local", "state", "qboard"), nil
}

// Main runs `qflow qboard <args>` and returns the exit code: 0 ok, 2 usage or
// validation error, 1 IO error.
func Main(args []string, stdout, stderr io.Writer) int {
	dir, err := StateDir()
	if err != nil {
		fmt.Fprintf(stderr, "qflow qboard: %v\n", err)
		return 1
	}
	return run(dir, args, time.Now, stderr)
}

func run(dir string, args []string, now func() time.Time, stderr io.Writer) int {
	if len(args) != 3 || args[0] != "send" {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	return exitCode("qflow qboard", Send(dir, args[1], args[2], now()), stderr)
}

// PanelMain runs `qflow panel send <json>`: the json is one panel update
// (title, status, section, remove, clear), sent to the inbox of the Claude
// session this command runs under.
func PanelMain(args []string, stdout, stderr io.Writer) int {
	dir, err := StateDir()
	if err != nil {
		fmt.Fprintf(stderr, "qflow panel: %v\n", err)
		return 1
	}
	return runPanel(dir, args, os.Getenv("CLAUDE_CODE_SESSION_ID"), time.Now, stderr)
}

func runPanel(dir string, args []string, sid string, now func() time.Time, stderr io.Writer) int {
	if len(args) != 2 || args[0] != "send" {
		fmt.Fprintln(stderr, panelUsage)
		return 2
	}
	if sid == "" {
		fmt.Fprintln(stderr, "qflow panel: CLAUDE_CODE_SESSION_ID is not set; run it from a Claude session")
		return 2
	}
	// a valid value cannot close the wrapper object and add keys of its own
	if !json.Valid([]byte(args[1])) {
		return exitCode("qflow panel", invalid("panel update must be one JSON object"), stderr)
	}
	return exitCode("qflow panel", Send(dir, sid, `{"panel":`+args[1]+`}`, now()), stderr)
}

func exitCode(prefix string, err error, stderr io.Writer) int {
	if err == nil {
		return 0
	}
	fmt.Fprintf(stderr, "%s: %v\n", prefix, err)
	var ve validationError
	if errors.As(err, &ve) {
		return 2
	}
	return 1
}

// Send validates line and appends it, stamped with at, to the inbox of sid in dir.
func Send(dir, sid, line string, at time.Time) error {
	if !sidRE.MatchString(sid) {
		return invalid("session id must be a lowercase uuid")
	}
	out, err := normalize(line, at)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, sid+".inbox.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	// one Write call: O_APPEND keeps concurrent senders from interleaving a line
	_, werr := f.Write(append(out, '\n'))
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr
}

func normalize(line string, at time.Time) ([]byte, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(line), &raw); err != nil || raw == nil {
		return nil, invalid("json line must be one JSON object")
	}
	obj := map[string]any{}
	actions := 0
	for k, v := range raw {
		switch k {
		case "id":
			var s string
			if json.Unmarshal(v, &s) != nil || !idRE.MatchString(s) {
				return nil, invalid("id must match Q<n>")
			}
			obj[k] = s
		case "option":
			var n int64
			if json.Unmarshal(v, &n) != nil || n < 1 {
				return nil, invalid("option must be a positive integer")
			}
			obj[k] = n
			actions++
		case "text", "ask", "unlink":
			var s string
			if json.Unmarshal(v, &s) != nil || s == "" {
				return nil, invalid("%s must be a non-empty string", k)
			}
			obj[k] = s
			actions++
		case "panel":
			if err := checkPanel(v); err != nil {
				return nil, err
			}
			obj[k] = v
			actions++
		case "action":
			var s string
			if json.Unmarshal(v, &s) != nil || !actionRE.MatchString(s) {
				return nil, invalid("action must be a button action name")
			}
			obj[k] = s
			actions++
		case "relink":
			l, err := relinkValue(v)
			if err != nil {
				return nil, err
			}
			obj[k] = l
			actions++
		case "later":
			t := string(bytes.TrimSpace(v))
			if t != "true" && t != "false" {
				return nil, invalid("later must be true or false")
			}
			obj[k] = t == "true"
			actions++
		case "decline", "explain", "discuss", "undo", "dismiss", "handoff":
			if !bytes.Equal(bytes.TrimSpace(v), []byte("true")) {
				return nil, invalid("%s must be true", k)
			}
			obj[k] = true
			actions++
		default:
			return nil, invalid("unknown key %q", k)
		}
	}
	if k := linkKey(obj); k != "" {
		if len(obj) != 1 {
			return nil, invalid("%s takes no other key", k)
		}
	} else if _, ok := obj["id"]; !ok {
		return nil, invalid("id is required")
	}
	if actions == 0 {
		return nil, invalid("need at least one action key")
	}
	obj["at"] = at.UTC().Format(time.RFC3339)
	return json.Marshal(obj)
}

type relink struct {
	Target string `json:"target"`
	Label  string `json:"label"`
	At     string `json:"at"`
	Index  int    `json:"index"`
}

func relinkValue(v json.RawMessage) (relink, error) {
	var l relink
	d := json.NewDecoder(bytes.NewReader(v))
	d.DisallowUnknownFields()
	if d.Decode(&l) != nil || l.Target == "" || l.Index < 0 {
		return relink{}, invalid("relink must be {target, label, at, index} with a non-empty target and index >= 0")
	}
	return l, nil
}

func linkKey(obj map[string]any) string {
	for _, k := range []string{"unlink", "relink", "panel", "action", "handoff"} {
		if _, ok := obj[k]; ok {
			return k
		}
	}
	return ""
}

var panelView = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

const panelMaxData = 16 * 1024

var panelStatus = map[string]bool{"pending": true, "in_progress": true, "complete": true, "error": true}

// go escapes U+2028 and U+2029 as 6 bytes, JSON.stringify writes them raw as 3
func lineSeps(v any) int {
	switch x := v.(type) {
	case string:
		return strings.Count(x, "\u2028") + strings.Count(x, "\u2029")
	case []any:
		n := 0
		for _, e := range x {
			n += lineSeps(e)
		}
		return n
	case map[string]any:
		n := 0
		for k, e := range x {
			n += lineSeps(k) + lineSeps(e)
		}
		return n
	}
	return 0
}

// checkPanel catches shape mistakes for the CLI caller; the mod applies caps and per-type rules.
func checkPanel(v json.RawMessage) error {
	var op map[string]json.RawMessage
	if json.Unmarshal(v, &op) != nil || op == nil {
		return invalid("panel must be an object")
	}
	if len(op) == 0 {
		return invalid("panel needs title, status, section, remove, clear, view or data")
	}
	if _, ok := op["clear"]; ok && len(op) > 1 {
		return invalid("panel.clear takes no other key")
	}
	if v, ok := op["view"]; ok && bytes.Equal(bytes.TrimSpace(v), []byte("null")) && op["data"] != nil {
		return invalid("panel view null drops the data; send data with a view name")
	}
	for k, x := range op {
		switch k {
		case "title":
			var s string
			if bytes.Equal(bytes.TrimSpace(x), []byte("null")) || json.Unmarshal(x, &s) != nil {
				return invalid("panel.title must be a string")
			}
		case "status":
			var s string
			if json.Unmarshal(x, &s) != nil || !panelStatus[s] {
				return invalid("panel.status must be pending, in_progress, complete or error")
			}
		case "section":
			var sec struct {
				ID   string `json:"id"`
				Type string `json:"type"`
			}
			if json.Unmarshal(x, &sec) != nil || strings.TrimSpace(sec.ID) == "" || len(sec.ID) > 64 || sec.Type == "" {
				return invalid("panel.section must be an object with a type and a non-empty id of up to 64 chars")
			}
		case "remove":
			var s string
			if json.Unmarshal(x, &s) != nil || s == "" {
				return invalid("panel.remove must be a section id")
			}
		case "clear":
			if !bytes.Equal(bytes.TrimSpace(x), []byte("true")) {
				return invalid("panel.clear must be true")
			}
		case "view":
			var s *string
			if json.Unmarshal(x, &s) != nil || (s != nil && !panelView.MatchString(*s)) {
				return invalid("panel.view must be null or a name of a-z, 0-9 and -, up to 32 chars")
			}
		case "data":
			var d map[string]any
			if json.Unmarshal(x, &d) != nil || d == nil {
				return invalid("panel.data must be an object")
			}
			if _, ok := d["__proto__"]; ok {
				return invalid("panel.data cannot have a __proto__ key")
			}
			// the mod measures UTF-8 of JSON.stringify => decode escapes and keep < > & raw to count the same bytes
			var out bytes.Buffer
			enc := json.NewEncoder(&out)
			enc.SetEscapeHTML(false)
			if enc.Encode(d) != nil {
				return invalid("panel.data must be an object")
			}
			if size := len(bytes.TrimSuffix(out.Bytes(), []byte("\n"))) - 3*lineSeps(d); size > panelMaxData {
				return invalid("panel.data is %d bytes, over %d", size, panelMaxData)
			}
		default:
			return invalid("unknown panel key %q", k)
		}
	}
	return nil
}
