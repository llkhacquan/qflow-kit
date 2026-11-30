package qboard

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
)

const progressUsage = `usage: qflow progress [-done | -fail | -clear] [-note text] <name> [value [max]]
  qflow progress tlc 37 50          bar at 37/50
  qflow progress tlc 80             bar at 80% (no max = value is a percent)
  qflow progress -note "9k states" tlc   running, no end known
  qflow progress -done tlc          full bar, "done"
  qflow progress -fail tlc          "failed"
  qflow progress -clear tlc         drop the bar`

// ProgressMain runs `qflow progress ...`: one progress bar section per name on
// the panel of the Claude session this command runs under.
func ProgressMain(args []string, stdout, stderr io.Writer) int {
	dir, err := StateDir()
	if err != nil {
		fmt.Fprintf(stderr, "qflow progress: %v\n", err)
		return 1
	}
	return runProgress(dir, args, os.Getenv("CLAUDE_CODE_SESSION_ID"), time.Now, stderr)
}

func runProgress(dir string, args []string, sid string, now func() time.Time, stderr io.Writer) int {
	op, err := progressOp(args)
	if err != nil {
		fmt.Fprintf(stderr, "qflow progress: %v\n%s\n", err, progressUsage)
		return 2
	}
	if sid == "" {
		fmt.Fprintln(stderr, "qflow progress: CLAUDE_CODE_SESSION_ID is not set; run it from a Claude session")
		return 2
	}
	return exitCode("qflow progress", Send(dir, sid, `{"panel":`+op+`}`, now()), stderr)
}

func progressOp(args []string) (string, error) {
	fs := flag.NewFlagSet("progress", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	done := fs.Bool("done", false, "")
	fail := fs.Bool("fail", false, "")
	clear := fs.Bool("clear", false, "")
	note := fs.String("note", "", "")
	if err := fs.Parse(args); err != nil {
		return "", err
	}
	modes := 0
	for _, b := range []bool{*done, *fail, *clear} {
		if b {
			modes++
		}
	}
	if modes > 1 {
		return "", fmt.Errorf("give at most one of -done, -fail, -clear")
	}
	rest := fs.Args()
	if len(rest) == 0 || len(rest) > 3 {
		return "", fmt.Errorf("give a name and at most a value and a max")
	}
	name := strings.TrimSpace(rest[0])
	if name == "" {
		return "", fmt.Errorf("name is empty")
	}
	id := "progress:" + name
	if *clear {
		if len(rest) > 1 || *note != "" {
			return "", fmt.Errorf("-clear takes only a name")
		}
		b, _ := json.Marshal(map[string]string{"remove": id})
		return string(b), nil
	}
	sec := map[string]any{"id": id, "type": "progress", "label": strings.TrimSpace(name + " " + *note)}
	for i, key := range []string{"value", "max"} {
		if len(rest) <= i+1 {
			break
		}
		n, err := strconv.ParseFloat(rest[i+1], 64)
		if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
			return "", fmt.Errorf("%s %q is not a number", key, rest[i+1])
		}
		sec[key] = n
	}
	switch {
	case *done:
		sec["status"] = "complete"
	case *fail:
		sec["status"] = "error"
	}
	b, err := json.Marshal(map[string]any{"section": sec})
	return string(b), err
}
