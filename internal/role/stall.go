package role

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// stallWait blocks until a follower of the caller's group stalls (its claude
// is gone, a dialog has waited past --prompt, or a board question has been
// open past --ask) or --max passes. The lead
// heartbeat runs it in a background Bash, so the leader wakes only when a
// follower needs a probe.
func (c *cmd) stallWait(args []string) error {
	fs := flag.NewFlagSet("stall-wait", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	every := fs.Duration("every", time.Minute, "")
	prompt := fs.Duration("prompt", 10*time.Minute, "")
	ask := fs.Duration("ask", 15*time.Minute, "")
	limit := fs.Duration("max", 2*time.Hour, "")
	if fs.Parse(args) != nil || fs.NArg() > 0 || *every <= 0 {
		return errUsage
	}
	end := time.Now().Add(*limit)
	var w stallWatch
	for {
		group, err := c.ledGroup()
		if err != nil {
			return err
		}
		if why := w.step(c.stalls(group, *prompt, *ask, time.Now(), w.prev)); why != "" {
			fmt.Fprintf(c.out, "stall: %s\n", why)
			return nil
		}
		if !time.Now().Before(end) {
			fmt.Fprintf(c.out, "no stall in %s\n", *limit)
			return nil
		}
		time.Sleep(min(*every, time.Until(end)+time.Millisecond))
	}
}

// stalls maps each stalled follower sid of group to why. The text must not
// change between scans of one stall: stallWatch compares it. A board that
// cannot be read keeps the board verdict of prev.
func (c *cmd) stalls(group string, prompt, ask time.Duration, at time.Time, prev map[string]string) map[string]string {
	out := map[string]string{}
	for _, f := range c.memberFiles() {
		m, ok := c.readMemberOrSkip(f)
		if !ok || m.Role != "follower" || m.Group != group {
			continue
		}
		sid := sidOf(f)
		label := m.Task
		if label == "" {
			label = sid
		}
		live := c.s.LiveEntries(sid)
		if len(live) == 0 {
			out[sid] = "follower " + label + " has no live claude"
			continue
		}
		e, _ := newest(live)
		if e.Status == "waiting" && e.StatusUpdatedAt > 0 && at.Sub(time.UnixMilli(e.StatusUpdatedAt)) >= prompt {
			out[sid] = "follower " + label + " waits on a dialog"
			continue
		}
		asks := "follower " + label + " asks on its board"
		since, ok, err := c.openSince(sid)
		switch {
		case err != nil:
			fmt.Fprintf(c.errOut, "stall-wait: board of %s: %v\n", label, err)
			if prev[sid] == asks {
				out[sid] = asks
			}
		case ok && at.Sub(since) >= ask:
			out[sid] = asks
		}
	}
	return out
}

// openSince reads the follower's qboard file: since when its oldest open
// question has been open (asked, or reopened later). A parked (Later) card is
// the user's own wait and never counts. An item with a missing or
// bad time is skipped. No board file is no error.
func (c *cmd) openSince(sid string) (time.Time, bool, error) {
	b, err := os.ReadFile(filepath.Join(c.s.Home, ".local", "state", "qboard", sid+".json"))
	if errors.Is(err, os.ErrNotExist) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	var board struct {
		Items []struct {
			Status     string          `json:"status"`
			At         string          `json:"at"`
			ReopenedAt string          `json:"reopenedAt"`
			Later      json.RawMessage `json:"later"`
		} `json:"items"`
	}
	// qboard writes the file in place => a read can land mid-write
	if err := json.Unmarshal(b, &board); err != nil {
		return time.Time{}, false, err
	}
	var first time.Time
	for _, q := range board.Items {
		if q.Status != "open" || len(q.Later) > 0 && string(q.Later) != "null" {
			continue
		}
		stamp := q.At
		if q.ReopenedAt != "" {
			stamp = q.ReopenedAt
		}
		at, err := time.Parse(time.RFC3339Nano, stamp)
		if err == nil && (first.IsZero() || at.Before(first)) {
			first = at
		}
	}
	return first, !first.IsZero(), nil
}

// stallWatch reports a stall only when it is new since the first scan (the
// leader saw the old ones before it started the wait) and held for two scans
// in a row (wt restart leaves a short gap with no live claude).
type stallWatch struct {
	scans       int
	known, prev map[string]string
}

func (w *stallWatch) step(now map[string]string) string {
	defer func() { w.prev, w.scans = now, w.scans+1 }()
	if w.scans == 0 {
		w.known = maps.Clone(now)
		return ""
	}
	for sid, why := range w.known {
		if now[sid] != why {
			delete(w.known, sid)
		}
	}
	sids := make([]string, 0, len(now))
	for sid := range now {
		sids = append(sids, sid)
	}
	slices.Sort(sids)
	for _, sid := range sids {
		if why := now[sid]; w.known[sid] != why && w.prev[sid] == why {
			return why
		}
	}
	return ""
}
